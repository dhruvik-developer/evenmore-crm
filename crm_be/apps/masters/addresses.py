"""Saved party addresses (Sales upgrade §5).

One shape for an address everywhere it travels -- the ``PartyAddress`` row,
the JSON snapshot on a sales document (``billing_address`` /
``shipping_address``) and the print payload:

    {label, contactPerson, companyName, line1, line2, city, state, pincode,
     country, mobile, gstin}

The pre-existing JSON keys (``line1``, ``line2``, ``city``, ``state``,
``pincode``) are unchanged, so every address already stored on a party or a
document still reads correctly; the new keys are additive.
"""
from django.db import transaction
from django.utils import timezone

#: model field -> JSON key
FIELD_TO_KEY = {
    "contact_person": "contactPerson",
    "company_name": "companyName",
    "line1": "line1",
    "line2": "line2",
    "city": "city",
    "state": "state",
    "pincode": "pincode",
    "country": "country",
    "mobile": "mobile",
    "gstin": "gstin",
}
#: Spellings accepted on input for each model field.
_ALIASES = {
    "contact_person": ("contactPerson", "contact_person", "contactName", "attention"),
    "company_name": ("companyName", "company_name", "company"),
    "line1": ("line1", "addressLine1", "address_line1", "address1", "street"),
    "line2": ("line2", "addressLine2", "address_line2", "address2"),
    "city": ("city",),
    "state": ("state",),
    "pincode": ("pincode", "pinCode", "pin_code", "postalCode", "postal_code", "zip"),
    "country": ("country",),
    "mobile": ("mobile", "phone", "mobileNumber", "mobile_number"),
    "gstin": ("gstin", "GSTIN"),
}
#: The keys that make an address an address (a bare country is not one).
_SUBSTANTIVE = ("contact_person", "company_name", "line1", "line2", "city", "state", "pincode", "mobile", "gstin")


def _clean(value):
    if value is None:
        return ""
    return str(value).strip()


def fields_from_dict(address):
    """Model field values from an address dict in any accepted spelling."""
    address = address if isinstance(address, dict) else {}
    out = {}
    for field, aliases in _ALIASES.items():
        for alias in aliases:
            if alias in address and address[alias] not in (None, ""):
                out[field] = _clean(address[alias])
                break
        else:
            out[field] = ""
    return out


def normalize_address(address):
    """The canonical JSON shape of ``address``; unknown keys are kept as-is.

    Keeping unknown keys means a snapshot written by an older screen loses
    nothing when it passes through here.
    """
    if not isinstance(address, dict):
        return {}
    values = fields_from_dict(address)
    known_aliases = {alias for aliases in _ALIASES.values() for alias in aliases}
    out = {k: v for k, v in address.items() if k not in known_aliases}
    for field, key in FIELD_TO_KEY.items():
        if values[field] or key in ("line1", "line2", "city", "state", "pincode"):
            out[key] = values[field]
    if values["gstin"]:
        out["gstin"] = values["gstin"].upper()
    return out


def is_blank(address):
    values = fields_from_dict(address)
    return not any(values[field] for field in _SUBSTANTIVE)


def same_address(a, b):
    """Equal on the substantive fields, ignoring spelling and whitespace."""
    fa, fb = fields_from_dict(a or {}), fields_from_dict(b or {})
    return all(fa[f].lower() == fb[f].lower() for f in FIELD_TO_KEY)


def address_dict(row):
    """A ``PartyAddress`` as the document-snapshot JSON."""
    out = {key: getattr(row, field) or "" for field, key in FIELD_TO_KEY.items()}
    if row.label:
        out["label"] = row.label
    out["partyAddressId"] = str(row.id)
    return out


def apply_fields(row, address):
    for field, value in fields_from_dict(address).items():
        if field == "country":
            setattr(row, field, value or "India")
            continue
        if field == "gstin":
            value = value.upper()
        setattr(row, field, value or None)


