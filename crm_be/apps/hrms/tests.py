"""Tests for HRMS attendance and leave endpoints."""
from datetime import timedelta

from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.authentication import build_tokens
from apps.accounts.models import Client, Permission, Role, RolePermission, User
from apps.hrms.models import AttendanceBreak, AttendanceRecord, LeaveBalance, LeaveRequest, LeaveType


def make_user(tenant, email, name, role_code, **extra):
    return User.objects.create_user(
        email=email, password="Pass-12345!", client=tenant, name=name,
        role=Role.objects.get(client=tenant, code=role_code), **extra,
    )


def as_user(user):
    api = APIClient()
    tokens = build_tokens(user)
    api.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")
    return api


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

    def test_break_in_and_break_out_flow(self):
        api = self._auth_client(self.staff)

        # Break in before check-in is rejected
        early_break = api.post("/api/v1/hrms/attendance/break-in/", {}, format="json")
        self.assertEqual(early_break.status_code, 400)

        # Check in
        res_in = api.post("/api/v1/hrms/attendance/check-in/", {"workLocation": "Office"}, format="json")
        self.assertEqual(res_in.status_code, 200)
        self.assertFalse(res_in.data["isOnBreak"])
        self.assertEqual(res_in.data["breaks"], [])

        # Break out when not on break is rejected
        not_on_break = api.post("/api/v1/hrms/attendance/break-out/", {}, format="json")
        self.assertEqual(not_on_break.status_code, 400)

        # Break in
        b_in = api.post("/api/v1/hrms/attendance/break-in/", {"notes": "Lunch"}, format="json")
        self.assertEqual(b_in.status_code, 200)
        self.assertTrue(b_in.data["isOnBreak"])
        self.assertEqual(len(b_in.data["breaks"]), 1)
        self.assertIsNone(b_in.data["breaks"][0]["breakOut"])

        # Duplicate break in is rejected
        dup_b_in = api.post("/api/v1/hrms/attendance/break-in/", {}, format="json")
        self.assertEqual(dup_b_in.status_code, 400)

        # Backdate check_in and break_in to verify net working time deduction
        rec = AttendanceRecord.objects.get(id=res_in.data["id"])
        now = timezone.now()
        rec.check_in = now - timedelta(hours=5)
        rec.save(update_fields=["check_in"])
        brk = AttendanceBreak.objects.get(attendance=rec)
        brk.break_in = now - timedelta(minutes=30)
        brk.save(update_fields=["break_in"])

        # Break out
        b_out = api.post("/api/v1/hrms/attendance/break-out/", {}, format="json")
        self.assertEqual(b_out.status_code, 200)
        self.assertFalse(b_out.data["isOnBreak"])
        self.assertEqual(b_out.data["breakMinutes"], 30)

        # Second break in: direct check-out is rejected while on break
        b_in2 = api.post("/api/v1/hrms/attendance/break-in/", {"notes": "Tea"}, format="json")
        self.assertEqual(b_in2.status_code, 200)
        self.assertTrue(b_in2.data["isOnBreak"])

        blocked_out = api.post("/api/v1/hrms/attendance/check-out/", {}, format="json")
        self.assertEqual(blocked_out.status_code, 400)
        self.assertEqual(blocked_out.json()["code"], "ON_BREAK")

        # Break out first, then check out succeeds
        b_out2 = api.post("/api/v1/hrms/attendance/break-out/", {}, format="json")
        self.assertEqual(b_out2.status_code, 200)
        self.assertFalse(b_out2.data["isOnBreak"])

        res_out = api.post("/api/v1/hrms/attendance/check-out/", {}, format="json")
        self.assertEqual(res_out.status_code, 200)
        self.assertFalse(res_out.data["isOnBreak"])
        self.assertEqual(len(res_out.data["breaks"]), 2)
        self.assertIsNotNone(res_out.data["breaks"][1]["breakOut"])
        # 5 hours total - 30m break = 270m net working
        self.assertEqual(res_out.data["workingMinutes"], 270)


class HrmsBase(TestCase):
    def setUp(self):
        self.tenant = Client.objects.create(name="Test Corp", slug="hrms-real-corp")
        self.admin_role = Role.objects.create(
            client=self.tenant, name="Administrator", code="AD",
        )
        self.staff_role = Role.objects.create(
            client=self.tenant, name="Sales Person", code="SE",
        )
        for pid in ("menu_hrms", "mark_attendance", "apply_leave", "view_staff"):
            perm, _ = Permission.objects.get_or_create(
                id=pid, defaults={"module": "HRMS", "group": "HRMS", "label": pid},
            )
            RolePermission.objects.get_or_create(role=self.staff_role, permission=perm)
        self.admin = User.objects.create_user(
            email="admin@hrms.test", password="Password123!", name="Admin User",
            client=self.tenant, role=self.admin_role, department="Management",
        )
        self.staff = User.objects.create_user(
            email="staff@hrms.test", password="Password123!", name="Field Staff",
            client=self.tenant, role=self.staff_role, department="Sales",
        )


