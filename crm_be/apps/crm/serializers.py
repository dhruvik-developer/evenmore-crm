"""CRM serializers (api.md §9)."""
import re

from django.core.exceptions import ValidationError as DjangoValidationError
from django.utils import timezone
from rest_framework import serializers

from apps.core.serializers import (
    BaseModelSerializer,
    BaseSerializer,
    MoneyField,
    TenantPrimaryKeyRelatedField,
)
from apps.core.validators import validate_email_format, validate_phone_number

from .models import (
    LEAD_TYPE_KEY,
    CallingPoolConfig,
    CallingPoolMember,
    Contract,
    ContractTemplate,
    CrmProject,
    Deal,
    DealActivity,
    DealStage,
    Form,
    FormSubmission,
    GreetingLog,
    GreetingTemplate,
    Industry,
    Lead,
    LeadCall,
    LeadEmail,
    LeadFile,
    LeadNote,
    LeadProduct,
    LeadQuotation,
    LeadSource,
    LeadThread,
    LeadThreadMessage,
    LeadUser,
    LostReason,
    MasterTask,
    Meeting,
    Source,
    Stage,
    StageTask,
    Task,
    TaskAllocation,
    TaskAllocationAudit,
    UserAllocation,
    UserLocation,
)


def signed_file_refs(refs, client_id, request=None):
    """``[{fileId, ...}]`` stored on a record -> the same rows, each with a signed ``url``.

    Download links expire, so they are minted per read rather than stored.
    """
    refs = refs if isinstance(refs, list) else []
    ids = [row.get("fileId") for row in refs if isinstance(row, dict) and row.get("fileId")]
    if not ids:
        return refs
    from apps.core.files import public_url
    from apps.core.models import File

    files = {str(row.id): row for row in File.objects.filter(pk__in=ids, client_id=client_id)}
    return [
        {**row, "url": public_url(files.get(str(row.get("fileId"))), request)}
        if isinstance(row, dict) and row.get("fileId") else row
        for row in refs
    ]


# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------
class StageSerializer(BaseModelSerializer):
    """Lead stages are data, not an enum -- ``icon``/``bg``/``fg`` are rendered
    directly, so they are persisted (api.md §9.3)."""

    order = serializers.IntegerField(source="sequence", required=False)
    dealStage = serializers.CharField(source="deal_stage", required=False, allow_null=True, allow_blank=True)
    status = serializers.SerializerMethodField()
    count = serializers.SerializerMethodField()

    class Meta:
        model = Stage
        fields = [
            "id", "name", "order", "sequence", "color", "icon", "bg", "fg",
            "is_won", "is_lost", "is_active", "deal_stage", "dealStage",
            "status", "count",
            "created_at", "updated_at",
        ]

    def get_status(self, stage):
        return "Active" if stage.is_active else "Inactive"

    def get_count(self, stage):
        return getattr(stage, "lead_count", None)

    def validate(self, attrs):
        is_won = attrs.get("is_won", getattr(self.instance, "is_won", False))
        is_lost = attrs.get("is_lost", getattr(self.instance, "is_lost", False))
        if is_won and is_lost:
            raise serializers.ValidationError(
                {"is_lost": "A stage cannot be marked both won and lost."}
            )
        deal_stage = attrs.get("deal_stage")
        if deal_stage == "":
            attrs["deal_stage"] = None
        elif deal_stage is not None and deal_stage not in ("Draft", "In Progress", "Lost", "Won"):
            raise serializers.ValidationError(
                {"dealStage": "Must be one of: Draft, In Progress, Lost, Won."}
            )
        return attrs


class DealStageSerializer(BaseModelSerializer):
    order = serializers.IntegerField(source="sequence", required=False)
    #: What System Setup's Deal Stages table shows: Active / Inactive and how
    #: many deals sit in the stage (``Deal.stage`` holds the stage name).
    status = serializers.SerializerMethodField()
    count = serializers.SerializerMethodField()

    class Meta:
        model = DealStage
        fields = [
            "id", "name", "order", "sequence", "pipeline", "icon", "bg", "fg",
            "is_won", "is_lost", "is_active", "status", "count",
        ]

    def get_status(self, stage):
        return "Active" if stage.is_active else "Inactive"

    def get_count(self, stage):
        return Deal.objects.filter(
            client_id=stage.client_id, stage__iexact=stage.name, deleted_at__isnull=True
        ).count()

    def validate(self, attrs):
        is_won = attrs.get("is_won", getattr(self.instance, "is_won", False))
        is_lost = attrs.get("is_lost", getattr(self.instance, "is_lost", False))
        if is_won and is_lost:
            raise serializers.ValidationError(
                {"is_lost": "A deal stage cannot be marked both won and lost."}
            )
        return attrs


class SourceSerializer(BaseModelSerializer):
    class Meta:
        model = Source
        fields = ["id", "name", "is_active"]


class IndustrySerializer(BaseModelSerializer):
    class Meta:
        model = Industry
        fields = ["id", "name"]


class LostReasonSerializer(BaseModelSerializer):
    class Meta:
        model = LostReason
        fields = ["id", "name"]


APPROVAL_FIELDS = (
    "approvalStatus",
    "approvalRequestedById",
    "approvalRequestedBy",
    "approvalRequestedAt",
    "approvedById",
    "approvedBy",
    "approvedAt",
    "approvalNote",
)


class ApprovalFieldsMixin(serializers.Serializer):
    """Shared read-only approval metadata exposed on Lead, Task, and Deal."""

    approvalStatus = serializers.CharField(source="approval_status", read_only=True)
    approvalRequestedById = serializers.CharField(
        source="approval_requested_by_id", read_only=True, default=None
    )
    approvalRequestedBy = serializers.CharField(
        source="approval_requested_by.name", read_only=True, default=None
    )
    approvalRequestedAt = serializers.DateTimeField(
        source="approval_requested_at", read_only=True, default=None
    )
    approvedById = serializers.CharField(
        source="approved_by_id", read_only=True, default=None
    )
    approvedBy = serializers.CharField(
        source="approved_by.name", read_only=True, default=None
    )
    approvedAt = serializers.DateTimeField(
        source="approved_at", read_only=True, default=None
    )
    approvalNote = serializers.CharField(
        source="approval_note", read_only=True, default=None
    )


class ApprovalActionSerializer(BaseSerializer):
    """Payload for request-approval / approve / reject actions."""

    note = serializers.CharField(required=False, allow_blank=True, allow_null=True)


