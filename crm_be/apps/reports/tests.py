"""Module tests: reports (catalogue, CRM reports, dashboard KPIs,
public lead forms).

Run with:  python manage.py test apps.reports.test -v 2

NOTE: in this trimmed project several catalogue entries (inventory,
sales, purchase, HRMS, PMS, accounts) delegate to deleted ERP apps and
their actions are not tested here. Covered: the report catalogue +
permission gating, the CRM pipeline/conversion reports, the CRM-only
slice of dashboard KPIs, and public forms.
"""
from django.core.cache import cache
from django.test import TestCase
from rest_framework.test import APIClient

from apps.accounts.authentication import build_tokens
from apps.accounts.models import Client, Role, User
from apps.accounts.permission_catalogue import seed_roles, sync_permissions
from apps.crm.models import Form, FormSubmission, Lead, Stage
from apps.core.models import ExportJob
from apps.reports.views import REPORT_CATALOGUE, REPORT_PERMISSIONS, check_report_permission
from apps.core.exceptions import PermissionDenied


def make_user(tenant, email, name, role_code):
    return User.objects.create_user(
        email=email, password="Pass-12345!", client=tenant, name=name,
        role=Role.objects.get(client=tenant, code=role_code),
    )


def as_user(user):
    api = APIClient()
    api.credentials(HTTP_AUTHORIZATION=f"Bearer {build_tokens(user)['access']}")
    return api


class ReportsBase(TestCase):
    slug = "reports-base"

    def setUp(self):
        cache.clear()
        sync_permissions()
        self.tenant = Client.objects.create(slug=self.slug, name="Reports Co")
        seed_roles(self.tenant)
        self.manager = make_user(self.tenant, "smh@reports.test", "Manager", "SMH")
        self.rep = make_user(self.tenant, "se@reports.test", "Sales Rep", "SE")
        self.stage = Stage.objects.create(client=self.tenant, name="New Lead", sequence=1)
        self.won_stage = Stage.objects.create(
            client=self.tenant, name="Won", sequence=2, is_won=True
        )
        self.api = as_user(self.manager)


# =====================================================================
# Catalogue + permission gating (unit + API)
# =====================================================================
class ReportCatalogueUnitTests(ReportsBase):
    slug = "reports-catalogue-unit"

    def test_every_catalogue_report_has_a_permission_rule(self):
        for key, _name, _module, _params in REPORT_CATALOGUE:
            self.assertIn(key, REPORT_PERMISSIONS, key)

    def test_check_report_permission_allows_holder(self):
        # SMH holds view_lead in the seeded catalogue.
        check_report_permission(self.manager, "crm-pipeline")

    def test_check_report_permission_denies_without_permission(self):
        bare_role = Role.objects.create(client=self.tenant, code="BARE", name="Bare")
        bare = User.objects.create_user(
            email="bare@reports.test", password="Pass-12345!", client=self.tenant,
            name="Bare", role=bare_role,
        )
        with self.assertRaises(PermissionDenied):
            check_report_permission(bare, "crm-pipeline")

    def test_check_report_permission_unknown_key_falls_through(self):
        check_report_permission(self.manager, "no-such-report")


class ReportCatalogueApiTests(ReportsBase):
    slug = "reports-catalogue-api"

    def test_catalogue_lists_crm_reports_for_manager(self):
        resp = self.api.get("/api/v1/reports/")
        self.assertEqual(resp.status_code, 200, resp.content)
        keys = {r["key"] for r in resp.json()["results"]}
        self.assertIn("crm-pipeline", keys)
        self.assertIn("crm-conversion", keys)

    def test_catalogue_never_shows_financial_reports_to_rep(self):
        resp = as_user(self.rep).get("/api/v1/reports/")
        self.assertEqual(resp.status_code, 200, resp.content)
        keys = {r["key"] for r in resp.json()["results"]}
        self.assertNotIn("profit-and-loss", keys)
        self.assertNotIn("balance-sheet", keys)

    def test_unauthenticated_is_401(self):
        self.assertEqual(APIClient().get("/api/v1/reports/").status_code, 401)

    def test_unknown_report_is_404(self):
        resp = self.api.get("/api/v1/reports/no-such-report/")
        self.assertEqual(resp.status_code, 404, resp.content)


