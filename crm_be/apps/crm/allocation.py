"""
Round-robin calling pools (upgrade spec section 3).

A calling team (``CallingPoolConfig``) takes new leads and/or calling tasks in
turn: ``Lead 001 -> E1 ... Lead 005 -> E5 -> Lead 006 -> E1``. The pool row is
locked (``select_for_update``) for every automatic allocation, so two leads
arriving together never land on the same member or skip one, and the rotation
pointer it keeps (``last_member`` / ``last_sequence``) is only ever moved here.

Manual assignment, reassignment and forwarding (``reassign_task`` /
``reassign_lead``) never read or write the pool, so they cannot disturb the
sequence.

Every assignment -- automatic, manual, forward, fallback or escalation -- is
written to ``TaskAllocationAudit`` with the lead, the task, the previous and
new employee, who did it, when and why.
"""
from dataclasses import dataclass

from django.db import transaction
from django.db.models import Count
from django.utils import timezone

from apps.core.audit import notify, record_audit
from apps.core.exceptions import BusinessRuleViolation, ValidationFailed

from .models import (
    LEAD_TYPE_KEY,
    CallingPoolConfig,
    CallingPoolMember,
    Lead,
    Task,
    TaskAllocationAudit,
)

#: A task still to be worked -- what counts against a member's workload cap.
OPEN_TASK_STATUSES = ("Open", "In Progress", "Waiting")
#: What a task or lead is held as when nobody in its pool can take it.
ESCALATED_STATUS = "Unassigned - Escalated"
ASSIGNMENT_LABELS = {
    "auto": "Auto",
    "manual": "Manual",
    "forward": "Forward",
    "fallback": "Fallback",
    "escalated": "Escalated",
}


@dataclass
class Decision:
    """The outcome of one automatic allocation."""

    user: object
    kind: str  # auto | fallback | escalated
    pool: object = None
    member: object = None
    reason: str = ""


def _actor(user):
    return user if getattr(user, "is_authenticated", False) else None


def _user_can_work(user):
    return (
        user is not None
        and user.deleted_at is None
        and getattr(user, "is_active", True)
        and str(getattr(user, "status", "Active")).capitalize() == "Active"
    )


def _name(user):
    return user.name if user is not None else "Unassigned"


# ---------------------------------------------------------------------------
# Pool lookup and rotation
# ---------------------------------------------------------------------------
def matching_pool(client_id, *, type_key=None, role=None):
    """The first active pool (by sort order) that takes this kind of work.

    ``type_key`` is ``"lead"`` for a new lead's owner, else the Tasks Master id
    of a task; a generated task also matches a pool by its ``role``.
    """
    pools = CallingPoolConfig.objects.filter(
        client_id=client_id, is_active=True, deleted_at__isnull=True
    ).order_by("sort_order", "name", "created_at")
    wanted_role = (role or "").strip().lower()
    for pool in pools:
        types = {str(t) for t in (pool.task_types or [])}
        if type_key is not None and str(type_key) in types:
            return pool
        if type_key != LEAD_TYPE_KEY and wanted_role:
            roles = {str(r).strip().lower() for r in (pool.task_roles or [])}
            if wanted_role in roles:
                return pool
    return None


def pool_members(pool):
    return list(
        CallingPoolMember.objects.filter(
            pool=pool,
            deleted_at__isnull=True,
            user__deleted_at__isnull=True,
            user__client_id=pool.client_id,
            user__is_superuser=False,
        )
        .select_related("user")
        .order_by("sequence", "created_at", "id")
    )


def rotation_order(pool, members):
    """Members in the order the pool will offer them next: starting after the
    member who got the last automatic allocation, wrapping round."""
    if not members:
        return []
    start = 0
    position = None
    if pool.last_member_id:
        position = next((i for i, m in enumerate(members) if m.pk == pool.last_member_id), None)
    if position is not None:
        start = position + 1
    elif pool.last_sequence is not None:
        # The last member left the pool: carry on from where it sat.
        start = next(
            (i for i, m in enumerate(members) if m.sequence > pool.last_sequence), len(members)
        )
    start %= len(members)
    return members[start:] + members[:start]


def member_takes(member, type_key):
    """A member with no task types of their own takes everything the pool does."""
    types = {str(t) for t in (member.task_types or [])}
    return not types or (type_key is not None and str(type_key) in types)


def pending_counts(client_id, user_ids):
    if not user_ids:
        return {}
    return dict(
        Task.objects.filter(
            client_id=client_id,
            assignee_id__in=user_ids,
            status__in=OPEN_TASK_STATUSES,
            deleted_at__isnull=True,
        )
        .values_list("assignee_id")
        .annotate(count=Count("id"))
    )


