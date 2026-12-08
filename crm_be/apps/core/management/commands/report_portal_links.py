"""
List customer-portal logins whose party link needs an administrator's eye.

    python manage.py report_portal_links [--tenant acme]

Owner decision 6: a portal login sees its own linked party (``User.party``)
and nothing else. Until then a login also saw every party whose email, or one
of whose contacts' email, matched the login email. This report finds the
logins that relied on that, so an administrator can link them on the Users
screen (Administration > Users > Edit > Linked Customer):

- **UNLINKED**: a customer login with no party. It now sees nothing.
- **EMAIL ALSO MATCHES**: a linked login whose email also matches other
  parties. It now sees only its linked party.

Each row lists the candidate parties and where the email matched (the party's
own email, or a contact on it). Read-only: it never links, unlinks or edits
anything, and it never links by email.
"""
from collections import defaultdict

from django.core.management.base import BaseCommand, CommandError

from apps.core.permissions import is_portal_customer
from apps.core.tenancy import tenant_context


class Command(BaseCommand):
    help = "Report customer-portal logins that are unlinked or whose email matches other parties (read-only)."

    def add_arguments(self, parser):
        parser.add_argument("--tenant", help="Only this tenant slug (default: every tenant).")

    def handle(self, *args, **options):
        from apps.accounts.models import Client

        clients = Client.objects.all().order_by("slug")
        if options["tenant"]:
            clients = clients.filter(slug=options["tenant"])
            if not clients.exists():
                raise CommandError(f"No tenant '{options['tenant']}'.")

        totals = defaultdict(int)
        for client in clients:
            with tenant_context(client.id, push_to_db=False):
                self._report_tenant(client, totals)

        self.stdout.write("")
        self.stdout.write(
            f"Customer logins checked: {totals['checked']} | unlinked: {totals['unlinked']} | "
            f"linked, email also matches other parties: {totals['extra']}"
        )
        self.stdout.write(self.style.WARNING("Read-only report: nothing was changed."))

    def _report_tenant(self, client, totals):
        from apps.accounts.models import User
        from apps.masters.models import Party, PartyContact

        users = [
            u for u in User.objects.filter(client=client, deleted_at__isnull=True)
            .select_related("role", "party")
            .order_by("email")
            if is_portal_customer(u)
        ]
        if not users:
            return

        emails = {u.email.lower() for u in users if u.email}
        candidates = defaultdict(dict)  # email -> {party_id: (party, set of sources)}
        for party in Party.objects.filter(
            client=client, deleted_at__isnull=True, email__isnull=False
        ).exclude(email=""):
            key = party.email.strip().lower()
            if key in emails:
                candidates[key].setdefault(party.id, (party, set()))[1].add("party email")
        for contact in PartyContact.objects.filter(
            client=client, deleted_at__isnull=True, party__deleted_at__isnull=True,
            email__isnull=False,
        ).exclude(email="").select_related("party"):
            key = contact.email.strip().lower()
            if key in emails:
                candidates[key].setdefault(contact.party_id, (contact.party, set()))[1].add(
                    f"contact '{contact.name}'"
                )

        header_done = False
        for user in users:
            totals["checked"] += 1
            matches = candidates.get((user.email or "").lower(), {})
            others = {pid: row for pid, row in matches.items() if pid != user.party_id}
            if user.party_id and not others:
                continue
            if not header_done:
                self.stdout.write(self.style.MIGRATE_HEADING(f"Tenant {client.slug} ({client.name})"))
                header_done = True
            if user.party_id:
                totals["extra"] += 1
                linked = user.party
                self.stdout.write(
                    f"  EMAIL ALSO MATCHES  {user.email} ({user.name}) -- linked to "
                    f"{linked.code} {linked.name}; no longer sees:"
                )
            else:
                totals["unlinked"] += 1
                self.stdout.write(
                    f"  UNLINKED            {user.email} ({user.name}) -- sees nothing until linked."
                    + (" Candidates:" if others else " No party matches this email.")
                )
            for party, sources in sorted(others.values(), key=lambda row: (row[0].code or "", row[0].name)):
                self.stdout.write(
                    f"      - {party.code or '-'}  {party.name}  [{party.type}, {party.status}]  "
                    f"id={party.id}  matched by: {', '.join(sorted(sources))}"
                )