# ---------------------------------------------------------------------------
# Leads (api.md §9.1)
# ---------------------------------------------------------------------------
class LeadSerializer(ApprovalFieldsMixin, BaseModelSerializer):
    """The lead row, including the eight counters computed server-side."""

    leadNumber = serializers.CharField(source="lead_number", read_only=True)
    #: The customer the lead was converted to (``party``), for the lead's
    #: estimate / quotation forms.
    customerName = serializers.CharField(source="party.name", read_only=True, default=None)
    convertedDealId = serializers.CharField(source="converted_deal_id", read_only=True, default=None)
    status = serializers.CharField(source="stage.name", read_only=True)
    #: The stage's closed flags, so "active" counts need not match stage names.
    is_won = serializers.BooleanField(source="stage.is_won", read_only=True, default=False)
    is_lost = serializers.BooleanField(source="stage.is_lost", read_only=True, default=False)
    stageId = TenantPrimaryKeyRelatedField(
        source="stage", model="crm.Stage", required=False, allow_null=False
    )
    source = serializers.CharField(source="source.name", read_only=True)
    sourceId = TenantPrimaryKeyRelatedField(
        source="source", model="crm.Source", required=False, allow_null=True
    )
    owner = serializers.CharField(source="owner.name", read_only=True)
    ownerId = TenantPrimaryKeyRelatedField(
        source="owner", model="accounts.User", required=False, allow_null=True
    )
    createdOn = serializers.DateField(source="created_on", required=False)
    avatarColor = serializers.CharField(
        source="avatar_color", required=False, allow_null=True
    )

    productsCount = serializers.SerializerMethodField()
    sourcesCount = serializers.SerializerMethodField()
    filesCount = serializers.SerializerMethodField()
    openTasksCount = serializers.SerializerMethodField()
    callsCount = serializers.SerializerMethodField()
    estimatesCount = serializers.SerializerMethodField()
    deliveryChallansCount = serializers.SerializerMethodField()
    salesInvoicesCount = serializers.SerializerMethodField()
    #: The linked customer party's outstanding balance. A lead is not a posted
    #: document, so this is 0 unless the lead is attached to a customer -- which
    #: is what the sales "Customer Account" picker shows next to the name.
    balance = serializers.SerializerMethodField()
    #: What to show for this lead: the company if it has one, else the contact.
    displayName = serializers.SerializerMethodField()
    #: The Lead Create Form a new lead was entered with. Write-only: it has to
    #: be an active lead form, and the lead keeps a submission row for it.
    formId = TenantPrimaryKeyRelatedField(
        model="crm.Form", write_only=True, required=False, allow_null=True
    )
    sourceProvider = serializers.CharField(
        source="source_provider", required=False, allow_null=True
    )
    externalLeadId = serializers.CharField(
        source="external_lead_id", required=False, allow_null=True
    )
    sourcePlatform = serializers.CharField(
        source="source_platform", required=False, allow_null=True
    )
    party = TenantPrimaryKeyRelatedField(
        model="masters.Party", required=False, allow_null=True
    )
    lost_reason = TenantPrimaryKeyRelatedField(
        model="crm.LostReason", required=False, allow_null=True
    )
    sourceMeta = serializers.JSONField(
        source="source_meta", required=False
    )
    #: Canonical origin status so the lead list can distinguish Manual Form, Meta Ads, and Other.
    leadOrigin = serializers.SerializerMethodField()
    leadOriginLabel = serializers.SerializerMethodField()
    #: Won -> customer (spec section 11): ``party`` is the customer link.
    customerId = serializers.CharField(source="party_id", read_only=True, default=None)
    customerCode = serializers.CharField(source="party.code", read_only=True, default=None)
    conversionDate = serializers.DateTimeField(source="conversion_date", read_only=True)
    convertedById = serializers.CharField(source="converted_by_id", read_only=True, default=None)
    convertedBy = serializers.CharField(source="converted_by.name", read_only=True, default=None)

    class Meta:
        model = Lead
        fields = [
            "id", "leadNumber", "name", "company", "phone", "email", "status",
            "is_won", "is_lost", "stageId", "owner", "ownerId", "createdOn", "source", "sourceId",
            "city", "state", "country", "amount", "job_title", "industry",
            "avatarColor", "latitude", "longitude", "is_pinned", "party", "customerName", "convertedDealId",
            "lost_reason", "custom_values", "formId",
            "balance", "displayName",
            "sourceProvider", "externalLeadId", "sourcePlatform", "sourceMeta",
            "leadOrigin", "leadOriginLabel",
            "productsCount", "sourcesCount", "filesCount", "openTasksCount",
            "callsCount", "estimatesCount", "deliveryChallansCount",
            "salesInvoicesCount",
            "customerId", "customerCode", "conversionDate", "convertedById", "convertedBy",
            *APPROVAL_FIELDS,
            "created_at", "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at"]

    def validate(self, attrs):
        form = attrs.pop("formId", None)
        self.lead_form = None
        if form is not None and self.instance is None:
            if form.kind != "lead" or form.deleted_at is not None:
                raise serializers.ValidationError({"formId": "Pick a lead create form."})
            if not form.is_active:
                raise serializers.ValidationError(
                    {"formId": "This lead form is inactive. Activate it in Lead Create Form first."}
                )
            self.lead_form = form
        return super().validate(attrs)

    def validate_amount(self, value):
        if value is not None and value < 0:
            raise serializers.ValidationError("Can't be negative.")
        return value

    def validate_name(self, value):
        if value and re.search(r"<\s*/?\s*(script|iframe|object|embed|svg)\b|on\w+\s*=", value, re.I):
            raise serializers.ValidationError("HTML/script tags are not allowed.")
        return value

    def validate_company(self, value):
        if value and re.search(r"<\s*/?\s*(script|iframe|object|embed|svg)\b|on\w+\s*=", value, re.I):
            raise serializers.ValidationError("HTML/script tags are not allowed.")
        return value

    def validate_phone(self, value):
        return validate_phone_number(value, "phone")

    def validate_email(self, value):
        return validate_email_format(value, "email")

    def get_balance(self, lead):
        party = lead.party
        return str(party.balance) if party is not None and party.balance is not None else "0"

    def get_displayName(self, lead):
        return lead.company or lead.name or ""

    def get_leadOrigin(self, lead):
        provider = (getattr(lead, "source_provider", None) or "").strip().lower()
        if provider == "meta":
            return "meta_ads"
        if provider:
            return "other"
        return "manual_form"

    def get_leadOriginLabel(self, lead):
        origin = self.get_leadOrigin(lead)
        if origin == "meta_ads":
            return "Meta Ads"
        if origin == "other":
            provider = (getattr(lead, "source_provider", None) or "").strip()
            return provider.replace("_", " ").title() if provider else "Other"
        return "Manual Form"

    def _counter(self, lead, attribute):
        return getattr(lead, attribute, 0)

    def get_productsCount(self, lead):
        return self._counter(lead, "products_count")

    def get_sourcesCount(self, lead):
        return self._counter(lead, "sources_count")

    def get_filesCount(self, lead):
        return self._counter(lead, "files_count")

    def get_openTasksCount(self, lead):
        return self._counter(lead, "open_tasks_count")

    def get_callsCount(self, lead):
        return self._counter(lead, "calls_count")

    def get_estimatesCount(self, lead):
        return self._counter(lead, "estimates_count")

    def get_deliveryChallansCount(self, lead):
        return self._counter(lead, "delivery_challans_count")

    def get_salesInvoicesCount(self, lead):
        return self._counter(lead, "sales_invoices_count")


class LeadUserSerializer(BaseModelSerializer):
    userId = TenantPrimaryKeyRelatedField(source="user", model="accounts.User")
    name = serializers.CharField(source="user.name", read_only=True)
    email = serializers.CharField(source="user.email", read_only=True)

    class Meta:
        model = LeadUser
        fields = ["id", "userId", "name", "email", "role", "added_at"]


