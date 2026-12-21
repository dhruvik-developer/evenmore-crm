"""Who may take, move, close or reopen a lead -- on every route that can do it.

Run with:  python manage.py test apps.crm.test_lead_permissions

Each rule is checked by re-reading the lead, not only by the status code: the
bugs these cover answered 403 and saved the change anyway.
"""
from apps.accounts.models import Permission, UserPermission
from apps.crm.models import Deal, Lead, Task

from .test import API, CrmBase, as_user


class LeadPermissionBase(CrmBase):
    slug = "crm-lead-perms"

    def setUp(self):
        super().setUp()
        from .test import make_user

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
    """A Sales Person or Telecaller cannot reach a colleague's lead by its id."""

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
        # A manager's task on a colleague's lead can be edited, link included.
        task = self.task_on(self.theirs, self.se1)
        resp = self.patch(
            f"/tasks/{task.id}/", {"leadId": str(self.theirs.id), "status": "In Progress"},
            api=self.sales,
        )
        self.assertEqual(resp.status_code, 200, resp.content)


class MoveLeadPermissionTests(LeadPermissionBase):
    """Without ``move_lead`` the lead stays where it is, whatever the route."""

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
    """Only an admin reopens a lost lead; only a manager changes its owner."""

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
        # A second, still open deal on the lost lead.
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
        # The edit form sends the owner back with every save.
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
    """A lead closed or reopened from a task takes its deal along."""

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
        self.assertEqual(Deal.objects.get(lead=lead).stage, self.qualified.name)

    def test_reopening_from_a_task_reopens_the_deal(self):
        lead = self.move(self.lost_stage)
        resp = self.complete(
            self.task_on(lead, self.admin), as_user(self.admin), targetStageId=str(self.new.id)
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(Deal.objects.get(lead=lead).stage, self.new.name)
        self.assertStage(Lead.objects.get(pk=lead.pk), self.new)
