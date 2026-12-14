"""Task visibility tests: non-admin/non-manager users see only tasks assigned to them."""
from datetime import date

from apps.core.search import _tasks as search_tasks
from apps.crm.models import Deal, Lead, Task, TaskAllocationAudit

from .test import API, CrmBase, as_user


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

    def get(self, path, api=None):
        return (api or self.api).get(f"{API}{path}")

    def test_task_list_shows_only_assigned_for_sales_user(self):
        resp = self.get("/tasks/", api=self.sales_api)
        self.assertEqual(resp.status_code, 200, resp.content)
        ids = {row["id"] for row in resp.json()["results"]}
        self.assertEqual(ids, {str(self.mine.id)})

        mgr_resp = self.get("/tasks/")
        self.assertEqual(mgr_resp.status_code, 200, mgr_resp.content)
        mgr_ids = {row["id"] for row in mgr_resp.json()["results"]}
        self.assertEqual(mgr_ids, {str(self.mine.id), str(self.unassigned.id), str(self.others.id)})

    def test_lead_timeline_shows_only_assigned_tasks(self):
        resp = self.get(f"/leads/{self.lead.id}/timeline/", api=self.sales_api)
        self.assertEqual(resp.status_code, 200, resp.content)
        task_ids = {row["id"] for row in resp.json()["results"] if row["type"] == "task"}
        self.assertEqual(task_ids, {str(self.mine.id)})

        mgr_resp = self.get(f"/leads/{self.lead.id}/timeline/")
        self.assertEqual(mgr_resp.status_code, 200, mgr_resp.content)
        mgr_task_ids = {row["id"] for row in mgr_resp.json()["results"] if row["type"] == "task"}
        self.assertEqual(mgr_task_ids, {str(self.mine.id), str(self.unassigned.id), str(self.others.id)})

    def test_lead_assignment_history_shows_only_assigned_tasks(self):
        resp = self.get(f"/leads/{self.lead.id}/assignment-history/", api=self.sales_api)
        self.assertEqual(resp.status_code, 200, resp.content)
        texts = {row["text"] for row in resp.json()["results"]}
        self.assertIn("Assigned mine", texts)
        self.assertNotIn("Assigned others", texts)

    def test_deal_tasks_shows_only_assigned_tasks(self):
        resp = self.get(f"/deals/{self.deal.id}/tasks/", api=self.sales_api)
        self.assertEqual(resp.status_code, 200, resp.content)
        ids = {row["id"] for row in resp.json()["results"]}
        self.assertEqual(ids, {str(self.mine.id)})

        mgr_resp = self.get(f"/deals/{self.deal.id}/tasks/")
        self.assertEqual(mgr_resp.status_code, 200, mgr_resp.content)
        mgr_ids = {row["id"] for row in mgr_resp.json()["results"]}
        self.assertEqual(mgr_ids, {str(self.mine.id), str(self.unassigned.id), str(self.others.id)})

    def test_calendar_feed_shows_only_assigned_tasks(self):
        resp = self.get("/calendar/?types=task", api=self.sales_api)
        self.assertEqual(resp.status_code, 200, resp.content)
        record_ids = {row["recordId"] for row in resp.json()["events"]}
        self.assertEqual(record_ids, {str(self.mine.id)})

    def test_dashboard_open_tasks_counts_only_assigned_for_sales_user(self):
        resp = self.get("/dashboard/", api=self.sales_api)
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json()["kpis"]["openTasks"], 1)

        mgr_resp = self.get("/dashboard/")
        self.assertEqual(mgr_resp.status_code, 200, mgr_resp.content)
        self.assertEqual(mgr_resp.json()["kpis"]["openTasks"], 3)

    def test_global_search_shows_only_assigned_tasks(self):
        sales_rows = search_tasks(self.tenant.id, "VisTask", 20, set(), self.se1)
        self.assertEqual({r["id"] for r in sales_rows}, {str(self.mine.id)})

        mgr_rows = search_tasks(self.tenant.id, "VisTask", 20, set(), self.manager)
        self.assertEqual(
            {r["id"] for r in mgr_rows},
            {str(self.mine.id), str(self.unassigned.id), str(self.others.id)},
        )