def member_cap(pool, member):
    return member.workload_cap if member.workload_cap is not None else pool.workload_cap


def evaluate(pool, members, type_key=None):
    """``(chosen_member, skipped)`` for the next allocation -- no writes.

    ``skipped`` lists ``(member, why)`` for each member passed over.
    """
    order = rotation_order(pool, members)
    counts = pending_counts(pool.client_id, [m.user_id for m in order])
    skipped = []
    for member in order:
        if not member.is_active:
            skipped.append((member, "inactive"))
        elif not member.is_available:
            skipped.append((member, "unavailable"))
        elif not _user_can_work(member.user):
            skipped.append((member, "user inactive"))
        elif not member_takes(member, type_key):
            skipped.append((member, "not eligible for this task type"))
        else:
            cap = member_cap(pool, member)
            if cap is not None and counts.get(member.user_id, 0) >= cap:
                skipped.append((member, f"at workload cap ({cap})"))
                continue
            return member, skipped
    return None, skipped


def peek_next(pool, type_key=None):
    """Who the next automatic allocation would go to (for the setup screen)."""
    chosen, _ = evaluate(pool, pool_members(pool), type_key)
    return chosen


@transaction.atomic
def allocate(pool, *, type_key=None):
    """Pick the next member of ``pool`` and move the rotation pointer.

    The pool row stays locked until the surrounding transaction commits, so
    the record being allocated is created under the same lock and concurrent
    allocations queue behind it. Nobody eligible: the pool manager
    (``fallback_mode="manager"``) or ``Unassigned - Escalated``. Neither of
    those moves the pointer.
    """
    pool = CallingPoolConfig.objects.select_for_update().get(pk=pool.pk)
    chosen, skipped = evaluate(pool, pool_members(pool), type_key)
    if chosen is not None:
        pool.last_member = chosen
        pool.last_sequence = chosen.sequence
        pool.last_assigned_at = timezone.now()
        pool.save(update_fields=["last_member", "last_sequence", "last_assigned_at", "updated_at"])
        reason = f"Round-robin turn in {pool.name}"
        if skipped:
            reason += "; skipped " + ", ".join(f"{_name(m.user)} ({why})" for m, why in skipped)
        return Decision(user=chosen.user, kind="auto", pool=pool, member=chosen, reason=reason)

    why = "no active, available and eligible member under the workload cap"
    if pool.fallback_mode == "manager" and _user_can_work(pool.manager):
        return Decision(
            user=pool.manager, kind="fallback", pool=pool,
            reason=f"{pool.name}: {why}; assigned to the pool manager",
        )
    return Decision(user=None, kind="escalated", pool=pool, reason=f"{pool.name}: {why}")


# ---------------------------------------------------------------------------
# History
# ---------------------------------------------------------------------------
def describe(kind, previous, new, pool=None):
    pool_part = f" ({pool.name})" if pool is not None else ""
    if kind == "auto":
        return f"Auto-assigned to {_name(new)}{pool_part}"
    if kind == "fallback":
        return f"Assigned to pool manager {_name(new)}{pool_part}: no member available"
    if kind == "escalated":
        return f"{ESCALATED_STATUS}{pool_part}: no member available"
    if kind == "forward":
        return f"Forwarded from {_name(previous)} to {_name(new)}"
    if previous is None:
        return f"Assigned to {_name(new)}"
    return f"Reassigned from {_name(previous)} to {_name(new)}"


def record_assignment(
    *, client_id, kind, lead=None, task=None, previous=None, new=None, pool=None, actor=None, reason=""
):
    return TaskAllocationAudit.objects.create(
        client_id=client_id,
        lead=lead,
        task=task,
        pool=pool,
        previous_assignee=previous,
        new_assignee=new,
        action=kind,
        reason=(reason or "").strip(),
        text=describe(kind, previous, new, pool),
        actor=_actor(actor),
    )


def history_rows(queryset):
    rows = []
    for row in queryset.select_related(
        "lead", "task", "pool", "previous_assignee", "new_assignee", "actor"
    ).order_by("-created_at"):
        rows.append(
            {
                "id": str(row.pk),
                "type": row.action,
                "typeLabel": ASSIGNMENT_LABELS.get(row.action, row.action),
                "text": row.text,
                "reason": row.reason,
                "leadId": str(row.lead_id) if row.lead_id else None,
                "leadNumber": row.lead.lead_number if row.lead_id else None,
                "taskId": str(row.task_id) if row.task_id else None,
                "taskTitle": row.task.title if row.task_id else None,
                "poolId": str(row.pool_id) if row.pool_id else None,
                "poolName": row.pool.name if row.pool_id else None,
                "previousAssigneeId": str(row.previous_assignee_id) if row.previous_assignee_id else None,
                "previousAssignee": row.previous_assignee.name if row.previous_assignee_id else None,
                "newAssigneeId": str(row.new_assignee_id) if row.new_assignee_id else None,
                "newAssignee": row.new_assignee.name if row.new_assignee_id else None,
                "allocatedBy": row.actor.name if row.actor_id else "System",
                "at": row.created_at,
            }
        )
    return rows


