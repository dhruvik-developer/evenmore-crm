"""``GET /dashboard/kpis/`` -- the CRM KPIs for the main dashboard.

One aggregated, read-only payload. Each block is computed only when the caller
holds the permission that opens the matching module screen, and is *absent*
otherwise, so the frontend shows only the cards it was given.

    crmCalling       apps.crm.views.calling_task_q (the calling report's tasks)
    crmLeads         won leads, through the CRM access scoping

The ERP blocks (inventory ageing, PMS QC and machinery, payables, expenses,
cash & bank) were removed with those modules in the CRM-only build; their
imports failed and turned the whole endpoint into a 500 for superusers.
"""
from django.db.models import Count, Q
from django.utils import timezone
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.permissions import HasModulePermission, has_permission

#: block -> the permission(s) that open it (a tuple is "any one of").
KPI_PERMISSIONS = {
    "crmCalling": ("view_calling_report", "assign_task", "manage_task_allocation", "view_task"),
    "crmLeads": "view_lead",
}

def _is_superuser(user):
    return bool(getattr(user, "is_superuser", False))


def crm_calling(client_id, user, today):
    from apps.crm import access
    from apps.crm.allocation import OPEN_TASK_STATUSES
    from apps.crm.models import CallingPoolConfig, Task
    from apps.crm.views import CALLING_REPORT_PERMISSIONS, calling_task_q

    pools = CallingPoolConfig.objects.filter(client_id=client_id, deleted_at__isnull=True)
    tasks = Task.objects.filter(
        client_id=client_id, deleted_at__isnull=True, status__in=OPEN_TASK_STATUSES
    ).filter(calling_task_q(client_id, pools))
    # The calling report's readers (and admins) see the team; anyone else
    # only the calling tasks assigned to them.
    team = _is_superuser(user) or access.is_admin(user) or has_permission(
        user, CALLING_REPORT_PERMISSIONS
    )
    if not team:
        tasks = tasks.filter(access.own_task_q(user))
    counts = tasks.aggregate(
        pending=Count("id"), overdue=Count("id", filter=Q(due_date__lt=today))
    )
    return {"scope": "team" if team else "mine", **counts}


def crm_leads(client_id, user, month_start):
    from apps.crm import access
    from apps.crm.models import Lead

    leads = Lead.objects.filter(
        client_id=client_id, deleted_at__isnull=True, stage__is_won=True
    ).filter(
        # ``conversion_date`` is stamped when a lead is won (section 11);
        # older wins carry none, so their last update stands in.
        Q(conversion_date__date__gte=month_start)
        | Q(conversion_date__isnull=True, updated_at__date__gte=month_start)
    )
    if not access.sees_all(user):
        leads = leads.filter(pk__in=access.lead_ids(user))
    return {"wonThisMonth": leads.count()}


def build_kpis(client_id, user, today=None):
    today = today or timezone.localdate()
    month_start = today.replace(day=1)
    builders = {
        "crmCalling": lambda: crm_calling(client_id, user, today),
        "crmLeads": lambda: crm_leads(client_id, user, month_start),
    }
    body = {"asOf": today, "monthStart": month_start}
    for key, build in builders.items():
        if has_permission(user, KPI_PERMISSIONS[key]):
            try:
                body[key] = build()
            except ImportError:
                # Inventory, PMS, purchase and accounting blocks read ERP apps
                # this CRM no longer ships: leave the section out, not a 500.
                continue
    body["sections"] = [key for key in builders if key in body]
    return body


class DashboardKpisView(APIView):
    """``GET /dashboard/kpis/`` -- see the module docstring."""

    # Any role may call it; each block checks its own permission.
    permission_classes = [HasModulePermission]

    def get(self, request):
        return Response(build_kpis(request.client_id, request.user))
