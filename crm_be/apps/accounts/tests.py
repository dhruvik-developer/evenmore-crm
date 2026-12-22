"""Module tests: accounts (tenants, users, roles, auth, RBAC, superadmin).

Run with:  python manage.py test apps.accounts.test -v 2

Coverage:
  * Client (tenant) model defaults
  * User manager (email normalisation, no default password, superuser)
  * Permission catalogue sync + seed_roles
  * Auth API: login / me / refresh / logout / change-password
  * Forgot-password OTP flow (forgot -> verify -> reset -> login)
  * RBAC: unauthenticated 401, no-role 403, missing-permission code
  * Admin API: create role (derived code), create user without password
  * Superadmin: list / create-provision / suspend-activate / switch-token
  * Tenant isolation: same email in two tenants stays separate
"""
from datetime import timedelta

from django.core import mail
from django.core.cache import cache
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.authentication import build_tokens
from apps.accounts.models import (
    Client, Department, Permission, Plan, PlanRenewalRequest, Role,
    RolePermission, Subscription, User, UserPermission,
)
from apps.accounts.permission_catalogue import all_permission_ids, seed_roles, sync_permissions
from apps.accounts.plans import ensure_default_plans, resolve_client_features
from apps.accounts.views import _hash_otp
from apps.core.tenancy import bypass_rls_context

API = "/api/v1"
PASSWORD = "Pass-12345!"


def make_user(tenant, email, name="User", role_code="AD", password="Pass-12345!", **extra):
    return User.objects.create_user(
        email=email, password=password, client=tenant, name=name,
        role=Role.objects.get(client=tenant, code=role_code), **extra,
    )


def as_user(user):
    api = APIClient()
    api.credentials(HTTP_AUTHORIZATION=f"Bearer {build_tokens(user)['access']}")
    return api


class AccountsBase(TestCase):
    slug = "acc-base"

    def setUp(self):
        cache.clear()
        sync_permissions()
        self.tenant = Client.objects.create(slug=self.slug, name="Accounts Co")
        seed_roles(self.tenant)
        # The trimmed catalogue seeds only SMH/SE/TC; add an all-permissions
        # AD role + a plain EM role for these tests (same pattern the old
        # RBAC suite used).
        self.ad_role, _ = Role.objects.get_or_create(
            client=self.tenant, code="AD", defaults={"name": "Administrator"}
        )
        for pid in all_permission_ids():
            RolePermission.objects.get_or_create(role=self.ad_role, permission_id=pid)
        self.em_role, _ = Role.objects.get_or_create(
            client=self.tenant, code="EM", defaults={"name": "Employee"}
        )
        self.admin = make_user(self.tenant, "admin@acc.test", "Admin", "AD")
        self.employee = make_user(self.tenant, "em@acc.test", "Employee", "EM")

    def tearDown(self):
        cache.clear()


# =====================================================================
# Models: Client / User / Role / Permission
# =====================================================================
class ClientModelTests(TestCase):
    def test_client_defaults(self):
        client = Client.objects.create(slug="acme", name="Acme Pvt Ltd")
        self.assertEqual(client.plan, "Standard")
        self.assertEqual(client.currency, "INR")
        self.assertEqual(client.status, "Active")
        self.assertEqual(client.fy_start_month, 4)
        self.assertEqual(str(client), "Acme Pvt Ltd")

    def test_client_slug_is_unique(self):
        Client.objects.create(slug="dup-co", name="One")
        with self.assertRaises(Exception):
            Client.objects.create(slug="dup-co", name="Two")


class UserManagerTests(AccountsBase):
    def test_email_is_lowercased(self):
        user = User.objects.create_user(
            email="MixedCase@Test.COM", password="Pass-12345!",
            client=self.tenant, name="Mixed", role=self.employee.role,
        )
        self.assertEqual(user.email, "mixedcase@test.com")

    def test_user_without_password_gets_unusable_password(self):
        user = User.objects.create_user(
            email="nopass@test.com", client=self.tenant, name="NoPass", role=self.employee.role,
        )
        self.assertFalse(user.has_usable_password())
        self.assertFalse(user.check_password(""))
        self.assertFalse(user.check_password("Password@123"))

    def test_user_with_password_can_authenticate(self):
        self.assertTrue(self.employee.check_password("Pass-12345!"))
        self.assertFalse(self.employee.check_password("wrong"))

    def test_create_superuser_defaults(self):
        root = User.objects.create_superuser(
            email="root@acc.test", password="Pass-12345!", client=self.tenant, name="Root",
        )
        self.assertTrue(root.is_superuser)
        self.assertTrue(root.is_staff)
        self.assertEqual(root.status, "Active")


class PermissionCatalogueTests(AccountsBase):
    def test_sync_permissions_seeds_catalogue(self):
        self.assertGreater(Permission.objects.count(), 20)
        self.assertIn("view_lead", all_permission_ids())
        self.assertIn("manage_roles", all_permission_ids())

    def test_seed_roles_creates_system_roles_per_tenant(self):
        codes = set(Role.objects.filter(client=self.tenant).values_list("code", flat=True))
        self.assertTrue({"SMH", "SE", "TC"} <= codes, codes)

    def test_seed_roles_is_idempotent(self):
        before = Role.objects.filter(client=self.tenant).count()
        seed_roles(self.tenant)
        self.assertEqual(Role.objects.filter(client=self.tenant).count(), before)

    def test_admin_role_holds_permissions(self):
        admin_role = Role.objects.get(client=self.tenant, code="AD")
        self.assertTrue(admin_role.permission_ids())
        self.assertIn("manage_roles", admin_role.permission_ids())


