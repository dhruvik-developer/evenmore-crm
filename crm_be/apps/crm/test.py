"""Module tests: crm (leads, stages, tasks, deals, forms, integrations).

Run with:  python manage.py test apps.crm.test -v 2

Coverage:
  * Lead CRUD + owner scoping + tenant isolation + won/lost flags
  * Stage / DealStage / Source / Industry / LostReason configuration
  * Stage automation (auto-create tasks, max_repeats cap, default time)
  * Tasks: create, complete (finish + call-again), manager visibility
  * Task allocations: assign, assignee-only status change, audit lines
  * Calling pools: round-robin rotation over lead owners
  * Deals: convert lead, won-lead creates customer party
  * Forms: only active lead forms can create leads; task forms rejected
  * Meta/integration service: name fallback, unknown provider 404
  * Approval workflow for leads/deals/tasks (merged tests_approval.py)
  * CRM setup/dashboard endpoints
"""
from datetime import datetime, time, timedelta

from django.core.cache import cache
from django.db import IntegrityError, transaction
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.authentication import build_tokens
from apps.accounts.models import Client, Role, User
from apps.accounts.permission_catalogue import seed_roles, sync_permissions
from apps.crm.models import (
    Deal, Form, FormSubmission, Lead, LeadSourceIntegration, MasterTask,
    Source, Stage, StageTask, Task, TaskAllocation,
)
from apps.masters.models import Party

API = "/api/v1/crm"


def make_user(tenant, email, name, role_code, **extra):
    return User.objects.create_user(
        email=email, password="Pass-12345!", client=tenant, name=name,
        role=Role.objects.get(client=tenant, code=role_code), **extra,
    )


def as_user(user):
    api = APIClient()
    api.credentials(HTTP_AUTHORIZATION=f"Bearer {build_tokens(user)['access']}")
    return api


class CrmBase(TestCase):
    slug = "crm-base"

    def setUp(self):
        cache.clear()
        sync_permissions()
        self.tenant = Client.objects.create(slug=self.slug, name="CRM Co")
        seed_roles(self.tenant)
        self.manager = make_user(self.tenant, "smh@crm.test", "Manager", "SMH")
        self.se1 = make_user(self.tenant, "se1@crm.test", "Sales One", "SE")
        self.se2 = make_user(self.tenant, "se2@crm.test", "Sales Two", "SE")
        self.tc1 = make_user(self.tenant, "tc1@crm.test", "Caller One", "TC")
        self.tc2 = make_user(self.tenant, "tc2@crm.test", "Caller Two", "TC")
        self.other = Client.objects.create(slug=f"{self.slug}-other", name="Other Co")
        seed_roles(self.other)
        self.other_manager = make_user(self.other, "smh@other.test", "Other Mgr", "SMH")
        self.new = Stage.objects.create(client=self.tenant, name="New Lead", sequence=1)
        self.qualified = Stage.objects.create(client=self.tenant, name="Qualified", sequence=2)
        self.won_stage = Stage.objects.create(
            client=self.tenant, name="Won", sequence=3, is_won=True
        )
        self.lost_stage = Stage.objects.create(
            client=self.tenant, name="Lost", sequence=4, is_lost=True
        )
        self.api = as_user(self.manager)

    def post(self, path, body, api=None):
        return (api or self.api).post(f"{API}{path}", body, format="json")

    def patch(self, path, body, api=None):
        return (api or self.api).patch(f"{API}{path}", body, format="json")

    def make_lead(self, name="Acme", owner=None, stage=None, **extra):
        defaults = {
            "client": self.tenant, "name": name,
            "lead_number": f"L-{Lead.objects.filter(client=self.tenant).count() + 1:04d}",
            "stage": stage or self.new, "owner": owner or self.se1,
        }
        defaults.update(extra)
        return Lead.objects.create(**defaults)