class LeadProductSerializer(BaseModelSerializer):
    itemId = TenantPrimaryKeyRelatedField(
        source="item", model="masters.Item", required=False, allow_null=True
    )
    #: The item's SKU when linked to one, else the SKU typed on the lead.
    sku = serializers.CharField(required=False, allow_null=True, allow_blank=True)
    name = serializers.CharField(source="product_name", required=False, allow_null=True, allow_blank=True)

    class Meta:
        model = LeadProduct
        fields = [
            "id", "itemId", "sku", "name", "product_name", "price", "qty", "status",
            "notes", "created_at",
        ]

    def validate_item(self, value):
        if value is not None and (not getattr(value, "is_active", True) or getattr(value, "status", "Active") in ("Archived", "Inactive")):
            raise serializers.ValidationError("Archived or inactive products cannot be added to a lead.")
        return value

    def to_representation(self, instance):
        data = super().to_representation(instance)
        if not data.get("sku") and instance.item_id:
            data["sku"] = instance.item.sku
        if instance.item_id and instance.item:
            from apps.masters.serializers import ItemSerializer
            data["image"] = ItemSerializer(context=self.context)._resolve_image_url(instance.item)
            data["imageUrl"] = data["image"]
        return data


class LeadSourceSerializer(BaseModelSerializer):
    sourceId = TenantPrimaryKeyRelatedField(
        source="source", model="crm.Source", required=False, allow_null=True
    )
    name = serializers.SerializerMethodField()

    class Meta:
        model = LeadSource
        fields = [
            "id", "sourceId", "name", "label", "details", "campaign", "medium",
            "attributed_at", "created_at",
        ]

    def get_name(self, row):
        return row.source.name if row.source_id else (row.label or "")


class LeadNoteSerializer(BaseModelSerializer):
    authorName = serializers.CharField(source="author.name", read_only=True)

    class Meta:
        model = LeadNote
        fields = ["id", "body", "author", "authorName", "created_at"]
        read_only_fields = ["author"]


class LeadThreadMessageSerializer(BaseModelSerializer):
    authorName = serializers.CharField(source="author.name", read_only=True)

    class Meta:
        model = LeadThreadMessage
        fields = ["id", "body", "author", "authorName", "sent_at"]
        read_only_fields = ["author"]


class LeadThreadSerializer(BaseModelSerializer):
    messages = LeadThreadMessageSerializer(many=True, read_only=True)

    class Meta:
        model = LeadThread
        fields = ["id", "subject", "messages", "created_at"]


class LeadCallSerializer(BaseModelSerializer):
    calledByName = serializers.CharField(source="called_by.name", read_only=True)

    class Meta:
        model = LeadCall
        fields = [
            "id", "subject", "phone", "direction", "outcome", "duration_seconds",
            "notes", "called_at", "called_by", "calledByName",
        ]
        read_only_fields = ["called_by"]
        #: Defaults to now in ``LeadViewSet.calls`` -- the screen logs a call as it happens.
        extra_kwargs = {"called_at": {"required": False}}

    def validate_name(self, value):
        if value and re.search(r"<\s*/?\s*(script|iframe|object|embed|svg)\b|on\w+\s*=", value, re.I):
            raise serializers.ValidationError("HTML/script tags are not allowed.")
        return value

    def validate_company(self, value):
        if value and re.search(r"<\s*/?\s*(script|iframe|object|embed|svg)\b|on\w+\s*=", value, re.I):
            raise serializers.ValidationError("HTML/script tags are not allowed.")
        return value

    def validate_phone(self, value):
        return validate_phone_number(value, "phone")


class LeadEmailSerializer(BaseModelSerializer):
    status = serializers.SerializerMethodField()

    class Meta:
        model = LeadEmail
        fields = [
            "id", "subject", "body", "to_addresses", "sent_at", "status",
            "provider_message_id", "created_at",
        ]

    def get_status(self, obj):
        return "Sent" if obj.sent_at else "Failed"


class LeadFileSerializer(BaseModelSerializer):
    fileId = TenantPrimaryKeyRelatedField(source="file", model="core.File")
    fileName = serializers.CharField(source="file.file_name", read_only=True)
    fileSize = serializers.IntegerField(source="file.file_size", read_only=True)
    url = serializers.SerializerMethodField()

    class Meta:
        model = LeadFile
        fields = ["id", "fileId", "fileName", "fileSize", "label", "url", "created_at"]

    def get_url(self, row):
        from apps.core.files import public_url

        return public_url(row.file, self.context.get("request"))


class LeadQuotationSerializer(BaseModelSerializer):
    quotationNumber = serializers.CharField(
        source="quotation_number", required=False, allow_blank=True
    )
    estimateNumber = serializers.CharField(source="quotation_number", read_only=True)
    customer = serializers.CharField(
        source="customer_name", required=False, allow_blank=True, allow_null=True
    )
    validUntil = serializers.CharField(
        source="valid_until", required=False, allow_blank=True, allow_null=True
    )
    sourceType = serializers.CharField(
        source="source_type", required=False, allow_blank=True
    )
    fileId = TenantPrimaryKeyRelatedField(
        source="file", model="core.File", required=False, allow_null=True
    )
    fileName = serializers.CharField(source="file.file_name", read_only=True, allow_null=True)
    fileSize = serializers.IntegerField(source="file.file_size", read_only=True, allow_null=True)
    fileUrl = serializers.SerializerMethodField()
    uploadedBy = serializers.CharField(
        source="uploaded_by.name", read_only=True, allow_null=True
    )

    class Meta:
        model = LeadQuotation
        fields = [
            "id",
            "quotationNumber",
            "estimateNumber",
            "customer",
            "validUntil",
            "amount",
            "status",
            "sourceType",
            "items",
            "notes",
            "fileId",
            "fileName",
            "fileSize",
            "fileUrl",
            "uploadedBy",
            "created_at",
        ]

    def get_fileUrl(self, row):
        if not row.file_id:
            return ""
        from apps.core.files import public_url

        return public_url(row.file, self.context.get("request"))


# ---------------------------------------------------------------------------
# Tasks (api.md §9.3)
# ---------------------------------------------------------------------------
class MasterTaskSerializer(BaseModelSerializer):
    # Tenant-scoped: a stage id from another workspace is "does not exist".
    stages = TenantPrimaryKeyRelatedField(many=True, model="crm.Stage", required=False)
    stageNames = serializers.SerializerMethodField()
    order = serializers.IntegerField(source="sort_order", required=False)
    dueIn = serializers.IntegerField(source="duration_days", required=False)
    status = serializers.SerializerMethodField()

    class Meta:
        model = MasterTask
        fields = [
            "id", "order", "sort_order", "title", "description", "role",
            "department", "dueIn", "duration_days", "priority", "stages",
            "stageNames", "is_active", "in_task_roles",
            "status", "created_at",
        ]

    def get_stageNames(self, task):
        return [stage.name for stage in task.stages.all()]

    def get_status(self, task):
        return "Active" if task.is_active else "Inactive"