@transaction.atomic
def sync_party_mirror_addresses(party, user=None):
    """Mirror the party master's billing / shipping address into rows.

    Never touches the party itself. Called after a party is created or
    updated. A blank master address removes its mirror; the first mirror a
    party gets becomes its primary (default delivery) address when it has none.
    """
    from .models import Party, PartyAddress

    # Serialise concurrent saves of the same party's address book.
    Party.objects.select_for_update().filter(pk=party.pk).first()
    rows = {
        row.source: row
        for row in PartyAddress.objects.filter(
            party=party,
            deleted_at__isnull=True,
            source__in=[PartyAddress.SOURCE_PARTY_BILLING, PartyAddress.SOURCE_PARTY_SHIPPING],
        )
    }
    billing = party.billing_address or {}
    shipping = party.shipping_address or {}
    wanted = {}
    if not is_blank(billing):
        wanted[PartyAddress.SOURCE_PARTY_BILLING] = (billing, "Registered address")
    if not is_blank(shipping) and not same_address(shipping, billing):
        wanted[PartyAddress.SOURCE_PARTY_SHIPPING] = (shipping, "Shipping address")

    now = timezone.now()
    for source, row in rows.items():
        if source not in wanted:
            row.deleted_at = now
            row.deleted_by = user
            row.is_primary = False
            row.save(update_fields=["deleted_at", "deleted_by", "is_primary", "updated_at"])

    for source, (address, label) in wanted.items():
        row = rows.get(source)
        if row is None:
            row = PartyAddress(client_id=party.client_id, party=party, source=source, label=label, created_by=user)
        apply_fields(row, address)
        if not row.company_name:
            row.company_name = party.name
        if not row.gstin and source == PartyAddress.SOURCE_PARTY_BILLING and party.gstin:
            row.gstin = party.gstin
        if not row.mobile and party.phone:
            row.mobile = party.phone
        row.updated_by = user
        row.save()

    ensure_primary(party)


def ensure_primary(party):
    """Give ``party`` a primary address when it has rows but none is primary.

    Preference: the party's own shipping address (which is what new documents
    defaulted to before saved addresses existed), then the registered one,
    then the most used saved address.
    """
    from .models import PartyAddress

    live = PartyAddress.objects.filter(party=party, deleted_at__isnull=True)
    if live.filter(is_primary=True).exists():
        return
    for source in (PartyAddress.SOURCE_PARTY_SHIPPING, PartyAddress.SOURCE_PARTY_BILLING):
        row = live.filter(source=source).first()
        if row is not None:
            break
    else:
        row = live.order_by("-use_count", "created_at").first()
    if row is not None:
        row.is_primary = True
        row.save(update_fields=["is_primary", "updated_at"])


@transaction.atomic
def set_primary(row):
    from .models import PartyAddress

    PartyAddress.objects.select_for_update().filter(party_id=row.party_id, deleted_at__isnull=True)
    PartyAddress.objects.filter(
        party_id=row.party_id, is_primary=True, deleted_at__isnull=True
    ).exclude(pk=row.pk).update(is_primary=False, updated_at=timezone.now())
    row.is_primary = True
    row.save(update_fields=["is_primary", "updated_at"])
    return row


def primary_address(party):
    """The party's default delivery address as a snapshot dict, or None."""
    from .models import PartyAddress

    if party is None:
        return None
    row = PartyAddress.objects.filter(party=party, is_primary=True, deleted_at__isnull=True).first()
    return address_dict(row) if row else None


def record_use(client_id, party_id, address_id):
    """Count one use of a saved address (drives "frequently used")."""
    from django.db.models import F

    from .models import PartyAddress

    if not address_id or not party_id:
        return
    try:
        PartyAddress.objects.filter(
            client_id=client_id, party_id=party_id, pk=address_id, deleted_at__isnull=True
        ).update(use_count=F("use_count") + 1, last_used_at=timezone.now())
    except Exception:  # pragma: no cover - a malformed id is simply not counted
        pass


@transaction.atomic
def save_as_party_address(*, party, address, label=None, user=None, make_primary=False, frequent=True):
    """Store a document's address as a new saved address of ``party``.

    The explicit "save as new party address" action -- the only path by which
    a transaction's address reaches the party's address book. The party's own
    master fields are never written.
    """
    from .models import PartyAddress

    existing = [
        row for row in PartyAddress.objects.filter(party=party, deleted_at__isnull=True)
        if same_address(address_dict(row), address)
    ]
    if existing:
        row = existing[0]
    else:
        row = PartyAddress(
            client_id=party.client_id, party=party, source=PartyAddress.SOURCE_SAVED,
            label=(label or "").strip() or None, created_by=user, is_frequent=frequent,
        )
        apply_fields(row, address)
        row.updated_by = user
        row.save()
    if make_primary:
        set_primary(row)
    else:
        ensure_primary(party)
    return row
