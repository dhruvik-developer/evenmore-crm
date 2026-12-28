"""SaaS feature catalogue and default plan seeding."""
from decimal import Decimal

from .models import Plan

SAAS_FEATURE_CATALOGUE = [
    {
        "key": "leads_deals",
        "label": "Core Leads & Deals Pipeline",
        "category": "Core CRM",
        "description": "Manage leads, deals, pipeline stages, and basic activity tracking.",
        "defaultPrice": 499,
        "core": True,
    },
    {
        "key": "tasks_reminders",
        "label": "Tasks & Reminders",
        "category": "Core CRM",
        "description": "Follow-up tasks, due-date reminders, and daily task lists.",
        "defaultPrice": 199,
        "core": True,
    },
    {
        "key": "calendar_meetings",
        "label": "Calendar & Meetings",
        "category": "Core CRM",
        "description": "Schedule client meetings, view unified CRM calendar, and sync reminders.",
        "defaultPrice": 199,
        "core": False,
    },
    {
        "key": "parties_products",
        "label": "Parties & Product Inventory",
        "category": "Core CRM",
        "description": "Customer/vendor directory and product/service catalogue.",
        "defaultPrice": 299,
        "core": True,
    },
    {
        "key": "crm_setup",
        "label": "CRM System Setup",
        "category": "Core CRM",
        "description": "Configure CRM pipelines, stages, lead sources, and workflow setup.",
        "defaultPrice": 199,
        "core": True,
    },
    {
        "key": "administration",
        "label": "Administration (Users, Roles & Settings)",
        "category": "Administration",
        "description": "Manage tenant users, roles, departments, and company profile settings.",
        "defaultPrice": 299,
        "core": True,
    },
    {
        "key": "support_tickets",
        "label": "Support Tickets & Helpdesk",
        "category": "Administration",
        "description": "Manage customer and internal support tickets and helpdesk workflows.",
        "defaultPrice": 299,
        "core": False,
    },
    {
        "key": "contracts",
        "label": "Contracts Management",
        "category": "Sales & Delivery",
        "description": "Create, track, and manage client contracts and renewals.",
        "defaultPrice": 499,
        "core": False,
    },
    {
        "key": "projects",
        "label": "Projects Management",
        "category": "Sales & Delivery",
        "description": "Convert won deals/contracts into tracked delivery projects.",
        "defaultPrice": 499,
        "core": False,
    },
    {
        "key": "stage_tasks",
        "label": "Stage-Based Task Automation",
        "category": "Sales & Delivery",
        "description": "Automatically generate tasks when leads move between stages.",
        "defaultPrice": 399,
        "core": False,
    },
    {
        "key": "calling_pools",
        "label": "Calling Pools & Calling Reports",
        "category": "Team & Calling",
        "description": "Distribute calling lists to tele-callers and track call outcomes.",
        "defaultPrice": 599,
        "core": False,
    },
    {
        "key": "team_allocations",
        "label": "Team Roster & Allocations",
        "category": "Team & Calling",
        "description": "Manage team roster, task allocations, and user workload.",
        "defaultPrice": 399,
        "core": False,
    },
    {
        "key": "live_chat",
        "label": "Live Chat & Team Messaging",
        "category": "Team & Calling",
        "description": "Real-time direct and group chat rooms for internal team collaboration.",
        "defaultPrice": 299,
        "core": False,
    },
    {
        "key": "public_forms",
        "label": "Public Lead Forms & Builder",
        "category": "Lead Capture",
        "description": "Build embeddable public lead capture forms with custom fields.",
        "defaultPrice": 399,
        "core": False,
    },
    {
        "key": "reports_export",
        "label": "Full Reports & CSV/PDF Export",
        "category": "Analytics",
        "description": "Detailed CRM analytics, conversion funnels, and data exports.",
        "defaultPrice": 499,
        "core": False,
    },
    {
        "key": "custom_fields",
        "label": "Custom Fields Builder",
        "category": "Customization",
        "description": "Add custom fields to leads, deals, and parties.",
        "defaultPrice": 299,
        "core": False,
    },
    {
        "key": "greeting_templates",
        "label": "Greeting Templates & Celebrations",
        "category": "Customization",
        "description": "Automated birthday/anniversary greeting templates and celebration tracking.",
        "defaultPrice": 299,
        "core": False,
    },
    {
        "key": "webhooks",
        "label": "Inbound & Outbound Webhooks",
        "category": "Integrations",
        "description": "Connect Meta/Google lead webhooks and outbound event webhooks.",
        "defaultPrice": 799,
        "core": False,
    },
    {
        "key": "ai_gen_post",
        "label": "AI Gen Post Integration",
        "category": "Integrations",
        "description": "Connect AI content generation and social lead workflows.",
        "defaultPrice": 599,
        "core": False,
    },
    {
        "key": "omnichannel",
        "label": "Omnichannel Notifications",
        "category": "Integrations",
        "description": "Send WhatsApp, SMS, and email notifications from CRM.",
        "defaultPrice": 699,
        "core": False,
    },
    {
        "key": "user_locations",
        "label": "User Location Tracking",
        "category": "Enterprise",
        "description": "Track field sales rep check-ins and locations.",
        "defaultPrice": 499,
        "core": False,
    },
    {
        "key": "custom_roles",
        "label": "Custom Roles & Granular RBAC",
        "category": "Enterprise",
        "description": "Create custom roles with fine-grained module permissions.",
        "defaultPrice": 499,
        "core": False,
    },
    {
        "key": "audit_logs",
        "label": "Audit Logs & Backup/Restore",
        "category": "Enterprise",
        "description": "Full compliance audit trail and workspace backup/restore.",
        "defaultPrice": 599,
        "core": False,
    },
    {
        "key": "hrms_attendance",
        "label": "HRMS Attendance & Check-ins",
        "category": "HR / Team Operations",
        "description": "Daily attendance, check-in / check-out and attendance reports.",
        "defaultPrice": 299,
        "core": False,
    },
    {
        "key": "hrms_leave",
        "label": "HRMS Leave Management",
        "category": "HR / Team Operations",
        "description": "Leave applications, approvals, leave types and balances.",
        "defaultPrice": 299,
        "core": False,
    },
]

