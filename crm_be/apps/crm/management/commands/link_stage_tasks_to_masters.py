"""
Give every Lead Stage Task its Tasks Master entry (BUG-032).

    python manage.py link_stage_tasks_to_masters                  # dry run, every tenant
    python manage.py link_stage_tasks_to_masters --tenant acme    # dry run, one tenant
    python manage.py link_stage_tasks_to_masters --apply          # write

Stage tasks seeded by the tenant bootstrap had no master task, so
/crm/leads/stage-tasks listed tasks that /crm/leads/tasks-master did not. Each
unlinked stage task is attached to the active master of the same title, or to a
new master made from it. Nothing is deleted. Dry run unless ``--apply``.
"""
from django.core.management.base import BaseCommand

from apps.accounts.models import Client
from apps.core.tenancy import tenant_context
from apps.crm import services


class Command(BaseCommand):
    help = "Attach stage tasks that have no Tasks Master entry to one (dry run unless --apply)."

    def add_arguments(self, parser):
        parser.add_argument("--tenant", help="Only this tenant's slug.")
        parser.add_argument("--apply", action="store_true", help="Write the changes (default: dry run).")

    def handle(self, *args, **options):
        apply = options["apply"]
        clients = Client.objects.all()
        if options["tenant"]:
            clients = clients.filter(slug=options["tenant"])

        total = 0
        for client in clients.order_by("slug"):
            with tenant_context(client.id, push_to_db=False):
                plan = services.adopt_unlinked_stage_tasks(client.id, apply=apply)
            for row, master, created in plan:
                action = "create master" if created else f"link to master {master.id}"
                self.stdout.write(f"  {client.slug}: [{row.stage.name}] {row.title} -> {action}")
            total += len(plan)

        verb = "Linked" if apply else "Would link"
        self.stdout.write(self.style.SUCCESS(f"{verb} {total} stage task(s)."))
        if not apply and total:
            self.stdout.write("Dry run -- re-run with --apply to write.")
