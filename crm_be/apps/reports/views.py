"""
Reports and exports (api.md §12).


The CRM build serves the two CRM reports (pipeline, conversion) through this
catalogue; the screens themselves read ``/crm/reports/{key}/``.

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

from apps.core.exceptions import NotFound, PermissionDenied, ValidationFailed
from apps.core.pagination import envelope
from apps.core.permissions import HasModulePermission, has_permission

MONEY = DecimalField(max_digits=18, decimal_places=2)


def money_sum(field, **kwargs):
    return Coalesce(Sum(field, **kwargs), Value(Decimal("0.00")), output_field=MONEY)


#: api.md §12 -- the catalogue, with the parameters each report accepts.
REPORT_CATALOGUE = [
    # The CRM build ships only the CRM reports. The ERP ones (inventory,
    # sales, purchase, accounts, PMS, HRMS, audit) left with their modules.
    ("crm-pipeline", "CRM Pipeline", "CRM", ["date_from", "date_to"]),
    ("crm-conversion", "CRM Conversion", "CRM", ["date_from", "date_to"]),
]


#: The permission each report needs -- the same id its owning module's own
#: screen requires. A tuple means any one of them. ``ReportView`` dispatches to
#: the module views by calling their ``get`` directly, which skips their
#: ``permission_classes``, so this map is the only gate on that path.
REPORT_PERMISSIONS = {
    "crm-pipeline": "view_lead",
    "crm-conversion": "view_lead",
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


