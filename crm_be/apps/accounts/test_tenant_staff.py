"""A tenant admin adds their own employees, up to the plan's seat limit.

Run with:  python manage.py test apps.accounts.test_tenant_staff
"""
from django.core.cache import cache
from django.test import TestCase
from rest_framework.test import APIClient

from apps.accounts.authentication import build_tokens
from apps.accounts.models import Client, Plan, Role, Subscription, User
from apps.accounts.permission_catalogue import seed_roles, sync_permissions

API = "/api/v1/admin"
PASSWORD = "Pass-12345!"


def as_user(user):
    api = APIClient()
    api.credentials(HTTP_AUTHORIZATION=f"Bearer {build_tokens(user)['access']}")
    return api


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
            f"{API}/users/",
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
            self.api.post(f"{API}/users/{first['id']}/deactivate/").status_code, 200
        )
        self.assertEqual(self.create("emp2@staff.test").status_code, 201)
        blocked = self.api.post(f"{API}/users/{first['id']}/activate/")
        self.assertEqual(blocked.status_code, 403, blocked.content)
        self.assertEqual(blocked.json().get("code"), "USER_SEAT_LIMIT")
        patched = self.api.patch(
            f"{API}/users/{first['id']}/", {"status": "Active"}, format="json"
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
