"""
Give existing customers an owner from the CRM lead that converted them.

    python manage.py backfill_party_owner                    # dry run, every tenant
    python manage.py backfill_party_owner --tenant sweven    # dry run, one tenant
    python manage.py backfill_party_owner --apply            # write

Only customers (``Customer`` / ``Both``) with no owner are touched; an owner
already set is never changed. The owner is the owner of the lead linked to the
customer -- the converting lead first (earliest ``conversion_date``), else the
earliest linked lead. A customer whose linked leads have different owners is
still assigned from that first lead and listed as "ambiguous" so it can be
checked by hand. Customers with no traceable lead stay unassigned (visible to
every sales person).
"""
from django.core.management.base import BaseCommand
from django.db import transaction
from django.db.models import F
from django.utils import timezone

from apps.accounts.models import Client
from apps.core.tenancy import tenant_context
from apps.crm.models import Lead
from apps.masters.models import Party
from apps.masters.party_owner import CUSTOMER_TYPES


class Command(BaseCommand):
    help = "Assign unowned customers to the owner of the lead that converted them (dry run by default)."

    def add_arguments(self, parser):
        parser.add_argument("--tenant", help="Only this tenant's slug.")
        parser.add_argument("--apply", action="store_true", help="Write the owners (default: report only).")

    def handle(self, *args, **options):
        apply = options["apply"]
        clients = Client.objects.all()
        if options["tenant"]:
            clients = clients.filter(slug=options["tenant"])

        total = untraceable = ambiguous = 0
        for client in clients.order_by("slug"):
            with tenant_context(client.id, push_to_db=False):
                assigned, missing, unclear = self._backfill_tenant(client, apply)
            total += assigned
            untraceable += missing
            ambiguous += unclear

        verb = "assigned" if apply else "would be assigned"
        self.stdout.write(self.style.SUCCESS(
            f"{total} customer(s) {verb}; {untraceable} with no traceable lead owner left unassigned; "
            f"{ambiguous} ambiguous (leads with different owners)."
        ))
        if not apply:
            self.stdout.write("Dry run -- nothing written. Re-run with --apply to save.")

    def _backfill_tenant(self, client, apply):
        parties = Party.objects.filter(
            client=client, deleted_at__isnull=True, owner__isnull=True, type__in=CUSTOMER_TYPES
        )
        party_ids = list(parties.values_list("id", flat=True))
        if not party_ids:
            return 0, 0, 0

        leads = (
            Lead.objects.filter(
                client=client,
                deleted_at__isnull=True,
                party_id__in=party_ids,
                owner__isnull=False,
                owner__deleted_at__isnull=True,
            )
            .exclude(owner__role__code="CU")
            .select_related("owner")
            # Converting lead first, then the oldest link.
            .order_by("party_id", F("conversion_date").asc(nulls_last=True), "created_at")
        )
        chosen, owners_seen = {}, {}
        for lead in leads:
            chosen.setdefault(lead.party_id, lead)
            owners_seen.setdefault(lead.party_id, set()).add(lead.owner_id)

        names = dict(parties.filter(id__in=list(chosen)).values_list("id", "name"))
        unclear = 0
        with transaction.atomic():
            for party_id, lead in chosen.items():
                flag = ""
                if len(owners_seen[party_id]) > 1:
                    unclear += 1
                    flag = "  [ambiguous]"
                self.stdout.write(
                    f"  {client.slug}: {names.get(party_id, party_id)} -> {lead.owner.name} "
                    f"(lead {lead.lead_number}){flag}"
                )
                if apply:
                    Party.objects.filter(pk=party_id, owner__isnull=True).update(
                        owner_id=lead.owner_id, updated_at=timezone.now()
                    )
        return len(chosen), len(party_ids) - len(chosen), unclear
