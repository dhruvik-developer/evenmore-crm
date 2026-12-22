"""
CRM (db.md §9, api.md §9).

Replaces the localStorage keys ``evenmore-crm-leads-v1``,
``evenmore_crm_deals_v2``, ``leadStageTasksV1`` and the rest, plus the two
automation services (``leadStageAutomation.js``, ``taskCompletionService.js``)
which move server-side entirely (api.md §9.3).

Lead stages are **data, not an enum** -- they are tenant-configurable through
``/crm/stages/``, and the ``icon``/``bg``/``fg`` fields are rendered directly,
so they are persisted.
"""
from django.db import models
from django.utils import timezone

from apps.core.models import AuditedModel, LegacyIdMixin, TenantModel

PRIORITIES = [("Low", "Low"), ("Medium", "Medium"), ("High", "High"), ("Urgent", "Urgent")]
#: api.md §9.3 -- CRM task status vocabulary.
TASK_STATUSES = [
    ("Open", "Open"),
    ("In Progress", "In Progress"),
    ("Waiting", "Waiting"),
    ("Completed", "Completed"),
    ("Cancelled", "Cancelled"),
]
TASK_OUTCOMES = [
    ("Connected", "Connected"),
    ("No Answer", "No Answer"),
    ("Interested", "Interested"),
    ("Not Interested", "Not Interested"),
    ("Follow-up Required", "Follow-up Required"),
]
NEXT_ACTIONS = [
    ("call-again", "call-again"),
    ("schedule-demo", "schedule-demo"),
    ("send-quotation", "send-quotation"),
    ("move-next-stage", "move-next-stage"),
    ("finish", "finish"),
]
#: api.md §9.3 -- the marker the automation stamps on generated tasks.
AUTOMATION_SOURCE = "Created by Lead Stage Automation"
MANUAL_SOURCE = "Manual"


# ---------------------------------------------------------------------------
# Configuration (db.md §9.3, §9.5)
# ---------------------------------------------------------------------------
#: Fixed 4-column deal pipeline buckets (Draft -> In Progress -> Lost -> Won).
DEAL_PIPELINE_STAGES = [
    ("Draft", "Draft"),
    ("In Progress", "In Progress"),
    ("Lost", "Lost"),
    ("Won", "Won"),
]


class Stage(TenantModel, LegacyIdMixin):
    """Lead stage catalogue. Shipped defaults: New Lead -> Details Collected ->
    Quotation Shared -> Demo Pending -> Demo Done -> Negotiation -> Won / Lost,
    plus an inactive ``Future``."""

    name = models.TextField()
    sequence = models.IntegerField(default=0)
    color = models.TextField(null=True, blank=True)
    icon = models.TextField(null=True, blank=True)
    bg = models.TextField(null=True, blank=True)
    fg = models.TextField(null=True, blank=True)
    is_won = models.BooleanField(default=False)
    is_lost = models.BooleanField(default=False)
    is_active = models.BooleanField(default=True)
    #: Optional tenant-admin mapping from this lead stage to one of the 4 fixed
    #: deal pipeline stages (Draft, In Progress, Lost, Won).
    deal_stage = models.TextField(choices=DEAL_PIPELINE_STAGES, null=True, blank=True)

    class Meta:
        db_table = "crm_stages"
        ordering = ["sequence", "name"]
        constraints = [
            models.UniqueConstraint(
                fields=["client", "name"],
                condition=models.Q(deleted_at__isnull=True),
                name="uq_crm_stage_name",
            ),
            models.CheckConstraint(
                condition=~(models.Q(is_won=True) & models.Q(is_lost=True)),
                name="ck_crm_stage_won_lost_excl",
            ),
        ]

    def __str__(self):
        return self.name


class DealStage(TenantModel):
    """A second, independent catalogue (api.md §9.3) configured on the same screen."""

    name = models.TextField()
    sequence = models.IntegerField(default=0)
    pipeline = models.TextField(null=True, blank=True)
    icon = models.TextField(null=True, blank=True)
    bg = models.TextField(null=True, blank=True)
    fg = models.TextField(null=True, blank=True)
    is_won = models.BooleanField(default=False)
    is_lost = models.BooleanField(default=False)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "crm_deal_stages"
        ordering = ["sequence", "name"]
        constraints = [
            models.UniqueConstraint(
                fields=["client", "name"],
                condition=models.Q(deleted_at__isnull=True),
                name="uq_crm_deal_stage_name",
            ),
            models.CheckConstraint(
                condition=~(models.Q(is_won=True) & models.Q(is_lost=True)),
                name="ck_crm_deal_stage_won_lost_excl",
            ),
        ]


class Source(TenantModel):
    name = models.TextField()
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "crm_sources"
        ordering = ["name"]


class Industry(TenantModel):
    name = models.TextField()

    class Meta:
        db_table = "crm_industries"
        ordering = ["name"]


class LostReason(TenantModel):
    name = models.TextField()

    class Meta:
        db_table = "crm_lost_reasons"
        ordering = ["name"]


# ---------------------------------------------------------------------------
# Leads (db.md §9.1)
# ---------------------------------------------------------------------------
class ApprovalMixin(models.Model):
    """Shared role-based approval fields for CRM leads, tasks, and deals."""

    APPROVAL_STATUSES = [
        ("Not Required", "Not Required"),
        ("Pending", "Pending"),
        ("Approved", "Approved"),
        ("Rejected", "Rejected"),
    ]

    approval_status = models.TextField(choices=APPROVAL_STATUSES, default="Not Required")
    approval_requested_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    approval_requested_at = models.DateTimeField(null=True, blank=True)
    approved_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    approved_at = models.DateTimeField(null=True, blank=True)
    approval_note = models.TextField(null=True, blank=True)

    class Meta:
        abstract = True


