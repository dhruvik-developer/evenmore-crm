"""
The RBAC permission catalogue for the CRM application.

``GET /admin/permissions/`` returns this grouped exactly as the UI renders it:
modules -> groups -> permissions.
"""

#: (module, group, [(permission_id, label), ...])
CATALOGUE = [
    (
        "CRM",
        "CRM Dashboard",
        [
            ("show_crm_dashboard", "Show CRM dashboard"),
        ],
    ),
    (
        "CRM",
        "Lead Management",
        [
            ("create_lead", "Create lead"),
            ("view_lead", "View lead"),
            ("edit_lead", "Edit lead"),
            ("delete_lead", "Delete lead"),
            ("move_lead", "Move lead between stages"),
            ("manage_lead_forms", "Manage lead forms & form builder"),
        ],
    ),
    (
        "CRM",
        "Pipeline & Stage",
        [
            ("manage_pipeline", "Manage pipeline"),
            ("create_pipeline", "Create pipeline"),
            ("edit_pipeline", "Edit pipeline"),
            ("delete_pipeline", "Delete pipeline"),
        ],
    ),
    (
        "CRM",
        "Tasks",
        [
            ("view_task", "View task"),
            ("create_task", "Create task"),
            ("edit_task", "Edit task"),
            ("delete_task", "Delete task"),
            ("assign_task", "Assign task"),
            ("manage_task_allocation", "Manage task allocation"),
            ("view_crm_calendar", "View CRM calendar"),
            ("view_meetings", "View CRM meetings"),
            ("manage_meetings", "Create, edit and delete CRM meetings"),
        ],
    ),
    (
        "CRM",
        "Task Visibility",
        [
            ("view_all_crm_tasks", "View all CRM tasks (the whole team's)"),
            ("view_own_crm_tasks", "View own CRM tasks (assigned or forwarded to me)"),
        ],
    ),
    (
        "CRM",
        "Calling Pools",
        [
            ("manage_calling_pool", "Configure round-robin calling pools"),
            ("reassign_crm_task", "Reassign / forward leads and calling tasks"),
            ("view_calling_report", "View CRM calling report"),
        ],
    ),
    (
        "CRM",
        "Deals & Contracts",
        [
            ("manage_deals", "Create, edit and delete deals and contracts"),
            ("view_contracts", "View contracts"),
            ("manage_contracts", "Create, edit and delete contracts"),
            ("manage_crm_projects", "Create, edit and delete CRM projects"),
        ],
    ),
    (
        "CRM",
        "Approvals",
        [
            ("approve_lead", "Approve or reject leads"),
            ("approve_deal", "Approve or reject deals"),
            ("approve_crm_task", "Approve or reject CRM tasks"),
        ],
    ),
    (
        "CRM",
        "Team & Field Tracking",
        [
            ("manage_user_allocations", "Manage user & industry allocations"),
            ("view_user_locations", "View field-user live locations"),
            ("edit_user_locations", "Edit & manage field-user locations"),
        ],
    ),
    (
        "CRM",
        "Communication & Engagement",
        [
            ("use_live_chat", "Use CRM live chat"),
            ("use_team_chat", "Use internal team chat"),
            ("view_greetings", "View greeting logs & celebrations"),
            ("manage_greetings", "Manage greeting templates & logs"),
        ],
    ),
    (
        "CRM",
        "Reports & Integrations",
        [
            ("view_crm_reports", "View CRM reports"),
            ("manage_integrations", "Manage CRM lead & channel integrations"),
        ],
    ),
    (
        "Masters",
        "Master Records",
        [
            ("view_masters", "View master records"),
            ("view_parties", "View parties and contacts"),
            ("manage_items", "Manage items and products"),
            ("manage_parties", "Manage customers and vendors"),
            ("manage_masters", "Manage masters"),
            ("view_inventory", "View inventory & stock movements"),
            ("edit_inventory", "Manage inventory & item stock"),
            ("manage_bom", "Manage bill of materials (BOM)"),
        ],
    ),
    (
        "Masters",
        "Party Addresses",
        [
            ("manage_party_addresses", "Manage customers' saved delivery addresses"),
        ],
    ),
    (
        "Staff",
        "Staff & User Access",
        [
            ("view_staff", "View staff"),
            ("create_staff", "Create staff"),
            ("edit_staff", "Edit staff"),
            ("delete_staff", "Delete staff"),
            ("manage_roles", "Manage roles"),
            ("reset_staff_password", "Reset staff password"),
            ("impersonate_customer", "Impersonate customer portal account"),
        ],
    ),
    (
        "HRMS",
        "Attendance",
        [
            ("mark_attendance", "Check-in / Check-out own attendance"),
            ("view_team_attendance", "View & manage team daily attendance"),
            ("view_attendance_report", "View attendance reports & exports"),
        ],
    ),
    (
        "HRMS",
        "Leave Management",
        [
            ("apply_leave", "Apply for leave & view own leave"),
            ("approve_leave", "Approve or reject leave requests"),
            ("manage_leave_types", "Configure leave types & balances"),
        ],
    ),
    (
        "Menu Access",
        "Navigation Visibility",
        [
            ("menu_crm", "CRM menu"),
            ("menu_hrms", "HR / Team Operations menu"),
            ("menu_admin", "Administration menu"),
        ],
    ),
    (
        "Other Modules",
        "System Utilities & Tools",
        [
            ("export_excel", "Export to Excel"),
            ("view_audit_logs", "View audit logs"),
            ("system_backup", "System backup"),
            ("manage_company_profile", "Manage company profile"),
            ("view_support_tickets", "View & submit support tickets"),
            ("manage_support_tickets", "Manage support tickets"),
            ("manage_webhooks", "Manage outgoing webhooks"),
            ("view_custom_fields", "View custom field definitions"),
            ("manage_custom_fields", "Manage custom fields"),
            ("send_omnichannel_notification", "Send omnichannel notifications"),
        ],
    ),
]


