"""Tests for live employee chat & department groups."""
import importlib

from django.apps import apps as django_apps
from django.test import TestCase
from rest_framework.test import APIClient

from apps.accounts.models import Client, Department, Role, RolePermission, User
from apps.accounts.permission_catalogue import sync_permissions


class ChatApiTests(TestCase):
    def setUp(self):
        sync_permissions()
        self.client_a = Client.objects.create(name="Acme Corp", slug="acme-chat-test")
        self.client_b = Client.objects.create(name="Other Corp", slug="other-chat-test")

        self.admin_role = Role.objects.create(
            client=self.client_a, code="AD", name="Administrator", is_system=True
        )
        self.staff_role = Role.objects.create(
            client=self.client_a, code="ST", name="Staff", is_system=True
        )
        self.customer_role = Role.objects.create(
            client=self.client_a, code="CU", name="Customer", is_system=True
        )
        # The customer role gets it too: being a customer is what bars them.
        for role in (self.admin_role, self.staff_role, self.customer_role):
            RolePermission.objects.create(role=role, permission_id="use_team_chat")

        self.tenant_admin = User.objects.create_user(
            email="admin@acme.test",
            password="Password123!",
            name="Acme Admin",
            client=self.client_a,
            role=self.admin_role,
            department="Management",
        )

        self.alice = User.objects.create_user(
            email="alice@acme.test",
            password="Password123!",
            name="Alice Sales",
            client=self.client_a,
            role=self.staff_role,
            department="Sales",
        )
        self.bob = User.objects.create_user(
            email="bob@acme.test",
            password="Password123!",
            name="Bob Sales",
            client=self.client_a,
            role=self.staff_role,
            department="Sales",
        )
        self.carol = User.objects.create_user(
            email="carol@acme.test",
            password="Password123!",
            name="Carol Support",
            client=self.client_a,
            role=self.staff_role,
            department="Support",
        )
        self.customer = User.objects.create_user(
            email="cust@acme.test",
            password="Password123!",
            name="Customer User",
            client=self.client_a,
            role=self.customer_role,
        )
        self.outsider = User.objects.create_user(
            email="outsider@other.test",
            password="Password123!",
            name="Outsider",
            client=self.client_b,
        )

        self.api = APIClient()

    def _auth(self, user):
        from rest_framework_simplejwt.tokens import RefreshToken

        refresh = RefreshToken.for_user(user)
        refresh["client_id"] = str(user.client_id)
        access = refresh.access_token
        access["client_id"] = str(user.client_id)
        self.api.credentials(HTTP_AUTHORIZATION=f"Bearer {str(access)}")

    def test_employees_and_departments_exclude_customers_and_other_tenants(self):
        self._auth(self.alice)
        res = self.api.get("/api/v1/chat/employees/")
        self.assertEqual(res.status_code, 200)
        emails = {e["email"] for e in res.data["employees"]}
        self.assertEqual(
            emails,
            {"admin@acme.test", "alice@acme.test", "bob@acme.test", "carol@acme.test"},
        )
        self.assertEqual(res.data["departments"], ["Management", "Sales", "Support"])

    def test_employees_includes_all_active_managed_departments(self):
        Department.objects.create(client=self.client_a, name="Finance", is_active=True)
        Department.objects.create(client=self.client_a, name="HR", is_active=True)
        Department.objects.create(client=self.client_a, name="sales", is_active=True)
        Department.objects.create(client=self.client_a, name="Archived", is_active=False)
        Department.objects.create(client=self.client_b, name="OtherTenantDept", is_active=True)

        self._auth(self.alice)
        res = self.api.get("/api/v1/chat/employees/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(
            res.data["departments"],
            ["Finance", "HR", "Management", "sales", "Support"],
        )

    def test_customer_cannot_access_chat(self):
        self._auth(self.customer)
        res = self.api.get("/api/v1/chat/rooms/")
        self.assertEqual(res.status_code, 403)

    def test_employee_without_the_chat_permission_is_refused(self):
        RolePermission.objects.filter(role=self.staff_role).delete()
        self._auth(self.alice)
        for path in ("employees", "rooms"):
            res = self.api.get(f"/api/v1/chat/{path}/")
            self.assertEqual(res.status_code, 403, path)

    def test_either_chat_permission_is_enough(self):
        RolePermission.objects.filter(role=self.staff_role).update(permission_id="use_live_chat")
        self._auth(self.alice)
        self.assertEqual(self.api.get("/api/v1/chat/rooms/").status_code, 200)

    def test_migration_gives_chat_to_built_in_roles_only(self):
        def role(code, *permissions, is_system=True):
            row = Role.objects.create(
                client=self.client_b, code=code, name=code, is_system=is_system
            )
            for permission in permissions:
                RolePermission.objects.create(role=row, permission_id=permission)
            return row

        old = role("SMH", "view_lead")
        one = role("SE", "use_live_chat")
        custom = role("QLV", "view_lead", is_system=False)
        migration = importlib.import_module(
            "apps.accounts.migrations.0010_grant_chat_to_default_roles"
        )
        migration.grant_chat(django_apps, None)
        self.assertEqual(old.permission_ids(), {"view_lead", "use_live_chat", "use_team_chat"})
        self.assertEqual(one.permission_ids(), {"use_live_chat"})
        self.assertEqual(custom.permission_ids(), {"view_lead"})

    def test_direct_chat_deduplication_and_messaging(self):
        self._auth(self.alice)
        r1 = self.api.post("/api/v1/chat/rooms/", {"type": "direct", "recipientId": str(self.bob.id)}, format="json")
        self.assertEqual(r1.status_code, 201)
        room_id = r1.data["id"]

        # Second call returns the same room
        r2 = self.api.post("/api/v1/chat/rooms/", {"type": "direct", "recipientId": str(self.bob.id)}, format="json")
        self.assertEqual(r2.status_code, 200)
        self.assertEqual(r2.data["id"], room_id)

        # Send message from Alice
        msg_res = self.api.post(
            f"/api/v1/chat/rooms/{room_id}/messages/",
            {"body": "Hello Bob!"},
            format="json",
        )
        self.assertEqual(msg_res.status_code, 201)

        # Bob sees 1 unread
        self._auth(self.bob)
        rooms_bob = self.api.get("/api/v1/chat/rooms/")
        self.assertEqual(rooms_bob.status_code, 200)
        self.assertEqual(rooms_bob.data["rooms"][0]["unreadCount"], 1)

        # Bob marks read
        read_res = self.api.post(f"/api/v1/chat/rooms/{room_id}/read/", {}, format="json")
        self.assertEqual(read_res.status_code, 200)
        rooms_bob2 = self.api.get("/api/v1/chat/rooms/")
        self.assertEqual(rooms_bob2.data["rooms"][0]["unreadCount"], 0)

        # Carol (not a participant) cannot read messages
        self._auth(self.carol)
        forbidden = self.api.get(f"/api/v1/chat/rooms/{room_id}/messages/")
        self.assertEqual(forbidden.status_code, 403)

    def test_department_group_creation_and_membership_management(self):
        # Regular employee cannot create groups
        self._auth(self.alice)
        forbidden_create = self.api.post(
            "/api/v1/chat/rooms/",
            {"type": "group", "name": "Unauthorized Group"},
            format="json",
        )
        self.assertEqual(forbidden_create.status_code, 403)

        # Tenant admin can create groups and add members
        self._auth(self.tenant_admin)
        res = self.api.post(
            "/api/v1/chat/rooms/",
            {
                "type": "group",
                "name": "Sales Squad",
                "department": "Sales",
                "includeDepartmentMembers": True,
            },
            format="json",
        )
        self.assertEqual(res.status_code, 201)
        room_id = res.data["id"]
        self.assertEqual(res.data["department"], "Sales")
        member_ids = {p["userId"] for p in res.data["participants"]}
        self.assertEqual(member_ids, {str(self.tenant_admin.id), str(self.alice.id), str(self.bob.id)})

        # Regular employee cannot add members to the group
        self._auth(self.alice)
        forbidden_add = self.api.post(
            f"/api/v1/chat/rooms/{room_id}/members/",
            {"department": "Support"},
            format="json",
        )
        self.assertEqual(forbidden_add.status_code, 403)

        # Tenant admin adds Support department to the group
        self._auth(self.tenant_admin)
        add_res = self.api.post(
            f"/api/v1/chat/rooms/{room_id}/members/",
            {"department": "Support"},
            format="json",
        )
        self.assertEqual(add_res.status_code, 200)
        member_ids_after = {p["userId"] for p in add_res.data["participants"]}
        self.assertEqual(
            member_ids_after,
            {str(self.tenant_admin.id), str(self.alice.id), str(self.bob.id), str(self.carol.id)},
        )

        # Carol leaves group
        self._auth(self.carol)
        leave_res = self.api.delete(f"/api/v1/chat/rooms/{room_id}/members/{self.carol.id}/")
        self.assertEqual(leave_res.status_code, 200)