DEFAULT_FEATURE_PRICES = {
    item["key"]: item["defaultPrice"] for item in SAAS_FEATURE_CATALOGUE
}


def get_effective_feature_prices():
    """Return ``{feature_key: price}`` with DB overrides applied."""
    from .models import CatalogItemPrice

    prices = {k: float(v) for k, v in DEFAULT_FEATURE_PRICES.items()}
    for row in CatalogItemPrice.objects.filter(item_type="feature"):
        if row.item_key in prices:
            prices[row.item_key] = float(row.price_monthly)
    return prices


def get_effective_feature_catalogue():
    """Return ``SAAS_FEATURE_CATALOGUE`` with DB-overridden ``defaultPrice`` values."""
    prices = get_effective_feature_prices()
    return [
        {**item, "defaultPrice": prices.get(item["key"], item["defaultPrice"])}
        for item in SAAS_FEATURE_CATALOGUE
    ]


def get_effective_integration_prices():
    """Return ``{integration_key: price}`` with DB overrides applied."""
    from apps.crm.integrations.catalog import DEFAULT_INTEGRATION_PRICES
    from .models import CatalogItemPrice

    prices = {k: float(v) for k, v in DEFAULT_INTEGRATION_PRICES.items()}
    for row in CatalogItemPrice.objects.filter(item_type="integration"):
        if row.item_key in prices:
            prices[row.item_key] = float(row.price_monthly)
    return prices