def iter_permissions():
    """Yield ``(id, module, group, label, sort_order)`` in catalogue order."""
    sort_order = 0
    for module, group, permissions in CATALOGUE:
        for permission_id, label in permissions:
            yield permission_id, module, group, label, sort_order
            sort_order += 10


def all_permission_ids():
    return [permission_id for permission_id, *_ in iter_permissions()]


#: Maps each permission id to the SaaS plan feature key (or tuple of keys,
#: meaning any one of them enables the permission) from ``plans.py``.
PERMISSION_FEATURE_MAP = {
    # CRM Dashboard & Core Leads/Deals
    "show_crm_dashboard": "leads_deals",
    "create_lead": "leads_deals",
    "view_lead": "leads_deals",
    "edit_lead": "leads_deals",
    "delete_lead": "leads_deals",
    "move_lead": "leads_deals",
    "manage_deals": "leads_deals",
    "approve_lead": "leads_deals",
    "approve_deal": "leads_deals",
    "menu_crm": "leads_deals",
    # Public Lead Forms
    "manage_lead_forms": "public_forms",
    # CRM System Setup / Pipelines
    "manage_pipeline": "crm_setup",
    "create_pipeline": "crm_setup",
    "edit_pipeline": "crm_setup",
    "delete_pipeline": "crm_setup",
    # Tasks & Reminders
    "view_task": "tasks_reminders",
    "create_task": "tasks_reminders",
    "edit_task": "tasks_reminders",
    "delete_task": "tasks_reminders",
    "assign_task": "tasks_reminders",
    "view_all_crm_tasks": "tasks_reminders",
    "view_own_crm_tasks": "tasks_reminders",
    "approve_crm_task": "tasks_reminders",
    # Team Roster & Allocations
    "manage_task_allocation": "team_allocations",
    "manage_user_allocations": "team_allocations",
    # Calendar & Meetings
    "view_crm_calendar": "calendar_meetings",
    "view_meetings": "calendar_meetings",
    "manage_meetings": "calendar_meetings",
    # Calling Pools
    "manage_calling_pool": "calling_pools",
    "reassign_crm_task": "calling_pools",
    "view_calling_report": "calling_pools",
    # Contracts & Projects
    "view_contracts": "contracts",
    "manage_contracts": "contracts",
    "manage_crm_projects": "projects",
    # User Location Tracking
    "view_user_locations": "user_locations",
    "edit_user_locations": "user_locations",
    # Communication & Engagement
    "use_live_chat": "live_chat",
    "use_team_chat": "live_chat",
    "view_greetings": "greeting_templates",
    "manage_greetings": "greeting_templates",
    # Reports & Integrations
    "view_crm_reports": "reports_export",
    "export_excel": "reports_export",
    "manage_integrations": ("webhooks", "ai_gen_post"),
    "manage_webhooks": "webhooks",
    # Masters & Product Inventory
    "view_masters": "parties_products",
    "view_parties": "parties_products",
    "manage_items": "parties_products",
    "manage_parties": "parties_products",
    "manage_masters": "parties_products",
    "view_inventory": "parties_products",
    "edit_inventory": "parties_products",
    "manage_bom": "parties_products",
    "manage_party_addresses": "parties_products",
    # Administration & Staff
    "view_staff": "administration",
    "create_staff": "administration",
    "edit_staff": "administration",
    "delete_staff": "administration",
    "manage_roles": "administration",
    "reset_staff_password": "administration",
    "impersonate_customer": "administration",
    "menu_admin": "administration",
    "manage_company_profile": "administration",
    # HRMS
    "mark_attendance": "hrms_attendance",
    "view_team_attendance": "hrms_attendance",
    "view_attendance_report": "hrms_attendance",
    "apply_leave": "hrms_leave",
    "approve_leave": "hrms_leave",
    "manage_leave_types": "hrms_leave",
    "menu_hrms": ("hrms_attendance", "hrms_leave"),
    # Other Modules
    "view_audit_logs": "audit_logs",
    "system_backup": "audit_logs",
    "view_support_tickets": "support_tickets",
    "manage_support_tickets": "support_tickets",
    "view_custom_fields": "custom_fields",
    "manage_custom_fields": "custom_fields",
    "send_omnichannel_notification": "omnichannel",
}


