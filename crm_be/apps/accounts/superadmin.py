"""Platform super-admin endpoints for managing SaaS tenants, plans, subscriptions, and platform overview."""
from datetime import timedelta
from decimal import Decimal

from django.db import transaction
from django.db.models import Count, Q
from django.utils import timezone
from django.utils.text import slugify
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import BasePermission
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.exceptions import NotAuthenticated, NotFound, PermissionDenied, ValidationFailed
from apps.core.pagination import envelope
from apps.core.tenancy import bypass_rls_context, tenant_context
from apps.core.tenant_setup import bootstrap_configuration
from apps.core.validators import validate_email_format, validate_phone_number
from apps.crm.models import Lead

from .authentication import build_tokens
from .models import CatalogItemPrice, Client, Permission, Plan, PlanRenewalRequest, Role, Subscription, SubscriptionHistory, User, UserSession
from .permission_catalogue import grouped_catalogue, seed_roles, sync_permissions
from .plans import (
    SAAS_FEATURE_CATALOGUE,
    calendar_days_delta,
    classify_plan_change_event,
    ensure_default_plans,
    get_effective_feature_catalogue,
    get_effective_feature_prices,
    get_effective_integration_categories,
    get_effective_integration_prices,
    get_subscription_state,
    record_subscription_history,
    serialize_renewal_request,
)
from .serializers import ClientSerializer, DUPLICATE_EMAIL_MESSAGE, RoleSerializer, UserSerializer


FREE_PLAN_ERROR = (
    "Free subscription plans (price_monthly and price_yearly both zero) are not "
    "allowed. Set a positive price or contact the platform team to configure a complimentary plan."
)


class IsPlatformSuperAdmin(BasePermission):
    """Allow access only to active platform superusers (``is_superuser=True``)."""

    def has_permission(self, request, view):
        user = getattr(request, "user", None)
        if user is None or not getattr(user, "is_authenticated", False):
            raise NotAuthenticated()
        if getattr(user, "status", "Active") != "Active" or getattr(user, "deleted_at", None) is not None:
            raise PermissionDenied("This account is not active.", code="ACCOUNT_INACTIVE")
        if not getattr(user, "is_superuser", False):
            raise PermissionDenied(
                "Platform super-admin access is required.",
                code="SUPERADMIN_REQUIRED",
            )
        return True


# ---------------------------------------------------------------------------
# Serializers
# ---------------------------------------------------------------------------
class PlanSerializer(serializers.ModelSerializer):
    priceMonthly = serializers.DecimalField(source="price_monthly", max_digits=12, decimal_places=2)
    priceYearly = serializers.DecimalField(source="price_yearly", max_digits=12, decimal_places=2)
    maxUsers = serializers.IntegerField(source="max_users")
    pricePerExtraUser = serializers.DecimalField(
        source="price_per_extra_user", max_digits=12, decimal_places=2, required=False
    )
    maxLeads = serializers.IntegerField(source="max_leads")
    maxStorageMb = serializers.IntegerField(source="max_storage_mb")
    featurePrices = serializers.JSONField(source="feature_prices", required=False)
    allowedIntegrations = serializers.ListField(
        child=serializers.CharField(), source="allowed_integrations", required=False, allow_null=True
    )
    integrationPrices = serializers.JSONField(source="integration_prices", required=False)
    isActive = serializers.BooleanField(source="is_active", required=False)
    sortOrder = serializers.IntegerField(source="sort_order", required=False)
    tenantCount = serializers.SerializerMethodField()
    createdAt = serializers.DateTimeField(source="created_at", read_only=True)
    updatedAt = serializers.DateTimeField(source="updated_at", read_only=True)

    class Meta:
        model = Plan
        fields = [
            "id",
            "code",
            "name",
            "description",
            "priceMonthly",
            "priceYearly",
            "currency",
            "maxUsers",
            "pricePerExtraUser",
            "maxLeads",
            "maxStorageMb",
            "features",
            "featurePrices",
            "allowedIntegrations",
            "integrationPrices",
            "isActive",
            "sortOrder",
            "tenantCount",
            "createdAt",
            "updatedAt",
        ]

    def validate(self, attrs):
        price_monthly = attrs.get(
            "price_monthly",
            self.instance.price_monthly if self.instance is not None else None,
        )
        price_yearly = attrs.get(
            "price_yearly",
            self.instance.price_yearly if self.instance is not None else None,
        )
        if price_monthly is not None and price_monthly < 0:
            raise serializers.ValidationError(
                {"priceMonthly": "Monthly price cannot be negative."}
            )
        if price_yearly is not None and price_yearly < 0:
            raise serializers.ValidationError(
                {"priceYearly": "Yearly price cannot be negative."}
            )
        if price_monthly == 0 and price_yearly == 0:
            raise serializers.ValidationError(FREE_PLAN_ERROR)
        return attrs

    def get_tenantCount(self, plan):
        return plan.subscriptions.filter(client__deleted_at__isnull=True).count()


class SubscriptionSerializer(serializers.ModelSerializer):
    planId = serializers.UUIDField(source="plan_id", read_only=True)
    planCode = serializers.CharField(source="plan.code", read_only=True)
    planName = serializers.CharField(source="plan.name", read_only=True)
    billingCycle = serializers.CharField(source="billing_cycle")
    customPrice = serializers.DecimalField(
        source="custom_price", max_digits=12, decimal_places=2, allow_null=True, required=False
    )
    effectiveMonthlyPrice = serializers.SerializerMethodField()
    trialEndsAt = serializers.DateTimeField(source="trial_ends_at", allow_null=True, required=False)
    currentPeriodStart = serializers.DateTimeField(source="current_period_start", required=False)
    currentPeriodEnd = serializers.DateTimeField(source="current_period_end", allow_null=True, required=False)
    extraTimeUntil = serializers.DateTimeField(source="extra_time_until", allow_null=True, required=False)
    extraTimeNote = serializers.CharField(source="extra_time_note", allow_blank=True, required=False)
    extraUsers = serializers.IntegerField(source="extra_users", required=False)
    maxUsers = serializers.SerializerMethodField()
    totalAllowedUsers = serializers.SerializerMethodField()
    pricePerExtraUser = serializers.SerializerMethodField()
    extraUsersMonthlyCost = serializers.SerializerMethodField()
    extraFeatures = serializers.JSONField(source="extra_features", required=False)
    remainingDays = serializers.SerializerMethodField()
    isExpired = serializers.SerializerMethodField()
    isInExtraTime = serializers.SerializerMethodField()
    effectiveEnd = serializers.SerializerMethodField()
    effectiveStatus = serializers.SerializerMethodField()
    allowedIntegrations = serializers.ListField(
        child=serializers.CharField(), source="allowed_integrations", required=False, allow_null=True
    )

    class Meta:
        model = Subscription
        fields = [
            "id",
            "planId",
            "planCode",
            "planName",
            "status",
            "effectiveStatus",
            "billingCycle",
            "customPrice",
            "effectiveMonthlyPrice",
            "trialEndsAt",
            "currentPeriodStart",
            "currentPeriodEnd",
            "extraTimeUntil",
            "extraTimeNote",
            "effectiveEnd",
            "remainingDays",
            "isExpired",
            "isInExtraTime",
            "extraUsers",
            "maxUsers",
            "totalAllowedUsers",
            "pricePerExtraUser",
            "extraUsersMonthlyCost",
            "extraFeatures",
            "allowedIntegrations",
            "notes",
        ]

    def _state(self, sub):
        cached = getattr(sub, "_cached_state", None)
        if cached is None:
            cached = get_subscription_state(sub.client_id, include_requests=False)
            sub._cached_state = cached
        return cached

    def get_remainingDays(self, sub):
        return self._state(sub)["remainingDays"]

    def get_isExpired(self, sub):
        return self._state(sub)["isExpired"]

    def get_isInExtraTime(self, sub):
        return self._state(sub)["isInExtraTime"]

    def get_effectiveEnd(self, sub):
        return self._state(sub)["effectiveEnd"]

    def get_effectiveStatus(self, sub):
        return self._state(sub)["status"]

    def get_maxUsers(self, sub):
        return int(getattr(sub.plan, "max_users", 0) or 0) if sub.plan_id else 0

    def get_totalAllowedUsers(self, sub):
        max_u = self.get_maxUsers(sub)
        if max_u <= 0:
            return 0
        return max_u + int(getattr(sub, "extra_users", 0) or 0)

    def get_pricePerExtraUser(self, sub):
        return float(getattr(sub.plan, "price_per_extra_user", 0) or 0) if sub.plan_id else 0.0

    def get_extraUsersMonthlyCost(self, sub):
        if self.get_maxUsers(sub) <= 0:
            return 0.0
        extra_u = int(getattr(sub, "extra_users", 0) or 0)
        return round(extra_u * self.get_pricePerExtraUser(sub), 2)

    def get_effectiveMonthlyPrice(self, sub):
        if sub.custom_price is not None:
            return float(sub.custom_price)
        base = (
            round(float(sub.plan.price_yearly) / 12.0, 2)
            if sub.billing_cycle == "yearly"
            else float(sub.plan.price_monthly)
        )
        extra_features = getattr(sub, "extra_features", None) or {}
        plan_features = getattr(sub.plan, "features", None) or {}
        plan_prices = getattr(sub.plan, "feature_prices", None) or {}
        addon_total = 0.0
        if isinstance(extra_features, dict):
            default_feat_prices = get_effective_feature_prices()
            for key, enabled in extra_features.items():
                if enabled and not plan_features.get(key):
                    addon_total += float(
                        plan_prices.get(key, default_feat_prices.get(key, 0))
                    )
        seat_addon = self.get_extraUsersMonthlyCost(sub)
        # Add pricing for any extra integrations granted on the subscription
        # that aren't already included in the base plan.
        integration_addon = 0.0
        sub_allowed = getattr(sub, "allowed_integrations", None) or []
        plan_allowed = getattr(sub.plan, "allowed_integrations", None) or []
        if sub_allowed and "*" not in plan_allowed and "none" not in sub_allowed:
            default_int_prices = get_effective_integration_prices()
            plan_int_prices = getattr(sub.plan, "integration_prices", None) or {}
            plan_allowed_set = {str(k).strip().lower() for k in plan_allowed if str(k).strip()}
            if "*" in sub_allowed:
                extra_keys = [
                    k for k in default_int_prices.keys() if k not in plan_allowed_set
                ]
            else:
                extra_keys = [
                    str(k).strip().lower()
                    for k in sub_allowed
                    if str(k).strip() and str(k).strip().lower() not in plan_allowed_set
                ]
            for key in extra_keys:
                integration_addon += float(
                    plan_int_prices.get(key, default_int_prices.get(key, 0))
                )
        return round(base + addon_total + seat_addon + integration_addon, 2)


