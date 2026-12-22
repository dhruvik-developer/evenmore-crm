"""HRMS models: daily attendance and leave management."""
from decimal import Decimal

from django.db import models

from apps.core.models import TenantModel


class AttendanceRecord(TenantModel):
    """One daily attendance record per staff member per date."""

    STATUSES = [
        ("Present", "Present"),
        ("Late", "Late"),
        ("Half Day", "Half Day"),
        ("Absent", "Absent"),
        ("On Leave", "On Leave"),
    ]

    user = models.ForeignKey(
        "accounts.User",
        on_delete=models.CASCADE,
        related_name="attendance_records",
    )
    date = models.DateField(db_index=True)
    check_in = models.DateTimeField(null=True, blank=True)
    check_out = models.DateTimeField(null=True, blank=True)
    status = models.TextField(choices=STATUSES, default="Present")
    work_location = models.TextField(default="Office", blank=True)
    shift = models.TextField(default="General", blank=True)
    working_minutes = models.IntegerField(default=0)
    break_minutes = models.IntegerField(default=0)
    late_minutes = models.IntegerField(default=0)
    overtime_minutes = models.IntegerField(default=0)
    notes = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "hrms_attendance"
        ordering = ["-date", "user__name"]
        constraints = [
            models.UniqueConstraint(
                fields=["client", "user", "date"],
                condition=models.Q(deleted_at__isnull=True),
                name="uq_hrms_attendance_user_date",
            )
        ]
        indexes = [
            models.Index(fields=["client", "date"], name="ix_hrms_att_client_date"),
            models.Index(fields=["client", "user", "date"], name="ix_hrms_att_user_date"),
        ]

    def __str__(self):
        return f"{self.user_id} @ {self.date} ({self.status})"

    def recompute_minutes(self):
        """Calculate break, net working, and overtime minutes from punches and breaks."""
        total_break_secs = 0.0
        if self.pk:
            for br in self.breaks.filter(deleted_at__isnull=True):
                if br.break_in and br.break_out and br.break_out >= br.break_in:
                    total_break_secs += (br.break_out - br.break_in).total_seconds()
        self.break_minutes = max(0, int(total_break_secs // 60))

        if self.check_in and self.check_out and self.check_out >= self.check_in:
            gross_secs = (self.check_out - self.check_in).total_seconds()
            net_secs = max(0.0, gross_secs - total_break_secs)
            delta_mins = int(net_secs // 60)
            self.working_minutes = max(0, delta_mins)
            standard_day_mins = 480  # 8 hours
            self.overtime_minutes = max(0, delta_mins - standard_day_mins)
        else:
            self.working_minutes = 0
            self.overtime_minutes = 0


class AttendanceBreak(TenantModel):
    """Individual break interval (break-in to break-out) within a daily attendance record."""

    attendance = models.ForeignKey(
        AttendanceRecord,
        on_delete=models.CASCADE,
        related_name="breaks",
    )
    break_in = models.DateTimeField()
    break_out = models.DateTimeField(null=True, blank=True)
    notes = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "hrms_attendance_breaks"
        ordering = ["break_in"]
        indexes = [
            models.Index(fields=["client", "attendance"], name="ix_hrms_att_break_att"),
        ]

    def __str__(self):
        return f"Break {self.break_in} -> {self.break_out or 'active'}"


class LeaveType(TenantModel):
    """Tenant-configurable leave type (Casual, Sick, Earned, etc.)."""

    name = models.TextField()
    code = models.TextField()
    annual_quota = models.DecimalField(max_digits=6, decimal_places=2, default=Decimal("12.00"))
    is_paid = models.BooleanField(default=True)
    requires_approval = models.BooleanField(default=True)
    carry_forward = models.BooleanField(default=False)
    max_carry_forward = models.DecimalField(max_digits=6, decimal_places=2, default=Decimal("0.00"))
    color = models.TextField(default="#6366f1", blank=True)
    description = models.TextField(null=True, blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "hrms_leave_types"
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(
                fields=["client", "code"],
                condition=models.Q(deleted_at__isnull=True),
                name="uq_hrms_leave_type_code",
            )
        ]

    def __str__(self):
        return f"{self.name} ({self.code})"


class LeaveBalance(TenantModel):
    """Annual leave balance per staff member and leave type."""

    user = models.ForeignKey(
        "accounts.User",
        on_delete=models.CASCADE,
        related_name="leave_balances",
    )
    leave_type = models.ForeignKey(
        LeaveType,
        on_delete=models.CASCADE,
        related_name="balances",
    )
    year = models.IntegerField(db_index=True)
    allocated = models.DecimalField(max_digits=6, decimal_places=2, default=Decimal("0.00"))
    used = models.DecimalField(max_digits=6, decimal_places=2, default=Decimal("0.00"))
    pending = models.DecimalField(max_digits=6, decimal_places=2, default=Decimal("0.00"))
    carried_forward = models.DecimalField(max_digits=6, decimal_places=2, default=Decimal("0.00"))

    class Meta:
        db_table = "hrms_leave_balances"
        ordering = ["year", "leave_type__name"]
        constraints = [
            models.UniqueConstraint(
                fields=["client", "user", "leave_type", "year"],
                condition=models.Q(deleted_at__isnull=True),
                name="uq_hrms_leave_balance_user_type_year",
            )
        ]

    @property
    def available(self):
        return (self.allocated + self.carried_forward) - self.used - self.pending

    def __str__(self):
        return f"{self.user_id} - {self.leave_type_id} ({self.year})"


class LeaveRequest(TenantModel):
    """Staff leave application and approval workflow."""

    STATUSES = [
        ("Pending", "Pending"),
        ("Approved", "Approved"),
        ("Rejected", "Rejected"),
        ("Cancelled", "Cancelled"),
    ]

    user = models.ForeignKey(
        "accounts.User",
        on_delete=models.CASCADE,
        related_name="leave_requests",
    )
    leave_type = models.ForeignKey(
        LeaveType,
        on_delete=models.PROTECT,
        related_name="requests",
    )
    from_date = models.DateField(db_index=True)
    to_date = models.DateField(db_index=True)
    days = models.DecimalField(max_digits=5, decimal_places=2, default=Decimal("1.00"))
    is_half_day = models.BooleanField(default=False)
    half_day_session = models.TextField(null=True, blank=True)
    reason = models.TextField(blank=True, default="")
    status = models.TextField(choices=STATUSES, default="Pending")
    reviewed_by = models.ForeignKey(
        "accounts.User",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="reviewed_leaves",
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    remark = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "hrms_leave_requests"
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["client", "status"], name="ix_hrms_leave_status"),
            models.Index(fields=["client", "user", "from_date"], name="ix_hrms_leave_user_from"),
        ]

    def __str__(self):
        return f"{self.user_id} {self.from_date}..{self.to_date} ({self.status})"