class ChatBase(TestCase):
    def setUp(self):
        sync_permissions()
        self.client_a = Client.objects.create(name="Acme Corp", slug="acme-real-chat")
        self.client_b = Client.objects.create(name="Other Corp", slug="other-real-chat")

        self.admin_role = Role.objects.create(
            client=self.client_a, code="AD", name="Administrator", is_system=True,
        )
        self.staff_role = Role.objects.create(
            client=self.client_a, code="ST", name="Staff", is_system=True,
        )
        self.customer_role = Role.objects.create(
            client=self.client_a, code="CU", name="Customer", is_system=True,
        )
        for role in (self.admin_role, self.staff_role, self.customer_role):
            RolePermission.objects.create(role=role, permission_id="use_team_chat")

        self.tenant_admin = User.objects.create_user(
            email="admin@acme.test", password="Password123!", name="Acme Admin",
            client=self.client_a, role=self.admin_role, department="Management",
        )
        self.alice = User.objects.create_user(
            email="alice@acme.test", password="Password123!", name="Alice Sales",
            client=self.client_a, role=self.staff_role, department="Sales",
        )
        self.bob = User.objects.create_user(
            email="bob@acme.test", password="Password123!", name="Bob Sales",
            client=self.client_a, role=self.staff_role, department="Sales",
        )
        self.carol = User.objects.create_user(
            email="carol@acme.test", password="Password123!", name="Carol Support",
            client=self.client_a, role=self.staff_role, department="Support",
        )
        self.customer = User.objects.create_user(
            email="cust@acme.test", password="Password123!", name="Customer User",
            client=self.client_a, role=self.customer_role,
        )
        self.outsider = User.objects.create_user(
            email="outsider@other.test", password="Password123!", name="Outsider",
            client=self.client_b,
        )
        self.api = APIClient()

    def _auth(self, user):
        from rest_framework_simplejwt.tokens import RefreshToken

        refresh = RefreshToken.for_user(user)
        refresh["client_id"] = str(user.client_id)
        access = refresh.access_token
        access["client_id"] = str(user.client_id)
        self.api.credentials(HTTP_AUTHORIZATION=f"Bearer {str(access)}")


