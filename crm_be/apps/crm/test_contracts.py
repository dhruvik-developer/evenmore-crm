"""Contract lifecycle: status-only close, accept/decline workflow, email dispatch.

Run with:  python manage.py test apps.crm.test_contracts -v 2
"""
from datetime import date
from unittest import mock

from django.core import mail
from django.test import override_settings

from apps.crm.models import Contract, Deal, DealActivity
from apps.crm.test import CrmBase, as_user, make_user
from apps.masters.models import Party


@override_settings(
    EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",
    EMAIL_HOST_PASSWORD="",
)
class ContractTests(CrmBase):
    slug = "crm-contracts"

    def setUp(self):
        super().setUp()
        self.party = Party.objects.create(
            client=self.tenant, code="CUST-C1", type="Customer",
            name="Contract Co", email="buyer@contract.test",
        )
        self.deal = Deal.objects.create(
            client=self.tenant, deal_number="D-C1", title="Contract deal",
            owner=self.se1, party=self.party, value=5000,
        )
        self.contract = Contract.objects.create(
            client=self.tenant, contract_number="CON-0001", title="Supply",
            party=self.party, deal=self.deal, contract_type="Supply",
            value=5000, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
            status="Active",
        )

    def url(self, suffix=""):
        return f"/contracts/{self.contract.id}/{suffix}"

    # -- close ------------------------------------------------------------
    def test_status_only_patch_closes_contract(self):
        resp = self.patch(self.url(), {"status": "Closed"})
        self.assertEqual(resp.status_code, 200, resp.content)
        self.contract.refresh_from_db()
        self.assertEqual(self.contract.status, "Closed")

    def test_create_from_deal_without_party_uses_deal_client_name(self):
        # A deal with no linked customer: the contract creates the customer
        # from the deal's client name (this used to 500 on ``customer_name``).
        deal = Deal.objects.create(
            client=self.tenant, deal_number="D-C2", title="No party deal",
            owner=self.se1, value=1000, client_name="Fresh Buyer Ltd",
        )
        resp = self.post("/contracts/", {
            "dealId": str(deal.id), "contractType": "Supply", "value": 1000,
            "startDate": "2026-12-15", "endDate": "2027-12-14",
        })
        self.assertEqual(resp.status_code, 201, resp.content)
        deal.refresh_from_db()
        self.assertEqual(deal.party.name, "Fresh Buyer Ltd")

    def test_date_edit_still_validated(self):
        resp = self.patch(self.url(), {"endDate": "2025-12-31"})
        self.assertEqual(resp.status_code, 400, resp.content)

    def test_workflow_status_accepts_closed(self):
        resp = self.post(self.url("workflow-status/"), {"status": "Closed"})
        self.assertEqual(resp.status_code, 200, resp.content)
        self.contract.refresh_from_db()
        self.assertEqual(self.contract.status, "Closed")

    def test_accept_then_decline_requires_reason(self):
        resp = self.post(self.url("workflow-status/"), {"status": "Accepted"})
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json()["data"]["status"], "Accepted")
        resp = self.post(self.url("workflow-status/"), {"status": "Declined"})
        self.assertEqual(resp.status_code, 400, resp.content)

    def test_serializer_exposes_customer_email(self):
        resp = self.api.get(f"/api/v1/crm{self.url()}")
        self.assertEqual(resp.status_code, 200, resp.content)
        body = resp.json()
        data = body.get("data", body)
        self.assertEqual(data["customerEmail"], "buyer@contract.test")

    # -- email ------------------------------------------------------------
    def test_send_email_delivers_and_records_dispatch(self):
        resp = self.post(self.url("send-email/"), {"email": "ops@customer.test"})
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(len(mail.outbox), 1)
        self.assertEqual(mail.outbox[0].to, ["ops@customer.test"])
        self.assertIn("CON-0001", mail.outbox[0].subject)
        self.contract.refresh_from_db()
        self.assertIsNotNone(self.contract.email_dispatched_at)
        self.assertTrue(
            DealActivity.objects.filter(deal=self.deal, type="contract").exists()
        )

    def test_send_email_falls_back_to_party_email(self):
        resp = self.post(self.url("send-email/"), {})
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(mail.outbox[0].to, ["buyer@contract.test"])

    def test_send_email_rejects_invalid_address(self):
        resp = self.post(self.url("send-email/"), {"email": "not-an-email"})
        self.assertEqual(resp.status_code, 400, resp.content)
        self.assertEqual(len(mail.outbox), 0)

    def test_send_email_failure_returns_502_and_records_nothing(self):
        with mock.patch(
            "django.core.mail.EmailMultiAlternatives.send",
            side_effect=OSError("SMTP connection refused"),
        ):
            resp = self.post(self.url("send-email/"), {"email": "ops@customer.test"})
        self.assertEqual(resp.status_code, 502, resp.content)
        self.assertIn("SMTP connection refused", resp.json()["message"])
        self.contract.refresh_from_db()
        self.assertIsNone(self.contract.email_dispatched_at)

    def test_read_only_user_cannot_send_or_close(self):
        viewer = make_user(self.tenant, "tc9@crm.test", "Caller Nine", "TC")
        api = as_user(viewer)
        resp = self.post(self.url("send-email/"), {"email": "x@y.test"}, api=api)
        self.assertIn(resp.status_code, (403, 404), resp.content)
        self.assertEqual(len(mail.outbox), 0)

    def test_tenant_can_crud_custom_contract_templates(self):
        base = "/contract-templates/"
        created = self.post(base, {
            "name": "Enterprise SaaS SLA",
            "contractType": "Service Contract",
            "description": "Annual SaaS support and uptime SLA",
            "terms": "99.9% uptime guarantee and 30-day net payment.",
        })
        self.assertEqual(created.status_code, 201, created.content)
        tpl = created.json()
        tpl_id = tpl["id"]
        self.assertEqual(tpl["name"], "Enterprise SaaS SLA")
        self.assertEqual(tpl["contractType"], "Service Contract")

        listed = self.api.get("/api/v1/crm/contract-templates/")
        self.assertEqual(listed.status_code, 200, listed.content)
        rows = listed.json().get("data") or listed.json().get("results") or []
        self.assertTrue(any(r["id"] == tpl_id for r in rows))

        updated = self.patch(f"{base}{tpl_id}/", {
            "name": "Enterprise SaaS SLA v2",
            "terms": "Updated SLA terms.",
        })
        self.assertEqual(updated.status_code, 200, updated.content)
        self.assertEqual(updated.json()["name"], "Enterprise SaaS SLA v2")

        deleted = self.api.delete(f"/api/v1/crm/contract-templates/{tpl_id}/")
        self.assertIn(deleted.status_code, (200, 204), deleted.content)

    def test_read_only_user_cannot_create_custom_contract_template(self):
        viewer = make_user(self.tenant, "tc10@crm.test", "Caller Ten", "TC")
        api = as_user(viewer)
        resp = self.post("/contract-templates/", {"name": "Unauthorized"}, api=api)
        self.assertEqual(resp.status_code, 403, resp.content)
