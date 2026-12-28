"""Regression tests for the 8 confirmed EvenMore CRM backend bugs (2026-12-28)."""
from datetime import datetime, timedelta, timezone as dt_timezone
from decimal import Decimal

from django.core.cache import cache
from django.db import IntegrityError
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.authentication import build_tokens
from apps.accounts.models import (
    Client,
    Plan,
    PlanRenewalRequest,
    Role,
    RolePermission,
    Subscription,
    User,
)
from apps.accounts.permission_catalogue import all_permission_ids, seed_roles, sync_permissions
from apps.accounts.plans import (
    calendar_days_delta,
    ensure_default_plans,
    get_allowed_integrations_for_client,
)
from apps.core.exceptions import api_exception_handler
from apps.core.models import Setting
from apps.core.tenancy import bypass_rls_context
from apps.crm.models import Stage

API = "/api/v1"
PASSWORD = "Pass-12345!"


def as_user(user, client_id=None):
    api = APIClient()
    tokens = build_tokens(user, client_id=client_id)
    api.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")
    return api


class BugfixBaseTestCase(TestCase):
    def setUp(self):
        cache.clear()
        sync_permissions()
        ensure_default_plans()
        self.starter = Plan.objects.get(code="starter")
        self.enterprise = Plan.objects.get(code="enterprise")
        # Ensure Starter has no integrations and Enterprise has ["*"].
        self.starter.allowed_integrations = []
        self.starter.save(update_fields=["allowed_integrations"])
        self.enterprise.allowed_integrations = ["*"]
        self.enterprise.save(update_fields=["allowed_integrations"])

        self.tenant = Client.objects.create(
            slug="bugfix-co", name="Bugfix Co", timezone="UTC"
        )
        seed_roles(self.tenant)
        self.ad_role, _ = Role.objects.get_or_create(
            client=self.tenant, code="AD", defaults={"name": "Administrator"}
        )
        for pid in all_permission_ids():
            RolePermission.objects.get_or_create(role=self.ad_role, permission_id=pid)
        self.em_role, _ = Role.objects.get_or_create(
            client=self.tenant, code="EM", defaults={"name": "Employee"}
        )
        self.sub = Subscription.objects.create(
            client=self.tenant,
            plan=self.enterprise,
            status="active",
            current_period_end=timezone.now() + timedelta(days=30),
            allowed_integrations=None,
        )
        self.superadmin = User.objects.create_superuser(
            email="super@bugfix.test",
            password=PASSWORD,
            client=self.tenant,
            name="Super",
        )
        self.admin = User.objects.create_user(
            email="admin@bugfix.test",
            password=PASSWORD,
            client=self.tenant,
            name="Tenant Admin",
            role=self.ad_role,
        )
        self.employee = User.objects.create_user(
            email="emp@bugfix.test",
            password=PASSWORD,
            client=self.tenant,
            name="Employee",
            role=self.em_role,
        )
        self.sa_api = as_user(self.superadmin)
        self.admin_api = as_user(self.admin)
        self.emp_api = as_user(self.employee)

    def tearDown(self):
        cache.clear()