# =====================================================================
# CRM reports
# =====================================================================
class CrmReportApiTests(ReportsBase):
    slug = "reports-crm"

    def setUp(self):
        super().setUp()
        Lead.objects.create(
            client=self.tenant, lead_number="L-REP-1", name="Open Lead",
            stage=self.stage, owner=self.rep,
        )
        Lead.objects.create(
            client=self.tenant, lead_number="L-REP-2", name="Won Lead",
            stage=self.won_stage, owner=self.rep,
        )

    def test_crm_pipeline_report(self):
        resp = self.api.get("/api/v1/reports/crm-pipeline/")
        self.assertEqual(resp.status_code, 200, resp.content)

    def test_crm_conversion_report(self):
        resp = self.api.get("/api/v1/reports/crm-conversion/")
        self.assertEqual(resp.status_code, 200, resp.content)


# =====================================================================
# Dashboard KPIs (CRM slice only)
# =====================================================================
class DashboardKpiApiTests(ReportsBase):
    slug = "reports-kpis"

    def test_rep_kpis_include_crm_blocks_only(self):
        resp = as_user(self.rep).get("/api/v1/dashboard/kpis/")
        self.assertEqual(resp.status_code, 200, resp.content)
        body = resp.json()
        self.assertIn("crmLeads", body.get("sections", []))
        self.assertNotIn("payables", body.get("sections", []))
        self.assertNotIn("cashBank", body.get("sections", []))

    def test_unauthenticated_is_401(self):
        self.assertEqual(APIClient().get("/api/v1/dashboard/kpis/").status_code, 401)


    def test_superuser_kpis_do_not_reach_removed_erp_modules(self):
        # A superuser passes every permission check, so it used to reach the
        # inventory/PMS/accounts blocks, whose modules are gone: a 500.
        root = User.objects.create_user(
            email="root@reports.test", password="Pass-12345!", client=self.tenant, name="Root",
        )
        root.is_superuser = True
        root.save(update_fields=["is_superuser"])
        resp = as_user(root).get("/api/v1/dashboard/kpis/")
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(set(resp.json()["sections"]), {"crmCalling", "crmLeads"})

    def test_every_listed_report_runs(self):
        listed = self.api.get("/api/v1/reports/").json()["results"]
        self.assertTrue(listed)
        for report in listed:
            resp = self.api.get(f"/api/v1/reports/{report['key']}/")
            self.assertEqual(resp.status_code, 200, f"{report['key']}: {resp.content[:200]}")

    def test_superuser_kpis_skip_removed_erp_blocks(self):
        # Holds every permission, so the inventory / PMS / purchase /
        # accounting blocks are attempted; their ERP apps are gone and must
        # be skipped rather than 500.
        admin = User.objects.create_user(
            email="root@reports.test", password="Pass-12345!", client=self.tenant,
            name="Root", is_superuser=True,
        )
        resp = as_user(admin).get("/api/v1/dashboard/kpis/")
        self.assertEqual(resp.status_code, 200, resp.content)
        sections = resp.json().get("sections", [])
        self.assertIn("crmLeads", sections)
        self.assertNotIn("inventoryAgeing", sections)
        self.assertNotIn("cashBank", sections)


class RemovedErpReportTests(ReportsBase):
    slug = "reports-removed-erp"

    def test_removed_erp_reports_are_404_not_500(self):
        admin = User.objects.create_user(
            email="root2@reports.test", password="Pass-12345!", client=self.tenant,
            name="Root", is_superuser=True,
        )
        api = as_user(admin)
        for key in ("stock-summary", "sales-register", "ar-ap-ageing",
                    "category-inventory-summary", "hrms-attrition"):
            resp = api.get(f"/api/v1/reports/{key}/")
            self.assertEqual(resp.status_code, 404, (key, resp.content))
        self.assertEqual(api.get("/api/v1/dashboard/").status_code, 404)