class SuperAdminClientDetailSerializer(ClientSerializer):
    subscription = serializers.SerializerMethodField()

    class Meta(ClientSerializer.Meta):
        fields = ClientSerializer.Meta.fields + ["subscription"]

    def get_subscription(self, client):
        sub = getattr(client, "subscription", None)
        if not sub:
            return None
        return SubscriptionSerializer(sub).data


class SuperAdminClientCreateSerializer(serializers.Serializer):
    """Payload to create and provision a new SaaS tenant with its initial admin & subscription."""

    name = serializers.CharField(max_length=200)
    slug = serializers.SlugField(max_length=120, required=False, allow_blank=True)
    plan = serializers.CharField(max_length=80, required=False, default="Starter")
    plan_id = serializers.UUIDField(required=False, allow_null=True)
    billing_cycle = serializers.ChoiceField(
        choices=Subscription.BILLING_CYCLES, required=False, default="monthly"
    )
    subscription_status = serializers.ChoiceField(
        choices=Subscription.STATUSES, required=False, default="active"
    )
    duration_days = serializers.IntegerField(min_value=1, max_value=3650, required=False, default=30)
    custom_price = serializers.DecimalField(
        max_digits=12, decimal_places=2, required=False, allow_null=True
    )
    extra_users = serializers.IntegerField(min_value=0, required=False, default=0)
    status = serializers.ChoiceField(choices=Client.STATUSES, required=False, default="Active")
    timezone = serializers.CharField(max_length=80, required=False, default="Asia/Kolkata")
    currency = serializers.CharField(max_length=3, required=False, default="INR")
    fy_start_month = serializers.IntegerField(min_value=1, max_value=12, required=False, default=4)

    contact_name = serializers.CharField(required=False, allow_blank=True, allow_null=True)
    contact_email = serializers.EmailField(required=False, allow_blank=True, allow_null=True)
    contact_phone = serializers.CharField(required=False, allow_blank=True, allow_null=True)
    industry = serializers.CharField(required=False, allow_blank=True, allow_null=True)
    notes = serializers.CharField(required=False, allow_blank=True, allow_null=True)
    is_demo = serializers.BooleanField(required=False, default=False)

    admin_name = serializers.CharField(max_length=150, required=False, default="Administrator")
    admin_email = serializers.EmailField()
    admin_password = serializers.CharField(write_only=True, min_length=8)
    allowed_integrations = serializers.ListField(
        child=serializers.CharField(), required=False, allow_null=True, default=None
    )

    def validate_name(self, value):
        cleaned = (value or "").strip()
        if not cleaned:
            raise serializers.ValidationError("Company / Tenant Name is required.")
        with bypass_rls_context():
            if Client.objects.filter(name__iexact=cleaned, deleted_at__isnull=True).exists():
                raise serializers.ValidationError("A tenant with this name already exists.")
        return cleaned

    def validate_slug(self, value):
        cleaned = slugify(value or "")
        if cleaned:
            with bypass_rls_context():
                if Client.objects.filter(slug=cleaned).exists():
                    raise serializers.ValidationError("A company with this slug already exists.")
        return cleaned

    def validate_contact_email(self, value):
        if value is None or not str(value).strip():
            return "" if value is not None else None
        try:
            cleaned = validate_email_format(value, "contact_email", required=False)
        except serializers.ValidationError as exc:
            detail = exc.detail
            msg = next(iter(detail.values())) if isinstance(detail, dict) else detail
            raise serializers.ValidationError(msg[0] if isinstance(msg, list) else str(msg))
        with bypass_rls_context():
            if Client.objects.filter(contact_email__iexact=cleaned, deleted_at__isnull=True).exists():
                raise serializers.ValidationError("This contact email is already used by another tenant.")
        return cleaned

    def validate_contact_phone(self, value):
        if value is None or not str(value).strip():
            return "" if value is not None else None
        try:
            cleaned = validate_phone_number(value, "contact_phone", required=False)
        except serializers.ValidationError as exc:
            detail = exc.detail
            msg = next(iter(detail.values())) if isinstance(detail, dict) else detail
            raise serializers.ValidationError(msg[0] if isinstance(msg, list) else str(msg))
        if cleaned:
            with bypass_rls_context():
                if Client.objects.filter(contact_phone=cleaned, deleted_at__isnull=True).exists():
                    raise serializers.ValidationError("This contact phone number is already used by another tenant.")
        return cleaned

    def validate_admin_email(self, value):
        cleaned = value.strip().lower()
        with bypass_rls_context():
            if User.objects.filter(email__iexact=cleaned, deleted_at__isnull=True).exists():
                raise serializers.ValidationError(DUPLICATE_EMAIL_MESSAGE)
        return cleaned


class AssignPlanSerializer(serializers.Serializer):
    plan_id = serializers.UUIDField()
    billing_cycle = serializers.ChoiceField(
        choices=Subscription.BILLING_CYCLES, required=False, default="monthly"
    )
    status = serializers.ChoiceField(
        choices=Subscription.STATUSES, required=False, default="active"
    )
    duration_days = serializers.IntegerField(min_value=1, max_value=3650, required=False)
    custom_price = serializers.DecimalField(
        max_digits=12, decimal_places=2, required=False, allow_null=True
    )
    extra_users = serializers.IntegerField(min_value=0, required=False, default=0)
    notes = serializers.CharField(required=False, allow_blank=True, default="")
    extra_features = serializers.DictField(
        child=serializers.BooleanField(), required=False, default=dict
    )
    allowed_integrations = serializers.ListField(
        child=serializers.CharField(), required=False, allow_null=True, default=None
    )


def _unique_slug(name, explicit_slug=""):
    base = slugify(explicit_slug or name) or "tenant"
    candidate = base[:120]
    counter = 1
    while Client.objects.filter(slug=candidate, deleted_at__isnull=True).exists():
        suffix = f"-{counter}"
        candidate = f"{base[: 120 - len(suffix)]}{suffix}"
        counter += 1
    return candidate


def _resolve_plan(plan_id=None, plan_name=None):
    ensure_default_plans()
    if plan_id:
        plan = Plan.objects.filter(pk=plan_id).first()
        if plan:
            return plan
    if plan_name:
        plan = Plan.objects.filter(
            Q(code__iexact=plan_name.strip()) | Q(name__iexact=plan_name.strip())
        ).first()
        if plan:
            return plan
    return Plan.objects.order_by("sort_order", "price_monthly").first()


def provision_tenant(validated_data, actor=None):
    """Create a Client, Subscription, seed roles/permissions/config, and create its tenant admin."""
    with bypass_rls_context():
        slug = validated_data.get("slug") or _unique_slug(validated_data["name"])
        plan = _resolve_plan(validated_data.get("plan_id"), validated_data.get("plan"))
        billing_cycle = validated_data.get("billing_cycle") or "monthly"
        sub_status = validated_data.get("subscription_status") or "active"
        default_days = 365 if billing_cycle == "yearly" else 30
        if sub_status == "trialing":
            default_days = 14
        duration_days = validated_data.get("duration_days") or default_days
        now = timezone.now()
        period_end = now + timedelta(days=duration_days)

        with transaction.atomic():
            client = Client.objects.create(
                name=validated_data["name"].strip(),
                slug=slug,
                plan=plan.name if plan else (validated_data.get("plan") or "Standard"),
                status=validated_data.get("status") or "Active",
                timezone=validated_data.get("timezone") or "Asia/Kolkata",
                currency=(validated_data.get("currency") or "INR").upper(),
                fy_start_month=validated_data.get("fy_start_month", 4),
                onboarded_on=timezone.localdate(),
                contact_name=validated_data.get("contact_name") or validated_data.get("admin_name"),
                contact_email=validated_data.get("contact_email") or validated_data["admin_email"],
                contact_phone=validated_data.get("contact_phone"),
                industry=validated_data.get("industry"),
                notes=validated_data.get("notes"),
                is_demo=validated_data.get("is_demo", False),
            )

            if plan:
                raw_allowed = validated_data.get("allowed_integrations")
                if raw_allowed is None:
                    allowed_integrations = None
                else:
                    cleaned = [str(k).strip().lower() for k in raw_allowed if str(k).strip()]
                    # On tenant creation, [] keeps its historical meaning: inherit the plan's list.
                    allowed_integrations = cleaned if cleaned else None
                sub = Subscription.objects.create(
                    client=client,
                    plan=plan,
                    status=sub_status,
                    billing_cycle=billing_cycle,
                    custom_price=validated_data.get("custom_price"),
                    extra_users=int(validated_data.get("extra_users") or 0),
                    trial_ends_at=period_end if sub_status == "trialing" else None,
                    current_period_start=now,
                    current_period_end=period_end,
                    allowed_integrations=allowed_integrations,
                )
                record_subscription_history(
                    client=client,
                    subscription=sub,
                    event_type="subscribed",
                    plan=plan,
                    actor=actor,
                    source="superadmin_create_tenant",
                    notes=validated_data.get("notes") or f"Initial plan assigned on tenant creation ({billing_cycle}, {duration_days}d)",
                    metadata={"durationDays": duration_days},
                )

            with tenant_context(client.id, push_to_db=True):
                sync_permissions()
                seed_roles(client)
                admin_role = (
                    Role.objects.filter(client=client, code="AD").first()
                    or Role.objects.filter(client=client, code="CEO").first()
                    or Role.objects.filter(client=client).first()
                )
                admin_user = User.objects.create_user(
                    email=validated_data["admin_email"],
                    password=validated_data["admin_password"],
                    client=client,
                    name=validated_data.get("admin_name") or "Administrator",
                    role=admin_role,
                    is_staff=False,
                    is_superuser=False,
                    status="Active",
                    joined_date=timezone.localdate(),
                    department="Administration",
                )
                bootstrap_configuration(client)

    return client, admin_user