# =====================================================================
# Real-life scenarios (merged from test_real_life.py)
# =====================================================================
# ---------------------------------------------------------------------------
# Attendance: field staff check-in / check-out
# ---------------------------------------------------------------------------
class AttendanceRealLifeTests(HrmsBase):
    """A field employee's day: check-in at site, check-out at close."""

    def test_self_checkin_checkout_and_duplicate_rejected(self):
        api = as_user(self.staff)
        res = api.post(
            "/api/v1/hrms/attendance/check-in/", {"workLocation": "Client Site"},
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.data["status"], "Present")
        self.assertIsNotNone(res.data["checkIn"])

        dup = api.post("/api/v1/hrms/attendance/check-in/", {}, format="json")
        self.assertEqual(dup.status_code, 400, dup.content)

        res_out = api.post(
            "/api/v1/hrms/attendance/check-out/", {"notes": "Wrapped up client visit"},
            format="json",
        )
        self.assertEqual(res_out.status_code, 200, res_out.content)
        self.assertIsNotNone(res_out.data["checkOut"])

    def test_checkout_before_checkin_is_rejected(self):
        admin_api = as_user(self.admin)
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

    def test_manual_attendance_duplicate_date_returns_400(self):
        admin_api = as_user(self.admin)
        today = timezone.localdate().isoformat()
        payload = {"userId": str(self.staff.id), "date": today, "status": "Present"}

        first = admin_api.post("/api/v1/hrms/attendance/", payload, format="json")
        self.assertEqual(first.status_code, 201, first.content)

        dup = admin_api.post("/api/v1/hrms/attendance/", payload, format="json")
        self.assertEqual(dup.status_code, 400, dup.content)
        self.assertEqual(dup.json()["code"], "DUPLICATE")
        self.assertEqual(
            AttendanceRecord.objects.filter(
                client=self.tenant, user=self.staff, date=today, deleted_at__isnull=True,
            ).count(),
            1,
        )


# ---------------------------------------------------------------------------
# Leave: apply, balance, approval workflow
# ---------------------------------------------------------------------------
class LeaveWorkflowRealLifeTests(HrmsBase):
    """Casual leave application: pending balance -> manager approves -> used."""

    def test_leave_application_and_balance_updates(self):
        staff_api = as_user(self.staff)
        admin_api = as_user(self.admin)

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
        self.assertEqual(apply_res.status_code, 201, apply_res.content)
        leave_id = apply_res.data["id"]
        self.assertEqual(float(apply_res.data["days"]), 2.0)
        self.assertEqual(apply_res.data["status"], "Pending")

        bal_res = staff_api.get(f"/api/v1/hrms/leave/balances/?year={today.year}")
        self.assertEqual(bal_res.status_code, 200)
        cl_bal = next(b for b in bal_res.data["results"] if b["leaveTypeCode"] == "CL")
        self.assertEqual(float(cl_bal["pending"]), 2.0)
        self.assertEqual(float(cl_bal["available"]), 10.0)

        forbid = staff_api.post(f"/api/v1/hrms/leave/{leave_id}/approve/", {}, format="json")
        self.assertEqual(forbid.status_code, 403, forbid.content)

        app_res = admin_api.post(
            f"/api/v1/hrms/leave/{leave_id}/approve/",
            {"remark": "Approved"}, format="json",
        )
        self.assertEqual(app_res.status_code, 200, app_res.content)
        self.assertEqual(app_res.data["status"], "Approved")

        bal_after = staff_api.get(f"/api/v1/hrms/leave/balances/?year={today.year}")
        cl_bal_after = next(b for b in bal_after.data["results"] if b["leaveTypeCode"] == "CL")
        self.assertEqual(float(cl_bal_after["pending"]), 0.0)
        self.assertEqual(float(cl_bal_after["used"]), 2.0)
        self.assertTrue(
            AttendanceRecord.objects.filter(
                client=self.tenant, user=self.staff, date=today, status="On Leave",
            ).exists()
        )

    def test_leave_spanning_weekend_counts_working_days(self):
        staff_api = as_user(self.staff)
        lt_res = staff_api.get("/api/v1/hrms/leave/types/")
        cl = next(t for t in lt_res.data["results"] if t["code"] == "CL")

        friday = timezone.localdate()
        while friday.weekday() != 4:
            friday += timedelta(days=1)
        monday = friday + timedelta(days=3)

        apply_res = staff_api.post(
            "/api/v1/hrms/leave/",
            {
                "leaveTypeId": cl["id"],
                "fromDate": friday.isoformat(),
                "toDate": monday.isoformat(),
                "reason": "Long weekend break",
            },
            format="json",
        )
        self.assertEqual(apply_res.status_code, 201, apply_res.content)
        self.assertEqual(float(apply_res.data["days"]), 4.0)