class _BlankableTimeField(serializers.TimeField):
    """``HH:MM``; a cleared time input (``""``) saves as null."""

    def to_internal_value(self, value):
        if value in ("", None):
            return None
        return super().to_internal_value(value)


class StageTaskSerializer(BaseModelSerializer):
    stageId = TenantPrimaryKeyRelatedField(source="stage", model="crm.Stage")
    stageName = serializers.CharField(source="stage.name", read_only=True)
    role = serializers.CharField(
        source="assignee_role", required=False, allow_null=True, allow_blank=True
    )
    order = serializers.IntegerField(source="sort_order", required=False)
    dueIn = serializers.IntegerField(source="offset_days", required=False)
    autoCreate = serializers.BooleanField(source="auto_create", required=False)
    masterTaskId = TenantPrimaryKeyRelatedField(
        source="master_task", model="crm.MasterTask", required=False, allow_null=True
    )
    maxRepeats = serializers.IntegerField(
        source="max_repeats", required=False, allow_null=True, min_value=0
    )
    #: The time of day tasks generated from this row are due (``HH:MM``).
    defaultTime = _BlankableTimeField(
        source="default_time", required=False, allow_null=True, format="%H:%M"
    )
    formId = TenantPrimaryKeyRelatedField(
        source="form", model="crm.Form", required=False, allow_null=True
    )
    formName = serializers.CharField(source="form.name", read_only=True, default=None)

    class Meta:
        model = StageTask
        fields = [
            "id", "stageId", "stageName", "name", "title", "description", "role",
            "assignee_role", "department", "order", "sort_order", "dueIn",
            "offset_days", "priority", "required", "autoCreate", "repeats",
            "maxRepeats", "defaultTime", "formId", "formName", "master_task",
            "masterTaskId", "created_at",
        ]
        extra_kwargs = {"title": {"required": False}, "master_task": {"read_only": True}}

    name = serializers.CharField(source="title", required=False)

    def validate(self, attrs):
        master = attrs.get("master_task")
        if self.instance is None and master is not None:
            # Picked from the Tasks Master: whatever the row did not set comes
            # from the master, so the stage task starts as a copy of it.
            attrs.setdefault("title", master.title)
            attrs.setdefault("description", master.description)
            attrs.setdefault("assignee_role", master.role)
            attrs.setdefault("department", master.department)
            attrs.setdefault("offset_days", master.duration_days)
            attrs.setdefault("priority", master.priority)
            if master.form_id:
                attrs.setdefault("form", master.form)
        if not attrs.get("title") and self.instance is None:
            raise serializers.ValidationError({"name": ["Required."]})
        return attrs


class VisibleLeadDealMixin:
    """``leadId`` / ``dealId`` may only name a lead or deal the caller can see.

    Having a task or a deal on a lead is itself what makes the lead visible
    (``access.lead_ids``), so linking one to a colleague's lead would grant
    access to it. An id the caller cannot see fails exactly like one that does
    not exist. The link a record already has may be sent back unchanged.
    """

    def _require_visible(self, record, field, can_see):
        request = self.context.get("request")
        user = getattr(request, "user", None)
        if record is None or user is None:
            return record
        if self.instance is not None and getattr(self.instance, f"{field}_id", None) == record.pk:
            return record
        if not can_see(user, record):
            raise serializers.ValidationError(
                f'Invalid pk "{record.pk}" - object does not exist.', code="does_not_exist"
            )
        return record

    def validate_leadId(self, lead):
        from . import access

        request = self.context.get("request")
        user = getattr(request, "user", None)
        if (
            lead is not None
            and user is not None
            and not (self.instance is not None and self.instance.lead_id == lead.pk)
            and not access.can_see_lead(user, lead)
            and self._deal_grants_lead(user, lead)
        ):
            # A task created from a deal page names the deal's source lead,
            # which the deal's viewer may not own. Keep the task on the deal
            # only: a lead link would hand its assignee full lead access
            # (``access.lead_ids`` counts assigned tasks).
            return None
        return self._require_visible(lead, "lead", access.can_see_lead)

    def _deal_grants_lead(self, user, lead):
        from . import access

        deal_id = (getattr(self, "initial_data", None) or {}).get("dealId")
        if not deal_id:
            return False
        try:
            deal = Deal.objects.filter(
                pk=deal_id, lead_id=lead.pk, client_id=lead.client_id,
                deleted_at__isnull=True,
            ).first()
        except (ValueError, DjangoValidationError):
            return False
        return deal is not None and access.can_see_deal(user, deal)

    def validate_dealId(self, deal):
        from . import access

        return self._require_visible(deal, "deal", access.can_see_deal)


class TaskSerializer(VisibleLeadDealMixin, ApprovalFieldsMixin, BaseModelSerializer):
    leadId = TenantPrimaryKeyRelatedField(
        source="lead", model="crm.Lead", required=False, allow_null=True
    )
    dealId = TenantPrimaryKeyRelatedField(
        source="deal", model="crm.Deal", required=False, allow_null=True
    )
    leadName = serializers.CharField(source="lead.name", read_only=True)
    #: The lead's number (``LEAD-0001``), shown as "Lead ID" in the task lists.
    leadNumber = serializers.CharField(source="lead.lead_number", read_only=True, default=None)
    #: Who created / assigned the task -- Task Allocation's "Assigned By".
    createdByName = serializers.CharField(source="created_by.name", read_only=True, default=None)
    #: The stage-task template that generated this task (null for manual ones).
    stageTaskId = serializers.CharField(source="stage_task_id", read_only=True, default=None)
    #: The template's repeat cap (null = no cap) and this task's attempt number,
    #: so the Complete Task form can stop offering "Needs another attempt".
    maxRepeats = serializers.IntegerField(
        source="stage_task.max_repeats", read_only=True, default=None
    )
    attempt = serializers.SerializerMethodField()
    #: True once the task has been reassigned with Forward (delegated).
    isForwarded = serializers.SerializerMethodField()
    assigneeId = TenantPrimaryKeyRelatedField(
        source="assignee", model="accounts.User", required=False, allow_null=True
    )
    assigneeName = serializers.CharField(source="assignee.name", read_only=True)
    dueDate = serializers.DateField(source="due_date", required=False, allow_null=True)

    class Meta:
        model = Task
        fields = [
            "id", "task_number", "leadId", "leadName", "leadNumber", "createdByName",
            "stageTaskId", "maxRepeats", "attempt", "isForwarded", "dealId", "title",
            "description", "assigneeId", "assigneeName", "assignee_role",
            "department", "dueDate", "priority", "status", "source", "outcome",
            "next_action", "extra", "completion_note", "completed_at", "follow_up_task",
            *APPROVAL_FIELDS,
            "created_at", "updated_at",
        ]
        read_only_fields = [
            "task_number", "source", "outcome", "next_action", "completion_note",
            "completed_at", "follow_up_task", "created_at", "updated_at",
        ]

    def validate(self, attrs):
        attrs = super().validate(attrs)
        lead = attrs.get("lead") if "lead" in attrs else getattr(self.instance, "lead", None)
        deal = attrs.get("deal") if "deal" in attrs else getattr(self.instance, "deal", None)
        if lead is None and deal is None:
            raise serializers.ValidationError("Choose a lead or a deal for this task.")
        return attrs

    def get_isForwarded(self, obj):
        flag = getattr(obj, "is_forwarded", None)
        if flag is not None:
            return bool(flag)
        if obj.pk is None:
            return False
        return obj.assignment_history.filter(action="forward").exists()

    def get_attempt(self, obj):
        try:
            return int((obj.extra or {}).get("attempt") or 1)
        except (TypeError, ValueError):
            return 1