def get_effective_integration_categories():
    """Return integration categories with DB-overridden ``defaultPrice`` values."""
    from apps.crm.integrations.catalog import get_categories

    prices = get_effective_integration_prices()
    categories = []
    for cat in get_categories():
        categories.append(
            {
                **cat,
                "integrations": [
                    {
                        **integ,
                        "defaultPrice": prices.get(integ["key"], integ.get("defaultPrice", 0)),
                    }
                    for integ in cat.get("integrations", [])
                ],
            }
        )
    return categories


def ensure_default_plans():
    """Seed or update Starter, Growth, and Enterprise plans.

    Creates the default plans when none exist, and updates feature/quota
    fields on existing plans so that code changes to ``plans.py`` are
    reflected in the database rather than silently ignored.
    """
    starter_features = {
        "leads_deals": True,
        "tasks_reminders": True,
        "calendar_meetings": True,
        "parties_products": True,
        "crm_setup": True,
        "administration": True,
        "support_tickets": False,
        "contracts": False,
        "projects": False,
        "stage_tasks": False,
        "calling_pools": False,
        "team_allocations": False,
        "live_chat": False,
        "public_forms": False,
        "reports_export": False,
        "custom_fields": False,
        "greeting_templates": False,
        "webhooks": False,
        "ai_gen_post": False,
        "omnichannel": False,
        "user_locations": False,
        "custom_roles": False,
        "audit_logs": False,
        "hrms_attendance": False,
        "hrms_leave": False,
    }
    growth_features = {
        **starter_features,
        "support_tickets": True,
        "contracts": True,
        "projects": True,
        "stage_tasks": True,
        "calling_pools": True,
        "team_allocations": True,
        "live_chat": True,
        "public_forms": True,
        "reports_export": True,
        "custom_fields": True,
        "greeting_templates": True,
    }
    enterprise_features = {item["key"]: True for item in SAAS_FEATURE_CATALOGUE}

    from apps.crm.integrations.catalog import DEFAULT_INTEGRATION_PRICES

    Plan.objects.get_or_create(
        code="starter",
        defaults={
            "name": "Starter",
            "description": "Essential CRM for solo founders and small sales teams.",
            "price_monthly": Decimal("999.00"),
            "price_yearly": Decimal("9990.00"),
            "currency": "INR",
            "max_users": 5,
            "price_per_extra_user": Decimal("299.00"),
            "max_leads": 1000,
            "max_storage_mb": 1024,
            "features": starter_features,
            "feature_prices": DEFAULT_FEATURE_PRICES,
            "integration_prices": DEFAULT_INTEGRATION_PRICES,
            "is_active": True,
            "sort_order": 1,
        },
    )
    Plan.objects.get_or_create(
        code="growth",
        defaults={
            "name": "Growth",
            "description": "Full sales pipeline, calling pools, contracts, projects & forms.",
            "price_monthly": Decimal("2999.00"),
            "price_yearly": Decimal("29990.00"),
            "currency": "INR",
            "max_users": 25,
            "price_per_extra_user": Decimal("199.00"),
            "max_leads": 15000,
            "max_storage_mb": 10240,
            "features": growth_features,
            "feature_prices": DEFAULT_FEATURE_PRICES,
            "integration_prices": DEFAULT_INTEGRATION_PRICES,
            "is_active": True,
            "sort_order": 2,
        },
    )
    Plan.objects.get_or_create(
        code="enterprise",
        defaults={
            "name": "Enterprise",
            "description": "Unlimited scale with webhooks, omnichannel, audit logs & custom RBAC.",
            "price_monthly": Decimal("7999.00"),
            "price_yearly": Decimal("79990.00"),
            "currency": "INR",
            "max_users": 0,
            "price_per_extra_user": Decimal("0.00"),
            "max_leads": 0,
            "max_storage_mb": 102400,
            "features": enterprise_features,
            "feature_prices": DEFAULT_FEATURE_PRICES,
            "allowed_integrations": ["*"],
            "integration_prices": DEFAULT_INTEGRATION_PRICES,
            "is_active": True,
            "sort_order": 3,
        },
    )


