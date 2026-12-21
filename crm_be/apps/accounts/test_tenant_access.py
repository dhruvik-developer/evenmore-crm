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
        roster_resp = api.get(f"{API}/crm/team-roster/")
        self.assertEqual(roster_resp.status_code, 200)
        self.assertIn("roster", roster_resp.json())

        self.assert_plan_blocked(api.get(f"{API}/crm/contracts/"))
        self.assert_plan_blocked(api.get(f"{API}/crm/calling-pools/"))
        self.assert_plan_blocked(api.get(f"{API}/hrms/attendance/"))
        self.assert_plan_blocked(api.get(f"{API}/hrms/leave/balances/"))
        self.assert_plan_blocked(api.get(f"{API}/crm/integrations/ai-gen-post/connect/"))
        # Tenant admin on Starter CAN create roles with Starter permissions,
        # but CANNOT grant permissions from excluded modules (e.g. contracts).
        self.assert_plan_blocked(
            api.post(
                f"{API}/admin/roles/",
                {"name": "Custom", "code": "CR", "permissions": ["manage_contracts"]},
                format="json",
            )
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

    def test_tenant_admin_sees_and_edits_only_plan_permissions_and_employee_is_scoped(self):
        self.subscribe_tier("starter")
        admin_api, _ = self.sign_in()

        # 1. Permission catalogue is filtered to Starter plan modules only
        cat_resp = admin_api.get(f"{API}/admin/permissions/")
        self.assertEqual(cat_resp.status_code, 200, cat_resp.content)
        starter_perm_ids = {
            p["id"]
            for mod in cat_resp.json()["modules"]
            for grp in mod["groups"]
            for p in grp["permissions"]
        }
        self.assertIn("view_lead", starter_perm_ids)
        self.assertIn("view_task", starter_perm_ids)
        self.assertNotIn("view_contracts", starter_perm_ids)
        self.assertNotIn("mark_attendance", starter_perm_ids)
        self.assertNotIn("manage_webhooks", starter_perm_ids)

        # 2. Tenant admin can create and edit a role using Starter plan permissions
        create_resp = admin_api.post(
            f"{API}/admin/roles/",
            {
                "name": "Starter Telecaller",
                "code": "STC",
                "permissions": ["menu_crm", "view_lead", "create_lead"],
            },
            format="json",
        )
        self.assertEqual(create_resp.status_code, 201, create_resp.content)
        role_id = create_resp.json()["id"]

        patch_resp = admin_api.patch(
            f"{API}/admin/roles/{role_id}/",
            {"permissions": ["menu_crm", "view_lead"]},
            format="json",
        )
        self.assertEqual(patch_resp.status_code, 200, patch_resp.content)
        self.assertEqual(patch_resp.json()["permissions"], ["menu_crm", "view_lead"])

        # 3. Employee with that role sees only granted Starter permissions
        emp = User.objects.create_user(
            email="emp@access.test",
            password=PASSWORD,
            client=self.tenant,
            name="Employee",
            role_id=role_id,
        )
        emp_login = APIClient().post(
            f"{API}/auth/login/",
            {"email": emp.email, "password": PASSWORD},
            format="json",
        )
        self.assertEqual(emp_login.status_code, 200, emp_login.content)
        emp_api = APIClient()
        emp_api.credentials(HTTP_AUTHORIZATION=f"Bearer {emp_login.json()['access']}")

        me = emp_api.get(f"{API}/auth/me/")
        self.assertEqual(me.status_code, 200)
        self.assertEqual(me.json()["permissions"], ["menu_crm", "view_lead"])
        self.assertEqual(emp_api.get(f"{API}/crm/leads/").status_code, 200)
        self.assertEqual(emp_api.post(f"{API}/crm/leads/", {"name": "New"}, format="json").status_code, 403)
        self.assert_plan_blocked(emp_api.get(f"{API}/crm/contracts/"))

        # 4. Upgrading to Growth unlocks Growth permissions in /admin/permissions/
        self.subscribe_tier("growth")
        growth_cat = admin_api.get(f"{API}/admin/permissions/")
        self.assertEqual(growth_cat.status_code, 200)
        growth_perm_ids = {
            p["id"]
            for mod in growth_cat.json()["modules"]
            for grp in mod["groups"]
            for p in grp["permissions"]
        }
        self.assertIn("view_contracts", growth_perm_ids)
        self.assertIn("manage_contracts", growth_perm_ids)
        self.assertNotIn("mark_attendance", growth_perm_ids)

    def test_extra_staff_seats_and_extra_payment(self):
        """Plan max_users + Subscription.extra_users enforces seat limits & extra payment."""
        User.objects.create_superuser(
            email="super-seat@access.test", password=PASSWORD, name="Super Seat"
        )
        sa_login = APIClient().post(
            f"{API}/auth/login/",
            {"email": "super-seat@access.test", "password": PASSWORD},
            format="json",
        )
        self.assertEqual(sa_login.status_code, 200)
        sa = APIClient()
        sa.credentials(HTTP_AUTHORIZATION=f"Bearer {sa_login.json()['access']}")

        plan_resp = sa.post(
            f"{API}/superadmin/plans/",
            {
                "code": "two-seat-test",
                "name": "Two Seat Plan",
                "priceMonthly": "1000.00",
                "priceYearly": "10000.00",
                "maxUsers": 2,
                "pricePerExtraUser": "299.00",
                "maxLeads": 500,
                "maxStorageMb": 1024,
                "features": {"leads_deals": True, "administration": True},
            },
            format="json",
        )
        self.assertEqual(plan_resp.status_code, 201, plan_resp.content)
        plan_id = plan_resp.json()["id"]

        tenant_resp = sa.post(
            f"{API}/superadmin/clients/",
            {
                "name": "Extra Seat Tenant",
                "plan_id": plan_id,
                "extra_users": 1,
                "admin_name": "Tenant Admin",
                "admin_email": "admin-seat-test@example.com",
                "admin_password": "Password123!",
            },
            format="json",
        )
        self.assertEqual(tenant_resp.status_code, 201, tenant_resp.content)
        tenant_data = tenant_resp.json()
        tenant_id = tenant_data["id"]
        sub = tenant_data["subscription"]
        self.assertEqual(sub["maxUsers"], 2)
        self.assertEqual(sub["extraUsers"], 1)
        self.assertEqual(sub["totalAllowedUsers"], 3)
        self.assertEqual(sub["extraUsersMonthlyCost"], 299.0)
        self.assertEqual(sub["effectiveMonthlyPrice"], 1299.0)

        # Admin is user #1; add user #2 and #3 (within 2 + 1 = 3 allowed)
        for idx in (2, 3):
            u_resp = sa.post(
                f"{API}/superadmin/clients/{tenant_id}/users/",
                {
                    "name": f"Staff {idx}",
                    "email": f"staff{idx}-seat-test@example.com",
                    "password": "Password123!",
                },
                format="json",
            )
            self.assertEqual(u_resp.status_code, 201, u_resp.content)

        # User #4 without add_extra_seat should be blocked
        blocked = sa.post(
            f"{API}/superadmin/clients/{tenant_id}/users/",
            {
                "name": "Staff 4",
                "email": "staff4-seat-test@example.com",
                "password": "Password123!",
            },
            format="json",
        )
        self.assertEqual(blocked.status_code, 403, blocked.content)
        self.assertEqual(blocked.json().get("code"), "USER_SEAT_LIMIT")

        # User #4 with add_extra_seat=True increments extra_users and succeeds
        added = sa.post(
            f"{API}/superadmin/clients/{tenant_id}/users/",
            {
                "name": "Staff 4",
                "email": "staff4-seat-test@example.com",
                "password": "Password123!",
                "add_extra_seat": True,
            },
            format="json",
        )
        self.assertEqual(added.status_code, 201, added.content)

        refreshed = sa.get(f"{API}/superadmin/clients/{tenant_id}/").json()["subscription"]
        self.assertEqual(refreshed["extraUsers"], 2)
        self.assertEqual(refreshed["totalAllowedUsers"], 4)
        self.assertEqual(refreshed["extraUsersMonthlyCost"], 598.0)
        self.assertEqual(refreshed["effectiveMonthlyPrice"], 1598.0)


class TenantCurrencyTests(TestCase):
    """A tenant created in USD shows money in USD, not the INR default."""

    def setUp(self):
        cache.clear()
        sync_permissions()

    def test_provisioned_profile_uses_tenant_currency(self):
        from apps.accounts.superadmin import provision_tenant
        from apps.core.models import CompanyProfile
        from apps.core.tenancy import bypass_rls_context

        client, admin = provision_tenant({
            "name": "Dollar Co",
            "currency": "usd",
            "admin_name": "Dollar Admin",
            "admin_email": "admin@dollar.test",
            "admin_password": PASSWORD,
        })
        with bypass_rls_context():
            self.assertEqual(CompanyProfile.objects.get(client=client).currency, "USD")

        resp = APIClient().post(
            f"{API}/auth/login/", {"email": admin.email, "password": PASSWORD}, format="json"
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {resp.json()['access']}")
        profile = api.get(f"{API}/settings/company-profile/")
        self.assertEqual(profile.status_code, 200, profile.content)
        self.assertEqual(profile.json()["currency"], "USD")

    def test_profile_created_on_first_read_uses_tenant_currency(self):
        from apps.core.models import CompanyProfile
        from apps.core.tenancy import bypass_rls_context

        tenant = Client.objects.create(slug="euro-co", name="Euro Co", currency="EUR")
        seed_roles(tenant)
        user = User.objects.create_user(
            email="admin@euro.test", password=PASSWORD, client=tenant, name="Euro Admin",
            role=Role.objects.get(client=tenant, code="AD"),
        )
        resp = APIClient().post(
            f"{API}/auth/login/", {"email": user.email, "password": PASSWORD}, format="json"
        )
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {resp.json()['access']}")
        profile = api.get(f"{API}/settings/company-profile/")
        self.assertEqual(profile.status_code, 200, profile.content)
        self.assertEqual(profile.json()["currency"], "EUR")
        with bypass_rls_context():
            self.assertEqual(CompanyProfile.objects.get(client=tenant).currency, "EUR")

    def test_migration_backfills_inr_profiles_of_non_inr_tenants(self):
        from apps.core.models import CompanyProfile
        from apps.core.tenancy import bypass_rls_context

        migration = importlib.import_module("apps.core.migrations.0003_sync_company_profile_currency")
        with bypass_rls_context():
            usd = Client.objects.create(slug="usd-co", name="USD Co", currency="USD")
            eur = Client.objects.create(slug="eur-co", name="EUR Co", currency="EUR")
            inr = Client.objects.create(slug="inr-co", name="INR Co", currency="INR")
            CompanyProfile.objects.create(client=usd, legal_name="USD Co", currency="INR")
            CompanyProfile.objects.create(client=eur, legal_name="EUR Co", currency="GBP")
            CompanyProfile.objects.create(client=inr, legal_name="INR Co", currency="INR")

            migration.sync_currency(django_apps, None)

            currency = dict(CompanyProfile.objects.values_list("client__slug", "currency"))
        self.assertEqual(currency["usd-co"], "USD")  # stale INR default fixed
        self.assertEqual(currency["eur-co"], "GBP")  # explicit choice kept
        self.assertEqual(currency["inr-co"], "INR")
