"""
Task-wise notifications (spec §8.1): assignment, reassignment, forwarding,
due-date change and cancellation for the task records of PMS and CRM.

The generic viewsets already snapshot a row before and after every write
(``AuditMixin.write_audit``); this module compares those two snapshots for the
task entity types below and raises the matching notification. Paths outside
the generic viewsets call :func:`task_changed` with their own snapshots.

Never raises: a notification is a side effect, and a write must not fail
because one could not be produced.
"""
import logging

logger = logging.getLogger(__name__)


def _crm_task_link(entity_id, snap):
    lead = snap.get("lead")
    if lead:
        return f"/crm/leads/{lead}?task={entity_id}"
    # The task's own page: the task list has no deep link.
    return f"/crm/tasks/allocation/lead-task-{entity_id}"


def _pms_task_link(entity_id, snap):
    project = snap.get("project")
    if project:
        return f"/pms/projects/{project}?tab=stages&task={entity_id}"
    return "/pms/my-tasks"


#: entity_type (as written to the audit log) -> how to read a task out of it.
TASK_SPECS = {
    "CrmTask": {
        "module": "crm",
        "assignee": "assignee",
        "due": "due_date",
        "status": "status",
        "cancelled": ("Cancelled",),
        "label": ("title", "task_number"),
        "link": _crm_task_link,
    },
    "CrmTaskAllocation": {
        "module": "crm",
        "assignee": "assignee",
        "due": "deadline",
        "status": "status",
        "cancelled": (),
        "label": ("title",),
        "link": lambda entity_id, snap: f"/crm/tasks/allocation/{entity_id}",
    },
}


def _label(spec, snap, fallback):
    for key in spec["label"]:
        if snap.get(key):
            return str(snap[key])
    return fallback or "Task"


def _due_text(value):
    if not value:
        return "no due date"
    return str(value)[:10]


def task_changed(*, client_id, actor, entity_type, entity_id, action, before=None, after=None, label=None):
    """Raise the task notifications implied by one write.

    ``action`` is the audit action: ``create``, ``update`` or ``delete``.
    ``before`` / ``after`` are :func:`apps.core.audit.snapshot` dicts.
    """
    spec = TASK_SPECS.get(entity_type)
    if spec is None or client_id is None:
        return []
    from django.db import transaction

    try:
        # A savepoint, so a failed insert cannot poison the caller's transaction.
        with transaction.atomic():
            return _emit(spec, client_id, actor, entity_type, entity_id, action, before or {}, after or {}, label)
    except Exception:
        logger.warning("task notification for %s %s failed", entity_type, entity_id, exc_info=True)
        return []


def _emit(spec, client_id, actor, entity_type, entity_id, action, before, after, label):
    from .audit import notify

    module = spec["module"]
    key = spec["assignee"]
    snap = after or before
    name = _label(spec, snap, label)
    link = spec["link"](entity_id, snap)
    actor_id = str(getattr(actor, "id", "")) if getattr(actor, "is_authenticated", False) else ""
    actor_name = getattr(actor, "name", None) or "Someone"
    common = {
        "client": client_id,
        "category": module,
        "entity_type": entity_type,
        "entity_id": entity_id,
        "actor": actor,
        "link": link,
        "payload": {"path": link},
    }
    sent = []

    if action == "create":
        assignee = after.get(key)
        if assignee:
            sent += notify(
                recipients=[assignee],
                type=f"{module}.task_assigned",
                title=f"New task: {name}",
                body=f"Assigned by {actor_name}. Due {_due_text(after.get(spec['due']))}.",
                dedupe_match="entity",
                exclude_actor=False,
                **common,
            )
        return sent

    if action == "delete":
        assignee = before.get(key)
        if assignee:
            sent += notify(
                recipients=[assignee],
                type=f"{module}.task_cancelled",
                title=f"Task removed: {name}",
                body=f"{actor_name} removed this task.",
                exclude_actor=True,
                **common,
            )
        return sent

    if action != "update":
        return sent

    old_assignee, new_assignee = before.get(key), after.get(key)
    if str(old_assignee or "") != str(new_assignee or ""):
        # The current assignee handing it on is a forward; anyone else
        # moving it is a reassignment.
        forwarded = bool(old_assignee) and str(old_assignee) == actor_id
        kind = "task_forwarded" if forwarded else "task_reassigned"
        if new_assignee:
            sent += notify(
                recipients=[new_assignee],
                type=f"{module}.{kind}",
                title=(f"Task forwarded to you: {name}" if forwarded else f"Task assigned to you: {name}"),
                body=f"{actor_name} {'forwarded' if forwarded else 'reassigned'} this task to you.",
                exclude_actor=False,
                **common,
            )
        if old_assignee:
            sent += notify(
                recipients=[old_assignee],
                type=f"{module}.task_reassigned",
                title=f"Task reassigned: {name}",
                body=f"{actor_name} moved this task to someone else.",
                exclude_actor=True,
                **common,
            )

    current = new_assignee
    old_due, new_due = before.get(spec["due"]), after.get(spec["due"])
    if current and str(old_due or "") != str(new_due or ""):
        sent += notify(
            recipients=[current],
            type=f"{module}.task_due_changed",
            title=f"Due date changed: {name}",
            body=f"{_due_text(old_due)} -> {_due_text(new_due)} (by {actor_name}).",
            **common,
        )

    status_field = spec["status"]
    new_status = after.get(status_field)
    if (
        current
        and new_status in spec["cancelled"]
        and before.get(status_field) != new_status
    ):
        sent += notify(
            recipients=[current],
            type=f"{module}.task_cancelled",
            title=f"Task cancelled: {name}",
            body=f"{actor_name} cancelled this task.",
            **common,
        )
    return sent
