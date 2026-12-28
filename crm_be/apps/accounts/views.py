"""
Authentication and identity (api.md §2) and Administration (api.md §3).
"""
import hashlib
import math
import secrets
from datetime import timedelta

from django.conf import settings
from django.contrib.auth import authenticate
from django.db import transaction
from django.db.models import Count, Q
from django.utils import timezone
from rest_framework import serializers, status
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.tokens import RefreshToken

from apps.core.audit import record_audit, request_ip
from apps.core.exceptions import (
    Codes,
    Conflict,
    NotAuthenticated,
    NotFound,
    PermissionDenied,
    ValidationFailed,
)
from apps.core.pagination import envelope
from apps.core.permissions import (
    AllowPublic,
    HasModulePermission,
    granted_permissions,
    has_permission,
    is_portal_customer,
    require_permission,
)
from apps.core.throttling import (
    FailedLoginThrottle,
    LoginThrottle,
    OTPVerifyThrottle,
    PasswordResetThrottle,
    SensitiveActionThrottle,
    TokenRefreshIPThrottle,
    TokenRefreshThrottle,
)
from apps.core.viewsets import TenantModelViewSet
from apps.core.tenancy import set_current_client_id, bypass_rls_context

from django.conf import settings

from .authentication import build_tokens
from .models import (
    Client,
    Department,
    PasswordResetOTP,
    PasswordResetToken,
    Permission,
    Role,
    RolePermission,
    User,
    UserPermission,
    UserSession,
    ensure_department,
)
from .permission_catalogue import grouped_catalogue

try:
    from apps.hrms import user_link
except ImportError:  # hrms removed in the CRM-only build: no employee sync
    user_link = None
from .serializers import (
    ChangePasswordSerializer,
    ClientSerializer,
    DUPLICATE_EMAIL_MESSAGE,
    ForgotPasswordSerializer,
    LoginSerializer,
    MeUserSerializer,
    PermissionSerializer,
    RefreshSerializer,
    ResetPasswordSerializer,
    DepartmentSerializer,
    RoleSerializer,
    TenantSerializer,
    UpdateMeSerializer,
    UserPermissionOverrideSerializer,
    UserSerializer,
    UserSessionSerializer,
    VerifyOTPSerializer,
)
from apps.core.emails import send_password_reset_otp_email

MAX_FAILED_LOGINS = 8
LOCKOUT = timedelta(minutes=15)

def _hash(token):
    return hashlib.sha256(token.encode()).hexdigest()

def _hash_otp(user_id, otp):
    secret = getattr(settings, "SECRET_KEY", "fallback-secret")
    return hashlib.sha256(f"{user_id}:{otp}:{secret}".encode()).hexdigest()

def _me_payload(user, request=None):
    """The ``/auth/me/`` body (api.md §2).

    A superuser passes every server check; a tenant administrator or founder
    receives every permission included in their tenant's active plan.
    """
    from .plans import plan_allowed_permission_ids

    client = getattr(request, "client", None)
    if client is None and request is not None:
        req_client_id = getattr(request, "client_id", None)
        if req_client_id and str(req_client_id) != str(user.client_id):
            with bypass_rls_context():
                client = Client.objects.filter(pk=req_client_id, deleted_at__isnull=True).first()
    client = client or user.client

    if user.is_superuser:
        permissions = sorted(Permission.objects.values_list("id", flat=True))
    elif user.role and user.role.code in ("AD", "FC"):
        permissions = sorted(
            plan_allowed_permission_ids(client.id if client else user.client_id)
        )
    else:
        permissions = sorted(user.effective_permissions())
    return {
        "user": MeUserSerializer(user).data,
        "permissions": permissions,
        "tenant": TenantSerializer(client).data,
    }

# ---------------------------------------------------------------------------
# api.md §2 -- Authentication
# ---------------------------------------------------------------------------
class TenantSignupSerializer(serializers.Serializer):
    """Public self-serve tenant signup payload."""
    company_name = serializers.CharField(max_length=200)
    slug = serializers.SlugField(max_length=120, required=False, allow_blank=True)
    full_name = serializers.CharField(max_length=150, default="Administrator")
    email = serializers.EmailField()
    password = serializers.CharField(write_only=True, min_length=8)
    timezone = serializers.CharField(max_length=80, required=False, default="Asia/Kolkata")
    currency = serializers.CharField(max_length=3, required=False, default="INR")

    def validate_email(self, value):
        cleaned = value.strip().lower()
        with bypass_rls_context():
            if User.objects.filter(email__iexact=cleaned, deleted_at__isnull=True).exists():
                raise serializers.ValidationError(DUPLICATE_EMAIL_MESSAGE)
        return cleaned

    def validate_slug(self, value):
        from django.utils.text import slugify
        cleaned = slugify(value or "")
        if cleaned:
            with bypass_rls_context():
                if Client.objects.filter(slug=cleaned, deleted_at__isnull=True).exists():
                    raise serializers.ValidationError("A company with this slug already exists.")
        return cleaned


class TenantSignupView(APIView):
    """Public self-serve tenant signup: POST /api/v1/auth/signup/.

    Disabled by default (set ALLOW_PUBLIC_SIGNUP = True to enable). When
    enabled, always provisions on the Starter 14-day trial plan regardless of
    any client-supplied plan field.
    """

    authentication_classes = []
    permission_classes = [AllowPublic]
    throttle_classes = [LoginThrottle, FailedLoginThrottle]

    def post(self, request):
        from django.conf import settings as _settings
        if not getattr(_settings, "ALLOW_PUBLIC_SIGNUP", False):
            raise PermissionDenied("Public self-signup is disabled. Please contact your administrator.")

        serializer = TenantSignupSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        from apps.accounts.superadmin import provision_tenant

        with bypass_rls_context():
            client, admin_user = provision_tenant({
                "name": data["company_name"].strip(),
                "slug": data.get("slug") or "",
                "plan": "Starter",
                "admin_email": data["email"],
                "admin_password": data["password"],
                "admin_name": data.get("full_name") or "Administrator",
                "timezone": data.get("timezone") or "Asia/Kolkata",
                "currency": data.get("currency") or "INR",
                "subscription_status": "trialing",
                "duration_days": 14,
            })

        # Mark the subscription as trialing so the tenant gets a 14-day trial.
        sub = client.subscription
        sub.status = "trialing"
        from django.utils import timezone as _tz
        from datetime import timedelta as _td
        now = _tz.now()
        sub.trial_ends_at = now + _td(days=14)
        sub.current_period_start = now
        sub.current_period_end = now + _td(days=14)
        sub.save(update_fields=["status", "trial_ends_at", "current_period_start", "current_period_end", "updated_at"])

        tokens = build_tokens(admin_user, client_id=client.id)
        return Response({
            "access": tokens["access"],
            "refresh": tokens["refresh"],
            "client": {
                "id": str(client.id),
                "name": client.name,
                "slug": client.slug,
                "plan": client.plan,
                "status": client.status,
            },
            "user": {
                "id": str(admin_user.id),
                "email": admin_user.email,
                "name": admin_user.name,
                "role": admin_user.role.name if admin_user.role else None,
            },
        }, status=status.HTTP_201_CREATED)


