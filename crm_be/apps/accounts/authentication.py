"""
JWT bearer authentication with tenant binding (api.md §1.2, §1.11).

The client reads the token from ``localStorage`` and sends
``Authorization: Bearer <token>``. On 401 it clears the stored token, so an
expired or invalid token must return **401, not 403** -- returning 403 would
leave the client retrying forever with a dead token.

Authentication is also where the tenant is resolved, because it is the only
place that has read the JWT. It stamps ``request.client_id`` and publishes the
tenant to the database session for RLS (db.md §1.3).
"""
from django.core.exceptions import ValidationError
from rest_framework_simplejwt.authentication import JWTAuthentication
from rest_framework_simplejwt.exceptions import (
    AuthenticationFailed as JWTAuthenticationFailed,
)
from rest_framework_simplejwt.exceptions import InvalidToken, TokenError

from apps.core.exceptions import NotAuthenticated
from apps.core.tenancy import bypass_rls_context, set_current_client_id

CLIENT_CLAIM = "client_id"
PERMISSIONS_CLAIM = "perms"
#: The ``user_sessions`` row a token was minted for (``build_tokens``).
SESSION_CLAIM = "sid"


class TenantJWTAuthentication(JWTAuthentication):
    def authenticate(self, request):
        try:
            result = super().authenticate(request)
        except (InvalidToken, TokenError, JWTAuthenticationFailed) as exc:
            raise NotAuthenticated(
                "Your session has expired. Please sign in again.",
                code="TOKEN_INVALID",
                detail=_token_error_text(exc),
            ) from exc

        if result is None:
            request.client_id = None
            return None

        user, token = result

        # Normal users are strictly locked to their own tenant.
        # Platform superusers may scope a request to any active tenant via the
        # `X-Tenant-Id` header or a superadmin-issued switched token.
        token_client_id = token.get(CLIENT_CLAIM) or str(user.client_id)
        header_client_id = request.headers.get("X-Tenant-Id") or request.headers.get("X-Client-Id")

        if user.is_superuser and (header_client_id or str(user.client_id) != str(token_client_id)):
            target_id = (header_client_id or token_client_id).strip()
            resolved_client_id = _resolve_superuser_tenant_id(target_id)
            if resolved_client_id is None:
                raise NotAuthenticated(
                    "Target tenant does not exist or is deleted.",
                    code="INVALID_TENANT",
                )
            request.client_id = resolved_client_id
            set_current_client_id(resolved_client_id)
        else:
            if str(user.client_id) != str(token_client_id):
                # The user was moved between tenants after the token was issued.
                raise NotAuthenticated(
                    "Your session is no longer valid. Please sign in again.",
                    code="TOKEN_INVALID",
                )
            request.client_id = user.client_id
            set_current_client_id(user.client_id)

        # Effective permissions are read from the database on every request,
        # not from the token's `perms` claim: a claim would keep a revoked
        # permission alive until the access token expired. The claim is still
        # minted for clients that read it, but it is never trusted here.
        user.permission_ids = user.effective_permissions()
        user.session_id = token.get(SESSION_CLAIM)
        return user, token

    def get_user(self, validated_token):
        try:
            with bypass_rls_context():
                user = super().get_user(validated_token)
        except (InvalidToken, JWTAuthenticationFailed) as exc:
            raise NotAuthenticated(
                "Your session has expired. Please sign in again.", code="TOKEN_INVALID"
            ) from exc

        if user.deleted_at is not None or user.status == "Deleted":
            raise NotAuthenticated("This account no longer exists.", code="TOKEN_INVALID")

        # A suspended or cancelled workspace stops at once, not when its access
        # tokens expire. Platform superusers are exempt, so suspending their
        # home tenant cannot lock them out of reactivating it.
        if not user.is_superuser and not _tenant_is_active(user.client_id):
            raise NotAuthenticated("This workspace is not active.", code="TENANT_INACTIVE")

        # A signed-out session must stop working now, not when its access
        # token expires: logout, "sign out other devices", a password change
        # and deactivation all revoke the session row this token points at.
        # Here rather than in authenticate() so the Socket.IO handshake
        # (apps/core/realtime.py) gets the same check.
        session_id = validated_token.get(SESSION_CLAIM)
        if session_id and not _session_is_live(session_id, user):
            raise NotAuthenticated(
                "Your session has been signed out. Please sign in again.",
                code="TOKEN_REVOKED",
            )
        return user


def _token_error_text(exc):
    """A plain-text reason from a simplejwt error.

    ``str(exc)`` on these is the repr of a dict of ``ErrorDetail`` objects,
    which must never reach a response body.
    """
    detail = getattr(exc, "detail", None)
    if isinstance(detail, dict):
        messages = detail.get("messages") or []
        for entry in messages:
            if isinstance(entry, dict) and entry.get("message"):
                return str(entry["message"])
        if detail.get("detail"):
            return str(detail["detail"])
        return "Token is invalid or expired."
    if isinstance(detail, (list, tuple)):
        return str(detail[0]) if detail else "Token is invalid or expired."
    if detail:
        return str(detail)
    return str(exc.args[0]) if exc.args and isinstance(exc.args[0], str) else "Token is invalid or expired."


def _session_is_live(session_id, user):
    from django.utils import timezone

    from .models import UserSession

    try:
        from apps.core.tenancy import bypass_rls_context
        with bypass_rls_context():
            return UserSession.objects.filter(
                pk=session_id,
                user=user,
                revoked_at__isnull=True,
                expires_at__gt=timezone.now(),
            ).exists()
    except (ValueError, ValidationError):
        # Not a UUID -- not a session this server issued.
        return False


def _tenant_is_active(client_id):
    from apps.core.tenancy import bypass_rls_context

    from .models import Client

    with bypass_rls_context():
        return Client.objects.filter(
            pk=client_id, status="Active", deleted_at__isnull=True
        ).exists()


def _resolve_superuser_tenant_id(raw_client_id):
    """Validate and return a non-deleted Client UUID for superuser tenant switching."""
    import uuid as _uuid

    from apps.core.tenancy import bypass_rls_context
    from .models import Client

    try:
        parsed = _uuid.UUID(str(raw_client_id))
    except (ValueError, TypeError):
        return None

    with bypass_rls_context():
        client = Client.objects.filter(pk=parsed, deleted_at__isnull=True).only("id").first()
    return client.id if client else None


def build_tokens(user, *, session=None, client_id=None):
    """Mint the access/refresh pair returned by ``/auth/login/``."""
    from rest_framework_simplejwt.tokens import RefreshToken

    effective_client_id = str(client_id or user.client_id)
    refresh = RefreshToken.for_user(user)
    refresh[CLIENT_CLAIM] = effective_client_id
    refresh[PERMISSIONS_CLAIM] = sorted(user.effective_permissions())
    if session is not None:
        refresh[SESSION_CLAIM] = str(session.id)

    access = refresh.access_token
    access[CLIENT_CLAIM] = effective_client_id
    access[PERMISSIONS_CLAIM] = refresh[PERMISSIONS_CLAIM]
    if session is not None:
        access[SESSION_CLAIM] = str(session.id)

    return {"access": str(access), "refresh": str(refresh)}
