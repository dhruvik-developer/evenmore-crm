"""
Reports, dashboards and exports (api.md §12).

This CRM ships the CRM reports (``crm-pipeline`` / ``crm-conversion``); the
inventory, sales, purchase, finance and HRMS-analytics keys in the catalogue
belonged to ERP apps that were removed and now answer 404.
"""
from decimal import Decimal

from django.db.models import DecimalField, Sum, Value
from django.db.models.functions import Coalesce
from django.utils import timezone
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.exceptions import NotFound, ValidationFailed
from apps.core.pagination import envelope
from apps.core.exceptions import PermissionDenied
from apps.core.permissions import HasModulePermission, has_permission

MONEY = DecimalField(max_digits=18, decimal_places=2)


def money_sum(field, **kwargs):
    return Coalesce(Sum(field, **kwargs), Value(Decimal("0.00")), output_field=MONEY)


#: api.md §12 -- the catalogue, with the parameters each report accepts.
REPORT_CATALOGUE = [
    ("inventory-valuation", "Inventory Valuation", "Inventory", ["asOf", "method"]),
    ("stock-summary", "Stock Summary", "Inventory", []),
    ("stock-movement", "Stock Movement", "Inventory", ["date_from", "date_to", "itemId"]),
    ("category-inventory-summary", "Category-wise Inventory Summary", "Inventory", ["tier", "locationId"]),
    ("raw-material-consumption", "Raw Material Consumption Report", "Inventory", ["date_from", "date_to", "sku", "locationId"]),
    ("parts-consumption", "Parts Consumption Report", "Inventory", ["date_from", "date_to", "sku", "locationId"]),
    ("in-house-production", "In-House Part Production Report", "Inventory", ["date_from", "date_to", "sku", "locationId"]),
    ("final-product-production", "Final Product Production Report", "Inventory", ["date_from", "date_to", "sku", "locationId"]),
    ("bom-material-requirement", "BOM-wise Material Requirement Report", "Inventory", ["sku", "tier", "qty"]),
    ("production-cost", "Production Cost Report", "Inventory", ["date_from", "date_to", "sku", "tier"]),
    ("po-inventory-inward", "PO-wise Inventory Inward Report", "Inventory", ["date_from", "date_to", "sku", "tier", "locationId"]),
    ("sku-stock-ledger", "SKU-wise Stock Ledger", "Inventory", ["date_from", "date_to", "sku", "tier", "locationId"]),
    ("wastage-rejection", "Wastage and Rejection Report", "Inventory", ["date_from", "date_to", "sku", "tier"]),
    ("material-availability", "Material Availability Report", "Inventory", ["sku", "tier", "locationId"]),
    ("purchased-vs-manufactured", "Purchased vs Manufactured Quantity Report", "Inventory", ["date_from", "date_to", "sku", "tier"]),
    ("customer-revenue", "Customer Revenue", "Sales", ["date_from", "date_to"]),
    ("sales-register", "Sales Register", "Sales", ["date_from", "date_to"]),
    ("vendor-allocation", "Vendor Allocation", "Purchase", ["date_from", "date_to"]),
    ("purchase-register", "Purchase Register", "Purchase", ["date_from", "date_to"]),
    ("ar-ap-ageing", "AR / AP Ageing", "Accounts", ["type", "asOf"]),
    ("profit-and-loss", "Profit and Loss", "Accounts", ["date_from", "date_to"]),
    ("balance-sheet", "Balance Sheet", "Accounts", ["asOf"]),
    ("gst-summary", "GST Summary", "Accounts", ["date_from", "date_to"]),
    # Spec V2 Phase 6.3.
    ("trial-balance", "Trial Balance", "Accounts", ["asOf"]),
    ("cash-book", "Cash Book", "Accounts", ["date_from", "date_to", "bankAccountId"]),
    ("bank-book", "Bank Book", "Accounts", ["date_from", "date_to", "bankAccountId"]),
    ("expense-report", "Expense Report", "Accounts", ["date_from", "date_to", "accountId"]),
    ("crm-pipeline", "CRM Pipeline", "CRM", ["date_from", "date_to"]),
    ("crm-conversion", "CRM Conversion", "CRM", ["date_from", "date_to"]),
    ("on-time-velocity", "On-time Velocity", "PMS", ["date_from", "date_to"]),
    ("stage-bottleneck", "Stage Bottleneck", "PMS", []),
    ("delay-reason-pareto", "Delay Reason Pareto", "PMS", ["date_from", "date_to"]),
    ("department-efficiency", "Department Efficiency", "PMS", []),
    ("hrms-attendance", "Attendance Report", "HRMS", ["month", "departmentId"]),
    ("hrms-payroll-summary", "Payroll Summary", "HRMS", ["month"]),
    ("hrms-attrition", "Attrition", "HRMS", ["date_from", "date_to"]),
    # Spec §9 -- common audit reports (apps/reports/audit_report.py).
    ("audit-trail", "Audit Trail", "Audit",
     ["period", "month", "year", "date", "date_from", "date_to", "time_from", "time_to",
      "userId", "module", "actionType", "action", "search"]),
    ("audit-employee-activity", "Employee Activity", "Audit",
     ["period", "month", "year", "date", "date_from", "date_to", "userId", "module"]),
    ("audit-financial", "Financial Audit", "Audit",
     ["period", "month", "year", "date", "date_from", "date_to", "groupBy", "accountId", "partyId"]),
]


