"""
Notification delivery rules (spec §8): preferences, dedupe, channels and the
live unread count.

``apps.core.audit.notify`` stays the one entry point every module calls; this
module holds the rules it applies, so the call sites never change.
"""
import logging
from datetime import timedelta

from django.conf import settings
from django.db import transaction
from django.db.models import Count
from django.utils import timezone

logger = logging.getLogger(__name__)

WILDCARD = "*"

#: Seconds within which an identical notification to the same person about
#: the same record is a duplicate (a double click, two code paths firing).
DEFAULT_DEDUPE_SECONDS = 60

#: Types whose repeats are distinct events by design, so the time window does
#: not apply unless a caller asks for it explicitly. Chat mentions point at a
#: different message each time.
NO_WINDOW_DEDUPE_TYPES = frozenset()

#: Modules a preference can be scoped to -- the notification categories.
MODULES = [
    ("crm", "CRM"),
    ("system", "System"),
]

#: The notification types users can switch on and off. Types raised by code
#: but missing here still work and still honour the module-wide switch.
NOTIFICATION_TYPES = [
    # CRM leads, deals, tasks and follow-ups
    ("crm.lead_assigned", "crm", "Lead assigned"),
    ("crm.allocation_escalated", "crm", "Lead allocation escalated"),
    ("crm.task_assigned", "crm", "New task assigned"),
    ("crm.task_reassigned", "crm", "Task reassigned"),
    ("crm.task_forwarded", "crm", "Task forwarded"),
    ("crm.task_due_changed", "crm", "Task due date changed"),
    ("crm.task_cancelled", "crm", "Task cancelled or removed"),
    ("crm.task_due_soon", "crm", "Task due reminder"),
    ("crm.task_overdue", "crm", "Task overdue reminder"),
]


#: Customer-portal notification types (not used in standalone CRM).
CUSTOMER_NOTIFICATION_TYPES = []


def catalogue(audience="staff"):
    """The switchable modules and types for one audience: ``"staff"`` or
    ``"customer"`` (a portal login sees only its own order updates)."""
    if audience == "customer":
        types = CUSTOMER_NOTIFICATION_TYPES
        modules = [(key, label) for key, label in MODULES if key == "pms"]
    else:
        types = NOTIFICATION_TYPES
        modules = MODULES
    return {
        "modules": [{"id": key, "label": label} for key, label in modules],
        "types": [
            {"type": type_, "module": module, "label": label}
            for type_, module, label in types
        ],
        "channels": [
            {"id": "in_app", "label": "In-app", "available": True},
            {"id": "email", "label": "Email", "available": True},
            # No push provider is wired yet; the switch is stored and the
            # attempt is recorded as skipped, so turning it on later just works.
            {"id": "push", "label": "Push", "available": False},
        ],
    }


# ---------------------------------------------------------------------------
# Preferences
# ---------------------------------------------------------------------------
CATEGORY_MODULE_ALIASES = {
    "crm": "crm",
    "system": "system",
}


def normalize_module(category):
    key = str(category or "system").strip().lower()
    return CATEGORY_MODULE_ALIASES.get(key, key)


def role_recipients(client_id, role_codes, *, extra_user_ids=None):
    """Active tenant users matching any of ``role_codes`` (or superuser), plus ``extra_user_ids``."""
    from django.db.models import Q
    from apps.accounts.models import User

    ids = set(
        User.objects.filter(
            client_id=client_id,
            is_active=True,
            deleted_at__isnull=True,
        )
        .filter(Q(is_superuser=True) | Q(role__code__in=list(role_codes)))
        .values_list("id", flat=True)
    )
    for uid in extra_user_ids or []:
        if uid is not None:
            ids.add(uid)
    return list(ids)