class CompleteTaskSerializer(BaseSerializer):
    outcome = serializers.CharField(required=False, allow_blank=True, allow_null=True)
    nextAction = serializers.ChoiceField(
        choices=[
            "call-again", "schedule-demo", "send-quotation",
            "move-next-stage", "finish",
        ],
        required=False,
        allow_null=True,
    )
    note = serializers.CharField(required=False, allow_blank=True, allow_null=True)
    completedBy = serializers.CharField(required=False, allow_null=True)
    #: With ``call-again``: when the next attempt of this task is due.
    followUpAt = serializers.DateTimeField(required=False, allow_null=True)
    #: With ``finish``: close every other open task on the lead as well.
    closeOpenTasks = serializers.BooleanField(required=False, default=False)
    #: With ``move-next-stage``: the stage to move the lead to. Left out, the
    #: lead goes to the stage after its current one, as api.md §9.3 says. The
    #: Complete Task form offers the whole pipeline so a lead that skipped
    #: ahead (or was lost) can be filed under the stage it actually reached.
    targetStageId = TenantPrimaryKeyRelatedField(
        source="target_stage", model="crm.Stage", required=False, allow_null=True
    )


class TaskAllocationAuditSerializer(BaseModelSerializer):
    at = serializers.DateTimeField(source="created_at", read_only=True)

    class Meta:
        model = TaskAllocationAudit
        fields = ["id", "action", "text", "at"]


class TaskAllocationSerializer(BaseModelSerializer):
    """A separate entity from lead tasks -- internal work assignment (api.md §9.3)."""

    assignee = serializers.CharField(source="assignee.name", read_only=True)
    assigneeId = TenantPrimaryKeyRelatedField(
        source="assignee", model="accounts.User", required=False, allow_null=True
    )
    assignedBy = serializers.CharField(source="assigned_by.name", read_only=True)
    fileName = serializers.CharField(
        source="file_name", required=False, allow_null=True, allow_blank=True
    )
    audit = TaskAllocationAuditSerializer(
        source="audit_entries", many=True, read_only=True
    )
    #: Why the status changed or the work moved; appended to the audit line.
    note = serializers.CharField(
        write_only=True, required=False, allow_blank=True, allow_null=True
    )

    class Meta:
        model = TaskAllocation
        fields = [
            "id", "title", "description", "department", "assignee", "assigneeId",
            "assignedBy", "priority", "deadline", "status", "fileName", "audit",
            "note", "created_at", "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at"]


# ---------------------------------------------------------------------------
# Round-robin calling pools (upgrade spec section 3)
# ---------------------------------------------------------------------------
def _clean_type_keys(value, client_id, field):
    """``"lead"`` and/or this tenant's Tasks Master ids, de-duplicated."""
    if value in (None, ""):
        return []
    if not isinstance(value, list):
        raise serializers.ValidationError({field: "Expected a list."})
    keys = []
    for item in value:
        key = str(item).strip()
        if key and key not in keys:
            keys.append(key)
    ids = [k for k in keys if k != LEAD_TYPE_KEY]
    if ids:
        try:
            known = {
                str(pk)
                for pk in MasterTask.objects.filter(
                    client_id=client_id, pk__in=ids, deleted_at__isnull=True
                ).values_list("id", flat=True)
            }
        except Exception:  # a malformed uuid
            known = set()
        unknown = [k for k in ids if k not in known]
        if unknown:
            raise serializers.ValidationError({field: f"Unknown task type: {', '.join(unknown)}."})
    return keys


class CallingPoolMemberSerializer(BaseModelSerializer):
    userId = TenantPrimaryKeyRelatedField(source="user", model="accounts.User")
    userName = serializers.CharField(source="user.name", read_only=True)
    isActive = serializers.BooleanField(source="is_active", required=False)
    isAvailable = serializers.BooleanField(source="is_available", required=False)
    availabilityNote = serializers.CharField(
        source="availability_note", required=False, allow_blank=True
    )
    taskTypes = serializers.JSONField(source="task_types", required=False)
    workloadCap = serializers.IntegerField(
        source="workload_cap", required=False, allow_null=True, min_value=0
    )
    pendingCount = serializers.SerializerMethodField()

    class Meta:
        model = CallingPoolMember
        fields = [
            "id", "userId", "userName", "sequence", "isActive", "isAvailable",
            "availabilityNote", "taskTypes", "workloadCap", "pendingCount",
        ]

    def get_pendingCount(self, member):
        counts = self.context.get("pending_counts") or {}
        return counts.get(member.user_id, 0)