# ---------------------------------------------------------------------------
# ViewSets & Views
# ---------------------------------------------------------------------------
class SuperAdminDashboardView(APIView):
    """Platform-wide KPIs, expiring subscriptions, and plan distribution."""

    permission_classes = [IsPlatformSuperAdmin]

    def get(self, request):
        with bypass_rls_context():
            ensure_default_plans()
            now = timezone.now()
            month_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
            soon_cutoff = now + timedelta(days=30)

            clients = list(
                Client.objects.filter(deleted_at__isnull=True).select_related("subscription", "subscription__plan")
            )
            total_tenants = len(clients)
            new_this_month = sum(1 for c in clients if c.created_at >= month_start)

            active_subs = 0
            trialing_subs = 0
            expiring_soon = 0
            need_attention = 0
            mrr = Decimal("0.00")
            expiring_and_expired = []
            plan_counts = {}

            for c in clients:
                sub = getattr(c, "subscription", None)
                plan_name = sub.plan.name if sub else (c.plan or "Standard")
                plan_counts[plan_name] = plan_counts.get(plan_name, 0) + 1

                if sub:
                    eff_status = sub.status
                    if eff_status in ("active", "trialing") and sub.current_period_end and sub.current_period_end < now:
                        eff_status = "expired"

                    if eff_status == "active":
                        active_subs += 1
                        if sub.custom_price is not None:
                            mrr += sub.custom_price
                        else:
                            if sub.billing_cycle == "yearly":
                                mrr += sub.plan.price_yearly / Decimal("12")
                            else:
                                mrr += sub.plan.price_monthly
                            if sub.plan.max_users and sub.plan.max_users > 0 and sub.extra_users:
                                mrr += Decimal(sub.extra_users) * (sub.plan.price_per_extra_user or Decimal("0"))
                    elif eff_status == "trialing":
                        trialing_subs += 1

                    if eff_status in ("expired", "past_due", "suspended", "cancelled") or c.status != "Active":
                        need_attention += 1
                        days_delta = (
                            calendar_days_delta(sub.current_period_end, now=now, tz_name=c.timezone)
                            if sub.current_period_end
                            else 0
                        )
                        expiring_and_expired.append({
                            "id": str(c.id),
                            "name": c.name,
                            "slug": c.slug,
                            "planName": plan_name,
                            "status": eff_status,
                            "expiresAt": sub.current_period_end.isoformat() if sub.current_period_end else None,
                            "daysDelta": days_delta,
                        })
                    elif sub.current_period_end and now <= sub.current_period_end <= soon_cutoff:
                        expiring_soon += 1
                        days_delta = calendar_days_delta(sub.current_period_end, now=now, tz_name=c.timezone)
                        expiring_and_expired.append({
                            "id": str(c.id),
                            "name": c.name,
                            "slug": c.slug,
                            "planName": plan_name,
                            "status": "expiring_soon",
                            "expiresAt": sub.current_period_end.isoformat(),
                            "daysDelta": days_delta,
                        })
                else:
                    if c.status == "Active":
                        active_subs += 1
                    else:
                        need_attention += 1
                        expiring_and_expired.append({
                            "id": str(c.id),
                            "name": c.name,
                            "slug": c.slug,
                            "planName": plan_name,
                            "status": c.status.lower(),
                            "expiresAt": None,
                            "daysDelta": 0,
                        })

            tenant_admins = User.objects.filter(
                deleted_at__isnull=True,
                client__deleted_at__isnull=True,
                is_superuser=False,
                role__code__in=["AD", "CEO"],
            ).count()
            plans_available = Plan.objects.filter(is_active=True).count()
            pending_renewals = PlanRenewalRequest.objects.filter(
                status="pending", client__deleted_at__isnull=True
            ).count()

            expiring_and_expired.sort(key=lambda item: item["daysDelta"])

            plan_distribution = [
                {
                    "planName": name,
                    "count": count,
                    "percentage": round((count / total_tenants) * 100) if total_tenants else 0,
                }
                for name, count in sorted(plan_counts.items(), key=lambda x: (-x[1], x[0]))
            ]

            return Response({
                "kpis": {
                    "totalTenants": total_tenants,
                    "activeSubscriptions": active_subs,
                    "activePercent": round((active_subs / total_tenants) * 100) if total_tenants else 0,
                    "trialing": trialing_subs,
                    "monthlyRevenue": round(float(mrr), 2),
                    "newThisMonth": new_this_month,
                    "expiringSoon": expiring_soon,
                    "needAttention": need_attention,
                    "tenantAdmins": tenant_admins,
                    "plansAvailable": plans_available,
                    "pendingRenewalRequests": pending_renewals,
                },
                "expiringAndExpired": expiring_and_expired,
                "planDistribution": plan_distribution,
            })


class SuperAdminPlanViewSet(viewsets.ModelViewSet):
    """CRUD for global SaaS subscription plans and feature pricing."""

    permission_classes = [IsPlatformSuperAdmin]
    serializer_class = PlanSerializer
    queryset = Plan.objects.all()

    def dispatch(self, request, *args, **kwargs):
        with bypass_rls_context():
            return super().dispatch(request, *args, **kwargs)

    def list(self, request, *args, **kwargs):
        qs = self.get_queryset()
        data = PlanSerializer(qs, many=True).data
        return Response({
            "results": data,
            "featureCatalogue": get_effective_feature_catalogue(),
        })

    def create(self, request, *args, **kwargs):
        serializer = PlanSerializer(data=request.data)
        if not serializer.is_valid():
            raise ValidationFailed("Invalid plan payload.", field_errors=serializer.errors)
        plan = serializer.save()
        return Response(PlanSerializer(plan).data, status=status.HTTP_201_CREATED)

    def partial_update(self, request, *args, **kwargs):
        plan = self.get_object()
        serializer = PlanSerializer(plan, data=request.data, partial=True)
        if not serializer.is_valid():
            raise ValidationFailed("Invalid plan update payload.", field_errors=serializer.errors)
        plan = serializer.save()
        return Response(PlanSerializer(plan).data)

    def destroy(self, request, *args, **kwargs):
        plan = self.get_object()
        if plan.subscriptions.filter(client__deleted_at__isnull=True).exists():
            plan.is_active = False
            plan.save(update_fields=["is_active", "updated_at"])
            return Response(PlanSerializer(plan).data)
        plan.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=False, methods=["get"], url_path="feature-catalogue")
    def feature_catalogue(self, request):
        return Response({"features": get_effective_feature_catalogue()})