class Lead(ApprovalMixin, TenantModel, LegacyIdMixin):
    """``status`` in the JSON maps to ``stage.name``, not a stored string --
    stages are tenant-configurable (db.md §9.1).

    The list row's eight counters (``productsCount``, ``openTasksCount`` ...)
    are computed server-side per request; db.md §9.1 warns against a counter
    table until it is measured slow, because premature counter tables drift.
    """

    lead_number = models.TextField()
    name = models.TextField()
    company = models.TextField(null=True, blank=True)
    phone = models.TextField(null=True, blank=True)
    email = models.EmailField(null=True, blank=True)
    job_title = models.TextField(null=True, blank=True)
    industry = models.TextField(null=True, blank=True)
    stage = models.ForeignKey(Stage, on_delete=models.PROTECT, related_name="leads")
    source = models.ForeignKey(
        Source, null=True, blank=True, on_delete=models.SET_NULL, related_name="leads"
    )
    owner = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="owned_leads"
    )
    party = models.ForeignKey(
        "masters.Party", null=True, blank=True, on_delete=models.SET_NULL, related_name="leads"
    )
    amount = models.DecimalField(max_digits=18, decimal_places=2, null=True, blank=True)
    city = models.TextField(null=True, blank=True)
    state = models.TextField(null=True, blank=True)
    country = models.TextField(null=True, blank=True)
    latitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    longitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    avatar_color = models.TextField(null=True, blank=True)
    photo_file = models.ForeignKey(
        "core.File", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    is_pinned = models.BooleanField(default=False)
    lost_reason = models.ForeignKey(
        LostReason, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    converted_deal = models.ForeignKey(
        "Deal", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    #: The stage the lead was in before it was closed as Lost or Won -- where
    #: reopening it (from the Deals pipeline) puts it back.
    reopen_stage = models.ForeignKey(
        Stage, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    created_on = models.DateField(auto_now_add=True)
    #: Values captured by a dynamic form (db.md §9.1).
    custom_values = models.JSONField(default=dict, blank=True)
    reassigned_at = models.DateTimeField(null=True, blank=True)
    previous_owner = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="reassigned_leads"
    )
    reassignment_reason = models.TextField(blank=True, default="")
    source_provider = models.TextField(null=True, blank=True)
    external_lead_id = models.TextField(null=True, blank=True)
    source_platform = models.TextField(null=True, blank=True)
    source_meta = models.JSONField(default=dict, blank=True)
    #: When the lead was won and its customer (``party``) created or linked,
    #: and by whom (spec section 11). ``party`` is the customer link.
    conversion_date = models.DateTimeField(null=True, blank=True)
    converted_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        db_table = "crm_leads"
        ordering = ["-is_pinned", "-created_on", "-created_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["client", "lead_number"],
                condition=models.Q(deleted_at__isnull=True),
                name="uq_crm_lead_number",
            ),
            models.UniqueConstraint(
                fields=["client", "source_provider", "external_lead_id"],
                condition=models.Q(external_lead_id__isnull=False, deleted_at__isnull=True),
                name="uq_crm_lead_client_source_ext",
            ),
        ]
        indexes = [
            models.Index(
                fields=["client", "stage"],
                name="ix_crm_leads_stage",
                condition=models.Q(deleted_at__isnull=True),
            ),
            models.Index(fields=["client", "owner"], name="ix_crm_leads_owner"),
            models.Index(
                fields=["client", "latitude", "longitude"],
                name="ix_crm_leads_geo",
                condition=models.Q(latitude__isnull=False),
            ),
            models.Index(
                fields=["source_provider", "external_lead_id"],
                name="ix_crm_lead_source_ext",
                condition=models.Q(external_lead_id__isnull=False),
            ),
        ]

    def __str__(self):
        return f"{self.lead_number} {self.name}"


class LeadSubResource(TenantModel):
    """Common base for the lead workspace children (db.md §9.2)."""

    lead = models.ForeignKey(Lead, on_delete=models.CASCADE, related_name="+")

    class Meta:
        abstract = True


class LeadUser(LeadSubResource):
    lead = models.ForeignKey(Lead, on_delete=models.CASCADE, related_name="lead_users")
    user = models.ForeignKey("accounts.User", on_delete=models.CASCADE, related_name="+")
    role = models.TextField(null=True, blank=True)
    added_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "crm_lead_users"
        constraints = [
            models.UniqueConstraint(fields=["lead", "user"], name="uq_crm_lead_users")
        ]


class LeadProduct(LeadSubResource):
    lead = models.ForeignKey(Lead, on_delete=models.CASCADE, related_name="products")
    item = models.ForeignKey(
        "masters.Item", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    product_name = models.TextField(null=True, blank=True)
    sku = models.TextField(null=True, blank=True)
    price = models.DecimalField(max_digits=18, decimal_places=2, null=True, blank=True)
    status = models.TextField(null=True, blank=True)
    qty = models.DecimalField(max_digits=18, decimal_places=4, default=1)
    notes = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "crm_lead_products"


class LeadSource(LeadSubResource):
    lead = models.ForeignKey(Lead, on_delete=models.CASCADE, related_name="source_entries")
    source = models.ForeignKey(
        Source, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    #: The channel as the user picked it ("Website", "Referral") when it is not a configured Source.
    label = models.TextField(null=True, blank=True)
    details = models.TextField(null=True, blank=True)
    campaign = models.TextField(null=True, blank=True)
    medium = models.TextField(null=True, blank=True)
    attributed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "crm_lead_sources"


class LeadNote(LeadSubResource):
    lead = models.ForeignKey(Lead, on_delete=models.CASCADE, related_name="notes")
    body = models.TextField()
    author = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        db_table = "crm_lead_notes"
        ordering = ["-created_at"]


class LeadThread(LeadSubResource):
    lead = models.ForeignKey(Lead, on_delete=models.CASCADE, related_name="threads")
    subject = models.TextField()

    class Meta:
        db_table = "crm_lead_threads"
        ordering = ["-created_at"]


class LeadThreadMessage(TenantModel):
    thread = models.ForeignKey(LeadThread, on_delete=models.CASCADE, related_name="messages")
    author = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    body = models.TextField()
    sent_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "crm_lead_thread_messages"
        ordering = ["sent_at"]


class LeadCall(LeadSubResource):
    lead = models.ForeignKey(Lead, on_delete=models.CASCADE, related_name="calls")
    subject = models.TextField(null=True, blank=True)
    phone = models.TextField(null=True, blank=True)
    direction = models.TextField(default="outbound")
    outcome = models.TextField(null=True, blank=True)
    duration_seconds = models.IntegerField(default=0)
    notes = models.TextField(null=True, blank=True)
    called_at = models.DateTimeField()
    called_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        db_table = "crm_lead_calls"
        ordering = ["-called_at"]


class LeadEmail(LeadSubResource):
    lead = models.ForeignKey(Lead, on_delete=models.CASCADE, related_name="emails")
    subject = models.TextField()
    body = models.TextField(null=True, blank=True)
    to_addresses = models.JSONField(default=list, blank=True)
    sent_at = models.DateTimeField(null=True, blank=True)
    provider_message_id = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "crm_lead_emails"
        ordering = ["-created_at"]


class LeadFile(LeadSubResource):
    lead = models.ForeignKey(Lead, on_delete=models.CASCADE, related_name="files")
    file = models.ForeignKey("core.File", on_delete=models.PROTECT, related_name="+")
    label = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "crm_lead_files"
        ordering = ["-created_at"]


class LeadQuotation(LeadSubResource):
    """Quotations linked to a lead, either generated from inventory or uploaded as a file."""

    lead = models.ForeignKey(Lead, on_delete=models.CASCADE, related_name="quotations")
    quotation_number = models.TextField()
    customer_name = models.TextField(null=True, blank=True)
    valid_until = models.TextField(null=True, blank=True)
    amount = models.DecimalField(max_digits=18, decimal_places=2, default=0)
    status = models.TextField(default="Draft")
    source_type = models.TextField(default="generated")
    items = models.JSONField(default=list, blank=True)
    notes = models.TextField(null=True, blank=True)
    file = models.ForeignKey(
        "core.File", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    uploaded_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        db_table = "crm_lead_quotations"
        ordering = ["-created_at"]


# ---------------------------------------------------------------------------
# Task templates and tasks (db.md §9.3)
# ---------------------------------------------------------------------------
class MasterTask(TenantModel):
    """Reusable task library (api.md §9.3)."""

    title = models.TextField()
    description = models.TextField(null=True, blank=True)
    role = models.TextField(null=True, blank=True)
    department = models.TextField(null=True, blank=True)
    duration_days = models.IntegerField(default=1)
    priority = models.TextField(choices=PRIORITIES, default="Medium")
    sort_order = models.IntegerField(default=0)
    #: A master task may apply to several stages (the frontend's `stages[]`).
    #: Saving the master keeps one linked ``StageTask`` per stage in step
    #: (``services.sync_master_task_stages``), which is what the automation runs.
    stages = models.ManyToManyField(Stage, blank=True, related_name="master_tasks")
    #: The task form (``Form`` of kind ``task``) a task of this type is worked in.
    form = models.ForeignKey(
        "Form", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    is_active = models.BooleanField(default=True)
    #: Picked into Lead Stage Tasks' "Task Roles" with its Add Task. A new
    #: master joins the library only; it is never listed there on its own.
    in_task_roles = models.BooleanField(default=False)

    class Meta:
        db_table = "crm_master_tasks"
        ordering = ["sort_order", "title"]


class StageTask(TenantModel):
    """Per-stage template. ``auto_create`` is what the stage automation reads."""

    stage = models.ForeignKey(Stage, on_delete=models.CASCADE, related_name="stage_tasks")
    master_task = models.ForeignKey(
        MasterTask, null=True, blank=True, on_delete=models.SET_NULL, related_name="stage_tasks"
    )
    #: Overrides the master task's form for this stage; either one is copied
    #: onto generated tasks as ``extra.taskFormId``.
    form = models.ForeignKey(
        "Form", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    title = models.TextField()
    description = models.TextField(null=True, blank=True)
    assignee_role = models.TextField(null=True, blank=True)
    department = models.TextField(null=True, blank=True)
    offset_days = models.IntegerField(default=0)
    priority = models.TextField(choices=PRIORITIES, default="Medium")
    sort_order = models.IntegerField(default=0)
    required = models.BooleanField(default=False)
    auto_create = models.BooleanField(default=True)
    repeats = models.BooleanField(default=False)
    #: Lead Stage Tasks' "Max repeats": at most this many tasks per lead from
    #: this template (re-entering the stage makes another, up to the cap).
    #: Null keeps the older yes/no ``repeats`` behaviour.
    max_repeats = models.PositiveIntegerField(null=True, blank=True)
    #: Add Task to Stage's "Default Time": the time of day generated tasks are
    #: due (their date stays ``offset_days`` out). Null keeps no due time.
    default_time = models.TimeField(null=True, blank=True)

    class Meta:
        db_table = "crm_stage_tasks"
        ordering = ["sort_order", "title"]


class Task(ApprovalMixin, TenantModel, LegacyIdMixin):
    task_number = models.TextField(null=True, blank=True)
    lead = models.ForeignKey(
        Lead, null=True, blank=True, on_delete=models.CASCADE, related_name="tasks"
    )
    deal = models.ForeignKey(
        "Deal", null=True, blank=True, on_delete=models.CASCADE, related_name="tasks"
    )
    stage_task = models.ForeignKey(
        StageTask, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    title = models.TextField()
    description = models.TextField(null=True, blank=True)
    assignee = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="crm_tasks"
    )
    assignee_role = models.TextField(null=True, blank=True)
    department = models.TextField(null=True, blank=True)
    due_date = models.DateField(null=True, blank=True)
    priority = models.TextField(choices=PRIORITIES, default="Medium")
    status = models.TextField(choices=TASK_STATUSES, default="Open")
    source = models.TextField(default=MANUAL_SOURCE)
    outcome = models.TextField(choices=TASK_OUTCOMES, null=True, blank=True)
    next_action = models.TextField(choices=NEXT_ACTIONS, null=True, blank=True)
    #: Screen-level extras with no column of their own: due time, linked task form
    #: and its answers, linked proposal / delivery challan.
    extra = models.JSONField(default=dict, blank=True)
    completion_note = models.TextField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    completed_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    follow_up_task = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.SET_NULL, related_name="spawned_from"
    )

    class Meta:
        db_table = "crm_tasks"
        ordering = ["due_date", "-created_at"]
        constraints = [
            models.CheckConstraint(
                condition=models.Q(lead__isnull=False) | models.Q(deal__isnull=False),
                name="ck_crm_task_parent",
            )
        ]
        indexes = [
            models.Index(
                fields=["client", "assignee", "status", "due_date"],
                name="ix_crm_tasks_assignee",
            )
        ]

    def __str__(self):
        return self.title


class TaskAllocation(TenantModel, LegacyIdMixin):
    """A **separate entity** from lead tasks (api.md §9.3).

    This is internal work assignment, not lead follow-up. Every assignment and
    status change appends a human-readable ``audit`` line, generated server-side
    from the structured record.
    """

    STATUSES = [
        ("Pending", "Pending"),
        ("In Progress", "In Progress"),
        ("Completed", "Completed"),
    ]

    title = models.TextField()
    description = models.TextField(null=True, blank=True)
    department = models.TextField(null=True, blank=True)
    assignee = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="allocations"
    )
    assigned_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    priority = models.TextField(
        choices=[("Low", "Low"), ("Medium", "Medium"), ("High", "High")], default="Medium"
    )
    deadline = models.DateTimeField(null=True, blank=True)
    status = models.TextField(choices=STATUSES, default="Pending")
    file = models.ForeignKey(
        "core.File", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    file_name = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "crm_task_allocations"
        ordering = ["-created_at"]


#: How a lead or task came to its assignee (``TaskAllocationAudit.action`` on
#: assignment-history rows).
ASSIGNMENT_TYPES = [
    ("auto", "Auto (round-robin)"),
    ("manual", "Manual"),
    ("forward", "Forward"),
    ("fallback", "Fallback to pool manager"),
    ("escalated", "Unassigned - Escalated"),
]


class TaskAllocationAudit(TenantModel):
    """The assignment trail.

    For an internal ``TaskAllocation`` a row is one human-readable line
    (``assigned`` / ``status`` / ``reassigned``). For a lead or a lead task the
    same table holds the full assignment history (spec section 3): ``lead`` /
    ``task``, previous and new employee, the allocation type in ``action``
    (see ``ASSIGNMENT_TYPES``), who did it (``actor``), when (``created_at``)
    and why (``reason``).
    """

    allocation = models.ForeignKey(
        TaskAllocation, null=True, blank=True, on_delete=models.CASCADE, related_name="audit_entries"
    )
    lead = models.ForeignKey(
        Lead, null=True, blank=True, on_delete=models.CASCADE, related_name="assignment_history"
    )
    task = models.ForeignKey(
        Task, null=True, blank=True, on_delete=models.CASCADE, related_name="assignment_history"
    )
    pool = models.ForeignKey(
        "CallingPoolConfig", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    previous_assignee = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    new_assignee = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    reason = models.TextField(blank=True, default="")
    action = models.TextField()
    text = models.TextField()
    actor = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        db_table = "crm_task_allocation_audit"
        ordering = ["created_at"]


# ---------------------------------------------------------------------------
# Round-robin calling pools (spec section 3)
# ---------------------------------------------------------------------------
#: The task-type key a pool uses for "new leads" (who owns a new lead).
LEAD_TYPE_KEY = "lead"
POOL_FALLBACKS = [
    ("manager", "Assign to the pool manager"),
    ("escalate", "Hold as Unassigned - Escalated"),
]


class CallingPoolConfig(TenantModel):
    """A calling team whose members take new leads / calling tasks in turn.

    ``task_types`` holds the work the pool takes: ``"lead"`` (owner of a new
    lead) and/or Tasks Master ids; ``task_roles`` adds generated tasks by their
    role ("Tele Caller Executive"). The rotation pointer (``last_member`` /
    ``last_sequence``) is only moved by an automatic allocation -- a manual
    reassignment never touches it.
    """

    name = models.TextField()
    description = models.TextField(null=True, blank=True)
    is_active = models.BooleanField(default=True)
    sort_order = models.IntegerField(default=0)
    task_types = models.JSONField(default=list, blank=True)
    task_roles = models.JSONField(default=list, blank=True)
    #: Max pending (open) calling tasks a member may hold before being skipped.
    workload_cap = models.PositiveIntegerField(null=True, blank=True)
    manager = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    fallback_mode = models.TextField(choices=POOL_FALLBACKS, default="escalate")
    last_member = models.ForeignKey(
        "CallingPoolMember", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    last_sequence = models.IntegerField(null=True, blank=True)
    last_assigned_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "crm_calling_pools"
        ordering = ["sort_order", "name"]
        constraints = [
            models.UniqueConstraint(
                fields=["client", "name"],
                condition=models.Q(deleted_at__isnull=True),
                name="uq_crm_calling_pool_name",
            )
        ]

    def __str__(self):
        return self.name


class CallingPoolMember(TenantModel):
    pool = models.ForeignKey(CallingPoolConfig, on_delete=models.CASCADE, related_name="members")
    user = models.ForeignKey("accounts.User", on_delete=models.CASCADE, related_name="+")
    sequence = models.IntegerField(default=0)
    is_active = models.BooleanField(default=True)
    is_available = models.BooleanField(default=True)
    availability_note = models.TextField(blank=True, default="")
    #: Subset of the pool's task types this member takes; empty = all of them.
    task_types = models.JSONField(default=list, blank=True)
    #: Overrides the pool's workload cap for this member.
    workload_cap = models.PositiveIntegerField(null=True, blank=True)

    class Meta:
        db_table = "crm_calling_pool_members"
        ordering = ["sequence", "created_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["pool", "user"],
                condition=models.Q(deleted_at__isnull=True),
                name="uq_crm_calling_pool_member",
            )
        ]


# ---------------------------------------------------------------------------
# Deals, contracts, projects (db.md §9.4)
# ---------------------------------------------------------------------------
class Deal(ApprovalMixin, TenantModel, LegacyIdMixin):
    STAGES = [
        ("Draft", "Draft"),
        ("In Progress", "In Progress"),
        ("Sent", "Sent"),
        ("Open", "Open"),
        ("Revised", "Revised"),
        ("Declined", "Declined"),
        ("Won", "Won"),
        ("Lost", "Lost"),
    ]

    deal_number = models.TextField()
    title = models.TextField()
    lead = models.ForeignKey(
        Lead, null=True, blank=True, on_delete=models.SET_NULL, related_name="deals"
    )
    party = models.ForeignKey(
        "masters.Party", null=True, blank=True, on_delete=models.SET_NULL, related_name="deals"
    )
    owner = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="owned_deals"
    )
    stage = models.TextField(choices=STAGES, default="Draft")
    value = models.DecimalField(max_digits=18, decimal_places=2, default=0)
    probability = models.SmallIntegerField(null=True, blank=True)
    expected_close_date = models.DateField(null=True, blank=True)
    closed_at = models.DateTimeField(null=True, blank=True)
    lost_reason = models.ForeignKey(
        LostReason, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    quotation_id = models.UUIDField(null=True, blank=True)
    crm_project = models.ForeignKey(
        "CrmProject", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    #: What the deal card captures as text; ``party``/``owner`` stay the links.
    client_name = models.TextField(null=True, blank=True)
    contact_phone = models.TextField(null=True, blank=True)
    product = models.TextField(null=True, blank=True)
    source_label = models.TextField(null=True, blank=True)
    tag = models.TextField(null=True, blank=True)
    notes = models.TextField(null=True, blank=True)
    #: The deal page's pricing: ``[{id, name, description, qty, rate, unit}]`` plus discount / tax.
    line_items = models.JSONField(default=list, blank=True)
    discount = models.DecimalField(max_digits=18, decimal_places=2, default=0)
    tax_rate = models.DecimalField(max_digits=7, decimal_places=4, default=0)
    description = models.TextField(null=True, blank=True)
    #: ``[{fileId, name, size, mimeType, uploadedBy, createdAt}]`` -- uploaded ``core.File`` refs.
    documents = models.JSONField(default=list, blank=True)

    class Meta:
        db_table = "crm_deals"
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["client", "deal_number"],
                condition=models.Q(deleted_at__isnull=True),
                name="uq_crm_deal_number",
            ),
            models.CheckConstraint(
                condition=models.Q(probability__isnull=True)
                | models.Q(probability__gte=0, probability__lte=100),
                name="ck_crm_deal_probability",
            ),
        ]
        indexes = [models.Index(fields=["client", "stage"], name="ix_crm_deals_stage")]

    def __str__(self):
        return f"{self.deal_number} {self.title}"


class DealActivity(models.Model):
    id = models.BigAutoField(primary_key=True)
    deal = models.ForeignKey(Deal, on_delete=models.CASCADE, related_name="activities")
    type = models.TextField()
    description = models.TextField(null=True, blank=True)
    actor = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "crm_deal_activities"
        ordering = ["-created_at"]


class Contract(TenantModel, LegacyIdMixin):
    """``displayStatus`` (``Expiring Soon``, ``Expired``) is derived from
    ``end_date`` at read time, never stored (db.md §9.4)."""

    STATUSES = [
        ("Draft", "Draft"),
        ("Pending", "Pending"),
        ("Accepted", "Accepted"),
        ("Declined", "Declined"),
        ("Active", "Active"),
        ("Closed", "Closed"),
        ("Cancelled", "Cancelled"),
    ]

    contract_number = models.TextField()
    title = models.TextField()
    party = models.ForeignKey("masters.Party", on_delete=models.PROTECT, related_name="contracts")
    deal = models.ForeignKey(
        Deal, null=True, blank=True, on_delete=models.SET_NULL, related_name="contracts"
    )
    template_key = models.TextField(null=True, blank=True)
    contract_type = models.TextField(null=True, blank=True)
    value = models.DecimalField(max_digits=18, decimal_places=2, null=True, blank=True)
    start_date = models.DateField()
    end_date = models.DateField()
    status = models.TextField(choices=STATUSES, default="Draft")
    body = models.TextField(null=True, blank=True)
    signed_file = models.ForeignKey(
        "core.File", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    signed_at = models.DateTimeField(null=True, blank=True)
    expiring_soon_days = models.IntegerField(default=30)
    #: The customer as the contract names it (defaults to the party's name).
    customer_name = models.TextField(null=True, blank=True)
    description = models.TextField(null=True, blank=True)
    terms = models.TextField(null=True, blank=True)
    #: Dual e-signature capture (client and company authorized representatives)
    client_signature = models.TextField(null=True, blank=True)
    client_signed_by = models.TextField(null=True, blank=True)
    client_signed_at = models.DateTimeField(null=True, blank=True)
    company_signature = models.TextField(null=True, blank=True)
    company_signed_by = models.TextField(null=True, blank=True)
    company_signed_at = models.DateTimeField(null=True, blank=True)
    rejection_reason = models.TextField(null=True, blank=True)
    pdf_file = models.ForeignKey(
        "core.File", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    pdf_generated_at = models.DateTimeField(null=True, blank=True)
    email_dispatched_at = models.DateTimeField(null=True, blank=True)
    #: ``[{fileId, name, size, mimeType, uploadedBy, createdAt}]`` -- uploaded ``core.File`` refs.
    attachments = models.JSONField(default=list, blank=True)
    notify_customer = models.BooleanField(default=False)

    class Meta:
        db_table = "crm_contracts"
        ordering = ["-start_date"]
        constraints = [
            models.UniqueConstraint(
                fields=["client", "contract_number"],
                condition=models.Q(deleted_at__isnull=True),
                name="uq_contract_number",
            ),
            # assertContractDates (api.md §9.5)
            models.CheckConstraint(
                condition=models.Q(end_date__gt=models.F("start_date")),
                name="ck_contract_dates",
            ),
        ]

    def __str__(self):
        return self.contract_number


class ContractTemplate(TenantModel):
    """Tenant-customizable contract template (name, default type, description, terms)."""

    name = models.TextField()
    contract_type = models.TextField(blank=True, default="")
    description = models.TextField(blank=True, default="")
    terms = models.TextField(blank=True, default="")
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "crm_contract_templates"
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(
                fields=["client", "name"],
                condition=models.Q(deleted_at__isnull=True),
                name="uq_crm_contract_tpl_name",
            )
        ]

    def __str__(self):
        return self.name


class CrmProject(TenantModel, LegacyIdMixin):
    """Deliberately separate from ``pms_projects`` (db.md §9.4).

    They are different entities with different lifecycles; merging them would
    force PMS stage machinery onto CRM's lightweight project card.
    """

    name = models.TextField()
    code = models.TextField(null=True, blank=True)
    party = models.ForeignKey(
        "masters.Party", null=True, blank=True, on_delete=models.SET_NULL, related_name="crm_projects"
    )
    deal = models.ForeignKey(
        Deal, null=True, blank=True, on_delete=models.SET_NULL, related_name="crm_projects"
    )
    owner = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    start_date = models.DateField(null=True, blank=True)
    end_date = models.DateField(null=True, blank=True)
    status = models.TextField(default="Active")
    value = models.DecimalField(max_digits=18, decimal_places=2, null=True, blank=True)
    progress = models.SmallIntegerField(default=0)
    description = models.TextField(null=True, blank=True)
    #: Free-text fallbacks for when the customer / manager is not a linked record.
    customer_name = models.TextField(null=True, blank=True)
    manager_name = models.TextField(null=True, blank=True)
    team = models.TextField(null=True, blank=True)
    project_type = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "crm_projects"
        ordering = ["-created_at"]


# ---------------------------------------------------------------------------
# Allocation, tracking and forms (db.md §9.5)
# ---------------------------------------------------------------------------
class UserAllocation(TenantModel):
    user = models.ForeignKey("accounts.User", on_delete=models.CASCADE, related_name="crm_allocations")
    territory = models.TextField(null=True, blank=True)
    city = models.TextField(null=True, blank=True)
    state = models.TextField(null=True, blank=True)
    industry = models.ForeignKey(
        Industry, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    weight = models.SmallIntegerField(default=1)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "crm_user_allocations"


class UserLocation(models.Model):
    """High-volume, append-only field-user pings.

    db.md §9.5 asks for monthly partitions and 90-day retention; the retention
    sweep lives in the maintenance command.
    """

    id = models.BigAutoField(primary_key=True)
    client = models.ForeignKey("accounts.Client", on_delete=models.CASCADE, related_name="+")
    user = models.ForeignKey("accounts.User", on_delete=models.CASCADE, related_name="location_pings")
    latitude = models.DecimalField(max_digits=9, decimal_places=6)
    longitude = models.DecimalField(max_digits=9, decimal_places=6)
    accuracy = models.DecimalField(max_digits=9, decimal_places=2, null=True, blank=True)
    recorded_at = models.DateTimeField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "crm_user_locations"
        ordering = ["-recorded_at"]
        indexes = [
            models.Index(fields=["client", "user", "-recorded_at"], name="ix_crm_user_locations")
        ]


class Form(TenantModel, LegacyIdMixin):
    """The one place a builder-authored tree genuinely belongs in jsonb."""

    name = models.TextField()
    slug = models.SlugField(max_length=140, null=True, blank=True)
    schema = models.JSONField(default=dict)
    is_published = models.BooleanField(default=False)
    published_at = models.DateTimeField(null=True, blank=True)
    kind = models.TextField(default="lead")  # lead | task
    #: Lead Create Form's Active / Inactive toggle. Only an active lead form is
    #: offered when a lead is created (and accepted by the API); turning it off
    #: keeps the form, its layout and the leads made with it.
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "crm_forms"
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(
                fields=["client", "slug"],
                condition=models.Q(slug__isnull=False, deleted_at__isnull=True),
                name="uq_crm_form_slug",
            )
        ]

    def __str__(self):
        return self.name


class FormSubmission(TenantModel):
    """Keeps the raw ``payload`` **and** the created lead id, so a mapping bug
    can be replayed without losing the customer's input (db.md §9.5)."""

    form = models.ForeignKey(Form, on_delete=models.CASCADE, related_name="submissions")
    payload = models.JSONField(default=dict)
    lead = models.ForeignKey(
        Lead, null=True, blank=True, on_delete=models.SET_NULL, related_name="submissions"
    )
    ip = models.GenericIPAddressField(null=True, blank=True)
    user_agent = models.TextField(null=True, blank=True)
    submitted_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "crm_form_submissions"
        ordering = ["-submitted_at"]


# ---------------------------------------------------------------------------
# Lead Source Integrations & Webhooks (Meta, Google, LinkedIn, etc.)
# ---------------------------------------------------------------------------
class LeadSourceIntegration(TenantModel):
    """
    Connected lead source provider (Meta Lead Ads, Google Ads, LinkedIn, etc.).
    Holds provider identifier, external account identifier (e.g. Meta Page ID),
    encrypted credentials (access tokens), and tenant-level defaults/field mappings.
    """

    provider = models.TextField(help_text="Provider key, e.g. 'meta'")
    name = models.TextField(help_text="Human-readable integration label")
    external_account_id = models.TextField(
        help_text="Provider external account or page ID (e.g. Meta Page ID)"
    )
    encrypted_credentials = models.TextField(
        default="", blank=True, help_text="Encrypted credentials / access tokens"
    )
    settings = models.JSONField(
        default=dict, blank=True, help_text="Default owner, stage, field mappings, etc."
    )
    is_active = models.BooleanField(default=True)
    last_synced_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "crm_lead_source_integrations"
        ordering = ["provider", "name"]
        constraints = [
            models.UniqueConstraint(
                fields=["client", "provider", "external_account_id"],
                condition=models.Q(deleted_at__isnull=True),
                name="uq_crm_lead_source_integ",
            )
        ]

    def __str__(self):
        return f"{self.provider}: {self.name} ({self.external_account_id})"


class LeadWebhookEvent(AuditedModel):
    """
    Raw inbound lead webhook event log for idempotency, audit trail, and async processing.
    """

    WEBHOOK_STATUSES = [
        ("pending", "Pending"),
        ("processing", "Processing"),
        ("processed", "Processed"),
        ("failed", "Failed"),
        ("duplicate", "Duplicate"),
    ]

    client = models.ForeignKey(
        "accounts.Client",
        null=True,
        blank=True,
        on_delete=models.CASCADE,
        related_name="+",
    )
    integration = models.ForeignKey(
        LeadSourceIntegration,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="webhook_events",
    )
    provider = models.TextField(db_index=True)
    external_lead_id = models.TextField(db_index=True)
    payload = models.JSONField(default=dict)
    status = models.TextField(choices=WEBHOOK_STATUSES, default="pending")
    attempts = models.IntegerField(default=0)
    error_message = models.TextField(blank=True, default="")
    processed_at = models.DateTimeField(null=True, blank=True)
    lead = models.ForeignKey(
        Lead,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="webhook_events",
    )

    class Meta:
        db_table = "crm_lead_webhook_events"
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["client", "provider", "external_lead_id"],
                condition=models.Q(client__isnull=False),
                name="uq_crm_webhook_event_client_ext_id",
            ),
        ]

    def __str__(self):
        return f"{self.provider} event {self.external_lead_id} ({self.status})"


MEETING_TYPES = [
    ("Video Call", "Video Call"),
    ("In-Person", "In-Person"),
    ("Phone", "Phone"),
]
MEETING_STATUSES = [
    ("Scheduled", "Scheduled"),
    ("Completed", "Completed"),
    ("Cancelled", "Cancelled"),
    ("Rescheduled", "Rescheduled"),
]


class Meeting(TenantModel):
    """Scheduled CRM meeting (separate from one-line activity logs)."""

    title = models.TextField()
    description = models.TextField(null=True, blank=True)
    meeting_type = models.TextField(choices=MEETING_TYPES, default="Video Call")
    status = models.TextField(choices=MEETING_STATUSES, default="Scheduled")
    start_at = models.DateTimeField()
    end_at = models.DateTimeField()
    location = models.TextField(null=True, blank=True)
    meeting_link = models.TextField(null=True, blank=True)
    organizer = models.ForeignKey(
        "accounts.User",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="organized_crm_meetings",
    )
    attendees = models.ManyToManyField(
        "accounts.User",
        blank=True,
        related_name="crm_meetings",
    )
    lead = models.ForeignKey(
        Lead, null=True, blank=True, on_delete=models.SET_NULL, related_name="meetings"
    )
    deal = models.ForeignKey(
        "Deal", null=True, blank=True, on_delete=models.SET_NULL, related_name="meetings"
    )

    class Meta:
        db_table = "crm_meetings"
        ordering = ["start_at", "-created_at"]
        indexes = [
            models.Index(
                fields=["client", "start_at", "status"],
                name="ix_crm_meetings_start",
            )
        ]

    def __str__(self):
        return self.title


# ---------------------------------------------------------------------------
# Greeting Templates & Logs
# ---------------------------------------------------------------------------
GREETING_AUDIENCES = [
    ("customer", "Customer"),
    ("employee", "Employee"),
    ("both", "Both"),
]

GREETING_TYPES = [
    ("birthday", "Birthday"),
    ("work_anniversary", "Work Anniversary"),
    ("wedding_anniversary", "Wedding / Business Anniversary"),
    ("welcome", "Welcome / Onboarding"),
    ("festival", "Festival / Seasonal"),
    ("deal_won", "Deal Won / Thank You"),
    ("custom", "Custom"),
]

GREETING_CHANNELS = [
    ("email", "Email"),
    ("in_app", "In-App Notification"),
    ("both", "Email & In-App"),
]

GREETING_TRIGGER_MODES = [
    ("auto_daily", "Automatic (Daily Date Match)"),
    ("auto_event", "Automatic (Event)"),
    ("manual", "Manual / Campaign"),
]

GREETING_RECIPIENT_SCOPES = [
    ("all", "All Audience"),
    ("selected", "Selected Recipients"),
]


class GreetingTemplate(TenantModel):
    """Dynamic, tenant-editable greeting template for customers and employees."""

    name = models.TextField()
    audience = models.TextField(choices=GREETING_AUDIENCES, default="both")
    greeting_type = models.TextField(choices=GREETING_TYPES, default="custom")
    channel = models.TextField(choices=GREETING_CHANNELS, default="email")
    trigger_mode = models.TextField(choices=GREETING_TRIGGER_MODES, default="manual")
    scheduled_date = models.DateField(null=True, blank=True)
    recipient_scope = models.TextField(choices=GREETING_RECIPIENT_SCOPES, default="all")
    target_user_ids = models.JSONField(default=list, blank=True)
    target_party_ids = models.JSONField(default=list, blank=True)
    target_contact_ids = models.JSONField(default=list, blank=True)
    subject = models.TextField(blank=True, default="")
    body_html = models.TextField(blank=True, default="")
    body_text = models.TextField(blank=True, default="")
    banner_url = models.TextField(null=True, blank=True)
    accent_color = models.TextField(default="#2563eb")
    is_active = models.BooleanField(default=True)
    is_default = models.BooleanField(default=False)

    class Meta:
        db_table = "crm_greeting_templates"
        ordering = ["greeting_type", "name"]
        indexes = [
            models.Index(
                fields=["client", "audience", "greeting_type"],
                name="ix_crm_greeting_tpl_type",
                condition=models.Q(deleted_at__isnull=True),
            )
        ]

    def __str__(self):
        return f"{self.name} ({self.audience})"


class GreetingLog(TenantModel):
    """Audit and deduplication log for sent greetings."""

    template = models.ForeignKey(
        GreetingTemplate,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="logs",
    )
    recipient_type = models.TextField()  # user | party_contact | party | lead
    recipient_id = models.UUIDField(null=True, blank=True)
    recipient_name = models.TextField(blank=True, default="")
    recipient_email = models.TextField(blank=True, default="")
    channel = models.TextField(default="email")
    subject = models.TextField(blank=True, default="")
    status = models.TextField(default="sent")  # sent | failed | skipped
    error_message = models.TextField(null=True, blank=True)
    occasion_year = models.IntegerField(null=True, blank=True)
    sent_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "crm_greeting_logs"
        ordering = ["-sent_at"]
        indexes = [
            models.Index(
                fields=["client", "template", "recipient_id", "occasion_year"],
                name="ix_crm_greeting_log_dedupe",
            )
        ]

    def __str__(self):
        return f"{self.recipient_name} - {self.status}"
