"""
Which CRM records a user may see.

Managers see the whole team's records. Everyone else -- a Sales Executive, or
an employee with no CRM permission at all -- sees what they are assigned to:

    lead       they own it, are on its users list, created it, or have a task on it
    deal       they own it, created it, have a task on it, or can see its lead
               (a deal's viewers also read its source lead's products, files
               and quotations -- ``deal_lead_ids``)
    project    they own it, created it, or can see its deal
    contract   they created it, or can see its deal

Tasks and task allocations were already scoped to their assignee
(``TaskViewSet`` / ``TaskAllocationViewSet``); the same managers see all.
Unassigned tasks also show to the lead's owner and to holders of the task's
CRM role (``task_q``).
"""
from django.db.models import Q

from apps.core.permissions import has_permission

from .models import Contract, CrmProject, Deal, Lead, LeadUser, Task

#: Holders see every lead, deal, project and contract (a Sales Manager).
#: ``manage_deals`` is deliberately not here: Sales Persons and Telecallers
#: hold it to create and edit their *own* deals and contracts, and it used to
#: show them the whole team's pipeline (decision 2026-11-27).
TEAM_SCOPE = ("assign_task", "manage_pipeline")
#: Administration section -- admins oversee everything, as in PMS.
ADMIN_PERMISSION = "menu_admin"
#: Who runs CRM projects besides the sales team.
PROJECT_MANAGERS = ()


def sees_all(user):
    return bool(
        getattr(user, "is_superuser", False)
        or has_permission(user, ADMIN_PERMISSION)
        or has_permission(user, TEAM_SCOPE)
    )


#: CRM permissions that make someone part of the sales team (Sales Person,
#: Telecaller). Any one of them is enough.
SALES_TEAM = ("view_lead", "create_lead", "manage_deals")


def is_sales_scoped(user):
    """A sales-team member who works only their own book: holds a CRM
    lead/deal permission but not the team scope (``sees_all``).

    The default Sales Person (SE) and Telecaller (TC) roles are scoped; a
    Sales Manager, GM or admin is not, and neither is anyone outside the
    sales team (an accountant, store keeper or PM) -- they keep seeing every
    customer. Used for the customer master too (``Party.owner``).
    """
    if user is None or not getattr(user, "is_authenticated", False):
        return False
    if sees_all(user):
        return False
    return has_permission(user, SALES_TEAM)


def is_admin(user):
    """Admins see every task; everyone else only the ones assigned to or by them."""
    return bool(getattr(user, "is_superuser", False) or has_permission(user, ADMIN_PERMISSION))


def task_q(user, prefix=""):
    """The tasks a user sees (``TaskViewSet``): the ones assigned to them or
    created by them, plus *unassigned* tasks on a lead they own or whose
    ``assignee_role`` is one of their CRM roles (the stage automation leaves a
    task unassigned when no one holds its role yet). A task assigned to
    someone else is never shown. Callers skip it for ``sees_all`` users.
    ``prefix`` scopes the lookups through a relation (``"task__"``)."""
    q = Q(**{f"{prefix}assignee": user}) | Q(**{f"{prefix}created_by": user})
    unassigned = Q(**{f"{prefix}lead__owner": user})
    roles = [r for r in (getattr(user, "crm_roles", None) or []) if isinstance(r, str) and r]
    if roles:
        unassigned |= Q(**{f"{prefix}assignee_role__in": roles})
    return q | (Q(**{f"{prefix}assignee__isnull": True}) & unassigned)


#: CRM task visibility (decision 2026-12-04): holders of ``view_all_crm_tasks``
#: see every task; holders of ``view_own_crm_tasks`` only the ones assigned or
#: forwarded to them; anyone with neither gets a 403.
VIEW_ALL_TASKS = "view_all_crm_tasks"
VIEW_OWN_TASKS = "view_own_crm_tasks"


def task_scope(user):
    """``"all"``, ``"own"`` or ``None`` (no CRM task visibility at all)."""
    if getattr(user, "is_superuser", False) or has_permission(user, VIEW_ALL_TASKS):
        return "all"
    if has_permission(user, VIEW_OWN_TASKS):
        return "own"
    return None


def own_task_q(user, prefix=""):
    """Tasks currently assigned to ``user``. A forwarded task belongs to its
    new assignee, so forwarding history never grants (stale) access."""
    return Q(**{f"{prefix}assignee": user})


def filter_visible_tasks(queryset, user, prefix=""):
    """Restrict a Task queryset to what ``user`` may see based on ``task_scope``."""
    scope = task_scope(user)
    if scope == "all":
        return queryset
    if scope == "own":
        return queryset.filter(own_task_q(user, prefix=prefix))
    return queryset.none()


def sees_all_projects(user):
    return sees_all(user) or has_permission(user, PROJECT_MANAGERS)


def _live(model, **filters):
    return model.objects.filter(deleted_at__isnull=True, **filters)


def lead_ids(user):
    tenant = {"client_id": user.client_id}
    ids = set(
        _live(Lead, **tenant)
        .filter(Q(owner=user) | Q(created_by=user))
        .values_list("id", flat=True)
    )
    ids |= set(_live(LeadUser, user=user, **tenant).values_list("lead_id", flat=True))
    ids |= set(
        _live(Task, assignee=user, lead__isnull=False, **tenant).values_list("lead_id", flat=True)
    )
    return ids


def deal_ids(user, leads=None):
    leads = lead_ids(user) if leads is None else leads
    tenant = {"client_id": user.client_id}
    ids = set(
        _live(Deal, **tenant)
        .filter(Q(owner=user) | Q(created_by=user) | Q(lead_id__in=leads))
        .values_list("id", flat=True)
    )
    ids |= set(
        _live(Task, assignee=user, deal__isnull=False, **tenant).values_list("deal_id", flat=True)
    )
    return ids


def deal_lead_ids(user):
    """Source leads of the deals ``user`` can see.

    A deal owner does not always own the lead the deal came from, yet the
    deal page shows that lead's products, files and quotations. These leads
    are readable through those sub-resources only (``LeadViewSet``), never
    listed or edited through the lead itself.
    """
    return set(
        _live(Deal, pk__in=deal_ids(user), lead__isnull=False).values_list("lead_id", flat=True)
    )


def can_see_lead(user, lead):
    return sees_all(user) or lead.pk in lead_ids(user)


def can_see_deal(user, deal):
    return sees_all(user) or deal.pk in deal_ids(user)


def project_ids(user):
    deals = deal_ids(user)
    return set(
        _live(CrmProject, client_id=user.client_id)
        .filter(Q(owner=user) | Q(created_by=user) | Q(deal_id__in=deals))
        .values_list("id", flat=True)
    ) | set(
        _live(Deal, pk__in=deals, crm_project__isnull=False).values_list("crm_project_id", flat=True)
    )


def contract_ids(user):
    return set(
        _live(Contract, client_id=user.client_id)
        .filter(Q(created_by=user) | Q(deal_id__in=deal_ids(user)))
        .values_list("id", flat=True)
    )
