"""
Won lead -> customer (upgrade spec section 11).

When a lead is won -- moved to a stage with ``is_won``, a deal of it won, or
the Mark as Won action -- it is linked to a customer ``Party`` in the same
transaction: an existing customer of the same tenant when one matches on
GSTIN, then mobile number, then email; otherwise a new ``Customer``. A
matched party is linked as it is -- nothing on it is overwritten.

The lead records ``conversion_date`` and ``converted_by``; ``party`` is the
customer link. Winning the lead again (after a reopen) links the same
customer and keeps the first conversion date: it is idempotent.

Lead fields that have no column on ``Party`` (PAN, industry, lead source,
assigned employee, remarks) stay on the lead, which the customer links back
to, and are listed in the conversion's audit entry.
"""
import re

from django.db import transaction
from django.db.models import CharField, F, Func, Value
from django.utils import timezone

from apps.core.audit import record_audit
from apps.core.numbering import allocate_number

from .models import Deal, Form, Lead

#: Custom lead-form fields (matched on their id or label) that carry values a
#: customer record needs but the lead has no column for.
CUSTOM_FIELD_ALIASES = {
    "gstin": {"gstin", "gst", "gstno", "gstnumber", "gstinnumber", "gstinno"},
    "pan": {"pan", "panno", "pannumber", "pancard"},
    "address": {"address", "addressline", "addressline1", "streetaddress", "billingaddress", "fulladdress"},
    "pincode": {"pincode", "pin", "pinno", "postalcode", "zipcode", "zip"},
    "remarks": {"remarks", "remark", "notes", "note", "comments", "comment"},
}


def _key(value):
    return re.sub(r"[^a-z0-9]", "", str(value or "").lower())


def _digits(value):
    return re.sub(r"\D", "", str(value or ""))


def mobile_key(value):
    """The last ten digits -- ``+91 98765 43210`` and ``09876543210`` match."""
    digits = _digits(value)
    return digits[-10:] if len(digits) >= 10 else None


def lead_custom_fields(lead):
    """``{gstin, pan, address, pincode, remarks}`` from the lead's form answers."""
    values = lead.custom_values or {}
    if not values:
        return {}
    labels = {}
    for schema in Form.objects.filter(
        client_id=lead.client_id, kind="lead", deleted_at__isnull=True
    ).values_list("schema", flat=True):
        for section in (schema or {}).get("sections") or []:
            for field in section.get("fields") or []:
                if isinstance(field, dict) and field.get("id"):
                    labels[field["id"]] = field.get("label")
    found = {}
    for field_id, value in values.items():
        if value in (None, "") or isinstance(value, (dict, list)):
            continue
        for key in (_key(field_id), _key(labels.get(field_id))):
            for target, names in CUSTOM_FIELD_ALIASES.items():
                if key in names and target not in found:
                    found[target] = str(value).strip()
    return found


def _valid_gstin(value):
    from rest_framework import serializers

    from apps.masters.party_validators import validate_party_gstin

    if not value:
        return None
    try:
        return validate_party_gstin(value)
    except serializers.ValidationError:
        return None


def find_matching_customer(client_id, *, gstin=None, phone=None, email=None):
    """``(party, matched_on)`` -- GSTIN first, then mobile, then email.

    Only this tenant's live parties are searched. GSTIN is unique per tenant
    across every party type, so it is matched on all of them; mobile and email
    only on customers.
    """
    from apps.masters.models import Party

    live = Party.objects.filter(client_id=client_id, deleted_at__isnull=True)
    customers = live.filter(type__in=["Customer", "Both"])
    if gstin:
        party = live.filter(gstin__iexact=gstin.strip()).order_by("created_at").first()
        if party is not None:
            return party, "gstin"
    mobile = mobile_key(phone)
    if mobile:
        party = (
            customers.exclude(phone__isnull=True)
            .annotate(
                phone_digits=Func(
                    F("phone"), Value(r"\D"), Value(""), Value("g"), function="regexp_replace",
                    output_field=CharField(),
                )
            )
            .filter(phone_digits__endswith=mobile)
            .order_by("created_at")
            .first()
        )
        if party is not None:
            return party, "mobile"
    if email and email.strip():
        party = customers.filter(email__iexact=email.strip()).order_by("created_at").first()
        if party is not None:
            return party, "email"
    return None, None


def _create_customer(lead, extras, gstin, actor):
    from apps.masters.models import Party, PartyContact

    address = {
        key: value
        for key, value in {
            "line1": extras.get("address"),
            "city": lead.city,
            "state": lead.state,
            "pincode": extras.get("pincode"),
            "country": lead.country,
        }.items()
        if value
    }
    party = Party.objects.create(
        client_id=lead.client_id,
        code=allocate_number(lead.client, "CUST"),
        type="Customer",
        name=lead.company or lead.name,
        phone=lead.phone or None,
        email=lead.email or None,
        gstin=gstin,
        gst_treatment="Registered Business" if gstin else "Unregistered Business",
        place_of_supply=lead.state,
        billing_address=address,
        # The customer lands in the account of the sales person who won it.
        owner_id=lead.owner_id,
        created_by=actor,
    )
    # With a company name, the lead's own name is the contact person.
    if lead.company and lead.name and lead.company.strip() != lead.name.strip():
        PartyContact.objects.create(
            client_id=lead.client_id,
            party=party,
            name=lead.name,
            role=lead.job_title,
            phone=lead.phone or None,
            email=lead.email or None,
            is_primary=True,
            created_by=actor,
        )
    return party


