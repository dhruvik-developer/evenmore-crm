"""A tenant's plan and status decide what its users reach.

Run with:  python manage.py test apps.accounts.test_tenant_access
"""
import importlib

from django.apps import apps as django_apps
from django.core.cache import cache
from django.test import TestCase
from rest_framework.test import APIClient

from apps.accounts.models import Client, Plan, Role, Subscription, User
from apps.accounts.permission_catalogue import seed_roles, sync_permissions
from apps.accounts.plans import ensure_default_plans, resolve_client_features

API = "/api/v1"
PASSWORD = "Pass-12345!"
CORE = ("crm_setup", "administration")


class TenantAccessBase(TestCase):
    def setUp(self):
        cache.clear()
        sync_permissions()
        self.tenant = Client.objects.create(slug="tenant-access", name="Tenant")
        seed_roles(self.tenant)
        self.admin = User.objects.create_user(
            email="admin@access.test", password=PASSWORD, client=self.tenant, name="Admin",
            role=Role.objects.get(client=self.tenant, code="AD"),
        )

    def sign_in(self):
        resp = APIClient().post(
            f"{API}/auth/login/", {"email": self.admin.email, "password": PASSWORD}, format="json"
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {resp.json()['access']}")
        return api, resp.json()["refresh"]


class PlanFeatureTests(TenantAccessBase):
    def subscribe(self, features):
        plan = Plan.objects.create(
            code="test-plan", name="Test plan", features=features, price_monthly=0, price_yearly=0
        )
        Subscription.objects.create(client=self.tenant, plan=plan, status="active")
        return plan

    def test_core_feature_missing_from_an_old_plan_is_on(self):
        self.subscribe({"leads_deals": True, "contracts": False})
        features = resolve_client_features(self.tenant)
        for key in CORE:
            self.assertTrue(features[key], key)
        # Paid extras stay off unless the plan names them.
        self.assertFalse(features["contracts"])
        self.assertFalse(features["webhooks"])

    def test_core_feature_turned_off_on_purpose_stays_off(self):
        self.subscribe({"administration": False})
        self.assertFalse(resolve_client_features(self.tenant)["administration"])

    def test_tenant_admin_reaches_roles_and_stages(self):
        self.subscribe({"leads_deals": True})
        api, _ = self.sign_in()
        self.assertEqual(api.get(f"{API}/admin/roles/").status_code, 200)
        resp = api.post(f"{API}/crm/stages/", {"name": "Site visit", "sequence": 3}, format="json")
        self.assertEqual(resp.status_code, 201, resp.content)

    def test_migration_adds_only_the_missing_keys(self):
        plan = self.subscribe({"leads_deals": True, "administration": False})
        migration = importlib.import_module(
            "apps.accounts.migrations.0009_backfill_core_plan_features"
        )
        migration.backfill_core_features(django_apps, None)
        plan.refresh_from_db()
        self.assertEqual(
            plan.features, {"leads_deals": True, "administration": False, "crm_setup": True}
        )


class SuspendedTenantTests(TenantAccessBase):
    def set_status(self, status):
        Client.objects.filter(pk=self.tenant.pk).update(status=status)

    def test_open_session_stops_and_resumes(self):
        api, refresh = self.sign_in()
        for status in ("Suspended", "Cancelled"):
            self.set_status(status)
            resp = api.get(f"{API}/crm/leads/")
            self.assertEqual(resp.status_code, 401, resp.content)
            self.assertEqual(resp.json()["code"], "TENANT_INACTIVE")
            resp = api.post(f"{API}/crm/leads/", {"name": "x"}, format="json")
            self.assertEqual(resp.status_code, 401, resp.content)
            resp = APIClient().post(f"{API}/auth/refresh/", {"refresh": refresh}, format="json")
            self.assertEqual(resp.status_code, 401, resp.content)
        self.set_status("Active")
        self.assertEqual(api.get(f"{API}/auth/me/").status_code, 200)

    def test_superuser_is_not_locked_out_by_their_home_tenant(self):
        User.objects.filter(pk=self.admin.pk).update(is_superuser=True)
        api, _ = self.sign_in()
        self.set_status("Suspended")
        self.assertEqual(api.get(f"{API}/superadmin/clients/").status_code, 200)


class PlanTierEnforcementTests(TenantAccessBase):
    def subscribe_tier(self, code):
        ensure_default_plans()
        plan = Plan.objects.get(code=code)
        Subscription.objects.update_or_create(
            client=self.tenant,
            defaults={"plan": plan, "status": "active"},
        )
        return plan

    def assert_plan_blocked(self, resp):
        self.assertEqual(resp.status_code, 403, resp.content)
        self.assertEqual(resp.json().get("code"), "PLAN_FEATURE_DISABLED", resp.content)

    def test_starter_plan_enforces_included_and_excluded_features(self):
        self.subscribe_tier("starter")
        api, _ = self.sign_in()

        me = api.get(f"{API}/auth/me/")
        self.assertEqual(me.status_code, 200)
        features = me.json()["tenant"]["features"]
        self.assertTrue(features["leads_deals"])
        self.assertTrue(features["tasks_reminders"])
        self.assertFalse(features["contracts"])
        self.assertFalse(features["hrms_leave"])
        self.assertFalse(features["ai_gen_post"])

        self.assertEqual(api.get(f"{API}/crm/leads/").status_code, 200)
        self.assertEqual(api.get(f"{API}/crm/tasks/").status_code, 200)

        self.assert_plan_blocked(api.get(f"{API}/crm/contracts/"))
        self.assert_plan_blocked(api.get(f"{API}/crm/calling-pools/"))
        self.assert_plan_blocked(api.get(f"{API}/hrms/attendance/"))
        self.assert_plan_blocked(api.get(f"{API}/hrms/leave/balances/"))
        self.assert_plan_blocked(api.get(f"{API}/crm/integrations/ai-gen-post/connect/"))
        self.assert_plan_blocked(
            api.post(f"{API}/admin/roles/", {"name": "Custom", "code": "CR"}, format="json")
        )

    def test_growth_plan_unlocks_sales_features_but_blocks_enterprise_features(self):
        self.subscribe_tier("growth")
        api, _ = self.sign_in()

        self.assertEqual(api.get(f"{API}/crm/contracts/").status_code, 200)
        self.assertEqual(api.get(f"{API}/crm/calling-pools/").status_code, 200)
        self.assert_plan_blocked(api.get(f"{API}/hrms/leave/balances/"))
        self.assert_plan_blocked(api.get(f"{API}/crm/integrations/ai-gen-post/connect/"))

    def test_enterprise_plan_unlocks_all_features(self):
        self.subscribe_tier("enterprise")
        api, _ = self.sign_in()

        self.assertEqual(api.get(f"{API}/crm/contracts/").status_code, 200)
        self.assertEqual(api.get(f"{API}/crm/integrations/ai-gen-post/connect/").status_code, 200)
        self.assertEqual(api.get(f"{API}/hrms/leave/balances/").status_code, 200)

    def test_starter_plan_with_extra_addon_feature_and_price(self):
        ensure_default_plans()
        starter = Plan.objects.get(code="starter")

        # SuperAdmin assigns Starter + extra "contracts" feature via assign-plan API
        User.objects.create_superuser(
            email="super@access.test", password=PASSWORD, name="Super"
        )
        sa_login = APIClient().post(
            f"{API}/auth/login/", {"email": "super@access.test", "password": PASSWORD}, format="json"
        )
        self.assertEqual(sa_login.status_code, 200)
        sa_api = APIClient()
        sa_api.credentials(HTTP_AUTHORIZATION=f"Bearer {sa_login.json()['access']}")

        assign_resp = sa_api.post(
            f"{API}/superadmin/clients/{self.tenant.id}/assign-plan/",
            {
                "plan_id": str(starter.id),
                "billing_cycle": "monthly",
                "status": "active",
                "extra_features": {"contracts": True},
            },
            format="json",
        )
        self.assertEqual(assign_resp.status_code, 200, assign_resp.content)
        sub_data = assign_resp.json()["subscription"]
        self.assertEqual(sub_data["extraFeatures"], {"contracts": True})
        expected_price = float(starter.price_monthly) + float(
            starter.feature_prices.get("contracts", 499)
        )
        self.assertEqual(sub_data["effectiveMonthlyPrice"], expected_price)

        # Tenant admin can now access contracts, while other excluded features stay blocked
        api, _ = self.sign_in()
        me = api.get(f"{API}/auth/me/")
        self.assertTrue(me.json()["tenant"]["features"]["contracts"])
        self.assertFalse(me.json()["tenant"]["features"]["calling_pools"])
        self.assertEqual(api.get(f"{API}/crm/contracts/").status_code, 200)
        self.assert_plan_blocked(api.get(f"{API}/crm/calling-pools/"))