def notify_roles(
    *,
    client_id,
    role_codes,
    extra_user_ids=None,
    type,
    category,
    title,
    body=None,
    entity_type=None,
    entity_id=None,
    actor=None,
    link=None,
    payload=None,
    exclude_actor=True,
):
    """Dispatch an in-app notification to tenant users matching ``role_codes``."""
    from .audit import notify

    recipients = role_recipients(client_id, role_codes, extra_user_ids=extra_user_ids)
    if not recipients:
        return []
    return notify(
        client=client_id,
        recipients=recipients,
        type=type,
        category=category,
        title=title,
        body=body,
        entity_type=entity_type,
        entity_id=entity_id,
        actor=actor,
        link=link,
        payload=payload,
        exclude_actor=exclude_actor,
    )


def resolve_preferences(client_id, recipient_ids, module, type_):
    """``{recipient_id: {"in_app", "email", "push", "explicit"}}``.

    Most specific row wins: (module, type) > (module, *) > (*, type) > (*, *).
    ``explicit`` is False when no row matched -- the defaults then apply
    (in-app on, email and push off), which is the pre-preferences behaviour.
    """
    from .models import NotificationPreference

    module = normalize_module(module)

    rows = NotificationPreference.objects.filter(
        client_id=client_id,
        user_id__in=list(recipient_ids),
        module__in=[module, WILDCARD],
        type__in=[type_, WILDCARD],
    )
    rank = {
        (module, type_): 0,
        (module, WILDCARD): 1,
        (WILDCARD, type_): 2,
        (WILDCARD, WILDCARD): 3,
    }
    best = {}
    for row in rows:
        score = rank.get((row.module, row.type), 9)
        current = best.get(row.user_id)
        if current is None or score < current[0]:
            best[row.user_id] = (score, row)

    resolved = {}
    for recipient_id in recipient_ids:
        match = best.get(recipient_id)
        if match is None:
            resolved[recipient_id] = {"in_app": True, "email": False, "push": False, "explicit": False}
        else:
            row = match[1]
            resolved[recipient_id] = {
                "in_app": row.in_app, "email": row.email, "push": row.push, "explicit": True,
            }
    return resolved


def channels_for(pref, requested):
    """The channels one recipient gets, given the caller's request and prefs."""
    requested = list(requested or ["in_app"])
    channels = []
    if "in_app" in requested and pref["in_app"]:
        channels.append("in_app")
    email = pref["email"] if pref["explicit"] else ("email" in requested)
    if email:
        channels.append("email")
    if pref["push"]:
        channels.append("push")
    # Anything else the caller asked for (sms, whatsapp) is passed through.
    for channel in requested:
        if channel not in ("in_app", "email", "push") and channel not in channels:
            channels.append(channel)
    return channels


# ---------------------------------------------------------------------------
# Dedupe
# ---------------------------------------------------------------------------
def drop_duplicates(
    client_id, recipient_ids, *, type_, entity_type, entity_id, title, body,
    dedupe_key, window, match,
):
    """Recipients that would receive a duplicate, removed.

    - ``dedupe_key``: one notification per (tenant, recipient, key), ever.
    - time window: the same type about the same record within ``window``
      seconds. ``match="content"`` also requires the same title and body (a
      true duplicate); ``match="entity"`` treats any notification of that
      type about that record as the duplicate.
    """
    from .models import Notification

    remaining = list(recipient_ids)
    if not remaining:
        return remaining

    if dedupe_key:
        taken = set(
            Notification.objects.filter(
                client_id=client_id, recipient_id__in=remaining, dedupe_key=dedupe_key
            ).values_list("recipient_id", flat=True)
        )
        remaining = [rid for rid in remaining if rid not in taken]

    if window is None:
        window = 0 if type_ in NO_WINDOW_DEDUPE_TYPES else getattr(
            settings, "NOTIFICATION_DEDUPE_SECONDS", DEFAULT_DEDUPE_SECONDS
        )
    if remaining and window and window > 0:
        since = timezone.now() - timedelta(seconds=window)
        query = Notification.objects.filter(
            client_id=client_id,
            recipient_id__in=remaining,
            type=type_,
            entity_type=entity_type,
            entity_id=entity_id,
            created_at__gte=since,
        )
        if match != "entity" or entity_id is None:
            query = query.filter(title=title)
            query = query.filter(body__isnull=True) if body is None else query.filter(body=body)
        taken = set(query.values_list("recipient_id", flat=True))
        remaining = [rid for rid in remaining if rid not in taken]
    return remaining