class SuperAdminClientViewSet(viewsets.ModelViewSet):
    """Platform-level SaaS tenant management (``/api/v1/superadmin/clients/``)."""

    permission_classes = [IsPlatformSuperAdmin]
    serializer_class = SuperAdminClientDetailSerializer
    queryset = Client.objects.filter(deleted_at__isnull=True)
    http_method_names = ["get", "post", "patch", "delete", "head", "options"]

    def dispatch(self, request, *args, **kwargs):
        with bypass_rls_context():
            return super().dispatch(request, *args, **kwargs)

    def get_queryset(self):
        qs = (
            Client.objects.filter(deleted_at__isnull=True)
            .select_related("subscription", "subscription__plan")
            .order_by("-created_at", "name")
        )
        search = (self.request.query_params.get("search") or "").strip()
        if search:
            qs = qs.filter(
                Q(name__icontains=search)
                | Q(slug__icontains=search)
                | Q(contact_email__icontains=search)
            )
        status_filter = (self.request.query_params.get("status") or "").strip()
        if status_filter == "attention":
            now = timezone.now()
            qs = qs.filter(
                Q(status__in=["Suspended", "Cancelled"])
                | Q(subscription__status__in=["expired", "past_due", "suspended", "cancelled"])
                | Q(
                    subscription__current_period_end__lte=now,
                    subscription__extra_time_until__isnull=True,
                )
            ).distinct()
        elif status_filter:
            qs = qs.filter(status=status_filter)
        plan_filter = (self.request.query_params.get("plan") or "").strip()
        if plan_filter:
            qs = qs.filter(plan__iexact=plan_filter)
        return qs

    def list(self, request, *args, **kwargs):
        qs = self.get_queryset()
        page_param = request.query_params.get("page")
        page_size_param = request.query_params.get("page_size")

        if page_param is not None or page_size_param is not None:
            total_count = qs.count()
            try:
                page = max(1, int(page_param or 1))
            except (TypeError, ValueError):
                page = 1
            try:
                page_size = min(200, max(1, int(page_size_param or 25)))
            except (TypeError, ValueError):
                page_size = 25
            offset = (page - 1) * page_size
            page_qs = qs[offset : offset + page_size]
            data = SuperAdminClientDetailSerializer(page_qs, many=True).data
            return Response(
                envelope(
                    data,
                    count=total_count,
                    page=page,
                    page_size=page_size,
                )
            )

        data = SuperAdminClientDetailSerializer(qs, many=True).data
        return Response(envelope(data))

    def retrieve(self, request, *args, **kwargs):
        client = self.get_object()
        return Response(SuperAdminClientDetailSerializer(client).data)

    def create(self, request, *args, **kwargs):
        serializer = SuperAdminClientCreateSerializer(data=request.data)
        if not serializer.is_valid():
            raise ValidationFailed("Invalid tenant payload.", field_errors=serializer.errors)
        client, admin_user = provision_tenant(serializer.validated_data, actor=request.user)
        client = Client.objects.select_related("subscription", "subscription__plan").get(pk=client.pk)
        payload = SuperAdminClientDetailSerializer(client).data
        payload["adminEmail"] = admin_user.email
        return Response(payload, status=status.HTTP_201_CREATED)

    def partial_update(self, request, *args, **kwargs):
        client = self.get_object()
        serializer = ClientSerializer(client, data=request.data, partial=True)
        if not serializer.is_valid():
            raise ValidationFailed("Invalid tenant update payload.", field_errors=serializer.errors)
        serializer.save()
        client.refresh_from_db()
        return Response(SuperAdminClientDetailSerializer(client).data)

    def destroy(self, request, *args, **kwargs):
        client = self.get_object()
        now = timezone.now()
        with transaction.atomic():
            client.deleted_at = now
            client.status = "Cancelled"
            client.save(update_fields=["deleted_at", "status", "updated_at"])
            # Close any pending renewal requests while keeping history.
            PlanRenewalRequest.objects.filter(client=client, status="pending").update(
                status="rejected",
                admin_notes="Tenant deleted",
                reviewed_by=request.user,
                reviewed_at=now,
                updated_at=now,
            )
            # Deactivate subscription and revoke all active user sessions for this tenant.
            sub = getattr(client, "subscription", None)
            if sub:
                prev_status = sub.status
                sub.status = "cancelled"
                sub.save(update_fields=["status", "updated_at"])
                record_subscription_history(
                    client=client,
                    subscription=sub,
                    event_type="cancelled",
                    previous_plan=sub.plan,
                    previous_status=prev_status,
                    actor=request.user,
                    source="superadmin_delete_tenant",
                    notes="Tenant deleted / cancelled by SuperAdmin",
                )
            UserSession.objects.filter(client=client, revoked_at__isnull=True).update(
                revoked_at=now,
                revoked_reason="tenant_cancelled",
            )
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=["post"], url_path="assign-plan")
    def assign_plan(self, request, pk=None):
        client = self.get_object()
        serializer = AssignPlanSerializer(data=request.data)
        if not serializer.is_valid():
            raise ValidationFailed("Invalid subscription assignment.", field_errors=serializer.errors)
        data = serializer.validated_data
        plan = Plan.objects.filter(pk=data["plan_id"]).first()
        if not plan:
            raise ValidationFailed("Selected plan does not exist.")

        billing_cycle = data.get("billing_cycle") or "monthly"
        sub_status = data.get("status") or "active"
        default_days = 365 if billing_cycle == "yearly" else 30
        if sub_status == "trialing":
            default_days = 14
        duration_days = data.get("duration_days") or default_days
        now = timezone.now()
        period_end = now + timedelta(days=duration_days)

        sub_defaults = {
            "plan": plan,
            "status": sub_status,
            "billing_cycle": billing_cycle,
            "custom_price": data.get("custom_price"),
            "trial_ends_at": period_end if sub_status == "trialing" else None,
            "current_period_start": now,
            "current_period_end": period_end,
            "extra_time_until": None,
            "extra_time_note": "",
            "notes": data.get("notes", ""),
        }
        if "extra_users" in request.data:
            sub_defaults["extra_users"] = int(data.get("extra_users") or 0)
        if "extra_features" in request.data:
            valid_keys = {item["key"] for item in SAAS_FEATURE_CATALOGUE}
            raw_extra = data.get("extra_features") or {}
            sub_defaults["extra_features"] = {
                k: True for k, v in raw_extra.items() if v and k in valid_keys
            }
        if "allowed_integrations" in request.data:
            raw_allowed = data.get("allowed_integrations")
            if raw_allowed is None:
                sub_defaults["allowed_integrations"] = None
            else:
                cleaned = [str(k).strip().lower() for k in raw_allowed if str(k).strip()]
                # On plan assignment, [] keeps its historical meaning: inherit the plan's list.
                sub_defaults["allowed_integrations"] = cleaned if cleaned else None
        existing_sub = Subscription.objects.filter(client=client).select_related("plan").first()
        prev_plan = existing_sub.plan if existing_sub else None
        prev_status = existing_sub.status if existing_sub else ""
        sub, created = Subscription.objects.update_or_create(
            client=client,
            defaults=sub_defaults,
        )
        event_type = classify_plan_change_event(prev_plan, plan, is_renewal=False)
        record_subscription_history(
            client=client,
            subscription=sub,
            event_type=event_type,
            plan=plan,
            previous_plan=prev_plan,
            previous_status=prev_status,
            actor=request.user,
            source="superadmin_assign_plan",
            notes=data.get("notes") or f"Assigned {plan.name} ({billing_cycle}, {duration_days}d)",
            metadata={"durationDays": duration_days, "created": created},
        )
        client.plan = plan.name
        if sub_status in ("active", "trialing"):
            client.status = "Active"
        elif sub_status == "suspended":
            client.status = "Suspended"
        elif sub_status == "cancelled":
            client.status = "Cancelled"
        client.save(update_fields=["plan", "status", "updated_at"])
        client.refresh_from_db()
        return Response(SuperAdminClientDetailSerializer(client).data)

    @action(detail=True, methods=["post"])
    def suspend(self, request, pk=None):
        client = self.get_object()
        client.status = "Suspended"
        client.save(update_fields=["status", "updated_at"])
        if hasattr(client, "subscription"):
            prev_status = client.subscription.status
            client.subscription.status = "suspended"
            client.subscription.save(update_fields=["status", "updated_at"])
            record_subscription_history(
                client=client,
                subscription=client.subscription,
                event_type="suspended",
                previous_plan=client.subscription.plan,
                previous_status=prev_status,
                actor=request.user,
                source="superadmin_suspend",
                notes="Tenant suspended by SuperAdmin",
            )
        return Response(SuperAdminClientDetailSerializer(client).data)

    @action(detail=True, methods=["post"])
    def activate(self, request, pk=None):
        client = self.get_object()
        client.status = "Active"
        client.save(update_fields=["status", "updated_at"])
        if hasattr(client, "subscription"):
            prev_status = client.subscription.status
            client.subscription.status = "active"
            client.subscription.save(update_fields=["status", "updated_at"])
            record_subscription_history(
                client=client,
                subscription=client.subscription,
                event_type="activated",
                previous_plan=client.subscription.plan,
                previous_status=prev_status,
                actor=request.user,
                source="superadmin_activate",
                notes="Tenant activated by SuperAdmin",
            )
        return Response(SuperAdminClientDetailSerializer(client).data)

    @action(detail=True, methods=["post"], url_path="grant-extra-time")
    def grant_extra_time(self, request, pk=None):
        """Grant (or clear) temporary extra time / grace days for a tenant.

        Only SuperAdmin can grant extra time so an expired tenant can continue
        working while renewal is pending.
        """
        client = self.get_object()
        sub = getattr(client, "subscription", None)
        if not sub:
            raise ValidationFailed(
                "This tenant does not have a subscription yet. Please assign a plan first."
            )

        clear_extra = bool(request.data.get("clear", False))
        raw_days = request.data.get("extra_days")
        if raw_days is None:
            raw_days = request.data.get("extraDays")
        note = str(request.data.get("notes") or request.data.get("note") or "").strip()

        if clear_extra or raw_days in (0, "0"):
            sub.extra_time_until = None
            sub.extra_time_note = ""
            sub.save(update_fields=["extra_time_until", "extra_time_note", "updated_at"])
            record_subscription_history(
                client=client,
                subscription=sub,
                event_type="extra_time_cleared",
                previous_plan=sub.plan,
                previous_status=sub.status,
                actor=request.user,
                source="superadmin_extra_time",
                notes=note or "Extra grace time cleared by SuperAdmin",
            )
        else:
            try:
                extra_days = int(raw_days)
                if extra_days < 1 or extra_days > 365:
                    raise ValueError()
            except (TypeError, ValueError):
                raise ValidationFailed("extra_days must be an integer between 1 and 365.")

            now = timezone.now()
            candidates = [d for d in (now, sub.current_period_end, sub.extra_time_until) if d is not None]
            base = max(candidates)
            sub.extra_time_until = base + timedelta(days=extra_days)
            sub.extra_time_note = note or f"Granted {extra_days} extra day(s) by SuperAdmin"
            sub.save(update_fields=["extra_time_until", "extra_time_note", "updated_at"])
            record_subscription_history(
                client=client,
                subscription=sub,
                event_type="extra_time_granted",
                previous_plan=sub.plan,
                previous_status=sub.status,
                actor=request.user,
                source="superadmin_extra_time",
                notes=sub.extra_time_note,
                metadata={"extraDays": extra_days},
            )

            if client.status != "Active":
                client.status = "Active"
                client.save(update_fields=["status", "updated_at"])

        client.refresh_from_db()
        return Response(SuperAdminClientDetailSerializer(client).data)

    @action(detail=True, methods=["get"], url_path="subscription-history")
    def subscription_history(self, request, pk=None):
        """Return subscription & plan lifecycle history for a single tenant."""
        client = self.get_object()
        rows = (
            SubscriptionHistory.objects.filter(client=client)
            .select_related("client", "plan", "previous_plan", "actor")
            .order_by("-created_at")[:200]
        )
        return Response(
            {
                "clientId": str(client.id),
                "clientName": client.name,
                "results": [serialize_subscription_history(r) for r in rows],
                "count": len(rows),
            }
        )

    @action(detail=True, methods=["get", "post"])
    def users(self, request, pk=None):
        client = self.get_object()
        if request.method == "GET":
            users = (
                User.objects.filter(client=client, deleted_at__isnull=True)
                .select_related("role")
                .order_by("name")
            )
            data = UserSerializer(users, many=True).data
            return Response(envelope(data))

        from .plans import check_user_seat_limit

        add_extra_seat = str(
            request.data.get("add_extra_seat") or request.data.get("addExtraSeat") or ""
        ).lower() in ("true", "1", "yes") or request.data.get("add_extra_seat") is True or request.data.get("addExtraSeat") is True

        allowed, reason = check_user_seat_limit(client)
        if not allowed and not add_extra_seat:
            raise PermissionDenied(reason, code="USER_SEAT_LIMIT")

        with tenant_context(client.id, push_to_db=True):
            data = request.data.copy() if hasattr(request.data, "copy") else dict(request.data or {})
            raw_role_id = data.get("roleId")
            if raw_role_id is None or str(raw_role_id).strip() == "":
                raise ValidationFailed(
                    "Please select a role for this user.",
                    field_errors={"roleId": ["This field is required."]},
                )
            serializer = UserSerializer(data=data, context={"request": request, "client_id": client.id})
            serializer.is_valid(raise_exception=True)
            with transaction.atomic():
                if not allowed and add_extra_seat:
                    with bypass_rls_context():
                        sub = Subscription.objects.filter(client=client).select_related("plan").first()
                        if sub and sub.plan and sub.plan.max_users > 0:
                            sub.extra_users = int(sub.extra_users or 0) + 1
                            sub.save(update_fields=["extra_users", "updated_at"])
                            record_subscription_history(
                                client=client,
                                subscription=sub,
                                event_type="extra_seat_added",
                                previous_plan=sub.plan,
                                previous_status=sub.status,
                                actor=request.user,
                                source="superadmin_add_user",
                                notes=f"Added 1 extra user seat (total extra: {sub.extra_users})",
                                metadata={"extraUsers": sub.extra_users},
                            )
                        else:
                            raise PermissionDenied(reason, code="USER_SEAT_LIMIT")
                user = serializer.save(client=client, created_by=request.user)
                try:
                    from apps.hrms import user_link
                except ImportError:
                    user_link = None
                if user_link is not None and not user.is_customer:
                    employee = user_link.linked_employee(user)
                    if employee is not None:
                        user_link.reconcile(user, employee)
                    elif data.get("createEmployee", True) not in (False, "false", "0", 0):
                        employee = user_link.create_employee_for(user, actor=request.user)
                        user.employee_id = employee.id
                        user.save(update_fields=["employee_id", "updated_at"])
            return Response(
                UserSerializer(user, context={"request": request, "client_id": client.id}).data,
                status=status.HTTP_201_CREATED,
            )

    @action(detail=True, methods=["post"], url_path="change-password")
    def change_password(self, request, pk=None):
        """Allow platform superadmin to reset/change a tenant user's password."""
        client = self.get_object()
        data = request.data or {}
        new_password = data.get("new_password") or data.get("newPassword") or ""
        user_id = data.get("user_id") or data.get("userId")

        if not isinstance(new_password, str) or len(new_password) < 8:
            raise ValidationFailed(
                "Password must be at least 8 characters.",
                field_errors={"new_password": ["Password must be at least 8 characters."]},
            )

        with tenant_context(client.id, push_to_db=True):
            if user_id:
                user = User.objects.filter(
                    pk=user_id, client=client, deleted_at__isnull=True
                ).first()
                if user is None:
                    raise NotFound("Tenant user not found.")
            else:
                user = (
                    User.objects.filter(
                        client=client, deleted_at__isnull=True, role__code="AD"
                    )
                    .order_by("created_at")
                    .first()
                    or User.objects.filter(client=client, deleted_at__isnull=True)
                    .order_by("created_at")
                    .first()
                )
                if user is None:
                    raise NotFound("No active user found for this tenant.")

            user.set_password(new_password)
            user.save(update_fields=["password", "updated_at"])
            UserSession.objects.filter(user=user, revoked_at__isnull=True).update(
                revoked_at=timezone.now(),
                revoked_reason="password_changed_by_superadmin",
            )
            return Response(
                {
                    "detail": f"Password updated for {user.email}.",
                    "userId": str(user.id),
                    "email": user.email,
                }
            )

    @action(detail=False, methods=["get"], url_path="permission-catalogue")
    def permission_catalogue(self, request):
        """Return the grouped permission catalogue for role configuration."""
        sync_permissions()
        return Response({"modules": grouped_catalogue()})

    @action(detail=True, methods=["get", "post"])
    def roles(self, request, pk=None):
        client = self.get_object()
        with tenant_context(client.id, push_to_db=True):
            if request.method == "POST":
                sync_permissions()
                serializer = RoleSerializer(
                    data=request.data, context={"client_id": client.id}
                )
                serializer.is_valid(raise_exception=True)
                role = serializer.save(client=client)
                return Response(
                    RoleSerializer(role, context={"client_id": client.id}).data,
                    status=status.HTTP_201_CREATED,
                )

            roles = (
                Role.objects.filter(client=client, deleted_at__isnull=True)
                .exclude(code="CU")
                .annotate(
                    user_count=Count("users", filter=Q(users__deleted_at__isnull=True))
                )
                .order_by("name")
            )
            data = RoleSerializer(
                roles, many=True, context={"client_id": client.id}
            ).data
            return Response(envelope(data))

    @action(
        detail=True,
        methods=["patch", "delete"],
        url_path=r"roles/(?P<role_id>[^/.]+)",
    )
    def role_detail(self, request, pk=None, role_id=None):
        client = self.get_object()
        with tenant_context(client.id, push_to_db=True):
            role = (
                Role.objects.filter(
                    pk=role_id, client=client, deleted_at__isnull=True
                )
                .annotate(
                    user_count=Count("users", filter=Q(users__deleted_at__isnull=True))
                )
                .first()
            )
            if role is None:
                raise NotFound("Role not found for this tenant.")

            if request.method == "DELETE":
                if role.is_system:
                    raise ValidationFailed("System roles cannot be deleted.")
                if role.users.filter(deleted_at__isnull=True).exists():
                    raise ValidationFailed(
                        "Reassign users from this role before deleting it."
                    )
                role.deleted_at = timezone.now()
                role.is_active = False
                role.save(update_fields=["deleted_at", "is_active", "updated_at"])
                return Response(status=status.HTTP_204_NO_CONTENT)

            sync_permissions()
            serializer = RoleSerializer(
                role,
                data=request.data,
                partial=True,
                context={"client_id": client.id},
            )
            serializer.is_valid(raise_exception=True)
            updated = serializer.save()
            return Response(
                RoleSerializer(updated, context={"client_id": client.id}).data
            )

    @action(detail=True, methods=["post"], url_path="switch-token")
    def switch_token(self, request, pk=None):
        """Mint a JWT pair scoped to the target tenant for this superuser."""
        import hashlib
        from django.conf import settings as django_settings
        from apps.core.audit import request_ip

        client = self.get_object()
        with bypass_rls_context():
            session = UserSession.objects.create(
                user=request.user,
                client=client,
                refresh_token_hash=hashlib.sha256(f"pending:{request.user.id}:{timezone.now().timestamp()}".encode()).hexdigest(),
                user_agent=request.META.get("HTTP_USER_AGENT", "")[:500],
                ip=request_ip(request),
                device_label="SuperAdmin Workspace Switch",
                expires_at=timezone.now() + django_settings.SIMPLE_JWT["REFRESH_TOKEN_LIFETIME"],
            )
            tokens = build_tokens(request.user, session=session, client_id=client.id)
            session.refresh_token_hash = hashlib.sha256(tokens["refresh"].encode()).hexdigest()
            session.save(update_fields=["refresh_token_hash"])
        return Response(
            {
                **tokens,
                "client": SuperAdminClientDetailSerializer(client).data,
            }
        )


