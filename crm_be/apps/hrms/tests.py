"""Tests for HRMS attendance and leave endpoints."""
from datetime import timedelta

from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.authentication import build_tokens
from apps.accounts.models import Client, Permission, Role, RolePermission, User
from apps.hrms.models import AttendanceRecord, LeaveBalance, LeaveRequest, LeaveType


class HrmsApiTests(TestCase):
    def setUp(self):
        self.tenant = Client.objects.create(name="Test Corp", slug="test-corp")
        self.admin_role = Role.objects.create(client=self.tenant, name="Administrator", code="AD")
        self.staff_role = Role.objects.create(client=self.tenant, name="Sales Person", code="SE")

        for pid in ("menu_hrms", "mark_attendance", "apply_leave", "view_staff"):
            perm, _ = Permission.objects.get_or_create(
                id=pid, defaults={"module": "HRMS", "group": "HRMS", "label": pid}
            )
            RolePermission.objects.get_or_create(role=self.staff_role, permission=perm)

        self.admin = User.objects.create_user(
            email="admin@test.local",
            password="Password123!",
            name="Admin User",
            client=self.tenant,
            role=self.admin_role,
            department="Management",
        )
        self.staff = User.objects.create_user(
            email="staff@test.local",
            password="Password123!",
            name="Staff User",
            client=self.tenant,
            role=self.staff_role,
            department="Sales",
        )

    def _auth_client(self, user):
        api = APIClient()
        tokens = build_tokens(user)
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")
        return api

    def test_self_checkin_checkout_and_report(self):
        api = self._auth_client(self.staff)
        res = api.post("/api/v1/hrms/attendance/check-in/", {"workLocation": "Office"}, format="json")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["status"], "Present")
        self.assertIsNotNone(res.data["checkIn"])

        # Duplicate check-in is rejected
        dup = api.post("/api/v1/hrms/attendance/check-in/", {}, format="json")
        self.assertEqual(dup.status_code, 400)

        res_out = api.post("/api/v1/hrms/attendance/check-out/", {"notes": "Done"}, format="json")
        self.assertEqual(res_out.status_code, 200)
        self.assertIsNotNone(res_out.data["checkOut"])

        # Admin can view attendance report
        admin_api = self._auth_client(self.admin)
        rep = admin_api.get("/api/v1/hrms/attendance/report/")
        self.assertEqual(rep.status_code, 200)
        self.assertGreaterEqual(len(rep.data["results"]), 2)

    def test_leave_workflow_and_balance_updates(self):
        staff_api = self._auth_client(self.staff)
        admin_api = self._auth_client(self.admin)

        # Auto-seed leave types on first list
        lt_res = staff_api.get("/api/v1/hrms/leave/types/")
        self.assertEqual(lt_res.status_code, 200)
        cl = next(t for t in lt_res.data["results"] if t["code"] == "CL")

        today = timezone.localdate()
        apply_res = staff_api.post(
            "/api/v1/hrms/leave/",
            {
                "leaveTypeId": cl["id"],
                "fromDate": today.isoformat(),
                "toDate": (today + timedelta(days=1)).isoformat(),
                "reason": "Family event",
            },
            format="json",
        )
        self.assertEqual(apply_res.status_code, 201)
        leave_id = apply_res.data["id"]
        self.assertEqual(float(apply_res.data["days"]), 2.0)
        self.assertEqual(apply_res.data["status"], "Pending")

        # Balance reflects 2 pending days
        bal_res = staff_api.get(f"/api/v1/hrms/leave/balances/?year={today.year}")
        self.assertEqual(bal_res.status_code, 200)
        cl_bal = next(b for b in bal_res.data["results"] if b["leaveTypeCode"] == "CL")
        self.assertEqual(float(cl_bal["pending"]), 2.0)
        self.assertEqual(float(cl_bal["available"]), 10.0)

        # Staff cannot approve own leave
        forbid = staff_api.post(f"/api/v1/hrms/leave/{leave_id}/approve/", {}, format="json")
        self.assertEqual(forbid.status_code, 403)

        # Admin approves leave
        app_res = admin_api.post(
            f"/api/v1/hrms/leave/{leave_id}/approve/",
            {"remark": "Approved"},
            format="json",
        )
        self.assertEqual(app_res.status_code, 200)
        self.assertEqual(app_res.data["status"], "Approved")

        # Balance moves pending -> used and On Leave attendance is recorded
        bal_after = staff_api.get(f"/api/v1/hrms/leave/balances/?year={today.year}")
        cl_bal_after = next(b for b in bal_after.data["results"] if b["leaveTypeCode"] == "CL")
        self.assertEqual(float(cl_bal_after["pending"]), 0.0)
        self.assertEqual(float(cl_bal_after["used"]), 2.0)
        self.assertTrue(
            AttendanceRecord.objects.filter(
                client=self.tenant, user=self.staff, date=today, status="On Leave"
            ).exists()
        )

    def test_manual_attendance_duplicate_date_returns_400_not_500(self):
        admin_api = self._auth_client(self.admin)
        today = timezone.localdate().isoformat()
        payload = {"userId": str(self.staff.id), "date": today, "status": "Present"}

        first = admin_api.post("/api/v1/hrms/attendance/", payload, format="json")
        self.assertEqual(first.status_code, 201, first.content)

        dup = admin_api.post("/api/v1/hrms/attendance/", payload, format="json")
        self.assertEqual(dup.status_code, 400, dup.content)
        self.assertEqual(dup.json()["code"], "DUPLICATE")
        self.assertIn("already exists", dup.json()["message"])
        self.assertEqual(
            AttendanceRecord.objects.filter(
                client=self.tenant, user=self.staff, date=today, deleted_at__isnull=True
            ).count(),
            1,
        )

    def test_manual_attendance_rejects_checkout_before_checkin(self):
        admin_api = self._auth_client(self.admin)
        now = timezone.now()
        res = admin_api.post(
            "/api/v1/hrms/attendance/",
            {
                "userId": str(self.staff.id),
                "date": timezone.localdate().isoformat(),
                "status": "Present",
                "checkIn": now.isoformat(),
                "checkOut": (now - timedelta(hours=2)).isoformat(),
            },
            format="json",
        )
        self.assertEqual(res.status_code, 400, res.content)
        self.assertIn("Check-out time cannot be earlier", res.content.decode())
        self.assertFalse(
            AttendanceRecord.objects.filter(client=self.tenant, user=self.staff).exists()
        )