# ---------------------------------------------------------------------------
# Live count
# ---------------------------------------------------------------------------
def unread_counts(client_id, recipient_ids):
    from .models import Notification

    rows = (
        Notification.objects.filter(
            client_id=client_id, recipient_id__in=list(recipient_ids), read_at__isnull=True
        )
        .values("recipient_id")
        .annotate(n=Count("id"))
    )
    counts = {row["recipient_id"]: row["n"] for row in rows}
    return {rid: counts.get(rid, 0) for rid in recipient_ids}


def push_unread_count(client_id, recipient_ids, *, wake=False):
    """Tell each recipient's sockets their new unread total (after commit).

    ``notification:new`` keeps its original contract -- an empty payload that
    means "re-read the feed" -- and is sent when ``wake`` is set (new rows).
    ``notification:count`` ``{unread}`` is always sent, so every open tab's
    bell moves on create, read and read-all without a reload.
    """
    from .realtime import emit, user_room

    recipient_ids = list(dict.fromkeys(recipient_ids))
    if wake:
        for recipient_id in recipient_ids:
            emit("notification:new", {}, room=user_room(recipient_id))
    try:
        counts = unread_counts(client_id, recipient_ids)
    except Exception:  # pragma: no cover - a push is a hint, never an error
        logger.warning("unread count failed", exc_info=True)
        return
    for recipient_id, unread in counts.items():
        emit("notification:count", {"unread": unread}, room=user_room(recipient_id))


# ---------------------------------------------------------------------------
# Channel delivery
# ---------------------------------------------------------------------------
def queue_deliveries(notifications):
    """Record email / push attempts and send the email after commit."""
    from .models import NotificationDelivery

    deliveries = []
    for notification in notifications:
        for channel in notification.channels or []:
            if channel == "email":
                deliveries.append(
                    NotificationDelivery(notification=notification, channel="email", status="queued")
                )
            elif channel == "push":
                deliveries.append(
                    NotificationDelivery(
                        notification=notification,
                        channel="push",
                        status="skipped",
                        error="No push provider is configured.",
                    )
                )
    if not deliveries:
        return
    NotificationDelivery.objects.bulk_create(deliveries)
    email_ids = [d.id for d in deliveries if d.channel == "email"]
    if email_ids:
        transaction.on_commit(lambda: send_queued_emails(email_ids))


def send_queued_emails(delivery_ids):
    from django.core.mail import send_mail

    from .models import NotificationDelivery

    for delivery in NotificationDelivery.objects.filter(
        id__in=delivery_ids, status="queued"
    ).select_related("notification", "notification__recipient"):
        notification = delivery.notification
        address = getattr(notification.recipient, "email", None)
        if not address:
            delivery.status, delivery.error = "skipped", "Recipient has no email address."
        else:
            try:
                send_mail(
                    subject=notification.title,
                    message=(notification.body or notification.title),
                    from_email=None,
                    recipient_list=[address],
                    fail_silently=False,
                )
                delivery.status = "sent"
            except Exception as exc:  # pragma: no cover - SMTP trouble
                delivery.status, delivery.error = "failed", str(exc)[:500]
        delivery.save(update_fields=["status", "error"])


def tenant_recipients(client_id, recipient_ids):
    """Only users of this tenant can be notified on its behalf."""
    from apps.accounts.models import User

    allowed = set(
        User.objects.filter(client_id=client_id, id__in=list(recipient_ids)).values_list(
            "id", flat=True
        )
    )
    return [rid for rid in recipient_ids if rid in allowed]


def normalise_ids(values):
    """Recipient ids as UUIDs where possible, so set lookups line up."""
    import uuid

    out = []
    for value in values:
        try:
            out.append(value if isinstance(value, uuid.UUID) else uuid.UUID(str(value)))
        except (TypeError, ValueError, AttributeError):
            continue
    return out