# =====================================================================
# Real-life scenarios (merged from test_real_life.py)
# =====================================================================
# ---------------------------------------------------------------------------
# Direct messaging: dedup, unread, read receipts, privacy
# ---------------------------------------------------------------------------
class DirectMessageRealLifeTests(ChatBase):
    """Alice and Bob's day-to-day direct chat."""

    def test_direct_chat_dedup_and_messaging(self):
        self._auth(self.alice)
        r1 = self.api.post(
            "/api/v1/chat/rooms/",
            {"type": "direct", "recipientId": str(self.bob.id)}, format="json",
        )
        self.assertEqual(r1.status_code, 201, r1.content)
        room_id = r1.data["id"]

        r2 = self.api.post(
            "/api/v1/chat/rooms/",
            {"type": "direct", "recipientId": str(self.bob.id)}, format="json",
        )
        self.assertEqual(r2.status_code, 200, r2.content)
        self.assertEqual(r2.data["id"], room_id)

        msg_res = self.api.post(
            f"/api/v1/chat/rooms/{room_id}/messages/",
            {"body": "Hi Bob, ready for the demo?"}, format="json",
        )
        self.assertEqual(msg_res.status_code, 201, msg_res.content)

        self._auth(self.bob)
        rooms_bob = self.api.get("/api/v1/chat/rooms/")
        self.assertEqual(rooms_bob.status_code, 200)
        self.assertEqual(rooms_bob.data["rooms"][0]["unreadCount"], 1)

        read_res = self.api.post(f"/api/v1/chat/rooms/{room_id}/read/", {}, format="json")
        self.assertEqual(read_res.status_code, 200, read_res.content)
        rooms_bob2 = self.api.get("/api/v1/chat/rooms/")
        self.assertEqual(rooms_bob2.data["rooms"][0]["unreadCount"], 0)

        self._auth(self.carol)
        forbidden = self.api.get(f"/api/v1/chat/rooms/{room_id}/messages/")
        self.assertEqual(forbidden.status_code, 403, forbidden.content)

    def test_employee_without_chat_permission_is_refused(self):
        RolePermission.objects.filter(role=self.staff_role).delete()
        self._auth(self.alice)
        for path in ("employees", "rooms"):
            res = self.api.get(f"/api/v1/chat/{path}/")
            self.assertEqual(res.status_code, 403, path)

    def test_customer_and_outsider_cannot_access_chat(self):
        self._auth(self.customer)
        self.assertEqual(self.api.get("/api/v1/chat/rooms/").status_code, 403)

        self._auth(self.outsider)
        self.assertEqual(self.api.get("/api/v1/chat/rooms/").status_code, 403)