def resolve_client_features(client):
    """Return a ``{feature_key: bool}`` map for ``client`` from its subscription plan.

    Falls back to ``Plan`` matching ``client.plan`` by code/name if no
    ``Subscription`` row exists, and defaults core features to ``True`` when
    an older plan record predates newly added catalogue keys. A core feature a
    plan explicitly sets to ``False`` stays off.
    """
    from django.db.models import Q
    from apps.core.tenancy import bypass_rls_context
    from .models import Subscription

    if client is None:
        return {item["key"]: True for item in SAAS_FEATURE_CATALOGUE}

    plan_features = None
    extra_features = {}
    with bypass_rls_context():
        sub = (
            Subscription.objects.filter(client_id=client.id)
            .select_related("plan")
            .first()
        )
        if sub:
            if isinstance(getattr(sub, "extra_features", None), dict):
                extra_features = sub.extra_features
            if sub.plan and isinstance(sub.plan.features, dict):
                plan_features = sub.plan.features
        elif getattr(client, "plan", None):
            plan_obj = Plan.objects.filter(
                Q(code__iexact=str(client.plan).strip())
                | Q(name__iexact=str(client.plan).strip())
            ).first()
            if plan_obj and isinstance(plan_obj.features, dict):
                plan_features = plan_obj.features

    if plan_features is None:
        return {item["key"]: True for item in SAAS_FEATURE_CATALOGUE}

    result = {}
    for item in SAAS_FEATURE_CATALOGUE:
        key = item["key"]
        is_core = bool(item.get("core", False))
        if key in plan_features:
            # Explicitly set in the plan (True or False). An explicit False
            # stays off even if the key is core.
            enabled = bool(plan_features[key])
        elif is_core:
            # Core feature missing from an older plan record predating newly
            # added catalogue keys -> default to True.
            enabled = True
        else:
            # Non-core feature missing -> default to False.
            enabled = False
        # Extra features (addons assigned via Subscription.extra_features)
        # can enable a feature beyond what the base plan includes.
        if extra_features.get(key):
            enabled = True
        result[key] = enabled
    return result


def resolve_client_features_by_id(client_id):
    """Resolve ``{feature_key: bool}`` for a tenant UUID."""
    from apps.core.tenancy import bypass_rls_context
    from .models import Client

    if not client_id:
        return {item["key"]: True for item in SAAS_FEATURE_CATALOGUE}
    with bypass_rls_context():
        client = Client.objects.filter(pk=client_id).first()
    return resolve_client_features(client)


def plan_allowed_permission_ids(client_or_id):
    """Return the set of ``Permission.id`` values included in the tenant's plan."""
    from .models import Client, Permission
    from .permission_catalogue import is_permission_allowed_for_features

    if client_or_id is None:
        return set(Permission.objects.values_list("id", flat=True))
    features = (
        resolve_client_features(client_or_id)
        if isinstance(client_or_id, Client)
        else resolve_client_features_by_id(client_or_id)
    )
    return {
        pid
        for pid in Permission.objects.values_list("id", flat=True)
        if is_permission_allowed_for_features(pid, features)
    }


