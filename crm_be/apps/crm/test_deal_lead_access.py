"""A deal's viewer reads its source lead's products, files and quotations.

The deal page shows those lead sub-resources; a deal owner who does not own
the source lead used to get 404s on them. The lead itself stays private.
"""
from datetime import date

from apps.crm.models import Deal, LeadProduct, LeadQuotation, Task

from .test import API, CrmBase, as_user


class DealLeadAccessTests(CrmBase):
    slug = "crm-deal-lead-access"

    def setUp(self):
        super().setUp()
        # se1 owns the lead; se2 owns the deal opened from it.
        self.lead = self.make_lead("Shared Lead", owner=self.se1)
        self.deal = Deal.objects.create(
            client=self.tenant, deal_number="D-ACC-1", title="Shared Deal",
            lead=self.lead, owner=self.se2, created_by=self.se2,
        )
        LeadProduct.objects.create(
            client=self.tenant, lead=self.lead, product_name="Widget", price=5522, qty=2,
        )
        LeadQuotation.objects.create(
            client=self.tenant, lead=self.lead, quotation_number="Q-1", amount=100,
        )
        self.se2_api = as_user(self.se2)
        self.tc_api = as_user(self.tc1)

    def get(self, path, api):
        return api.get(f"{API}{path}")

    def test_deal_owner_reads_source_lead_sections(self):
        for section in ("products", "files", "quotations"):
            resp = self.get(f"/leads/{self.lead.id}/{section}/", self.se2_api)
            self.assertEqual(resp.status_code, 200, (section, resp.content))
        products = self.get(f"/leads/{self.lead.id}/products/", self.se2_api).json()["results"]
        self.assertEqual(len(products), 1)

    def test_deal_owner_still_cannot_open_or_edit_the_lead(self):
        self.assertEqual(self.get(f"/leads/{self.lead.id}/", self.se2_api).status_code, 404)
        self.assertEqual(self.get(f"/leads/{self.lead.id}/notes/", self.se2_api).status_code, 404)
        resp = self.se2_api.post(
            f"{API}/leads/{self.lead.id}/products/", {"name": "Sneaky"}, format="json"
        )
        self.assertEqual(resp.status_code, 404, resp.content)

    def test_unrelated_user_gets_404_on_lead_sections(self):
        resp = self.get(f"/leads/{self.lead.id}/products/", self.tc_api)
        self.assertEqual(resp.status_code, 404, resp.content)

    def test_deal_owner_task_links_deal_only_not_unseen_lead(self):
        resp = self.se2_api.post(f"{API}/tasks/", {
            "title": "Follow up", "dealId": str(self.deal.id), "leadId": str(self.lead.id),
            "assigneeId": str(self.se2.id), "dueDate": date.today().isoformat(),
        }, format="json")
        self.assertEqual(resp.status_code, 201, resp.content)
        task = Task.objects.get(pk=resp.json()["id"])
        self.assertEqual(task.deal_id, self.deal.id)
        # The lead link is dropped so the task cannot grant lead access.
        self.assertIsNone(task.lead_id)
        resp = self.get(f"/leads/{self.lead.id}/", self.se2_api)
        self.assertEqual(resp.status_code, 404, resp.content)

    def test_lead_link_without_visible_deal_is_rejected(self):
        resp = self.tc_api.post(f"{API}/tasks/", {
            "title": "Nope", "leadId": str(self.lead.id), "dealId": str(self.deal.id),
            "assigneeId": str(self.tc1.id), "dueDate": date.today().isoformat(),
        }, format="json")
        self.assertIn(resp.status_code, (400, 403), resp.content)

    def test_deal_serializer_exposes_product_and_quotation_summary(self):
        resp = self.get(f"/deals/{self.deal.id}/", self.se2_api)
        self.assertEqual(resp.status_code, 200, resp.content)
        body = resp.json()
        self.assertEqual(body["productNames"], ["Widget"])
        self.assertEqual(body["productCount"], 1)
        self.assertEqual(body["quotationCount"], 1)
