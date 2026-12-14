"""An external lead account belongs to exactly one tenant.

Run with:  python manage.py test apps.crm.test_integration_routing
"""
from django.core.cache import cache
from django.test import RequestFactory, TestCase
from rest_framework.test import APIClient

from apps.accounts.authentication import build_tokens
from apps.accounts.models import Client, Plan, Role, Subscription, User
from apps.accounts.permission_catalogue import seed_roles, sync_permissions
from apps.core.exceptions import Conflict
from apps.crm.integrations.base import verify_shared_secret_or_token
from apps.crm.integrations.services import ensure_account_not_claimed, resolve_integration
from apps.crm.models import LeadSourceIntegration

API = "/api/v1/crm"


def tenant(slug):
    client = Client.objects.create(slug=slug, name=slug.title())
    seed_roles(client)
    plan = Plan.objects.create(
        code=f"{slug}-plan", name=f"{slug} plan",
        features={"leads_deals": True, "webhooks": True}, allowed_integrations=["*"],
    )
    Subscription.objects.create(client=client, plan=plan, status="active")
    return client


def admin_api(client):
    user = User.objects.create_user(
        email=f"admin@{client.slug}.test", password="Pass-12345!", client=client,
        name="Admin", role=Role.objects.get(client=client, code="AD"),
    )
    api = APIClient()
    api.credentials(HTTP_AUTHORIZATION=f"Bearer {build_tokens(user)['access']}")
    return api


class IntegrationRoutingTests(TestCase):
    def setUp(self):
        cache.clear()
        sync_permissions()
        self.a = tenant("route-a")
        self.b = tenant("route-b")

    def connect(self, client, account="page-1", **extra):
        return LeadSourceIntegration.objects.create(
            client=client, provider="meta", name="Page",
            external_account_id=account, settings={}, **extra,
        )

    def test_account_owned_by_another_tenant_is_refused(self):
        self.connect(self.a)
        with self.assertRaises(Conflict):
            ensure_account_not_claimed("meta", "page-1", self.b.id)
        # Same tenant, other account, or blank account id: fine.
        ensure_account_not_claimed("meta", "page-1", self.a.id)
        ensure_account_not_claimed("meta", "page-2", self.b.id)
        ensure_account_not_claimed("meta", "", self.b.id)

    def test_tenant_api_rejects_a_claimed_account(self):
        self.connect(self.a)
        resp = admin_api(self.b).post(
            f"{API}/integrations/",
            {"provider": "meta", "name": "Stolen page", "external_account_id": "page-1"},
            format="json",
        )
        self.assertEqual(resp.status_code, 409, resp.content)
        self.assertEqual(resp.json().get("code"), "INTEGRATION_ACCOUNT_IN_USE")
        self.assertFalse(LeadSourceIntegration.objects.filter(client=self.b).exists())

    def test_tenant_api_accepts_an_unclaimed_account(self):
        resp = admin_api(self.b).post(
            f"{API}/integrations/",
            {"provider": "meta", "name": "My page", "external_account_id": "page-9"},
            format="json",
        )
        self.assertEqual(resp.status_code, 201, resp.content)

    def test_webhook_routes_to_the_single_owner(self):
        row = self.connect(self.a)
        self.assertEqual(resolve_integration("meta", "page-1"), row)

    def test_webhook_refuses_an_account_shared_by_two_tenants(self):
        # Rows written before this rule existed.
        self.connect(self.a)
        self.connect(self.b)
        self.assertIsNone(resolve_integration("meta", "page-1"))

    def test_token_matching_two_tenants_is_refused(self):
        for client in (self.a, self.b):
            LeadSourceIntegration.objects.create(
                client=client, provider="website_lead", name="Site",
                external_account_id="", settings={"webhook_token": "same-token"},
            )
        request = RequestFactory().post("/webhooks/leads/website_lead/?token=same-token")
        self.assertFalse(verify_shared_secret_or_token(request, "website_lead"))

    def test_token_routes_to_its_tenant(self):
        row = LeadSourceIntegration.objects.create(
            client=self.a, provider="website_lead", name="Site",
            external_account_id="", settings={"webhook_token": "tok-a"},
        )
        request = RequestFactory().post("/webhooks/leads/website_lead/?token=tok-a")
        self.assertTrue(verify_shared_secret_or_token(request, "website_lead"))
        self.assertEqual(request._resolved_integration, row)