class LoginView(APIView):
    authentication_classes = []
    permission_classes = [AllowPublic]
    throttle_classes = [LoginThrottle, FailedLoginThrottle]

    def post(self, request):
        try:
            serializer = LoginSerializer(data=request.data)
            serializer.is_valid(raise_exception=True)
            email = serializer.validated_data["email"].lower()
            password = serializer.validated_data["password"]

            with bypass_rls_context():
                candidates = list(
                    User.objects.filter(email=email, deleted_at__isnull=True).select_related(
                        "client", "role"
                    )
                )
            # A tenant slug disambiguates when the same address exists in more than
            # one tenant. Without it, an ambiguous address is treated as a failure
            # rather than guessing which tenant the caller meant.
            slug = (request.data.get("tenant") or request.data.get("clientSlug") or "").strip()
            if slug:
                candidates = [u for u in candidates if u.client.slug == slug]

            invalid = NotAuthenticated(
                "Incorrect email or password.", code="INVALID_CREDENTIALS"
            )

            if len(candidates) != 1:
                raise invalid

            user = candidates[0]

            lockout_attempts = getattr(settings, "ACCOUNT_LOCKOUT_ATTEMPTS", 5)
            lockout_minutes = getattr(settings, "ACCOUNT_LOCKOUT_MINUTES", 15)
            lockout_duration = timedelta(minutes=lockout_minutes)

            if user.is_locked():
                remaining_sec = int((user.locked_until - timezone.now()).total_seconds())
                remaining_min = max(1, math.ceil(remaining_sec / 60))
                raise NotAuthenticated(
                    f"This account is temporarily locked due to too many failed attempts. Please try again in {remaining_min} minute{'s' if remaining_min > 1 else ''}.",
                    code="ACCOUNT_LOCKED",
                )
            if user.status != "Active":
                raise NotAuthenticated(
                    "This account is not active. Contact your administrator.",
                    code="ACCOUNT_INACTIVE",
                )
            if user.client.status != "Active":
                raise NotAuthenticated(
                    "This workspace is not active.", code="TENANT_INACTIVE"
                )

            if not user.check_password(password):
                user.failed_login_count += 1
                fields = ["failed_login_count"]
                if user.failed_login_count >= lockout_attempts:
                    user.locked_until = timezone.now() + lockout_duration
                    fields.append("locked_until")
                    with bypass_rls_context():
                        user.save(update_fields=fields)
                    record_audit(
                        client=user.client_id,
                        actor=user,
                        action="account_locked",
                        entity_type="User",
                        entity_id=user.id,
                        entity_label=user.email,
                        description=f"Account locked for {lockout_minutes} minutes after {user.failed_login_count} failed attempts",
                        ip=request_ip(request),
                    )
                    raise NotAuthenticated(
                        f"This account is temporarily locked due to too many failed login attempts. Please try again in {lockout_minutes} minutes.",
                        code="ACCOUNT_LOCKED",
                    )
                with bypass_rls_context():
                    user.save(update_fields=fields)
                # Same answer as an unknown address: an attempts-left count only
                # real accounts got told callers which emails are registered.
                raise invalid

            set_current_client_id(user.client_id)
            with transaction.atomic():
                user.failed_login_count = 0
                user.locked_until = None
                user.last_login_at = timezone.now()
                user.save(update_fields=["failed_login_count", "locked_until", "last_login_at"])

                refresh = RefreshToken.for_user(user)
                session = UserSession.objects.create(
                    user=user,
                    client=user.client,
                    refresh_token_hash=_hash(str(refresh)),
                    user_agent=request.META.get("HTTP_USER_AGENT", "")[:500],
                    ip=request_ip(request),
                    device_label=_device_label(request),
                    expires_at=timezone.now() + settings.SIMPLE_JWT["REFRESH_TOKEN_LIFETIME"],
                )
                tokens = build_tokens(user, session=session)
                # The stored hash must match the token actually handed out.
                session.refresh_token_hash = _hash(tokens["refresh"])
                session.save(update_fields=["refresh_token_hash"])

                record_audit(
                    client=user.client_id,
                    actor=user,
                    action="login",
                    entity_type="User",
                    entity_id=user.id,
                    entity_label=user.email,
                    description="Signed in",
                    ip=request_ip(request),
                )

            FailedLoginThrottle.clear_failures(request)
            return Response({**tokens, **_me_payload(user, request)})
        except Exception:
            FailedLoginThrottle.record_failure(request)
            raise

class TestAccountsView(APIView):
    """``GET /auth/test-accounts/`` -- the login page's test-account picker.

    Off (404) unless ``settings.TEST_LOGIN_PICKER`` -- development only by
    default. Lists only tenants built by ``seed_test_tenant`` (slug ends in
    ``-test`` and carries the ``test_tenant`` flag), with the password that
    command set; real tenants never appear here.
    """

    authentication_classes = []
    permission_classes = [AllowPublic]

    ROLE_ORDER = {"AD": 0, "PM": 1, "HR": 2, "SM": 3, "SE": 4, "AC": 5, "PU": 6, "ST": 7, "EM": 8, "CU": 9}

    def get(self, request):
        if not getattr(settings, "TEST_LOGIN_PICKER", False):
            raise NotFound("Not available.")
        from apps.core.models import Setting
        from apps.core.tenancy import tenant_context
        try:
            from apps.hrms import user_link
        except ImportError:
            user_link = None

        tenants = []
        for client in Client.objects.filter(slug__endswith="-test").order_by("slug"):
            with tenant_context(client.id, push_to_db=True):
                flags = dict(
                    Setting.objects.filter(
                        client=client, key__in=["test_tenant", "test_tenant_password"]
                    ).values_list("key", "value")
                )
                if not flags.get("test_tenant"):
                    continue
                users = (
                    User.objects.filter(client=client, deleted_at__isnull=True, status="Active")
                    .select_related("role")
                )
                accounts = sorted(
                    (
                        {
                            "email": u.email,
                            "name": u.name,
                            "role": u.role.name if u.role_id else "",
                            "roleCode": u.role.code if u.role_id else "",
                            "designation": (
                                _emp.designation.name
                                if user_link is not None
                                and (_emp := (user_link.linked_employee(u) if u.employee_id else None))
                                and _emp.designation_id
                                else ""
                            ),
                        }
                        for u in users
                    ),
                    key=lambda a: (self.ROLE_ORDER.get(a["roleCode"], 50), a["email"]),
                )
            tenants.append(
                {
                    "slug": client.slug,
                    "name": client.name,
                    "password": flags.get("test_tenant_password"),
                    "accounts": accounts,
                }
            )
        return Response({"tenants": tenants})

def _device_label(request):
    agent = request.META.get("HTTP_USER_AGENT", "")
    for needle, label in (
        ("Edg/", "Edge"),
        ("Chrome/", "Chrome"),
        ("Firefox/", "Firefox"),
        ("Safari/", "Safari"),
    ):
        if needle in agent:
            platform = "Windows" if "Windows" in agent else (
                "macOS" if "Mac OS" in agent else ("Android" if "Android" in agent else "")
            )
            return f"{label}{' on ' + platform if platform else ''}"
    return "Unknown device"

class RefreshView(APIView):
    """Single-flight silent refresh (api-integration.md §5.2)."""

    authentication_classes = []
    permission_classes = [AllowPublic]
    throttle_classes = [TokenRefreshThrottle, TokenRefreshIPThrottle]

    def post(self, request):
        serializer = RefreshSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        raw = serializer.validated_data["refresh"]

        try:
            token = RefreshToken(raw)
        except TokenError as exc:
            raise NotAuthenticated(
                "Your session has expired. Please sign in again.",
                code="TOKEN_INVALID",
                detail=str(exc),
            ) from exc

        with bypass_rls_context():
            session = UserSession.objects.filter(refresh_token_hash=_hash(raw)).first()
            if session is None or not session.is_active:
                raise NotAuthenticated(
                    "Your session has been signed out.", code="TOKEN_REVOKED"
                )

            user = User.objects.select_related("client", "role").filter(
                pk=token.get("user_id"), deleted_at__isnull=True
            ).first()
        if user is None or user.status != "Active":
            raise NotAuthenticated("This account is not active.", code="ACCOUNT_INACTIVE")
        if user.client.status != "Active" and not user.is_superuser:
            raise NotAuthenticated("This workspace is not active.", code="TENANT_INACTIVE")

        effective_client_id = token.get("client_id") or user.client_id
        set_current_client_id(effective_client_id)
        session.last_seen_at = timezone.now()
        session.save(update_fields=["last_seen_at"])
        return Response({"access": build_tokens(user, session=session, client_id=effective_client_id)["access"]})

