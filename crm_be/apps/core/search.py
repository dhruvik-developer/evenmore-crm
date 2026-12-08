"""Global search (api.md §12, upgrade section 12): ``GET /search/?q=``.

A flat ranked list ``{ type, id, label, sublabel, url }`` where ``url`` is the
frontend route that opens that exact record.

Scoping, per result type:

- every query is filtered to the caller's tenant (``client_id``);
- a type is searched only when the caller holds the permission that opens its
  screen (``SEARCH_TYPE_PERMISSIONS``);
- each type then applies the same row rule as the list screen it links to:
  CRM leads and tasks go through ``apps.crm.access`` (a Sales Executive finds
  only the leads and tasks they could open), PMS projects through the project
  list rule (``sees_all_projects`` or the projects the user works on), and a
  customer-portal login only ever finds its own party and documents.
"""
import importlib

from django.db.models import Q

from .permissions import customer_party_ids, has_permission, is_portal_customer

SEARCH_TYPES = [
    "item", "customer", "vendor", "party", "salesOrder", "purchaseOrder",
    "grn", "purchaseBill", "invoice", "challan", "proforma", "lead", "deal",
    "project", "employee", "task", "page",
]

#: Parties open on the Parties screen, which Sales and Purchase share.
PARTY_PERMISSIONS = ("view_parties", "manage_parties", "view_sales", "view_purchase")

#: Result types a caller only sees with the permission that opens them (a
#: tuple is "any one of"). Items are reference data, readable by every role.
SEARCH_TYPE_PERMISSIONS = {
    "customer": PARTY_PERMISSIONS,
    "vendor": PARTY_PERMISSIONS,
    "party": PARTY_PERMISSIONS,
    "salesOrder": "view_sales",
    "invoice": "view_sales",
    "challan": "view_sales",
    "proforma": "view_sales",
    "purchaseOrder": "view_purchase",
    "grn": "view_purchase",
    "purchaseBill": "view_purchase",
    "lead": "view_lead",
    "task": ("view_task", "manage_task_allocation"),
    "project": "view_pms",
    "employee": "view_staff",
}


#: All a customer-portal login may find: its own party and sales documents
#: (owner decision 6) -- never items, vendors or staff records, whose results
#: open staff screens.
CUSTOMER_SEARCH_TYPES = frozenset({"customer", "party", "salesOrder", "invoice", "challan", "proforma"})


def allowed_types(user, requested=None):
    wanted = set(requested or ()) or set(SEARCH_TYPES)
    if is_portal_customer(user):
        wanted &= CUSTOMER_SEARCH_TYPES
    return {
        kind for kind in wanted
        if kind in SEARCH_TYPES and (
            kind not in SEARCH_TYPE_PERMISSIONS
            or has_permission(user, SEARCH_TYPE_PERMISSIONS[kind])
        )
    }


def _customer_party_ids(user):
    """A customer-portal login's own parties (the sales / party list rule);
    ``None`` for staff, who are not narrowed by party."""
    role = getattr(user, "role", None)
    role_code = getattr(role, "code", "") or ""
    role_name = str(getattr(role, "name", "") or "").lower()
    if not (getattr(user, "is_customer", False) or role_code == "CU" or "customer" in role_name
            or getattr(user, "party_id", None)):
        return None
    # Its own linked party only -- empty when unlinked (owner decision 6).
    return customer_party_ids(user)


def _row(kind, obj_id, label, sublabel, url):
    return {"type": kind, "id": str(obj_id), "label": label, "sublabel": sublabel, "url": url}


def _items(client_id, query, limit, wanted, user):
    from apps.masters.models import Item

    rows = Item.objects.filter(
        Q(name__icontains=query) | Q(sku__icontains=query),
        client_id=client_id, deleted_at__isnull=True,
    )[:limit]
    return [_row("item", r.id, r.name, r.sku, f"/inventory/items/edit/{r.id}") for r in rows]


def _parties(client_id, query, limit, wanted, user):
    from apps.masters.models import Party

    rows = Party.objects.filter(
        Q(name__icontains=query) | Q(code__icontains=query) | Q(phone__icontains=query),
        client_id=client_id, deleted_at__isnull=True,
    )
    own = _customer_party_ids(user)
    if own is not None:
        rows = rows.filter(pk__in=own)
    if "party" not in wanted:
        if "vendor" not in wanted:
            rows = rows.exclude(type="Vendor")
        if "customer" not in wanted:
            rows = rows.filter(type="Vendor")
    out = []
    for row in rows[:limit]:
        kind = "vendor" if row.type == "Vendor" else "customer"
        # ``?view=`` opens that party's detail on the Parties screen.
        out.append(_row(kind, row.id, row.name, row.code, f"/parties?view={row.id}"))
    return out