# ---------------------------------------------------------------------------
# Bug 1: Missing/null/empty roleId must not grant Administrator
# ---------------------------------------------------------------------------
class Bug1RoleRequiredTests(BugfixBaseTestCase):
    def test_superadmin_create_user_requires_role_id(self):
        url = f"{API}/superadmin/clients/{self.tenant.id}/users/"
        for label, extra in [
            ("missing", {}),
            ("null", {"roleId": None}),
            ("empty", {"roleId": ""}),
        ]:
            resp = self.sa_api.post(
                url,
                {
                    "name": f"No Role {label}",
                    "email": f"norole-{label}@bugfix.test",
                    "password": PASSWORD,
                    **extra,
                },
                format="json",
            )
            self.assertEqual(resp.status_code, 400, f"Expected 400 for {label}, got {resp.status_code}: {resp.data}")
            self.assertIn("roleId", resp.data.get("field_errors", {}))

    def test_superadmin_create_user_rejects_other_tenant_role(self):
        other = Client.objects.create(slug="other-co", name="Other Co")
        seed_roles(other)
        other_role, _ = Role.objects.get_or_create(
            client=other, code="AD", defaults={"name": "Administrator"}
        )
        url = f"{API}/superadmin/clients/{self.tenant.id}/users/"
        resp = self.sa_api.post(
            url,
            {
                "name": "Cross Tenant",
                "email": "cross@bugfix.test",
                "password": PASSWORD,
                "roleId": str(other_role.id),
            },
            format="json",
        )
        self.assertEqual(resp.status_code, 400)

    def test_superadmin_create_user_with_valid_role_succeeds(self):
        url = f"{API}/superadmin/clients/{self.tenant.id}/users/"
        resp = self.sa_api.post(
            url,
            {
                "name": "Valid User",
                "email": "valid@bugfix.test",
                "password": PASSWORD,
                "roleId": str(self.em_role.id),
            },
            format="json",
        )
        self.assertEqual(resp.status_code, 201, resp.data)
        self.assertEqual(resp.data["role"], "Employee")

    def test_new_tenant_first_user_is_still_admin(self):
        resp = self.sa_api.post(
            f"{API}/superadmin/clients/",
            {
                "name": "Fresh Tenant Co",
                "plan_id": str(self.enterprise.id),
                "admin_name": "Fresh Admin",
                "admin_email": "fresh@fresh.test",
                "admin_password": PASSWORD,
            },
            format="json",
        )
        self.assertEqual(resp.status_code, 201, resp.data)
        with bypass_rls_context():
            u = User.objects.select_related("role").get(email="fresh@fresh.test")
            self.assertEqual(u.role.code, "AD")


# ---------------------------------------------------------------------------
# Bug 2: Unknown URL JSON 404 & IntegrityError hides DB details
# ---------------------------------------------------------------------------
class Bug2DebugAndErrorTests(BugfixBaseTestCase):
    @override_settings(DEBUG=False)
    def test_unknown_api_url_returns_json_404(self):
        anon = APIClient()
        resp = anon.get(f"{API}/does-not-exist/")
        self.assertEqual(resp.status_code, 404)
        self.assertEqual(resp["Content-Type"].split(";")[0], "application/json")
        body = resp.json()
        self.assertIn("message", body)
        self.assertIn("code", body)
        self.assertNotIn("DEBUG = True", resp.content.decode())

    @override_settings(DEBUG=True)
    def test_integrity_error_never_leaks_db_text_even_when_debug_true(self):
        exc = IntegrityError(
            'new row for relation "crm_tasks" violates check constraint "ck_crm_task_parent"'
        )
        resp = api_exception_handler(exc, {"view": "test"})
        self.assertEqual(resp.status_code, 409)
        self.assertEqual(resp.data["code"], "VERSION_CONFLICT")
        self.assertNotIn("detail", resp.data)
        self.assertNotIn("crm_tasks", str(resp.data))


# ---------------------------------------------------------------------------
# Bug 3: allowed_integrations [] vs null
# ---------------------------------------------------------------------------
class Bug3IntegrationsTests(BugfixBaseTestCase):
    def _set_integrations(self, value):
        return self.sa_api.post(
            f"{API}/superadmin/clients/{self.tenant.id}/integrations/subscriptions/",
            {"allowed_integrations": value},
            format="json",
        )

    def test_matrix_on_enterprise_and_starter(self):
        for plan, expected_inherit in [(self.enterprise, ["*"]), (self.starter, [])]:
            self.sub.plan = plan
            self.sub.save(update_fields=["plan"])

            cases = [
                ([], []),
                (None, expected_inherit),
                (["none"], []),
                (["*"], ["*"]),
                (["indiamart"], ["indiamart"]),
            ]
            for sent, expected in cases:
                resp = self._set_integrations(sent)
                self.assertEqual(resp.status_code, 200, resp.data)
                self.assertEqual(
                    resp.data["effectiveIntegrations"],
                    expected,
                    f"plan={plan.code} sent={sent!r}",
                )

    def test_create_tenant_with_empty_list_inherits_plan(self):
        resp = self.sa_api.post(
            f"{API}/superadmin/clients/",
            {
                "name": "Inherit Co",
                "plan_id": str(self.enterprise.id),
                "admin_email": "inherit@bugfix.test",
                "admin_password": PASSWORD,
                "allowed_integrations": [],
            },
            format="json",
        )
        self.assertEqual(resp.status_code, 201, resp.data)
        with bypass_rls_context():
            client = Client.objects.get(name="Inherit Co")
            sub = Subscription.objects.get(client=client)
            self.assertIsNone(sub.allowed_integrations)
            self.assertEqual(get_allowed_integrations_for_client(client), ["*"])