def is_permission_allowed_for_features(permission_id, features):
    """Return True when ``permission_id`` is enabled under ``features``."""
    if not features:
        return True
    req = PERMISSION_FEATURE_MAP.get(permission_id)
    if req is None:
        return True
    if isinstance(req, (tuple, list)):
        return any(bool(features.get(key, False)) for key in req)
    return bool(features.get(req, False))


def sync_permissions():
    """Upsert the catalogue and remove obsolete permissions. Idempotent -- safe to run on every deploy."""
    from .models import Permission

    existing = {row.id: row for row in Permission.objects.all()}
    catalogue_ids = set(all_permission_ids())
    obsolete_ids = [pid for pid in existing if pid not in catalogue_ids]
    if obsolete_ids:
        Permission.objects.filter(id__in=obsolete_ids).delete()

    to_create, to_update = [], []
    for permission_id, module, group, label, sort_order in iter_permissions():
        row = existing.get(permission_id)
        if row is None:
            to_create.append(
                Permission(
                    id=permission_id,
                    module=module,
                    group=group,
                    label=label,
                    sort_order=sort_order,
                )
            )
        elif (row.module, row.group, row.label, row.sort_order) != (
            module,
            group,
            label,
            sort_order,
        ):
            row.module, row.group, row.label, row.sort_order = module, group, label, sort_order
            to_update.append(row)

    if to_create:
        Permission.objects.bulk_create(to_create)
    if to_update:
        Permission.objects.bulk_update(to_update, ["module", "group", "label", "sort_order"])
    return len(to_create), len(to_update)


def grouped_catalogue(allowed_features=None):
    """The exact structure ``GET /admin/permissions/`` returns.

    modules -> groups -> permissions, read from the table so a tenant that has
    added a permission sees it without a frontend release. When
    ``allowed_features`` is provided, only permissions included in the tenant's
    plan features are returned.
    """
    from .models import Permission

    placed = {
        permission_id: (module, group, label, sort_order)
        for permission_id, module, group, label, sort_order in iter_permissions()
    }
    rows = []
    for row in Permission.objects.all():
        if row.id not in placed:
            continue
        if allowed_features is not None and not is_permission_allowed_for_features(
            row.id, allowed_features
        ):
            continue
        module, group, label, sort_order = placed[row.id]
        rows.append((module, sort_order, row.id, group, label, row.description))
    rows.sort(key=lambda r: (r[0], r[1], r[2]))

    modules = []
    index = {}
    for module_name, _sort, permission_id, group_name, label, description in rows:
        module = index.get(module_name)
        if module is None:
            module = {"module": module_name, "groups": []}
            index[module_name] = module
            modules.append(module)
        group = next((g for g in module["groups"] if g["group"] == group_name), None)
        if group is None:
            group = {"group": group_name, "permissions": []}
            module["groups"].append(group)
        group["permissions"].append(
            {"id": permission_id, "label": label, "description": description}
        )
    return modules


CRM_TASK_VIEW_ALL = "view_all_crm_tasks"
CRM_TASK_VIEW_OWN = "view_own_crm_tasks"
CRM_TASK_TEAM_ANCHORS = ("menu_admin", "assign_task", "manage_pipeline")

CRM_APPROVAL_PERMISSIONS = [
    ("approve_lead", "Approve or reject leads"),
    ("approve_deal", "Approve or reject deals"),
    ("approve_crm_task", "Approve or reject CRM tasks"),
]