#: The permission each report needs -- the same id its owning module's own
#: screen requires. A tuple means any one of them. ``ReportView`` dispatches to
#: the module views by calling their ``get`` directly, which skips their
#: ``permission_classes``, so this map is the only gate on that path.
REPORT_PERMISSIONS = {
    "inventory-valuation": "view_inventory",
    "stock-summary": "view_inventory",
    "stock-movement": "view_inventory",
    "category-inventory-summary": "view_inventory",
    "raw-material-consumption": "view_inventory",
    "parts-consumption": "view_inventory",
    "in-house-production": "view_inventory",
    "final-product-production": "view_inventory",
    "bom-material-requirement": "view_inventory",
    "production-cost": "view_inventory",
    "po-inventory-inward": "view_inventory",
    "sku-stock-ledger": "view_inventory",
    "wastage-rejection": "view_inventory",
    "material-availability": "view_inventory",
    "purchased-vs-manufactured": "view_inventory",
    "customer-revenue": "view_sales",
    "sales-register": "view_sales",
    "vendor-allocation": "view_purchase",
    "purchase-register": "view_purchase",
    "ar-ap-ageing": "view_financial_reports",
    "profit-and-loss": "view_financial_reports",
    "balance-sheet": "view_financial_reports",
    "gst-summary": "view_financial_reports",
    "cash-flow": "view_financial_reports",
    "trial-balance": "view_financial_reports",
    "cash-book": "view_financial_reports",
    "bank-book": "view_financial_reports",
    "expense-report": "view_financial_reports",
    "crm-pipeline": "view_lead",
    "crm-conversion": "view_lead",
    "on-time-velocity": "view_pms",
    "stage-bottleneck": "view_pms",
    "delay-reason-pareto": "view_pms",
    "department-efficiency": "view_pms",
    "hrms-attendance": "view_team_attendance",
    # Same rule as the payslip list: team-wide pay needs a payroll permission.
    "hrms-payroll-summary": ("generate_payroll", "approve_payroll"),
    "hrms-attrition": "view_staff",
    "audit-trail": "view_audit_reports",
    "audit-employee-activity": "view_audit_reports",
    "audit-financial": "view_financial_audit",
}


def check_report_permission(user, report_key):
    """403 unless the caller may read ``report_key``. Unknown keys fall
    through so the caller's 404 is what they see."""
    required = REPORT_PERMISSIONS.get(report_key)
    if required is None or has_permission(user, required):
        return
    code = required[0] if isinstance(required, tuple) else required
    raise PermissionDenied("You don't have permission to view this report.", code=code)


class ReportCatalogueView(APIView):
    """Lists only the reports the caller can open."""

    permission_classes = [HasModulePermission]
    required_feature = "reports_export"

    def get(self, request):
        return Response(
            envelope(
                [
                    {"key": key, "name": name, "module": module, "parameters": params}
                    for key, name, module, params in REPORT_CATALOGUE
                    if has_permission(request.user, REPORT_PERMISSIONS[key])
                ]
            )
        )


class ReportView(APIView):
    """``GET /reports/{reportKey}/``."""

    permission_classes = [HasModulePermission]
    required_feature = "reports_export"

    def get(self, request, report_key):
        check_report_permission(request.user, report_key)
        client_id = request.client_id
        params = request.query_params
        date_from = params.get("date_from")
        date_to = params.get("date_to")
        as_of = params.get("asOf") or params.get("as_of")

        handler = getattr(self, f"_report_{report_key.replace('-', '_')}", None)
        if handler is not None:
            return handler(request, client_id, date_from, date_to, as_of)

        if report_key in ("crm-pipeline", "crm-conversion"):
            from apps.crm.views import CrmReportView

            return CrmReportView().get(request, report_key)

        raise NotFound(f"Unknown report '{report_key}'.")

    # -- spec §9 audit reports (removed) --------------------------------------
    def _report_audit_trail(self, request, *args):
        raise NotFound("Audit reports module removed.")

    def _report_audit_employee_activity(self, request, *args):
        raise NotFound("Audit reports module removed.")

    def _report_audit_financial(self, request, *args):
        raise NotFound("Audit reports module removed.")

    # Inventory, sales, purchase, finance and HRMS-analytics reports
    # delegated to ERP apps this CRM no longer ships; their keys now fall
    # through to the "Unknown report" 404 below instead of crashing.