def _notify_escalation(decision, *, title, entity_type, entity_id, actor=None):
    recipients = [decision.pool.manager] if decision.pool and decision.pool.manager_id else []
    if not recipients and _actor(actor):
        recipients = [actor]
    notify(
        client=decision.pool.client_id,
        recipients=recipients,
        type="crm.allocation_escalated",
        category="crm",
        title=title,
        body=decision.reason,
        entity_type=entity_type,
        entity_id=entity_id,
        actor=actor,
    )


# ---------------------------------------------------------------------------
# Automatic allocation entry points
# ---------------------------------------------------------------------------
@transaction.atomic
def auto_assign_new_lead(lead, *, actor=None):
    """A new lead with no owner goes to the next member of a lead pool."""
    if lead.owner_id or lead.deleted_at is not None:
        return None
    pool = matching_pool(lead.client_id, type_key=LEAD_TYPE_KEY)
    if pool is None:
        return None
    decision = allocate(pool, type_key=LEAD_TYPE_KEY)
    if decision.user is not None:
        Lead.objects.filter(pk=lead.pk).update(owner=decision.user, updated_at=timezone.now())
        lead.owner = decision.user
    record_assignment(
        client_id=lead.client_id, kind=decision.kind, lead=lead, new=decision.user,
        pool=decision.pool, actor=actor, reason=decision.reason,
    )
    if decision.user is not None:
        notify(
            client=lead.client_id,
            recipients=[decision.user],
            type="crm.lead_assigned",
            category="crm",
            title=f"New lead assigned: {lead.name}",
            body=f"{lead.lead_number} came to you from {decision.pool.name}.",
            entity_type="CrmLead",
            entity_id=lead.id,
            actor=actor,
        )
    else:
        _notify_escalation(
            decision, title=f"Lead {lead.lead_number} is {ESCALATED_STATUS}",
            entity_type="CrmLead", entity_id=lead.id, actor=actor,
        )
    return decision


def pick_task_assignee(client_id, *, master_task_id=None, role=None):
    """The pool decision for a task about to be generated, or ``None`` when no
    pool takes it (the caller then keeps its own assignee rule)."""
    pool = matching_pool(client_id, type_key=master_task_id, role=role)
    if pool is None:
        return None
    return allocate(pool, type_key=str(master_task_id) if master_task_id else None)


def after_task_created(task, decision, *, actor=None, fallback_reason=""):
    """History for a generated task, and the escalation notice when nobody took it."""
    if decision is None:
        if task.assignee_id is None:
            return None
        return record_assignment(
            client_id=task.client_id, kind="auto", lead=task.lead, task=task,
            new=task.assignee, actor=actor, reason=fallback_reason,
        )
    row = record_assignment(
        client_id=task.client_id, kind=decision.kind, lead=task.lead, task=task,
        new=decision.user, pool=decision.pool, actor=actor, reason=decision.reason,
    )
    if decision.kind == "escalated":
        extra = dict(task.extra or {})
        extra["allocationStatus"] = ESCALATED_STATUS
        task.extra = extra
        task.save(update_fields=["extra", "updated_at"])
        _notify_escalation(
            decision, title=f"Task {task.title} is {ESCALATED_STATUS}",
            entity_type="CrmTask", entity_id=task.id, actor=actor,
        )
    return row


# ---------------------------------------------------------------------------
# Manual assignment -- never touches a pool
# ---------------------------------------------------------------------------
def _clean_remark(remark):
    remark = str(remark or "").strip()
    if not remark:
        raise ValidationFailed(
            "A remark is required when reassigning or forwarding.",
            field_errors={"remark": ["Required."]},
        )
    return remark