class CallingPoolSerializer(BaseModelSerializer):
    """A calling team; ``members`` is written as the whole list (upserted by user)."""

    isActive = serializers.BooleanField(source="is_active", required=False)
    sortOrder = serializers.IntegerField(source="sort_order", required=False)
    taskTypes = serializers.JSONField(source="task_types", required=False)
    taskRoles = serializers.JSONField(source="task_roles", required=False)
    workloadCap = serializers.IntegerField(
        source="workload_cap", required=False, allow_null=True, min_value=0
    )
    managerId = TenantPrimaryKeyRelatedField(
        source="manager", model="accounts.User", required=False, allow_null=True
    )
    managerName = serializers.CharField(source="manager.name", read_only=True, default=None)
    fallbackMode = serializers.ChoiceField(
        source="fallback_mode", choices=["manager", "escalate"], required=False
    )
    members = CallingPoolMemberSerializer(many=True, required=False)
    lastMemberId = serializers.CharField(source="last_member_id", read_only=True, default=None)
    lastAssignedAt = serializers.DateTimeField(source="last_assigned_at", read_only=True)
    nextMember = serializers.SerializerMethodField()

    class Meta:
        model = CallingPoolConfig
        fields = [
            "id", "name", "description", "isActive", "sortOrder", "taskTypes", "taskRoles",
            "workloadCap", "managerId", "managerName", "fallbackMode", "members",
            "lastMemberId", "lastAssignedAt", "nextMember", "created_at", "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at"]

    def _client_id(self):
        request = self.context.get("request")
        return getattr(request, "client_id", None) or getattr(self.instance, "client_id", None)

    def to_representation(self, pool):
        from . import allocation

        live = [m for m in pool.members.all() if m.deleted_at is None]
        self.context["pending_counts"] = allocation.pending_counts(
            pool.client_id, [m.user_id for m in live]
        )
        data = super().to_representation(pool)
        data["members"] = CallingPoolMemberSerializer(
            sorted(live, key=lambda m: (m.sequence, m.created_at)), many=True, context=self.context
        ).data
        return data

    def get_nextMember(self, pool):
        from . import allocation

        member = allocation.peek_next(pool)
        return {"id": str(member.id), "userId": str(member.user_id), "name": member.user.name} if member else None

    def validate_name(self, value):
        value = (value or "").strip()
        if not value:
            raise serializers.ValidationError("Team name is required.")
        clash = CallingPoolConfig.objects.filter(
            client_id=self._client_id(), name__iexact=value, deleted_at__isnull=True
        )
        if self.instance is not None:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise serializers.ValidationError("A calling team with this name already exists.")
        return value

    def validate(self, attrs):
        client_id = self._client_id()
        if "task_types" in attrs:
            attrs["task_types"] = _clean_type_keys(attrs["task_types"], client_id, "taskTypes")
        if "task_roles" in attrs:
            roles = attrs["task_roles"] or []
            if not isinstance(roles, list):
                raise serializers.ValidationError({"taskRoles": "Expected a list."})
            attrs["task_roles"] = list(dict.fromkeys(str(r).strip() for r in roles if str(r).strip()))
        members = attrs.get("members")
        if members is not None:
            seen = set()
            for row in members:
                user = row["user"]
                if user.pk in seen:
                    raise serializers.ValidationError(
                        {"members": f"{user.name} is listed twice."}
                    )
                seen.add(user.pk)
                if "task_types" in row:
                    row["task_types"] = _clean_type_keys(row["task_types"], client_id, "members.taskTypes")
        return attrs

    def _save_members(self, pool, members):
        if members is None:
            return
        existing = {
            m.user_id: m
            for m in CallingPoolMember.objects.filter(pool=pool, deleted_at__isnull=True)
        }
        keep = set()
        for index, row in enumerate(members):
            user = row.pop("user")
            row.setdefault("sequence", index + 1)
            member = existing.get(user.pk)
            if member is None:
                CallingPoolMember.objects.create(
                    client_id=pool.client_id, pool=pool, user=user, **row
                )
            else:
                for field, value in row.items():
                    setattr(member, field, value)
                member.save()
            keep.add(user.pk)
        request = self.context.get("request")
        actor = getattr(request, "user", None)
        for user_id, member in existing.items():
            if user_id not in keep:
                member.soft_delete(actor if getattr(actor, "is_authenticated", False) else None)

    def create(self, validated_data):
        members = validated_data.pop("members", None)
        pool = super().create(validated_data)
        self._save_members(pool, members)
        return pool

    def update(self, instance, validated_data):
        members = validated_data.pop("members", None)
        pool = super().update(instance, validated_data)
        self._save_members(pool, members)
        return pool


class TaskReassignSerializer(BaseSerializer):
    assigneeId = TenantPrimaryKeyRelatedField(source="assignee", model="accounts.User")
    remark = serializers.CharField(allow_blank=True, required=False, default="")
    type = serializers.ChoiceField(choices=["manual", "forward"], required=False, default="manual")


class LeadReassignSerializer(BaseSerializer):
    ownerId = TenantPrimaryKeyRelatedField(source="owner", model="accounts.User")
    remark = serializers.CharField(allow_blank=True, required=False, default="")
    transferOpenTasks = serializers.BooleanField(required=False, default=False)


# ---------------------------------------------------------------------------
# Deals, contracts, projects (api.md §9.4 - §9.6)
# ---------------------------------------------------------------------------
#: Deal stages after which the deal is no longer open.
CLOSED_DEAL_STAGES = ("Won", "Lost", "Declined")


def contract_display_status(contract, today=None):
    """``Expiring Soon`` / ``Expired`` derived from ``end_date`` (api.md §9.5)."""
    from django.utils import timezone

    if contract.status in ("Draft", "Cancelled", "Closed"):
        return contract.status
    today = today or timezone.localdate()
    if contract.end_date < today:
        return "Expired"
    if (contract.end_date - today).days <= (contract.expiring_soon_days or 30):
        return "Expiring Soon"
    return contract.status


def deal_is_open(deal):
    return deal is not None and deal.stage not in CLOSED_DEAL_STAGES


class DealSerializer(VisibleLeadDealMixin, ApprovalFieldsMixin, BaseModelSerializer):
    customerId = TenantPrimaryKeyRelatedField(
        source="party", model="masters.Party", required=False, allow_null=True
    )
    customerName = serializers.CharField(source="party.name", read_only=True)
    ownerId = TenantPrimaryKeyRelatedField(
        source="owner", model="accounts.User", required=False, allow_null=True
    )
    ownerName = serializers.CharField(source="owner.name", read_only=True)
    leadId = TenantPrimaryKeyRelatedField(
        source="lead", model="crm.Lead", required=False, allow_null=True
    )
    stage = serializers.CharField(required=False, default="Draft")

    expectedCloseDate = serializers.DateField(
        source="expected_close_date", required=False, allow_null=True
    )
    lostReasonId = TenantPrimaryKeyRelatedField(
        source="lost_reason", model="crm.LostReason", required=False, allow_null=True
    )
    projectId = serializers.CharField(source="crm_project_id", read_only=True)
    #: BUG-034: an open deal whose linked contract has expired is flagged so
    #: the owner renews or closes it -- not silently left looking covered.
    expiredContracts = serializers.SerializerMethodField()
    #: Kanban / list summary: the deal's own line items, else its source
    #: lead's products, plus how many quotations the lead carries.
    productNames = serializers.SerializerMethodField()
    productCount = serializers.SerializerMethodField()
    quotationCount = serializers.SerializerMethodField()

    class Meta:
        model = Deal
        fields = [
            "id", "deal_number", "title", "leadId", "customerId", "customerName",
            "ownerId", "ownerName", "stage", "value", "probability",
            "expected_close_date", "expectedCloseDate", "closed_at", "lost_reason",
            "lostReasonId", "quotation_id", "crm_project", "projectId",
            "client_name", "contact_phone", "product", "source_label", "tag", "notes",
            "line_items", "discount", "tax_rate", "description", "documents",
            "expiredContracts", "productNames", "productCount", "quotationCount",
            *APPROVAL_FIELDS, "created_at", "updated_at",
        ]
        read_only_fields = ["deal_number", "closed_at", "created_at", "updated_at"]

    def validate_value(self, value):
        if value is not None and value < 0:
            raise serializers.ValidationError("Can't be negative.")
        return value

    def validate_discount(self, value):
        if value is not None and value < 0:
            raise serializers.ValidationError("Can't be negative.")
        return value

    def validate_tax_rate(self, value):
        if value is not None and value < 0:
            raise serializers.ValidationError("Can't be negative.")
        return value

    def _product_names(self, deal):
        cache = getattr(deal, "_product_names_cache", None)
        if cache is not None:
            return cache
        names = []
        seen = set()

        def add(name):
            name = str(name or "").strip()
            if name and name.lower() not in seen:
                seen.add(name.lower())
                names.append(name)

        for line in deal.line_items or []:
            if isinstance(line, dict):
                add(line.get("name") or line.get("product") or line.get("description"))
        if deal.lead_id and deal.lead is not None:
            for product in deal.lead.products.all():
                if product.deleted_at is None:
                    add(product.product_name or (product.item.name if product.item_id else ""))
        if not names:
            add(deal.product)
        deal._product_names_cache = names
        return names

    def get_productNames(self, deal):
        return self._product_names(deal)

    def get_productCount(self, deal):
        return len(self._product_names(deal))

    def get_quotationCount(self, deal):
        if not deal.lead_id or deal.lead is None:
            return 0
        return sum(1 for q in deal.lead.quotations.all() if q.deleted_at is None)

    def get_expiredContracts(self, deal):
        if not deal_is_open(deal):
            return []
        contracts = [c for c in deal.contracts.all() if c.deleted_at is None]
        return [
            {"id": str(c.id), "contractNumber": c.contract_number, "endDate": c.end_date.isoformat()}
            for c in contracts
            if contract_display_status(c) == "Expired"
        ]

    def validate_item(self, value):
        if value is not None and (not getattr(value, "is_active", True) or getattr(value, "status", "Active") in ("Archived", "Inactive")):
            raise serializers.ValidationError("Archived or inactive products cannot be added to a lead.")
        return value

    def to_representation(self, instance):
        """Each document gets a fresh signed ``url`` -- the stored ref is only the file id."""
        data = super().to_representation(instance)
        data["documents"] = signed_file_refs(data.get("documents"), instance.client_id, self.context.get("request"))
        return data


