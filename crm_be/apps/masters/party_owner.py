"""Customer ownership: which sales person's account a customer sits in.

Rules (client request 2026-12-03, "tag a party with user"):

* ``Party.owner`` is the sales person. A sales-scoped user
  (:func:`apps.crm.access.is_sales_scoped` -- the default Sales Person and
  Telecaller roles) sees only the customers they own **plus the unassigned
  ones**, so nothing disappears for anyone until it has been assigned.
  Vendors are never scoped; a ``Both`` party is scoped as a customer.
* Everyone else (managers, admins, accounts, stores, PMs) sees every party and
  can narrow the list with ``?owner=<user id>`` / ``?owner=me`` /
  ``?owner=none``.
* A sales-scoped user creating a customer without an owner owns it. They may
  take an unassigned customer into their own account but never hand one to
  someone else (or release it); reassigning is for users who can edit parties
  and are not sales-scoped.
"""
import uuid

from django.db.models import Q

from apps.core.exceptions import PermissionDenied, ValidationFailed
from apps.core.permissions import is_portal_customer

CUSTOMER_TYPES = ("Customer", "Both")


def _is_sales_scoped(user):
    from apps.crm.access import is_sales_scoped

    return is_sales_scoped(user)


def visible_q(user):
    """Parties a sales-scoped ``user`` may see: vendors, their own customers
    and unassigned customers."""
    return ~Q(type__in=CUSTOMER_TYPES) | Q(owner=user) | Q(owner__isnull=True)


def scope_parties(queryset, user):
    if _is_sales_scoped(user):
        return queryset.filter(visible_q(user))
    return queryset


def filter_by_owner(queryset, value, user):
    """``?owner=me`` / ``?owner=none`` / ``?owner=<user id>``."""
    value = (value or "").strip()
    if not value or value.lower() == "all":
        return queryset
    lowered = value.lower()
    if lowered == "me":
        return queryset.filter(owner=user)
    if lowered in ("none", "unassigned", "null"):
        return queryset.filter(owner__isnull=True)
    try:
        owner_id = uuid.UUID(value)
    except ValueError:
        raise ValidationFailed(
            "Unknown owner filter.",
            field_errors={"owner": ["Use 'me', 'none' or a user id."]},
        )
    return queryset.filter(owner_id=owner_id)


def apply_owner_rules(serializer, user, instance=None):
    """Default and guard ``owner`` on a party write (mutates validated_data)."""
    data = serializer.validated_data
    scoped = _is_sales_scoped(user)
    current_id = instance.owner_id if instance is not None else None

    if instance is None and data.get("owner") is None and scoped:
        if data.get("type", "Customer") in CUSTOMER_TYPES:
            data["owner"] = user
        return

    if "owner" not in data:
        return
    new = data["owner"]
    new_id = new.pk if new is not None else None
    if new_id == current_id:
        return
    if new is not None and is_portal_customer(new):
        raise ValidationFailed(
            "A customer portal login cannot own customers.",
            field_errors={"ownerId": ["Pick a staff member."]},
        )
    if scoped and new_id != user.pk:
        raise PermissionDenied(
            "Only a sales manager can assign a customer to someone else.",
            code="PARTY_OWNER_LOCKED",
        )


def owner_options(user):
    """Payload for ``GET /parties/owner-options/`` -- staff ids and names only.

    Customer portal logins never see the staff list."""
    from apps.accounts.models import User

    if is_portal_customer(user) or getattr(user, "party_id", None):
        raise PermissionDenied("The owner list is only available to staff.")

    staff = (
        User.objects.filter(client_id=user.client_id, deleted_at__isnull=True, status="Active", is_superuser=False)
        .exclude(role__code="CU")
        .exclude(party__isnull=False)
        .order_by("name")
        .values("id", "name")
    )
    return {
        "results": [{"id": str(row["id"]), "name": row["name"]} for row in staff],
        "me": str(user.pk),
        "canAssign": not _is_sales_scoped(user),
    }


def owner_display_name(user):
    if user is None:
        return None
    return (getattr(user, "name", None) or getattr(user, "email", None) or "").strip() or None