@transaction.atomic
def reassign_task(task, new_user, *, actor, remark, kind="manual", audit=True):
    """Manual reassignment or forward of a lead task, with a remark."""
    if kind not in ("manual", "forward"):
        raise ValidationFailed("Unknown assignment type.", field_errors={"type": ["Use manual or forward."]})
    remark = _clean_remark(remark)
    task = Task.objects.select_for_update(of=("self",)).select_related("lead", "assignee").get(pk=task.pk)
    if task.status not in OPEN_TASK_STATUSES:
        raise BusinessRuleViolation(
            f"Only a pending or in-progress task can be {'forwarded' if kind == 'forward' else 'reassigned'}.",
            code="TASK_NOT_OPEN",
        )
    if str(new_user.client_id) != str(task.client_id):
        raise ValidationFailed("Unknown employee.", field_errors={"assigneeId": ["Unknown employee."]})
    if task.assignee_id == new_user.pk:
        raise ValidationFailed(
            f"The task is already with {new_user.name}.",
            field_errors={"assigneeId": ["Pick a different employee."]},
        )
    previous = task.assignee
    task.assignee = new_user
    extra = dict(task.extra or {})
    extra.pop("allocationStatus", None)
    task.extra = extra
    task.save(update_fields=["assignee", "extra", "updated_at"])

    record_assignment(
        client_id=task.client_id, kind=kind, lead=task.lead, task=task,
        previous=previous, new=new_user, actor=actor, reason=remark,
    )
    if audit:
        # The task's own audit trail (``/crm/tasks/{id}/history/``) reads these.
        record_audit(
            client=task.client_id, actor=actor, action="update", entity_type="CrmTask",
            entity_id=task.id, entity_label=task.title,
            description=describe(kind, previous, new_user),
            before={"assignee": str(previous.pk) if previous else None},
            after={"assignee": str(new_user.pk)},
            comments=remark,
        )
    notify_reassignment(task, previous, new_user, kind=kind, actor=actor, remark=remark)
    return task


def notify_reassignment(task, previous, new_user, *, kind="manual", actor=None, remark=""):
    verb = "forwarded" if kind == "forward" else "reassigned"
    lead_part = f" ({task.lead.name})" if task.lead_id else ""
    notify(
        client=task.client_id,
        recipients=[new_user],
        type="crm.task_reassigned",
        category="crm",
        title=f"Task {verb} to you: {task.title}",
        body=f"{task.title}{lead_part}. {remark}".strip(),
        entity_type="CrmTask",
        entity_id=task.id,
        actor=actor,
        dedupe_match="entity",
    )
    if previous is not None and previous != new_user:
        notify(
            client=task.client_id,
            recipients=[previous],
            type="crm.task_reassigned",
            category="crm",
            title=f"Task {verb} to {new_user.name}: {task.title}",
            body=remark or None,
            entity_type="CrmTask",
            entity_id=task.id,
            actor=actor,
            dedupe_match="entity",
        )


@transaction.atomic
def reassign_lead(lead, new_user, *, actor, remark, transfer_open_tasks=False):
    """Manual change of a lead's owner, with a remark; optionally forwards the
    lead's open tasks too. The pool pointer is never touched."""
    remark = _clean_remark(remark)
    lead = Lead.objects.select_for_update(of=("self",)).select_related("owner").get(pk=lead.pk)
    if str(new_user.client_id) != str(lead.client_id):
        raise ValidationFailed("Unknown employee.", field_errors={"ownerId": ["Unknown employee."]})
    if lead.owner_id == new_user.pk:
        raise ValidationFailed(
            f"The lead is already with {new_user.name}.",
            field_errors={"ownerId": ["Pick a different employee."]},
        )
    previous = lead.owner
    lead.previous_owner = previous
    lead.owner = new_user
    lead.reassigned_at = timezone.now()
    lead.reassignment_reason = remark
    lead.save(update_fields=["owner", "previous_owner", "reassigned_at", "reassignment_reason", "updated_at"])
    record_assignment(
        client_id=lead.client_id, kind="manual", lead=lead, previous=previous,
        new=new_user, actor=actor, reason=remark,
    )
    record_audit(
        client=lead.client_id, actor=actor, action="reassign", entity_type="CrmLead",
        entity_id=lead.id, entity_label=lead.lead_number,
        description=describe("manual", previous, new_user),
        from_value=_name(previous), to_value=new_user.name, comments=remark,
    )
    notify(
        client=lead.client_id,
        recipients=[new_user],
        type="crm.lead_assigned",
        category="crm",
        title=f"Lead reassigned to you: {lead.name}",
        body=f"{lead.lead_number}. {remark}",
        entity_type="CrmLead",
        entity_id=lead.id,
        actor=actor,
    )
    if previous is not None:
        notify(
            client=lead.client_id,
            recipients=[previous],
            type="crm.lead_assigned",
            category="crm",
            title=f"Lead {lead.lead_number} reassigned to {new_user.name}",
            body=remark,
            entity_type="CrmLead",
            entity_id=lead.id,
            actor=actor,
        )
    moved = []
    if transfer_open_tasks:
        for task in Task.objects.filter(
            client_id=lead.client_id, lead=lead, status__in=OPEN_TASK_STATUSES, deleted_at__isnull=True
        ).exclude(assignee=new_user):
            moved.append(reassign_task(task, new_user, actor=actor, remark=remark, kind="forward"))
    return lead, moved