def get_allowed_integrations_for_client(client):
    """Return allowed integration provider keys for ``client``.

    Subscription semantics:
        - ``None``: inherit the plan's ``allowed_integrations``.
        - ``[]`` or containing ``"none"``: no integrations allowed.
        - ``["*"]`` or list of keys: explicit override.

    Returns:
        ``["*"]`` when all integrations are allowed,
        a list of allowed provider keys (e.g. ``["meta", "facebook_lead"]``),
        or ``[]`` when no integrations are subscribed or subscription is inactive.
    """
    from django.db.models import Q
    from apps.core.tenancy import bypass_rls_context
    from .models import Subscription

    if client is None:
        return ["*"]

    if getattr(client, "status", "Active") != "Active":
        return []

    with bypass_rls_context():
        sub = (
            Subscription.objects.filter(client_id=client.id)
            .select_related("plan")
            .first()
        )
        if sub:
            if sub.status not in ("active", "trialing"):
                return []
            sub_allowed = getattr(sub, "allowed_integrations", None)
            if isinstance(sub_allowed, list):
                cleaned = [str(k).strip().lower() for k in sub_allowed if str(k).strip()]
                if not cleaned or "none" in cleaned:
                    return []
                return cleaned
            if sub.plan:
                plan_allowed = getattr(sub.plan, "allowed_integrations", None) or []
                if isinstance(plan_allowed, list) and len(plan_allowed) > 0:
                    cleaned = [str(k).strip().lower() for k in plan_allowed if str(k).strip()]
                    if not cleaned or "none" in cleaned:
                        return []
                    return cleaned
                sub_extra = getattr(sub, "extra_features", None) or {}
                if (isinstance(sub.plan.features, dict) and sub.plan.features.get("webhooks")) or (
                    isinstance(sub_extra, dict) and sub_extra.get("webhooks")
                ):
                    return ["*"]
                return []

        if getattr(client, "plan", None):
            plan_obj = Plan.objects.filter(
                Q(code__iexact=str(client.plan).strip())
                | Q(name__iexact=str(client.plan).strip())
            ).first()
            if plan_obj:
                plan_allowed = getattr(plan_obj, "allowed_integrations", None) or []
                if isinstance(plan_allowed, list) and len(plan_allowed) > 0:
                    cleaned = [str(k).strip().lower() for k in plan_allowed if str(k).strip()]
                    if not cleaned or "none" in cleaned:
                        return []
                    return cleaned
                if isinstance(plan_obj.features, dict) and plan_obj.features.get("webhooks"):
                    return ["*"]
                return []

    return []


def calendar_days_delta(target_dt, now=None, tz_name=None):
    """Calendar-day difference ``(target_date - today).days`` in a single timezone.

    Returns ``0`` for any time today, ``-1`` for yesterday, ``1`` for tomorrow.
    Falls back to the server's active timezone when ``tz_name`` is missing/invalid.
    """
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
    from django.utils import timezone as dj_tz

    if target_dt is None:
        return 0
    if now is None:
        now = dj_tz.now()
    tz = dj_tz.get_current_timezone()
    if tz_name:
        try:
            tz = ZoneInfo(str(tz_name).strip())
        except (ZoneInfoNotFoundError, ValueError, KeyError):
            pass
    target_date = dj_tz.localtime(target_dt, tz).date()
    today_date = dj_tz.localtime(now, tz).date()
    return (target_date - today_date).days


def is_integration_allowed_for_client(client, provider_key: str):
    """Check whether ``client`` is entitled to use ``provider_key``."""
    key = (provider_key or "").strip().lower()
    if not key:
        return False, "Provider is required."
    allowed = get_allowed_integrations_for_client(client)
    if "*" in allowed or key in allowed:
        return True, ""
    return (
        False,
        f"Your current subscription does not include the '{key}' integration. Please contact support or upgrade your plan.",
    )


def serialize_renewal_request(req):
    """Serialize a ``PlanRenewalRequest`` for tenant and superadmin payloads."""
    if req is None:
        return None
    return {
        "id": str(req.id),
        "clientId": str(req.client_id),
        "clientName": req.client.name if req.client_id else "",
        "clientSlug": req.client.slug if req.client_id else "",
        "planId": str(req.plan_id),
        "planCode": req.plan.code if req.plan_id else "",
        "planName": req.plan.name if req.plan_id else "",
        "billingCycle": req.billing_cycle,
        "durationDays": req.duration_days,
        "status": req.status,
        "tenantNotes": req.tenant_notes or "",
        "adminNotes": req.admin_notes or "",
        "requestedById": str(req.requested_by_id) if req.requested_by_id else None,
        "requestedByName": req.requested_by.name if req.requested_by else "",
        "requestedByEmail": req.requested_by.email if req.requested_by else "",
        "reviewedByName": req.reviewed_by.name if req.reviewed_by else "",
        "reviewedAt": req.reviewed_at.isoformat() if req.reviewed_at else None,
        "createdAt": req.created_at.isoformat() if req.created_at else None,
    }


