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
from apps.accounts.models import Client, Permission, Role, RolePermission, User, UserPermission
from apps.accounts.permission_catalogue import all_permission_ids, seed_roles, sync_permissions
from apps.accounts.views import _hash_otp

API = "/api/v1"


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