class SuperAdminUserListView(APIView):
    """Cross-tenant user directory for SuperAdmin Portal."""

    permission_classes = [IsPlatformSuperAdmin]

    def get(self, request):
        with bypass_rls_context():
            qs = (
                User.objects.filter(deleted_at__isnull=True, client__deleted_at__isnull=True)
                .select_related("client", "role")
                .order_by("-created_at")
            )
            search = (request.query_params.get("search") or "").strip()
            if search:
                qs = qs.filter(
                    Q(name__icontains=search)
                    | Q(email__icontains=search)
                )
            client_id = (request.query_params.get("clientId") or "").strip()
            if client_id:
                qs = qs.filter(client_id=client_id)

            total_count = qs.count()
            page_param = request.query_params.get("page")
            page_size_param = request.query_params.get("page_size")

            if page_param is not None or page_size_param is not None:
                try:
                    page = max(1, int(page_param or 1))
                except (TypeError, ValueError):
                    page = 1
                try:
                    page_size = min(1000, max(1, int(page_size_param or 25)))
                except (TypeError, ValueError):
                    page_size = 25
                offset = (page - 1) * page_size
                page_qs = qs[offset : offset + page_size]
            else:
                page = 1
                page_size = 200
                page_qs = qs[:200]

            results = [
                {
                    "id": str(u.id),
                    "name": u.name,
                    "email": u.email,
                    "phone": u.phone,
                    "status": u.status,
                    "isSuperuser": u.is_superuser,
                    "clientId": str(u.client_id),
                    "clientName": u.client.name if u.client else "",
                    "roleName": u.role.name if u.role else ("SuperAdmin" if u.is_superuser else "—"),
                    "roleCode": u.role.code if u.role else None,
                    "lastLogin": u.last_login_at.isoformat() if u.last_login_at else None,
                    "createdAt": u.created_at.isoformat() if u.created_at else None,
                }
                for u in page_qs
            ]
            return Response(
                envelope(
                    results,
                    count=total_count,
                    page=page,
                    page_size=page_size,
                )
            )


class SuperAdminLeadListView(APIView):
    """Platform-wide leads overview across tenants."""

    permission_classes = [IsPlatformSuperAdmin]

    def get(self, request):
        with bypass_rls_context():
            qs = (
                Lead.objects.filter(deleted_at__isnull=True, client__deleted_at__isnull=True)
                .select_related("client", "stage", "owner")
                .order_by("-created_at")
            )
            search = (request.query_params.get("search") or "").strip()
            if search:
                qs = qs.filter(
                    Q(name__icontains=search)
                    | Q(company__icontains=search)
                    | Q(email__icontains=search)
                    | Q(client__name__icontains=search)
                )
            client_id = (request.query_params.get("clientId") or "").strip()
            if client_id:
                qs = qs.filter(client_id=client_id)

            total_count = qs.count()
            page_param = request.query_params.get("page")
            page_size_param = request.query_params.get("page_size")

            if page_param is not None or page_size_param is not None:
                try:
                    page = max(1, int(page_param or 1))
                except (TypeError, ValueError):
                    page = 1
                try:
                    page_size = min(1000, max(1, int(page_size_param or 25)))
                except (TypeError, ValueError):
                    page_size = 25
                offset = (page - 1) * page_size
                page_qs = qs[offset : offset + page_size]
            else:
                page = 1
                page_size = 200
                page_qs = qs[:200]

            from django.db.models import Sum

            tenant_summary = [
                {
                    "clientId": str(row["client_id"]),
                    "clientName": row["client__name"] or "Unknown Tenant",
                    "totalCount": row["total_count"],
                    "totalAmount": float(row["total_amount"] or 0),
                }
                for row in (
                    qs.values("client_id", "client__name")
                    .annotate(total_count=Count("id"), total_amount=Sum("amount"))
                    .order_by("client__name")
                )
            ]

            results = [
                {
                    "id": str(lead.id),
                    "leadNumber": lead.lead_number,
                    "name": lead.name,
                    "company": lead.company,
                    "email": lead.email,
                    "phone": lead.phone,
                    "stageName": lead.stage.name if lead.stage else "",
                    "amount": float(lead.amount) if lead.amount is not None else 0,
                    "ownerName": lead.owner.name if lead.owner else "",
                    "clientId": str(lead.client_id),
                    "clientName": lead.client.name if lead.client else "",
                    "createdAt": lead.created_at.isoformat() if lead.created_at else None,
                }
                for lead in page_qs
            ]
            payload = envelope(
                results,
                count=total_count,
                page=page,
                page_size=page_size,
            )
            payload["tenantSummary"] = tenant_summary
            return Response(payload)


