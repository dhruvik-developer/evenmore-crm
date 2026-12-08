"""
Due-date and overdue reminders for PMS and CRM tasks and follow-ups (spec §8.1).

    python manage.py send_task_reminders                 # every tenant
    python manage.py send_task_reminders --client <id>   # one tenant
    python manage.py send_task_reminders --dry-run

Also runs hourly as the ``task_reminders`` job of ``run_maintenance``.

Idempotent: every reminder carries a ``dedupe_key`` (task, due date, kind),
and ``notifications`` has a unique index on (tenant, recipient, key), so
running the job again -- or two workers at once -- never notifies twice. A
changed due date is a new key, so the new date gets its own reminder.

Read-only on the task tables: this only writes ``notifications``.
"""
from datetime import timedelta

from django.core.management.base import BaseCommand
from django.utils import timezone

#: Open-task statuses differ per model; these are the closed ones.
SOURCES = [
    {
        "entity_type": "CrmTask",
        "model": ("crm", "Task"),
        "module": "crm",
        "assignee": "assignee_id",
        "due": "due_date",
        "closed": ("Completed", "Cancelled"),
        "title": "title",
        "watchers": ("created_by_id",),
        "link_fields": {"lead": "lead_id"},
    },
    {
        "entity_type": "CrmTaskAllocation",
        "model": ("crm", "TaskAllocation"),
        "module": "crm",
        "assignee": "assignee_id",
        "due": "deadline",
        "closed": ("Completed",),
        "title": "title",
        "watchers": ("assigned_by_id",),
        "link_fields": {},
    },
    {
        "entity_type": "PmsTask",
        "model": ("pms", "Task"),
        "module": "pms",
        "assignee": "assigned_user_id",
        "due": "due_date",
        "closed": ("Completed",),
        "title": "task_name",
        "watchers": ("project__project_manager_id",),
        "link_fields": {"project": "project_id"},
        "extra_filter": {"project__deleted_at__isnull": True},
    },
    {
        "entity_type": "DelegatedTask",
        "model": ("pms", "DelegatedTask"),
        "module": "pms",
        "assignee": "assigned_to_id",
        "due": "due_date",
        "closed": ("Completed", "Rejected"),
        "title": "title",
        "watchers": ("delegated_by_id",),
        "link_fields": {},
    },
]


def _as_date(value):
    if value is None:
        return None
    if hasattr(value, "date") and callable(value.date):
        return timezone.localtime(value).date() if timezone.is_aware(value) else value.date()
    return value


def run_reminders(*, client_id=None, days_ahead=1, max_overdue_days=30, daily_overdue=False,
                  dry_run=False, today=None):
    """Send the reminders. Returns ``{"due_soon": n, "overdue": n}`` -- the
    notifications actually created (0 on a re-run)."""
    from django.apps import apps as django_apps

    from apps.core.audit import notify
    from apps.core.task_events import TASK_SPECS

    today = today or timezone.localdate()
    horizon = today + timedelta(days=days_ahead)
    oldest = today - timedelta(days=max_overdue_days)
    totals = {"due_soon": 0, "overdue": 0, "candidates": 0}

    for source in SOURCES:
        model = django_apps.get_model(*source["model"])
        due = source["due"]
        assignee = source["assignee"]
        queryset = model.objects.filter(
            deleted_at__isnull=True, **{f"{assignee}__isnull": False, f"{due}__isnull": False}
        ).exclude(status__in=source["closed"])
        if client_id:
            queryset = queryset.filter(client_id=client_id)
        queryset = queryset.filter(**source.get("extra_filter", {}))

        fields = ["id", "client_id", assignee, due, source["title"], *source["watchers"],
                  *source["link_fields"].values()]
        for row in queryset.values(*fields).iterator():
            due_date = _as_date(row[due])
            if due_date is None or due_date > horizon or due_date < oldest:
                continue
            overdue = due_date < today
            kind = "overdue" if overdue else "due_soon"
            totals["candidates"] += 1
            if dry_run:
                continue

            module = source["module"]
            entity_type = source["entity_type"]
            snap = {name: row[field] for name, field in source["link_fields"].items()}
            link = TASK_SPECS[entity_type]["link"](row["id"], snap)
            key = f"reminder:{kind}:{entity_type}:{row['id']}:{due_date.isoformat()}"
            if overdue and daily_overdue:
                key = f"{key}:{today.isoformat()}"

            name = row[source["title"]] or "Task"
            if overdue:
                days = (today - due_date).days
                title = f"Overdue: {name}"
                body = f"Was due {due_date:%d-%m-%Y} ({days} day{'s' if days != 1 else ''} overdue)."
                # The person who assigned it hears about an overdue task too.
                recipients = [row[assignee], *(row[w] for w in source["watchers"])]
            else:
                title = f"Due {'today' if due_date == today else due_date.strftime('%d-%m-%Y')}: {name}"
                body = "Reminder: this task is due soon."
                recipients = [row[assignee]]

            created = notify(
                client=row["client_id"],
                recipients=recipients,
                type=f"{module}.task_{kind}",
                category=module,
                title=title,
                body=body,
                entity_type=entity_type,
                entity_id=row["id"],
                link=link,
                payload={"path": link, "dueDate": due_date.isoformat()},
                dedupe_key=key,
                dedupe_window=0,
            )
            totals[kind] += len(created)
    return totals


class Command(BaseCommand):
    help = "Send due-date and overdue reminders for PMS and CRM tasks (idempotent)."

    def add_arguments(self, parser):
        parser.add_argument("--client", help="Only this tenant (client id).")
        parser.add_argument("--days-ahead", type=int, default=1,
                            help="Remind tasks due within this many days (default 1).")
        parser.add_argument("--max-overdue-days", type=int, default=30,
                            help="Ignore tasks overdue for longer than this (default 30).")
        parser.add_argument("--daily-overdue", action="store_true",
                            help="Repeat the overdue reminder once a day instead of once.")
        parser.add_argument("--dry-run", action="store_true", help="Count only; send nothing.")

    def handle(self, *args, **options):
        from apps.core.tenancy import bypass_rls_context

        with bypass_rls_context():
            totals = run_reminders(
                client_id=options.get("client"),
                days_ahead=options["days_ahead"],
                max_overdue_days=options["max_overdue_days"],
                daily_overdue=options["daily_overdue"],
                dry_run=options["dry_run"],
            )
        self.stdout.write(
            f"{totals['candidates']} task(s) in range; sent {totals['due_soon']} due-soon and "
            f"{totals['overdue']} overdue reminder(s)"
            + (" (dry run)" if options["dry_run"] else "")
        )
