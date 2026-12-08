"""Merge duplicate item categories (BUG-097). DRY-RUN unless ``--apply``.

Two active categories are duplicates when they belong to the same tenant and
the same item type and their names match case-insensitively once whitespace is
collapsed ("Mild Steel" / "mild  steel "). Category names are unique *per item
type* by design (the same "Mild Steel" may sit under both "Sheet" and "Rod"),
so names that repeat across different item types are only listed, never merged.

For each duplicate group the keeper is the category with the most items, then
the oldest. Everything that points at a duplicate (items, custom fields, BOM
parts, material grades, part requests, QC standards) is moved to the keeper;
a row that would collide with one the keeper already has (e.g. the same BOM
part twice) is left on the duplicate and reported. The duplicate is then
soft-deleted (``deleted_at``), so nothing is lost and it can be restored.

    python manage.py merge_duplicate_categories                 # report only
    python manage.py merge_duplicate_categories --tenant acme   # one tenant
    python manage.py merge_duplicate_categories --apply         # do it
"""

from collections import defaultdict

from django.core.management.base import BaseCommand
from django.db import IntegrityError, transaction
from django.db.models import Count, Q
from django.utils import timezone

from apps.masters.models import ItemCategory
from apps.masters.serializers import normalize_category_name


def _reverse_relations():
    """(model, fk field name) for every FK that points at ItemCategory."""
    rels = []
    for rel in ItemCategory._meta.get_fields(include_hidden=True):
        if rel.auto_created and not rel.concrete and (rel.one_to_many or rel.one_to_one):
            rels.append((rel.related_model, rel.field.name))
    return rels


class Command(BaseCommand):
    help = "Merge duplicate item categories (same tenant + item type + name, case-insensitive). Dry-run unless --apply."

    def add_arguments(self, parser):
        parser.add_argument("--apply", action="store_true", help="Actually merge. Without it nothing is written.")
        parser.add_argument("--tenant", help="Only this tenant (client slug).")

    def handle(self, *args, **opts):
        apply = opts["apply"]
        qs = ItemCategory.objects.filter(deleted_at__isnull=True).select_related("client", "item_type").annotate(
            n_items=Count("items", filter=Q(items__deleted_at__isnull=True))
        )
        if opts.get("tenant"):
            qs = qs.filter(client__slug=opts["tenant"])

        groups = defaultdict(list)
        cross_type = defaultdict(set)
        for cat in qs:
            key = normalize_category_name(cat.name).casefold()
            groups[(cat.client_id, cat.item_type_id, key)].append(cat)
            cross_type[(cat.client_id, key)].add(cat.item_type.name if cat.item_type else "(no item type)")

        dup_groups = [cats for cats in groups.values() if len(cats) > 1]
        mode = "APPLY" if apply else "DRY-RUN (pass --apply to merge)"
        self.stdout.write(f"[{mode}] {len(dup_groups)} duplicate group(s) found.")

        relations = _reverse_relations()
        merged = 0
        for cats in sorted(dup_groups, key=lambda g: (g[0].client.slug, g[0].name.casefold())):
            cats.sort(key=lambda c: (-c.n_items, c.created_at))
            keeper, dups = cats[0], cats[1:]
            type_label = keeper.item_type.name if keeper.item_type else "(no item type)"
            self.stdout.write(
                f"- {keeper.client.slug} / {type_label}: keep '{keeper.name}' [{keeper.code}, {keeper.n_items} items]; "
                f"merge {', '.join(f'{d.name!r} [{d.code}, {d.n_items} items]' for d in dups)}"
            )
            if not apply:
                continue
            for dup in dups:
                with transaction.atomic():
                    for model, field in relations:
                        manager = getattr(model, "all_objects", model._default_manager)
                        for row in manager.filter(**{field: dup}):
                            try:
                                with transaction.atomic():
                                    setattr(row, field, keeper)
                                    row.save(update_fields=[field])
                            except IntegrityError:
                                self.stdout.write(
                                    f"    left {model.__name__} {row.pk} on {dup.code} (keeper already has it)"
                                )
                    dup.deleted_at = timezone.now()
                    dup.save(update_fields=["deleted_at", "updated_at"])
                    merged += 1

        shared_names = {k: v for k, v in cross_type.items() if len(v) > 1}
        if shared_names:
            self.stdout.write(
                f"Info: {len(shared_names)} name(s) are used under more than one item type "
                "(allowed by design, not merged):"
            )
            for (client_id, key), types in sorted(shared_names.items(), key=lambda kv: kv[0][1]):
                self.stdout.write(f"  '{key}': {', '.join(sorted(types))}")

        if apply:
            self.stdout.write(self.style.SUCCESS(f"Merged {merged} duplicate categor{'y' if merged == 1 else 'ies'}."))
        else:
            self.stdout.write("Nothing was changed.")