class SuperAdminAccessControlView(APIView):
    """Platform superusers & global permission catalogue overview."""

    permission_classes = [IsPlatformSuperAdmin]

    def get(self, request):
        with bypass_rls_context():
            superusers = [
                {
                    "id": str(u.id),
                    "name": u.name,
                    "email": u.email,
                    "status": u.status,
                    "lastLogin": u.last_login_at.isoformat() if u.last_login_at else None,
                }
                for u in User.objects.filter(is_superuser=True, deleted_at__isnull=True).order_by("name")
            ]
            permissions = [
                {
                    "id": str(p.id),
                    "code": p.id,
                    "name": p.label,
                    "module": p.module,
                }
                for p in Permission.objects.all().order_by("module", "sort_order", "id")
            ]
            role_summary = list(
                Role.objects.filter(client__deleted_at__isnull=True)
                .values("code", "name")
                .annotate(tenantCount=Count("client", distinct=True))
                .order_by("code")
            )
            return Response({
                "superusers": superusers,
                "permissions": permissions,
                "roleSummary": role_summary,
            })


# ---------------------------------------------------------------------------
# SuperAdmin cross-tenant integration management
# ---------------------------------------------------------------------------
class SuperAdminIntegrationCatalogView(APIView):
    """Global integration catalogue for the SuperAdmin portal."""

    permission_classes = [IsPlatformSuperAdmin]

    def get(self, request):
        with bypass_rls_context():
            return Response({"categories": get_effective_integration_categories()})


class SuperAdminPricingCatalogueView(APIView):
    """Unified SuperAdmin endpoint to view & update global default pricing
    for all SaaS modules (features) and lead integrations.

    GET   /api/v1/superadmin/pricing-catalogue/
    PATCH /api/v1/superadmin/pricing-catalogue/
    PUT   /api/v1/superadmin/pricing-catalogue/
    """

    permission_classes = [IsPlatformSuperAdmin]

    def _serialize(self):
        features = get_effective_feature_catalogue()
        integration_categories = get_effective_integration_categories()
        integrations = [
            {**integ, "categoryLabel": cat["label"]}
            for cat in integration_categories
            for integ in cat.get("integrations", [])
        ]
        return {
            "currency": "INR",
            "features": features,
            "integrationCategories": integration_categories,
            "integrations": integrations,
        }

    def get(self, request):
        with bypass_rls_context():
            return Response(self._serialize())

    def _save(self, request):
        from apps.crm.integrations.catalog import DEFAULT_INTEGRATION_PRICES

        data = request.data if isinstance(request.data, dict) else {}
        feature_prices_in = data.get("featurePrices") or {}
        integration_prices_in = data.get("integrationPrices") or {}
        apply_to_plans = bool(data.get("applyToPlans", False))

        if not isinstance(feature_prices_in, dict):
            raise ValidationFailed("featurePrices must be an object mapping feature keys to prices.")
        if not isinstance(integration_prices_in, dict):
            raise ValidationFailed("integrationPrices must be an object mapping integration keys to prices.")

        valid_feature_keys = {item["key"] for item in SAAS_FEATURE_CATALOGUE}
        valid_integration_keys = set(DEFAULT_INTEGRATION_PRICES.keys())

        feature_updates = {}
        for key, raw_price in feature_prices_in.items():
            if key not in valid_feature_keys:
                continue
            try:
                val = Decimal(str(raw_price))
            except Exception:
                raise ValidationFailed(f"Invalid price for module '{key}'.")
            if val < 0:
                raise ValidationFailed(f"Price for module '{key}' cannot be negative.")
            feature_updates[key] = val.quantize(Decimal("0.01"))

        integration_updates = {}
        for key, raw_price in integration_prices_in.items():
            if key not in valid_integration_keys:
                continue
            try:
                val = Decimal(str(raw_price))
            except Exception:
                raise ValidationFailed(f"Invalid price for integration '{key}'.")
            if val < 0:
                raise ValidationFailed(f"Price for integration '{key}' cannot be negative.")
            integration_updates[key] = val.quantize(Decimal("0.01"))

        with bypass_rls_context(), transaction.atomic():
            for key, val in feature_updates.items():
                CatalogItemPrice.objects.update_or_create(
                    item_type="feature",
                    item_key=key,
                    defaults={"price_monthly": val},
                )
            for key, val in integration_updates.items():
                CatalogItemPrice.objects.update_or_create(
                    item_type="integration",
                    item_key=key,
                    defaults={"price_monthly": val},
                )

            updated_plans_count = 0
            if apply_to_plans and (feature_updates or integration_updates):
                for plan in Plan.objects.filter(currency__iexact="INR"):
                    changed = False
                    fp = dict(plan.feature_prices or {})
                    for key, val in feature_updates.items():
                        fp[key] = float(val)
                        changed = True
                    ip = dict(plan.integration_prices or {})
                    for key, val in integration_updates.items():
                        ip[key] = float(val)
                        changed = True
                    if changed:
                        plan.feature_prices = fp
                        plan.integration_prices = ip
                        plan.save(update_fields=["feature_prices", "integration_prices", "updated_at"])
                        updated_plans_count += 1

            payload = self._serialize()
            payload["updatedFeatures"] = len(feature_updates)
            payload["updatedIntegrations"] = len(integration_updates)
            payload["updatedPlansCount"] = updated_plans_count
            return Response(payload)

    def patch(self, request):
        return self._save(request)

    def put(self, request):
        return self._save(request)


class SuperAdminTenantIntegrationsView(APIView):
    """
    List or provision integrations for a specific tenant (SuperAdmin view).
    GET  /api/v1/superadmin/clients/{client_id}/integrations/
    POST /api/v1/superadmin/clients/{client_id}/integrations/
    """

    permission_classes = [IsPlatformSuperAdmin]

    def get(self, request, client_id):
        from .plans import get_allowed_integrations_for_client

        with bypass_rls_context():
            from apps.crm.models import LeadSourceIntegration

            client = Client.objects.filter(id=client_id, deleted_at__isnull=True).first()
            if not client:
                raise NotFound("Tenant not found.")

            qs = (
                LeadSourceIntegration.objects.filter(
                    client_id=client_id, deleted_at__isnull=True
                )
                .order_by("provider", "name")
            )
            data = [
                {
                    "id": str(item.id),
                    "provider": item.provider,
                    "name": item.name,
                    "external_account_id": item.external_account_id,
                    "is_active": item.is_active,
                    "last_synced_at": item.last_synced_at.isoformat() if item.last_synced_at else None,
                    "settings": item.settings if isinstance(item.settings, dict) else {},
                    "has_credentials": bool(item.encrypted_credentials),
                    "created_at": item.created_at.isoformat() if item.created_at else None,
                }
                for item in qs
            ]
            allowed_integrations = get_allowed_integrations_for_client(client)
        payload = envelope(data)
        payload["allowedIntegrations"] = allowed_integrations
        return Response(payload)

    def post(self, request, client_id):
        from apps.crm.integrations.catalog import get_integration_by_key
        from apps.crm.integrations.crypto import encrypt_credentials
        from apps.crm.integrations.registry import get_provider
        from apps.crm.models import LeadSourceIntegration

        provider = str(request.data.get("provider") or "").strip().lower()
        if not provider:
            raise ValidationFailed("provider is required.")
        if not get_provider(provider):
            raise ValidationFailed(f"Provider '{provider}' is not supported.")

        cat_entry = get_integration_by_key(provider) or {}
        name = str(request.data.get("name") or cat_entry.get("label") or provider).strip()
        external_account_id = str(request.data.get("external_account_id") or "").strip()
        credentials = request.data.get("credentials") or {}
        if not isinstance(credentials, dict):
            raise ValidationFailed("credentials must be a JSON object.")

        # Convenience: allow page_id / pixel_id inside credentials to populate external_account_id
        if not external_account_id:
            external_account_id = str(
                credentials.get("page_id")
                or credentials.get("pixel_id")
                or credentials.get("form_id")
                or credentials.get("shop_domain")
                or ""
            ).strip()

        settings_dict = request.data.get("settings") or {}
        if not isinstance(settings_dict, dict):
            raise ValidationFailed("settings must be a JSON object.")
        is_active = bool(request.data.get("is_active", True))
        subscribe_tenant = bool(request.data.get("subscribe_tenant", True))

        encrypted = encrypt_credentials(credentials) if credentials else ""

        with bypass_rls_context():
            client = Client.objects.filter(id=client_id, deleted_at__isnull=True).first()
            if not client:
                raise NotFound("Tenant not found.")

            with transaction.atomic():
                from apps.crm.integrations.services import ensure_account_not_claimed

                ensure_account_not_claimed(provider, external_account_id, client_id)
                existing = LeadSourceIntegration.objects.filter(
                    client_id=client_id,
                    provider=provider,
                    external_account_id=external_account_id,
                    deleted_at__isnull=True,
                ).first()
                if existing:
                    existing.name = name
                    if encrypted:
                        existing.encrypted_credentials = encrypted
                    existing.settings = settings_dict
                    existing.is_active = is_active
                    existing.save(
                        update_fields=[
                            "name",
                            "encrypted_credentials",
                            "settings",
                            "is_active",
                            "updated_at",
                        ]
                    )
                    item = existing
                else:
                    item = LeadSourceIntegration.objects.create(
                        client_id=client_id,
                        provider=provider,
                        name=name,
                        external_account_id=external_account_id,
                        encrypted_credentials=encrypted,
                        settings=settings_dict,
                        is_active=is_active,
                    )

                if subscribe_tenant:
                    sub = Subscription.objects.filter(client_id=client_id).select_related("plan").first()
                    if sub:
                        raw_sub = sub.allowed_integrations
                        if raw_sub is None:
                            plan_list = [
                                str(k).strip().lower()
                                for k in (getattr(sub.plan, "allowed_integrations", None) or [])
                                if str(k).strip()
                            ]
                            current = plan_list
                        else:
                            current = [str(k).strip().lower() for k in raw_sub if str(k).strip()]
                        if "*" not in current and provider not in current:
                            if "none" in current:
                                current = [k for k in current if k != "none"]
                            current.append(provider)
                            sub.allowed_integrations = current
                            sub.save(update_fields=["allowed_integrations", "updated_at"])

        return Response(
            {
                "id": str(item.id),
                "provider": item.provider,
                "name": item.name,
                "external_account_id": item.external_account_id,
                "is_active": item.is_active,
                "has_credentials": bool(item.encrypted_credentials),
                "settings": item.settings if isinstance(item.settings, dict) else {},
            },
            status=status.HTTP_201_CREATED,
        )


