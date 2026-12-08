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
        "description": "Manage tenant users, roles, company profile settings, and support tickets.",
        "defaultPrice": 299,
        "core": True,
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
]

DEFAULT_FEATURE_PRICES = {
    item["key"]: item["defaultPrice"] for item in SAAS_FEATURE_CATALOGUE
}


def ensure_default_plans():
    """Seed Starter, Growth, and Enterprise plans if no plans exist yet."""
    if Plan.objects.exists():
        return

    starter_features = {
        "leads_deals": True,
        "tasks_reminders": True,
        "parties_products": True,
        "crm_setup": True,
        "administration": True,
        "contracts": False,
        "projects": False,
        "stage_tasks": False,
        "calling_pools": False,
        "team_allocations": False,
        "public_forms": False,
        "reports_export": False,
        "custom_fields": False,
        "webhooks": False,
        "ai_gen_post": False,
        "omnichannel": False,
        "user_locations": False,
        "custom_roles": False,
        "audit_logs": False,
    }
    growth_features = {
        **starter_features,
        "contracts": True,
        "projects": True,
        "stage_tasks": True,
        "calling_pools": True,
        "team_allocations": True,
        "public_forms": True,
        "reports_export": True,
        "custom_fields": True,
    }
    enterprise_features = {item["key"]: True for item in SAAS_FEATURE_CATALOGUE}

    Plan.objects.create(
        code="starter",
        name="Starter",
        description="Essential CRM for solo founders and small sales teams.",
        price_monthly=Decimal("999.00"),
        price_yearly=Decimal("9990.00"),
        currency="INR",
        max_users=5,
        max_leads=1000,
        max_storage_mb=1024,
        features=starter_features,
        feature_prices=DEFAULT_FEATURE_PRICES,
        is_active=True,
        sort_order=1,
    )
    Plan.objects.create(
        code="growth",
        name="Growth",
        description="Full sales pipeline, calling pools, contracts, projects & forms.",
        price_monthly=Decimal("2999.00"),
        price_yearly=Decimal("29990.00"),
        currency="INR",
        max_users=25,
        max_leads=15000,
        max_storage_mb=10240,
        features=growth_features,
        feature_prices=DEFAULT_FEATURE_PRICES,
        is_active=True,
        sort_order=2,
    )
    Plan.objects.create(
        code="enterprise",
        name="Enterprise",
        description="Unlimited scale with webhooks, omnichannel, audit logs & custom RBAC.",
        price_monthly=Decimal("7999.00"),
        price_yearly=Decimal("79990.00"),
        currency="INR",
        max_users=0,
        max_leads=0,
        max_storage_mb=102400,
        features=enterprise_features,
        feature_prices=DEFAULT_FEATURE_PRICES,
        is_active=True,
        sort_order=3,
    )


def resolve_client_features(client):
    """Return a ``{feature_key: bool}`` map for ``client`` from its subscription plan.

    Falls back to ``Plan`` matching ``client.plan`` by code/name if no
    ``Subscription`` row exists, and defaults core features to ``True`` when
    an older plan record predates newly added catalogue keys.
    """
    from django.db.models import Q
    from apps.core.tenancy import bypass_rls_context
    from .models import Subscription

    if client is None:
        return {item["key"]: True for item in SAAS_FEATURE_CATALOGUE}

    plan_features = None
    with bypass_rls_context():
        sub = (
            Subscription.objects.filter(client_id=client.id)
            .select_related("plan")
            .first()
        )
        if sub and sub.plan and isinstance(sub.plan.features, dict):
            plan_features = sub.plan.features
        elif getattr(client, "plan", None):
            plan_obj = Plan.objects.filter(
                Q(code__iexact=str(client.plan).strip())
                | Q(name__iexact=str(client.plan).strip())
            ).first()
            if plan_obj and isinstance(plan_obj.features, dict):
                plan_features = plan_obj.features

    if not plan_features:
        return {item["key"]: True for item in SAAS_FEATURE_CATALOGUE}

    resolved = {}
    for item in SAAS_FEATURE_CATALOGUE:
        key = item["key"]
        if key in plan_features:
            resolved[key] = bool(plan_features[key])
        else:
            # Older plans saved before a new core module was added to the catalogue
            # keep core modules enabled until explicitly toggled off.
            resolved[key] = bool(item.get("core", False))
    return resolved