# ---------------------------------------------------------------------------
# Bug 4: Negative amounts rejected on create and update
# ---------------------------------------------------------------------------
class Bug4NegativeAmountsTests(BugfixBaseTestCase):
    def setUp(self):
        super().setUp()
        self.stage = Stage.objects.create(
            client=self.tenant, name="New"
        )

    def _assert_non_negative(self, list_url, base_payload, field, empty_value=None):
        # Negative on create -> 400
        resp_neg = self.admin_api.post(
            list_url, {**base_payload, field: -5}, format="json"
        )
        self.assertEqual(resp_neg.status_code, 400, f"{list_url} {field}=-5 -> {resp_neg.data}")

        # Zero on create -> 201
        resp_zero = self.admin_api.post(
            list_url, {**base_payload, field: 0}, format="json"
        )
        self.assertEqual(resp_zero.status_code, 201, f"{list_url} {field}=0 -> {resp_zero.data}")
        obj_id = resp_zero.data["id"]

        # Negative on update -> 400
        resp_patch_neg = self.admin_api.patch(
            f"{list_url}{obj_id}/", {field: -5}, format="json"
        )
        self.assertEqual(
            resp_patch_neg.status_code, 400, f"PATCH {list_url} {field}=-5 -> {resp_patch_neg.data}"
        )

        # Zero on update -> 200
        resp_patch_zero = self.admin_api.patch(
            f"{list_url}{obj_id}/", {field: 0}, format="json"
        )
        self.assertEqual(resp_patch_zero.status_code, 200, resp_patch_zero.data)

        # Empty/omitted on create (if nullable/optional)
        if empty_value is not None or field not in base_payload:
            payload = dict(base_payload)
            if empty_value is not None:
                payload[field] = empty_value
            resp_empty = self.admin_api.post(list_url, payload, format="json")
            self.assertEqual(resp_empty.status_code, 201, f"{list_url} empty -> {resp_empty.data}")

    def test_lead_amount(self):
        self._assert_non_negative(
            f"{API}/crm/leads/",
            {"name": "Neg Lead", "stageId": str(self.stage.id)},
            "amount",
            empty_value=None,
        )

    def test_deal_value(self):
        self._assert_non_negative(
            f"{API}/crm/deals/",
            {"title": "Neg Deal"},
            "value",
            empty_value=None,
        )

    def test_project_value(self):
        self._assert_non_negative(
            f"{API}/crm/projects/",
            {"name": "Neg Project"},
            "value",
            empty_value=None,
        )

    def test_inventory_item_selling_price(self):
        url = f"{API}/inventory/items/"
        # Negative on create -> 400
        resp_neg = self.admin_api.post(
            url, {"sku": "NEG-1", "name": "Neg Item", "uom": "pcs", "sellingPrice": -5}, format="json"
        )
        self.assertEqual(resp_neg.status_code, 400, resp_neg.data)

        # Zero on create -> 201
        resp_zero = self.admin_api.post(
            url, {"sku": "ZERO-1", "name": "Zero Item", "uom": "pcs", "sellingPrice": 0}, format="json"
        )
        self.assertEqual(resp_zero.status_code, 201, resp_zero.data)
        item_id = resp_zero.data["id"]

        # Negative on update -> 400
        resp_patch_neg = self.admin_api.patch(
            f"{url}{item_id}/", {"sellingPrice": -5}, format="json"
        )
        self.assertEqual(resp_patch_neg.status_code, 400, resp_patch_neg.data)

        # Zero on update -> 200
        resp_patch_zero = self.admin_api.patch(
            f"{url}{item_id}/", {"sellingPrice": 0}, format="json"
        )
        self.assertEqual(resp_patch_zero.status_code, 200, resp_patch_zero.data)

        # Empty/omitted on create -> 201
        resp_empty = self.admin_api.post(
            url, {"sku": "EMPTY-1", "name": "Empty Item", "uom": "pcs"}, format="json"
        )
        self.assertEqual(resp_empty.status_code, 201, resp_empty.data)


