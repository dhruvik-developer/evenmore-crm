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
from apps.accounts.plans import resolve_client_features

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
