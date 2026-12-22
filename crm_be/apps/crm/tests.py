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
from datetime import date, datetime, time, timedelta

from django.core import mail
from django.core.cache import cache
from django.db import IntegrityError, transaction
from django.test import RequestFactory, TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient
from unittest import mock

from apps.accounts.authentication import build_tokens
from apps.accounts.models import Client, Permission, Plan, Role, RolePermission, Subscription, User, UserPermission
from apps.accounts.permission_catalogue import seed_roles, sync_permissions
from apps.core.exceptions import Conflict
from apps.core.models import Notification
from apps.crm.greetings import seed_default_templates, run_daily_greetings, render_template_content
from apps.crm.integrations.base import NormalizedLead, verify_shared_secret_or_token
from apps.crm.integrations.services import create_crm_lead, ensure_account_not_claimed, resolve_integration
from apps.crm.models import (
    CallingPoolConfig, Contract, ContractTemplate, Deal, DealActivity,
    Form, FormSubmission, Lead, LeadCall, LeadNote, LeadProduct,
    LeadQuotation, LeadSourceIntegration, LostReason, MasterTask,
    Source, Stage, StageTask, Task, TaskAllocation, TaskAllocationAudit,
    UserLocation,
    GreetingTemplate, GreetingLog,
)
from apps.masters.models import Party, PartyContact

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
        self.quotation = Stage.objects.create(
            client=self.tenant, name="Quotation Shared", sequence=5,
        )
        self.demo_done = Stage.objects.create(
            client=self.tenant, name="Demo Done", sequence=6,
        )
        self.negotiation = Stage.objects.create(
            client=self.tenant, name="Negotiation", sequence=7,
        )
        self.lost_reason = LostReason.objects.create(
            client=self.tenant, name="Price too high",
        )
        self.api = as_user(self.manager)

    def post(self, path, body, api=None, format="json"):
        return (api or self.api).post(f"{API}{path}", body, format=format)

    def patch(self, path, body, api=None, format="json"):
        return (api or self.api).patch(f"{API}{path}", body, format=format)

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

    def test_reopen_lost_lead_to_in_progress_then_convert(self):
        lead = self.make_lead("Factory", company="Factory Co", stage=self.qualified)
        resp = self.post("/leads/mark-lost/", {"ids": [str(lead.id)]})
        self.assertEqual(resp.status_code, 200, resp.content)

        # Non-admin cannot reopen a lost lead.
        denied_resp = self.post(f"/leads/{lead.id}/reopen/", {})
        self.assertEqual(denied_resp.status_code, 403, denied_resp.content)

        # Admin can reopen a lost lead back to In Progress, then convert to Won.
        admin_user = User.objects.create_user(
            email="reopen-admin@example.com", password="Pass-12345!", client=self.tenant,
            name="Admin", is_superuser=True,
        )
        admin_api = as_user(admin_user)
        reopen_resp = admin_api.post(f"{API}/leads/{lead.id}/reopen/", {}, format="json")
        self.assertEqual(reopen_resp.status_code, 200, reopen_resp.content)
        lead.refresh_from_db()
        self.assertFalse(lead.stage.is_lost)
        self.assertEqual(lead.stage_id, self.qualified.id)
        deal = Deal.objects.get(lead=lead)
        self.assertEqual(deal.stage, "In Progress")
        self.assertIsNone(deal.closed_at)

        convert_resp = admin_api.post(f"{API}/leads/{lead.id}/convert/", {"createCustomer": True}, format="json")
        self.assertEqual(convert_resp.status_code, 201, convert_resp.content)
        lead.refresh_from_db()
        self.assertTrue(lead.stage.is_won)
        deal.refresh_from_db()
        self.assertEqual(deal.stage, "Won")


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


