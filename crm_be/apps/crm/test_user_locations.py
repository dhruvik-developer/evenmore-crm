"""Location tracking: managers see the team, employees only themselves.

Run with:  python manage.py test apps.crm.test_user_locations
"""
from django.core.cache import cache
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.authentication import build_tokens
from apps.accounts.models import Client, Plan, Role, Subscription, User
from apps.accounts.permission_catalogue import seed_roles, sync_permissions
from apps.crm.models import UserLocation

API = "/api/v1/crm/user-locations/"


def as_user(user):
    api = APIClient()
    api.credentials(HTTP_AUTHORIZATION=f"Bearer {build_tokens(user)['access']}")
    return api


class UserLocationScopeTests(TestCase):
    def setUp(self):
        cache.clear()
        sync_permissions()
        self.tenant = Client.objects.create(slug="loc-tenant", name="Loc Co")
        seed_roles(self.tenant)
        plan = Plan.objects.create(
            code="loc-plan", name="Loc plan",
            features={"leads_deals": True, "user_locations": True},
        )
        Subscription.objects.create(client=self.tenant, plan=plan, status="active")
        self.other = Client.objects.create(slug="loc-other", name="Other Co")
        seed_roles(self.other)

        def make(client, email, code):
            return User.objects.create_user(
                email=email, password="Pass-12345!", client=client, name=email.split("@")[0],
                role=Role.objects.get(client=client, code=code),
            )

        self.admin = make(self.tenant, "admin@loc.test", "AD")
        self.sales = make(self.tenant, "sales@loc.test", "SE")
        self.caller = make(self.tenant, "caller@loc.test", "TC")
        self.outsider = make(self.other, "out@other.test", "SE")
        for user in (self.sales, self.caller):
            UserLocation.objects.create(
                client=self.tenant, user=user, latitude=18.5, longitude=73.8,
                recorded_at=timezone.now(),
            )

    def ids(self, api):
        resp = api.get(API)
        self.assertEqual(resp.status_code, 200, resp.content)
        return {row["userId"] if "userId" in row else row.get("user") for row in resp.json()["results"]}

    def test_employee_sees_only_own_location(self):
        self.assertEqual(self.ids(as_user(self.sales)), {str(self.sales.id)})

    def test_admin_sees_the_team(self):
        self.assertEqual(self.ids(as_user(self.admin)), {str(self.sales.id), str(self.caller.id)})

    def test_employee_cannot_record_someone_elses_location(self):
        resp = as_user(self.sales).post(
            API, {"userId": str(self.caller.id), "lat": 1, "lng": 2}, format="json"
        )
        self.assertEqual(resp.status_code, 403, resp.content)

    def test_employee_records_own_location(self):
        resp = as_user(self.sales).post(API, {"lat": 1, "lng": 2}, format="json")
        self.assertEqual(resp.status_code, 201, resp.content)

    def test_admin_cannot_record_a_user_from_another_tenant(self):
        resp = as_user(self.admin).post(
            API, {"userId": str(self.outsider.id), "lat": 1, "lng": 2}, format="json"
        )
        self.assertEqual(resp.status_code, 400, resp.content)
        self.assertFalse(UserLocation.objects.filter(user=self.outsider).exists())

    def test_high_precision_and_invalid_coordinates(self):
        ok = as_user(self.sales).post(
            API, {"lat": 19.07609012345678, "lng": 72.87742612345678, "accuracy": 12.3456}, format="json"
        )
        self.assertEqual(ok.status_code, 201, ok.content)
        bad = as_user(self.sales).post(
            API, {"lat": "not-a-number", "lng": 72.8}, format="json"
        )
        self.assertEqual(bad.status_code, 400, bad.content)
        oob = as_user(self.sales).post(
            API, {"lat": 120, "lng": 72.8}, format="json"
        )
        self.assertEqual(oob.status_code, 400, oob.content)

    def test_invalid_date_filter_returns_400(self):
        resp = as_user(self.admin).get(f"{API}?date=not-a-date")
        self.assertEqual(resp.status_code, 400, resp.content)

    def test_team_roster_includes_phone(self):
        self.sales.phone = "+919876543210"
        self.sales.save(update_fields=["phone"])
        resp = as_user(self.admin).get("/api/v1/crm/team-roster/")
        self.assertEqual(resp.status_code, 200, resp.content)
        members = [p for group in resp.json()["roster"].values() for p in group]
        sales_row = next(m for m in members if m["id"] == str(self.sales.id))
        self.assertEqual(sales_row["phone"], "+919876543210")