def get_subscription_state(client_or_id, *, include_requests=True):
    """Compute live subscription status, remaining days, extra-time, and expiry for a tenant."""
    import math
    from django.utils import timezone
    from apps.core.tenancy import bypass_rls_context
    from .models import Client, PlanRenewalRequest, Subscription

    if client_or_id is None:
        return {
            "hasSubscription": False,
            "planId": None,
            "planCode": None,
            "planName": "Standard",
            "billingCycle": "monthly",
            "status": "active",
            "rawStatus": "active",
            "currentPeriodStart": None,
            "currentPeriodEnd": None,
            "extraTimeUntil": None,
            "extraTimeNote": "",
            "effectiveEnd": None,
            "remainingDays": None,
            "isExpired": False,
            "isInExtraTime": False,
            "maxUsers": 0,
            "extraUsers": 0,
            "totalAllowedUsers": 0,
            "activeUsers": 0,
            "pricePerExtraUser": 0.0,
            "extraUsersMonthlyCost": 0.0,
            "pendingRenewalRequest": None,
            "lastRenewalRequest": None,
        }

    client_id = getattr(client_or_id, "id", client_or_id)
    now = timezone.now()

    with bypass_rls_context():
        client = (
            client_or_id
            if isinstance(client_or_id, Client)
            else Client.objects.filter(pk=client_id).first()
        )
        sub = (
            Subscription.objects.filter(client_id=client_id)
            .select_related("plan")
            .first()
        )
        pending_req = None
        last_req = None
        if include_requests:
            reqs = list(
                PlanRenewalRequest.objects.filter(client_id=client_id)
                .select_related("client", "plan", "requested_by", "reviewed_by")
                .order_by("-created_at")[:5]
            )
            if reqs:
                last_req = reqs[0]
                pending_req = next((r for r in reqs if r.status == "pending"), None)

    if not sub:
        seat_summary = get_user_seat_summary(client or client_id)
        return {
            "hasSubscription": False,
            "planId": None,
            "planCode": None,
            "planName": (client.plan if client else None) or "Standard",
            "billingCycle": "monthly",
            "status": "active",
            "rawStatus": "active",
            "currentPeriodStart": None,
            "currentPeriodEnd": None,
            "extraTimeUntil": None,
            "extraTimeNote": "",
            "effectiveEnd": None,
            "remainingDays": None,
            "isExpired": False,
            "isInExtraTime": False,
            **seat_summary,
            "pendingRenewalRequest": serialize_renewal_request(pending_req),
            "lastRenewalRequest": serialize_renewal_request(last_req),
        }

    base_end = sub.current_period_end or sub.trial_ends_at
    extra_until = sub.extra_time_until
    candidates = [d for d in (base_end, extra_until) if d is not None]
    effective_end = max(candidates) if candidates else None

    is_in_extra_time = bool(
        extra_until
        and extra_until > now
        and (base_end is None or base_end <= now or extra_until > base_end)
        and sub.status not in ("suspended", "cancelled")
    )

    if sub.status in ("suspended", "cancelled"):
        is_expired = True
    elif is_in_extra_time:
        is_expired = False
    elif sub.status == "expired":
        is_expired = True
    elif effective_end is not None and effective_end <= now:
        is_expired = True
    else:
        is_expired = False

    if is_expired:
        remaining_days = 0
    elif effective_end is None:
        remaining_days = None
    else:
        remaining_days = max(1, math.ceil((effective_end - now).total_seconds() / 86400))

    if is_in_extra_time:
        eff_status = "extra_time"
    elif is_expired and sub.status in ("active", "trialing"):
        eff_status = "expired"
    else:
        eff_status = sub.status

    seat_summary = get_user_seat_summary(client or client_id)
    return {
        "hasSubscription": True,
        "planId": str(sub.plan_id) if sub.plan_id else None,
        "planCode": sub.plan.code if sub.plan_id else None,
        "planName": sub.plan.name if sub.plan_id else ((client.plan if client else None) or "Standard"),
        "billingCycle": sub.billing_cycle,
        "status": eff_status,
        "rawStatus": sub.status,
        "currentPeriodStart": sub.current_period_start.isoformat() if sub.current_period_start else None,
        "currentPeriodEnd": base_end.isoformat() if base_end else None,
        "extraTimeUntil": extra_until.isoformat() if extra_until else None,
        "extraTimeNote": sub.extra_time_note or "",
        "effectiveEnd": effective_end.isoformat() if effective_end else None,
        "remainingDays": remaining_days,
        "isExpired": is_expired,
        "isInExtraTime": is_in_extra_time,
        **seat_summary,
        "pendingRenewalRequest": serialize_renewal_request(pending_req),
        "lastRenewalRequest": serialize_renewal_request(last_req),
    }