class ReportExportView(APIView):
    """``POST /reports/{reportKey}/export/`` -> ``{ downloadUrl }`` (api.md §12)."""

    permission_classes = [HasModulePermission]
    required_feature = "reports_export"
    required_permissions = ["export_excel"]

    def post(self, request, report_key):
        import csv
        import io

        # Before the job row exists, so a refusal is a 403 and not a failed job.
        check_report_permission(request.user, report_key)

        from apps.core.files import build_storage_key, public_url, write_bytes
        from apps.core.models import ExportJob, File

        fmt = (request.data.get("format") or "csv").lower()
        if fmt not in ("csv", "xlsx", "pdf"):
            raise ValidationFailed(
                "Unsupported export format.",
                field_errors={"format": ["Expected csv, xlsx or pdf."]},
            )
        if fmt == "pdf":
            # No server-side PDF renderer; the screens print / save PDF from
            # the rendered report (with the same company / period header).
            raise ValidationFailed(
                f"{fmt.upper()} export is not configured on this server.",
                code="EXPORT_FORMAT_UNAVAILABLE",
                detail="CSV and XLSX export are available; use Print / Save as PDF on the screen.",
            )

        job = ExportJob.objects.create(
            client_id=request.client_id,
            report_key=report_key,
            format=fmt,
            params=request.data.get("params") or {},
            status="running",
            created_by=request.user,
        )

        try:
            # Reuse the read endpoint so an export can never drift from the
            # report it claims to be.
            request._request.GET = request._request.GET.copy()
            for key, value in (request.data.get("params") or {}).items():
                request._request.GET[key] = str(value)
            if report_key.startswith("audit-"):
                # Every row of the period, not one screen page.
                request._request.GET["export"] = "1"
            response = ReportView().get(request, report_key)
            payload = response.data
            rows = payload.get("results") if isinstance(payload, dict) else None
            if rows is None:
                rows = [payload] if isinstance(payload, dict) else list(payload or [])

            if fmt == "xlsx":
                from .audit_report import build_xlsx

                columns = payload.get("columns") if isinstance(payload, dict) else None
                data = build_xlsx(payload, rows, columns)
                file_row = File.objects.create(
                    client_id=request.client_id,
                    scope="export",
                    storage_key=build_storage_key(
                        request.client_id, "export", f"{report_key}.xlsx"
                    ),
                    file_name=f"{report_key}-{timezone.localdate()}.xlsx",
                    content_type=(
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    ),
                    file_size=len(data),
                    status="committed",
                    uploaded_by=request.user,
                    committed_at=timezone.now(),
                )
                write_bytes(file_row.storage_key, data)
                job.file = file_row
                job.status = "done"
                job.completed_at = timezone.now()
                job.save(update_fields=["file", "status", "completed_at", "updated_at"])
                return Response(
                    {
                        "jobId": str(job.id),
                        "status": job.status,
                        "downloadUrl": public_url(file_row, request),
                        "rowCount": len(rows),
                        "meta": payload.get("meta") if isinstance(payload, dict) else None,
                    }
                )

            buffer = io.StringIO()
            if rows:
                def _sanitize_csv_cell(val):
                    if val is None:
                        return ""
                    s = str(val)
                    if s and s[0] in ("=", "+", "-", "@", "\t", "\r"):
                        return f"'{s}"
                    return s

                writer = csv.DictWriter(
                    buffer, fieldnames=list(rows[0].keys()), extrasaction="ignore"
                )
                writer.writeheader()
                for row in rows:
                    writer.writerow(
                        {k: _sanitize_csv_cell(v) for k, v in row.items()}
                    )
            data = buffer.getvalue().encode("utf-8")

            file_row = File.objects.create(
                client_id=request.client_id,
                scope="export",
                storage_key=build_storage_key(
                    request.client_id, "export", f"{report_key}.csv"
                ),
                file_name=f"{report_key}-{timezone.localdate()}.csv",
                content_type="text/csv",
                file_size=len(data),
                status="committed",
                uploaded_by=request.user,
                committed_at=timezone.now(),
            )
            write_bytes(file_row.storage_key, data)

            job.file = file_row
            job.status = "done"
            job.completed_at = timezone.now()
            job.save(update_fields=["file", "status", "completed_at", "updated_at"])

            return Response(
                {
                    "jobId": str(job.id),
                    "status": job.status,
                    "downloadUrl": public_url(file_row, request),
                    "rowCount": len(rows),
                }
            )
        except Exception as exc:
            job.status = "failed"
            job.error = str(exc)
            job.save(update_fields=["status", "error", "updated_at"])
            raise


class MainDashboardView(APIView):
    """``GET /dashboard/`` -- the main screen payload (api.md §12)."""

    permission_classes = [HasModulePermission]

    def get(self, request):
        # The ERP main screen (sales, purchase, stock, accounting) was removed
        # with those apps; the CRM dashboard reads /dashboard/kpis/.
        raise NotFound("The ERP dashboard was removed; use /dashboard/kpis/.")