# =====================================================================
# Lead CRUD, scoping, flags
# =====================================================================
class LeadCrudTests(CrmBase):
    slug = "crm-leads"

    def test_create_lead_via_api(self):
        resp = self.post("/leads/", {"name": "Acme", "stageId": str(self.new.id)})
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertTrue(resp.json()["leadNumber"].startswith("L"))
        self.assertEqual(resp.json()["name"], "Acme")

    def test_superuser_create_lead_in_target_tenant_uses_target_series(self):
        from apps.core.numbering import allocate_number

        # Advance superadmin's own tenant series so a leak would return L00000002.
        self.assertEqual(allocate_number(self.other, "LEAD"), "L00000001")
        superadmin = make_user(
            self.other, "super@crm.test", "Super Admin", "SMH", is_superuser=True
        )
        api = as_user(superadmin)
        resp = api.post(
            f"{API}/leads/",
            {"name": "Tenant Lead", "stageId": str(self.new.id)},
            format="json",
            HTTP_X_TENANT_ID=str(self.tenant.id),
        )
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(resp.json()["leadNumber"], "L00000001")
        lead = Lead.objects.get(pk=resp.json()["id"])
        self.assertEqual(lead.client_id, self.tenant.id)

    def test_manager_sees_all_leads_sales_person_sees_own(self):
        mine = self.make_lead("Mine", owner=self.se1)
        theirs = self.make_lead("Theirs", owner=self.se2)
        mgr_ids = {r["id"] for r in self.api.get(f"{API}/leads/").json()["results"]}
        self.assertTrue({str(mine.id), str(theirs.id)} <= mgr_ids)
        se_ids = {r["id"] for r in as_user(self.se1).get(f"{API}/leads/").json()["results"]}
        self.assertIn(str(mine.id), se_ids)
        self.assertNotIn(str(theirs.id), se_ids)

    def test_sales_person_cannot_open_others_lead(self):
        theirs = self.make_lead("Theirs", owner=self.se2)
        resp = as_user(self.se1).get(f"{API}/leads/{theirs.id}/")
        self.assertEqual(resp.status_code, 404, resp.content)

    def test_tenant_isolation(self):
        mine = self.make_lead("Mine", owner=self.se1)
        other_api = as_user(self.other_manager)
        self.assertEqual(other_api.get(f"{API}/leads/{mine.id}/").status_code, 404)
        ids = {r["id"] for r in other_api.get(f"{API}/leads/").json()["results"]}
        self.assertNotIn(str(mine.id), ids)

    def test_unauthenticated_is_401(self):
        self.assertEqual(APIClient().get(f"{API}/leads/").status_code, 401)

    def test_lead_payload_carries_won_lost_flags(self):
        self.make_lead("Open", stage=self.new)
        self.make_lead("Closed", stage=self.won_stage)
        rows = self.api.get(f"{API}/leads/").json()["results"]
        by = {r["name"]: (r["isWon"], r["isLost"]) for r in rows}
        self.assertEqual(by["Open"], (False, False))
        self.assertEqual(by["Closed"], (True, False))

    def test_duplicate_lead_number_per_tenant_rejected(self):
        self.make_lead("One", lead_number="L-DUP")
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                self.make_lead("Two", lead_number="L-DUP")

    def test_same_lead_number_allowed_in_other_tenant(self):
        self.make_lead("One", lead_number="L-SAME")
        other_stage = Stage.objects.create(client=self.other, name="New", sequence=1)
        Lead.objects.create(
            client=self.other, lead_number="L-SAME", name="Two", stage=other_stage
        )
        self.assertEqual(Lead.objects.filter(lead_number="L-SAME").count(), 2)

    def test_mark_lost_moves_lead_and_deal(self):
        lead = self.make_lead("Hotel", company="Hotel Co", stage=self.qualified)
        resp = self.post("/leads/mark-lost/", {"ids": [str(lead.id)]})
        self.assertEqual(resp.status_code, 200, resp.content)
        lead.refresh_from_db()
        self.assertEqual(lead.stage_id, self.lost_stage.id)
        deal = Deal.objects.get(lead=lead)
        self.assertEqual(deal.stage, "Lost")
        self.assertIsNotNone(deal.closed_at)


# =====================================================================
# Stage / lookup configuration
# =====================================================================
class CrmConfigurationTests(CrmBase):
    slug = "crm-config"

    def test_stage_duplicate_name_rejected(self):
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                Stage.objects.create(client=self.tenant, name="New Lead", sequence=9)

    def test_create_stage_via_api(self):
        resp = self.post("/stages/", {"name": "Demo Pending", "sequence": 5})
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(resp.json()["name"], "Demo Pending")

    def test_lookup_masters_create_and_list(self):
        for path, name in (("/sources/", "Website"), ("/industries/", "Steel"), ("/lost-reasons/", "Price")):
            resp = self.post(path, {"name": name})
            self.assertEqual(resp.status_code, 201, (path, resp.content))
            listed = self.api.get(f"{API}{path}")
            self.assertEqual(listed.status_code, 200)
            self.assertIn(name, {r["name"] for r in listed.json()["results"]})

    def test_setup_and_dashboard_endpoints(self):
        self.assertEqual(self.api.get(f"{API}/setup/").status_code, 200)
        self.assertEqual(self.api.get(f"{API}/dashboard/").status_code, 200)