# =====================================================================
# Real-life scenarios (merged from test_real_life.py)
# =====================================================================
# ---------------------------------------------------------------------------
# Lead lifecycle (real-life sales pipeline)
# ---------------------------------------------------------------------------
class LeadLifecycleTests(CrmBase):
    """A lead walks in, gets qualified, quoted, demoed, negotiated and won."""

    def test_full_lead_lifecycle_to_won_creates_customer_party(self):
        lead = self.make_lead("Asha Traders", company="Asha Traders", owner=self.se1)
        self.assertEqual(lead.stage, self.new)

        LeadNote.objects.create(
            client=self.tenant, lead=lead,
            body="Interested in MS Sheet 2mm, budget approx 2 lakhs.",
            author=self.se1,
        )
        resp = self.patch(f"/leads/{lead.id}/", {"stageId": str(self.qualified.id)}, api=as_user(self.se1))
        self.assertEqual(resp.status_code, 200, resp.content)
        lead.refresh_from_db()
        self.assertEqual(lead.stage_id, self.qualified.id)

        LeadQuotation.objects.create(
            client=self.tenant, lead=lead, quotation_number="Q-2026-001",
            customer_name="Asha Traders", amount=200000, status="Shared",
            uploaded_by=self.se1,
        )
        resp = self.patch(f"/leads/{lead.id}/", {"stageId": str(self.quotation.id)}, api=as_user(self.se1))
        self.assertEqual(resp.status_code, 200, resp.content)

        resp = self.patch(f"/leads/{lead.id}/", {"stageId": str(self.demo_done.id)}, api=as_user(self.se1))
        self.assertEqual(resp.status_code, 200, resp.content)
        resp = self.patch(f"/leads/{lead.id}/", {"stageId": str(self.negotiation.id)}, api=as_user(self.se1))
        self.assertEqual(resp.status_code, 200, resp.content)

        resp = self.patch(f"/leads/{lead.id}/", {"stageId": str(self.won_stage.id)}, api=as_user(self.se1))
        self.assertEqual(resp.status_code, 200, resp.content)
        lead.refresh_from_db()
        self.assertTrue(lead.stage.is_won)
        self.assertIsNotNone(lead.party)
        self.assertEqual(lead.party.type, "Customer")
        self.assertEqual(lead.party.name, "Asha Traders")

    def test_lost_lead_records_reason_and_deal_moves_to_lost(self):
        lead = self.make_lead("Hotel Co", company="Hotel Co", stage=self.qualified)
        deal = Deal.objects.create(
            client=self.tenant, deal_number="D-100", title="Hotel Supply",
            lead=lead, owner=self.se1, value=500000,
        )
        resp = self.post(
            "/leads/mark-lost/",
            {"ids": [str(lead.id)], "lostReasonId": str(self.lost_reason.id)},
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        lead.refresh_from_db()
        self.assertEqual(lead.stage_id, self.lost_stage.id)
        self.assertEqual(lead.lost_reason_id, self.lost_reason.id)
        deal.refresh_from_db()
        self.assertEqual(deal.stage, "Lost")
        self.assertIsNotNone(deal.closed_at)

    def test_lead_number_is_unique_per_tenant_and_series(self):
        self.make_lead("One", lead_number="L-REAL-1")
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                self.make_lead("Two", lead_number="L-REAL-1")
        other_stage = Stage.objects.create(client=self.other, name="New", sequence=1)
        Lead.objects.create(
            client=self.other, lead_number="L-REAL-1", name="Other Lead", stage=other_stage,
        )
        self.assertEqual(Lead.objects.filter(lead_number="L-REAL-1").count(), 2)


class LeadAssignmentAndOwnerScopingTests(CrmBase):
    """Salespeople see only their own leads; managers see the whole team."""

    def test_manager_sees_all_team_leads_salesperson_sees_own(self):
        mine = self.make_lead("My Lead", owner=self.se1)
        theirs = self.make_lead("Their Lead", owner=self.se2)
        mgr_ids = {r["id"] for r in self.api.get(f"{API}/leads/").json()["results"]}
        self.assertTrue({str(mine.id), str(theirs.id)} <= mgr_ids)

        se1_ids = {r["id"] for r in as_user(self.se1).get(f"{API}/leads/").json()["results"]}
        self.assertIn(str(mine.id), se1_ids)
        self.assertNotIn(str(theirs.id), se1_ids)

    def test_salesperson_cannot_open_another_salespersons_lead(self):
        theirs = self.make_lead("Secret Lead", owner=self.se2)
        resp = as_user(self.se1).get(f"/leads/{theirs.id}/")
        self.assertEqual(resp.status_code, 404, resp.content)

    def test_tenant_isolation_other_tenant_sees_nothing(self):
        mine = self.make_lead("Mine", owner=self.se1)
        other_api = as_user(self.other_manager)
        self.assertEqual(other_api.get(f"/leads/{mine.id}/").status_code, 404)
        ids = {r["id"] for r in other_api.get(f"{API}/leads/").json()["results"]}
        self.assertNotIn(str(mine.id), ids)


# ---------------------------------------------------------------------------
# Calling pool (real-life: tele-callers take inbound leads in turn)
# ---------------------------------------------------------------------------
class CallingPoolRoundRobinTests(CrmBase):
    """Three tele-callers rotate new leads; a full caller skips to the next."""

    def test_new_leads_rotate_round_robin(self):
        pool = CallingPoolConfig.objects.create(
            client=self.tenant, name="Inbound Sales", task_types=["lead"],
            manager=self.manager, fallback_mode="escalate",
        )
        CallingPoolConfig.objects.get(pk=pool.id)
        from apps.crm.models import CallingPoolMember
        CallingPoolMember.objects.create(
            pool=pool, user=self.tc1, sequence=1, is_active=True, is_available=True,
            client=self.tenant,
        )
        CallingPoolMember.objects.create(
            pool=pool, user=self.tc2, sequence=2, is_active=True, is_available=True,
            client=self.tenant,
        )
        owners = []
        for i in range(4):
            created = self.post("/leads/", {"name": f"Inbound Lead {i}"})
            self.assertEqual(created.status_code, 201, created.content)
            owners.append(created.json().get("ownerId"))
        self.assertEqual(
            owners, [str(self.tc1.id), str(self.tc2.id), str(self.tc1.id), str(self.tc2.id)],
        )


# ---------------------------------------------------------------------------
# Tasks: finish vs call-again (real-life follow-up discipline)
# ---------------------------------------------------------------------------
class TaskFollowUpTests(CrmBase):
    """A call ends with finish (closed) or call-again (follow-up scheduled)."""

    def test_finish_closes_task(self):
        lead = self.make_lead("Acme")
        task = Task.objects.create(
            client=self.tenant, lead=lead, title="Follow up call", assignee=self.se1,
            status="Open",
        )
        resp = self.post(
            f"/tasks/{task.id}/complete/", {"nextAction": "finish"},
            api=as_user(self.se1),
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        task.refresh_from_db()
        self.assertEqual(task.status, "Completed")

    def test_call_again_spawns_follow_up_with_attempt(self):
        lead = self.make_lead("Acme")
        template = StageTask.objects.create(
            client=self.tenant, stage=self.new, title="Detail collection",
            assignee_role="Tele Caller Executive",
        )
        task = Task.objects.create(
            client=self.tenant, lead=lead, stage_task=template,
            title="Detail collection", assignee=self.se1, status="Open",
        )
        follow_at = (timezone.localdate() + timedelta(days=2)).isoformat() + "T10:00:00"
        resp = self.post(
            f"/tasks/{task.id}/complete/",
            {"nextAction": "call-again", "note": "No answer, try evening",
             "followUpAt": follow_at},
            api=as_user(self.se1),
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        follow_up = resp.json()["followUpTask"]
        self.assertEqual(follow_up["title"], "Detail collection")
        self.assertEqual(follow_up["extra"]["attempt"], 2)
        self.assertTrue(Task.objects.filter(pk=follow_up["id"]).exists())


# ---------------------------------------------------------------------------
# Deals + conversion + approval (real-life discount sign-off)
# ---------------------------------------------------------------------------
class DealConversionAndApprovalTests(CrmBase):
    """Converting a won lead creates a deal and a customer party."""

    def test_convert_lead_creates_deal_and_customer(self):
        lead = self.make_lead("Asha", company="Asha Works", stage=self.won_stage)
        resp = self.post(f"/leads/{lead.id}/convert/", {"createCustomer": True})
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertIn("deal", resp.json())
        customer_id = resp.json()["customer"]["id"]
        party = Party.objects.get(pk=customer_id)
        self.assertEqual(party.type, "Customer")
        self.assertEqual(party.name, "Asha Works")
        lead.refresh_from_db()
        self.assertEqual(str(lead.party_id), customer_id)

    def test_second_conversion_of_same_lead_is_refused(self):
        lead = self.make_lead("Asha", company="Asha Works")
        self.post(f"/leads/{lead.id}/convert/", {"createCustomer": False})
        again = self.post(f"/leads/{lead.id}/convert/", {"createCustomer": False})
        self.assertEqual(again.status_code, 409, again.content)

    def test_high_value_deal_requires_manager_approval_self_approval_blocked(self):
        lead = self.make_lead("Big Corp", company="Big Corp Ltd", owner=self.se1)
        deal = Deal.objects.create(
            client=self.tenant, deal_number="D-BIG", title="Big Corp Annual Contract",
            lead=lead, owner=self.se1, value=2500000,
        )
        se_api = as_user(self.se1)
        req = se_api.post(
            f"{API}/deals/{deal.id}/request-approval/", {"note": "Needs 15% discount"},
            format="json",
        )
        self.assertEqual(req.status_code, 200, req.content)
        self.assertEqual(req.json()["approvalStatus"], "Pending")

        denied = se_api.post(
            f"{API}/deals/{deal.id}/approve/", {"note": "Self approve"}, format="json",
        )
        self.assertEqual(denied.status_code, 403, denied.content)

        mgr = as_user(self.manager)
        app = mgr.post(
            f"{API}/deals/{deal.id}/approve/", {"note": "Discount approved"}, format="json",
        )
        self.assertEqual(app.status_code, 200, app.content)
        self.assertEqual(app.json()["approvalStatus"], "Approved")

        rej = mgr.post(
            f"{API}/deals/{deal.id}/reject/", {"note": "Discount too high"}, format="json",
        )
        self.assertEqual(rej.status_code, 200, rej.content)
        self.assertEqual(rej.json()["approvalStatus"], "Rejected")


# ---------------------------------------------------------------------------
# Contract e-signature lifecycle (real-life: draft -> signed)
# ---------------------------------------------------------------------------
class ContractESignatureTests(CrmBase):
    """A contract moves from draft through client & company e-signature."""

    def test_contract_signature_lifecycle(self):
        party = Party.objects.create(
            client=self.tenant, code="CUST-CT1", type="Customer", name="Acme Traders",
        )
        template = ContractTemplate.objects.create(
            client=self.tenant, name="Supply Agreement", contract_type="Supply",
            terms="Standard supply terms.",
        )
        contract = Contract.objects.create(
            client=self.tenant, contract_number=f"CT-{timezone.localdate().strftime('%Y%m%d')}-001", title="Supply Agreement",
            party=party, template_key="supply", contract_type="Supply",
            value=500000, start_date=timezone.localdate(),
            end_date=timezone.localdate() + timedelta(days=365),
            status="Draft",
        )
        self.assertEqual(contract.status, "Draft")

        resp = self.patch(
            f"/contracts/{contract.id}/",
            {"status": "Pending", "notifyCustomer": True},
            format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)

        resp = self.patch(
            f"/contracts/{contract.id}/",
            {
                "status": "Accepted",
                "clientSignature": "data:image/png;base64,...",
                "clientSignedBy": "Asha Sharma",
                "clientSignedAt": timezone.now().isoformat(),
            },
            format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        contract.refresh_from_db()
        self.assertEqual(contract.status, "Accepted")

        resp = self.patch(
            f"/contracts/{contract.id}/",
            {
                "status": "Active",
                "companySignature": "data:image/png;base64,...",
                "companySignedBy": "Ravi Owner",
                "companySignedAt": timezone.now().isoformat(),
            },
            format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        contract.refresh_from_db()
        self.assertEqual(contract.status, "Active")

    def test_contract_end_date_must_be_after_start_date(self):
        party = Party.objects.create(
            client=self.tenant, code="CUST-CT2", type="Customer", name="Beta Co",
        )
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                Contract.objects.create(
                    client=self.tenant, contract_number="CT-BAD", title="Bad Contract",
                    party=party, start_date=timezone.localdate() + timedelta(days=10),
                    end_date=timezone.localdate(),
                )


# ---------------------------------------------------------------------------
# Lead source webhook dedup (real-life: same portal lead submitted twice)
# ---------------------------------------------------------------------------
class LeadWebhookDedupTests(CrmBase):
    """The same inbound lead from a portal must create exactly one lead."""

    def test_duplicate_portal_lead_is_deduplicated(self):
        from django.db import IntegrityError, transaction
        from apps.crm.integrations.services import create_crm_lead
        # Clean slate: remove any existing leads/integrations for this tenant
        Lead.objects.filter(client=self.tenant).delete()
        LeadSourceIntegration.objects.filter(client=self.tenant).delete()
        integ = LeadSourceIntegration.objects.create(
            client=self.tenant, provider="website_lead", name="Company Website",
            external_account_id="example-dedup", settings={"webhook_token": "tok-web"},
            is_active=True,
        )
        # First call succeeds
        lead1 = create_crm_lead(integ, NormalizedLead(
            provider="website_lead", external_lead_id="WEB-999",
            full_name="Rohan Sharma", email="rohan@example.com", phone="9876543210",
        ))
        self.assertIsNotNone(lead1.id)
        # Second call with same external_lead_id is blocked by unique constraint
        with transaction.atomic():
            with self.assertRaises(IntegrityError):
                create_crm_lead(integ, NormalizedLead(
                    provider="website_lead", external_lead_id="WEB-999",
                    full_name="Rohan Sharma", email="rohan@example.com", phone="9876543210",
                ))
        # Only one lead exists
        self.assertEqual(
            Lead.objects.filter(
                client=self.tenant, source_provider="website_lead",
                external_lead_id="WEB-999",
            ).count(),
            1,
        )


# ---------------------------------------------------------------------------
# Meetings + calendar feed (real-life: scheduled demos across roles)
# ---------------------------------------------------------------------------
class MeetingCalendarTests(CrmBase):
    """A manager schedules a demo; attendee sees it on their calendar, others don't."""

    def test_scheduled_demo_appears_on_attendee_calendar_only(self):
        now = timezone.now().replace(microsecond=0)
        start_at = (now + timedelta(hours=1)).isoformat()
        end_at = (now + timedelta(hours=2)).isoformat()
        today = timezone.localdate().isoformat()

        create_resp = self.post(
            "/meetings/",
            {
                "title": "Product Demo - Acme",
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

        lead = self.make_lead("Acme Lead", owner=self.se2, stage=self.new)
        Task.objects.create(
            client=self.tenant, lead=lead, title="Follow up Acme",
            assignee=self.se2, due_date=timezone.localdate(), priority="High",
        )

        feed = self.api.get(
            f"{API}/calendar/", {"start": today, "end": today, "types": "meeting,task"},
        )
        self.assertEqual(feed.status_code, 200, feed.content)
        kinds = {ev["kind"] for ev in feed.json()["events"]}
        self.assertIn("meeting", kinds)

        se1_feed = as_user(self.se1).get(
            f"{API}/calendar/", {"start": today, "end": today, "types": "meeting,task"},
        )
        se1_kinds = {ev["kind"] for ev in se1_feed.json()["events"]}
        self.assertIn("meeting", se1_kinds)

        other_feed = as_user(self.other_manager).get(
            f"{API}/calendar/", {"start": today, "end": today, "types": "meeting,task"},
        )
        self.assertEqual(other_feed.json()["events"], [])

        self.patch(f"{API}/meetings/{meeting_id}/", {"status": "Completed"})
        self.assertEqual(self.api.delete(f"{API}/meetings/{meeting_id}/").status_code, 204)



# =====================================================================
# Contracts (from test_contracts.py)
# =====================================================================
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

    def test_status_only_patch_closes_contract(self):
        resp = self.patch(self.url(), {"status": "Closed"})
        self.assertEqual(resp.status_code, 200, resp.content)
        self.contract.refresh_from_db()
        self.assertEqual(self.contract.status, "Closed")

    def test_create_from_deal_without_party_uses_deal_client_name(self):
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

    def test_customer_cannot_be_changed_after_contract_creation(self):
        other_party = Party.objects.create(
            client=self.tenant, code="CUST-C2", type="Customer",
            name="Other Customer Co", email="other@contract.test",
        )
        # Changing customerId is rejected
        resp = self.patch(self.url(), {"customerId": str(other_party.id)})
        self.assertEqual(resp.status_code, 400, resp.content)
        self.contract.refresh_from_db()
        self.assertEqual(self.contract.party_id, self.party.id)

        # Changing customerName is rejected
        resp = self.patch(self.url(), {"customerName": "Different Name"})
        self.assertEqual(resp.status_code, 400, resp.content)
        self.contract.refresh_from_db()
        self.assertNotEqual(self.contract.customer_name, "Different Name")

        # Updating other fields (even resending the unchanged customer) succeeds
        resp = self.patch(self.url(), {
            "customerId": str(self.party.id),
            "customerName": self.party.name,
            "description": "Updated scope",
        })
        self.assertEqual(resp.status_code, 200, resp.content)
        self.contract.refresh_from_db()
        self.assertEqual(self.contract.description, "Updated scope")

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
        resp = self.api.get(f"{API}{self.url()}")
        self.assertEqual(resp.status_code, 200, resp.content)
        body = resp.json()
        data = body.get("data", body)
        self.assertEqual(data["customerEmail"], "buyer@contract.test")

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

        listed = self.api.get(f"{API}/contract-templates/")
        self.assertEqual(listed.status_code, 200, listed.content)
        rows = listed.json().get("data") or listed.json().get("results") or []
        self.assertTrue(any(r["id"] == tpl_id for r in rows))

        updated = self.patch(f"{base}{tpl_id}/", {
            "name": "Enterprise SaaS SLA v2",
            "terms": "Updated SLA terms.",
        })
        self.assertEqual(updated.status_code, 200, updated.content)
        self.assertEqual(updated.json()["name"], "Enterprise SaaS SLA v2")

        deleted = self.api.delete(f"{API}/contract-templates/{tpl_id}/")
        self.assertIn(deleted.status_code, (200, 204), deleted.content)

    def test_read_only_user_cannot_create_custom_contract_template(self):
        viewer = make_user(self.tenant, "tc10@crm.test", "Caller Ten", "TC")
        api = as_user(viewer)
        resp = self.post("/contract-templates/", {"name": "Unauthorized"}, api=api)
        self.assertEqual(resp.status_code, 403, resp.content)


# =====================================================================
# Deal Lead Access (from test_deal_lead_access.py)
# =====================================================================
class DealLeadAccessTests(CrmBase):
    slug = "crm-deal-lead-access"

    def setUp(self):
        super().setUp()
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

    def _get(self, path, api):
        return api.get(f"{API}{path}")

    def test_deal_owner_reads_source_lead_sections(self):
        for section in ("products", "files", "quotations"):
            resp = self._get(f"/leads/{self.lead.id}/{section}/", self.se2_api)
            self.assertEqual(resp.status_code, 200, (section, resp.content))
        products = self._get(f"/leads/{self.lead.id}/products/", self.se2_api).json()["results"]
        self.assertEqual(len(products), 1)

    def test_deal_owner_still_cannot_open_or_edit_the_lead(self):
        self.assertEqual(self._get(f"/leads/{self.lead.id}/", self.se2_api).status_code, 404)
        self.assertEqual(self._get(f"/leads/{self.lead.id}/notes/", self.se2_api).status_code, 404)
        resp = self.se2_api.post(
            f"{API}/leads/{self.lead.id}/products/", {"name": "Sneaky"}, format="json"
        )
        self.assertEqual(resp.status_code, 404, resp.content)

    def test_unrelated_user_gets_404_on_lead_sections(self):
        resp = self._get(f"/leads/{self.lead.id}/products/", self.tc_api)
        self.assertEqual(resp.status_code, 404, resp.content)

    def test_deal_owner_task_links_deal_only_not_unseen_lead(self):
        resp = self.se2_api.post(f"{API}/tasks/", {
            "title": "Follow up", "dealId": str(self.deal.id), "leadId": str(self.lead.id),
            "assigneeId": str(self.se2.id), "dueDate": date.today().isoformat(),
        }, format="json")
        self.assertEqual(resp.status_code, 201, resp.content)
        task = Task.objects.get(pk=resp.json()["id"])
        self.assertEqual(task.deal_id, self.deal.id)
        self.assertIsNone(task.lead_id)
        resp = self._get(f"/leads/{self.lead.id}/", self.se2_api)
        self.assertEqual(resp.status_code, 404, resp.content)

    def test_lead_link_without_visible_deal_is_rejected(self):
        resp = self.tc_api.post(f"{API}/tasks/", {
            "title": "Nope", "leadId": str(self.lead.id), "dealId": str(self.deal.id),
            "assigneeId": str(self.tc1.id), "dueDate": date.today().isoformat(),
        }, format="json")
        self.assertIn(resp.status_code, (400, 403), resp.content)

    def test_deal_serializer_exposes_product_and_quotation_summary(self):
        resp = self._get(f"/deals/{self.deal.id}/", self.se2_api)
        self.assertEqual(resp.status_code, 200, resp.content)
        body = resp.json()
        self.assertEqual(body["productNames"], ["Widget"])
        self.assertEqual(body["productCount"], 1)
        self.assertEqual(body["quotationCount"], 1)



# =====================================================================
# Greetings (from test_greetings.py)
# =====================================================================
class GreetingTemplateTests(TestCase):
    def setUp(self):
        self.client_obj = Client.objects.create(name="Acme Corp", slug="acme")
        self.role = Role.objects.create(client=self.client_obj, name="Admin", code="AD")
        today = timezone.localdate()
        self.employee = User.objects.create_user(
            email="emp@acme.test",
            password="Password123!",
            name="Riya Verma",
            client=self.client_obj,
            role=self.role,
            department="Sales",
            date_of_birth=today.replace(year=1995),
            joined_date=today.replace(year=today.year - 2),
        )
        self.party = Party.objects.create(
            client=self.client_obj,
            code="CUST-1",
            type="Customer",
            name="Bright Traders",
            email="contact@bright.test",
        )
        self.contact = PartyContact.objects.create(
            client=self.client_obj,
            party=self.party,
            name="Karan Mehta",
            email="karan@bright.test",
            date_of_birth=today.replace(year=1990),
            is_primary=True,
        )

    def test_seed_and_render_with_escaping(self):
        created = seed_default_templates(self.client_obj.id, user=self.employee)
        self.assertGreaterEqual(len(created), 4)

        tpl = GreetingTemplate.objects.get(client=self.client_obj, name="Customer Birthday Wish")
        rendered = render_template_content(
            tpl,
            {"name": "<script>alert(1)</script>", "company_name": "Acme Corp", "sender_name": "Team"},
        )
        self.assertNotIn("<script>alert(1)</script>", rendered["body_html"])
        self.assertIn("&lt;script&gt;alert(1)&lt;/script&gt;", rendered["body_html"])

    def test_daily_greetings_delivery_and_dedupe(self):
        seed_default_templates(self.client_obj.id, user=self.employee)
        summary = run_daily_greetings(client_id=self.client_obj.id)
        self.assertEqual(summary["sent"], 3)
        self.assertEqual(summary["failed"], 0)
        self.assertEqual(len(mail.outbox), 3)
        self.assertGreaterEqual(Notification.objects.filter(recipient=self.employee).count(), 2)

        summary_repeat = run_daily_greetings(client_id=self.client_obj.id)
        self.assertEqual(summary_repeat["sent"], 0)
        self.assertEqual(summary_repeat["skipped"], 3)

    def test_api_crud_preview_and_upcoming(self):
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {build_tokens(self.employee)['access']}")

        res = api.get(f"{API}/greeting-templates/")
        self.assertEqual(res.status_code, 200)
        self.assertGreaterEqual(len(res.data["results"]), 4)

        create_res = api.post(
            f"{API}/greeting-templates/",
            {
                "name": "Diwali Special",
                "audience": "both",
                "greetingType": "festival",
                "channel": "email",
                "triggerMode": "manual",
                "subject": "Happy Diwali {{name}}!",
                "bodyHtml": "<p>Warm wishes from {{company_name}}</p>",
                "bodyText": "Warm wishes from {{company_name}}",
            },
            format="json",
        )
        self.assertEqual(create_res.status_code, 201)
        tpl_id = create_res.data["id"]

        preview_res = api.post(f"{API}/greeting-templates/{tpl_id}/preview/", {"name": "Neha"}, format="json")
        self.assertEqual(preview_res.status_code, 200)
        self.assertEqual(preview_res.data["subject"], "Happy Diwali Neha!")

        upcoming_res = api.get(f"{API}/greetings/upcoming/")
        self.assertEqual(upcoming_res.status_code, 200)
        self.assertGreaterEqual(len(upcoming_res.data["results"]), 3)

    def test_scheduled_festival_auto_daily_and_upcoming(self):
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {build_tokens(self.employee)['access']}")
        festival_date = timezone.localdate() + timedelta(days=5)

        create_res = api.post(
            f"{API}/greeting-templates/",
            {
                "name": "Diwali Auto Greeting",
                "audience": "both",
                "greetingType": "festival",
                "channel": "email",
                "triggerMode": "auto_daily",
                "scheduledDate": festival_date.isoformat(),
                "subject": "Happy Diwali, {{name}}!",
                "bodyHtml": "<p>Happy Diwali from {{company_name}}</p>",
                "bodyText": "Happy Diwali from {{company_name}}",
            },
            format="json",
        )
        self.assertEqual(create_res.status_code, 201)
        self.assertEqual(create_res.data["scheduledDate"], festival_date.isoformat())

        upcoming_res = api.get(f"{API}/greetings/upcoming/")
        self.assertEqual(upcoming_res.status_code, 200)
        self.assertTrue(
            any(
                row["recipientType"] == "template" and row["name"] == "Diwali Auto Greeting"
                for row in upcoming_res.data["results"]
            )
        )

        before_summary = run_daily_greetings(target_date=festival_date - timedelta(days=1), client_id=self.client_obj.id)
        self.assertEqual(before_summary["sent"], 0)

        on_day_summary = run_daily_greetings(target_date=festival_date, client_id=self.client_obj.id)
        self.assertEqual(on_day_summary["sent"], 2)
        self.assertEqual(on_day_summary["failed"], 0)

        repeat_summary = run_daily_greetings(target_date=festival_date, client_id=self.client_obj.id)
        self.assertEqual(repeat_summary["sent"], 0)
        self.assertEqual(repeat_summary["skipped"], 2)

        upcoming_after = api.get(f"{API}/greetings/upcoming/")
        self.assertEqual(upcoming_after.status_code, 200)
        tpl_row = next(
            row for row in upcoming_after.data["results"]
            if row["recipientType"] == "template" and row["name"] == "Diwali Auto Greeting"
        )
        self.assertTrue(tpl_row["alreadySent"])

    def test_selected_recipients_auto_forward_and_already_sent_flag(self):
        from apps.accounts.models import Role, RolePermission

        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {build_tokens(self.employee)['access']}")

        other_emp = User.objects.create_user(
            client=self.client_obj,
            name="Other Employee",
            email="other-emp@example.com",
            password="Password123!",
            status="Active",
            is_active=True,
        )
        party = Party.objects.create(
            client=self.client_obj,
            code="CUST-SEL",
            name="Selected Customer Co",
            email="custco@example.com",
            type="Customer",
            status="Active",
        )
        contact = PartyContact.objects.create(
            client=self.client_obj,
            party=party,
            name="Selected Member",
            email="member@example.com",
        )
        unselected_contact = PartyContact.objects.create(
            client=self.client_obj,
            party=party,
            name="Unselected Member",
            email="unselected@example.com",
        )

        rec_res = api.get(f"{API}/greeting-templates/recipients/")
        self.assertEqual(rec_res.status_code, 200)
        self.assertTrue(any(e["id"] == str(self.employee.id) for e in rec_res.data["employees"]))
        self.assertTrue(any(c["id"] == str(party.id) for c in rec_res.data["customers"]))
        self.assertTrue(any(m["id"] == str(contact.id) for m in rec_res.data["members"]))

        target_date = timezone.localdate() + timedelta(days=2)
        create_res = api.post(
            f"{API}/greeting-templates/",
            {
                "name": "VIP Celebration",
                "audience": "both",
                "greetingType": "custom",
                "channel": "email",
                "triggerMode": "auto_daily",
                "scheduledDate": target_date.isoformat(),
                "recipientScope": "selected",
                "targetUserIds": [str(self.employee.id)],
                "targetPartyIds": [str(party.id)],
                "targetContactIds": [str(contact.id)],
                "subject": "VIP Wish, {{name}}!",
                "bodyHtml": "<p>Cheers {{name}}</p>",
                "bodyText": "Cheers {{name}}",
            },
            format="json",
        )
        self.assertEqual(create_res.status_code, 201)
        self.assertEqual(create_res.data["recipientScope"], "selected")

        summary = run_daily_greetings(target_date=target_date, client_id=self.client_obj.id)
        self.assertEqual(summary["sent"], 3)
        self.assertEqual(summary["failed"], 0)
        sent_emails = set(
            GreetingLog.objects.filter(
                client=self.client_obj, template_id=create_res.data["id"], status="sent"
            ).values_list("recipient_email", flat=True)
        )
        self.assertEqual(sent_emails, {self.employee.email, party.email, contact.email})
        self.assertNotIn(other_emp.email, sent_emails)
        self.assertNotIn(unselected_contact.email, sent_emails)

        viewer_role = Role.objects.create(client=self.client_obj, name="Greeting Viewer", code="greeting_viewer")
        viewer = User.objects.create_user(
            client=self.client_obj,
            name="Viewer",
            email="viewer@example.com",
            password="Password123!",
            role=viewer_role,
            status="Active",
            is_active=True,
        )
        RolePermission.objects.get_or_create(role=viewer_role, permission_id="view_greetings")
        viewer_api = APIClient()
        viewer_api.credentials(HTTP_AUTHORIZATION=f"Bearer {build_tokens(viewer)['access']}")
        self.assertEqual(viewer_api.get(f"{API}/greetings/upcoming/").status_code, 200)
        denied = viewer_api.post(
            f"{API}/greeting-templates/",
            {"name": "Unauthorized", "audience": "both", "greetingType": "custom"},
            format="json",
        )
        self.assertEqual(denied.status_code, 403)

    def test_past_scheduled_date_rejected_and_today_dispatches_async(self):
        from unittest.mock import patch

        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {build_tokens(self.employee)['access']}")
        yesterday = timezone.localdate() - timedelta(days=1)
        today = timezone.localdate()

        past_res = api.post(
            f"{API}/greeting-templates/",
            {
                "name": "Past Festival",
                "audience": "both",
                "greetingType": "festival",
                "channel": "email",
                "triggerMode": "auto_daily",
                "scheduledDate": yesterday.isoformat(),
                "subject": "Past",
                "bodyHtml": "<p>Past</p>",
                "bodyText": "Past",
            },
            format="json",
        )
        self.assertEqual(past_res.status_code, 400)

        with patch("threading.Thread") as mock_thread:
            with self.captureOnCommitCallbacks(execute=True):
                today_res = api.post(
                    f"{API}/greeting-templates/",
                    {
                        "name": "Today Celebration",
                        "audience": "employee",
                        "greetingType": "festival",
                        "channel": "email",
                        "triggerMode": "auto_daily",
                        "scheduledDate": today.isoformat(),
                        "recipientScope": "selected",
                        "targetUserIds": [str(self.employee.id)],
                        "subject": "Happy Today, {{name}}!",
                        "bodyHtml": "<p>Cheers {{name}}</p>",
                        "bodyText": "Cheers {{name}}",
                    },
                    format="json",
                )
        self.assertEqual(today_res.status_code, 201)
        mock_thread.assert_called_once()
        mock_thread.return_value.start.assert_called_once()

        summary = run_daily_greetings(
            target_date=today,
            client_id=self.client_obj.id,
            template_id=today_res.data["id"],
        )
        self.assertEqual(summary["sent"], 1)
        self.assertEqual(summary["failed"], 0)



# =====================================================================
# Integration Routing (from test_integration_routing.py)
# =====================================================================
API_CRM = f"{API}"


def tenant_for_routing(slug):
    client = Client.objects.create(slug=slug, name=slug.title())
    seed_roles(client)
    plan = Plan.objects.create(
        code=f"{slug}-plan", name=f"{slug} plan",
        features={"leads_deals": True, "webhooks": True}, allowed_integrations=["*"],
    )
    Subscription.objects.create(client=client, plan=plan, status="active")
    return client


def admin_api_for(client):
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
        self.a = tenant_for_routing("route-a")
        self.b = tenant_for_routing("route-b")

    def connect(self, client, account="page-1", **extra):
        return LeadSourceIntegration.objects.create(
            client=client, provider="meta", name="Page",
            external_account_id=account, settings={}, **extra,
        )

    def test_account_owned_by_another_tenant_is_refused(self):
        self.connect(self.a)
        with self.assertRaises(Conflict):
            ensure_account_not_claimed("meta", "page-1", self.b.id)
        ensure_account_not_claimed("meta", "page-1", self.a.id)
        ensure_account_not_claimed("meta", "page-2", self.b.id)
        ensure_account_not_claimed("meta", "", self.b.id)

    def test_tenant_api_rejects_a_claimed_account(self):
        self.connect(self.a)
        resp = admin_api_for(self.b).post(
            f"{API_CRM}/integrations/",
            {"provider": "meta", "name": "Stolen page", "external_account_id": "page-1"},
            format="json",
        )
        self.assertEqual(resp.status_code, 409, resp.content)
        self.assertEqual(resp.json().get("code"), "INTEGRATION_ACCOUNT_IN_USE")
        self.assertFalse(LeadSourceIntegration.objects.filter(client=self.b).exists())

    def test_tenant_api_accepts_an_unclaimed_account(self):
        resp = admin_api_for(self.b).post(
            f"{API_CRM}/integrations/",
            {"provider": "meta", "name": "My page", "external_account_id": "page-9"},
            format="json",
        )
        self.assertEqual(resp.status_code, 201, resp.content)

    def test_webhook_routes_to_the_single_owner(self):
        row = self.connect(self.a)
        self.assertEqual(resolve_integration("meta", "page-1"), row)

    def test_webhook_refuses_an_account_shared_by_two_tenants(self):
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



# =====================================================================
# Lead Permissions (from test_lead_permissions.py)
# =====================================================================
class LeadPermissionBase(CrmBase):
    slug = "crm-lead-perms"

    def setUp(self):
        super().setUp()
        self.admin = make_user(self.tenant, "admin@crm.test", "Admin", "AD")
        self.sales = as_user(self.se1)

    def deny(self, user, code):
        UserPermission.objects.create(
            user=user, permission=Permission.objects.get(pk=code), effect="deny"
        )

    def task_on(self, lead, user):
        return Task.objects.create(
            client=self.tenant, task_number=f"T-{Task.objects.count() + 1}",
            title="Call", lead=lead, assignee=user, created_by=self.manager,
        )

    def complete(self, task, api, **body):
        return self.post(
            f"/tasks/{task.id}/complete/", {"nextAction": "move-next-stage", **body}, api=api
        )

    def assertStage(self, lead, stage):
        lead.refresh_from_db()
        self.assertEqual(lead.stage.name, stage.name)


class OtherPeoplesLeadsTests(LeadPermissionBase):
    slug = "crm-others-leads"

    def setUp(self):
        super().setUp()
        self.theirs = self.make_lead("Theirs", owner=self.se2)

    def test_bulk_assign_does_not_take_it(self):
        for user in (self.se1, self.tc1):
            resp = self.post(
                "/leads/bulk-assign/",
                {"leadIds": [str(self.theirs.id)], "assigneeId": str(user.id)}, api=as_user(user),
            )
            self.assertEqual(resp.status_code, 403, resp.content)
            self.theirs.refresh_from_db()
            self.assertEqual(self.theirs.owner_id, self.se2.id)

    def test_manager_still_bulk_assigns(self):
        resp = self.post(
            "/leads/bulk-assign/",
            {"leadIds": [str(self.theirs.id)], "assigneeId": str(self.se1.id)},
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.theirs.refresh_from_db()
        self.assertEqual(self.theirs.owner_id, self.se1.id)

    def test_mark_lost_does_not_close_it_or_show_it(self):
        resp = self.post("/leads/mark-lost/", {"ids": [str(self.theirs.id)]}, api=self.sales)
        self.assertEqual(resp.status_code, 404, resp.content)
        self.assertNotIn("Theirs", resp.content.decode())
        self.assertStage(self.theirs, self.new)

    def test_mark_lost_skips_it_among_own_leads(self):
        mine = self.make_lead("Mine", owner=self.se1)
        resp = self.post(
            "/leads/mark-lost/", {"ids": [str(mine.id), str(self.theirs.id)]}, api=self.sales
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertStage(mine, self.lost_stage)
        self.assertStage(self.theirs, self.new)

    def test_task_on_it_is_refused(self):
        resp = self.post(
            "/tasks/",
            {"title": "x", "leadId": str(self.theirs.id), "assigneeId": str(self.se1.id)},
            api=self.sales,
        )
        self.assertEqual(resp.status_code, 400, resp.content)
        self.assertEqual(self.sales.get(f"{API}/leads/{self.theirs.id}/").status_code, 404)

    def test_own_task_cannot_be_moved_onto_it(self):
        task = self.task_on(self.make_lead("Mine", owner=self.se1), self.se1)
        resp = self.patch(f"/tasks/{task.id}/", {"leadId": str(self.theirs.id)}, api=self.sales)
        self.assertEqual(resp.status_code, 400, resp.content)
        self.assertEqual(self.sales.get(f"{API}/leads/{self.theirs.id}/").status_code, 404)

    def test_task_added_through_own_deal_cannot_name_it(self):
        deal = Deal.objects.create(
            client=self.tenant, deal_number="D-1", title="Mine", owner=self.se1, stage="Draft"
        )
        resp = self.post(
            f"/deals/{deal.id}/tasks/",
            {"title": "x", "leadId": str(self.theirs.id), "assigneeId": str(self.se1.id)},
            api=self.sales,
        )
        self.assertEqual(resp.status_code, 400, resp.content)

    def test_deal_on_it_is_refused(self):
        resp = self.post(
            "/deals/", {"title": "x", "leadId": str(self.theirs.id)}, api=self.sales
        )
        self.assertEqual(resp.status_code, 400, resp.content)

    def test_task_on_its_deal_is_refused(self):
        deal = Deal.objects.create(
            client=self.tenant, deal_number="D-2", title="Theirs", owner=self.se2,
            lead=self.theirs, stage="Draft",
        )
        resp = self.post(
            "/tasks/",
            {"title": "x", "dealId": str(deal.id), "assigneeId": str(self.se1.id)},
            api=self.sales,
        )
        self.assertEqual(resp.status_code, 400, resp.content)
        self.assertEqual(self.sales.get(f"{API}/deals/{deal.id}/").status_code, 404)

    def test_own_lead_and_assigned_task_still_work(self):
        mine = self.make_lead("Mine", owner=self.se1)
        resp = self.post(
            "/tasks/",
            {"title": "x", "leadId": str(mine.id), "assigneeId": str(self.se1.id)}, api=self.sales,
        )
        self.assertEqual(resp.status_code, 201, resp.content)
        task = self.task_on(self.theirs, self.se1)
        resp = self.patch(
            f"/tasks/{task.id}/", {"leadId": str(self.theirs.id), "status": "In Progress"},
            api=self.sales,
        )
        self.assertEqual(resp.status_code, 200, resp.content)


class MoveLeadPermissionTests(LeadPermissionBase):
    slug = "crm-move-lead"

    def setUp(self):
        super().setUp()
        self.lead = self.make_lead("Mine", owner=self.se1)
        self.deny(self.se1, "move_lead")
        self.sales = as_user(self.se1)

    def test_refused_edit_saves_nothing(self):
        resp = self.patch(
            f"/leads/{self.lead.id}/",
            {"stageId": str(self.qualified.id), "city": "Surat"}, api=self.sales,
        )
        self.assertEqual(resp.status_code, 403, resp.content)
        self.assertStage(self.lead, self.new)
        self.assertNotEqual(self.lead.city, "Surat")

    def test_edit_without_a_move_is_fine(self):
        resp = self.patch(
            f"/leads/{self.lead.id}/",
            {"stageId": str(self.new.id), "city": "Surat"}, api=self.sales,
        )
        self.assertEqual(resp.status_code, 200, resp.content)

    def test_task_completion_does_not_move_it_or_complete(self):
        task = self.task_on(self.lead, self.se1)
        resp = self.complete(task, self.sales)
        self.assertEqual(resp.status_code, 403, resp.content)
        self.assertStage(self.lead, self.new)
        task.refresh_from_db()
        self.assertEqual(task.status, "Open")

    def test_task_can_still_be_finished(self):
        task = self.task_on(self.lead, self.se1)
        resp = self.complete(task, self.sales, nextAction="finish")
        self.assertEqual(resp.status_code, 200, resp.content)

    def test_mark_lost_is_refused(self):
        resp = self.post("/leads/mark-lost/", {"ids": [str(self.lead.id)]}, api=self.sales)
        self.assertEqual(resp.status_code, 403, resp.content)
        self.assertStage(self.lead, self.new)


class ReopenAndOwnerTests(LeadPermissionBase):
    slug = "crm-reopen-owner"

    def setUp(self):
        super().setUp()
        self.lead = self.make_lead("Mine", owner=self.se1)

    def lose(self):
        resp = self.post("/leads/mark-lost/", {"ids": [str(self.lead.id)]}, api=self.sales)
        self.assertEqual(resp.status_code, 200, resp.content)

    def test_task_cannot_reopen(self):
        task = self.task_on(self.lead, self.se1)
        self.lose()
        resp = self.complete(task, self.sales, targetStageId=str(self.new.id))
        self.assertEqual(resp.status_code, 403, resp.content)
        self.assertStage(self.lead, self.lost_stage)

    def test_deal_cannot_reopen(self):
        self.lose()
        deal = Deal.objects.create(
            client=self.tenant, deal_number="D-9", title="Second", owner=self.se1,
            lead=self.lead, stage="Draft",
        )
        resp = self.patch(f"/deals/{deal.id}/", {"stage": "New Lead"}, api=self.sales)
        self.assertEqual(resp.status_code, 403, resp.content)
        self.assertStage(self.lead, self.lost_stage)
        deal.refresh_from_db()
        self.assertEqual(deal.stage, "Draft")

    def test_admin_reopens_through_a_task(self):
        task = self.task_on(self.lead, self.admin)
        self.lose()
        resp = self.complete(task, as_user(self.admin), targetStageId=str(self.new.id))
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertStage(self.lead, self.new)

    def test_sales_person_cannot_change_owner(self):
        for owner in (str(self.se2.id), None):
            resp = self.patch(f"/leads/{self.lead.id}/", {"ownerId": owner}, api=self.sales)
            self.assertEqual(resp.status_code, 403, resp.content)
            self.lead.refresh_from_db()
            self.assertEqual(self.lead.owner_id, self.se1.id)

    def test_unchanged_owner_is_accepted(self):
        resp = self.patch(
            f"/leads/{self.lead.id}/",
            {"ownerId": str(self.se1.id), "city": "Surat"}, api=self.sales,
        )
        self.assertEqual(resp.status_code, 200, resp.content)

    def test_manager_changes_owner(self):
        resp = self.patch(f"/leads/{self.lead.id}/", {"ownerId": str(self.se2.id)})
        self.assertEqual(resp.status_code, 200, resp.content)
        self.lead.refresh_from_db()
        self.assertEqual(self.lead.owner_id, self.se2.id)


class DealFollowsLeadTests(LeadPermissionBase):
    slug = "crm-deal-follows"

    def move(self, stage):
        lead = self.make_lead("Mine", owner=self.se1, company="Mine Co")
        Deal.objects.create(
            client=self.tenant, deal_number="D-5", title="Mine", owner=self.se1,
            lead=lead, stage="Draft",
        )
        resp = self.complete(
            self.task_on(lead, self.se1), self.sales, targetStageId=str(stage.id)
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        return lead

    def test_won_and_lost(self):
        for stage in (self.won_stage, self.lost_stage):
            Deal.objects.all().delete()
            lead = self.move(stage)
            deal = Deal.objects.get(lead=lead)
            self.assertEqual(deal.stage, stage.name)
            self.assertIsNotNone(deal.closed_at)

    def test_open_stage_moves_the_deal_to_lead_stage(self):
        lead = self.move(self.qualified)
        # Lead "Qualified" maps to deal stage "In Progress"
        self.assertEqual(Deal.objects.get(lead=lead).stage, "In Progress")

    def test_reopening_from_a_task_reopens_the_deal(self):
        lead = self.move(self.lost_stage)
        resp = self.complete(
            self.task_on(lead, self.admin), as_user(self.admin), targetStageId=str(self.new.id)
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        # Lead "New Lead" maps to deal stage "Draft"
        self.assertEqual(Deal.objects.get(lead=lead).stage, "Draft")
        self.assertStage(Lead.objects.get(pk=lead.pk), self.new)



# =====================================================================
# Task Visibility (from test_task_visibility.py)
# =====================================================================
class TaskVisibilityTests(CrmBase):
    slug = "crm-task-vis"

    def setUp(self):
        super().setUp()
        self.lead = self.make_lead("Vis Lead", owner=self.se1)
        self.deal = Deal.objects.create(
            client=self.tenant,
            deal_number="D-VIS-1",
            title="Vis Deal",
            lead=self.lead,
            owner=self.se1,
            created_by=self.se1,
        )
        today = date.today()
        self.mine = Task.objects.create(
            client=self.tenant,
            task_number="TSK-VIS-1",
            title="VisTask Mine",
            lead=self.lead,
            deal=self.deal,
            assignee=self.se1,
            created_by=self.manager,
            due_date=today,
        )
        self.unassigned = Task.objects.create(
            client=self.tenant,
            task_number="TSK-VIS-2",
            title="VisTask Unassigned",
            lead=self.lead,
            deal=self.deal,
            assignee=None,
            created_by=self.se1,
            due_date=today,
        )
        self.others = Task.objects.create(
            client=self.tenant,
            task_number="TSK-VIS-3",
            title="VisTask Others",
            lead=self.lead,
            deal=self.deal,
            assignee=self.se2,
            created_by=self.se1,
            due_date=today,
        )
        TaskAllocationAudit.objects.create(
            client=self.tenant,
            lead=self.lead,
            task=self.mine,
            action="assign",
            text="Assigned mine",
            new_assignee=self.se1,
            actor=self.manager,
        )
        TaskAllocationAudit.objects.create(
            client=self.tenant,
            lead=self.lead,
            task=self.others,
            action="assign",
            text="Assigned others",
            new_assignee=self.se2,
            actor=self.manager,
        )
        self.sales_api = as_user(self.se1)

    def _get(self, path, api=None):
        return (api or self.api).get(f"{API}{path}")

    def test_task_list_shows_only_assigned_for_sales_user(self):
        resp = self._get("/tasks/", api=self.sales_api)
        self.assertEqual(resp.status_code, 200, resp.content)
        ids = {row["id"] for row in resp.json()["results"]}
        self.assertEqual(ids, {str(self.mine.id)})

        mgr_resp = self._get("/tasks/")
        self.assertEqual(mgr_resp.status_code, 200, mgr_resp.content)
        mgr_ids = {row["id"] for row in mgr_resp.json()["results"]}
        self.assertEqual(mgr_ids, {str(self.mine.id), str(self.unassigned.id), str(self.others.id)})

    def test_lead_timeline_shows_only_assigned_tasks(self):
        resp = self._get(f"/leads/{self.lead.id}/timeline/", api=self.sales_api)
        self.assertEqual(resp.status_code, 200, resp.content)
        task_ids = {row["id"] for row in resp.json()["results"] if row["type"] == "task"}
        self.assertEqual(task_ids, {str(self.mine.id)})

        mgr_resp = self._get(f"/leads/{self.lead.id}/timeline/")
        self.assertEqual(mgr_resp.status_code, 200, mgr_resp.content)
        mgr_task_ids = {row["id"] for row in mgr_resp.json()["results"] if row["type"] == "task"}
        self.assertEqual(mgr_task_ids, {str(self.mine.id), str(self.unassigned.id), str(self.others.id)})

    def test_lead_assignment_history_shows_only_assigned_tasks(self):
        resp = self._get(f"/leads/{self.lead.id}/assignment-history/", api=self.sales_api)
        self.assertEqual(resp.status_code, 200, resp.content)
        texts = {row["text"] for row in resp.json()["results"]}
        self.assertIn("Assigned mine", texts)
        self.assertNotIn("Assigned others", texts)

    def test_deal_tasks_shows_only_assigned_tasks(self):
        resp = self._get(f"/deals/{self.deal.id}/tasks/", api=self.sales_api)
        self.assertEqual(resp.status_code, 200, resp.content)
        ids = {row["id"] for row in resp.json()["results"]}
        self.assertEqual(ids, {str(self.mine.id)})

        mgr_resp = self._get(f"/deals/{self.deal.id}/tasks/")
        self.assertEqual(mgr_resp.status_code, 200, mgr_resp.content)
        mgr_ids = {row["id"] for row in mgr_resp.json()["results"]}
        self.assertEqual(mgr_ids, {str(self.mine.id), str(self.unassigned.id), str(self.others.id)})

    def test_calendar_feed_shows_only_assigned_tasks(self):
        resp = self._get("/calendar/?types=task", api=self.sales_api)
        self.assertEqual(resp.status_code, 200, resp.content)
        record_ids = {row["recordId"] for row in resp.json()["events"]}
        self.assertEqual(record_ids, {str(self.mine.id)})

    def test_dashboard_open_tasks_counts_only_assigned_for_sales_user(self):
        resp = self._get("/dashboard/", api=self.sales_api)
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json()["kpis"]["openTasks"], 1)

        mgr_resp = self._get("/dashboard/")
        self.assertEqual(mgr_resp.status_code, 200, mgr_resp.content)
        self.assertEqual(mgr_resp.json()["kpis"]["openTasks"], 3)

    def test_global_search_shows_only_assigned_tasks(self):
        from apps.core.search import _tasks as search_tasks
        sales_rows = search_tasks(self.tenant.id, "VisTask", 20, set(), self.se1)
        self.assertEqual({r["id"] for r in sales_rows}, {str(self.mine.id)})

        mgr_rows = search_tasks(self.tenant.id, "VisTask", 20, set(), self.manager)
        self.assertEqual(
            {r["id"] for r in mgr_rows},
            {str(self.mine.id), str(self.unassigned.id), str(self.others.id)},
        )


# =====================================================================
# User Locations (from test_user_locations.py)
# =====================================================================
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
        resp = api.get(f"{API}/user-locations/")
        self.assertEqual(resp.status_code, 200, resp.content)
        return {row["userId"] if "userId" in row else row.get("user") for row in resp.json()["results"]}

    def test_employee_sees_only_own_location(self):
        self.assertEqual(self.ids(as_user(self.sales)), {str(self.sales.id)})

    def test_admin_sees_the_team(self):
        self.assertEqual(self.ids(as_user(self.admin)), {str(self.sales.id), str(self.caller.id)})

    def test_employee_cannot_record_someone_elses_location(self):
        resp = as_user(self.sales).post(
            f"{API}/user-locations/", {"userId": str(self.caller.id), "lat": 1, "lng": 2}, format="json"
        )
        self.assertEqual(resp.status_code, 403, resp.content)

    def test_employee_records_own_location(self):
        resp = as_user(self.sales).post(f"{API}/user-locations/", {"lat": 1, "lng": 2}, format="json")
        self.assertEqual(resp.status_code, 201, resp.content)

    def test_admin_cannot_record_a_user_from_another_tenant(self):
        resp = as_user(self.admin).post(
            f"{API}/user-locations/", {"userId": str(self.outsider.id), "lat": 1, "lng": 2}, format="json"
        )
        self.assertEqual(resp.status_code, 400, resp.content)
        self.assertFalse(UserLocation.objects.filter(user=self.outsider).exists())

    def test_high_precision_and_invalid_coordinates(self):
        ok = as_user(self.sales).post(
            f"{API}/user-locations/", {"lat": 19.07609012345678, "lng": 72.87742612345678, "accuracy": 12.3456}, format="json"
        )
        self.assertEqual(ok.status_code, 201, ok.content)
        bad = as_user(self.sales).post(
            f"{API}/user-locations/", {"lat": "not-a-number", "lng": 72.8}, format="json"
        )
        self.assertEqual(bad.status_code, 400, bad.content)
        oob = as_user(self.sales).post(
            f"{API}/user-locations/", {"lat": 120, "lng": 72.8}, format="json"
        )
        self.assertEqual(oob.status_code, 400, oob.content)

    def test_invalid_date_filter_returns_400(self):
        resp = as_user(self.admin).get(f"{API}/user-locations/?date=not-a-date")
        self.assertEqual(resp.status_code, 400, resp.content)

    def test_team_roster_includes_phone(self):
        self.sales.phone = "+919876543210"
        self.sales.save(update_fields=["phone"])
        resp = as_user(self.admin).get(f"{API}/team-roster/")
        self.assertEqual(resp.status_code, 200, resp.content)
        members = [p for group in resp.json()["roster"].values() for p in group]
        sales_row = next(m for m in members if m["id"] == str(self.sales.id))
        self.assertEqual(sales_row["phone"], "+919876543210")

    def test_employee_with_menu_crm_only_sees_own_today_location(self):
        emp_role = Role.objects.create(
            client=self.tenant, code="MC", name="CRM Employee", is_system=False
        )
        RolePermission.objects.create(role=emp_role, permission_id="menu_crm")
        emp = User.objects.create_user(
            email="mc@loc.test", password="Pass-12345!", client=self.tenant,
            name="mc", role=emp_role,
        )
        UserLocation.objects.create(
            client=self.tenant, user=emp, latitude=18.5, longitude=73.8,
            recorded_at=timezone.now(),
        )
        self.assertEqual(self.ids(as_user(emp)), {str(emp.id)})
        self.assertEqual(
            as_user(emp).post(f"{API}/user-locations/", {"lat": 1, "lng": 2}, format="json").status_code,
            201,
        )

    def test_employee_sees_only_current_day_data(self):
        from datetime import timedelta

        yesterday = timezone.now() - timedelta(days=1)
        old_ping = UserLocation.objects.create(
            client=self.tenant, user=self.sales, latitude=19.0, longitude=72.8,
            recorded_at=yesterday,
        )
        resp = as_user(self.sales).get(f"{API}/user-locations/")
        self.assertEqual(resp.status_code, 200, resp.content)
        ids = {row["id"] for row in resp.json()["results"]}
        self.assertNotIn(old_ping.id, ids)

        yday_str = timezone.localdate(yesterday).isoformat()
        denied = as_user(self.sales).get(f"{API}/user-locations/?date={yday_str}")
        self.assertEqual(denied.status_code, 403, denied.content)

    def test_view_only_user_sees_all_but_cannot_share_or_delete(self):
        from datetime import timedelta

        viewer_role = Role.objects.create(
            client=self.tenant, code="LV", name="Location Viewer", is_system=False
        )
        RolePermission.objects.create(role=viewer_role, permission_id="view_user_locations")
        viewer = User.objects.create_user(
            email="viewer@loc.test", password="Pass-12345!", client=self.tenant,
            name="viewer", role=viewer_role,
        )
        yesterday = timezone.now() - timedelta(days=1)
        old_ping = UserLocation.objects.create(
            client=self.tenant, user=self.sales, latitude=19.0, longitude=72.8,
            recorded_at=yesterday,
        )

        self.assertEqual(self.ids(as_user(viewer)), {str(self.sales.id), str(self.caller.id)})
        yday_str = timezone.localdate(yesterday).isoformat()
        hist = as_user(viewer).get(f"{API}/user-locations/?date={yday_str}")
        self.assertEqual(hist.status_code, 200, hist.content)
        self.assertEqual([r["id"] for r in hist.json()["results"]], [old_ping.id])

        post_resp = as_user(viewer).post(f"{API}/user-locations/", {"lat": 1, "lng": 2}, format="json")
        self.assertEqual(post_resp.status_code, 403, post_resp.content)
        del_resp = as_user(viewer).delete(f"{API}/user-locations/{old_ping.id}/")
        self.assertEqual(del_resp.status_code, 403, del_resp.content)

    def test_view_and_edit_user_can_view_all_share_and_delete(self):
        editor_role = Role.objects.create(
            client=self.tenant, code="LE", name="Location Editor", is_system=False
        )
        RolePermission.objects.create(role=editor_role, permission_id="edit_user_locations")
        editor = User.objects.create_user(
            email="editor@loc.test", password="Pass-12345!", client=self.tenant,
            name="editor", role=editor_role,
        )
        ping = UserLocation.objects.filter(client=self.tenant, user=self.sales).first()

        self.assertEqual(self.ids(as_user(editor)), {str(self.sales.id), str(self.caller.id)})
        own_post = as_user(editor).post(f"{API}/user-locations/", {"lat": 1, "lng": 2}, format="json")
        self.assertEqual(own_post.status_code, 201, own_post.content)
        other_post = as_user(editor).post(
            f"{API}/user-locations/", {"userId": str(self.sales.id), "lat": 3, "lng": 4}, format="json"
        )
        self.assertEqual(other_post.status_code, 201, other_post.content)

        emp_del = as_user(self.sales).delete(f"{API}/user-locations/{ping.id}/")
        self.assertEqual(emp_del.status_code, 403, emp_del.content)
        ed_del = as_user(editor).delete(f"{API}/user-locations/{ping.id}/")
        self.assertEqual(ed_del.status_code, 204, ed_del.content)
        self.assertFalse(UserLocation.objects.filter(id=ping.id).exists())