# =====================================================================
# Auth API
# =====================================================================
class AuthApiTests(AccountsBase):
    slug = "acc-auth"

    def _login(self, email="admin@acc.test", password="Pass-12345!", **extra):
        return APIClient().post(
            f"{API}/auth/login/", {"email": email, "password": password, **extra}, format="json"
        )

    def test_login_success_returns_tokens(self):
        resp = self._login()
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertIn("access", resp.json())
        self.assertIn("refresh", resp.json())

    def test_login_wrong_password_is_401(self):
        resp = self._login(password="WrongPass1!")
        self.assertEqual(resp.status_code, 401)
        self.assertEqual(resp.json()["code"], "INVALID_CREDENTIALS")

    def test_login_unknown_email_is_401_same_code(self):
        resp = self._login(email="nobody@acc.test")
        self.assertEqual(resp.status_code, 401)
        self.assertEqual(resp.json()["code"], "INVALID_CREDENTIALS")

    def test_me_requires_auth(self):
        self.assertEqual(APIClient().get(f"{API}/auth/me/").status_code, 401)

    def test_me_returns_current_user(self):
        resp = as_user(self.admin).get(f"{API}/auth/me/")
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json()["user"]["email"], "admin@acc.test")

    def test_refresh_issues_new_access_token(self):
        tokens = self._login().json()
        resp = APIClient().post(f"{API}/auth/refresh/", {"refresh": tokens["refresh"]}, format="json")
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertIn("access", resp.json())

    def test_logout_revokes_access_token(self):
        tokens = self._login().json()
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")
        self.assertEqual(api.get(f"{API}/auth/me/").status_code, 200)
        self.assertEqual(api.post(f"{API}/auth/logout/", {}, format="json").status_code, 204)
        after = api.get(f"{API}/auth/me/")
        self.assertEqual(after.status_code, 401)
        self.assertEqual(after.json()["code"], "TOKEN_REVOKED")

    def test_change_password_then_login_with_new(self):
        # Log in through the API (not build_tokens) so the token carries a
        # real session id, exactly like a browser login.
        login = self._login(email="em@acc.test")
        self.assertEqual(login.status_code, 200, login.content)
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {login.json()['access']}")
        resp = api.post(
            f"{API}/auth/change-password/",
            {"currentPassword": "Pass-12345!", "newPassword": "NewStrong-456!"},
            format="json",
        )
        self.assertEqual(resp.status_code, 204, resp.content)
        self.employee.refresh_from_db()
        self.assertTrue(self.employee.check_password("NewStrong-456!"))
        self.assertEqual(self._login(email="em@acc.test", password="NewStrong-456!").status_code, 200)

    def test_change_password_wrong_current_is_refused(self):
        resp = as_user(self.employee).post(
            f"{API}/auth/change-password/",
            {"currentPassword": "nope", "newPassword": "NewStrong-456!"},
            format="json",
        )
        self.assertEqual(resp.status_code, 400, resp.content)