# ---------------------------------------------------------------------------
# Bug 5: Deleting tenant closes pending renewal requests
# ---------------------------------------------------------------------------
class Bug5RenewalRequestCleanupTests(BugfixBaseTestCase):
    def test_delete_tenant_rejects_pending_renewal_requests(self):
        doomed = Client.objects.create(slug="doomed-co", name="Doomed Co")
        seed_roles(doomed)
        doomed_sub = Subscription.objects.create(
            client=doomed,
            plan=self.starter,
            status="active",
            current_period_end=timezone.now() + timedelta(days=5),
        )
        req = PlanRenewalRequest.objects.create(
            client=doomed,
            subscription=doomed_sub,
            plan=self.starter,
            billing_cycle="monthly",
            duration_days=30,
            status="pending",
        )
        resp = self.sa_api.delete(f"{API}/superadmin/clients/{doomed.id}/")
        self.assertEqual(resp.status_code, 204)

        req.refresh_from_db()
        self.assertEqual(req.status, "rejected")
        self.assertEqual(req.admin_notes, "Tenant deleted")

        list_resp = self.sa_api.get(f"{API}/superadmin/renewal-requests/?status=pending")
        self.assertEqual(list_resp.status_code, 200)
        self.assertEqual(list_resp.data["pendingCount"], 0)
        ids = [r["id"] for r in list_resp.data["results"]]
        self.assertNotIn(str(req.id), ids)

        dash_resp = self.sa_api.get(f"{API}/superadmin/dashboard/")
        self.assertEqual(dash_resp.status_code, 200)
        self.assertEqual(dash_resp.data["kpis"]["pendingRenewalRequests"], 0)

    def test_approve_renewal_for_deleted_tenant_returns_400(self):
        doomed = Client.objects.create(
            slug="already-gone", name="Already Gone", deleted_at=timezone.now(), status="Cancelled"
        )
        req = PlanRenewalRequest.objects.create(
            client=doomed,
            plan=self.starter,
            billing_cycle="monthly",
            duration_days=30,
            status="pending",
        )
        resp = self.sa_api.post(f"{API}/superadmin/renewal-requests/{req.id}/approve/")
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(resp.data["code"], "TENANT_DELETED")