# =====================================================================
# Public lead forms
# =====================================================================
class PublicFormApiTests(ReportsBase):
    slug = "reports-public-form"

    def setUp(self):
        super().setUp()
        self.form = Form.objects.create(
            client=self.tenant, name="Contact Us", slug="contact-us", kind="lead",
            is_published=True, is_active=True, schema={"sections": []},
        )

    def test_get_published_form_schema(self):
        resp = APIClient().get(f"/api/v1/public/forms/{self.form.id}/")
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json()["name"], "Contact Us")

    def test_get_unknown_form_is_404(self):
        import uuid
        self.assertEqual(APIClient().get(f"/api/v1/public/forms/{uuid.uuid4()}/").status_code, 404)

    def test_submit_creates_lead_in_form_tenant(self):
        resp = APIClient().post(
            f"/api/v1/public/forms/{self.form.id}/submit/",
            {"name": "Priya Sharma", "phone": "9876543210", "budget": "500000"},
            format="json",
        )
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertTrue(resp.json()["received"])
        lead = Lead.objects.get(client=self.tenant, name="Priya Sharma")
        self.assertEqual(lead.phone, "9876543210")
        self.assertEqual(lead.custom_values.get("budget"), "500000")
        self.assertTrue(FormSubmission.objects.filter(form=self.form, lead=lead).exists())

    def test_submit_without_name_is_400(self):
        resp = APIClient().post(
            f"/api/v1/public/forms/{self.form.id}/submit/", {"phone": "123"}, format="json"
        )
        self.assertEqual(resp.status_code, 400, resp.content)
        self.assertFalse(Lead.objects.filter(client=self.tenant, phone="123").exists())

    def test_unpublished_form_is_not_public(self):
        draft = Form.objects.create(
            client=self.tenant, name="Draft Form", slug="draft-form", kind="lead",
            is_published=False, is_active=True,
        )
        self.assertEqual(APIClient().get(f"/api/v1/public/forms/{draft.id}/").status_code, 404)


# =====================================================================
# Real-life scenarios (merged from test_real_life.py)
# =====================================================================
class ReportsRealLifeTests(TestCase):
    """A manager exports lead data and reviews the CRM dashboard."""

    def setUp(self):
        cache.clear()
        sync_permissions()
        self.tenant = Client.objects.create(slug="rep-co", name="Report Co")
        seed_roles(self.tenant)
        self.manager = make_user(self.tenant, "smh@rep.test", "Sales Manager", "SMH")
        self.se = make_user(self.tenant, "se@rep.test", "Sales Rep", "SE")
        self.other = Client.objects.create(slug="rep-other", name="Report Other")
        seed_roles(self.other)
        self.other_manager = make_user(self.other, "smh@other.test", "Other Mgr", "SMH")
        self.api = as_user(self.manager)

    def test_crm_dashboard_and_setup_endpoints_return_data(self):
        setup = self.api.get("/api/v1/crm/setup/")
        self.assertEqual(setup.status_code, 200, setup.content)

        dashboard = self.api.get("/api/v1/crm/dashboard/")
        self.assertEqual(dashboard.status_code, 200, dashboard.content)

    def test_export_job_created_queued_and_download_url_returned(self):
        resp = self.api.post(
            "/api/v1/reports/crm-pipeline/export/",
            {"format": "csv", "params": {"stage": "Won"}},
            format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertIn("downloadUrl", resp.data)

        job = ExportJob.objects.filter(client=self.tenant, report_key="crm-pipeline").first()
        self.assertIsNotNone(job)
        self.assertEqual(job.format, "csv")
        self.assertIn(job.status, ["queued", "done"])

    def test_export_is_tenant_scoped(self):
        self.api.post(
            "/api/v1/reports/crm-pipeline/export/",
            {"format": "csv"}, format="json",
        )
        own_jobs = ExportJob.objects.filter(client=self.tenant).count()
        self.assertGreaterEqual(own_jobs, 1)

        other_jobs = ExportJob.objects.filter(client=self.other).count()
        self.assertEqual(other_jobs, 0)
        other_api = as_user(self.other_manager)
        resp = other_api.post(
            "/api/v1/reports/crm-pipeline/export/",
            {"format": "csv"}, format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)

    def test_unauthenticated_export_is_401(self):
        self.assertEqual(APIClient().post("/api/v1/reports/crm-pipeline/export/", {}).status_code, 401)