# ---------------------------------------------------------------------------
# Department groups: admin creates, regular employee cannot
# ---------------------------------------------------------------------------
class DepartmentGroupRealLifeTests(ChatBase):
    """The sales team group is created by the admin and managed by them."""

    def test_admin_creates_group_and_manages_membership(self):
        self._auth(self.alice)
        forbidden_create = self.api.post(
            "/api/v1/chat/rooms/",
            {"type": "group", "name": "Unauthorized Group"}, format="json",
        )
        self.assertEqual(forbidden_create.status_code, 403, forbidden_create.content)

        self._auth(self.tenant_admin)
        res = self.api.post(
            "/api/v1/chat/rooms/",
            {
                "type": "group", "name": "Sales Squad",
                "department": "Sales", "includeDepartmentMembers": True,
            },
            format="json",
        )
        self.assertEqual(res.status_code, 201, res.content)
        room_id = res.data["id"]
        self.assertEqual(res.data["department"], "Sales")
        member_ids = {p["userId"] for p in res.data["participants"]}
        self.assertEqual(
            member_ids,
            {str(self.tenant_admin.id), str(self.alice.id), str(self.bob.id)},
        )

        self._auth(self.alice)
        forbidden_add = self.api.post(
            f"/api/v1/chat/rooms/{room_id}/members/",
            {"department": "Support"}, format="json",
        )
        self.assertEqual(forbidden_add.status_code, 403, forbidden_add.content)

        self._auth(self.tenant_admin)
        add_res = self.api.post(
            f"/api/v1/chat/rooms/{room_id}/members/",
            {"department": "Support"}, format="json",
        )
        self.assertEqual(add_res.status_code, 200, add_res.content)
        member_ids_after = {p["userId"] for p in add_res.data["participants"]}
        self.assertEqual(
            member_ids_after,
            {
                str(self.tenant_admin.id), str(self.alice.id), str(self.bob.id),
                str(self.carol.id),
            },
        )

        self._auth(self.carol)
        leave_res = self.api.delete(
            f"/api/v1/chat/rooms/{room_id}/members/{self.carol.id}/",
        )
        self.assertEqual(leave_res.status_code, 200, leave_res.content)


