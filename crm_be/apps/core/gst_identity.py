"""
Which GSTIN, state and PAN a printed document shows (owner decision 4).

Display only. Nothing here feeds the GST maths: the CGST+SGST vs IGST split is
still ``apps.sales.services.is_intra_state`` (company state vs the document's
place of supply), and totals are whatever ``recalculate_document`` stored.

**Our side** (the seller on a sales document, the buyer on a purchase one):

1. the GSTIN of the branch / location the document carries -- its own
   ``location``, else the location it inherits (an invoice's delivery challan,
   a debit note's bill, a bill's goods receipt), walking up to a parent
   location that has one;
2. else the company profile GSTIN;
3. else none (``source == "none"``) -- the print preview warns, the printed
   page shows nothing.

State / state code follow the same registration. PAN is per legal entity, so it
is the company PAN, else the PAN embedded in the resolved GSTIN.

**The party** (buyer on sales, vendor on purchase):

1. the GSTIN frozen on the document (``party_gstin``), then the GSTIN on the
   document's billing-address snapshot;
2. else the party master's GSTIN, then its billing address's GSTIN;
3. else none (``source == "unregistered"``) -- printed as "Unregistered".

Every lookup goes through a per-request ``cache`` dict (the serializer
context), so a list page costs one company-profile and one location query, not
one per row.
"""
from .gst import CODE_TO_STATE, normalize_state

#: Our side resolved from...
SOURCE_LOCATION = "location"
SOURCE_COMPANY = "company"
SOURCE_NONE = "none"
#: The party side resolved from...
SOURCE_DOCUMENT = "document"
SOURCE_DOCUMENT_ADDRESS = "document_address"
SOURCE_PARTY = "party"
SOURCE_PARTY_ADDRESS = "party_address"
SOURCE_UNREGISTERED = "unregistered"

_MAX_PARENT_DEPTH = 10


def _clean(value):
    text = str(value or "").strip().upper()
    return text or None


def _state_from(state=None, gstin=None):
    """``(name, code)`` from an explicit state, else the GSTIN's prefix."""
    name, code = normalize_state(state)
    if code:
        return name, code
    if gstin and gstin[:2].isdigit() and gstin[:2] in CODE_TO_STATE:
        return CODE_TO_STATE[gstin[:2]], gstin[:2]
    return (name or None), None


def location_state(location):
    """``(name, code)`` of a location's GST registration (blank state -> GSTIN prefix)."""
    if location is None:
        return None, None
    return _state_from(getattr(location, "state", None), _clean(getattr(location, "gstin", None)))


# -- per-request caches ------------------------------------------------------
def _cache_get(cache, key, loader):
    if cache is None:
        return loader()
    if key not in cache:
        cache[key] = loader()
    return cache[key]


def _company(client_id, cache):
    from .models import CompanyProfile

    def load():
        profile = CompanyProfile.objects.filter(client_id=client_id).first()
        if profile is None:
            return {}
        return {
            "name": profile.trade_name or profile.legal_name or "",
            "legalName": profile.legal_name or "",
            "gstin": _clean(profile.gstin),
            "pan": _clean(profile.pan),
            "state": profile.state or "",
            "stateCode": profile.state_code or "",
            "address": profile.address or {},
        }

    return _cache_get(cache, ("gst_identity.company", client_id), load)


def _locations(client_id, cache):
    """``{id: row}`` of the tenant's locations, or ``{}`` when none has a GSTIN.

    The empty dict short-circuits every fallback lookup below, so tenants that
    never set a branch GSTIN pay a single query per request.
    """
    from apps.masters.models import Location

    def load():
        rows = list(
            Location.objects.filter(client_id=client_id, deleted_at__isnull=True).values(
                "id", "name", "code", "gstin", "state", "parent_id", "address"
            )
        )
        if not any(_clean(row["gstin"]) for row in rows):
            return {}
        return {row["id"]: row for row in rows}

    return _cache_get(cache, ("gst_identity.locations", client_id), load)


