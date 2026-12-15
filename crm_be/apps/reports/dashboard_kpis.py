"""``GET /dashboard/kpis/`` -- the upgraded modules' KPIs for the main dashboard.

One aggregated, read-only payload (upgrade section 12). Each block is computed
only when the caller holds the permission that opens the matching module
screen, and is *absent* otherwise -- so a store login never receives payables
or bank balances, and the frontend shows only the cards it was given.

Every figure comes from the module's own service, never a re-derivation:

    inventoryAgeing  apps.inventory.layers.layer_rows (the FIFO layer ageing)
    crmCalling       apps.crm.views.calling_task_q (the calling report's tasks)
    crmLeads         won leads, through the CRM access scoping
    pmsQc            mandatory QC checks not yet Pass / N/A and approved (the QC report rule)
    pmsMachinery     requests awaiting approval / overdue issuances
    payables         apps.purchase.services.vendor_outstanding_report
    expenses         posted expenses this month (the Expenses register)
    cashBank         apps.accounting.services.cash_bank_reconciliation

Nothing here writes, and no existing dashboard figure is touched.
"""
from django.db.models import Count, Q
from django.utils import timezone
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.money import ZERO, D, round2, round4
from apps.core.permissions import HasModulePermission, has_permission

#: block -> the permission(s) that open it (a tuple is "any one of").
KPI_PERMISSIONS = {
    "inventoryAgeing": "view_inventory_valuation",
    "crmCalling": ("view_calling_report", "assign_task", "manage_task_allocation", "view_task"),
    "crmLeads": "view_lead",
    "pmsQc": ("view_qc_reports", "inspect_qc", "manage_qc_checklist", "reopen_qc", "approve_pms_qc", "view_pms"),
    "pmsMachinery": (
        "request_machinery", "approve_machinery_request", "issue_machinery",
        "view_machinery_reports",
    ),
    "payables": "view_vendor_reports",
    "expenses": "view_purchase",
    "cashBank": "view_bank_accounts",
}

OVER_DAYS = 90


def _is_superuser(user):
    return bool(getattr(user, "is_superuser", False))


def inventory_ageing(client_id, today):
    from apps.inventory import layers

    rows, aggregates = layers.layer_rows(client_id, {"asOf": today.isoformat()})
    over_value = ZERO
    over_qty = ZERO
    over_layers = 0
    for row in rows:
        if row["isExhausted"] or row["ageDays"] <= OVER_DAYS:
            continue
        over_value += row["remainingValue"]
        over_qty += row["availableQty"]
        over_layers += 1
    return {
        "totalValue": aggregates["totalValue"],
        "totalQty": aggregates["totalQty"],
        "buckets": [
            {"bucket": b["bucket"], "value": b["value"], "qty": b["qty"], "layers": b["layers"]}
            for b in aggregates["bucketTotals"]
        ],
        "over90Value": round2(over_value),
        "over90Qty": round4(over_qty),
        "over90Layers": over_layers,
    }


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


def pms_qc(client_id, user):
    from apps.pms.models import ProjectStageChecklist
    from apps.pms.qc import not_cleared_q
    from apps.pms.qc_views import accessible_project_ids

    items = ProjectStageChecklist.objects.filter(
        client_id=client_id, deleted_at__isnull=True, is_mandatory=True,
        project__deleted_at__isnull=True, stage__deleted_at__isnull=True,
    ).filter(not_cleared_q())
    project_ids = None if _is_superuser(user) else accessible_project_ids(user)
    if project_ids is not None:
        items = items.filter(project_id__in=project_ids)
    counts = items.aggregate(
        mandatoryPending=Count("id"), projects=Count("project_id", distinct=True)
    )
    return counts


def pms_machinery(client_id, user):
    from apps.pms import machinery
    from apps.pms.machinery_views import SEES_ALL
    from apps.pms.models import MachineryRequest

    requests = MachineryRequest.objects.filter(client_id=client_id, deleted_at__isnull=True)
    # The request list's own rule (``MachineryRequestViewSet.get_queryset``).
    if not (_is_superuser(user) or has_permission(user, SEES_ALL)):
        requests = requests.filter(
            Q(requested_by=user) | Q(current_approver=user)
            | Q(manager_approver=user) | Q(final_approver=user)
        )
    overdue_ids = machinery.overdue_queryset(client_id=client_id).values("request_id")
    return requests.aggregate(
        pendingApproval=Count("id", filter=Q(status__in=machinery.AWAITING_APPROVAL)),
        awaitingIssue=Count("id", filter=Q(status="Approved")),
        overdue=Count("id", filter=Q(pk__in=overdue_ids)),
    )


def payables(client_id):
    from apps.purchase.services import vendor_outstanding_report

    summary = vendor_outstanding_report(client_id)["summary"]
    return {
        "outstanding": summary["outstanding"],
        "openBills": summary["unpaidCount"] + summary["partiallyPaidCount"],
        "overdue": summary["overdueAmount"],
        "overdueBills": summary["overdueCount"],
    }


def expenses(client_id, today, month_start):
    from apps.purchase.models import Expense
    from apps.reports.views import money_sum

    live = Expense.objects.filter(client_id=client_id, deleted_at__isnull=True)
    month = live.filter(
        status="Posted", expense_date__gte=month_start, expense_date__lte=today
    ).aggregate(total=money_sum("total"), count=Count("id"))
    return {
        "monthTotal": round2(month["total"]),
        "monthCount": month["count"],
        "pendingApproval": live.filter(status="Pending Approval").count(),
    }


def cash_bank(client_id):
    from apps.accounting.services import cash_bank_reconciliation

    result = cash_bank_reconciliation(client_id)
    accounts = result["accounts"]
    book = sum((D(row["bookBalance"]) for row in accounts), ZERO)
    gl = sum((D(row["glBalance"]) for row in accounts), ZERO)
    return {
        "bookBalance": round2(book),
        "glBalance": round2(gl),
        "difference": round2(book - gl),
        "status": result["status"],
        "accounts": len(accounts),
        "mismatchedAccounts": sum(1 for row in accounts if row["status"] != "Reconciled"),
        "unbalancedEntries": len(result["unbalancedEntries"]),
    }


def build_kpis(client_id, user, today=None):
    today = today or timezone.localdate()
    month_start = today.replace(day=1)
    builders = {
        "inventoryAgeing": lambda: inventory_ageing(client_id, today),
        "crmCalling": lambda: crm_calling(client_id, user, today),
        "crmLeads": lambda: crm_leads(client_id, user, month_start),
        "pmsQc": lambda: pms_qc(client_id, user),
        "pmsMachinery": lambda: pms_machinery(client_id, user),
        "payables": lambda: payables(client_id),
        "expenses": lambda: expenses(client_id, today, month_start),
        "cashBank": lambda: cash_bank(client_id),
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