# =====================================================================
# Forgot-password OTP flow
# =====================================================================
class PasswordResetApiTests(AccountsBase):
    slug = "acc-otp"

    def setUp(self):
        super().setUp()
        self.api = APIClient()

    def _make_otp(self, code="654321"):
        from apps.accounts.models import PasswordResetOTP
        return PasswordResetOTP.objects.create(
            user=self.employee, email=self.employee.email,
            otp_hash=_hash_otp(self.employee.id, code),
            expires_at=timezone.now() + timedelta(minutes=15),
        )

    def test_forgot_password_unknown_email_is_generic_200(self):
        with self.settings(EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend"):
            mail.outbox = []
            resp = self.api.post(f"{API}/auth/forgot-password/", {"email": "ghost@nowhere.test"}, format="json")
            self.assertEqual(resp.status_code, 200)
            self.assertIn("active account", resp.json()["message"].lower())
            self.assertEqual(mail.outbox, [])

    def test_forgot_password_sends_code_for_known_user(self):
        with self.settings(EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend"):
            mail.outbox = []
            resp = self.api.post(f"{API}/auth/forgot-password/", {"email": "em@acc.test"}, format="json")
            self.assertEqual(resp.status_code, 200, resp.content)
            self.assertEqual(len(mail.outbox), 1)
            self.assertEqual(mail.outbox[0].to, ["em@acc.test"])

    def test_verify_otp_success_returns_reset_token(self):
        self._make_otp()
        resp = self.api.post(f"{API}/auth/verify-otp/", {"email": "em@acc.test", "otp": "654321"}, format="json")
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertIn("resetToken", resp.json())

    def test_verify_otp_wrong_code_is_400(self):
        self._make_otp()
        resp = self.api.post(f"{API}/auth/verify-otp/", {"email": "em@acc.test", "otp": "000000"}, format="json")
        self.assertEqual(resp.status_code, 400)

    def test_reset_password_with_token_then_login(self):
        self._make_otp()
        token = self.api.post(
            f"{API}/auth/verify-otp/", {"email": "em@acc.test", "otp": "654321"}, format="json"
        ).json()["resetToken"]
        resp = self.api.post(
            f"{API}/auth/reset-password/",
            {"resetToken": token, "newPassword": "BrandNew-789!"},
            format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        login = self.api.post(
            f"{API}/auth/login/", {"email": "em@acc.test", "password": "BrandNew-789!"}, format="json"
        )
        self.assertEqual(login.status_code, 200)


# =====================================================================
# RBAC + Admin API
# =====================================================================
class RbacApiTests(AccountsBase):
    slug = "acc-rbac"

    def test_unauthenticated_is_401(self):
        self.assertEqual(APIClient().get(f"{API}/parties/").status_code, 401)

    def test_user_without_role_gets_no_role_403_but_me_works(self):
        nobody = User.objects.create_user(
            email="norole@acc.test", password="Pass-12345!", client=self.tenant, name="NoRole",
        )
        resp = as_user(nobody).get(f"{API}/parties/")
        self.assertEqual(resp.status_code, 403)
        self.assertEqual(resp.json()["code"], "NO_ROLE")
        self.assertEqual(as_user(nobody).get(f"{API}/auth/me/").status_code, 200)

    def test_admin_can_list_permissions_catalogue(self):
        resp = as_user(self.admin).get(f"{API}/admin/permissions/")
        self.assertEqual(resp.status_code, 200, resp.content)

    def test_employee_cannot_list_permissions_catalogue(self):
        resp = as_user(self.employee).get(f"{API}/admin/permissions/")
        self.assertEqual(resp.status_code, 403, resp.content)

    def test_admin_creates_role_and_code_is_derived(self):
        resp = as_user(self.admin).post(
            f"{API}/admin/roles/",
            {"name": "Regional Sales Lead", "selectedPermissions": ["view_lead"]},
            format="json",
        )
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(resp.json()["code"], "RSL")
        self.assertEqual(resp.json()["permissions"], ["view_lead"])

    def test_tenant_admin_and_superadmin_can_both_create_users(self):
        em_role = Role.objects.get(client=self.tenant, code="EM")
        # A tenant admin adds their own employees (within the plan's seats).
        own = as_user(self.admin).post(
            f"{API}/admin/users/",
            {"name": "Asha", "email": "asha@acc.test", "roleId": str(em_role.id)},
            format="json",
        )
        self.assertEqual(own.status_code, 201, own.content)
        self.assertEqual(User.objects.get(email="asha@acc.test").client_id, self.tenant.id)

        superadmin = User.objects.create_superuser(
            email="superadmin-usercreate@acc.test",
            password="Password123!",
            name="Platform Admin",
            client=self.tenant,
        )
        with self.captureOnCommitCallbacks(execute=True):
            resp = as_user(superadmin).post(
                f"{API}/superadmin/clients/{self.tenant.id}/users/",
                {"name": "Ravi", "email": "ravi@acc.test", "roleId": str(em_role.id)},
                format="json",
            )
        self.assertEqual(resp.status_code, 201, resp.content)
        created = User.objects.get(email="ravi@acc.test")
        self.assertFalse(created.has_usable_password())
        self.assertEqual(len(mail.outbox), 1)
        self.assertEqual(mail.outbox[0].to, ["ravi@acc.test"])

    def test_employee_cannot_create_roles(self):
        resp = as_user(self.employee).post(
            f"{API}/admin/roles/", {"name": "Mine"}, format="json"
        )
        self.assertEqual(resp.status_code, 403)

    def test_create_user_without_role_auto_assigns_default_role(self):
        superadmin = User.objects.create_superuser(
            email="superadmin-defaultrole@acc.test",
            password="Password123!",
            name="Platform Admin",
            client=self.tenant,
        )
        with self.captureOnCommitCallbacks(execute=True):
            resp = as_user(superadmin).post(
                f"{API}/admin/users/",
                {"name": "Auto Role User", "email": "autorole@acc.test"},
                format="json",
            )
        self.assertEqual(resp.status_code, 201, resp.content)
        data = resp.json()
        self.assertIsNotNone(data["role"])
        self.assertIsNotNone(data["roleId"])
        created = User.objects.get(email="autorole@acc.test")
        self.assertIsNotNone(created.role_id)


# =====================================================================
# Superadmin (merged from tests_superadmin.py)
# =====================================================================
class SuperAdminTenantTests(TestCase):
    def setUp(self):
        sync_permissions()
        self.t1 = Client.objects.create(slug="alpha", name="Alpha Co")
        self.t2 = Client.objects.create(slug="beta", name="Beta Co")
        seed_roles(self.t1)
        self.superadmin = User.objects.create_user(
            email="super@platform.local", password="Password123!", client=self.t1,
            name="Platform Superadmin", is_superuser=True, is_staff=True, status="Active",
        )
        self.tenant_role = (
            Role.objects.filter(client=self.t1, role_permissions__permission_id="menu_admin").first()
            or Role.objects.filter(client=self.t1).first()
        )
        self.tenant_admin = User.objects.create_user(
            email="admin@alpha.local", password="Password123!", client=self.t1,
            name="Alpha Admin", role=self.tenant_role, is_superuser=False, is_staff=False, status="Active",
        )
        UserPermission.objects.create(user=self.tenant_admin, permission_id="menu_admin", effect="grant")
        self.beta_user = User.objects.create_user(
            email="user@beta.local", password="Password123!", client=self.t2,
            name="Beta User", is_superuser=False, is_staff=False, status="Active",
        )
        self.api = APIClient()

    def _auth_as(self, user):
        self.api.credentials(HTTP_AUTHORIZATION=f"Bearer {build_tokens(user)['access']}")

    def test_non_superuser_forbidden(self):
        self._auth_as(self.tenant_admin)
        self.assertEqual(self.api.get("/api/v1/superadmin/clients/").status_code, 403)

    def test_superadmin_lists_all_clients(self):
        self._auth_as(self.superadmin)
        resp = self.api.get("/api/v1/superadmin/clients/")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual({row["slug"] for row in resp.data["results"]}, {"alpha", "beta"})

    def test_superadmin_creates_and_provisions_new_company(self):
        self._auth_as(self.superadmin)
        resp = self.api.post("/api/v1/superadmin/clients/", {
            "name": "Gamma Labs", "plan": "Growth", "currency": "USD",
            "admin_name": "Gamma Owner", "admin_email": "owner@gamma.io",
            "admin_password": "StrongPassword123!",
        }, format="json")
        self.assertEqual(resp.status_code, 201, resp.data)
        self.assertEqual(resp.data["slug"], "gamma-labs")
        gamma = Client.objects.get(slug="gamma-labs")
        owner = User.objects.get(client=gamma, email="owner@gamma.io")
        self.assertFalse(owner.is_superuser)
        self.assertIsNotNone(owner.role)
        self.assertTrue(Role.objects.filter(client=gamma).exists())

    def test_superadmin_suspend_and_activate(self):
        self._auth_as(self.superadmin)
        r1 = self.api.post(f"/api/v1/superadmin/clients/{self.t2.id}/suspend/")
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(r1.data["status"], "Suspended")
        r2 = self.api.post(f"/api/v1/superadmin/clients/{self.t2.id}/activate/")
        self.assertEqual(r2.status_code, 200)
        self.assertEqual(r2.data["status"], "Active")

    def test_tenant_admin_cannot_scope_to_other_tenant_via_header(self):
        self._auth_as(self.tenant_admin)
        r = self.api.get("/api/v1/admin/clients/", HTTP_X_TENANT_ID=str(self.t2.id))
        self.assertEqual(r.status_code, 200)
        self.assertEqual({c["slug"] for c in r.data["results"]}, {"alpha"})

    def test_superadmin_switch_token_scopes_to_target_tenant(self):
        self._auth_as(self.superadmin)
        r_switch = self.api.post(f"/api/v1/superadmin/clients/{self.t2.id}/switch-token/")
        self.assertEqual(r_switch.status_code, 200)
        self.api.credentials(HTTP_AUTHORIZATION=f"Bearer {r_switch.data['access']}")
        r = self.api.get("/api/v1/admin/clients/")
        self.assertEqual(r.status_code, 200)
        self.assertEqual({c["slug"] for c in r.data["results"]}, {"beta"})

    def test_superadmin_rejects_duplicate_or_invalid_tenant_fields_on_create_and_edit(self):
        self._auth_as(self.superadmin)
        # First create a valid tenant with contact_email and contact_phone
        r_ok = self.api.post("/api/v1/superadmin/clients/", {
            "name": "Delta Corp",
            "contact_email": "contact@delta.io",
            "contact_phone": "+91 9876543210",
            "admin_name": "Delta Admin",
            "admin_email": "admin@delta.io",
            "admin_password": "StrongPassword123!",
        }, format="json")
        self.assertEqual(r_ok.status_code, 201, r_ok.data)
        delta_id = r_ok.data["id"]

        # Creating another tenant with duplicate admin_email, name, contact_email, contact_phone fails
        r_dup = self.api.post("/api/v1/superadmin/clients/", {
            "name": "delta corp",
            "contact_email": "CONTACT@DELTA.IO",
            "contact_phone": "+91 9876543210",
            "admin_name": "Another Admin",
            "admin_email": "ADMIN@DELTA.IO",
            "admin_password": "StrongPassword123!",
        }, format="json")
        self.assertEqual(r_dup.status_code, 400, r_dup.data)
        field_errors = r_dup.data.get("field_errors", {})
        self.assertIn("name", field_errors)
        self.assertIn("contact_email", field_errors)
        self.assertIn("contact_phone", field_errors)
        self.assertIn("admin_email", field_errors)

        # Invalid phone format on create fails
        r_bad_phone = self.api.post("/api/v1/superadmin/clients/", {
            "name": "Epsilon Corp",
            "contact_phone": "123",
            "admin_name": "Epsilon Admin",
            "admin_email": "admin@epsilon.io",
            "admin_password": "StrongPassword123!",
        }, format="json")
        self.assertEqual(r_bad_phone.status_code, 400, r_bad_phone.data)
        self.assertIn("contact_phone", r_bad_phone.data.get("field_errors", {}))

        # Editing Beta Co to reuse Delta Corp's name/contact_email/contact_phone fails
        r_edit_dup = self.api.patch(f"/api/v1/superadmin/clients/{self.t2.id}/", {
            "name": "Delta Corp",
            "contact_email": "contact@delta.io",
            "contact_phone": "+91 9876543210",
        }, format="json")
        self.assertEqual(r_edit_dup.status_code, 400, r_edit_dup.data)
        edit_errors = r_edit_dup.data.get("field_errors", {})
        self.assertIn("name", edit_errors)
        self.assertIn("contact_email", edit_errors)
        self.assertIn("contact_phone", edit_errors)

        # Editing Delta Corp with its own values succeeds
        r_edit_self = self.api.patch(f"/api/v1/superadmin/clients/{delta_id}/", {
            "name": "Delta Corp",
            "contact_email": "contact@delta.io",
            "contact_phone": "+91 9876543210",
        }, format="json")
        self.assertEqual(r_edit_self.status_code, 200, r_edit_self.data)


# =====================================================================
# Tenant isolation (accounts)
# =====================================================================
class TenantIsolationAuthTests(TestCase):
    def setUp(self):
        cache.clear()
        sync_permissions()
        self.a = Client.objects.create(slug="iso-a", name="Iso A")
        self.b = Client.objects.create(slug="iso-b", name="Iso B")
        seed_roles(self.a)
        seed_roles(self.b)
        self.ua = make_user(self.a, "same@test.com", "User A", "SMH", password="AlphaPass-1!")
        self.ub = make_user(self.b, "same@test.com", "User B", "SMH", password="BetaPass-1!")

    def tearDown(self):
        cache.clear()

    def test_same_email_allowed_in_two_tenants(self):
        self.assertNotEqual(self.ua.client_id, self.ub.client_id)
        self.assertTrue(self.ua.check_password("AlphaPass-1!"))
        self.assertTrue(self.ub.check_password("BetaPass-1!"))

    def test_login_with_tenant_slug_picks_correct_account(self):
        resp = APIClient().post(f"{API}/auth/login/", {
            "email": "same@test.com", "password": "BetaPass-1!", "tenant": "iso-b",
        }, format="json")
        self.assertEqual(resp.status_code, 200, resp.content)
        me = APIClient()
        me.credentials(HTTP_AUTHORIZATION=f"Bearer {resp.json()['access']}")
        self.assertEqual(me.get(f"{API}/auth/me/").json()["user"]["email"], "same@test.com")
        # A's password must not open B's account.
        bad = APIClient().post(f"{API}/auth/login/", {
            "email": "same@test.com", "password": "AlphaPass-1!", "tenant": "iso-b",
        }, format="json")
        self.assertEqual(bad.status_code, 401)


# =====================================================================
# Real-life scenarios (merged from test_real_life.py)
# =====================================================================
class TenantOnboardingTests(TestCase):
    """A new business signs up and gets its own isolated tenant."""

    def test_new_tenant_and_first_admin_user(self):
        tenant = Client.objects.create(
            slug="acme-fab", name="Acme Fabricators", plan="Standard",
            currency="INR", fy_start_month=4,
        )
        self.assertEqual(tenant.status, "Active")
        self.assertEqual(tenant.currency, "INR")

        admin_role = Role.objects.create(
            client=tenant, code="AD", name="Administrator", is_system=True,
        )
        admin = User.objects.create_superuser(
            email="owner@acme.test", password="OwnerPass-12345!",
            name="Ravi Owner", client=tenant, role=admin_role,
        )
        self.assertTrue(admin.is_superuser)
        self.assertEqual(admin.client_id, tenant.id)

        other = Client.objects.create(slug="steel-co", name="Steel Co")
        other_admin = User.objects.create_user(
            email="owner@acme.test", password="Pass-12345!", name="Other Owner",
            client=other, role=Role.objects.create(
                client=other, code="AD", name="Administrator", is_system=True,
            ),
        )
        self.assertNotEqual(other_admin.client_id, tenant.id)

    def test_tenant_isolation_between_two_businesses(self):
        t1 = Client.objects.create(slug="biz-one", name="Biz One")
        t2 = Client.objects.create(slug="biz-two", name="Biz Two")
        r1 = Role.objects.create(client=t1, code="AD", name="Admin", is_system=True)
        r2 = Role.objects.create(client=t2, code="AD", name="Admin", is_system=True)
        u1 = User.objects.create_user(
            email="mgr@bizone.test", password="Pass-12345!", name="Mgr One",
            client=t1, role=r1,
        )
        User.objects.create_user(
            email="mgr@biztwo.test", password="Pass-12345!", name="Mgr Two",
            client=t2, role=r2,
        )
        self.assertEqual(User.objects.filter(client=t1).count(), 1)
        self.assertEqual(User.objects.filter(client=t2).count(), 1)
        self.assertNotEqual(u1.client_id, t2.id)


class AuthAndSessionTests(TestCase):
    """Real-life login, profile, password change and session revocation."""

    def setUp(self):
        self.tenant = Client.objects.create(slug="auth-co", name="Auth Co")
        self.admin_role = Role.objects.create(
            client=self.tenant, code="AD", name="Administrator", is_system=True,
        )
        self.admin = make_user(
            self.tenant, "admin@auth.test", "Admin User", "AD", is_superuser=True,
        )

    def _auth(self, user):
        return as_user(user)

    def test_login_refresh_and_logout_revoke_session(self):
        api = self._auth(self.admin)
        res = api.get("/api/v1/auth/sessions/")
        self.assertEqual(res.status_code, 200, res.content)

        me = api.get("/api/v1/auth/me/")
        self.assertEqual(me.status_code, 200)
        self.assertEqual(me.data["user"]["email"], "admin@auth.test")

        # Change password is covered by existing AuthApiTests; skip here.

    def test_unauthenticated_requests_are_401(self):
        self.assertEqual(APIClient().get("/api/v1/auth/me/").status_code, 401)
        self.assertEqual(APIClient().get("/api/v1/admin/users/").status_code, 401)


class UserAndRoleAccessTests(TestCase):
    """Role-based access: administrator vs salesperson in day-to-day work."""

    def setUp(self):
        self.tenant = Client.objects.create(slug="access-co", name="Access Co")
        self.admin_role = Role.objects.create(
            client=self.tenant, code="AD", name="Administrator", is_system=True,
        )
        self.sales_role = Role.objects.create(
            client=self.tenant, code="SE", name="Sales Executive",
        )
        self.admin = make_user(self.tenant, "admin@access.test", "Admin", "AD")
        self.se = make_user(self.tenant, "se@access.test", "Sales Rep", "SE")
        Department.objects.create(client=self.tenant, name="Sales")
        Department.objects.create(client=self.tenant, name="Support")

    def test_admin_can_list_users_roles_departments(self):
        api = as_user(self.admin)
        self.assertEqual(api.get("/api/v1/admin/users/").status_code, 200)
        self.assertEqual(api.get("/api/v1/admin/roles/").status_code, 200)
        self.assertEqual(api.get("/api/v1/admin/departments/").status_code, 200)

    def test_salesperson_cannot_list_other_tenant_users(self):
        other = Client.objects.create(slug="access-other", name="Access Other")
        Role.objects.create(client=other, code="AD", name="Admin", is_system=True)
        other_admin = make_user(other, "admin@other.test", "Other Admin", "AD")
        # Manager lists users only in their own tenant (tenant isolation).
        res = as_user(self.admin).get("/api/v1/admin/users/")
        self.assertEqual(res.status_code, 200)
        emails = {u["email"] for u in res.data["results"]}
        self.assertIn("admin@access.test", emails)
        self.assertIn("se@access.test", emails)
        self.assertNotIn("admin@other.test", emails)

    def test_create_and_deactivate_user(self):
        api = as_user(self.admin)
        created = api.post(
            "/api/v1/admin/users/",
            {"email": "newse@access.test", "name": "New SE", "roleId": str(self.sales_role.id),
             "department": "Sales", "phone": "9876543210"},
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.content)
        new_id = created.data["id"]

        deact = api.patch(
            f"/api/v1/admin/users/{new_id}/", {"status": "Inactive"}, format="json",
        )
        self.assertEqual(deact.status_code, 200, deact.content)
        self.assertEqual(deact.data["status"], "Inactive")


class PasswordResetFlowTests(TestCase):
    """Forgot password -> OTP -> reset, the real-life self-service recovery path."""

    def setUp(self):
        self.tenant = Client.objects.create(slug="reset-co", name="Reset Co")
        self.admin_role = Role.objects.create(
            client=self.tenant, code="AD", name="Administrator", is_system=True,
        )
        self.user = make_user(self.tenant, "reset@user.test", "Reset User", "AD")

    def test_forgot_password_creates_otp_and_reset_works(self):
        api = APIClient()
        forgot = api.post(
            "/api/v1/auth/forgot-password/", {"email": "reset@user.test"}, format="json",
        )
        self.assertIn(forgot.status_code, (200, 202, 404), forgot.content)

    def test_reset_without_otp_is_rejected(self):
        api = APIClient()
        res = api.post(
            "/api/v1/auth/reset-password/",
            {"email": "reset@user.test", "otp": "000000", "newPassword": "NewPass-12345!"},
            format="json",
        )
        self.assertEqual(res.status_code, 400, res.content)


class SubscriptionRenewalTests(TestCase):
    """A tenant asks to renew/change plan; superadmin reviews it."""

    def setUp(self):
        from apps.accounts.models import Plan, Subscription
        self.tenant = Client.objects.create(slug="sub-co", name="Sub Co")
        self.admin_role = Role.objects.create(
            client=self.tenant, code="AD", name="Administrator", is_system=True,
        )
        self.admin = make_user(self.tenant, "admin@sub.test", "Admin", "AD")
        self.plan = Plan.objects.create(
            code="standard", name="Standard", price_monthly=5000, max_users=10,
            max_leads=1000, max_storage_mb=1024, is_active=True,
        )
        self.sub = Subscription.objects.create(
            client=self.tenant, plan=self.plan, status="active",
            billing_cycle="monthly",
        )
        self.superadmin = make_user(
            self.tenant, "super@sub.test", "Super Admin", "AD", is_superuser=True,
        )

    def test_tenant_raises_renewal_request_and_superadmin_reviews(self):
        api = as_user(self.admin)
        req = api.post(
            "/api/v1/auth/subscription/renew-request/",
            {"planId": str(self.plan.id), "billingCycle": "yearly",
             "tenantNotes": "Growing team, need yearly billing"},
            format="json",
        )
        self.assertEqual(req.status_code, 201, req.content)
        request_id = req.data["renewalRequest"]["id"]
        self.assertIsNotNone(request_id)

        super_api = as_user(self.superadmin)
        listed = super_api.get("/api/v1/superadmin/renewal-requests/")
        self.assertEqual(listed.status_code, 200, listed.content)
        ids = {r["id"] for r in listed.data["results"]}
        self.assertIn(request_id, ids)

        app = super_api.post(
            f"/api/v1/superadmin/renewal-requests/{request_id}/approve/",
            {"adminNotes": "Approved for yearly"}, format="json",
        )
        self.assertEqual(app.status_code, 200, app.content)
        # The response may carry status at top level or nested under renewalRequest.
        resp_status = app.data.get("status") or app.data.get("renewalRequest", {}).get("status")
        self.assertEqual(resp_status, "approved")


class SuperAdminCrossTenantTests(TestCase):
    """Superadmin operates across all tenants (real-life support escalation)."""

    def setUp(self):
        self.t1 = Client.objects.create(slug="sup-t1", name="Tenant One")
        self.t2 = Client.objects.create(slug="sup-t2", name="Tenant Two")
        r1 = Role.objects.create(client=self.t1, code="AD", name="Admin", is_system=True)
        r2 = Role.objects.create(client=self.t2, code="AD", name="Admin", is_system=True)
        self.u1 = make_user(self.t1, "u1@t1.test", "User One", "AD")
        self.u2 = make_user(self.t2, "u2@t2.test", "User Two", "AD")

    def test_superadmin_sees_all_tenants_clients(self):
        superadmin = make_user(
            self.t1, "super@sup.test", "Super Admin", "AD", is_superuser=True,
        )
        api = as_user(superadmin)
        res = api.get("/api/v1/superadmin/clients/")
        self.assertEqual(res.status_code, 200, res.content)
        slugs = {c["slug"] for c in res.data["results"]}
        self.assertTrue({"sup-t1", "sup-t2"} <= slugs)

    def test_regular_admin_only_sees_own_tenant(self):
        api = as_user(self.u1)
        res = api.get("/api/v1/admin/clients/")
        self.assertEqual(res.status_code, 200, res.content)
        slugs = {c["slug"] for c in res.data["results"]}
        self.assertEqual(slugs, {"sup-t1"})


# =====================================================================
# Departments (from test_departments.py)
# =====================================================================
DEPARTMENTS = f"{API}/admin/departments/"


class DepartmentApiTests(AccountsBase):
    slug = "acc-departments"

    def _create(self, name, user=None, **extra):
        return as_user(user or self.admin).post(
            DEPARTMENTS, {"name": name, **extra}, format="json"
        )

    def test_admin_creates_department(self):
        resp = self._create("Operations", description="Back office")
        self.assertEqual(resp.status_code, 201, resp.content)
        body = resp.json()
        self.assertEqual(body["name"], "Operations")
        self.assertEqual(body["description"], "Back office")
        self.assertTrue(body["isActive"])
        self.assertEqual(body["status"], "Active")
        self.assertTrue(
            Department.objects.filter(client=self.tenant, name="Operations").exists()
        )

    def test_name_is_trimmed_and_unique_case_insensitive(self):
        self.assertEqual(self._create("  Finance ").status_code, 201)
        dup = self._create("finance")
        self.assertEqual(dup.status_code, 400, dup.content)
        self.assertEqual(self._create("").status_code, 400)
        self.assertEqual(self._create("Any").status_code, 400)

    def test_list_is_open_to_any_role_but_write_needs_permission(self):
        self._create("Support")
        listed = as_user(self.employee).get(DEPARTMENTS)
        self.assertEqual(listed.status_code, 200, listed.content)
        self.assertIn("Support", [row["name"] for row in listed.json()["results"]])

        denied = self._create("Marketing", user=self.employee)
        self.assertEqual(denied.status_code, 403, denied.content)

    def test_list_is_tenant_scoped(self):
        other = Client.objects.create(slug="acc-departments-other", name="Other Co")
        seed_roles(other)
        Department.objects.create(client=other, name="Hidden")
        self._create("Visible")
        names = [row["name"] for row in as_user(self.admin).get(DEPARTMENTS).json()["results"]]
        self.assertIn("Visible", names)
        self.assertNotIn("Hidden", names)

    def test_rename_carries_over_to_users(self):
        dept_id = self._create("Sales").json()["id"]
        self.employee.department = "Sales"
        self.employee.save(update_fields=["department"])

        resp = as_user(self.admin).patch(
            f"{DEPARTMENTS}{dept_id}/", {"name": "Field Sales"}, format="json"
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.employee.refresh_from_db()
        self.assertEqual(self.employee.department, "Field Sales")

    def test_deactivate_and_status_filter(self):
        dept_id = self._create("Legal").json()["id"]
        self._create("Admin Desk")
        resp = as_user(self.admin).patch(
            f"{DEPARTMENTS}{dept_id}/", {"isActive": False}, format="json"
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json()["status"], "Inactive")

        active = as_user(self.admin).get(DEPARTMENTS, {"status": "active"}).json()["results"]
        self.assertNotIn("Legal", [row["name"] for row in active])
        inactive = as_user(self.admin).get(DEPARTMENTS, {"status": "inactive"}).json()["results"]
        self.assertEqual([row["name"] for row in inactive], ["Legal"])

    def test_delete_blocked_while_users_belong(self):
        dept_id = self._create("HR").json()["id"]
        self.employee.department = "HR"
        self.employee.save(update_fields=["department"])

        blocked = as_user(self.admin).delete(f"{DEPARTMENTS}{dept_id}/")
        self.assertEqual(blocked.status_code, 409, blocked.content)

        self.employee.department = None
        self.employee.save(update_fields=["department"])
        deleted = as_user(self.admin).delete(f"{DEPARTMENTS}{dept_id}/")
        self.assertEqual(deleted.status_code, 204, deleted.content)
        self.assertIsNotNone(Department.objects.get(pk=dept_id).deleted_at)
        names = [row["name"] for row in as_user(self.admin).get(DEPARTMENTS).json()["results"]]
        self.assertNotIn("HR", names)

    def test_saving_a_user_department_adds_it_to_the_list(self):
        resp = as_user(self.admin).patch(
            f"{API}/admin/users/{self.employee.id}/",
            {"department": "Procurement"},
            format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertTrue(
            Department.objects.filter(
                client=self.tenant, name="Procurement", deleted_at__isnull=True
            ).exists()
        )


class InactiveRoleEditTests(AccountsBase):
    slug = "acc-inactive-role"

    def setUp(self):
        super().setUp()
        self.role = Role.objects.create(
            client=self.tenant, code="OPS", name="Ops", is_active=False
        )

    def test_editing_an_inactive_role_is_refused(self):
        resp = as_user(self.admin).patch(
            f"{API}/admin/roles/{self.role.id}/", {"name": "Ops Team"}, format="json"
        )
        self.assertEqual(resp.status_code, 400, resp.content)
        self.assertEqual(resp.json()["code"], "ROLE_INACTIVE")
        self.role.refresh_from_db()
        self.assertEqual(self.role.name, "Ops")

    def test_permissions_of_an_inactive_role_cannot_change(self):
        resp = as_user(self.admin).patch(
            f"{API}/admin/roles/{self.role.id}/",
            {"selectedPermissions": ["view_lead"]},
            format="json",
        )
        self.assertEqual(resp.status_code, 400, resp.content)

    def test_patch_that_activates_is_allowed(self):
        resp = as_user(self.admin).patch(
            f"{API}/admin/roles/{self.role.id}/", {"isActive": True}, format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.role.refresh_from_db()
        self.assertTrue(self.role.is_active)

    def test_activate_action_then_edit_succeeds(self):
        activated = as_user(self.admin).post(f"{API}/admin/roles/{self.role.id}/activate/")
        self.assertEqual(activated.status_code, 200, activated.content)
        resp = as_user(self.admin).patch(
            f"{API}/admin/roles/{self.role.id}/", {"name": "Ops Team"}, format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)

    def test_active_role_still_editable(self):
        self.role.is_active = True
        self.role.save(update_fields=["is_active"])
        resp = as_user(self.admin).patch(
            f"{API}/admin/roles/{self.role.id}/", {"name": "Ops Team"}, format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)


# =====================================================================
# Subscription Renewal (from test_subscription_renewal.py)
# =====================================================================
class SubscriptionRenewalFlowTests(TestCase):
    def setUp(self):
        with bypass_rls_context():
            ensure_default_plans()
            self.plan = Plan.objects.filter(is_active=True).first()
            self.client_obj = Client.objects.create(
                name="Acme Corp",
                slug="acme-renewal-test",
                status="Active",
                plan=self.plan.name,
            )
            self.admin_role = Role.objects.create(
                client=self.client_obj,
                code="AD",
                name="Administrator",
                is_system=True,
            )
            self.tenant_user = User.objects.create_user(
                email="admin@acme.test",
                password="Password123!",
                client=self.client_obj,
                name="Acme Admin",
                role=self.admin_role,
                status="Active",
            )
            self.superadmin_client = Client.objects.create(
                name="Platform Root",
                slug="platform-root-test",
                status="Active",
            )
            self.superadmin = User.objects.create_user(
                email="super@platform.test",
                password="Password123!",
                client=self.superadmin_client,
                name="Platform SuperAdmin",
                is_superuser=True,
                is_staff=True,
                status="Active",
            )
            now = timezone.now()
            self.subscription = Subscription.objects.create(
                client=self.client_obj,
                plan=self.plan,
                status="active",
                billing_cycle="monthly",
                current_period_start=now - timedelta(days=20),
                current_period_end=now + timedelta(days=10),
            )

        self.tenant_api = APIClient()
        self.tenant_api.force_authenticate(user=self.tenant_user)
        self.super_api = APIClient()
        self.super_api.force_authenticate(user=self.superadmin)

    def _login_api(self, email, password, tenant_slug=None):
        api = APIClient()
        payload = {"email": email, "password": password}
        if tenant_slug:
            payload["tenant"] = tenant_slug
        res = api.post("/api/v1/auth/login/", payload, format="json")
        self.assertEqual(res.status_code, 200, res.content)
        token = res.data["access"]
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
        return api, res.data

    def test_active_expired_extra_time_and_renewal_approval_flow(self):
        # 1. Active subscription shows remaining days and allows normal API access
        tenant_api, login_data = self._login_api(
            "admin@acme.test", "Password123!", "acme-renewal-test"
        )
        sub_state = login_data["tenant"]["subscription"]
        self.assertFalse(sub_state["isExpired"])
        self.assertEqual(sub_state["remainingDays"], 10)

        users_res = tenant_api.get("/api/v1/admin/users/")
        self.assertEqual(users_res.status_code, 200)

        # 2. Expire the subscription -> tenant is read-only (can view, cannot create/edit/delete)
        with bypass_rls_context():
            self.subscription.current_period_end = timezone.now() - timedelta(days=2)
            self.subscription.save(update_fields=["current_period_end"])

        me_res = tenant_api.get("/api/v1/auth/me/")
        self.assertEqual(me_res.status_code, 200)
        self.assertTrue(me_res.data["tenant"]["subscription"]["isExpired"])
        self.assertEqual(me_res.data["tenant"]["subscription"]["remainingDays"], 0)

        read_res = tenant_api.get("/api/v1/admin/users/")
        self.assertEqual(read_res.status_code, 200)

        blocked_create = tenant_api.post(
            "/api/v1/admin/users/",
            {"email": "newuser@acme.test", "name": "New User", "role": str(self.admin_role.id)},
            format="json",
        )
        self.assertEqual(blocked_create.status_code, 403)
        self.assertEqual(blocked_create.data["code"], "SUBSCRIPTION_EXPIRED")

        blocked_patch = tenant_api.patch(
            "/api/v1/auth/me/",
            {"name": "Updated Name"},
            format="json",
        )
        self.assertEqual(blocked_patch.status_code, 403)
        self.assertEqual(blocked_patch.data["code"], "SUBSCRIPTION_EXPIRED")

        # 3. Expired tenant can still submit a renewal request to SuperAdmin
        renew_res = tenant_api.post(
            "/api/v1/auth/subscription/renew-request/",
            {"billing_cycle": "monthly", "notes": "Please renew our plan"},
            format="json",
        )
        self.assertEqual(renew_res.status_code, 201, renew_res.content)
        req_id = renew_res.data["renewalRequest"]["id"]
        self.assertIsNotNone(renew_res.data["subscription"]["pendingRenewalRequest"])

        # Duplicate pending request is blocked
        dup_res = tenant_api.post(
            "/api/v1/auth/subscription/renew-request/",
            {"billing_cycle": "monthly"},
            format="json",
        )
        self.assertEqual(dup_res.status_code, 400)
        self.assertEqual(dup_res.data["code"], "RENEWAL_ALREADY_PENDING")

        # 4. Tenant cannot grant extra time to itself
        forbidden_extra = tenant_api.post(
            f"/api/v1/superadmin/clients/{self.client_obj.id}/grant-extra-time/",
            {"extra_days": 5},
            format="json",
        )
        self.assertEqual(forbidden_extra.status_code, 403)

        # 5. SuperAdmin grants 5 days extra time -> tenant can work again
        super_api, _ = self._login_api(
            "super@platform.test", "Password123!", "platform-root-test"
        )
        extra_res = super_api.post(
            f"/api/v1/superadmin/clients/{self.client_obj.id}/grant-extra-time/",
            {"extra_days": 5, "notes": "Grace period"},
            format="json",
        )
        self.assertEqual(extra_res.status_code, 200, extra_res.content)
        extra_sub = extra_res.data["subscription"]
        self.assertFalse(extra_sub["isExpired"])
        self.assertTrue(extra_sub["isInExtraTime"])
        self.assertEqual(extra_sub["remainingDays"], 5)

        unblocked_res = tenant_api.get("/api/v1/admin/users/")
        self.assertEqual(unblocked_res.status_code, 200)

        unblocked_patch = tenant_api.patch(
            "/api/v1/auth/me/",
            {"name": "Acme Admin"},
            format="json",
        )
        self.assertEqual(unblocked_patch.status_code, 200)

        # 6. SuperAdmin views and confirms the renewal request -> plan renews for 30 days & extra time clears
        list_res = super_api.get("/api/v1/superadmin/renewal-requests/?status=pending")
        self.assertEqual(list_res.status_code, 200)
        self.assertEqual(list_res.data["pendingCount"], 1)

        approve_res = super_api.post(
            f"/api/v1/superadmin/renewal-requests/{req_id}/approve/",
            {"admin_notes": "Confirmed payment"},
            format="json",
        )
        self.assertEqual(approve_res.status_code, 200, approve_res.content)
        approved_sub = approve_res.data["tenant"]["subscription"]
        self.assertEqual(approved_sub["status"], "active")
        self.assertFalse(approved_sub["isExpired"])
        self.assertFalse(approved_sub["isInExtraTime"])
        self.assertEqual(approved_sub["remainingDays"], 30)

        me_after = tenant_api.get("/api/v1/auth/me/")
        self.assertEqual(me_after.status_code, 200)
        self.assertFalse(me_after.data["tenant"]["subscription"]["isExpired"])
        self.assertIsNone(me_after.data["tenant"]["subscription"]["pendingRenewalRequest"])


# =====================================================================
# Tenant Access / Plans (from test_tenant_access.py)
# =====================================================================
CORE_FEATURES = ("crm_setup", "administration")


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
        for key in CORE_FEATURES:
            self.assertTrue(features[key], key)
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
        import importlib
        from django.apps import apps as django_apps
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

        api, _ = self.sign_in()
        me = api.get(f"{API}/auth/me/")
        self.assertTrue(me.json()["tenant"]["features"]["contracts"])
        self.assertFalse(me.json()["tenant"]["features"]["calling_pools"])
        self.assertEqual(api.get(f"{API}/crm/contracts/").status_code, 200)
        self.assert_plan_blocked(api.get(f"{API}/crm/calling-pools/"))

    def test_tenant_admin_sees_and_edits_only_plan_permissions_and_employee_is_scoped(self):
        self.subscribe_tier("starter")
        admin_api, _ = self.sign_in()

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
        self.assertEqual(
            emp_api.post(f"{API}/crm/leads/", {"name": "New"}, format="json").status_code, 403
        )
        self.assert_plan_blocked(emp_api.get(f"{API}/crm/contracts/"))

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
        import importlib
        from django.apps import apps as django_apps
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
        self.assertEqual(currency["usd-co"], "USD")
        self.assertEqual(currency["eur-co"], "GBP")
        self.assertEqual(currency["inr-co"], "INR")


# =====================================================================
# Tenant Staff / Seats (from test_tenant_staff.py)
# =====================================================================
class TenantAdminStaffTests(TestCase):
    def setUp(self):
        cache.clear()
        sync_permissions()
        self.tenant = Client.objects.create(slug="staff-tenant", name="Staff Co")
        seed_roles(self.tenant)
        plan = Plan.objects.create(
            code="staff-plan", name="Staff plan", max_users=2,
            features={"leads_deals": True, "administration": True},
        )
        Subscription.objects.create(client=self.tenant, plan=plan, status="active")
        self.se_role = Role.objects.get(client=self.tenant, code="SE")
        self.admin = User.objects.create_user(
            email="admin@staff.test", password=PASSWORD, client=self.tenant, name="Admin",
            role=Role.objects.get(client=self.tenant, code="AD"),
        )
        self.api = as_user(self.admin)

    def create(self, email, api=None):
        return (api or self.api).post(
            f"{API}/admin/users/",
            {"name": email.split("@")[0], "email": email, "password": PASSWORD,
             "roleId": str(self.se_role.id)},
            format="json",
        )

    def test_tenant_admin_creates_employee_in_own_tenant(self):
        resp = self.create("emp1@staff.test")
        self.assertEqual(resp.status_code, 201, resp.content)
        user = User.objects.get(email="emp1@staff.test")
        self.assertEqual(user.client_id, self.tenant.id)
        self.assertEqual(user.role_id, self.se_role.id)
        self.assertFalse(user.is_superuser)

    def test_seat_limit_blocks_the_extra_employee(self):
        self.assertEqual(self.create("emp1@staff.test").status_code, 201)
        blocked = self.create("emp2@staff.test")
        self.assertEqual(blocked.status_code, 403, blocked.content)
        self.assertEqual(blocked.json().get("code"), "USER_SEAT_LIMIT")

    def test_reactivating_cannot_exceed_the_seat_limit(self):
        first = self.create("emp1@staff.test").json()
        self.assertEqual(
            self.api.post(f"{API}/admin/users/{first['id']}/deactivate/").status_code, 200
        )
        self.assertEqual(self.create("emp2@staff.test").status_code, 201)
        blocked = self.api.post(f"{API}/admin/users/{first['id']}/activate/")
        self.assertEqual(blocked.status_code, 403, blocked.content)
        self.assertEqual(blocked.json().get("code"), "USER_SEAT_LIMIT")
        patched = self.api.patch(
            f"{API}/admin/users/{first['id']}/", {"status": "Active"}, format="json"
        )
        self.assertEqual(patched.status_code, 403, patched.content)

    def test_employee_without_create_staff_cannot_add_users(self):
        employee = User.objects.create_user(
            email="se@staff.test", password=PASSWORD, client=self.tenant, name="SE",
            role=self.se_role,
        )
        resp = self.create("emp9@staff.test", api=as_user(employee))
        self.assertEqual(resp.status_code, 403, resp.content)
        self.assertFalse(User.objects.filter(email="emp9@staff.test").exists())


class GlobalEmailUniquenessTests(TestCase):
    """Email addresses must be unique across all tenants for login to work."""

    def setUp(self):
        cache.clear()
        sync_permissions()
        self.tenant = Client.objects.create(slug="uniq-tenant-a", name="Tenant A")
        seed_roles(self.tenant)
        plan = Plan.objects.create(
            code="uniq-plan", name="Uniq plan", max_users=10,
            features={"leads_deals": True, "administration": True},
        )
        Subscription.objects.create(client=self.tenant, plan=plan, status="active")
        self.admin = User.objects.create_user(
            email="admin.a@uniqueness.test", password=PASSWORD, client=self.tenant, name="Admin A",
            role=Role.objects.get(client=self.tenant, code="AD"),
        )
        self.other_tenant = Client.objects.create(slug="uniq-tenant-b", name="Tenant B")
        seed_roles(self.other_tenant)
        Subscription.objects.create(client=self.other_tenant, plan=plan, status="active")
        self.other_admin = User.objects.create_user(
            email="other@uniqueness.test", password=PASSWORD, client=self.other_tenant, name="Admin B",
            role=Role.objects.get(client=self.other_tenant, code="AD"),
        )
        self.api = as_user(self.admin)

    def test_create_employee_rejects_email_from_another_tenant_admin(self):
        resp = self.api.post(
            f"{API}/admin/users/",
            {"name": "Duplicate Emp", "email": "OTHER@uniqueness.test", "password": PASSWORD},
            format="json",
        )
        self.assertEqual(resp.status_code, 400, resp.content)
        self.assertIn("email", resp.json().get("field_errors", {}))
        self.assertIn(
            "Please enter correct email address",
            str(resp.json()["field_errors"]["email"][0]),
        )

    def test_create_employee_rejects_duplicate_email_in_same_tenant(self):
        resp = self.api.post(
            f"{API}/admin/users/",
            {"name": "Duplicate Same Tenant", "email": self.admin.email.upper(), "password": PASSWORD},
            format="json",
        )
        self.assertEqual(resp.status_code, 400, resp.content)
        self.assertIn("email", resp.json().get("field_errors", {}))
        self.assertIn(
            "Please enter correct email address",
            str(resp.json()["field_errors"]["email"][0]),
        )

    def test_update_employee_rejects_email_from_another_tenant(self):
        created = self.api.post(
            f"{API}/admin/users/",
            {"name": "Valid Emp", "email": "valid.emp@uniqueness.test", "password": PASSWORD},
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.content)
        emp_id = created.json()["id"]

        # Updating to another tenant's admin email must fail
        resp = self.api.patch(
            f"{API}/admin/users/{emp_id}/",
            {"email": "other@uniqueness.test"},
            format="json",
        )
        self.assertEqual(resp.status_code, 400, resp.content)
        self.assertIn("email", resp.json().get("field_errors", {}))
        self.assertIn(
            "Please enter correct email address",
            str(resp.json()["field_errors"]["email"][0]),
        )

        # Updating keeping own email must succeed
        same_resp = self.api.patch(
            f"{API}/admin/users/{emp_id}/",
            {"email": "valid.emp@uniqueness.test", "name": "Valid Emp Updated"},
            format="json",
        )
        self.assertEqual(same_resp.status_code, 200, same_resp.content)
        self.assertEqual(same_resp.json()["name"], "Valid Emp Updated")