#: Default CRM organizational roles.
DEFAULT_ROLES = [
    (
        "AD",
        "Administrator",
        "Full tenant administrator with access to all enabled modules, users, roles, and workspace settings.",
        ["*"],
    ),
    (
        "SMH",
        "Sales & Marketing Head",
        "Evenmore B2B Revenue Engine Handbook: Funnel Discipline, Lead Qualification, Strict Quote Follow-Up, Rate Card Compliance, and Agency ROI.",
        [
            "menu_crm",
            "show_crm_dashboard",
            "view_crm_reports",
            "view_lead", "create_lead", "edit_lead", "delete_lead", "move_lead", "manage_lead_forms",
            "manage_pipeline", "create_pipeline", "edit_pipeline", "delete_pipeline",
            "view_task", "create_task", "edit_task", "delete_task", "assign_task", "manage_task_allocation",
            "view_crm_calendar",
            "view_meetings", "manage_meetings",
            "view_all_crm_tasks",
            "manage_calling_pool", "reassign_crm_task", "view_calling_report",
            "manage_deals", "view_contracts", "manage_contracts", "manage_crm_projects",
            "approve_lead", "approve_deal", "approve_crm_task",
            "manage_user_allocations", "view_user_locations", "edit_user_locations",
            "use_live_chat", "use_team_chat", "view_greetings", "manage_greetings",
            "manage_integrations",
            "view_masters", "view_parties", "manage_parties", "view_inventory",
            "view_support_tickets", "view_custom_fields",
            "export_excel",
            "menu_hrms", "view_staff",
            "mark_attendance", "view_team_attendance", "view_attendance_report",
            "apply_leave", "approve_leave",
        ],
    ),
    (
        "SE",
        "Sales Person",
        "Evenmore ERP Operational Handbook for Deal Pipeline Management, Quotation Drafting, Order Booking, Proforma Invoicing, and Customer Payment Tracking.",
        [
            "menu_crm",
            "show_crm_dashboard",
            "view_lead", "create_lead", "edit_lead", "delete_lead", "move_lead",
            # Own records only (decision 2026-11-27): no pipeline setup, task
            # assignment or allocation management -- those make a manager.
            "manage_deals", "view_contracts",
            "view_task", "create_task", "edit_task", "delete_task",
            "view_crm_calendar",
            "view_meetings", "manage_meetings",
            "view_own_crm_tasks",
            "use_live_chat", "use_team_chat", "view_greetings",
            "view_masters", "view_parties", "manage_parties", "view_inventory",
            "view_support_tickets",
            "export_excel",
            "menu_hrms", "view_staff", "mark_attendance", "apply_leave",
        ],
    ),
    (
        "TC",
        "Telecaller",
        "Evenmore ERP Operational Handbook for Multi-Channel Lead Triage, Rapid 60-Minute SLA Outreach, BANT Qualification, Systematic Follow-Up Cadence, and Pipeline Handoff.",
        [
            "menu_crm",
            "show_crm_dashboard",
            "view_lead", "create_lead", "edit_lead", "move_lead",
            "manage_deals",
            "view_task", "create_task", "edit_task",
            "view_crm_calendar",
            "view_meetings", "manage_meetings",
            "view_own_crm_tasks",
            "use_live_chat", "use_team_chat", "view_greetings",
            "view_support_tickets",
            "export_excel",
            "menu_hrms", "view_staff", "mark_attendance", "apply_leave",
        ],
    ),
]


def seed_roles(client, sync_existing=False):
    """Create or synchronize the default CRM roles for a tenant and remove legacy roles. Idempotent."""
    from apps.core.tenant_setup import ensure_default
    from .models import Permission, Role, RolePermission, User

    client_id = getattr(client, "id", client)
    every_permission = list(Permission.objects.values_list("id", flat=True))
    every_permission_set = set(every_permission)
    synced_roles = []
    new_codes = set()

    for code, name, description, permission_ids in DEFAULT_ROLES:
        new_codes.add(code)
        role, created = ensure_default(
            Role,
            client_id=client_id,
            code=code,
            defaults={"name": name, "description": description, "is_system": True},
        )
        wanted = every_permission if permission_ids == ["*"] else permission_ids
        valid_perms = [pid for pid in wanted if pid in every_permission_set]

        if created or sync_existing:
            if not created:
                role.name = name
                role.description = description
                role.is_system = True
                role.save(update_fields=["name", "description", "is_system"])
                RolePermission.objects.filter(role=role).delete()

            RolePermission.objects.bulk_create(
                [
                    RolePermission(role=role, permission_id=permission_id)
                    for permission_id in valid_perms
                ],
                ignore_conflicts=True,
            )
        synced_roles.append(role)

    if sync_existing:
        role_by_code = {r.code: r for r in synced_roles}
        LEGACY_CODE_MAP = {
            "TC": "TC",
            "SE": "SE",
            "SM": "SMH",
        }
        obsolete_roles = Role.objects.filter(client_id=client_id).exclude(code__in=new_codes)
        for old_role in obsolete_roles:
            target_code = LEGACY_CODE_MAP.get(old_role.code)
            target_role = role_by_code.get(target_code) if target_code else None
            if target_role:
                User.objects.filter(client_id=client_id, role=old_role).update(role=target_role)
            else:
                User.objects.filter(client_id=client_id, role=old_role).update(role=None)
            RolePermission.objects.filter(role=old_role).delete()
            old_role.delete()

    return synced_roles
