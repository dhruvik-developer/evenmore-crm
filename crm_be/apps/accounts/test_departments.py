"""Administration -> Departments CRUD and the inactive-role edit lock."""
from apps.accounts.models import Client, Department, Role
from apps.accounts.permission_catalogue import seed_roles
from apps.accounts.test import API, AccountsBase, as_user


DEPARTMENTS = f"{API}/admin/departments/"


class DepartmentApiTests(AccountsBase):
    slug = "acc-departments"

    def _create(self, name, user=None, **extra):
        return as_user(user or self.admin).post(
            DEPARTMENTS, {"name": name, **extra}, format="json"
        )

    def test_admin_creates_department(self):
        resp = self._create("Operations", description="Back office")
        self.assertEqual(resp.status_code, 201, resp.content)
        body = resp.json()
        self.assertEqual(body["name"], "Operations")
        self.assertEqual(body["description"], "Back office")
        self.assertTrue(body["isActive"])
        self.assertEqual(body["status"], "Active")
        self.assertTrue(
            Department.objects.filter(client=self.tenant, name="Operations").exists()
        )

    def test_name_is_trimmed_and_unique_case_insensitive(self):
        self.assertEqual(self._create("  Finance ").status_code, 201)
        dup = self._create("finance")
        self.assertEqual(dup.status_code, 400, dup.content)
        self.assertEqual(self._create("").status_code, 400)
        self.assertEqual(self._create("Any").status_code, 400)

    def test_list_is_open_to_any_role_but_write_needs_permission(self):
        self._create("Support")
        listed = as_user(self.employee).get(DEPARTMENTS)
        self.assertEqual(listed.status_code, 200, listed.content)
        self.assertIn("Support", [row["name"] for row in listed.json()["results"]])

        denied = self._create("Marketing", user=self.employee)
        self.assertEqual(denied.status_code, 403, denied.content)

    def test_list_is_tenant_scoped(self):
        other = Client.objects.create(slug="acc-departments-other", name="Other Co")
        seed_roles(other)
        Department.objects.create(client=other, name="Hidden")
        self._create("Visible")
        names = [row["name"] for row in as_user(self.admin).get(DEPARTMENTS).json()["results"]]
        self.assertIn("Visible", names)
        self.assertNotIn("Hidden", names)

    def test_rename_carries_over_to_users(self):
        dept_id = self._create("Sales").json()["id"]
        self.employee.department = "Sales"
        self.employee.save(update_fields=["department"])

        resp = as_user(self.admin).patch(
            f"{DEPARTMENTS}{dept_id}/", {"name": "Field Sales"}, format="json"
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.employee.refresh_from_db()
        self.assertEqual(self.employee.department, "Field Sales")

    def test_deactivate_and_status_filter(self):
        dept_id = self._create("Legal").json()["id"]
        self._create("Admin Desk")
        resp = as_user(self.admin).patch(
            f"{DEPARTMENTS}{dept_id}/", {"isActive": False}, format="json"
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json()["status"], "Inactive")

        active = as_user(self.admin).get(DEPARTMENTS, {"status": "active"}).json()["results"]
        self.assertNotIn("Legal", [row["name"] for row in active])
        inactive = as_user(self.admin).get(DEPARTMENTS, {"status": "inactive"}).json()["results"]
        self.assertEqual([row["name"] for row in inactive], ["Legal"])

    def test_delete_blocked_while_users_belong(self):
        dept_id = self._create("HR").json()["id"]
        self.employee.department = "HR"
        self.employee.save(update_fields=["department"])

        blocked = as_user(self.admin).delete(f"{DEPARTMENTS}{dept_id}/")
        self.assertEqual(blocked.status_code, 409, blocked.content)

        self.employee.department = None
        self.employee.save(update_fields=["department"])
        deleted = as_user(self.admin).delete(f"{DEPARTMENTS}{dept_id}/")
        self.assertEqual(deleted.status_code, 204, deleted.content)
        self.assertIsNotNone(Department.objects.get(pk=dept_id).deleted_at)
        names = [row["name"] for row in as_user(self.admin).get(DEPARTMENTS).json()["results"]]
        self.assertNotIn("HR", names)

    def test_saving_a_user_department_adds_it_to_the_list(self):
        resp = as_user(self.admin).patch(
            f"{API}/admin/users/{self.employee.id}/",
            {"department": "Procurement"},
            format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertTrue(
            Department.objects.filter(
                client=self.tenant, name="Procurement", deleted_at__isnull=True
            ).exists()
        )


class InactiveRoleEditTests(AccountsBase):
    slug = "acc-inactive-role"

    def setUp(self):
        super().setUp()
        self.role = Role.objects.create(
            client=self.tenant, code="OPS", name="Ops", is_active=False
        )

    def test_editing_an_inactive_role_is_refused(self):
        resp = as_user(self.admin).patch(
            f"{API}/admin/roles/{self.role.id}/", {"name": "Ops Team"}, format="json"
        )
        self.assertEqual(resp.status_code, 400, resp.content)
        self.assertEqual(resp.json()["code"], "ROLE_INACTIVE")
        self.role.refresh_from_db()
        self.assertEqual(self.role.name, "Ops")

    def test_permissions_of_an_inactive_role_cannot_change(self):
        resp = as_user(self.admin).patch(
            f"{API}/admin/roles/{self.role.id}/",
            {"selectedPermissions": ["view_lead"]},
            format="json",
        )
        self.assertEqual(resp.status_code, 400, resp.content)

    def test_patch_that_activates_is_allowed(self):
        resp = as_user(self.admin).patch(
            f"{API}/admin/roles/{self.role.id}/", {"isActive": True}, format="json"
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.role.refresh_from_db()
        self.assertTrue(self.role.is_active)

    def test_activate_action_then_edit_succeeds(self):
        activated = as_user(self.admin).post(f"{API}/admin/roles/{self.role.id}/activate/")
        self.assertEqual(activated.status_code, 200, activated.content)
        resp = as_user(self.admin).patch(
            f"{API}/admin/roles/{self.role.id}/", {"name": "Ops Team"}, format="json"
        )
        self.assertEqual(resp.status_code, 200, resp.content)

    def test_active_role_still_editable(self):
        self.role.is_active = True
        self.role.save(update_fields=["is_active"])
        resp = as_user(self.admin).patch(
            f"{API}/admin/roles/{self.role.id}/", {"name": "Ops Team"}, format="json"
        )
        self.assertEqual(resp.status_code, 200, resp.content)