class LogoutView(APIView):
    #: The caller's own account: open to customer-portal logins too.
    customer_portal = True
    allow_expired_subscription = True

    def post(self, request):
        raw = request.data.get("refresh")
        session_id = getattr(request.user, "session_id", None)
        sessions = UserSession.objects.filter(user=request.user, revoked_at__isnull=True)
        if raw:
            sessions = sessions.filter(refresh_token_hash=_hash(raw))
        elif session_id:
            sessions = sessions.filter(pk=session_id)
        sessions.update(revoked_at=timezone.now(), revoked_reason="logout")
        return Response(status=status.HTTP_204_NO_CONTENT)

class MeView(APIView):
    #: The caller's own account: open to customer-portal logins too.
    customer_portal = True
    allow_expired_subscription = frozenset({"get"})

    def get(self, request):
        return Response(_me_payload(request.user, request))

    def patch(self, request):
        before = user_link.capture(request.user, user_link.USER_FIELDS) if user_link else None
        serializer = UpdateMeSerializer(request.user, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        user = serializer.save()
        # Your own name, phone and photo are also what HR has on file.
        if user_link:
            changed = user_link.changed_fields(user, before, user_link.USER_FIELDS)
            if changed:
                user_link.push_user_to_employee(user, changed)
        return Response(_me_payload(request.user, request))

class ChangePasswordView(APIView):
    #: Customer portal logins cannot change their own password.
    customer_portal = False

    throttle_classes = [SensitiveActionThrottle]

    def post(self, request):
        if is_portal_customer(request.user):
            raise PermissionDenied(
                "Customer portal accounts cannot change their password. Please contact your administrator.",
                code="CUSTOMER_PASSWORD_CHANGE_DISABLED",
            )
        serializer = ChangePasswordSerializer(data=request.data, context={"user": request.user})
        serializer.is_valid(raise_exception=True)
        if not request.user.check_password(serializer.validated_data["currentPassword"]):
            raise ValidationFailed(
                "Your current password is incorrect.",
                field_errors={"currentPassword": ["Incorrect password."]},
            )
        request.user.set_password(serializer.validated_data["newPassword"])
        request.user.save(update_fields=["password"])
        # Every other session is signed out; the current one keeps working.
        qs = UserSession.objects.filter(user=request.user, revoked_at__isnull=True)
        current_sid = getattr(request.user, "session_id", None)
        if current_sid:
            qs = qs.exclude(pk=current_sid)
        qs.update(revoked_at=timezone.now(), revoked_reason="password_changed")
        record_audit(
            client=request.client_id,
            actor=request.user,
            action="change_password",
            entity_type="User",
            entity_id=request.user.id,
            entity_label=request.user.email,
            description="Password changed",
            ip=request_ip(request),
        )
        return Response(status=status.HTTP_204_NO_CONTENT)

class ImpersonateCustomerView(APIView):
    """Secure client impersonation for staff override mode (Dev Spec §2.1.2)."""

    permission_classes = [HasModulePermission]
    required_permissions = ["impersonate_customer"]

    def post(self, request):
        from apps.masters.models import Party
        from apps.core.exceptions import PermissionDenied, NotFound

        user = request.user
        role_code = getattr(getattr(user, "role", None), "code", "")
        if not (user.is_superuser or role_code in ("AD", "OM") or has_permission(user, "impersonate_customer")):
            raise PermissionDenied("Only administrative staff can impersonate customer accounts.")

        customer_id = request.data.get("customerId") or request.data.get("customer_id")
        reason = request.data.get("reason", "Audited customer portal inspection")
        if not customer_id:
            raise ValidationFailed("customerId is required.")

        party = Party.objects.filter(pk=customer_id, client_id=request.client_id, deleted_at__isnull=True).first()
        if not party:
            raise NotFound("Customer party not found.")

        # The portal login linked to this party -- never one matched by email,
        # which may belong to another customer sharing the address (owner
        # decision 6). Never impersonate staff or administrative accounts.
        portal_user = User.objects.filter(
            client_id=request.client_id, party_id=party.id, deleted_at__isnull=True,
        ).order_by("created_at").first()
        if portal_user is not None and (
            portal_user.is_staff or portal_user.is_superuser
            or (portal_user.role and portal_user.role.code != "CU")
        ):
            raise PermissionDenied("Cannot impersonate staff or administrative user accounts.")

        if not portal_user:
            from apps.accounts.models import Role
            cu_role = Role.objects.filter(client_id=request.client_id, code="CU").first()
            email = party.email
            if not email or User.objects.filter(
                client_id=request.client_id, email__iexact=email, deleted_at__isnull=True
            ).exists():
                # The address is free, or taken by a login of another party
                # (or an unlinked one): a party-specific stand-in, so the
                # inspection shows this party and nobody else's account moves.
                email = f"customer_{str(party.id)[:8]}@portal.local"
            portal_user = User.objects.create(
                client=request.user.client,
                email=email,
                name=party.name,
                phone=party.phone or "",
                party=party,
                role=cu_role,
                department="Customer Portal",
                is_active=True,
            )
            portal_user.set_unusable_password()
            portal_user.save()

        # Audit log the impersonation
        record_audit(
            client=request.client_id,
            actor=request.user,
            action="impersonate_customer",
            entity_type="Party",
            entity_id=party.id,
            entity_label=party.name,
            description=f"Staff {request.user.email} initiated customer impersonation for '{party.name}'. Reason: {reason}",
            ip=request_ip(request),
        )

        tokens = build_tokens(portal_user)
        me_data = _me_payload(portal_user, request)
        me_data["impersonating"] = {
            "is_impersonating": True,
            "party_id": str(party.id),
            "party_name": party.name,
            "staff_email": request.user.email,
            "staff_name": request.user.name,
            "reason": reason,
        }

        return Response({**tokens, **me_data})

def _reset_candidates(email, tenant_slug=""):
    """Accounts a password reset for ``email`` may apply to.

    The same address can exist in several tenants (``uq_users_email`` is per
    tenant). An optional tenant slug narrows the search; without one every
    matching account is a candidate and each gets its own code, so the reset
    can never land on an account the reader did not pick.
    """
    with bypass_rls_context():
        qs = User.objects.filter(
            email__iexact=email, deleted_at__isnull=True, status__in=["Active", "Invited"]
        ).select_related("client", "role")
        tenant_slug = (tenant_slug or "").strip()
        if tenant_slug:
            qs = qs.filter(client__slug=tenant_slug)
        return list(qs.order_by("created_at", "id"))


def _latest_pending_otps(users):
    """Each candidate's newest unexpired, unused code (users without one are skipped)."""
    pending = []
    for user in users:
        record = (
            PasswordResetOTP.objects.filter(
                user=user, used_at__isnull=True, expires_at__gt=timezone.now()
            )
            .select_related("user")
            .order_by("-created_at")
            .first()
        )
        if record is not None:
            pending.append(record)
    return pending


def _match_otp(pending, otp):
    """The pending code ``otp`` belongs to, or None. A miss counts as one failed
    attempt against every candidate that can still be tried, so several
    accounts never multiply the guesses an attacker gets."""
    for record in pending:
        if record.attempts < 5 and record.otp_hash == _hash_otp(record.user_id, otp):
            return record
    for record in pending:
        if record.attempts < 5:
            record.attempts += 1
            record.save(update_fields=["attempts"])
    return None


class ForgotPasswordView(APIView):
    """Sends a 6-digit OTP code to the user's registered email if an active account exists."""

    authentication_classes = []
    permission_classes = [AllowPublic]
    throttle_classes = [PasswordResetThrottle]

    def post(self, request):
        serializer = ForgotPasswordSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        email = serializer.validated_data["email"].lower().strip()
        generic = Response(
            {
                "message": "If an active account exists for this email address, a 6-digit verification code has been sent.",
                "email": email,
            },
            status=status.HTTP_200_OK,
        )

        users = _reset_candidates(email, serializer.validated_data.get("tenant"))
        if not users:
            return generic
        users = [u for u in users if not is_portal_customer(u)]
        if not users:
            raise PermissionDenied(
                "Customer portal accounts cannot reset their password. Please contact your administrator.",
                code="CUSTOMER_PASSWORD_RESET_DISABLED",
            )

        several = len(users) > 1
        sent = 0
        for user in users:
            # 6-digit numeric OTP (100000 - 999999), one per account.
            otp = f"{secrets.randbelow(900000) + 100000:06d}"
            PasswordResetOTP.objects.filter(user=user, used_at__isnull=True).update(
                used_at=timezone.now()
            )
            PasswordResetOTP.objects.create(
                user=user,
                email=user.email,
                otp_hash=_hash_otp(user.id, otp),
                expires_at=timezone.now() + timedelta(minutes=15),
            )
            if send_password_reset_otp_email(
                email=user.email,
                otp=otp,
                user_name=user.name or "",
                expiry_minutes=15,
                workspace=user.client.name if several else "",
            ):
                sent += 1

        if not sent:
            raise ValidationFailed(
                "Failed to dispatch verification email. Please check your mail server configuration or try again.",
                code="EMAIL_SEND_FAILED",
                field_errors={"email": ["Failed to send email to this address."]},
            )

        import logging
        logging.getLogger(__name__).info(
            "Password reset OTP sent to registered email %s (%d account(s))", email, sent
        )
        return generic

class VerifyOTPView(APIView):
    """Verify the 6-digit OTP code sent to the user's email."""

    authentication_classes = []
    permission_classes = [AllowPublic]
    throttle_classes = [OTPVerifyThrottle]

    def post(self, request):
        serializer = VerifyOTPSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        email = serializer.validated_data["email"].lower()
        otp = serializer.validated_data["otp"].strip()

        users = _reset_candidates(email, serializer.validated_data.get("tenant"))
        if not users:
            raise ValidationFailed(
                "Invalid or expired verification code.",
                code=Codes.INVALID_OTP,
                field_errors={"otp": ["Invalid or expired verification code."]},
            )
        users = [u for u in users if not is_portal_customer(u)]
        if not users:
            raise PermissionDenied(
                "Customer portal accounts cannot reset their password. Please contact your administrator.",
                code="CUSTOMER_PASSWORD_RESET_DISABLED",
            )

        pending = _latest_pending_otps(users)
        if not pending:
            raise ValidationFailed(
                "Verification code has expired or was not requested. Please request a new code.",
                code=Codes.OTP_EXPIRED,
                field_errors={"otp": ["Verification code expired or not found."]},
            )

        if all(record.attempts >= 5 for record in pending):
            raise ValidationFailed(
                "Too many incorrect attempts. Please request a new verification code.",
                code=Codes.TOO_MANY_ATTEMPTS,
                field_errors={"otp": ["Maximum attempts exceeded. Please request a new code."]},
            )

        otp_record = _match_otp(pending, otp)
        if otp_record is None:
            remaining = max(0, 5 - min(record.attempts for record in pending))
            raise ValidationFailed(
                f"Invalid verification code. {remaining} attempt(s) remaining.",
                code=Codes.INVALID_OTP,
                field_errors={"otp": ["Invalid verification code."]},
            )
        user = otp_record.user

        # OTP is verified! Generate a single-use reset token valid for 15 minutes
        reset_token = secrets.token_urlsafe(48)
        PasswordResetToken.objects.create(
            user=user,
            token_hash=_hash(reset_token),
            expires_at=timezone.now() + timedelta(minutes=15),
        )

        # Mark OTP as used
        otp_record.used_at = timezone.now()
        otp_record.save(update_fields=["used_at"])

        return Response(
            {
                "valid": True,
                "message": "Verification code verified successfully.",
                "resetToken": reset_token,
            },
            status=status.HTTP_200_OK,
        )

class ResetPasswordView(APIView):
    authentication_classes = []
    permission_classes = [AllowPublic]
    throttle_classes = [PasswordResetThrottle]

    def post(self, request):
        serializer = ResetPasswordSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        new_password = serializer.validated_data["newPassword"]
        token_str = serializer.validated_data.get("resetToken") or serializer.validated_data.get("token")
        email = serializer.validated_data.get("email")
        otp = serializer.validated_data.get("otp")

        user = None
        token_record = None
        otp_record = None

        if token_str:
            token_record = PasswordResetToken.objects.filter(
                token_hash=_hash(token_str)
            ).select_related("user").first()

            if token_record is None or not token_record.is_usable:
                raise ValidationFailed(
                    "That reset link or session is no longer valid. Please request a new one.",
                    code=Codes.TOKEN_EXPIRED,
                    field_errors={"token": ["Expired or already used."]},
                )
            user = token_record.user
        elif email and otp:
            email = email.lower().strip()
            otp = otp.strip()
            users = _reset_candidates(email, serializer.validated_data.get("tenant"))
            if not users:
                raise ValidationFailed(
                    "Invalid or expired verification code.",
                    code=Codes.INVALID_OTP,
                    field_errors={"otp": ["Invalid or expired verification code."]},
                )

            pending = [record for record in _latest_pending_otps(users) if record.is_usable]
            if not pending:
                raise ValidationFailed(
                    "That verification code is no longer valid. Please request a new one.",
                    code=Codes.OTP_EXPIRED,
                    field_errors={"otp": ["Expired or already used."]},
                )

            otp_record = _match_otp(pending, otp)
            if otp_record is None:
                raise ValidationFailed(
                    "Invalid verification code.",
                    code=Codes.INVALID_OTP,
                    field_errors={"otp": ["Invalid verification code."]},
                )
            user = otp_record.user
        else:
            raise ValidationFailed(
                "Either a valid reset token or email and OTP are required.",
                code=Codes.VALIDATION_FAILED,
            )

        if is_portal_customer(user):
            raise PermissionDenied(
                "Customer portal accounts cannot reset their password. Please contact your administrator.",
                code="CUSTOMER_PASSWORD_RESET_DISABLED",
            )

        with transaction.atomic():
            user.set_password(new_password)
            user.failed_login_count = 0
            user.locked_until = None
            if user.status == "Invited":
                user.status = "Active"
                user.save(update_fields=["password", "failed_login_count", "locked_until", "status"])
            else:
                user.save(update_fields=["password", "failed_login_count", "locked_until"])

            if token_record:
                token_record.used_at = timezone.now()
                token_record.save(update_fields=["used_at"])

            if otp_record:
                otp_record.used_at = timezone.now()
                otp_record.save(update_fields=["used_at"])

            UserSession.objects.filter(user=user, revoked_at__isnull=True).update(
                revoked_at=timezone.now(), revoked_reason="password_reset"
            )

        return Response(
            {
                "message": "Password has been reset successfully. You can now sign in with your new password.",
            },
            status=status.HTTP_200_OK,
        )

class SessionListView(APIView):
    """``GET /auth/sessions/`` -- the topbar security panel."""

    #: The caller's own account: open to customer-portal logins too.
    customer_portal = True

    def get(self, request):
        sessions = UserSession.objects.filter(user=request.user).order_by("-last_seen_at")
        data = UserSessionSerializer(
            sessions,
            many=True,
            context={"current_session_id": getattr(request.user, "session_id", None)},
        ).data
        return Response(envelope(data))

class SessionDetailView(APIView):
    #: The caller's own account: open to customer-portal logins too.
    customer_portal = True

    def delete(self, request, pk):
        session = UserSession.objects.filter(pk=pk, user=request.user).first()
        if session is None:
            raise NotFound("That session no longer exists.")
        session.revoked_at = timezone.now()
        session.revoked_reason = "revoked_by_user"
        session.save(update_fields=["revoked_at", "revoked_reason"])
        return Response(status=status.HTTP_204_NO_CONTENT)

# ---------------------------------------------------------------------------
# api.md §3.1 -- Users
# ---------------------------------------------------------------------------
class UserViewSet(TenantModelViewSet):
    required_feature = "administration"
    queryset = User.objects.select_related("role", "reporting_manager", "party").all()
    serializer_class = UserSerializer
    audit_entity_type = "User"
    audit_label_field = "email"
    search_fields = ["name", "email", "phone", "department"]
    ordering_fields = ["name", "email", "created_at", "last_login_at", "status"]
    ordering = ["name"]
    filter_map = {
        "role": "role__name",
        "roleId": "role_id",
        "department": "department",
        "status": "status",
    }
    status_field = "status"
    default_date_field = "joined_date"
    permission_map = {
        "list": ["view_staff"],
        "retrieve": ["view_staff"],
        "create": ["create_staff"],
        "update": ["edit_staff"],
        "partial_update": ["edit_staff"],
        "destroy": ["delete_staff"],
        "activate": ["edit_staff"],
        "deactivate": ["edit_staff"],
        "unlock": ["edit_staff"],
        "reset_password": ["reset_staff_password"],
        "permissions": ["manage_roles"],
        "stats": ["view_staff"],
    }

    def get_queryset(self):
        qs = super().get_queryset()
        # Platform SuperAdmins live outside tenant staff lists, dropdowns, and seat stats.
        if self.action in ("list", "stats") or not getattr(self.request.user, "is_superuser", False):
            qs = qs.exclude(is_superuser=True)
        return qs

    # -- no-escalation rules -------------------------------------------------
    # ``edit_staff`` is an HR permission, not an access-control one. Without
    # these checks it could hand out the Administrator role or overwrite an
    # administrator's password and sign in as them.
    def _guard_target(self, target):
        """Only an administrator may change an administrator's account, and
        nobody may change an account that holds more than they do."""
        actor = self.request.user
        if actor.is_superuser:
            return
        if target.is_superuser:
            raise PermissionDenied(
                "Only a superuser can change a superuser account.", code="SUPERUSER_ONLY"
            )
        target_permissions = target.effective_permissions()
        if has_permission(actor, "manage_roles"):
            beyond = sorted(target_permissions - granted_permissions(actor))
            if beyond:
                raise PermissionDenied(
                    "You cannot change an account with permissions you don't hold.",
                    code="manage_roles",
                    detail=f"'{target.name}' also holds: {', '.join(beyond)}.",
                )
            return
        if "manage_roles" in target_permissions:
            raise PermissionDenied(
                "Only an administrator can change an administrator's account.",
                code="manage_roles",
            )

    def _guard_role(self, role):
        """A role may only be handed out by someone who holds all of it --
        ``manage_roles`` included, or a partial administrator could assign
        the Administrator role to themselves."""
        actor = self.request.user
        if role is None or actor.is_superuser:
            return
        beyond = sorted(role.permission_ids() - granted_permissions(actor))
        if beyond:
            raise PermissionDenied(
                "You cannot assign a role with permissions you don't hold.",
                code="manage_roles",
                detail=f"Role '{role.name}' also grants: {', '.join(beyond)}.",
            )

    def _guard_password(self, target, validated_data):
        """Setting someone else's password is a reset, not a profile edit."""
        if not validated_data.get("password"):
            return
        if target is not None and target.pk == self.request.user.pk:
            return
        actor = self.request.user
        if actor.is_superuser or has_permission(actor, "manage_roles"):
            return
        require_permission(self.request.user, "reset_staff_password")

    def _guard_email(self, target, validated_data):
        """Prevent non-admins from hijacking a colleague's login email."""
        new_email = validated_data.get("email")
        if not new_email or new_email.strip().lower() == (target.email or "").strip().lower():
            return
        if target.pk == self.request.user.pk:
            return
        actor = self.request.user
        if actor.is_superuser or has_permission(actor, "manage_roles"):
            return
        raise PermissionDenied(
            "Only an administrator can change another user's login email.",
            code="manage_roles",
        )

    def create(self, request, *args, **kwargs):
        # A tenant admin (``create_staff``, checked by ``permission_map``) adds
        # their own employees; the plan's seat limit is the ceiling. Checked
        # here to fail fast, and again under a lock in ``perform_create``.
        self._check_seat_limit()
        return super().create(request, *args, **kwargs)

    def _check_seat_limit(self, *, lock=False):
        from .models import Client
        from .plans import check_user_seat_limit

        clients = Client.objects.filter(pk=self.get_client_id())
        if lock:
            # Serialise concurrent creates in one tenant so two requests
            # cannot both take the last free seat.
            clients = clients.select_for_update()
        client = clients.first()
        if client is None:
            raise NotFound()
        allowed, reason = check_user_seat_limit(client)
        if not allowed:
            raise PermissionDenied(reason, code="USER_SEAT_LIMIT")

    @transaction.atomic
    def perform_create(self, serializer):
        self._check_seat_limit(lock=True)
        self._guard_role(serializer.validated_data.get("role"))
        user = super().perform_create(serializer)
        ensure_department(user.client_id, user.department, self.request.user)
        self._link_employee(user, created=True)
        return user

    @transaction.atomic
    def perform_update(self, serializer):
        instance = serializer.instance
        self._guard_target(instance)
        if "role" in serializer.validated_data:
            new_role = serializer.validated_data["role"]
            if (new_role.pk if new_role else None) != instance.role_id:
                self._guard_role(new_role)
        self._guard_password(instance, serializer.validated_data)
        self._guard_email(instance, serializer.validated_data)
        if (
            serializer.validated_data.get("status") == "Active"
            and instance.status != "Active"
        ):
            # Reactivating takes a seat, like creating does.
            self._check_seat_limit(lock=True)
        before = user_link.capture(instance, user_link.USER_FIELDS) if user_link else None
        previous_employee = instance.employee_id
        user = super().perform_update(serializer)
        if "department" in serializer.validated_data:
            ensure_department(user.client_id, user.department, self.request.user)
        if not user_link:
            return user
        if user.employee_id != previous_employee:
            self._link_employee(user)
        else:
            changed = user_link.changed_fields(user, before, user_link.USER_FIELDS)
            if changed:
                user_link.push_user_to_employee(user, changed)
        return user

    def _link_employee(self, user, *, created=False):
        """Keep the login and its HRMS employee record as one person.

        A new staff login with no matching employee gets one, the way HRMS's
        "Create Administration Login Account" makes a login for a new employee
        (``createEmployee: false`` opts out). A fresh link takes HR's values.
        """
        if user_link is None:
            return
        employee = user_link.linked_employee(user)
        if employee is not None:
            user_link.reconcile(user, employee)
            self.write_audit(
                "link_employee", user,
                description=f"Linked to employee {employee.employee_code}",
            )
            return
        wants_record = self.request.data.get("createEmployee", True) not in (False, "false", "0", 0)
        if created and wants_record and not user.is_customer:
            employee = user_link.create_employee_for(user, actor=self.request.user)
            user.employee_id = employee.id
            user.save(update_fields=["employee_id", "updated_at"])
            self.write_audit(
                "provision_employee", user,
                description=f"Employee record {employee.employee_code} created",
            )

    def get_aggregates(self, queryset):
        """api.md §3.1 -- "KPI tiles: total, active, inactive, admins"."""
        rows = queryset.aggregate(
            total=Count("id"),
            active=Count("id", filter=Q(status="Active")),
            inactive=Count("id", filter=Q(status="Inactive")),
            admins=Count(
            "id",
            filter=(
                Q(role__code__in=["AD", "ADM", "ADMIN"])
                | Q(role__name__icontains="admin")
            ),
        ),
        )
        return rows

    def perform_destroy(self, instance):
        """api.md §3.1 -- soft delete (``status: Deleted``)."""
        self._guard_target(instance)
        instance.status = "Deleted"
        instance.is_active = False
        instance.save(update_fields=["status", "is_active"])
        UserSession.objects.filter(user=instance, revoked_at__isnull=True).update(
            revoked_at=timezone.now(), revoked_reason="user_deleted"
        )
        super().perform_destroy(instance)

    @action(detail=False, methods=["get"], url_path="stats")
    def stats(self, request):
        return Response(self.get_aggregates(self.filter_queryset(self.get_queryset())))

    @action(detail=True, methods=["post"])
    def activate(self, request, pk=None):
        user = self.get_object()
        self._guard_target(user)
        with transaction.atomic():
            if user.status != "Active":
                self._check_seat_limit(lock=True)
            user.status = "Active"
            user.is_active = True
            user.save(update_fields=["status", "is_active"])
        self.write_audit("activate", user, description="Account activated")
        return Response(self.get_serializer(user).data)

    @action(detail=True, methods=["post"])
    def deactivate(self, request, pk=None):
        """api.md §3.1 -- ``status: Inactive``, revoke sessions."""
        user = self.get_object()
        self._guard_target(user)
        if user.id == request.user.id:
            raise Conflict(
                "You cannot deactivate your own account.", code="SELF_DEACTIVATION"
            )
        with transaction.atomic():
            user.status = "Inactive"
            user.is_active = False
            user.save(update_fields=["status", "is_active"])
            UserSession.objects.filter(user=user, revoked_at__isnull=True).update(
                revoked_at=timezone.now(), revoked_reason="user_deactivated"
            )
            self.write_audit("deactivate", user, description="Account deactivated")
        return Response(self.get_serializer(user).data)

    @action(detail=True, methods=["post"], url_path="reset-password")
    def reset_password(self, request, pk=None):
        user = self.get_object()
        self._guard_target(user)

        otp = f"{secrets.randbelow(900000) + 100000:06d}"
        PasswordResetOTP.objects.filter(user=user, used_at__isnull=True).update(used_at=timezone.now())
        PasswordResetOTP.objects.create(
            user=user,
            email=user.email,
            otp_hash=_hash_otp(user.id, otp),
            expires_at=timezone.now() + timedelta(minutes=30),
        )

        token = secrets.token_urlsafe(48)
        PasswordResetToken.objects.create(
            user=user, token_hash=_hash(token), expires_at=timezone.now() + timedelta(hours=24)
        )
        send_password_reset_otp_email(
            email=user.email,
            otp=otp,
            user_name=getattr(user, "name", "") or "",
            expiry_minutes=30,
        )
        self.write_audit("reset_password", user, description="Admin-triggered password reset")
        import logging

        logging.getLogger(__name__).info("Admin reset OTP dispatched for %s", user.email)
        return Response({"message": f"A password reset verification code has been sent to {user.email}."})

    @action(detail=True, methods=["post"], url_path="unlock")
    def unlock(self, request, pk=None):
        """Administrator unlocks a temporarily locked account."""
        user = self.get_object()
        self._guard_target(user)
        user.failed_login_count = 0
        user.locked_until = None
        user.save(update_fields=["failed_login_count", "locked_until"])
        self.write_audit("unlock", user, description="Account unlocked by administrator")
        return Response({"message": f"Account for {user.email} has been unlocked."})

    @action(detail=True, methods=["get", "post"], url_path="permissions")
    def permissions(self, request, pk=None):
        """Per-user overrides on top of the role (api.md §3.1)."""
        from .plans import plan_allowed_permission_ids

        user = self.get_object()
        plan_allowed = (
            plan_allowed_permission_ids(user.client_id)
            if user.client_id
            else set(Permission.objects.values_list("id", flat=True))
        )
        if request.method == "GET":
            overrides = UserPermission.objects.filter(user=user)
            role_perms = (
                sorted(user.role.permission_ids() & plan_allowed)
                if user.role_id and user.role.is_active
                else []
            )
            return Response(
                {
                    "effective": sorted(user.effective_permissions()),
                    "role": role_perms,
                    "grant": sorted(
                        o.permission_id for o in overrides if o.effect == "grant"
                    ),
                    "deny": sorted(o.permission_id for o in overrides if o.effect == "deny"),
                }
            )

        self._guard_target(user)
        serializer = UserPermissionOverrideSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        actor = request.user
        if not actor.is_superuser:
            grant_ids = set(serializer.validated_data.get("grant", []))
            outside_plan = sorted(grant_ids - plan_allowed)
            if outside_plan:
                raise PermissionDenied(
                    "Some permissions are not included in your current subscription plan.",
                    code="PLAN_FEATURE_DISABLED",
                    detail=f"Not in your plan: {', '.join(outside_plan)}.",
                )
            beyond = sorted(grant_ids - granted_permissions(actor))
            if beyond:
                raise PermissionDenied(
                    "You cannot grant permissions you don't hold.",
                    code="manage_roles",
                    detail=f"Not yours to grant: {', '.join(beyond)}.",
                )
        with transaction.atomic():
            UserPermission.objects.filter(user=user).delete()
            UserPermission.objects.bulk_create(
                [
                    UserPermission(user=user, permission_id=p, effect="grant")
                    for p in serializer.validated_data.get("grant", [])
                ]
                + [
                    UserPermission(user=user, permission_id=p, effect="deny")
                    for p in serializer.validated_data.get("deny", [])
                ]
            )
            self.write_audit(
                "permissions", user, after=serializer.validated_data,
                description="Permission overrides updated",
            )
        return Response({"effective": sorted(user.effective_permissions())})

# ---------------------------------------------------------------------------
# api.md §3.2 -- Roles and permissions
# ---------------------------------------------------------------------------
class RoleViewSet(TenantModelViewSet):
    required_feature = "administration"
    queryset = Role.objects.all()
    serializer_class = RoleSerializer
    audit_entity_type = "Role"
    audit_label_field = "name"
    search_fields = ["name", "code", "description"]
    ordering_fields = ["name", "code", "created_at"]
    ordering = ["name"]
    status_field = None
    permission_map = {
        # Whoever may create or edit staff picks a role on the user form, so
        # they may list the roles; only ``manage_roles`` may change one.
        "list": [("manage_roles", "create_staff", "edit_staff")],
        "read": ["manage_roles"],
        "write": ["manage_roles"],
        "activate": ["manage_roles"],
        "deactivate": ["manage_roles"],
    }

    def get_queryset(self):
        return super().get_queryset().annotate(
            user_count=Count("users", filter=Q(users__deleted_at__isnull=True))
        )

    # -- no-escalation rules -------------------------------------------------
    # ``manage_roles`` alone must not be a way to every permission: a role
    # can only be given what its editor holds, and a role that grants more
    # than its editor holds is out of their reach.
    def _guard_role_change(self, role, requested):
        from .plans import plan_allowed_permission_ids

        actor = self.request.user
        client_id = getattr(self.request, "client_id", None)
        if not actor.is_superuser and client_id and requested is not None:
            outside_plan = sorted(set(requested) - plan_allowed_permission_ids(client_id))
            if outside_plan:
                raise PermissionDenied(
                    "Some permissions are not included in your current subscription plan.",
                    code="PLAN_FEATURE_DISABLED",
                    detail=f"Not in your plan: {', '.join(outside_plan)}.",
                )
        if (
            role is not None
            and role.pk == actor.role_id
            and "manage_roles" in role.permission_ids()
            and requested is not None
            and "manage_roles" not in requested
            and not UserPermission.objects.filter(
                user=actor, permission_id="manage_roles", effect="grant"
            ).exists()
        ):
            raise Conflict(
                "You cannot remove 'Manage roles' from your own role.",
                code="SELF_LOCKOUT",
                detail="You would lose access to this screen. Ask another administrator.",
            )
        if actor.is_superuser or (actor.role and actor.role.code in ("AD", "FC")):
            return
        held = granted_permissions(actor)
        if role is not None:
            beyond = sorted(role.permission_ids() - held)
            if beyond:
                raise PermissionDenied(
                    "You cannot change a role with permissions you don't hold.",
                    code="manage_roles",
                    detail=f"Role '{role.name}' also grants: {', '.join(beyond)}.",
                )
        if requested is None:
            return
        beyond = sorted(set(requested) - held)
        if beyond:
            raise PermissionDenied(
                "You cannot grant permissions you don't hold.",
                code="manage_roles",
                detail=f"Not yours to grant: {', '.join(beyond)}.",
            )

    def perform_create(self, serializer):
        self._guard_role_change(None, serializer.validated_data.get("selectedPermissions", []))
        return super().perform_create(serializer)

    def perform_update(self, serializer):
        instance = serializer.instance
        # An inactive role is read-only until it is activated again; a PATCH
        # that itself sets ``isActive: true`` is the activation, so it passes.
        if instance.is_active is False and serializer.validated_data.get("is_active") is not True:
            raise ValidationFailed(
                "Activate this role before editing it.",
                code="ROLE_INACTIVE",
                field_errors={"isActive": ["This role is inactive. Activate it to edit."]},
            )
        self._guard_role_change(
            instance, serializer.validated_data.get("selectedPermissions")
        )
        return super().perform_update(serializer)

    def check_delete_allowed(self, role):
        """api.md §3.2 -- 409 if users are attached unless ``?reassignTo=``."""
        attached = User.objects.filter(role=role, deleted_at__isnull=True)
        count = attached.count()
        if not count:
            return

        reassign_to = self.request.query_params.get("reassignTo")
        if not reassign_to:
            raise Conflict(
                f"{count} user{'s' if count != 1 else ''} still use this role.",
                code=Codes.IN_USE,
                detail="Pass ?reassignTo=<roleId> to move them to another role first.",
                payload={"userCount": count},
            )

        target = Role.objects.filter(
            pk=reassign_to, client_id=self.get_client_id(), deleted_at__isnull=True
        ).first()
        if target is None:
            raise ValidationFailed(
                "The role to reassign to was not found.",
                field_errors={"reassignTo": ["Unknown role id."]},
            )
        if target.pk == role.pk:
            raise ValidationFailed(
                "Reassign to a different role.",
                field_errors={"reassignTo": ["Cannot reassign to the role being deleted."]},
            )
        attached.update(role=target)

    def perform_destroy(self, instance):
        if instance.is_system:
            raise Conflict(
                "System roles cannot be deleted.", code="SYSTEM_ROLE"
            )
        self._guard_role_change(instance, None)
        super().perform_destroy(instance)

    @action(detail=True, methods=["post"])
    def duplicate(self, request, pk=None):
        """The UI's "Copy" action (api.md §3.2)."""
        source = self.get_object()
        self._guard_role_change(None, source.permission_ids())
        base_code = f"{source.code}-COPY"
        code, suffix = base_code, 1
        while Role.objects.filter(
            client_id=self.get_client_id(), code=code, deleted_at__isnull=True
        ).exists():
            suffix += 1
            code = f"{base_code}{suffix}"

        with transaction.atomic():
            clone = Role.objects.create(
                client_id=self.get_client_id(),
                code=code,
                name=request.data.get("name") or f"{source.name} (Copy)",
                description=source.description,
                is_system=False,
                created_by=request.user,
                updated_by=request.user,
            )
            RolePermission.objects.bulk_create(
                [
                    RolePermission(role=clone, permission_id=permission_id)
                    for permission_id in source.permission_ids()
                ]
            )
            self.write_audit("duplicate", clone, description=f"Duplicated from {source.name}")
        clone.user_count = 0
        return Response(self.get_serializer(clone).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"])
    def activate(self, request, pk=None):
        role = self.get_object()
        self._guard_role_change(role, role.permission_ids())
        role.is_active = True
        role.save(update_fields=["is_active", "updated_at"])
        self.write_audit("activate", role, description=f"Role '{role.name}' activated")
        return Response(self.get_serializer(role).data)

    @action(detail=True, methods=["post"])
    def deactivate(self, request, pk=None):
        role = self.get_object()
        actor = request.user
        if role.pk == actor.role_id:
            raise Conflict("You cannot deactivate your own role.", code="SELF_DEACTIVATION")
        if role.code in ("AD", "FC"):
            raise Conflict("Administrator and Founder roles cannot be deactivated.", code="ADMIN_ROLE")
        self._guard_role_change(role, role.permission_ids())
        role.is_active = False
        role.save(update_fields=["is_active", "updated_at"])
        self.write_audit("deactivate", role, description=f"Role '{role.name}' deactivated")
        return Response(self.get_serializer(role).data)

class DepartmentViewSet(TenantModelViewSet):
    """Administration -> Departments (``/api/v1/admin/departments/``).

    Any tenant user with a role may list departments -- the user form, task
    masters, stage tasks and task allocation all offer them as a picker. Those
    who maintain staff or the CRM pipeline may add / rename / deactivate /
    delete one, so a department can be created inline where it is needed.
    """

    queryset = Department.objects.all()
    serializer_class = DepartmentSerializer
    audit_entity_type = "Department"
    audit_label_field = "name"
    search_fields = ["name", "description"]
    ordering_fields = ["name", "created_at", "updated_at"]
    ordering = ["name"]
    filter_map = {"isActive": "is_active"}
    status_field = None
    permission_map = {
        "write": [("manage_roles", "create_staff", "edit_staff", "manage_pipeline")],
    }

    #: Free-text ``department`` columns that hold a department *name*; a
    #: rename is carried over to them so nothing is orphaned.
    _NAME_REFERENCES = (
        ("accounts", "User"),
        ("crm", "MasterTask"),
        ("crm", "StageTask"),
    )

    def get_queryset(self):
        queryset = super().get_queryset()
        status_param = (self.request.query_params.get("status") or "").strip().lower()
        if status_param == "active":
            queryset = queryset.filter(is_active=True)
        elif status_param == "inactive":
            queryset = queryset.filter(is_active=False)
        return queryset

    def _referencing_querysets(self, client_id, name):
        from django.apps import apps as django_apps

        for app_label, model_name in self._NAME_REFERENCES:
            try:
                model = django_apps.get_model(app_label, model_name)
            except LookupError:
                continue
            rows = model.objects.filter(client_id=client_id, department__iexact=name)
            if hasattr(model, "deleted_at"):
                rows = rows.filter(deleted_at__isnull=True)
            yield model, rows

    def after_update(self, instance, before):
        old_name = (before or {}).get("name")
        if old_name and old_name != instance.name:
            for _model, rows in self._referencing_querysets(instance.client_id, old_name):
                rows.update(department=instance.name)

    def check_delete_allowed(self, department):
        in_use = User.objects.filter(
            client_id=department.client_id,
            department__iexact=department.name,
            deleted_at__isnull=True,
        ).count()
        if in_use:
            raise Conflict(
                f"{in_use} user{'s' if in_use != 1 else ''} still belong to this department.",
                code=Codes.IN_USE,
                detail="Move them to another department (or deactivate this one) first.",
                payload={"userCount": in_use},
            )


class PermissionCatalogueView(APIView):
    """``GET /admin/permissions/`` -- modules -> groups -> permissions."""

    permission_classes = [HasModulePermission]
    required_permissions = ["manage_roles"]

    def get(self, request):
        from .permission_catalogue import is_permission_allowed_for_features
        from .plans import resolve_client_features_by_id

        allowed_features = None
        if not getattr(request.user, "is_superuser", False) and getattr(
            request, "client_id", None
        ):
            allowed_features = resolve_client_features_by_id(request.client_id)

        flat = request.query_params.get("flat") == "true"
        if flat:
            qs = Permission.objects.all()
            if allowed_features is not None:
                allowed_ids = [
                    p.id
                    for p in qs
                    if is_permission_allowed_for_features(p.id, allowed_features)
                ]
                qs = Permission.objects.filter(id__in=allowed_ids)
            rows = PermissionSerializer(qs, many=True).data
            return Response(envelope(rows))
        return Response({"modules": grouped_catalogue(allowed_features=allowed_features)})

# ---------------------------------------------------------------------------
# api.md §3.3 -- Clients (tenants)
# ---------------------------------------------------------------------------
class ClientViewSet(TenantModelViewSet):
    """Administration -> Clients.

    A tenant can only see and edit itself; the list is therefore its own row.
    Managing *other* tenants is a platform-operator concern and deliberately
    outside this tenant-scoped API.
    """

    required_feature = "administration"
    queryset = Client.objects.all()
    serializer_class = ClientSerializer
    audit_entity_type = "Client"
    audit_label_field = "name"
    search_fields = ["name", "contact_name", "contact_email", "industry"]
    ordering = ["name"]
    filter_soft_deleted = False
    permission_map = {"read": ["menu_admin"], "write": ["manage_company_profile"]}

    def get_queryset(self):
        client_id = self.get_client_id()
        if client_id is None:
            return Client.objects.none()
        return Client.objects.filter(pk=client_id)

    def create_defaults(self):
        return {}

    def create(self, request, *args, **kwargs):
        raise PermissionDenied(
            "Tenants are provisioned by the platform operator.",
            code="TENANT_PROVISIONING",
        )

    @action(detail=True, methods=["get"])
    def deals(self, request, pk=None):
        """api.md §3.3 -- linked CRM deals."""
        from apps.crm.models import Deal
        from apps.crm.serializers import DealSerializer

        self.get_object()
        rows = Deal.objects.filter(client_id=pk, deleted_at__isnull=True).select_related(
            "party", "owner"
        )
        return Response(envelope(DealSerializer(rows, many=True).data))

    @action(detail=True, methods=["get"])
    def projects(self, request, pk=None):
        """api.md §3.3 -- PMS removed."""
        self.get_object()
        return Response(envelope([]))


class TenantSubscriptionRenewRequestView(APIView):
    """Tenant-facing subscription status and renewal request endpoint.

    Accessible even when the tenant's subscription has expired so that the
    tenant can view remaining days (0) and submit a renewal request to SuperAdmin.
    """

    customer_portal = False
    allow_expired_subscription = True

    def get(self, request):
        from .models import Plan
        from .plans import ensure_default_plans, get_subscription_state

        client = getattr(request, "client", None)
        if client is None:
            req_client_id = getattr(request, "client_id", None)
            if req_client_id and str(req_client_id) != str(getattr(request.user, "client_id", "")):
                with bypass_rls_context():
                    client = Client.objects.filter(pk=req_client_id, deleted_at__isnull=True).first()
        client = client or request.user.client
        with bypass_rls_context():
            ensure_default_plans()
            plans = list(
                Plan.objects.filter(is_active=True)
                .exclude(code__istartswith="qa-")
                .exclude(name__istartswith="QA")
                .order_by("sort_order", "price_monthly", "name")
                .values(
                    "id",
                    "code",
                    "name",
                    "description",
                    "price_monthly",
                    "price_yearly",
                    "currency",
                    "max_users",
                    "price_per_extra_user",
                )
            )
        formatted_plans = [
            {
                "id": str(p["id"]),
                "code": p["code"],
                "name": p["name"],
                "description": p["description"],
                "priceMonthly": float(p["price_monthly"]),
                "priceYearly": float(p["price_yearly"]),
                "currency": p["currency"],
                "maxUsers": p["max_users"],
                "pricePerExtraUser": float(p["price_per_extra_user"] or 0),
            }
            for p in plans
        ]
        return Response(
            {
                "subscription": get_subscription_state(client),
                "plans": formatted_plans,
            }
        )

    def post(self, request):
        from .models import Plan, PlanRenewalRequest, Subscription
        from .plans import ensure_default_plans, get_subscription_state, serialize_renewal_request

        client = getattr(request, "client", None)
        if client is None:
            req_client_id = getattr(request, "client_id", None)
            if req_client_id and str(req_client_id) != str(getattr(request.user, "client_id", "")):
                with bypass_rls_context():
                    client = Client.objects.filter(pk=req_client_id, deleted_at__isnull=True).first()
        client = client or request.user.client
        if client is None:
            raise ValidationFailed("No tenant workspace associated with this account.")

        with bypass_rls_context():
            ensure_default_plans()
            existing = PlanRenewalRequest.objects.filter(
                client=client, status="pending"
            ).first()
            if existing:
                raise ValidationFailed(
                    "A plan renewal request is already pending SuperAdmin confirmation.",
                    code="RENEWAL_ALREADY_PENDING",
                )

            sub = (
                Subscription.objects.filter(client=client)
                .select_related("plan")
                .first()
            )

            plan_id = request.data.get("plan_id") or request.data.get("planId")
            plan = None
            if plan_id:
                plan = Plan.objects.filter(pk=plan_id, is_active=True).first()
                if not plan:
                    raise ValidationFailed("Selected plan was not found or is inactive.")
            elif sub and sub.plan:
                plan = sub.plan
            else:
                plan = Plan.objects.filter(is_active=True).order_by("sort_order").first()

            if not plan:
                raise ValidationFailed("No active subscription plan is available.")

            billing_cycle = (
                request.data.get("billing_cycle")
                or request.data.get("billingCycle")
                or (sub.billing_cycle if sub else "monthly")
            )
            if billing_cycle not in ("monthly", "yearly"):
                raise ValidationFailed("Billing cycle must be 'monthly' or 'yearly'.")

            raw_days = request.data.get("duration_days") or request.data.get("durationDays")
            if raw_days is not None and raw_days != "":
                try:
                    duration_days = int(raw_days)
                    if duration_days < 1:
                        raise ValueError()
                except (TypeError, ValueError):
                    raise ValidationFailed("duration_days must be a positive integer.")
            else:
                duration_days = 365 if billing_cycle == "yearly" else 30

            tenant_notes = str(
                request.data.get("notes")
                or request.data.get("tenantNotes")
                or request.data.get("tenant_notes")
                or ""
            ).strip()

            req = PlanRenewalRequest.objects.create(
                client=client,
                subscription=sub,
                plan=plan,
                requested_by=request.user,
                billing_cycle=billing_cycle,
                duration_days=duration_days,
                status="pending",
                tenant_notes=tenant_notes,
            )

        record_audit(
            client=client.id,
            actor=request.user,
            action="plan_renewal_requested",
            entity_type="PlanRenewalRequest",
            entity_id=req.id,
            entity_label=f"{plan.name} ({billing_cycle})",
            description=f"Requested plan renewal for {plan.name} ({billing_cycle}, {duration_days} days)",
            ip=request_ip(request),
        )

        with bypass_rls_context():
            req = PlanRenewalRequest.objects.select_related(
                "client", "plan", "requested_by", "reviewed_by"
            ).get(pk=req.pk)

        return Response(
            {
                "renewalRequest": serialize_renewal_request(req),
                "subscription": get_subscription_state(client),
            },
            status=status.HTTP_201_CREATED,
        )