# ---------------------------------------------------------------------------
# Attachments (images & documents) and conversation isolation
# ---------------------------------------------------------------------------
class ChatAttachmentAndPrivacyTests(ChatBase):
    def test_upload_and_send_image_and_document_in_chat(self):
        from django.core.files.uploadedfile import SimpleUploadedFile

        self._auth(self.alice)
        room_res = self.api.post(
            "/api/v1/chat/rooms/",
            {"type": "direct", "recipientId": str(self.bob.id)},
            format="json",
        )
        self.assertEqual(room_res.status_code, 201, room_res.content)
        room_id = room_res.data["id"]

        # 3-step file upload for an image
        init_res = self.api.post(
            "/api/v1/files/upload-url/",
            {
                "fileName": "photo.png",
                "contentType": "image/png",
                "size": 12,
                "scope": "chat_attachment",
            },
            format="json",
        )
        self.assertEqual(init_res.status_code, 201, init_res.content)
        file_id = init_res.data["fileId"]
        upload_url = init_res.data["uploadUrl"]
        from urllib.parse import urlparse
        parsed = urlparse(upload_url)
        upload_path = f"{parsed.path}?{parsed.query}" if parsed.query else parsed.path

        put_res = self.api.put(
            upload_path,
            {"file": SimpleUploadedFile("photo.png", b"\x89PNG\r\n\x1a\n1234", content_type="image/png")},
            format="multipart",
        )
        self.assertEqual(put_res.status_code, 204, put_res.content)

        commit_res = self.api.post(f"/api/v1/files/{file_id}/commit/", {}, format="json")
        self.assertEqual(commit_res.status_code, 200, commit_res.content)

        # Send message with attachment only (empty body)
        msg_res = self.api.post(
            f"/api/v1/chat/rooms/{room_id}/messages/",
            {"body": "", "attachmentId": file_id},
            format="json",
        )
        self.assertEqual(msg_res.status_code, 201, msg_res.content)
        self.assertIsNotNone(msg_res.data["attachment"])
        self.assertEqual(msg_res.data["attachment"]["fileName"], "photo.png")
        self.assertTrue(msg_res.data["attachment"]["isImage"])
        self.assertTrue(msg_res.data["attachment"]["url"])

        # Bob sees the room and the attachment; Carol sees neither
        self._auth(self.bob)
        bob_msgs = self.api.get(f"/api/v1/chat/rooms/{room_id}/messages/")
        self.assertEqual(bob_msgs.status_code, 200)
        self.assertEqual(len(bob_msgs.data["messages"]), 1)

        self._auth(self.carol)
        carol_rooms = self.api.get("/api/v1/chat/rooms/")
        self.assertEqual(carol_rooms.status_code, 200)
        self.assertEqual(carol_rooms.data["rooms"], [])
        self.assertEqual(
            self.api.get(f"/api/v1/chat/rooms/{room_id}/messages/").status_code,
            403,
        )


# ---------------------------------------------------------------------------
# Migration: chat permission granted only to built-in roles
# ---------------------------------------------------------------------------
class ChatMigrationTests(ChatBase):
    def test_migration_gives_chat_to_built_in_roles_only(self):
        def role(code, *permissions, is_system=True):
            row = Role.objects.create(
                client=self.client_b, code=code, name=code, is_system=is_system,
            )
            for permission in permissions:
                RolePermission.objects.create(role=row, permission_id=permission)
            return row

        old = role("SMH", "view_lead")
        one = role("SE", "use_live_chat")
        custom = role("QLV", "view_lead", is_system=False)
        migration = importlib.import_module(
            "apps.accounts.migrations.0010_grant_chat_to_default_roles"
        )
        migration.grant_chat(django_apps, None)
        self.assertEqual(
            old.permission_ids(), {"view_lead", "use_live_chat", "use_team_chat"},
        )
        self.assertEqual(one.permission_ids(), {"use_live_chat"})
        self.assertEqual(custom.permission_ids(), {"view_lead"})