# =====================================================================
# Stage automation, tasks
# =====================================================================
class StageAutomationTests(CrmBase):
    slug = "crm-auto"

    def _template(self, stage, title="Intro call", **extra):
        master = MasterTask.objects.create(
            client=self.tenant, title=title, role="Tele Caller Executive"
        )
        defaults = {
            "client": self.tenant, "stage": stage, "master_task": master, "title": title,
            "assignee_role": "Tele Caller Executive", "auto_create": True,
        }
        defaults.update(extra)
        return StageTask.objects.create(**defaults)

    def test_moving_lead_generates_stage_tasks(self):
        template = self._template(self.qualified)
        lead = self.make_lead("Acme", stage=self.new)
        resp = self.patch(f"/leads/{lead.id}/", {"stageId": str(self.qualified.id)})
        self.assertEqual(resp.status_code, 200, resp.content)
        created = resp.json().get("createdTasks") or []
        self.assertEqual(len(created), 1, resp.content)
        self.assertEqual(created[0]["stageTaskId"], str(template.id))
        self.assertTrue(Task.objects.filter(lead=lead, stage_task=template).exists())

    def test_max_repeats_caps_tasks_per_lead(self):
        self._template(self.qualified, max_repeats=2)
        lead = self.make_lead("Gamma", stage=self.new)
        for _ in range(3):
            self.patch(f"/leads/{lead.id}/", {"stageId": str(self.qualified.id)})
            self.patch(f"/leads/{lead.id}/", {"stageId": str(self.new.id)})
        tasks = Task.objects.filter(lead=lead)
        self.assertLessEqual(tasks.count(), 2)

    def test_stage_task_default_time_round_trip(self):
        master = MasterTask.objects.create(
            client=self.tenant, title="Introductory Call", role="Tele Caller Executive",
            duration_days=2,
        )
        stages = Stage.objects.filter(client=self.tenant)
        self.assertTrue(stages.exists())
        first_stage = stages.order_by("sequence").first()
        resp = self.post("/stage-tasks/", {
            "stageId": str(first_stage.id), "masterTaskId": str(master.id), "defaultTime": "15:45",
        })
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(resp.json()["defaultTime"], "15:45")
        row = StageTask.objects.get(pk=resp.json()["id"])
        self.assertEqual(row.default_time.strftime("%H:%M"), "15:45")

    def test_inactive_stage_bypassed_and_skips_automation(self):
        from apps.crm import services

        self._template(self.qualified)
        self.qualified.is_active = False
        self.qualified.save(update_fields=["is_active"])

        # next_stage_after skips the inactive stage and lands on the next active one.
        next_stage = services.next_stage_after(self.tenant.id, self.new)
        self.assertIsNotNone(next_stage)
        self.assertNotEqual(next_stage.id, self.qualified.id)
        self.assertTrue(next_stage.is_active)

        # run_stage_automation creates no tasks for an inactive stage.
        lead = self.make_lead("Bypass Co", stage=self.new)
        self.assertEqual(services.run_stage_automation(lead, self.qualified), [])
        self.assertFalse(Task.objects.filter(lead=lead).exists())

        # Direct move to an inactive stage is rejected.
        resp = self.patch(f"/leads/{lead.id}/", {"stageId": str(self.qualified.id)})
        self.assertEqual(resp.status_code, 400, resp.content)

        # reopen_target bypasses an inactive reopen_stage.
        lead.reopen_stage = self.qualified
        lead.save(update_fields=["reopen_stage"])
        reopen = services.reopen_target(lead)
        self.assertIsNotNone(reopen)
        self.assertNotEqual(reopen.id, self.qualified.id)
        self.assertTrue(reopen.is_active)