class SuperAdminTenantIntegrationSubscriptionsView(APIView):
    """
    Set the allowed/subscribed integration keys for a tenant's subscription.
    POST /api/v1/superadmin/clients/{client_id}/integrations/subscriptions/
    Body: { "allowed_integrations": ["meta", "facebook_lead"] }  (or ["*"] or ["none"])
    """

    permission_classes = [IsPlatformSuperAdmin]

    def post(self, request, client_id):
        raw_allowed = request.data.get("allowed_integrations")
        if raw_allowed is None:
            cleaned = None
        elif isinstance(raw_allowed, list):
            cleaned = [str(k).strip().lower() for k in raw_allowed if str(k).strip()]
        else:
            raise ValidationFailed("allowed_integrations must be a list of provider keys or null.")

        with bypass_rls_context():
            client = Client.objects.filter(id=client_id, deleted_at__isnull=True).first()
            if not client:
                raise NotFound("Tenant not found.")
            sub = Subscription.objects.filter(client_id=client_id).first()
            if not sub:
                plan = _resolve_plan(None, client.plan)
                if not plan:
                    raise ValidationFailed("Tenant has no subscription or plan.")
                sub = Subscription.objects.create(
                    client=client,
                    plan=plan,
                    status="active",
                    allowed_integrations=cleaned,
                )
                record_subscription_history(
                    client=client,
                    subscription=sub,
                    event_type="subscribed",
                    plan=plan,
                    actor=request.user,
                    source="superadmin_integrations",
                    notes="Subscription created while configuring allowed integrations",
                    metadata={"allowedIntegrations": cleaned},
                )
            else:
                prev_integrations = (
                    list(sub.allowed_integrations) if isinstance(sub.allowed_integrations, list) else None
                )
                sub.allowed_integrations = cleaned
                sub.save(update_fields=["allowed_integrations", "updated_at"])
                record_subscription_history(
                    client=client,
                    subscription=sub,
                    event_type="integrations_updated",
                    previous_plan=sub.plan,
                    previous_status=sub.status,
                    actor=request.user,
                    source="superadmin_integrations",
                    notes="Updated allowed integrations",
                    metadata={"previousIntegrations": prev_integrations, "allowedIntegrations": cleaned},
                )

            from .plans import get_allowed_integrations_for_client
            effective = get_allowed_integrations_for_client(client)

        return Response(
            {
                "clientId": str(client_id),
                "allowedIntegrations": sub.allowed_integrations,
                "effectiveIntegrations": effective,
            }
        )


class SuperAdminSetIntegrationCredentialsView(APIView):
    """
    Set / update API keys, external_account_id, and settings for a tenant's integration.
    POST /api/v1/superadmin/clients/{client_id}/integrations/{integration_id}/credentials/
    Body: { "credentials": { "access_token": "...", ... }, "external_account_id": "...", "name": "..." }
    """

    permission_classes = [IsPlatformSuperAdmin]

    def post(self, request, client_id, integration_id):
        credentials = request.data.get("credentials")
        if credentials is not None and not isinstance(credentials, dict):
            raise ValidationFailed("credentials must be a JSON object.")

        from apps.crm.models import LeadSourceIntegration
        from apps.crm.integrations.crypto import encrypt_credentials

        with bypass_rls_context():
            item = LeadSourceIntegration.objects.filter(
                id=integration_id, client_id=client_id, deleted_at__isnull=True
            ).first()
            if not item:
                raise NotFound("Integration not found for this tenant.")

            update_fields = ["is_active", "updated_at"]
            if isinstance(credentials, dict) and credentials:
                item.encrypted_credentials = encrypt_credentials(credentials)
                update_fields.append("encrypted_credentials")
                if not request.data.get("external_account_id") and not item.external_account_id:
                    inferred_account = str(
                        credentials.get("page_id")
                        or credentials.get("pixel_id")
                        or credentials.get("form_id")
                        or credentials.get("shop_domain")
                        or ""
                    ).strip()
                    if inferred_account:
                        item.external_account_id = inferred_account
                        update_fields.append("external_account_id")

            if "external_account_id" in request.data:
                item.external_account_id = str(request.data.get("external_account_id") or "").strip()
                if "external_account_id" not in update_fields:
                    update_fields.append("external_account_id")
            if "name" in request.data and str(request.data.get("name") or "").strip():
                item.name = str(request.data["name"]).strip()
                update_fields.append("name")
            if "settings" in request.data and isinstance(request.data["settings"], dict):
                item.settings = request.data["settings"]
                update_fields.append("settings")

            item.is_active = bool(request.data.get("is_active", True))
            with transaction.atomic():
                if item.is_active or "external_account_id" in update_fields:
                    from apps.crm.integrations.services import ensure_account_not_claimed

                    ensure_account_not_claimed(item.provider, item.external_account_id, client_id)
                item.save(update_fields=update_fields)

        return Response({
            "id": str(item.id),
            "provider": item.provider,
            "name": item.name,
            "external_account_id": item.external_account_id,
            "has_credentials": bool(item.encrypted_credentials),
            "is_active": item.is_active,
        })


class SuperAdminToggleIntegrationView(APIView):
    """
    Activate / deactivate an integration for a tenant.
    POST /api/v1/superadmin/clients/{client_id}/integrations/{integration_id}/toggle/
    Body: { "is_active": true/false }
    """

    permission_classes = [IsPlatformSuperAdmin]

    def post(self, request, client_id, integration_id):
        is_active = bool(request.data.get("is_active", True))

        from apps.crm.models import LeadSourceIntegration

        with bypass_rls_context():
            item = LeadSourceIntegration.objects.filter(
                id=integration_id, client_id=client_id, deleted_at__isnull=True
            ).first()
            if not item:
                raise NotFound("Integration not found for this tenant.")

            item.is_active = is_active
            with transaction.atomic():
                if is_active:
                    from apps.crm.integrations.services import ensure_account_not_claimed

                    ensure_account_not_claimed(item.provider, item.external_account_id, client_id)
                item.save(update_fields=["is_active", "updated_at"])

        return Response({
            "id": str(item.id),
            "provider": item.provider,
            "name": item.name,
            "is_active": item.is_active,
        })


class SuperAdminSyncIntegrationView(APIView):
    """
    Trigger an immediate API poll/backfill for a tenant's integration.
    POST /api/v1/superadmin/clients/{client_id}/integrations/{integration_id}/sync/
    """

    permission_classes = [IsPlatformSuperAdmin]

    def post(self, request, client_id, integration_id):
        from datetime import timedelta
        from apps.crm.integrations.services import sync_integration_leads
        from apps.crm.models import LeadSourceIntegration

        with bypass_rls_context():
            item = LeadSourceIntegration.objects.filter(
                id=integration_id, client_id=client_id, deleted_at__isnull=True
            ).first()
            if not item:
                raise NotFound("Integration not found for this tenant.")
            if not item.is_active:
                raise ValidationFailed("Integration must be active before syncing.")

            days = request.data.get("days")
            if days is not None:
                try:
                    since = timezone.now() - timedelta(days=max(1, int(days)))
                except (TypeError, ValueError):
                    raise ValidationFailed("days must be an integer.")
            elif item.last_synced_at:
                since = item.last_synced_at
            else:
                since = timezone.now() - timedelta(days=7)

            try:
                stats = sync_integration_leads(item, since=since)
            except Exception as exc:
                raise ValidationFailed(str(exc))

        return Response({
            "id": str(item.id),
            "provider": item.provider,
            **stats,
        })


class SuperAdminAllIntegrationsView(APIView):
    """
    Platform-wide list of all tenant integrations (SuperAdmin overview).
    GET /api/v1/superadmin/integrations/
    Query params: search, provider, clientId, is_active
    """

    permission_classes = [IsPlatformSuperAdmin]

    def get(self, request):
        with bypass_rls_context():
            from apps.crm.models import LeadSourceIntegration
            qs = (
                LeadSourceIntegration.objects.filter(deleted_at__isnull=True)
                .select_related("client")
                .order_by("-created_at")
            )
            search = (request.query_params.get("search") or "").strip()
            if search:
                qs = qs.filter(
                    Q(name__icontains=search)
                    | Q(provider__icontains=search)
                    | Q(external_account_id__icontains=search)
                    | Q(client__name__icontains=search)
                )
            provider_filter = (request.query_params.get("provider") or "").strip()
            if provider_filter:
                qs = qs.filter(provider=provider_filter)
            client_id = (request.query_params.get("clientId") or "").strip()
            if client_id:
                qs = qs.filter(client_id=client_id)
            is_active = (request.query_params.get("is_active") or "").strip()
            if is_active:
                qs = qs.filter(is_active=(is_active.lower() == "true"))

            data = [
                {
                    "id": str(item.id),
                    "provider": item.provider,
                    "name": item.name,
                    "external_account_id": item.external_account_id,
                    "is_active": item.is_active,
                    "has_credentials": bool(item.encrypted_credentials),
                    "last_synced_at": item.last_synced_at.isoformat() if item.last_synced_at else None,
                    "clientId": str(item.client_id),
                    "clientName": item.client.name if item.client else "",
                    "created_at": item.created_at.isoformat() if item.created_at else None,
                }
                for item in qs[:200]
            ]
        return Response(envelope(data))


class SuperAdminRenewalRequestListView(APIView):
    """List tenant plan renewal requests for SuperAdmin confirmation."""

    permission_classes = [IsPlatformSuperAdmin]

    def get(self, request):
        with bypass_rls_context():
            qs = (
                PlanRenewalRequest.objects.select_related(
                    "client", "plan", "subscription", "requested_by", "reviewed_by"
                )
                .filter(client__deleted_at__isnull=True)
                .order_by("-created_at")
            )
            status_filter = (request.query_params.get("status") or "").strip().lower()
            if status_filter and status_filter != "all":
                qs = qs.filter(status=status_filter)

            client_id = (request.query_params.get("clientId") or "").strip()
            if client_id:
                qs = qs.filter(client_id=client_id)

            pending_count = PlanRenewalRequest.objects.filter(
                status="pending", client__deleted_at__isnull=True
            ).count()
            results = [serialize_renewal_request(req) for req in qs[:200]]

        return Response({"results": results, "pendingCount": pending_count})


