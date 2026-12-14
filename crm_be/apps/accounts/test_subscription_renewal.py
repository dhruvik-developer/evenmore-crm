from datetime import timedelta

from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import Client, Plan, PlanRenewalRequest, Role, Subscription, User
from apps.accounts.plans import ensure_default_plans
from apps.core.tenancy import bypass_rls_context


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

    def _auth_headers(self, user):
        # TenantJWTAuthentication normally sets request.client_id from JWT;
        # force_authenticate doesn't run JWT auth, so we login via /auth/login/ for full JWT flow.
        pass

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
