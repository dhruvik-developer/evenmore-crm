"""
Audit trail (api.md §1.10, db.md §2.5) and notification fan-out (api.md §1.13).

Every write records ``{ actorId, actorName, action, entityType, entityId,
description, timestamp, before, after }``. This module is the *single* service
function db.md §2.5 asks for -- called inside the same transaction as the
mutation, never from a post-commit hook.
"""
import uuid
from decimal import Decimal

from django.utils import timezone


def _jsonable(value):
    """Snapshots go into jsonb, so Decimals, dates and UUIDs must be text."""
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, uuid.UUID):
        return str(value)
    if isinstance(value, dict):
        return {str(k): _jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [_jsonable(v) for v in value]
    if hasattr(value, "isoformat"):
        return value.isoformat()
    return str(value)


def snapshot(instance, fields=None):
    """A jsonb-safe ``before``/``after`` snapshot of a model instance."""
    if instance is None:
        return None
    data = {}
    for field in instance._meta.concrete_fields:
        if fields is not None and field.name not in fields:
            continue
        if field.name in ("created_by", "updated_by", "deleted_by"):
            continue
        data[field.name] = _jsonable(getattr(instance, field.attname, None))
    return data


def record_audit(
    *,
    client,
    actor=None,
    action,
    entity_type,
    entity_id=None,
    entity_label=None,
    description=None,
    before=None,
    after=None,
    from_value=None,
    to_value=None,
    comments=None,
    ip=None,
):
    """Write one audit row. Returns it so callers can chain a notification."""
    from .models import AuditLog

    client_id = getattr(client, "id", client)
    if client_id is None:
        return None

    actor_name = "SYSTEM"
    actor_obj = None
    actor_role = None
    if actor is not None and getattr(actor, "is_authenticated", False):
        actor_obj = actor
        actor_name = getattr(actor, "name", None) or getattr(actor, "email", "") or "SYSTEM"
        actor_role = _role_name(actor)
    if ip is None:
        # Service-layer writes do not carry the request; the middleware does.
        from .tenancy import get_current_request_ip

        ip = get_current_request_ip()

    return AuditLog.objects.create(
        client_id=client_id,
        actor=actor_obj,
        actor_name=actor_name,
        action=action,
        entity_type=entity_type,
        entity_id=entity_id if isinstance(entity_id, (uuid.UUID, type(None))) else _coerce_uuid(entity_id),
        entity_label=entity_label,
        description=description,
        before=_jsonable(before),
        after=_jsonable(after),
        from_value=None if from_value is None else str(from_value),
        to_value=None if to_value is None else str(to_value),
        comments=comments,
        ip=ip,
        actor_role=actor_role,
    )


def _role_name(user):
    try:
        role = getattr(user, "role", None)
    except Exception:  # pragma: no cover - a dangling FK must not fail a write
        return None
    if role is None:
        return "Superuser" if getattr(user, "is_superuser", False) else None
    return getattr(role, "name", None) or getattr(role, "code", None)


def _coerce_uuid(value):
    try:
        return uuid.UUID(str(value))
    except (ValueError, AttributeError, TypeError):
        return None


def request_ip(request):
    if request is None:
        return None
    from .throttling import get_client_ip
    return get_client_ip(request)


# ---------------------------------------------------------------------------
# Notifications (api.md §1.13, spec §8)
# ---------------------------------------------------------------------------
def notify(
    *,
    client,
    recipients,
    type,
    category,
    title,
    body=None,
    entity_type=None,
    entity_id=None,
    actor=None,
    channels=None,
    payload=None,
    link=None,
    dedupe_key=None,
    dedupe_window=None,
    dedupe_match="content",
    respect_preferences=True,
    exclude_actor=False,
):
    """Create in-app notifications for a set of users.

    ``recipients`` may contain users, user ids or None entries -- None and
    duplicates are dropped so callers can pass ``[stage.assigned_user,
    project.project_manager]`` without filtering first.

    Optional (all keyword, all backward compatible):

    - ``link``: the frontend route to open (``/crm/tasks?task=<id>``).
    - ``dedupe_key``: idempotency key -- never notify the same recipient
      twice with it (reminder jobs use this).
    - ``dedupe_window`` / ``dedupe_match``: the duplicate window in seconds
      (default ``NOTIFICATION_DEDUPE_SECONDS``, 60; 0 turns it off) and what
      counts as the same notification: ``"content"`` (same type, record,
      title and body) or ``"entity"`` (same type and record).
    - ``respect_preferences``: honour each user's channel switches for this
      module and type (default). A user who muted every channel gets nothing.
    - ``exclude_actor``: do not notify the person who caused the event.

    Only users of ``client`` are ever notified (tenant isolation).
    """
    from . import notifications as rules
    from .models import Notification

    client_id = getattr(client, "id", client)
    if client_id is None:
        return []

    seen = set()
    targets = []
    for recipient in recipients or []:
        if recipient is None:
            continue
        recipient_id = getattr(recipient, "id", recipient)
        if recipient_id is None or recipient_id in seen:
            continue
        seen.add(recipient_id)
        targets.append(recipient_id)

    if not targets:
        return []

    actor_id = getattr(actor, "id", None) if getattr(actor, "is_authenticated", False) else None
    targets = rules.normalise_ids(targets)
    # Order-preserving de-dupe again: "a" and UUID("a") are the same person.
    targets = list(dict.fromkeys(targets))
    if exclude_actor and actor_id is not None:
        targets = [rid for rid in targets if rid != actor_id]
    targets = rules.tenant_recipients(client_id, targets)
    if not targets:
        return []

    entity_uuid = entity_id if isinstance(entity_id, uuid.UUID) else _coerce_uuid(entity_id)
    targets = rules.drop_duplicates(
        client_id,
        targets,
        type_=type,
        entity_type=entity_type,
        entity_id=entity_uuid,
        title=title,
        body=body,
        dedupe_key=dedupe_key,
        window=dedupe_window,
        match=dedupe_match,
    )
    if not targets:
        return []

    if respect_preferences:
        prefs = rules.resolve_preferences(client_id, targets, category, type)
    else:
        prefs = {rid: {"in_app": True, "email": False, "push": False, "explicit": False} for rid in targets}

    now = timezone.now()
    rows = []
    for recipient_id in targets:
        chosen = (
            rules.channels_for(prefs[recipient_id], channels)
            if respect_preferences
            else list(channels or ["in_app"])
        )
        if not chosen:
            continue  # the user muted this module/type on every channel
        rows.append(
            Notification(
                client_id=client_id,
                recipient_id=recipient_id,
                type=type,
                category=category,
                title=title,
                body=body,
                entity_type=entity_type,
                entity_id=entity_uuid,
                actor_id=actor_id,
                channels=chosen,
                payload=_jsonable(payload),
                link=link,
                dedupe_key=dedupe_key,
                # Delivered by email/push only: kept for history, never
                # counted on the bell.
                read_at=None if "in_app" in chosen else now,
            )
        )
    if not rows:
        return []

    if dedupe_key:
        # Two workers racing on the same key: the unique index decides.
        Notification.objects.bulk_create(rows, ignore_conflicts=True)
        stored = set(
            Notification.objects.filter(id__in=[row.id for row in rows]).values_list("id", flat=True)
        )
        created = [row for row in rows if row.id in stored]
    else:
        created = Notification.objects.bulk_create(rows)

    rules.queue_deliveries(created)

    # Wake each recipient's bell; the client re-reads GET /notifications/.
    rules.push_unread_count(
        client_id,
        [row.recipient_id for row in created if row.read_at is None],
        wake=True,
    )
    return created


def mark_read(notification, at=None):
    notification.read_at = at or timezone.now()
    notification.save(update_fields=["read_at"])
    from .notifications import push_unread_count

    push_unread_count(notification.client_id, [notification.recipient_id])
    return notification