# ---------------------------------------------------------------------------
# Bug 6: Calendar-day daysDelta
# ---------------------------------------------------------------------------
class Bug6DaysDeltaTests(BugfixBaseTestCase):
    def test_calendar_days_delta_edge_cases(self):
        now = datetime(2026, 12, 28, 11, 9, 0, tzinfo=dt_timezone.utc)
        # Expired ~2 hours ago same day -> 0
        self.assertEqual(
            calendar_days_delta(datetime(2026, 12, 28, 9, 13, 14, tzinfo=dt_timezone.utc), now=now, tz_name="UTC"),
            0,
        )
        # Expires later today -> 0
        self.assertEqual(
            calendar_days_delta(datetime(2026, 12, 28, 23, 59, 0, tzinfo=dt_timezone.utc), now=now, tz_name="UTC"),
            0,
        )
        # Yesterday -> -1
        self.assertEqual(
            calendar_days_delta(datetime(2026, 12, 27, 23, 59, 0, tzinfo=dt_timezone.utc), now=now, tz_name="UTC"),
            -1,
        )
        # Tomorrow -> 1
        self.assertEqual(
            calendar_days_delta(datetime(2026, 12, 29, 0, 1, 0, tzinfo=dt_timezone.utc), now=now, tz_name="UTC"),
            1,
        )
        # Timezone boundary: 2026-12-28 20:00 UTC is 2026-12-29 01:30 IST (+1 day in UTC? No, same in IST vs UTC check)
        late_utc = datetime(2026, 12, 28, 20, 0, 0, tzinfo=dt_timezone.utc)
        just_after_midnight_ist = datetime(2026, 12, 28, 18, 35, 0, tzinfo=dt_timezone.utc)  # 2026-12-29 00:05 IST
        self.assertEqual(calendar_days_delta(late_utc, now=just_after_midnight_ist, tz_name="Asia/Kolkata"), 0)
        self.assertEqual(calendar_days_delta(datetime(2026, 12, 28, 18, 0, 0, tzinfo=dt_timezone.utc), now=just_after_midnight_ist, tz_name="Asia/Kolkata"), -1)

    def test_dashboard_days_delta_zero_when_expired_earlier_today(self):
        # Put expiry 1 second earlier or at start of current UTC day if > 00:01
        now = timezone.now()
        earlier_today = now - timedelta(minutes=1)
        if earlier_today.date() == now.date():
            self.sub.current_period_end = earlier_today
            self.sub.save(update_fields=["current_period_end"])
            resp = self.sa_api.get(f"{API}/superadmin/dashboard/")
            self.assertEqual(resp.status_code, 200)
            entry = next(
                (x for x in resp.data["expiringAndExpired"] if x["id"] == str(self.tenant.id)),
                None,
            )
            self.assertIsNotNone(entry)
            self.assertEqual(entry["status"], "expired")
            self.assertEqual(entry["daysDelta"], 0)


# ---------------------------------------------------------------------------
# Bug 7: Task without leadId or dealId returns 400
# ---------------------------------------------------------------------------
class Bug7TaskParentValidationTests(BugfixBaseTestCase):
    def test_create_task_without_lead_or_deal_returns_400(self):
        resp = self.admin_api.post(
            f"{API}/crm/tasks/",
            {
                "title": "Orphan Task",
                "assigneeId": str(self.employee.id),
                "dueDate": timezone.localdate().isoformat(),
                "priority": "Medium",
            },
            format="json",
        )
        self.assertEqual(resp.status_code, 400, resp.data)
        self.assertIn("Choose a lead or a deal", resp.data["message"])
        self.assertNotIn("ck_crm_task_parent", str(resp.data))


# ---------------------------------------------------------------------------
# Bug 8: dateFormat in /auth/me/ and /auth/login/ tenant object
# ---------------------------------------------------------------------------
class Bug8DateFormatTests(BugfixBaseTestCase):
    def test_date_format_in_me_and_login_while_preferences_stays_403(self):
        Setting.objects.update_or_create(
            client=self.tenant,
            key="preferences",
            defaults={"value": {"dateFormat": "MM/dd/yyyy", "currency": "INR"}},
        )
        me_resp = self.emp_api.get(f"{API}/auth/me/")
        self.assertEqual(me_resp.status_code, 200)
        self.assertEqual(me_resp.data["tenant"]["dateFormat"], "MM/dd/yyyy")

        login_api = APIClient()
        login_resp = login_api.post(
            f"{API}/auth/login/",
            {"email": "emp@bugfix.test", "password": PASSWORD},
            format="json",
        )
        self.assertEqual(login_resp.status_code, 200)
        self.assertEqual(login_resp.data["tenant"]["dateFormat"], "MM/dd/yyyy")

        pref_resp = self.emp_api.get(f"{API}/settings/preferences/")
        self.assertEqual(pref_resp.status_code, 403)