class DealActivitySerializer(BaseModelSerializer):
    actorName = serializers.CharField(source="actor.name", read_only=True)

    class Meta:
        model = DealActivity
        fields = ["id", "type", "description", "actor", "actorName", "created_at"]
        read_only_fields = ["actor"]


class ContractSerializer(BaseModelSerializer):
    #: Optional on write -- the view falls back to the deal's party (see ``ContractViewSet``).
    customerId = TenantPrimaryKeyRelatedField(
        source="party", model="masters.Party", required=False
    )
    dealId = TenantPrimaryKeyRelatedField(
        source="deal", model="crm.Deal", required=False, allow_null=True
    )
    dealTitle = serializers.CharField(source="deal.title", read_only=True)
    dealNumber = serializers.CharField(source="deal.deal_number", read_only=True)
    leadId = serializers.CharField(source="deal.lead_id", read_only=True)
    projectId = serializers.CharField(source="deal.crm_project_id", read_only=True)
    createdByName = serializers.CharField(source="created_by.name", read_only=True)
    title = serializers.CharField(required=False)
    #: ``Expiring Soon`` / ``Expired`` derived from ``end_date`` (api.md §9.5).
    displayStatus = serializers.SerializerMethodField()
    dealStage = serializers.CharField(source="deal.stage", read_only=True)
    #: BUG-034: this contract has expired while its deal is still open.
    expiredOnOpenDeal = serializers.SerializerMethodField()
    #: The linked party's email, so the dispatch modal can pre-fill a recipient
    #: for contracts without a deal (or whose deal has no email).
    customerEmail = serializers.SerializerMethodField()

    class Meta:
        model = Contract
        fields = [
            "id", "contract_number", "title", "customerId", "customer_name", "deal", "dealId", "dealTitle", "dealNumber", "leadId",
            "projectId", "template_key", "contract_type", "value", "start_date",
            "end_date", "status", "displayStatus", "body", "description", "terms",
            "attachments", "notify_customer", "signed_file", "signed_at",
            "client_signature", "client_signed_by", "client_signed_at",
            "company_signature", "company_signed_by", "company_signed_at",
            "rejection_reason", "pdf_file", "pdf_generated_at", "email_dispatched_at",
            "expiring_soon_days", "createdByName", "dealStage", "expiredOnOpenDeal",
            "customerEmail", "created_at", "updated_at",
        ]
        read_only_fields = ["contract_number", "deal", "created_at", "updated_at"]

    def validate_value(self, value):
        if value is not None and value < 0:
            raise serializers.ValidationError("Can't be negative.")
        return value

    def get_displayStatus(self, contract):
        return contract_display_status(contract)

    def get_expiredOnOpenDeal(self, contract):
        return deal_is_open(contract.deal) and contract_display_status(contract) == "Expired"

    def get_customerEmail(self, contract):
        party = contract.party if contract.party_id else None
        return (getattr(party, "email", None) or "").strip() or None

    def validate(self, attrs):
        """``assertContractDates`` moved server-side (api.md §9.5).

        Once a contract is created, its customer cannot be changed -- users
        must create a new contract for the lead instead.

        Date order is only checked when the request touches a date: a
        status-only PATCH (``{"status": "Closed"}``) must not fail on a legacy
        row whose stored dates predate this rule."""
        if self.instance is not None:
            if "party" in attrs and attrs["party"] != self.instance.party:
                raise serializers.ValidationError(
                    {"customerId": ["Customer cannot be changed after a contract is created. Create a new contract for this lead instead."]}
                )
            if "customer_name" in attrs:
                existing_name = (
                    self.instance.customer_name
                    or (self.instance.party.name if self.instance.party_id else "")
                    or ""
                ).strip()
                incoming_name = (attrs["customer_name"] or "").strip()
                if incoming_name != existing_name:
                    raise serializers.ValidationError(
                        {"customerName": ["Customer cannot be changed after a contract is created. Create a new contract for this lead instead."]}
                    )
            if "start_date" not in attrs and "end_date" not in attrs:
                return attrs
        start = attrs.get("start_date") or getattr(self.instance, "start_date", None)
        end = attrs.get("end_date") or getattr(self.instance, "end_date", None)
        if start and end and end <= start:
            raise serializers.ValidationError(
                {"endDate": ["Must be after the start date."]}
            )
        return attrs

    def validate_item(self, value):
        if value is not None and (not getattr(value, "is_active", True) or getattr(value, "status", "Active") in ("Archived", "Inactive")):
            raise serializers.ValidationError("Archived or inactive products cannot be added to a lead.")
        return value

    def to_representation(self, instance):
        """``customerName`` is the name as entered, else the linked party's.
        Each attachment gets a fresh signed ``url`` -- the stored ref is only the file id."""
        data = super().to_representation(instance)
        if not data.get("customerName") and instance.party_id:
            data["customerName"] = instance.party.name
        data["attachments"] = signed_file_refs(
            data.get("attachments"), instance.client_id, self.context.get("request")
        )
        return data


