"""Management command to send automatic daily birthday and anniversary greetings."""
from django.core.management.base import BaseCommand

from apps.crm.greetings import run_daily_greetings


class Command(BaseCommand):
    help = "Send daily automated birthday and anniversary greeting templates."

    def add_arguments(self, parser):
        parser.add_argument("--client-id", type=str, default=None, help="Limit to one tenant UUID.")

    def handle(self, *args, **options):
        summary = run_daily_greetings(client_id=options.get("client_id"))
        self.stdout.write(
            self.style.SUCCESS(
                f"Daily greetings ({summary['date']}): sent={summary['sent']} failed={summary['failed']} skipped={summary['skipped']}"
            )
        )