class SuperAdminRenewalRequestApproveView(APIView):
    """Confirm & renew a tenant's subscription plan from a renewal request."""

    permission_classes = [IsPlatformSuperAdmin]

    def post(self, request, pk):
        with bypass_rls_context():
            req = (
                PlanRenewalRequest.objects.select_related(
                    "client", "plan", "subscription", "requested_by"
                )
                .filter(pk=pk)
                .first()
            )
            if not req:
                raise NotFound("Renewal request not found.")
            if req.client is None or req.client.deleted_at is not None:
                raise ValidationFailed(
                    "Cannot approve a renewal request for a deleted tenant.",
                    code="TENANT_DELETED",
                )
            if req.status != "pending":
                raise ValidationFailed(
                    f"This renewal request has already been {req.status}."
                )

            plan_id = request.data.get("plan_id") or request.data.get("planId")
            plan = req.plan
            if plan_id:
                plan = Plan.objects.filter(pk=plan_id).first()
                if not plan:
                    raise ValidationFailed("Selected plan does not exist.")

            billing_cycle = (
                request.data.get("billing_cycle")
                or request.data.get("billingCycle")
                or req.billing_cycle
                or "monthly"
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
                duration_days = req.duration_days or (365 if billing_cycle == "yearly" else 30)

            admin_notes = str(
                request.data.get("admin_notes")
                or request.data.get("adminNotes")
                or request.data.get("notes")
                or ""
            ).strip()

            custom_price = request.data.get("custom_price")
            if custom_price == "":
                custom_price = None

            now = timezone.now()
            with transaction.atomic():
                sub = Subscription.objects.filter(client=req.client).select_related("plan").first()
                prev_plan = sub.plan if sub else None
                prev_status = sub.status if sub else ""
                base_start = (
                    sub.current_period_end
                    if (sub and sub.current_period_end and sub.current_period_end > now)
                    else now
                )
                period_end = base_start + timedelta(days=duration_days)

                sub_defaults = {
                    "plan": plan,
                    "status": "active",
                    "billing_cycle": billing_cycle,
                    "trial_ends_at": None,
                    "current_period_start": now,
                    "current_period_end": period_end,
                    "extra_time_until": None,
                    "extra_time_note": "",
                }
                if custom_price is not None:
                    sub_defaults["custom_price"] = Decimal(str(custom_price))

                sub, _ = Subscription.objects.update_or_create(
                    client=req.client,
                    defaults=sub_defaults,
                )
                event_type = classify_plan_change_event(prev_plan, plan, is_renewal=True)
                record_subscription_history(
                    client=req.client,
                    subscription=sub,
                    event_type=event_type,
                    plan=plan,
                    previous_plan=prev_plan,
                    previous_status=prev_status,
                    actor=request.user,
                    source="renewal_approved",
                    notes=admin_notes or req.tenant_notes or f"Renewal approved for {plan.name} ({billing_cycle}, {duration_days}d)",
                    metadata={"renewalRequestId": str(req.id), "durationDays": duration_days},
                )

                req.client.plan = plan.name
                req.client.status = "Active"
                req.client.save(update_fields=["plan", "status", "updated_at"])

                req.subscription = sub
                req.plan = plan
                req.billing_cycle = billing_cycle
                req.duration_days = duration_days
                req.status = "approved"
                req.admin_notes = admin_notes
                req.reviewed_by = request.user
                req.reviewed_at = now
                req.save(
                    update_fields=[
                        "subscription",
                        "plan",
                        "billing_cycle",
                        "duration_days",
                        "status",
                        "admin_notes",
                        "reviewed_by",
                        "reviewed_at",
                        "updated_at",
                    ]
                )

            req.refresh_from_db()
            client = Client.objects.select_related("subscription", "subscription__plan").get(
                pk=req.client_id
            )
            return Response(
                {
                    "renewalRequest": serialize_renewal_request(req),
                    "tenant": SuperAdminClientDetailSerializer(client).data,
                }
            )


class SuperAdminRenewalRequestRejectView(APIView):
    """Reject a pending tenant plan renewal request."""

    permission_classes = [IsPlatformSuperAdmin]

    def post(self, request, pk):
        with bypass_rls_context():
            req = (
                PlanRenewalRequest.objects.select_related("client", "plan", "requested_by")
                .filter(pk=pk)
                .first()
            )
            if not req:
                raise NotFound("Renewal request not found.")
            if req.client is None or req.client.deleted_at is not None:
                raise ValidationFailed(
                    "Cannot approve a renewal request for a deleted tenant.",
                    code="TENANT_DELETED",
                )
            if req.status != "pending":
                raise ValidationFailed(
                    f"This renewal request has already been {req.status}."
                )

            admin_notes = str(
                request.data.get("admin_notes")
                or request.data.get("adminNotes")
                or request.data.get("notes")
                or ""
            ).strip()

            req.status = "rejected"
            req.admin_notes = admin_notes
            req.reviewed_by = request.user
            req.reviewed_at = timezone.now()
            req.save(
                update_fields=[
                    "status",
                    "admin_notes",
                    "reviewed_by",
                    "reviewed_at",
                    "updated_at",
                ]
            )
            sub = Subscription.objects.filter(client=req.client).select_related("plan").first()
            record_subscription_history(
                client=req.client,
                subscription=sub,
                event_type="renewal_rejected",
                plan=req.plan,
                previous_plan=sub.plan if sub else None,
                previous_status=sub.status if sub else "",
                actor=request.user,
                source="renewal_rejected",
                notes=admin_notes or req.tenant_notes or f"Renewal request rejected for {req.plan.name}",
                metadata={"renewalRequestId": str(req.id)},
            )
            return Response({"renewalRequest": serialize_renewal_request(req)})


def serialize_subscription_history(row):
    """Serialize a SubscriptionHistory instance to camelCase dict for the API."""
    return {
        "id": str(row.id),
        "clientId": str(row.client_id),
        "clientName": row.client.name if row.client_id and row.client else "",
        "clientSlug": row.client.slug if row.client_id and row.client else "",
        "subscriptionId": str(row.subscription_id) if row.subscription_id else None,
        "eventType": row.event_type,
        "eventLabel": row.get_event_type_display(),
        "previousPlanId": str(row.previous_plan_id) if row.previous_plan_id else None,
        "previousPlanName": row.previous_plan_name or (row.previous_plan.name if row.previous_plan_id and row.previous_plan else ""),
        "planId": str(row.plan_id) if row.plan_id else None,
        "planName": row.plan_name or (row.plan.name if row.plan_id and row.plan else ""),
        "status": row.status,
        "previousStatus": row.previous_status,
        "billingCycle": row.billing_cycle,
        "price": float(row.price) if row.price is not None else None,
        "currency": row.currency or "INR",
        "periodStart": row.period_start.isoformat() if row.period_start else None,
        "periodEnd": row.period_end.isoformat() if row.period_end else None,
        "extraTimeUntil": row.extra_time_until.isoformat() if row.extra_time_until else None,
        "extraUsers": row.extra_users,
        "extraFeatures": row.extra_features or {},
        "allowedIntegrations": row.allowed_integrations or [],
        "actorId": str(row.actor_id) if row.actor_id else None,
        "actorName": row.actor_name or "SYSTEM",
        "actorEmail": row.actor_email or "",
        "source": row.source,
        "notes": row.notes or "",
        "metadata": row.metadata or {},
        "createdAt": row.created_at.isoformat() if row.created_at else None,
    }


class SuperAdminSubscriptionHistoryListView(APIView):
    """Global subscription & plan history feed across all tenants for SuperAdmin.

    GET /api/v1/superadmin/subscription-history/
    Query params: client_id, plan_id, event_type, search, date_from, date_to, page, page_size
    """

    permission_classes = [IsPlatformSuperAdmin]

    def get(self, request):
        with bypass_rls_context():
            qs = SubscriptionHistory.objects.select_related(
                "client", "plan", "previous_plan", "actor"
            ).all()

            client_id = request.query_params.get("client_id") or request.query_params.get("clientId")
            plan_id = request.query_params.get("plan_id") or request.query_params.get("planId")
            event_type = (request.query_params.get("event_type") or request.query_params.get("eventType") or "").strip()
            search = (request.query_params.get("search") or "").strip()
            date_from = (request.query_params.get("date_from") or request.query_params.get("dateFrom") or "").strip()
            date_to = (request.query_params.get("date_to") or request.query_params.get("dateTo") or "").strip()

            if client_id:
                qs = qs.filter(client_id=client_id)
            if plan_id:
                qs = qs.filter(Q(plan_id=plan_id) | Q(previous_plan_id=plan_id))
            if event_type:
                qs = qs.filter(event_type=event_type)
            if search:
                qs = qs.filter(
                    Q(client__name__icontains=search)
                    | Q(plan_name__icontains=search)
                    | Q(previous_plan_name__icontains=search)
                    | Q(actor_name__icontains=search)
                    | Q(actor_email__icontains=search)
                    | Q(notes__icontains=search)
                )
            if date_from:
                qs = qs.filter(created_at__date__gte=date_from)
            if date_to:
                qs = qs.filter(created_at__date__lte=date_to)

            summary = {
                "total": qs.count(),
                "subscribed": qs.filter(event_type="subscribed").count(),
                "renewed": qs.filter(event_type="renewed").count(),
                "planChanges": qs.filter(event_type__in=["plan_changed", "upgraded", "downgraded"]).count(),
                "statusChanges": qs.filter(event_type__in=["suspended", "activated", "cancelled", "expired"]).count(),
            }

            try:
                page = max(1, int(request.query_params.get("page") or 1))
            except (TypeError, ValueError):
                page = 1
            try:
                page_size = min(100, max(1, int(request.query_params.get("page_size") or request.query_params.get("pageSize") or 20)))
            except (TypeError, ValueError):
                page_size = 20

            total_count = summary["total"]
            offset = (page - 1) * page_size
            rows = list(qs[offset : offset + page_size])

            return Response(
                {
                    "results": [serialize_subscription_history(r) for r in rows],
                    "count": total_count,
                    "page": page,
                    "pageSize": page_size,
                    "summary": summary,
                    "eventTypes": [
                        {"value": code, "label": label}
                        for code, label in SubscriptionHistory.EVENT_TYPES
                    ],
                }
            )