def claim_for_lead_owner(party, lead, user=None):
    """Put an unassigned customer into the lead owner's account.

    A customer that already has an owner keeps it -- linking a lead to an
    existing customer never moves that customer between sales people. A
    sales-scoped ``user`` may only claim customers for themselves (the same
    rule as ``masters.party_owner.apply_owner_rules``).
    """
    if party is None or party.owner_id or not lead.owner_id:
        return party
    if user is not None and getattr(user, "pk", None) != lead.owner_id:
        from apps.crm.access import is_sales_scoped

        if is_sales_scoped(user):
            return party
    from apps.masters.models import Party

    Party.objects.filter(pk=party.pk, owner__isnull=True).update(
        owner_id=lead.owner_id, updated_at=timezone.now()
    )
    party.owner_id = lead.owner_id
    return party


def link_or_create_customer(lead, *, user=None):
    """``(party, created, matched_on)`` for the lead -- no lead write.

    The customer, new or linked, is assigned to the lead's owner when it has
    no owner yet (``claim_for_lead_owner``).
    """
    actor = user if getattr(user, "is_authenticated", False) else None
    if lead.party_id:
        return claim_for_lead_owner(lead.party, lead, user), False, "linked"
    extras = lead_custom_fields(lead)
    raw_gstin = (extras.get("gstin") or "").strip().upper() or None
    party, matched_on = find_matching_customer(
        lead.client_id, gstin=raw_gstin, phone=lead.phone, email=lead.email
    )
    if party is not None:
        return claim_for_lead_owner(party, lead, user), False, matched_on
    return _create_customer(lead, extras, _valid_gstin(raw_gstin), actor), True, None


def _unmapped_summary(lead, extras):
    parts = []
    if extras.get("pan"):
        parts.append(f"PAN {extras['pan']}")
    if lead.industry:
        parts.append(f"industry {lead.industry}")
    if lead.source_id:
        parts.append(f"source {lead.source.name}")
    if lead.owner_id:
        parts.append(f"assigned to {lead.owner.name}")
    if extras.get("remarks"):
        parts.append(f"remarks: {extras['remarks']}")
    return "; ".join(parts)


@transaction.atomic
def convert_won_lead(lead, *, user=None):
    """Create or link the won lead's customer. Returns ``(party, created, matched_on)``.

    Idempotent: a lead that already has its customer keeps it, and its first
    conversion date and converter.
    """
    actor = user if getattr(user, "is_authenticated", False) else None
    original = lead
    lead = (
        Lead.objects.select_for_update(of=("self",))
        .select_related("party", "source", "owner")
        .get(pk=original.pk)
    )
    already_done = bool(lead.party_id and lead.conversion_date)
    party, created, matched_on = link_or_create_customer(lead, user=actor)
    if already_done:
        _sync_instance(original, lead)
        return party, False, "linked"

    lead.party = party
    lead.conversion_date = lead.conversion_date or timezone.now()
    lead.converted_by = lead.converted_by or actor
    lead.save(update_fields=["party", "conversion_date", "converted_by", "updated_at"])
    # The lead's deals carry the customer from now on (only where they have none).
    Deal.objects.filter(lead=lead, party__isnull=True, deleted_at__isnull=True).update(
        party=party, updated_at=timezone.now()
    )
    _sync_instance(original, lead)

    if created:
        description = f"Won: customer {party.code} {party.name} created"
    elif matched_on == "linked":
        description = f"Won: linked to its customer {party.code} {party.name}"
    else:
        description = f"Won: linked to existing customer {party.code} {party.name} (matched on {matched_on})"
    record_audit(
        client=lead.client_id,
        actor=actor,
        action="won_customer_created" if created else "won_customer_linked",
        entity_type="CrmLead",
        entity_id=lead.id,
        entity_label=lead.lead_number,
        description=description,
        comments=_unmapped_summary(lead, lead_custom_fields(lead)) or None,
    )
    return party, created, matched_on


def _sync_instance(target, source):
    """The caller's lead object reflects the conversion without a re-read."""
    if target is source:
        return
    target.party = source.party
    target.conversion_date = source.conversion_date
    target.converted_by = source.converted_by


def convert_if_won(lead, *, user=None):
    """Call after any stage change: converts a lead that is now in a won stage."""
    if lead is None or lead.deleted_at is not None:
        return None
    stage = lead.stage
    if stage is None or not stage.is_won:
        return None
    return convert_won_lead(lead, user=user)
