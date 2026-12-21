"""
The scheduled jobs of db.md §13.

Run from cron / a scheduler:

    python manage.py run_maintenance --job hourly     # every hour
    python manage.py run_maintenance --job nightly    # nightly
    python manage.py run_maintenance --job all

db.md §13 is explicit that reconciliation jobs **alert, not auto-correct**:
"A silent correction hides the bug that caused it." So the reconcilers here
report drift and exit non-zero; they never write.
"""
from datetime import timedelta
from decimal import Decimal

from django.core.management.base import BaseCommand
from django.db.models import DecimalField, Q, Sum, Value
from django.db.models.functions import Coalesce
from django.utils import timezone
from apps.core.tenancy import bypass_rls_context

MONEY = DecimalField(max_digits=18, decimal_places=2)
QTY = DecimalField(max_digits=18, decimal_places=4)


class Command(BaseCommand):
    help = "Run the scheduled maintenance and reconciliation jobs."

    def add_arguments(self, parser):
        parser.add_argument(
            "--job",
            default="all",
            choices=["hourly", "nightly", "all"] + list(JOBS),
            help="Which job (or group) to run.",
        )

    def handle(self, *args, **options):
        requested = options["job"]
        if requested in ("hourly", "nightly", "all"):
            names = [
                name
                for name, (group, _) in JOBS.items()
                if requested == "all" or group == requested
            ]
        else:
            names = [requested]

        drift = 0
        with bypass_rls_context():
            for name in names:
                _, handler = JOBS[name]
                result = handler(self)
            status = self.style.SUCCESS("ok")
            if result.get("drift"):
                drift += result["drift"]
                status = self.style.ERROR("DRIFT")
            self.stdout.write(f"  {status}  {name}: {result['message']}")

        if drift:
            self.stdout.write(
                self.style.ERROR(
                    f"\n{drift} inconsistenc{'y' if drift == 1 else 'ies'} found. "
                    "Nothing was auto-corrected (db.md §13)."
                )
            )
            raise SystemExit(1)


# ---------------------------------------------------------------------------
# Hourly
# ---------------------------------------------------------------------------
def sweep_pending_files(command):
    from apps.core.files import sweep_pending

    removed = sweep_pending(older_than_hours=24)
    return {"message": f"{removed} orphaned upload(s) removed"}


def sweep_idempotency_keys(command):
    from apps.core.idempotency import sweep_expired

    removed = sweep_expired()
    return {"message": f"{removed} expired idempotency key(s) removed"}


# ---------------------------------------------------------------------------
# Nightly
# ---------------------------------------------------------------------------
def accrue_leave(command):
    """db.md §13 -- write ``hrms_leave_balances`` per ``leave_types.accrual``."""
    from apps.hrms.models import Employee, LeaveBalance, LeaveType

    year = timezone.localdate().year
    created = 0
    for leave_type in LeaveType.objects.filter(deleted_at__isnull=True):
        if leave_type.accrual == "None":
            continue
        employees = Employee.objects.filter(
            client_id=leave_type.client_id,
            status__in=["Active", "On Leave", "Probation"],
            deleted_at__isnull=True,
        )
        for employee in employees.iterator(chunk_size=500):
            _, was_created = LeaveBalance.objects.get_or_create(
                client_id=leave_type.client_id,
                employee=employee,
                leave_type=leave_type,
                period_year=year,
                defaults={"entitlement": leave_type.annual_entitlement},
            )
            created += int(was_created)
    return {"message": f"{created} leave balance row(s) opened for {year}"}


def retain_user_locations(command):
    """db.md §9.5 -- retain 90 days of field-user pings."""
    from apps.crm.models import UserLocation

    cutoff = timezone.now() - timedelta(days=90)
    deleted, _ = UserLocation.objects.filter(recorded_at__lt=cutoff).delete()
    return {"message": f"{deleted} location ping(s) purged"}


def process_due_exits_job(command):
    """Processes terminations and resignations reaching their effective last working day."""
    from apps.hrms.lifecycle_service import process_due_exits as run_exits
    return run_exits()


def evaluate_employee_lifecycle_job(command):
    """Evaluates employee probation deadlines, confirmation statuses, and due exits."""
    from apps.hrms.lifecycle_service import evaluate_employee_lifecycle
    return evaluate_employee_lifecycle()


def task_reminders_job(command):
    """Spec §8 -- due-soon and overdue task reminders (idempotent)."""
    from apps.core.management.commands.send_task_reminders import run_reminders

    totals = run_reminders()
    return {
        "message": f"{totals['due_soon']} due-soon and {totals['overdue']} overdue reminder(s) sent"
    }


JOBS = {
    "task_reminders": ("hourly", task_reminders_job),
    "sweep_pending_files": ("hourly", sweep_pending_files),
    "sweep_idempotency_keys": ("hourly", sweep_idempotency_keys),
    "accrue_leave": ("nightly", accrue_leave),
    "retain_user_locations": ("nightly", retain_user_locations),
    "process_due_exits": ("nightly", process_due_exits_job),
    "evaluate_employee_lifecycle": ("nightly", evaluate_employee_lifecycle_job),
}
