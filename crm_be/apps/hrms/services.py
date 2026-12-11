"""Domain helpers for HRMS attendance and leave workflows."""
from datetime import timedelta
from decimal import Decimal

from django.db import transaction

from .models import AttendanceRecord, LeaveBalance, LeaveType

DEFAULT_LEAVE_TYPES = [
    {
        "code": "CL",
        "name": "Casual Leave",
        "annual_quota": Decimal("12.00"),
        "is_paid": True,
        "requires_approval": True,
        "carry_forward": False,
        "max_carry_forward": Decimal("0.00"),
        "color": "#6366f1",
        "description": "Short-notice personal or casual time off.",
    },
    {
        "code": "SL",
        "name": "Sick Leave",
        "annual_quota": Decimal("8.00"),
        "is_paid": True,
        "requires_approval": True,
        "carry_forward": False,
        "max_carry_forward": Decimal("0.00"),
        "color": "#ec4899",
        "description": "Medical or health-related absence.",
    },
    {
        "code": "EL",
        "name": "Earned Leave",
        "annual_quota": Decimal("15.00"),
        "is_paid": True,
        "requires_approval": True,
        "carry_forward": True,
        "max_carry_forward": Decimal("10.00"),
        "color": "#10b981",
        "description": "Planned vacation and accrued annual leave.",
    },
    {
        "code": "LWP",
        "name": "Leave Without Pay",
        "annual_quota": Decimal("0.00"),
        "is_paid": False,
        "requires_approval": True,
        "carry_forward": False,
        "max_carry_forward": Decimal("0.00"),
        "color": "#f59e0b",
        "description": "Unpaid leave when paid quotas are exhausted.",
    },
]


def ensure_default_leave_types(client_id):
    """Seed standard leave types for a tenant if it has none yet."""
    if not client_id:
        return
    if LeaveType.objects.filter(client_id=client_id, deleted_at__isnull=True).exists():
        return
    with transaction.atomic():
        for spec in DEFAULT_LEAVE_TYPES:
            LeaveType.objects.get_or_create(
                client_id=client_id,
                code=spec["code"],
                deleted_at__isnull=True,
                defaults=spec,
            )


def ensure_user_leave_balances(client_id, user, year):
    """Ensure a LeaveBalance row exists for every active LeaveType in `year`."""
    ensure_default_leave_types(client_id)
    active_types = list(
        LeaveType.objects.filter(
            client_id=client_id, deleted_at__isnull=True, is_active=True
        )
    )
    existing_ids = set(
        LeaveBalance.objects.filter(
            client_id=client_id, user=user, year=year, deleted_at__isnull=True
        ).values_list("leave_type_id", flat=True)
    )
    to_create = [
        LeaveBalance(
            client_id=client_id,
            user=user,
            leave_type=lt,
            year=year,
            allocated=lt.annual_quota,
        )
        for lt in active_types
        if lt.id not in existing_ids
    ]
    if to_create:
        LeaveBalance.objects.bulk_create(to_create, ignore_conflicts=True)

    return LeaveBalance.objects.filter(
        client_id=client_id,
        user=user,
        year=year,
        deleted_at__isnull=True,
        leave_type__deleted_at__isnull=True,
    ).select_related("leave_type")


def get_or_create_balance(client_id, user, leave_type, year):
    ensure_user_leave_balances(client_id, user, year)
    balance, _ = LeaveBalance.objects.get_or_create(
        client_id=client_id,
        user=user,
        leave_type=leave_type,
        year=year,
        deleted_at__isnull=True,
        defaults={"allocated": leave_type.annual_quota},
    )
    return balance


def sync_balance_on_transition(leave_request, old_status, new_status):
    """Update LeaveBalance pending/used counters when a request changes status."""
    days = Decimal(leave_request.days or 0)
    if days <= 0:
        return
    year = leave_request.from_date.year
    balance = get_or_create_balance(
        leave_request.client_id, leave_request.user, leave_request.leave_type, year
    )

    if old_status is None and new_status == "Pending":
        balance.pending = balance.pending + days
    elif old_status == "Pending" and new_status == "Approved":
        balance.pending = max(Decimal("0.00"), balance.pending - days)
        balance.used = balance.used + days
        mark_leave_attendance(leave_request)
    elif old_status == "Pending" and new_status in ("Rejected", "Cancelled"):
        balance.pending = max(Decimal("0.00"), balance.pending - days)
    elif old_status == "Approved" and new_status == "Cancelled":
        balance.used = max(Decimal("0.00"), balance.used - days)
        unmark_leave_attendance(leave_request)

    balance.save(update_fields=["pending", "used", "updated_at"])


def mark_leave_attendance(leave_request):
    """Create 'On Leave' attendance rows for approved leave dates if absent."""
    cur = leave_request.from_date
    while cur <= leave_request.to_date:
        existing = AttendanceRecord.objects.filter(
            client_id=leave_request.client_id,
            user=leave_request.user,
            date=cur,
            deleted_at__isnull=True,
        ).first()
        if existing is None:
            AttendanceRecord.objects.create(
                client_id=leave_request.client_id,
                user=leave_request.user,
                date=cur,
                status="On Leave",
                notes=f"{leave_request.leave_type.name}: {leave_request.reason}".strip(": "),
            )
        cur += timedelta(days=1)


def unmark_leave_attendance(leave_request):
    """Remove auto-created 'On Leave' attendance rows when approved leave is cancelled."""
    AttendanceRecord.objects.filter(
        client_id=leave_request.client_id,
        user=leave_request.user,
        date__gte=leave_request.from_date,
        date__lte=leave_request.to_date,
        status="On Leave",
        check_in__isnull=True,
        deleted_at__isnull=True,
    ).delete()