def _inherited_location_id(document, cache):
    """The location a document without its own inherits for GST display."""
    from django.apps import apps as django_apps

    label = document._meta.label
    if label == "sales.SalesInvoice" and document.delivery_challan_id:
        model = django_apps.get_model("sales", "DeliveryChallan")
        key = ("gst_identity.dc_location", document.delivery_challan_id)
        return _cache_get(
            cache, key,
            lambda: model.objects.filter(pk=document.delivery_challan_id).values_list("location_id", flat=True).first(),
        )
    if label == "purchase.PurchaseReturn" and document.purchase_bill_id:
        bill_model = django_apps.get_model("purchase", "PurchaseBill")
        key = ("gst_identity.bill_location", document.purchase_bill_id)
        bill_location = _cache_get(
            cache, key,
            lambda: bill_model.objects.filter(pk=document.purchase_bill_id).values_list("location_id", flat=True).first(),
        )
        if bill_location:
            return bill_location
        return _receipt_location_id(document.purchase_bill_id, cache)
    if label == "purchase.PurchaseBill":
        return _receipt_location_id(document.pk, cache)
    return None


def _receipt_location_id(bill_id, cache):
    """Purchase module removed."""
    return None


def _registered_location(document, cache):
    """The nearest location (self, then parents) of the document with a GSTIN."""
    locations = _locations(document.client_id, cache)
    if not locations:
        return None
    location_id = getattr(document, "location_id", None) or _inherited_location_id(document, cache)
    seen = set()
    while location_id and location_id not in seen and len(seen) < _MAX_PARENT_DEPTH:
        seen.add(location_id)
        row = locations.get(location_id)
        if row is None:
            return None
        if _clean(row["gstin"]):
            return row
        location_id = row["parent_id"]
    return None


# -- resolution --------------------------------------------------------------
def resolve_our_identity(document, cache=None):
    """Our GSTIN / state / PAN / address for this document (see module doc)."""
    company = _company(document.client_id, cache)
    location = _registered_location(document, cache)
    if location is not None:
        gstin = _clean(location["gstin"])
        state, code = _state_from(location["state"], gstin)
        source = SOURCE_LOCATION
        address = location["address"] or company.get("address") or {}
    elif company.get("gstin"):
        gstin = company["gstin"]
        state, code = _state_from(company.get("state"), gstin)
        source = SOURCE_COMPANY
        address = company.get("address") or {}
    else:
        gstin = None
        state, code = _state_from(company.get("state"))
        source = SOURCE_NONE
        address = company.get("address") or {}
    if not code and company.get("stateCode") and source != SOURCE_LOCATION:
        code = str(company["stateCode"])
    pan = company.get("pan") or (gstin[2:12] if gstin and len(gstin) == 15 else None)
    return {
        "name": company.get("legalName") or company.get("name") or "",
        "gstin": gstin,
        "state": state or "",
        "stateCode": code or "",
        "pan": pan,
        "address": address,
        "source": source,
        "locationId": str(location["id"]) if location else None,
        "locationName": location["name"] if location else None,
    }


def resolve_party_identity(document, cache=None):
    """The counter-party's GSTIN / state / address (see module doc)."""
    party = getattr(document, "party", None) if getattr(document, "party_id", None) else None
    doc_address = document.billing_address if isinstance(document.billing_address, dict) else {}
    party_address = (
        party.billing_address if party is not None and isinstance(party.billing_address, dict) else {}
    )
    candidates = [
        (document.party_gstin, SOURCE_DOCUMENT),
        (doc_address.get("gstin"), SOURCE_DOCUMENT_ADDRESS),
        (getattr(party, "gstin", None), SOURCE_PARTY),
        (party_address.get("gstin"), SOURCE_PARTY_ADDRESS),
    ]
    gstin, source = next(((_clean(v), s) for v, s in candidates if _clean(v)), (None, SOURCE_UNREGISTERED))
    address = doc_address or party_address or {}
    state, code = _state_from(address.get("state") or getattr(party, "place_of_supply", None))
    if gstin:
        # The registration's own state wins over a free-text address state.
        state, code = _state_from(None, gstin) if gstin[:2] in CODE_TO_STATE else (state, code)
    return {
        "name": document.party_name or getattr(party, "name", "") or "",
        "gstin": gstin,
        "state": state or "",
        "stateCode": code or "",
        "pan": _clean(getattr(party, "pan", None)) or (gstin[2:12] if gstin and len(gstin) == 15 else None),
        "address": address,
        "source": source,
        "registered": bool(gstin),
    }


def document_tax_parties(document, cache=None):
    """``{"seller": ..., "buyer": ...}`` for a sales or purchase document.

    A sales document is sold by us to the party; a purchase document (PO,
    bill, debit note) is sold by the party (vendor) to us.
    """
    ours = resolve_our_identity(document, cache)
    theirs = resolve_party_identity(document, cache)
    if document._meta.app_label == "purchase":
        return {"seller": theirs, "buyer": ours, "ours": "buyer"}
    return {"seller": ours, "buyer": theirs, "ours": "seller"}