def get_user_seat_summary(client_or_id):
    """Return user-seat quota, extra seats, active user count, and extra seat cost."""
    from django.db.models import Q
    from apps.core.tenancy import bypass_rls_context
    from .models import Client, Plan, Subscription, User

    default_summary = {
        "maxUsers": 0,
        "extraUsers": 0,
        "totalAllowedUsers": 0,
        "activeUsers": 0,
        "pricePerExtraUser": 0.0,
        "extraUsersMonthlyCost": 0.0,
    }
    if client_or_id is None:
        return default_summary

    client_id = getattr(client_or_id, "id", client_or_id)
    with bypass_rls_context():
        client = (
            client_or_id
            if isinstance(client_or_id, Client)
            else Client.objects.filter(pk=client_id).first()
        )
        if client is None:
            return default_summary

        plan = None
        extra_users = 0
        sub = Subscription.objects.filter(client_id=client.id).select_related("plan").first()
        if sub:
            extra_users = int(getattr(sub, "extra_users", 0) or 0)
            if sub.plan:
                plan = sub.plan
        if plan is None and getattr(client, "plan", None):
            plan = Plan.objects.filter(
                Q(code__iexact=str(client.plan).strip()) | Q(name__iexact=str(client.plan).strip())
            ).first()

        active_users = (
            User.objects.filter(
                client_id=client.id, deleted_at__isnull=True, status="Active", is_superuser=False
            )
            .exclude(role__code="CU")
            .count()
        )

    if plan is None:
        return {**default_summary, "activeUsers": active_users}

    max_users = int(getattr(plan, "max_users", 0) or 0)
    price_per_extra = float(getattr(plan, "price_per_extra_user", 0) or 0)
    if max_users <= 0:
        return {
            "maxUsers": 0,
            "extraUsers": 0,
            "totalAllowedUsers": 0,
            "activeUsers": active_users,
            "pricePerExtraUser": price_per_extra,
            "extraUsersMonthlyCost": 0.0,
        }

    total_allowed = max_users + max(0, extra_users)
    extra_cost = round(max(0, extra_users) * price_per_extra, 2)
    return {
        "maxUsers": max_users,
        "extraUsers": max(0, extra_users),
        "totalAllowedUsers": total_allowed,
        "activeUsers": active_users,
        "pricePerExtraUser": price_per_extra,
        "extraUsersMonthlyCost": extra_cost,
    }