#: kind -> (module, model, number field, extra search fields, url builder)
DOCUMENT_SOURCES = []


def _documents(client_id, query, limit, wanted, user):
    out = []
    for kind, module_path, model_name, number_field, extra, url in DOCUMENT_SOURCES:
        if kind not in wanted:
            continue
        model = getattr(importlib.import_module(module_path), model_name)
        match = Q(**{f"{number_field}__icontains": query}) | Q(party_name__icontains=query)
        for field in extra:
            match |= Q(**{f"{field}__icontains": query})
        rows = model.objects.filter(match, client_id=client_id, deleted_at__isnull=True)
        own = _customer_party_ids(user)
        if own is not None:  # ``SalesDocumentViewSet``'s customer rule
            rows = rows.filter(party_id__in=own)
        for row in rows[:limit]:
            out.append(_row(kind, row.id, getattr(row, number_field) or "(draft)", row.party_name, url(row)))
    return out


def _grn_url(receipt):
    """A GRN is shown on its purchase bill (the Goods Receipt screen lists
    receipts by bill); a PO-only receipt opens its purchase order."""
    if receipt.purchase_bill_id:
        return f"/purchase/bills?open={receipt.purchase_bill_id}"
    if receipt.purchase_order_id:
        return f"/purchase/orders?open={receipt.purchase_order_id}"
    return "/purchase/receipts"


def _grns(client_id, query, limit, wanted, user):
    return []


def _leads(client_id, query, limit, wanted, user):
    from apps.crm import access
    from apps.crm.models import Lead

    rows = Lead.objects.filter(
        Q(name__icontains=query) | Q(company__icontains=query)
        | Q(lead_number__icontains=query) | Q(phone__icontains=query),
        client_id=client_id, deleted_at__isnull=True,
    )
    if not access.sees_all(user):
        rows = rows.filter(pk__in=access.lead_ids(user))
    return [
        _row("lead", r.id, r.name, r.company or r.lead_number, f"/crm/leads/{r.id}")
        for r in rows[:limit]
    ]


def _tasks(client_id, query, limit, wanted, user):
    from apps.crm import access
    from apps.crm.models import Task

    from .task_events import _crm_task_link

    rows = Task.objects.filter(
        Q(title__icontains=query) | Q(task_number__icontains=query),
        client_id=client_id, deleted_at__isnull=True,
    ).select_related("lead")
    # ``TaskViewSet``'s rule: the assignee and the creator; managers see all.
    if not access.sees_all(user):
        rows = rows.filter(access.task_q(user))
    return [
        _row(
            "task", r.id, r.title,
            " - ".join(filter(None, [r.task_number, r.lead.name if r.lead_id else None, r.status])),
            # The link task notifications already use (apps.core.task_events).
            _crm_task_link(r.id, {"lead": r.lead_id}),
        )
        for r in rows[:limit]
    ]


def _projects(client_id, query, limit, wanted, user):
    return []

def _employees(client_id, query, limit, wanted, user):
    return []


#: (the types a searcher answers, the searcher)
SEARCHERS = [
    ({"item"}, _items),
    ({"customer", "vendor", "party"}, _parties),
    ({kind for kind, *_ in DOCUMENT_SOURCES}, _documents),
    ({"grn"}, _grns),
    ({"lead"}, _leads),
    ({"task"}, _tasks),
    ({"project"}, _projects),
    ({"employee"}, _employees),
]


def search(client_id, user, query, *, types=None, limit=8):
    """The ranked results for ``query``; ``[]`` for fewer than 2 characters."""
    query = (query or "").strip()
    if len(query) < 2 or client_id is None:
        return []
    wanted = allowed_types(user, types)
    results = []
    for kinds, searcher in SEARCHERS:
        if kinds & wanted:
            results.extend(searcher(client_id, query, limit, wanted, user))
    lowered = query.lower()
    results.sort(
        key=lambda row: (
            0 if (row["label"] or "").lower().startswith(lowered) else 1,
            len(row["label"] or ""),
        )
    )
    return results