class ContractTemplateSerializer(BaseModelSerializer):
    """Tenant-defined custom contract template."""

    contractType = serializers.CharField(source="contract_type", required=False, allow_blank=True)
    isActive = serializers.BooleanField(source="is_active", required=False)

    class Meta:
        model = ContractTemplate
        fields = [
            "id",
            "name",
            "contractType",
            "contract_type",
            "description",
            "terms",
            "isActive",
            "is_active",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at"]
        extra_kwargs = {
            "contract_type": {"required": False, "allow_blank": True},
            "description": {"required": False, "allow_blank": True},
            "terms": {"required": False, "allow_blank": True},
            "is_active": {"required": False},
        }


class CrmProjectSerializer(BaseModelSerializer):
    customerId = TenantPrimaryKeyRelatedField(
        source="party", model="masters.Party", required=False, allow_null=True
    )
    dealId = TenantPrimaryKeyRelatedField(
        source="deal", model="crm.Deal", required=False, allow_null=True
    )
    ownerId = TenantPrimaryKeyRelatedField(
        source="owner", model="accounts.User", required=False, allow_null=True
    )
    ownerName = serializers.CharField(source="owner.name", read_only=True)

    class Meta:
        model = CrmProject
        fields = [
            "id", "name", "code", "customerId", "customer_name",
            "deal", "dealId", "owner", "ownerId", "ownerName", "manager_name",
            "team", "project_type", "start_date", "end_date", "status", "value",
            "progress", "description", "created_at", "updated_at",
        ]
        read_only_fields = ["code", "deal", "owner", "created_at", "updated_at"]

    def validate_value(self, value):
        if value is not None and value < 0:
            raise serializers.ValidationError("Can't be negative.")
        return value

    def validate(self, attrs):
        start = attrs.get("start_date") or getattr(self.instance, "start_date", None)
        end = attrs.get("end_date") or getattr(self.instance, "end_date", None)
        if start and end and end < start:
            raise serializers.ValidationError(
                {"endDate": ["Expected end date must be on or after the start date."]}
            )
        return attrs

    def validate_item(self, value):
        if value is not None and (not getattr(value, "is_active", True) or getattr(value, "status", "Active") in ("Archived", "Inactive")):
            raise serializers.ValidationError("Archived or inactive products cannot be added to a lead.")
        return value

    def to_representation(self, instance):
        """``customerName`` is the name as entered, else the linked party's."""
        data = super().to_representation(instance)
        if not data.get("customerName") and instance.party_id:
            data["customerName"] = instance.party.name
        return data


class UserAllocationSerializer(BaseModelSerializer):
    userId = TenantPrimaryKeyRelatedField(source="user", model="accounts.User")
    userName = serializers.CharField(source="user.name", read_only=True)

    class Meta:
        model = UserAllocation
        fields = [
            "id", "userId", "userName", "territory", "city", "state",
            "industry", "weight", "is_active",
        ]


class UserLocationSerializer(BaseModelSerializer):
    userId = serializers.CharField(source="user_id")
    userName = serializers.CharField(source="user.name", read_only=True, default="")
    recordedAt = serializers.DateTimeField(source="recorded_at")

    class Meta:
        model = UserLocation
        fields = ["id", "userId", "userName", "latitude", "longitude", "accuracy", "recordedAt"]


class FormSerializer(BaseModelSerializer):
    class Meta:
        model = Form
        fields = [
            "id", "name", "slug", "schema", "kind", "is_published",
            "published_at", "is_active", "created_at", "updated_at",
        ]
        read_only_fields = ["published_at", "created_at", "updated_at"]

    def validate_kind(self, kind):
        # Lead Task Forms were removed; only lead forms are made now.
        if kind == "task":
            raise serializers.ValidationError("Lead task forms are no longer available.")
        return kind


class FormSubmissionSerializer(BaseModelSerializer):
    class Meta:
        model = FormSubmission
        fields = ["id", "form", "payload", "lead", "submitted_at"]


class MeetingSerializer(BaseModelSerializer):
    meetingType = serializers.CharField(source="meeting_type", default="Video Call")
    startAt = serializers.DateTimeField(source="start_at")
    endAt = serializers.DateTimeField(source="end_at")
    meetingLink = serializers.CharField(
        source="meeting_link", required=False, allow_null=True, allow_blank=True
    )
    organizerId = TenantPrimaryKeyRelatedField(
        source="organizer", model="accounts.User", required=False, allow_null=True
    )
    organizerName = serializers.CharField(
        source="organizer.name", read_only=True, default=None
    )
    attendeeIds = TenantPrimaryKeyRelatedField(
        source="attendees",
        model="accounts.User",
        many=True,
        required=False,
    )
    attendeeNames = serializers.SerializerMethodField()
    leadId = TenantPrimaryKeyRelatedField(
        source="lead", model="crm.Lead", required=False, allow_null=True
    )
    leadName = serializers.CharField(source="lead.name", read_only=True, default=None)
    dealId = TenantPrimaryKeyRelatedField(
        source="deal", model="crm.Deal", required=False, allow_null=True
    )
    dealTitle = serializers.CharField(source="deal.title", read_only=True, default=None)

    class Meta:
        model = Meeting
        fields = [
            "id",
            "title",
            "description",
            "meetingType",
            "status",
            "startAt",
            "endAt",
            "location",
            "meetingLink",
            "organizerId",
            "organizerName",
            "attendeeIds",
            "attendeeNames",
            "leadId",
            "leadName",
            "dealId",
            "dealTitle",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at"]

    def get_attendeeNames(self, obj):
        return [u.name for u in obj.attendees.all()]

    def validate(self, attrs):
        start_at = attrs.get("start_at", getattr(self.instance, "start_at", None))
        end_at = attrs.get("end_at", getattr(self.instance, "end_at", None))
        if start_at and (self.instance is None or "start_at" in attrs) and start_at < timezone.now():
            raise serializers.ValidationError(
                {"startAt": "Meeting start time cannot be in the past."}
            )
        if start_at and end_at and end_at <= start_at:
            raise serializers.ValidationError(
                {"endAt": "End time must be after start time."}
            )
        return attrs


class GreetingTemplateSerializer(BaseModelSerializer):
    """Dynamic greeting template for customers and employees."""

    class Meta:
        model = GreetingTemplate
        fields = [
            "id",
            "name",
            "audience",
            "greeting_type",
            "channel",
            "trigger_mode",
            "scheduled_date",
            "recipient_scope",
            "target_user_ids",
            "target_party_ids",
            "target_contact_ids",
            "subject",
            "body_html",
            "body_text",
            "banner_url",
            "accent_color",
            "is_active",
            "is_default",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["is_default", "created_at", "updated_at"]

    def validate_scheduled_date(self, value):
        if value is not None and value < timezone.localdate():
            raise serializers.ValidationError("Celebration date cannot be in the past.")
        return value

    def validate(self, attrs):
        attrs = super().validate(attrs)
        audience = attrs.get("audience", getattr(self.instance, "audience", None))
        channel = attrs.get("channel", getattr(self.instance, "channel", None))
        if audience == "customer" and channel == "in_app":
            raise serializers.ValidationError(
                {
                    "channel": (
                        "In-app notifications are only available for employees. "
                        "Select Email or Email & In-App for customer greetings."
                    )
                }
            )
        return attrs


class GreetingLogSerializer(BaseModelSerializer):
    """Audit log row for sent/failed greetings."""

    templateName = serializers.CharField(source="template.name", read_only=True, default=None)

    class Meta:
        model = GreetingLog
        fields = [
            "id",
            "template",
            "templateName",
            "recipient_type",
            "recipient_id",
            "recipient_name",
            "recipient_email",
            "channel",
            "subject",
            "status",
            "error_message",
            "occasion_year",
            "sent_at",
        ]
        read_only_fields = fields