def check_user_seat_limit(client):
    """Check whether the tenant can add one more user under its plan's max_users + extra_users.

    Returns (allowed, reason). When allowed is False, the caller should refuse
    the user creation/invitation with a structured error.
    """
    summary = get_user_seat_summary(client)
    total_allowed = summary["totalAllowedUsers"]
    if total_allowed <= 0:
        return True, ""  # Unlimited

    active_users = summary["activeUsers"]
    if active_users >= total_allowed:
        included = summary["maxUsers"]
        extra = summary["extraUsers"]
        rate = summary["pricePerExtraUser"]
        rate_hint = f" (₹{rate:,.0f}/extra staff/mo)" if rate > 0 else ""
        return False, (
            f"User seat limit reached ({active_users}/{total_allowed}: "
            f"{included} included + {extra} extra). "
            f"Add extra staff seats{rate_hint} or upgrade your plan to add more users."
        )
    return True, ""


def classify_plan_change_event(previous_plan, new_plan, *, is_renewal=False):
    """Determine the SubscriptionHistory event_type for a plan assignment."""
    if previous_plan is None:
        return "subscribed"
    if new_plan is None:
        return "plan_changed"
    if previous_plan.id == new_plan.id:
        return "renewed" if is_renewal else "plan_changed"
    prev_price = Decimal(str(previous_plan.price_monthly or 0))
    new_price = Decimal(str(new_plan.price_monthly or 0))
    if new_price > prev_price:
        return "upgraded"
    if new_price < prev_price:
        return "downgraded"
    return "plan_changed"


def record_subscription_history(
    *,
    client,
    subscription=None,
    event_type,
    plan=None,
    previous_plan=None,
    previous_status="",
    actor=None,
    source="superadmin",
    notes="",
    metadata=None,
    price_override=None,
):
    """Append an immutable row to ``saas_subscription_history``.

    Snapshots the effective plan, status, billing cycle, price, period dates,
    extra users/features, allowed integrations, and acting user so historical
    records remain accurate even if plans or subscriptions change later.
    """
    from .models import SubscriptionHistory

    effective_plan = plan or (subscription.plan if subscription else None)
    billing_cycle = (subscription.billing_cycle if subscription else "") or ""
    status_val = (subscription.status if subscription else "") or ""
    currency = (effective_plan.currency if effective_plan else None) or getattr(client, "currency", None) or "INR"

    if price_override is not None:
        price = price_override
    elif subscription is not None and subscription.custom_price is not None:
        price = subscription.custom_price
    elif effective_plan is not None:
        price = effective_plan.price_yearly if billing_cycle == "yearly" else effective_plan.price_monthly
    else:
        price = None

    actor_obj = None
    actor_name = "SYSTEM"
    actor_email = ""
    if actor is not None and getattr(actor, "is_authenticated", False):
        actor_obj = actor
        actor_name = getattr(actor, "name", None) or getattr(actor, "email", "") or "SYSTEM"
        actor_email = getattr(actor, "email", "") or ""

    return SubscriptionHistory.objects.create(
        client=client,
        subscription=subscription,
        previous_plan=previous_plan,
        plan=effective_plan,
        plan_name=effective_plan.name if effective_plan else "",
        previous_plan_name=previous_plan.name if previous_plan else "",
        event_type=event_type,
        status=status_val,
        previous_status=previous_status or "",
        billing_cycle=billing_cycle,
        price=price,
        currency=currency,
        period_start=subscription.current_period_start if subscription else None,
        period_end=subscription.current_period_end if subscription else None,
        extra_time_until=subscription.extra_time_until if subscription else None,
        extra_users=int(getattr(subscription, "extra_users", 0) or 0) if subscription else 0,
        extra_features=dict(getattr(subscription, "extra_features", None) or {}) if subscription else {},
        allowed_integrations=list(getattr(subscription, "allowed_integrations", None) or []) if subscription else [],
        actor=actor_obj,
        actor_name=actor_name,
        actor_email=actor_email,
        source=source,
        notes=notes or "",
        metadata=metadata or {},
    )
