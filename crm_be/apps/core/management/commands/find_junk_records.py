"""
List (and optionally archive) junk / keyboard-mash test records.

    python manage.py find_junk_records                      # dry run, every tenant
    python manage.py find_junk_records --tenant acme
    python manage.py find_junk_records --models crm.Lead,masters.Party
    python manage.py find_junk_records --apply              # archive exact matches
    python manage.py find_junk_records --apply --include-heuristic

QA found demo-looking screens full of strings such as ``hththt`` or
``sdcdcdscdsc`` (BUG-098). This scans the name-like fields (name, title,
subject, company name ...) of every tenant-owned model and reports rows whose
value is

* **exact** -- one of the strings QA listed (``JUNK_VALUES``), or
* **heuristic** -- a single lowercase word that looks like a keyboard mash
  (only one or two distinct letters, or no vowels at all).

Nothing changes without ``--apply``. With it, rows are *soft-deleted*
(``deleted_at``), never removed, and only the exact matches unless
``--include-heuristic`` is given. A row another live record still points at
(an invoice's party, a task's project ...) is left alone and reported as in
use, so archiving never hides something real.
"""
import re

from django.apps import apps
from django.core.management.base import BaseCommand, CommandError
from django.db import models, transaction

from apps.core.tenancy import tenant_context

#: The strings QA reported on the shared demo box (SOLVE_BUGS.md BUG-098).
JUNK_VALUES = frozenset({
    "hththt", "jkii", "hyhyh", "koooi", "sdcdcdscdsc", "gjhjh", "jygjyjy",
    "adsa", "uuuyuuuu", "ggtth", "rgrg", "aas", "vfv", "gfbgfbnh",
})

#: Reported but never archived here: a login or role has its own off-boarding
#: (sessions, permissions) in Administration.
REVIEW_ONLY = frozenset({"accounts.User", "accounts.Role"})

#: Fields that hold a record's human-readable name.
NAME_FIELDS = (
    "name", "title", "subject", "company_name", "company", "display_name",
    "full_name", "legal_name", "item_name", "party_name", "label",
)

_WORD = re.compile(r"^[a-z]{3,16}$")


def classify(value):
    """``"exact"``, ``"heuristic"`` or ``None`` for one field value."""
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    if text.lower() in JUNK_VALUES:
        return "exact"
    # Only a single, all-lowercase word is judged: names, codes ("GST",
    # "HR") and anything with digits or spaces are left to people.
    if not _WORD.match(text):
        return None
    letters = set(text)
    if len(text) >= 4 and len(letters) <= 2:
        return "heuristic"  # hyhyh, uuuu, rgrg
    if len(text) >= 4 and not letters & set("aeiouy"):
        return "heuristic"  # gjhjh, sdcdcdscdsc
    return None


def candidate_models(only=None):
    """Tenant-owned models with soft delete and at least one name-like field."""
    picked = []
    for model in apps.get_models():
        meta = model._meta
        if meta.abstract or meta.proxy or not meta.managed:
            continue
        label = f"{meta.app_label}.{meta.object_name}"
        if only and label not in only:
            continue
        names = {f.name for f in meta.get_fields()}
        if "client" not in names or "deleted_at" not in names:
            continue
        fields = [
            f.name for f in meta.get_fields()
            if f.name in NAME_FIELDS and isinstance(f, (models.CharField, models.TextField))
        ]
        if fields:
            picked.append((label, model, fields))
    return sorted(picked, key=lambda item: item[0])


def live_references(obj):
    """How many live rows still point at ``obj`` through a foreign key."""
    count = 0
    for rel in obj._meta.related_objects:
        if not (rel.one_to_many or rel.one_to_one):
            continue
        related = rel.related_model
        qs = related._default_manager.filter(**{rel.field.name: obj.pk})
        if any(f.name == "deleted_at" for f in related._meta.get_fields()):
            qs = qs.filter(deleted_at__isnull=True)
        count += qs.count()
    return count


class Command(BaseCommand):
    help = "List junk / test-looking records (dry run); --apply archives them (soft delete)."

    def add_arguments(self, parser):
        parser.add_argument("--tenant", help="Only this tenant slug (default: every tenant).")
        parser.add_argument(
            "--models",
            help="Comma-separated app_label.Model list to scan (default: every tenant model "
                 "with a name-like field).",
        )
        parser.add_argument(
            "--apply", action="store_true",
            help="Soft-delete the matches that nothing else uses. Default is a dry run.",
        )
        parser.add_argument(
            "--include-heuristic", action="store_true",
            help="With --apply, also archive heuristic matches (default: exact matches only).",
        )

    def handle(self, *args, **options):
        from apps.accounts.models import Client

        clients = Client.objects.all().order_by("slug")
        if options["tenant"]:
            clients = clients.filter(slug=options["tenant"])
            if not clients.exists():
                raise CommandError(f"No tenant '{options['tenant']}'.")

        only = None
        if options["models"]:
            only = {m.strip() for m in options["models"].split(",") if m.strip()}
        targets = candidate_models(only)
        if only:
            unknown = only - {label for label, _, _ in targets}
            if unknown:
                raise CommandError(
                    "Not a tenant model with a name field: " + ", ".join(sorted(unknown))
                )

        apply = options["apply"]
        kinds = {"exact", "heuristic"} if options["include_heuristic"] else {"exact"}
        found = archived = in_use = 0
        for client in clients:
            with tenant_context(client.id, push_to_db=False):
                for label, model, fields in targets:
                    for obj in model._default_manager.filter(
                        client_id=client.id, deleted_at__isnull=True
                    ).order_by("pk"):
                        hits = [(f, classify(getattr(obj, f, None))) for f in fields]
                        hits = [(f, kind) for f, kind in hits if kind]
                        if not hits:
                            continue
                        found += 1
                        field, kind = hits[0]
                        value = getattr(obj, field)
                        review_only = label in REVIEW_ONLY
                        refs = 0 if review_only else live_references(obj)
                        note = f" [in use by {refs} record(s)]" if refs else ""
                        if review_only:
                            note = " [review in Administration]"
                        self.stdout.write(
                            f"{client.slug}\t{label}\t{obj.pk}\t{field}={value!r}\t{kind}{note}"
                        )
                        if not apply or kind not in kinds or review_only:
                            continue
                        if refs:
                            in_use += 1
                            continue
                        with transaction.atomic():
                            obj.soft_delete()
                        archived += 1

        self.stdout.write(f"{found} junk-looking record(s) found.")
        if apply:
            self.stdout.write(
                f"{archived} archived (soft-deleted); {in_use} left alone because they are in use."
            )
        else:
            self.stdout.write(self.style.WARNING(
                "Dry run: nothing was changed. Re-run with --apply to archive the exact matches."
            ))