class TaskTests(CrmBase):
    slug = "crm-tasks"

    def test_create_task_via_api(self):
        lead = self.make_lead("Acme")
        resp = self.post("/tasks/", {
            "title": "Call back", "leadId": str(lead.id), "assigneeId": str(self.se1.id),
        })
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(resp.json()["title"], "Call back")

    def test_task_must_have_lead_or_deal(self):
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                Task.objects.create(client=self.tenant, title="Orphan")

    def test_complete_finish_closes_task(self):
        lead = self.make_lead("Acme")
        task = Task.objects.create(
            client=self.tenant, lead=lead, title="Call", assignee=self.se1, status="Open"
        )
        resp = self.post(f"/tasks/{task.id}/complete/", {"nextAction": "finish"})
        self.assertEqual(resp.status_code, 200, resp.content)
        task.refresh_from_db()
        self.assertEqual(task.status, "Completed")

    def test_complete_call_again_spawns_follow_up(self):
        lead = self.make_lead("Acme")
        template = StageTask.objects.create(
            client=self.tenant, stage=self.new, title="Detail collection",
        )
        task = Task.objects.create(
            client=self.tenant, lead=lead, stage_task=template,
            title="Detail collection", assignee=self.se1, status="Open",
        )
        follow_at = (timezone.localdate() + timedelta(days=2)).isoformat() + "T10:00:00"
        resp = self.post(
            f"/tasks/{task.id}/complete/",
            {"nextAction": "call-again", "note": "No answer", "followUpAt": follow_at},
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        follow_up = resp.json()["followUpTask"]
        self.assertEqual(follow_up["title"], "Detail collection")
        self.assertEqual(follow_up["extra"]["attempt"], 2)

    def test_manager_sees_team_tasks(self):
        lead = self.make_lead("Acme")
        Task.objects.create(client=self.tenant, lead=lead, title="Mine", assignee=self.se1)
        Task.objects.create(client=self.tenant, lead=lead, title="Theirs", assignee=self.se2)
        resp = self.api.get(f"{API}/tasks/", {"pageSize": 100})
        self.assertEqual(resp.status_code, 200, resp.content)
        titles = {r["title"] for r in resp.json()["results"]}
        self.assertTrue({"Mine", "Theirs"} <= titles, titles)


# =====================================================================
# Task allocations
# =====================================================================
class TaskAllocationTests(CrmBase):
    slug = "crm-alloc"

    def _assign(self, **extra):
        body = {
            "title": "Market analysis", "assigneeId": str(self.se1.id),
            "priority": "High", "department": "Sales",
        }
        body.update(extra)
        resp = self.post("/task-allocations/", body)
        self.assertEqual(resp.status_code, 201, resp.content)
        return resp.json()

    def test_manager_assigns_and_audit_is_written(self):
        row = self._assign()
        self.assertEqual(row["assignee"], "Sales One")
        self.assertEqual(row["status"], "Pending")
        self.assertEqual([a["text"] for a in row["audit"]], ["Manager assigned this to Sales One"])

    def test_assignee_can_only_change_status(self):
        row = self._assign()
        se_api = as_user(self.se1)
        resp = se_api.patch(
            f"{API}/task-allocations/{row['id']}/",
            {"status": "In Progress", "note": "Started"}, format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        denied = se_api.patch(
            f"{API}/task-allocations/{row['id']}/", {"priority": "Low"}, format="json"
        )
        self.assertEqual(denied.status_code, 403, denied.content)

    def test_other_user_cannot_see_allocation(self):
        row = self._assign()
        resp = as_user(self.se2).patch(
            f"{API}/task-allocations/{row['id']}/", {"status": "Completed"}, format="json"
        )
        self.assertEqual(resp.status_code, 404, resp.content)


# =====================================================================
# Calling pools (round-robin)
# =====================================================================
class CallingPoolTests(CrmBase):
    slug = "crm-pool"

    def test_leads_rotate_round_robin(self):
        resp = self.post("/calling-pools/", {
            "name": "Inside sales", "taskTypes": ["lead"],
            "managerId": str(self.manager.id), "fallbackMode": "escalate",
            "members": [
                {"userId": str(self.tc1.id), "sequence": 1},
                {"userId": str(self.tc2.id), "sequence": 2},
            ],
        })
        self.assertEqual(resp.status_code, 201, resp.content)
        owners = []
        for i in range(3):
            created = self.post("/leads/", {"name": f"Pool Lead {i}"})
            self.assertEqual(created.status_code, 201, created.content)
            owners.append(created.json().get("ownerId"))
        self.assertEqual(owners, [str(self.tc1.id), str(self.tc2.id), str(self.tc1.id)])


# =====================================================================
# Deals + conversion
# =====================================================================
class DealConversionTests(CrmBase):
    slug = "crm-deals"

    def test_convert_creates_deal_and_second_convert_refused(self):
        lead = self.make_lead("Asha", company="Asha Works")
        resp = self.post(f"/leads/{lead.id}/convert/", {"createCustomer": False})
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertIn("deal", resp.json())
        again = self.post(f"/leads/{lead.id}/convert/", {"createCustomer": False})
        self.assertEqual(again.status_code, 409, again.content)

    def test_convert_with_customer_creates_party(self):
        lead = self.make_lead("Asha", company="Asha Works")
        resp = self.post(f"/leads/{lead.id}/convert/", {"createCustomer": True})
        self.assertEqual(resp.status_code, 201, resp.content)
        customer_id = resp.json()["customer"]["id"]
        party = Party.objects.get(pk=customer_id)
        self.assertEqual(party.type, "Customer")
        self.assertEqual(party.name, "Asha Works")
        lead.refresh_from_db()
        self.assertEqual(str(lead.party_id), customer_id)

    def test_won_lead_creates_customer(self):
        lead = self.make_lead("Ravi", company="Shah Steels", owner=self.se1)
        resp = self.patch(f"/leads/{lead.id}/", {"stageId": str(self.won_stage.id)})
        self.assertEqual(resp.status_code, 200, resp.content)
        lead.refresh_from_db()
        self.assertIsNotNone(lead.party)
        self.assertEqual(lead.party.type, "Customer")
        self.assertEqual(lead.party.name, "Shah Steels")

    def test_deal_won_moves_lead_to_won_stage(self):
        lead = self.make_lead("Asha", stage=self.qualified)
        deal = Deal.objects.create(
            client=self.tenant, deal_number="D-1", title="Deal", lead=lead, owner=self.se1, value=1000,
        )
        resp = self.patch(f"/deals/{deal.id}/", {"stage": "Won"})
        self.assertEqual(resp.status_code, 200, resp.content)
        lead.refresh_from_db()
        self.assertTrue(lead.stage.is_won)

    def test_deal_move_to_matching_stage_updates_lead_stage(self):
        lead = self.make_lead("Vikram", stage=self.new)
        deal = Deal.objects.create(
            client=self.tenant,
            deal_number="D-2",
            title="Deal 2",
            lead=lead,
            owner=self.se1,
            stage=self.new.name,
            value=2000,
        )
        resp = self.patch(f"/deals/{deal.id}/", {"stage": self.qualified.name})
        self.assertEqual(resp.status_code, 200, resp.content)
        lead.refresh_from_db()
        self.assertEqual(lead.stage_id, self.qualified.id)


# =====================================================================
# Lead forms (manual form builder)
# =====================================================================
class LeadFormTests(CrmBase):
    slug = "crm-forms"

    def setUp(self):
        super().setUp()
        self.lead_form = Form.objects.create(
            client=self.tenant, name="Lead capture", kind="lead", schema={"sections": []}
        )

    def test_only_active_lead_form_can_create_lead(self):
        ok = self.post("/leads/", {
            "name": "Tango", "stageId": str(self.new.id), "formId": str(self.lead_form.id),
        })
        self.assertEqual(ok.status_code, 201, ok.content)
        self.assertTrue(
            FormSubmission.objects.filter(form=self.lead_form, lead_id=ok.json()["id"]).exists()
        )
        off = self.patch(f"/forms/{self.lead_form.id}/", {"isActive": False})
        self.assertEqual(off.status_code, 200, off.content)
        refused = self.post("/leads/", {
            "name": "Uniform", "stageId": str(self.new.id), "formId": str(self.lead_form.id),
        })
        self.assertEqual(refused.status_code, 400, refused.content)

    def test_task_form_cannot_be_created_via_api(self):
        resp = self.post("/forms/", {"name": "Visit report", "kind": "task", "schema": {}})
        self.assertEqual(resp.status_code, 400, resp.content)


# =====================================================================
# Integrations (Meta + generic lead ingestion service)
# =====================================================================
class LeadIntegrationServiceTests(CrmBase):
    slug = "crm-integrations"

    def test_unknown_provider_webhook_is_404(self):
        self.assertEqual(APIClient().get("/webhooks/leads/tiktok/").status_code, 404)
        self.assertEqual(
            APIClient().post("/webhooks/leads/tiktok/", {}, format="json").status_code, 404
        )

    def test_create_crm_lead_uses_company_when_no_name(self):
        from apps.crm.integrations.base import NormalizedLead
        from apps.crm.integrations.services import create_crm_lead
        integ = LeadSourceIntegration.objects.create(
            client=self.tenant, provider="meta", name="Test Page",
            external_account_id="page-1", settings={},
        )
        lead = create_crm_lead(integ, NormalizedLead(
            provider="meta", external_lead_id="lead-1",
            company="Sharma Tech", phone="+919876543210",
        ))
        self.assertEqual(lead.name, "Sharma Tech")
        self.assertEqual(lead.source_provider, "meta")
        self.assertEqual(lead.external_lead_id, "lead-1")
        self.assertEqual(lead.client_id, self.tenant.id)

    def test_unauthenticated_webhooks_are_rejected_403(self):
        client = APIClient()
        for provider in ("website_lead", "indiamart", "google_form", "just_dial", "shopify_lead"):
            resp = client.post(
                f"/webhooks/leads/{provider}/",
                {"name": "Spoofed Lead", "email": "spoof@example.com"},
                format="json",
            )
            self.assertEqual(resp.status_code, 403, f"{provider} should reject unauthenticated POST")

    def test_token_scoped_website_lead_and_indiamart_push_ingest(self):
        from unittest.mock import patch
        from django.test import override_settings
        from apps.crm.integrations.crypto import decrypt_credentials, encrypt_credentials

        web_integ = LeadSourceIntegration.objects.create(
            client=self.tenant,
            provider="website_lead",
            name="Main Site",
            external_account_id="example.com",
            encrypted_credentials=encrypt_credentials({"webhook_secret": "sec-web-123"}),
            settings={"webhook_token": "tok-web-123"},
            is_active=True,
        )
        im_integ = LeadSourceIntegration.objects.create(
            client=self.tenant,
            provider="indiamart",
            name="IndiaMart",
            external_account_id="im-1",
            encrypted_credentials=encrypt_credentials({"api_key": "im-key-1"}),
            settings={"webhook_token": "tok-im-123"},
            is_active=True,
        )

        with override_settings(LEAD_WEBHOOK_ASYNC=False), patch(
            "apps.crm.integrations.services.is_integration_allowed_for_client",
            return_value=(True, ""),
        ):
            # Website lead without lead_id still ingests via deterministic hash
            r_web = APIClient().post(
                "/webhooks/leads/website_lead/?token=tok-web-123",
                {"name": "Priya Patel", "email": "priya@example.com", "phone": "9876543210"},
                format="json",
            )
            self.assertEqual(r_web.status_code, 200, r_web.content)
            self.assertEqual(r_web.json()["events"], 1)
            self.assertTrue(Lead.objects.filter(client=self.tenant, email="priya@example.com").exists())

            # IndiaMart Push RESPONSE / UNIQUE_QUERY_ID payload
            r_im = APIClient().post(
                "/webhooks/leads/indiamart/?token=tok-im-123",
                {
                    "RESPONSE": [
                        {
                            "UNIQUE_QUERY_ID": "IM-998877",
                            "SENDER_NAME": "Ravi Kumar",
                            "SENDER_EMAIL": "ravi@example.com",
                            "SENDER_MOBILE": "+919988776655",
                        }
                    ]
                },
                format="json",
            )
            self.assertEqual(r_im.status_code, 200, r_im.content)
            self.assertEqual(r_im.json()["events"], 1)
            self.assertTrue(Lead.objects.filter(client=self.tenant, external_lead_id="IM-998877").exists())

        # Credentials remain intact when decrypted
        self.assertEqual(decrypt_credentials(web_integ.encrypted_credentials)["webhook_secret"], "sec-web-123")
        self.assertEqual(decrypt_credentials(im_integ.encrypted_credentials)["api_key"], "im-key-1")

    def test_patch_integration_preserves_credentials_and_blocks_ssrf(self):
        from apps.crm.integrations.crypto import decrypt_credentials, encrypt_credentials

        integ = LeadSourceIntegration.objects.create(
            client=self.tenant,
            provider="indiamart",
            name="IndiaMart",
            external_account_id="im-2",
            encrypted_credentials=encrypt_credentials({"api_key": "keep-this-secret"}),
            settings={"webhook_token": "tok-im-2"},
            is_active=True,
        )
        # PATCH with empty credentials must NOT wipe existing api_key
        resp = self.patch(
            f"/integrations/{integ.id}/",
            {"name": "IndiaMart Renamed", "credentials": {"api_key": ""}},
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        integ.refresh_from_db()
        self.assertEqual(integ.name, "IndiaMart Renamed")
        self.assertEqual(decrypt_credentials(integ.encrypted_credentials)["api_key"], "keep-this-secret")

        # SSRF poll_url must be rejected
        ssrf_resp = self.patch(
            f"/integrations/{integ.id}/",
            {"settings": {"poll_url": "http://127.0.0.1:8000/internal"}},
        )
        self.assertEqual(ssrf_resp.status_code, 400, ssrf_resp.content)

    def test_shopify_base64_hmac_and_capi_payload_hashing(self):
        import base64
        import hashlib
        import hmac
        import json
        from unittest.mock import patch
        from django.test import override_settings
        from apps.crm.integrations.providers.meta_conversions_api import build_capi_event_payload

        LeadSourceIntegration.objects.create(
            client=self.tenant,
            provider="shopify_lead",
            name="My Shop",
            external_account_id="myshop.myshopify.com",
            is_active=True,
        )
        body_dict = {"id": 55501, "shop_domain": "myshop.myshopify.com", "email": "buyer@shop.com", "customerName": "Asha"}
        raw_body = json.dumps(body_dict).encode("utf-8")
        secret = "shopify-secret-xyz"
        sig_b64 = base64.b64encode(hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).digest()).decode("utf-8")

        with override_settings(SHOPIFY_WEBHOOK_SECRET=secret, LEAD_WEBHOOK_ASYNC=False), patch(
            "apps.crm.integrations.services.is_integration_allowed_for_client",
            return_value=(True, ""),
        ):
            resp = APIClient().post(
                "/webhooks/leads/shopify_lead/",
                data=raw_body,
                content_type="application/json",
                HTTP_X_SHOPIFY_HMAC_SHA256=sig_b64,
            )
            self.assertEqual(resp.status_code, 200, resp.content)
            self.assertTrue(Lead.objects.filter(client=self.tenant, email="buyer@shop.com").exists())

        lead = Lead.objects.get(client=self.tenant, email="buyer@shop.com")
        lead.source_provider = "meta"
        lead.external_lead_id = "123456789012345"
        capi = build_capi_event_payload(lead, "QualifiedLead", stage_id="st1")
        ev = capi["data"][0]
        self.assertEqual(ev["action_source"], "system_generated")
        self.assertEqual(ev["user_data"]["lead_id"], "123456789012345")
        self.assertEqual(
            ev["user_data"]["em"][0],
            hashlib.sha256(b"buyer@shop.com").hexdigest(),
        )

    def test_pabbly_deterministic_dedup_and_full_name_mobile(self):
        from unittest.mock import patch
        from django.test import override_settings

        LeadSourceIntegration.objects.create(
            client=self.tenant,
            provider="pabbly",
            name="Pabbly Funnel",
            external_account_id="wf-1",
            settings={"webhook_token": "tok-pabbly-1"},
            is_active=True,
        )
        payload = {"full_name": "Rohan Sharma", "mobile": "9876543210", "city": "Surat"}
        with override_settings(LEAD_WEBHOOK_ASYNC=False), patch(
            "apps.crm.integrations.services.is_integration_allowed_for_client",
            return_value=(True, ""),
        ):
            r1 = APIClient().post("/webhooks/leads/pabbly/?token=tok-pabbly-1", payload, format="json")
            self.assertEqual(r1.status_code, 200, r1.content)
            r2 = APIClient().post("/webhooks/leads/pabbly/?token=tok-pabbly-1", payload, format="json")
            self.assertEqual(r2.status_code, 200, r2.content)
        self.assertEqual(
            Lead.objects.filter(client=self.tenant, source_provider="pabbly").count(),
            1,
        )

    def test_meta_and_facebook_lead_verification_handshake(self):
        from django.test import override_settings
        from apps.crm.integrations.providers.facebook_lead import FacebookLeadSourceProvider
        from apps.crm.integrations.providers.meta import MetaLeadSourceProvider

        self.assertTrue(issubclass(FacebookLeadSourceProvider, MetaLeadSourceProvider))
        with override_settings(META_WEBHOOK_VERIFY_TOKEN="verify-xyz"):
            for provider in ("meta", "facebook_lead"):
                resp = APIClient().get(
                    f"/webhooks/leads/{provider}/?hub.mode=subscribe&hub.verify_token=verify-xyz&hub.challenge=ch_99"
                )
                self.assertEqual(resp.status_code, 200)
                self.assertEqual(resp.content.decode("utf-8"), "ch_99")

    def test_meta_capi_events_view_and_test_dispatch(self):
        from unittest.mock import MagicMock, patch
        from apps.crm.integrations.crypto import encrypt_credentials

        stage = Stage.objects.filter(client=self.tenant).first() or Stage.objects.create(
            client=self.tenant, name="Qualified", sequence=1
        )
        LeadSourceIntegration.objects.create(
            client=self.tenant,
            provider="meta_conversions_api",
            name="CAPI Pixel",
            external_account_id="pixel-123",
            encrypted_credentials=encrypt_credentials({"access_token": "tok-capi", "pixel_id": "pixel-123"}),
            settings={"stage_mappings": {str(stage.id): "QualifiedLead"}},
            is_active=True,
        )
        Lead.objects.create(
            client=self.tenant,
            lead_number="L-CAPI-1",
            name="Capi Lead",
            email="capi@example.com",
            stage=stage,
        )
        mock_resp = MagicMock()
        mock_resp.read.return_value = b'{"events_received": 1}'
        mock_resp.__enter__ = lambda s: s
        mock_resp.__exit__ = lambda s, *a: None

        with patch("urllib.request.urlopen", return_value=mock_resp):
            post_resp = self.post(
                "/integrations/capi/events/",
                {"action": "test", "event_name": "QualifiedLead"},
            )
            self.assertEqual(post_resp.status_code, 200, post_resp.content)
            self.assertEqual(post_resp.json()["status"], "processed")

            get_resp = as_user(self.manager).get("/api/v1/crm/integrations/capi/events/")
            self.assertEqual(get_resp.status_code, 200, get_resp.content)
            self.assertEqual(len(get_resp.json()["events"]), 1)


# =====================================================================
# Approval workflow (merged from tests_approval.py)
# =====================================================================
class CrmApprovalWorkflowTests(TestCase):
    def setUp(self):
        sync_permissions()
        self.tenant = Client.objects.create(slug="crm-approval", name="Approval Co")
        seed_roles(self.tenant)
        self.smh = User.objects.create_user(
            email="smh@approval.test", password="pass-12345", client=self.tenant,
            name="Manager", role=Role.objects.get(client=self.tenant, code="SMH"),
        )
        self.se = User.objects.create_user(
            email="se@approval.test", password="pass-12345", client=self.tenant,
            name="Sales Rep", role=Role.objects.get(client=self.tenant, code="SE"),
        )
        self.stage = Stage.objects.create(client=self.tenant, name="New", sequence=1)
        self.lead = Lead.objects.create(
            client=self.tenant, lead_number="L-APP-1", name="Acme Lead",
            stage=self.stage, owner=self.se,
        )
        self.deal = Deal.objects.create(
            client=self.tenant, deal_number="D-APP-1", title="Acme Deal",
            lead=self.lead, owner=self.se, value=5000,
        )
        self.task = Task.objects.create(
            client=self.tenant, title="Follow up", lead=self.lead, assignee=self.se,
        )

    def _client_for(self, user):
        return as_user(user)

    def test_role_based_approval_flow_for_lead_deal_and_task(self):
        rep_api = self._client_for(self.se)
        mgr_api = self._client_for(self.smh)
        for resource, obj in (("leads", self.lead), ("deals", self.deal), ("tasks", self.task)):
            req_resp = rep_api.post(
                f"{API}/{resource}/{obj.id}/request-approval/",
                {"note": "Please review"}, format="json",
            )
            self.assertEqual(req_resp.status_code, 200, req_resp.content)
            self.assertEqual(req_resp.json()["approvalStatus"], "Pending")
            for action_name in ("approve", "reject"):
                denied = rep_api.post(
                    f"{API}/{resource}/{obj.id}/{action_name}/",
                    {"note": "Self approve"}, format="json",
                )
                self.assertEqual(denied.status_code, 403, denied.content)
            app_resp = mgr_api.post(
                f"{API}/{resource}/{obj.id}/approve/",
                {"note": "Looks good"}, format="json",
            )
            self.assertEqual(app_resp.status_code, 200, app_resp.content)
            self.assertEqual(app_resp.json()["approvalStatus"], "Approved")
            self.assertEqual(app_resp.json()["approvalNote"], "Looks good")
            rej_resp = mgr_api.post(
                f"{API}/{resource}/{obj.id}/reject/",
                {"note": "Needs discount revision"}, format="json",
            )
            self.assertEqual(rej_resp.status_code, 200, rej_resp.content)
            self.assertEqual(rej_resp.json()["approvalStatus"], "Rejected")
            self.assertEqual(rej_resp.json()["approvalNote"], "Needs discount revision")


class CalendarAndMeetingsTests(CrmBase):
    slug = "crm-calendar"

    def test_meeting_crud_scoping_and_calendar_feed(self):
        now = timezone.now().replace(microsecond=0)
        start_at = (now + timedelta(hours=1)).isoformat()
        end_at = (now + timedelta(hours=2)).isoformat()
        today = timezone.localdate().isoformat()

        # Manager creates a meeting with se1 as attendee
        create_resp = self.post(
            "/meetings/",
            {
                "title": "Demo Call with Acme",
                "meetingType": "Video Call",
                "status": "Scheduled",
                "startAt": start_at,
                "endAt": end_at,
                "meetingLink": "https://meet.example.com/demo",
                "attendeeIds": [str(self.se1.id)],
            },
        )
        self.assertEqual(create_resp.status_code, 201, create_resp.content)
        meeting_id = create_resp.json()["id"]

        # Manager creates a lead + task due today assigned to se2
        lead = Lead.objects.create(
            client=self.tenant, name="Acme Lead", owner=self.se2, stage=self.new
        )
        Task.objects.create(
            client=self.tenant,
            lead=lead,
            title="Follow up Acme",
            assignee=self.se2,
            due_date=timezone.localdate(),
            priority="High",
        )
        # Task allocation due today assigned to se1
        TaskAllocation.objects.create(
            client=self.tenant,
            title="Prepare deck",
            assignee=self.se1,
            assigned_by=self.manager,
            deadline=now + timedelta(hours=3),
        )

        # Manager sees meeting, task, and allocation on unified calendar feed
        feed_resp = self.api.get(
            f"{API}/calendar/",
            {"start": today, "end": today, "types": "meeting,task,allocation"},
        )
        self.assertEqual(feed_resp.status_code, 200, feed_resp.content)
        kinds = {ev["kind"] for ev in feed_resp.json()["events"]}
        self.assertEqual(kinds, {"meeting", "task", "allocation"})

        # se1 (own scope) sees the meeting they attend and their allocation, not se2's task
        se1_api = as_user(self.se1)
        se1_feed = se1_api.get(
            f"{API}/calendar/",
            {"start": today, "end": today, "types": "meeting,task,allocation"},
        )
        self.assertEqual(se1_feed.status_code, 200, se1_feed.content)
        se1_kinds = {ev["kind"] for ev in se1_feed.json()["events"]}
        self.assertEqual(se1_kinds, {"meeting", "allocation"})

        # Tenant isolation: other_manager sees 0 events
        other_api = as_user(self.other_manager)
        other_feed = other_api.get(
            f"{API}/calendar/",
            {"start": today, "end": today, "types": "meeting,task,allocation"},
        )
        self.assertEqual(other_feed.status_code, 200, other_feed.content)
        self.assertEqual(other_feed.json()["events"], [])

        # Update and delete meeting
        patch_resp = self.patch(f"/meetings/{meeting_id}/", {"status": "Completed"})
        self.assertEqual(patch_resp.status_code, 200, patch_resp.content)
        self.assertEqual(patch_resp.json()["status"], "Completed")

        del_resp = self.api.delete(f"{API}/meetings/{meeting_id}/")
        self.assertEqual(del_resp.status_code, 204, del_resp.content)



