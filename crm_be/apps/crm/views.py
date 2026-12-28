"""CRM endpoints (api.md §9)."""
from decimal import Decimal

from django.db import transaction
from django.db.models import Count, DecimalField, Exists, OuterRef, Q, Sum, Value
from django.db.models.functions import Coalesce
from django.utils import timezone
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.permissions import SAFE_METHODS
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.exceptions import Codes, Conflict, NotFound, PermissionDenied, ValidationFailed
from apps.core.money import ZERO, round2
from apps.core.numbering import allocate_number
from apps.core.pagination import envelope
from apps.core.permissions import HasModulePermission, has_permission
from apps.core.viewsets import BulkDeleteMixin, ReadOnlyTenantViewSet, TenantModelViewSet

from . import access, allocation, conversion, greetings, services
from .models import (
    CallingPoolConfig,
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
from .serializers import (
    ApprovalActionSerializer,
    CallingPoolSerializer,
    CompleteTaskSerializer,
    LeadReassignSerializer,
    TaskReassignSerializer,
    ContractSerializer,
    ContractTemplateSerializer,
    CrmProjectSerializer,
    DealActivitySerializer,
    DealSerializer,
    DealStageSerializer,
    FormSerializer,
    GreetingLogSerializer,
    GreetingTemplateSerializer,
    IndustrySerializer,
    LeadCallSerializer,
    LeadEmailSerializer,
    LeadFileSerializer,
    LeadNoteSerializer,
    LeadProductSerializer,
    LeadQuotationSerializer,
    LeadSerializer,
    LeadSourceSerializer,
    LeadThreadMessageSerializer,
    LeadThreadSerializer,
    LeadUserSerializer,
    LostReasonSerializer,
    MasterTaskSerializer,
    MeetingSerializer,
    SourceSerializer,
    StageSerializer,
    StageTaskSerializer,
    TaskAllocationSerializer,
    TaskSerializer,
    UserAllocationSerializer,
    UserLocationSerializer,
)

MONEY = DecimalField(max_digits=18, decimal_places=2)

#: Round-robin pools, manual reassignment and the calling report (upgrade
#: spec section 3). Each accepts its own new permission or the existing one a
#: Sales Manager already holds, so no seeded role loses access.
REASSIGN_PERMISSIONS = ("reassign_crm_task", "assign_task", "manage_task_allocation")
POOL_READ_PERMISSIONS = ("manage_calling_pool", "manage_pipeline", "assign_task", "manage_task_allocation")
POOL_WRITE_PERMISSIONS = ("manage_calling_pool", "manage_pipeline")
CALLING_REPORT_PERMISSIONS = ("view_calling_report", "assign_task", "manage_task_allocation")


def money_sum(field, **kwargs):
    return Coalesce(Sum(field, **kwargs), Value(Decimal("0.00")), output_field=MONEY)


def _require_plan_feature(request, feature_key):
    """Enforce a SaaS plan feature inside a sub-action (mirrors HasModulePermission)."""
    if getattr(request.user, "is_superuser", False):
        return
    if not getattr(request, "client_id", None):
        return
    features = getattr(request, "_plan_features", None)
    if features is None:
        from apps.accounts.plans import resolve_client_features_by_id

        features = resolve_client_features_by_id(request.client_id)
        request._plan_features = features
    if not features.get(feature_key, False):
        raise PermissionDenied(
            "This module is not included in your current subscription plan.",
            code="PLAN_FEATURE_DISABLED",
            detail=f"Requires plan module: {feature_key}.",
        )


class ApprovalActionsMixin:
    """Shared request-approval / approve / reject actions for Lead, Task, and Deal."""

    def _parse_approval_note(self, request):
        serializer = ApprovalActionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return (serializer.validated_data.get("note") or "").strip() or None

    @action(detail=True, methods=["post"], url_path="request-approval")
    def request_approval(self, request, pk=None):
        obj = self.get_object()
        note = self._parse_approval_note(request)
        obj.approval_status = "Pending"
        obj.approval_requested_by = request.user
        obj.approval_requested_at = timezone.now()
        obj.approved_by = None
        obj.approved_at = None
        obj.approval_note = note
        obj.save(
            update_fields=[
                "approval_status",
                "approval_requested_by",
                "approval_requested_at",
                "approved_by",
                "approved_at",
                "approval_note",
                "updated_at",
            ]
        )
        return Response(self.get_serializer(obj).data)

    def _decide_approval(self, request, target_status):
        obj = self.get_object()
        note = self._parse_approval_note(request)
        obj.approval_status = target_status
        obj.approved_by = request.user
        obj.approved_at = timezone.now()
        obj.approval_note = note
        obj.save(
            update_fields=[
                "approval_status",
                "approved_by",
                "approved_at",
                "approval_note",
                "updated_at",
            ]
        )
        return Response(self.get_serializer(obj).data)

    @action(detail=True, methods=["post"])
    def approve(self, request, pk=None):
        return self._decide_approval(request, "Approved")

    @action(detail=True, methods=["post"])
    def reject(self, request, pk=None):
        return self._decide_approval(request, "Rejected")


# ---------------------------------------------------------------------------
# Leads (api.md §9.1, §9.2)
# ---------------------------------------------------------------------------
class LeadViewSet(ApprovalActionsMixin, BulkDeleteMixin, TenantModelViewSet):
    required_feature = "leads_deals"
    idempotent_create = True
    queryset = Lead.objects.select_related("stage", "source", "owner", "party")
    serializer_class = LeadSerializer
    audit_entity_type = "CrmLead"
    audit_label_field = "lead_number"
    search_fields = ["name", "company", "phone", "email", "lead_number", "city"]
    ordering_fields = ["name", "created_on", "amount", "created_at"]
    ordering = ["-is_pinned", "-created_on"]
    status_field = "stage__name"
    default_date_field = "created_on"
    allowed_date_fields = ("created_on", "created_at", "updated_at")
    filter_map = {
        "source": "source__name",
        "sourceId": "source_id",
        "owner": "owner__name",
        "ownerId": "owner_id",
        "city": "city",
        "stageId": "stage_id",
        # The customer a lead was won into (the customer page's "Source lead").
        "partyId": "party_id",
    }
    # Keys are DRF action names. The bulk-delete action is `bulk_delete_action`;
    # it used to be keyed as `bulk_delete`, which matched nothing and left it
    # open. Sub-resources (notes, calls, files, threads, ...) fall to the
    # read/write buckets.
    permission_map = {
        # Open to anyone with a role: ``get_queryset`` decides which leads.
        "read": [],
        "create": ["create_lead"],
        "bulk_import": ["create_lead"],
        "export": ["view_lead", "export_excel"],
        "destroy": ["delete_lead"],
        "bulk_delete_action": ["delete_lead"],
        # Both hand leads to someone else, so both need the same right.
        "bulk_assign": ["edit_lead", REASSIGN_PERMISSIONS],
        # Losing a lead is a stage move, as winning one is.
        "mark_lost": ["move_lead"],
        "mark_won": ["move_lead"],
        "reassign": [REASSIGN_PERMISSIONS],
        "request_approval": ["edit_lead"],
        "approve": ["approve_lead"],
        "reject": ["approve_lead"],
        # Who held the lead and its tasks: a lead reader's view, never wider
        # than the tasks the caller can see (see ``assignment_history``).
        "assignment_history": ["view_lead"],
        "write": ["edit_lead"],
    }

    #: Read-only lead sub-resources the deal page shows. A user who sees a
    #: deal may read these on its source lead even when the lead itself is
    #: not theirs (``access.deal_lead_ids``).
    DEAL_READABLE_ACTIONS = frozenset({"products", "files", "quotations", "documents"})

    def perform_destroy(self, instance):
        super().perform_destroy(instance)
        Task.objects.filter(
            lead=instance, deleted_at__isnull=True
        ).exclude(status="Completed").update(deleted_at=timezone.now())

    def get_queryset(self):
        queryset = super().get_queryset()
        user = self.request.user
        if access.sees_all(user):
            return queryset
        ids = access.lead_ids(user)
        if self.request.method in SAFE_METHODS and self.action in self.DEAL_READABLE_ACTIONS:
            ids = ids | access.deal_lead_ids(user)
        return queryset.filter(pk__in=ids)

    def filter_queryset(self, queryset):
        queryset = super().filter_queryset(queryset)
        tab = self.request.query_params.get("tab")
        if tab == "pinned":
            queryset = queryset.filter(is_pinned=True)
        elif tab == "mine":
            queryset = queryset.filter(owner=self.request.user)
        elif tab == "unassigned":
            queryset = queryset.filter(owner__isnull=True)
        return queryset

    def list(self, request, *args, **kwargs):
        queryset = self.filter_queryset(self.get_queryset())
        page = self.paginate_queryset(queryset)
        # Paginate first, then count only the page's leads (db.md §9.1, §15).
        services.annotate_lead_counters(request.client_id, page)
        return self.get_paginated_response(self.get_serializer(page, many=True).data)

    def retrieve(self, request, *args, **kwargs):
        lead = self.get_object()
        services.annotate_lead_counters(request.client_id, [lead])
        self._concurrency_instance = lead
        return Response(self.get_serializer(lead).data)

    def get_aggregates(self, queryset):
        return queryset.aggregate(
            total=Count("id"),
            pipelineValue=money_sum("amount"),
            pinned=Count("id", filter=Q(is_pinned=True)),
            unassigned=Count("id", filter=Q(owner__isnull=True)),
        )

    def create(self, request, *args, **kwargs):
        """Like ``update``, the response carries ``createdTasks``: the stage
        tasks the lead's first stage auto-created."""
        self._created_tasks = []
        response = super().create(request, *args, **kwargs)
        if response.status_code == 201 and isinstance(response.data, dict):
            response.data["createdTasks"] = TaskSerializer(self._created_tasks, many=True).data
        return response

    @transaction.atomic
    def perform_create(self, serializer):
        serializer.validated_data["lead_number"] = allocate_number(
            self.get_client_id(), "LEAD"
        )
        explicit_stage = serializer.validated_data.get("stage")
        if explicit_stage is not None and not explicit_stage.is_active:
            raise ValidationFailed(
                f"{explicit_stage.name} is not an active stage.",
                field_errors={"stageId": ["That stage is not active."]},
            )
        if not explicit_stage:
            first = Stage.objects.filter(
                client_id=self.get_client_id(), is_active=True, deleted_at__isnull=True
            ).order_by("sequence").first()
            if first is None:
                raise ValidationFailed(
                    "No lead stages are configured for this workspace.",
                    field_errors={"stageId": ["Configure CRM stages first."]},
                )
            serializer.validated_data["stage"] = first

        lead = super().perform_create(serializer)
        form = getattr(serializer, "lead_form", None)
        if form is not None:
            # Which Lead Create Form the lead was entered with, as the public
            # form records it -- the form can later be deactivated or edited.
            FormSubmission.objects.create(
                client_id=lead.client_id, form=form, payload=lead.custom_values or {}, lead=lead
            )
        # The first stage's auto-create tasks, as moving into it would create.
        self._created_tasks = []
        if lead.stage_id:
            self._created_tasks = services.run_stage_automation(
                lead, lead.stage, user=self.request.user
            )
        # Ensure the lead owner (e.g. telecaller) is notified if not already
        # notified by an auto-created first-stage task.
        notified_assignees = {t.assignee_id for t in self._created_tasks if t.assignee_id}
        if lead.owner_id and lead.owner_id not in notified_assignees:
            from apps.core.audit import notify

            notify(
                client=lead.client_id,
                recipients=[lead.owner],
                type="crm.lead_assigned",
                category="crm",
                title=f"New lead assigned: {lead.name}",
                body=lead.lead_number,
                entity_type="CrmLead",
                entity_id=lead.id,
                actor=self.request.user,
            )
        # The response is serialised after this: refresh the counters so the
        # new lead reports the tasks the stage just created (not 0 open tasks).
        services.annotate_lead_counters(lead.client_id, [lead])
        return lead

    @transaction.atomic
    def update(self, request, *args, **kwargs):
        """api.md §9.3 -- returns ``{ lead, createdTasks: [] }`` so the UI can
        toast what the stage automation generated."""
        from apps.core.permissions import require_permission

        partial = kwargs.pop("partial", False)
        lead = self.get_object()
        # Lock the row inside @transaction.atomic so concurrent updates cannot
        # read stale previous_owner/previous_stage or overwrite each other.
        lead = Lead.objects.select_for_update().get(pk=lead.pk)
        previous_stage_id = lead.stage_id
        previous_stage = lead.stage
        previous_owner = lead.owner

        serializer = self.get_serializer(lead, data=request.data, partial=partial)
        serializer.is_valid(raise_exception=True)
        # Every check comes before the save: a 403 must not leave the change in.
        target_stage = serializer.validated_data.get("stage")
        services.check_lead_move(request.user, previous_stage, target_stage)
        if (
            target_stage is not None
            and not services.previous_id_equals(previous_stage, target_stage)
            and not target_stage.is_active
        ):
            raise ValidationFailed(
                f"{target_stage.name} is not an active stage.",
                field_errors={"stageId": ["That stage is not active."]},
            )
        if "owner" in serializer.validated_data:
            new_owner = serializer.validated_data["owner"]
            if (new_owner.pk if new_owner else None) != lead.owner_id:
                require_permission(
                    request.user, REASSIGN_PERMISSIONS,
                    "You don't have permission to change the lead's owner.",
                )
        self.perform_update(serializer)

        lead.refresh_from_db()
        created_tasks = []
        if str(lead.stage_id) != str(previous_stage_id):
            created_tasks = services.run_stage_automation(
                lead, lead.stage, user=request.user
            )
            # Lost / Won / reopened: the lead's deals follow.
            services.sync_deals_after_lead_move(lead, previous_stage, user=request.user)
            # Won: the lead becomes (or links to) a customer.
            conversion.convert_if_won(lead, user=request.user)
            lead.refresh_from_db()

        if lead.owner_id != (previous_owner.pk if previous_owner else None):
            # An owner picked on the lead form is a manual assignment.
            allocation.record_assignment(
                client_id=lead.client_id, kind="manual", lead=lead, previous=previous_owner,
                new=lead.owner, actor=request.user,
                reason=str(request.data.get("reason") or request.data.get("note") or "").strip(),
            )
            if lead.owner_id:
                from apps.core.audit import notify

                notify(
                    client=lead.client_id, recipients=[lead.owner], type="crm.lead_assigned",
                    category="crm", title=f"Lead assigned to you: {lead.name}",
                    body=lead.lead_number, entity_type="CrmLead", entity_id=lead.id,
                    actor=request.user,
                )

        services.annotate_lead_counters(request.client_id, [lead])
        return Response(
            {
                "lead": self.get_serializer(lead).data,
                "createdTasks": TaskSerializer(created_tasks, many=True).data,
            }
        )

    def partial_update(self, request, *args, **kwargs):
        kwargs["partial"] = True
        return self.update(request, *args, **kwargs)

    @action(detail=False, methods=["post"], url_path="bulk-delete")
    def bulk_delete_action(self, request):
        return self.bulk_delete(request)

    @action(detail=False, methods=["post"], url_path="mark-lost")
    def mark_lost(self, request):
        """``POST /crm/leads/mark-lost/ {ids, lostReasonId?}`` -- what the Leads
        list offers instead of Delete. Each lead moves to the Lost stage and
        its deal to the pipeline's Lost column, where an admin can reopen it.
        Only leads the caller can see are touched."""
        ids = request.data.get("ids") or []
        if not isinstance(ids, list) or not ids:
            raise ValidationFailed("Pick at least one lead.", field_errors={"ids": ["Required."]})
        reason = None
        reason_id = request.data.get("lostReasonId")
        if reason_id:
            reason = LostReason.objects.filter(
                client_id=request.client_id, pk=reason_id, deleted_at__isnull=True
            ).first()
        leads = list(self.get_queryset().filter(pk__in=ids))
        if not leads:
            raise NotFound("No matching leads found.")
        for lead in leads:
            services.mark_lead_lost(lead, lost_reason=reason, user=request.user)
        services.annotate_lead_counters(request.client_id, leads)
        return Response(envelope(self.get_serializer(leads, many=True).data))

    @action(detail=True, methods=["post"], url_path="reopen")
    def reopen(self, request, pk=None):
        """``POST /crm/leads/{id}/reopen/`` -- reopen a lost lead back to an
        In Progress stage (admin only) and move its lost deal(s) back to
        In Progress so it can be worked and converted to Won."""
        lead = self.get_object()
        lead, created_tasks = services.reopen_lead(lead, user=request.user)
        lead.refresh_from_db()
        services.annotate_lead_counters(request.client_id, [lead])
        return Response(
            {
                "lead": self.get_serializer(lead).data,
                "createdTasks": TaskSerializer(created_tasks, many=True).data,
            }
        )

    @action(detail=True, methods=["post"])
    def pin(self, request, pk=None):
        lead = self.get_object()
        lead.is_pinned = True
        lead.save(update_fields=["is_pinned", "updated_at"])
        return Response({"isPinned": True})

    @action(detail=True, methods=["post"])
    def unpin(self, request, pk=None):
        lead = self.get_object()
        lead.is_pinned = False
        lead.save(update_fields=["is_pinned", "updated_at"])
        return Response({"isPinned": False})

    @action(detail=False, methods=["get"])
    def stats(self, request):
        """``GET /crm/leads/stats/`` -- tab counts and KPI tiles."""
        queryset = self.get_queryset()
        by_stage = (
            queryset.values("stage__id", "stage__name")
            .annotate(count=Count("id"), value=money_sum("amount"))
            .order_by("stage__sequence")
        )
        return Response(
            {
                "total": queryset.count(),
                "pinned": queryset.filter(is_pinned=True).count(),
                "mine": queryset.filter(owner=request.user).count(),
                "unassigned": queryset.filter(owner__isnull=True).count(),
                "pipelineValue": round2(
                    queryset.aggregate(value=money_sum("amount"))["value"]
                ),
                "byStage": [
                    {
                        "stageId": str(row["stage__id"]),
                        "stage": row["stage__name"],
                        "count": row["count"],
                        "value": round2(row["value"]),
                    }
                    for row in by_stage
                ],
            }
        )

    @action(detail=False, methods=["get"])
    def map(self, request):
        """``GET /crm/leads/map/`` -- geo points for the map view."""
        rows = self.filter_queryset(self.get_queryset()).filter(
            latitude__isnull=False, longitude__isnull=False
        ).values("id", "name", "company", "city", "latitude", "longitude", "stage__name")
        return Response(
            envelope(
                [
                    {
                        "id": str(row["id"]),
                        "name": row["name"],
                        "company": row["company"],
                        "city": row["city"],
                        "latitude": row["latitude"],
                        "longitude": row["longitude"],
                        "status": row["stage__name"],
                    }
                    for row in rows
                ]
            )
        )

    @action(detail=True, methods=["post"])
    @transaction.atomic
    def convert(self, request, pk=None):
        """Lead -> Deal (+ optional customer) (api.md §9.1)."""
        lead = self.get_object()
        if lead.converted_deal_id:
            raise Conflict(
                "This lead has already been converted.", code=Codes.ALREADY_DONE
            )

        party = lead.party
        if party is None and request.data.get("createCustomer", True):
            # An existing customer with the same GSTIN / mobile / email is
            # linked rather than duplicated (spec section 11).
            party, _created, _matched = conversion.link_or_create_customer(lead, user=request.user)
            lead.party = party
        elif party is not None:
            # A lead already linked to its customer still hands it to its owner.
            conversion.claim_for_lead_owner(party, lead, request.user)

        # Every lead already has its deal in the pipeline (a Draft from the day
        # it came in); converting moves that deal to Won and links the customer.
        deal = services.lead_deals(lead).exclude(stage__in=services.CLOSED_DEAL_STAGES).order_by("created_at").first()
        if deal is None:
            deal = services.lead_deals(lead).filter(stage="Won").order_by("created_at").first()
        if deal is not None:
            previous_stage = deal.stage
            deal.party = party
            if request.data.get("title"):
                deal.title = request.data["title"]
            update_fields = ["party", "title", "updated_at"]
            if deal.stage != "Won":
                deal.stage = "Won"
                deal.closed_at = timezone.now()
                deal.lost_reason = None
                update_fields.extend(["stage", "closed_at", "lost_reason"])
            deal.save(update_fields=update_fields)
            if previous_stage != "Won":
                DealActivity.objects.create(
                    deal=deal,
                    type="stage_change",
                    actor=request.user,
                    description=f"Stage moved from {previous_stage} to Won (lead converted)",
                )
        else:
            deal = Deal.objects.create(
                client_id=request.client_id,
                deal_number=allocate_number(request.client_id, "DEAL"),
                title=request.data.get("title") or f"{lead.company or lead.name} opportunity",
                lead=lead,
                party=party,
                owner=lead.owner or request.user,
                stage="Won",
                closed_at=timezone.now(),
                value=lead.amount or ZERO,
                created_by=request.user,
            )
            DealActivity.objects.create(
                deal=deal,
                type="created",
                actor=request.user,
                description=f"Created in Won from lead {lead.lead_number} (lead converted)",
            )
        lead.converted_deal = deal
        if lead.conversion_date is None:
            lead.conversion_date = timezone.now()
            lead.converted_by = lead.converted_by or request.user
        # Also move the lead to Won stage if the tenant has one, keeping lead/deal in sync.
        won_stage = services.closing_stage(lead.client_id, lost=False)
        if won_stage is not None and lead.stage_id != won_stage.id:
            if lead.stage is not None and not (lead.stage.is_lost or lead.stage.is_won):
                lead.reopen_stage = lead.stage
            lead.stage = won_stage
        lead.save(update_fields=["party", "converted_deal", "conversion_date", "converted_by", "stage", "reopen_stage", "updated_at"])
        self.write_audit("convert", lead, description=f"Converted to deal {deal.deal_number} (Won)")

        return Response(
            {
                "lead": LeadSerializer(lead).data,
                "deal": DealSerializer(deal).data,
                "customer": {"id": str(party.id), "name": party.name} if party else None,
            },
            status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=["post"], url_path="mark-won")
    def mark_won(self, request, pk=None):
        """``POST /crm/leads/{id}/mark-won/`` -- the Won action: the lead moves
        to the Won stage and is converted to (or linked with) a customer.
        Idempotent on a lead that is already won."""
        lead = self.get_object()
        if lead.stage is not None and lead.stage.is_lost and not services.is_crm_admin(request.user):
            raise PermissionDenied("Only an admin can reopen a lost lead.")
        lead, created_tasks, (party, created, matched_on) = services.mark_lead_won(lead, user=request.user)
        lead.refresh_from_db()
        services.annotate_lead_counters(request.client_id, [lead])
        return Response(
            {
                "lead": self.get_serializer(lead).data,
                "createdTasks": TaskSerializer(created_tasks, many=True).data,
                "customer": {
                    "id": str(party.id), "code": party.code, "name": party.name,
                    "created": created, "matchedOn": matched_on,
                },
            }
        )

    @action(detail=True, methods=["post"])
    def reassign(self, request, pk=None):
        """``POST /crm/leads/{id}/reassign/ {ownerId, remark, transferOpenTasks}``."""
        lead = self.get_object()
        serializer = LeadReassignSerializer(data=request.data, context=self.get_serializer_context())
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        lead, moved = allocation.reassign_lead(
            lead, data["owner"], actor=request.user, remark=data.get("remark"),
            transfer_open_tasks=data.get("transferOpenTasks", False),
        )
        services.annotate_lead_counters(request.client_id, [lead])
        return Response(
            {"lead": self.get_serializer(lead).data, "movedTasks": TaskSerializer(moved, many=True).data}
        )

    @action(detail=True, methods=["get"], url_path="assignment-history")
    def assignment_history(self, request, pk=None):
        """The lead's and its tasks' assignment history, newest first."""
        lead = self.get_object()
        rows = TaskAllocationAudit.objects.filter(client_id=request.client_id).filter(
            Q(lead=lead) | Q(task__lead=lead)
        )
        scope = access.task_scope(request.user)
        if scope is None:
            # Lead-level rows stay; task rows hidden when user has no task visibility.
            rows = rows.filter(task__isnull=True)
        elif scope == "own":
            # Lead-level rows stay; task rows only for tasks assigned to the caller.
            rows = rows.filter(
                Q(task__isnull=True)
                | Q(task__in=Task.objects.filter(
                    access.own_task_q(request.user), client_id=request.client_id
                ))
            )
        return Response(envelope(allocation.history_rows(rows)))

    @action(detail=True, methods=["get"])
    def timeline(self, request, pk=None):
        """A ``union all`` over the sub-resources plus the audit log (db.md §9.2).

        Deliberately a query: a physical timeline table would have to be written
        from nine places and would be wrong the first time one forgot.
        """
        from apps.core.models import AuditLog

        lead = self.get_object()
        rows = []

        for note in lead.notes.filter(deleted_at__isnull=True):
            rows.append({"type": "note", "id": str(note.id), "at": note.created_at,
                         "title": "Note added", "body": note.body,
                         "actor": note.author.name if note.author_id else None})
        for call in lead.calls.filter(deleted_at__isnull=True):
            rows.append({"type": "call", "id": str(call.id), "at": call.called_at,
                         "title": f"Call ({call.outcome or call.direction})",
                         "body": call.notes,
                         "actor": call.called_by.name if call.called_by_id else None})
        for email in lead.emails.filter(deleted_at__isnull=True):
            rows.append({"type": "email", "id": str(email.id),
                         "at": email.sent_at or email.created_at,
                         "title": email.subject, "body": email.body, "actor": None})
        visible_tasks = access.filter_visible_tasks(
            lead.tasks.filter(deleted_at__isnull=True), request.user
        )
        tasks = list(visible_tasks.select_related("assignee"))
        for task in tasks:
            rows.append({"type": "task", "id": str(task.id), "at": task.created_at,
                         "title": task.title, "body": task.description,
                         "actor": task.assignee.name if task.assignee_id else None})
        for entry in AuditLog.objects.filter(
            client_id=request.client_id, entity_type="CrmLead", entity_id=lead.id
        )[:100]:
            rows.append({"type": "activity", "id": str(entry.id), "at": entry.created_at,
                         "title": entry.description or entry.action,
                         "body": None, "actor": entry.actor_name,
                         "from": entry.from_value, "to": entry.to_value})
        # Task completions are audited on the task, not the lead -- and only
        # for tasks the caller can see in the task list.
        task_ids = list(visible_tasks.values_list("id", flat=True))
        if task_ids:
            for entry in AuditLog.objects.filter(
                client_id=request.client_id, entity_type="CrmTask",
                entity_id__in=task_ids, action="task_completed",
            ).order_by("-created_at")[:100]:
                rows.append({"type": "activity", "id": str(entry.id), "at": entry.created_at,
                             "title": f"Task completed: {entry.entity_label or 'Task'}",
                             "body": entry.comments, "actor": entry.actor_name,
                             "taskId": str(entry.entity_id)})

        rows.sort(key=lambda row: row["at"] or timezone.now(), reverse=True)
        return Response(envelope(rows))

    @action(detail=True, methods=["get"])
    def documents(self, request, pk=None):
        """Related estimates / quotations / invoices (api.md §9.2)."""
        self.get_object()
        return Response(envelope([]))

    # -- sub-resources (api.md §9.2) ---------------------------------------
    def _sub_resource(self, request, related_name, serializer_class, **defaults):
        lead = self.get_object()
        manager = getattr(lead, related_name)

        if request.method == "GET":
            rows = manager.filter(deleted_at__isnull=True)
            if related_name == "products":
                rows = rows.select_related("item", "item__image_file")
            return Response(
                envelope(
                    serializer_class(rows, many=True, context=self.get_serializer_context()).data
                )
            )

        serializer = serializer_class(
            data=request.data, context=self.get_serializer_context()
        )
        serializer.is_valid(raise_exception=True)
        row = serializer.save(client_id=request.client_id, lead=lead, **defaults)
        return Response(
            serializer_class(row, context=self.get_serializer_context()).data,
            status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=["get", "post"], url_path="users")
    def lead_users(self, request, pk=None):
        return self._sub_resource(request, "lead_users", LeadUserSerializer)

    @action(detail=True, methods=["get", "post"], url_path="products")
    def products(self, request, pk=None):
        if request.method == "POST" and (request.data.get("itemId") or request.data.get("item")):
            _require_plan_feature(request, "parties_products")
        return self._sub_resource(request, "products", LeadProductSerializer)

    @action(detail=True, methods=["get", "post"], url_path="sources")
    def sources(self, request, pk=None):
        return self._sub_resource(request, "source_entries", LeadSourceSerializer)

    @action(detail=True, methods=["get", "post"], url_path="notes")
    def notes(self, request, pk=None):
        return self._sub_resource(request, "notes", LeadNoteSerializer, author=request.user)

    @action(detail=True, methods=["get", "post"], url_path="calls")
    def calls(self, request, pk=None):
        defaults = {"called_by": request.user}
        if not request.data.get("calledAt") and not request.data.get("called_at"):
            defaults["called_at"] = timezone.now()
        response = self._sub_resource(request, "calls", LeadCallSerializer, **defaults)
        if request.method == "POST" and response.status_code == status.HTTP_201_CREATED:
            lead = self.get_object()
            services.advance_deal_to_in_progress(lead, user=request.user, reason=" (call logged)")
        return response

    @action(detail=True, methods=["get", "post"], url_path="emails")
    def emails(self, request, pk=None):
        if request.method == "POST":
            lead = self.get_object()
            serializer = LeadEmailSerializer(
                data=request.data, context=self.get_serializer_context()
            )
            serializer.is_valid(raise_exception=True)
            row = serializer.save(client_id=request.client_id, lead=lead)

            to_addrs = row.to_addresses or []
            if isinstance(to_addrs, str):
                to_addrs = [to_addrs]

            from apps.core.emails import send_lead_direct_email
            client_obj = getattr(request, "user", None) and getattr(request.user, "client", None)
            email_res = send_lead_direct_email(
                to_addresses=to_addrs,
                subject=row.subject,
                body=row.body or "",
                lead=lead,
                client=client_obj,
            )
            if email_res.get("success"):
                row.sent_at = timezone.now()
                row.save(update_fields=["sent_at"])

            data = LeadEmailSerializer(row, context=self.get_serializer_context()).data
            if not email_res.get("success") and email_res.get("error"):
                data["deliveryError"] = email_res.get("error")
            return Response(data, status=status.HTTP_201_CREATED)

        return self._sub_resource(request, "emails", LeadEmailSerializer)

    @action(detail=True, methods=["get", "post"], url_path="files")
    def files(self, request, pk=None):
        return self._sub_resource(request, "files", LeadFileSerializer)

    @action(detail=True, methods=["get", "post"], url_path="quotations")
    def quotations(self, request, pk=None):
        if request.method == "POST":
            source_type = request.data.get("sourceType") or request.data.get("source_type")
            raw_items = request.data.get("items") or []
            has_inventory_item = isinstance(raw_items, list) and any(
                isinstance(it, dict) and (it.get("itemId") or it.get("item_id"))
                for it in raw_items
            )
            if source_type == "generated" or has_inventory_item:
                _require_plan_feature(request, "parties_products")
        lead = self.get_object()
        if request.method == "GET":
            rows = lead.quotations.filter(deleted_at__isnull=True).select_related("file", "uploaded_by")
            return Response(
                envelope(
                    LeadQuotationSerializer(rows, many=True, context=self.get_serializer_context()).data
                )
            )
        serializer = LeadQuotationSerializer(
            data=request.data, context=self.get_serializer_context()
        )
        serializer.is_valid(raise_exception=True)
        validated = serializer.validated_data
        defaults = {"uploaded_by": request.user}
        if not validated.get("quotation_number"):
            count = lead.quotations.count() + 1
            defaults["quotation_number"] = f"QUO-{timezone.now().year}-{count:04d}"
        if not validated.get("customer_name"):
            defaults["customer_name"] = lead.company or lead.name or ""
        if validated.get("file") and not validated.get("source_type"):
            defaults["source_type"] = "uploaded"
        row = serializer.save(client_id=request.client_id, lead=lead, **defaults)
        return Response(
            LeadQuotationSerializer(row, context=self.get_serializer_context()).data,
            status=status.HTTP_201_CREATED,
        )

    #: ``section`` in the URL -> (related manager on Lead, serializer).
    SUB_ROWS = {
        "users": ("lead_users", LeadUserSerializer),
        "products": ("products", LeadProductSerializer),
        "sources": ("source_entries", LeadSourceSerializer),
        "notes": ("notes", LeadNoteSerializer),
        "calls": ("calls", LeadCallSerializer),
        "emails": ("emails", LeadEmailSerializer),
        "quotations": ("quotations", LeadQuotationSerializer),
    }

    @action(
        detail=True,
        methods=["patch", "delete"],
        url_path=r"(?P<section>users|products|sources|notes|calls|emails|quotations)/(?P<row_id>[^/.]+)",
    )
    def sub_row(self, request, pk=None, section=None, row_id=None):
        """Edit or remove one row of a lead's sub-collection (api.md §9.2)."""
        related_name, serializer_class = self.SUB_ROWS[section]
        lead = self.get_object()
        query = getattr(lead, related_name).filter(pk=row_id, deleted_at__isnull=True)
        if related_name == "products":
            query = query.select_related("item", "item__image_file")
        row = query.first()
        if row is None:
            raise NotFound("That entry no longer exists.")
        if request.method == "DELETE":
            row.soft_delete(request.user)
            return Response(status=status.HTTP_204_NO_CONTENT)
        serializer = serializer_class(
            row, data=request.data, partial=True, context=self.get_serializer_context()
        )
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)

    @action(detail=True, methods=["delete"], url_path=r"files/(?P<file_id>[^/.]+)")
    def file_detail(self, request, pk=None, file_id=None):
        lead = self.get_object()
        row = lead.files.filter(pk=file_id, deleted_at__isnull=True).first()
        if row is None:
            raise NotFound("That attachment no longer exists.")
        row.soft_delete(request.user)
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=["get", "post"], url_path="threads")
    def threads(self, request, pk=None):
        return self._sub_resource(request, "threads", LeadThreadSerializer)

    @action(
        detail=True,
        methods=["post"],
        url_path=r"threads/(?P<thread_id>[^/.]+)/messages",
    )
    def thread_messages(self, request, pk=None, thread_id=None):
        lead = self.get_object()
        thread = lead.threads.filter(pk=thread_id, deleted_at__isnull=True).first()
        if thread is None:
            raise NotFound("That thread no longer exists.")
        serializer = LeadThreadMessageSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        message = serializer.save(
            client_id=request.client_id, thread=thread, author=request.user
        )
        return Response(
            LeadThreadMessageSerializer(message).data, status=status.HTTP_201_CREATED
        )

    @action(detail=False, methods=["post"], url_path="import")
    def bulk_import(self, request):
        from apps.masters.views import _import_rows

        rows = request.data.get("rows") or []
        dry_run = bool(request.data.get("dryRun"))
        return Response(
            _import_rows(request, rows, dry_run, LeadSerializer, Lead, required=["name"])
        )

    @action(detail=False, methods=["get"])
    def export(self, request):
        rows = self.filter_queryset(self.get_queryset())
        services.annotate_lead_counters(request.client_id, rows[:1000])
        return Response(
            envelope(LeadSerializer(rows[:1000], many=True).data)
        )

    @action(detail=False, methods=["post"], url_path="bulk-assign")
    @transaction.atomic
    def bulk_assign(self, request):
        """Bulk assign/reallocate leads with single, round-robin, or capacity-weighted strategy."""
        from apps.accounts.models import Client, User
        from apps.core.audit import record_audit, request_ip
        from apps.core.models import Notification

        lead_ids = request.data.get("leadIds") or request.data.get("lead_ids") or []
        strategy = request.data.get("strategy", "single")
        assignee_id = request.data.get("assigneeId") or request.data.get("assignee_id")
        assignee_ids = request.data.get("assigneeIds") or request.data.get("assignee_ids") or []
        transfer_open_tasks = bool(request.data.get("transferOpenTasks", request.data.get("transfer_open_tasks", True)))
        reason = request.data.get("reason", "Bulk lead reassignment")
        send_notification = bool(request.data.get("sendNotification", request.data.get("send_notification", True)))

        if not lead_ids:
            raise ValidationFailed("leadIds list cannot be empty.", field_errors={"leadIds": ["Please select at least one lead."]})

        leads = list(self.get_queryset().filter(pk__in=lead_ids))
        if not leads:
            raise NotFound("No matching active leads found for reassignment.")

        owners_before = {lead.pk: lead.owner_id for lead in leads}

        client_inst = getattr(request.user, "client", None)
        if not client_inst and getattr(request, "client_id", None):
            client_inst = Client.objects.filter(pk=request.client_id).first()

        def _send_assign_notif(user, title, body):
            if not send_notification or not client_inst or not user:
                return
            try:
                Notification.objects.create(
                    client=client_inst,
                    recipient=user,
                    type="lead_reassigned",
                    category="crm",
                    title=title,
                    body=body,
                    channels=["in_app"],
                )
            except Exception:
                pass

        allocation_summary = {}

        if strategy == "single":
            if not assignee_id and assignee_ids:
                assignee_id = assignee_ids[0]
            if not assignee_id:
                raise ValidationFailed("assigneeId is required for single assignment strategy.")
            target_user = User.objects.filter(pk=assignee_id, client_id=request.client_id, deleted_at__isnull=True).first()
            if not target_user:
                raise NotFound("Target assignee user not found.")

            Lead.objects.filter(pk__in=[l.pk for l in leads]).update(owner=target_user)
            allocation_summary[str(target_user.pk)] = len(leads)
            if transfer_open_tasks:
                Task.objects.filter(
                    lead__in=leads,
                    status__in=["Pending", "In Progress", "pending", "in_progress", "Open", "Waiting"],
                    deleted_at__isnull=True,
                ).update(assignee=target_user)

            _send_assign_notif(
                target_user,
                "Bulk Leads Assigned",
                f"{len(leads)} leads have been assigned to you. Reason: {reason}",
            )

        elif strategy == "round_robin":
            if not assignee_ids and assignee_id:
                assignee_ids = [assignee_id]
            if not assignee_ids:
                raise ValidationFailed("assigneeIds list is required for round-robin strategy.")
            target_users = list(User.objects.filter(pk__in=assignee_ids, client_id=request.client_id, deleted_at__isnull=True))
            if not target_users:
                raise NotFound("Target assignees not found.")

            for i, lead in enumerate(leads):
                assigned_user = target_users[i % len(target_users)]
                lead.owner = assigned_user
                lead.save(update_fields=["owner"])
                allocation_summary[str(assigned_user.pk)] = allocation_summary.get(str(assigned_user.pk), 0) + 1
                if transfer_open_tasks:
                    Task.objects.filter(
                        lead=lead,
                        status__in=["Pending", "In Progress", "pending", "in_progress", "Open", "Waiting"],
                        deleted_at__isnull=True,
                    ).update(assignee=assigned_user)

            for u in target_users:
                count = allocation_summary.get(str(u.pk), 0)
                if count > 0:
                    _send_assign_notif(
                        u,
                        "Leads Reallocated",
                        f"{count} leads have been allocated to you via Round-Robin. Reason: {reason}",
                    )

        elif strategy == "capacity_weighted":
            if not assignee_ids and assignee_id:
                assignee_ids = [assignee_id]
            if not assignee_ids:
                raise ValidationFailed("assigneeIds list is required for capacity-weighted strategy.")
            target_users = list(User.objects.filter(pk__in=assignee_ids, client_id=request.client_id, deleted_at__isnull=True))
            if not target_users:
                raise NotFound("Target assignees not found.")

            load_map = {
                u: Lead.objects.filter(owner=u, client_id=request.client_id, deleted_at__isnull=True).exclude(stage__name__in=["Won", "Lost", "Closed"]).count()
                for u in target_users
            }

            for lead in leads:
                chosen_user = min(load_map.keys(), key=lambda u: load_map[u])
                lead.owner = chosen_user
                lead.save(update_fields=["owner"])
                load_map[chosen_user] += 1
                allocation_summary[str(chosen_user.pk)] = allocation_summary.get(str(chosen_user.pk), 0) + 1
                if transfer_open_tasks:
                    Task.objects.filter(
                        lead=lead,
                        status__in=["Pending", "In Progress", "pending", "in_progress", "Open", "Waiting"],
                        deleted_at__isnull=True,
                    ).update(assignee=chosen_user)

            for u in target_users:
                count = allocation_summary.get(str(u.pk), 0)
                if count > 0:
                    _send_assign_notif(
                        u,
                        "Leads Allocated",
                        f"{count} leads allocated to you via Capacity-Balancing. Reason: {reason}",
                    )
        else:
            raise ValidationFailed(f"Unknown strategy '{strategy}'. Supported: single, round_robin, capacity_weighted.")

        # Assignment history for every lead whose owner moved (spec section 3).
        users = {u.pk: u for u in User.objects.filter(
            pk__in={*owners_before.values(), *Lead.objects.filter(pk__in=owners_before).values_list("owner_id", flat=True)} - {None}
        )}
        for lead_id, owner_id in Lead.objects.filter(pk__in=owners_before).values_list("id", "owner_id"):
            if owner_id != owners_before[lead_id]:
                allocation.record_assignment(
                    client_id=request.client_id, kind="manual",
                    lead=next(row for row in leads if row.pk == lead_id),
                    previous=users.get(owners_before[lead_id]), new=users.get(owner_id),
                    actor=request.user, reason=f"Bulk {strategy}: {reason}",
                )

        try:
            client_ip = request_ip(request)
        except Exception:
            client_ip = None

        record_audit(
            client=request.client_id,
            actor=request.user,
            action="bulk_assign_leads",
            entity_type="Lead",
            description=f"Bulk assigned {len(leads)} leads using strategy '{strategy}'. Reason: {reason}",
            ip=client_ip,
        )

        return Response({
            "status": "success",
            "totalReassigned": len(leads),
            "allocationSummary": allocation_summary,
            "strategy": strategy,
        })


# ---------------------------------------------------------------------------
# Stage and task configuration (api.md §9.3)
# ---------------------------------------------------------------------------
class StageViewSet(TenantModelViewSet):
    feature_map = {"create": "crm_setup", "update": "crm_setup", "partial_update": "crm_setup", "destroy": "crm_setup"}
    queryset = Stage.objects.all()
    serializer_class = StageSerializer
    audit_entity_type = "CrmStage"
    audit_label_field = "name"
    status_field = None
    ordering = ["sequence"]
    # Lookup data a lead or deal page renders; any employee assigned one reads it.
    permission_map = {"read": [], "write": ["manage_pipeline"]}

    def get_queryset(self):
        return super().get_queryset().annotate(
            lead_count=Count("leads", filter=Q(leads__deleted_at__isnull=True))
        )

    @action(detail=False, methods=["post"])
    @transaction.atomic
    def reorder(self, request):
        """``{ order: [id] }`` -- drag-reorder (api.md §9.3)."""
        order = request.data.get("order") or request.data.get("ids") or []
        if not isinstance(order, list) or not order:
            raise ValidationFailed(
                "Provide the new stage order.",
                field_errors={"order": ["Expected a non-empty list of ids."]},
            )
        stages = {
            str(stage.id): stage
            for stage in Stage.objects.filter(
                client_id=request.client_id, pk__in=order, deleted_at__isnull=True
            )
        }
        for index, stage_id in enumerate(order, start=1):
            stage = stages.get(str(stage_id))
            if stage is not None:
                stage.sequence = index
                stage.save(update_fields=["sequence", "updated_at"])
        return Response({"reordered": len(stages)})


class DealStageViewSet(TenantModelViewSet):
    feature_map = {"create": "crm_setup", "update": "crm_setup", "partial_update": "crm_setup", "destroy": "crm_setup"}
    queryset = DealStage.objects.all()
    serializer_class = DealStageSerializer
    audit_entity_type = "CrmDealStage"
    audit_label_field = "name"
    status_field = None
    ordering = ["sequence"]
    # Lookup data a lead or deal page renders; any employee assigned one reads it.
    permission_map = {"read": [], "write": ["manage_pipeline"]}


class MasterTaskViewSet(TenantModelViewSet):
    required_feature = "stage_tasks"
    queryset = MasterTask.objects.prefetch_related("stages").select_related("form")
    serializer_class = MasterTaskSerializer
    audit_entity_type = "CrmMasterTask"
    audit_label_field = "title"
    status_field = None
    ordering = ["sort_order", "title"]
    permission_map = {"read": ["view_task"], "write": ["manage_pipeline"]}

    # "Used in stages" becomes the stage tasks the automation runs.
    def after_create(self, instance):
        services.sync_master_task_stages(instance, user=self.request.user)

    def after_update(self, instance, before):
        services.sync_master_task_stages(instance, user=self.request.user)

    def perform_destroy(self, instance):
        super().perform_destroy(instance)
        services.sync_master_task_stages(instance, user=self.request.user)


class StageTaskViewSet(TenantModelViewSet):
    required_feature = "stage_tasks"
    queryset = StageTask.objects.select_related("stage", "form")
    serializer_class = StageTaskSerializer
    audit_entity_type = "CrmStageTask"
    audit_label_field = "title"
    status_field = None
    ordering = ["sort_order"]
    filter_map = {"stageId": "stage_id"}
    permission_map = {"read": ["view_task"], "write": ["manage_pipeline"]}

    # Adding a stage task is the deliberate act that puts a master task into a
    # stage, so the master's "used in stages" is written with it -- and removing
    # it takes the stage back off. Without this the two lists disagree, and the
    # next save of the master (``services.sync_master_task_stages``) would put
    # back the row the user had just taken out of the stage.

    def after_create(self, instance):
        self.link_master(instance)

    def after_update(self, instance, before):
        master_changed = str(before.get("master_task_id") or "") != str(instance.master_task_id or "")
        stage_changed = str(before.get("stage_id") or "") != str(instance.stage_id or "")
        if not (master_changed or stage_changed):
            return
        self.unlink_master(before.get("master_task_id"), before.get("stage_id"))
        self.link_master(instance)

    def link_master(self, instance):
        if instance.master_task_id:
            instance.master_task.stages.add(instance.stage)

    def unlink_master(self, master_task_id, stage_id):
        """The master only stops claiming a stage once nothing is left in it."""
        if not master_task_id or not stage_id:
            return
        master = MasterTask.objects.filter(pk=master_task_id).first()
        if master is None:
            return
        still_used = StageTask.objects.filter(
            master_task_id=master.pk, stage_id=stage_id, deleted_at__isnull=True
        ).exists()
        if not still_used:
            master.stages.remove(stage_id)

    def perform_destroy(self, instance):
        master_task_id = instance.master_task_id
        stage_id = instance.stage_id
        super().perform_destroy(instance)
        self.unlink_master(master_task_id, stage_id)


class TaskViewSet(ApprovalActionsMixin, TenantModelViewSet):
    required_feature = "tasks_reminders"
    idempotent_create = True
    queryset = Task.objects.select_related("lead", "deal", "assignee", "created_by", "stage_task")
    serializer_class = TaskSerializer
    audit_entity_type = "CrmTask"
    audit_label_field = "title"
    status_field = "status"
    default_date_field = "due_date"
    search_fields = ["title", "description", "lead__name"]
    ordering = ["due_date", "-created_at"]
    filter_map = {
        "leadId": "lead_id",
        "dealId": "deal_id",
        "assigneeId": "assignee_id",
        "priority": "priority",
        "source": "source",
    }
    permission_map = {
        # Every employee reads and completes the tasks assigned to them;
        # ``get_queryset`` keeps everyone else's out.
        "list": [],
        "retrieve": [],
        "create": ["create_task"],
        "update": ["edit_task"],
        "partial_update": ["edit_task"],
        "destroy": ["delete_task"],
        "complete": [],
        "history": [],
        "reassign": [REASSIGN_PERMISSIONS],
        "assignment_history": ["view_task"],
        "request_approval": ["edit_task"],
        "approve": ["approve_crm_task"],
        "reject": ["approve_crm_task"],
    }

    def get_queryset(self):
        queryset = super().get_queryset()
        # A task is seen by the person it is assigned to and the one who
        # assigned (created) it -- unassigned ones also by the lead owner and
        # holders of the task's CRM role (access.task_q); admins see every task.
        scope = access.task_scope(self.request.user)
        if scope is None:
            raise PermissionDenied(
                "You don't have permission to view CRM tasks.", code=access.VIEW_OWN_TASKS
            )
        if scope == "own":
            queryset = queryset.filter(access.own_task_q(self.request.user))
        if self.request.method not in SAFE_METHODS and not access.sees_all(self.request.user):
            # view_all_crm_tasks only widens what a user can *see*; changing a
            # task keeps the pre-existing write scope (access.task_q).
            queryset = queryset.filter(access.task_q(self.request.user))
        # ``isForwarded``: the task was ever forwarded (assignment history).
        return queryset.annotate(
            is_forwarded=Exists(
                TaskAllocationAudit.objects.filter(task_id=OuterRef("pk"), action="forward")
            )
        )

    def filter_queryset(self, queryset):
        queryset = super().filter_queryset(queryset)
        forwarded = self.request.query_params.get("forwarded")
        if forwarded in ("true", "false"):
            queryset = queryset.filter(is_forwarded=(forwarded == "true"))
        due = self.request.query_params.get("dueDate")
        if due:
            queryset = queryset.filter(due_date=due)
        if self.request.query_params.get("mine") == "true":
            queryset = queryset.filter(assignee=self.request.user)
        return queryset

    def get_aggregates(self, queryset):
        return queryset.aggregate(
            total=Count("id"),
            open=Count("id", filter=Q(status="Open")),
            inProgress=Count("id", filter=Q(status="In Progress")),
            completed=Count("id", filter=Q(status="Completed")),
            overdue=Count(
                "id",
                filter=Q(due_date__lt=timezone.localdate())
                & ~Q(status__in=["Completed", "Cancelled"]),
            ),
        )

    @transaction.atomic
    def perform_create(self, serializer):
        lead = serializer.validated_data.get("lead")
        if (
            lead is not None
            and not access.sees_all(self.request.user)
            and not Lead.objects.filter(pk=lead.pk)
            .filter(pk__in=access.lead_ids(self.request.user))
            .exists()
        ):
            raise PermissionDenied("You don't have access to that lead.")
        serializer.validated_data["task_number"] = allocate_number(
            self.get_client_id(), "TSK"
        )
        serializer.validated_data.setdefault("source", "Manual")
        # No assignee picked: a calling pool that takes this role allocates it.
        decision = None
        if serializer.validated_data.get("assignee") is None:
            decision = allocation.pick_task_assignee(
                self.get_client_id(), role=serializer.validated_data.get("assignee_role")
            )
            if decision is not None:
                serializer.validated_data["assignee"] = decision.user
        task = super().perform_create(serializer)
        if decision is not None:
            allocation.after_task_created(task, decision, actor=self.request.user)
        elif task.assignee_id:
            allocation.record_assignment(
                client_id=task.client_id, kind="manual", lead=task.lead, task=task,
                new=task.assignee, actor=self.request.user,
            )
        if task.assignee_id:
            from apps.core.audit import notify

            notify(
                client=task.client_id, recipients=[task.assignee], type="crm.task_assigned",
                category="crm", title=f"New task: {task.title}", dedupe_match="entity",
                body=f"For {task.lead.name}." if task.lead_id else None,
                entity_type="CrmTask", entity_id=task.id, actor=self.request.user,
            )
        return task

    @transaction.atomic
    def perform_update(self, serializer):
        if serializer.instance.status == "Completed":
            raise ValidationFailed("Completed tasks cannot be edited.")
        previous = serializer.instance.assignee
        task = super().perform_update(serializer)
        if task.assignee_id != (previous.pk if previous else None):
            # A reassignment from the task form is a manual one; the pool's
            # rotation is not touched.
            note = str(self.request.data.get("note") or "").strip()
            allocation.record_assignment(
                client_id=task.client_id, kind="manual", lead=task.lead, task=task,
                previous=previous, new=task.assignee, actor=self.request.user, reason=note,
            )
            if task.assignee_id:
                allocation.notify_reassignment(
                    task, previous, task.assignee, actor=self.request.user, remark=note
                )
        return task

    @action(detail=True, methods=["post"])
    def reassign(self, request, pk=None):
        """``POST /crm/tasks/{id}/reassign/ {assigneeId, remark, type}`` --
        a manager reassigns (``manual``) or forwards (``forward``) a pending
        or in-progress task. The remark is required; the round-robin pointer
        is never moved."""
        task = self.get_object()
        serializer = TaskReassignSerializer(data=request.data, context=self.get_serializer_context())
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        task = allocation.reassign_task(
            task, data["assignee"], actor=request.user, remark=data.get("remark"),
            kind=data.get("type") or "manual",
        )
        return Response(TaskSerializer(task, context=self.get_serializer_context()).data)

    @action(detail=True, methods=["get"], url_path="assignment-history")
    def assignment_history(self, request, pk=None):
        # ``get_object`` goes through ``get_queryset``: a task the caller cannot
        # see (assigned to / created by someone else) is a 404, so are its rows.
        task = self.get_object()
        rows = TaskAllocationAudit.objects.filter(client_id=request.client_id, task=task)
        return Response(envelope(allocation.history_rows(rows)))

    def write_audit(self, action, instance, **kwargs):
        # Task Allocation's Update Status / Reassign send an optional note or
        # reason with the change; it is kept on that change's audit line.
        if action == "update":
            note = str(self.request.data.get("note") or "").strip()
            if note:
                kwargs.setdefault("comments", note)
        return super().write_audit(action, instance, **kwargs)

    @action(detail=True, methods=["get"])
    def history(self, request, pk=None):
        """``GET /crm/tasks/{id}/history/`` -- the task's audit trail as lines.

        Read from the audit log the task's own changes were written to, for
        anyone who can see the task (the admin Audit Logs screen needs a
        permission an assignee does not have). Assignment and status changes
        are spelled out; notes and reasons ride along.
        """
        from apps.accounts.models import User
        from apps.core.models import AuditLog

        task = self.get_object()
        rows = list(
            AuditLog.objects.filter(
                client_id=request.client_id, entity_type="CrmTask", entity_id=task.pk
            ).order_by("-created_at", "-id")
        )
        user_ids = set()
        for row in rows:
            for snap in (row.before or {}, row.after or {}):
                if snap.get("assignee"):
                    user_ids.add(snap["assignee"])
        names = {str(u.pk): u.name for u in User.objects.filter(pk__in=user_ids)}

        def who(user_id):
            return names.get(str(user_id), "Unassigned") if user_id else "Unassigned"

        lines = []
        for row in rows:
            actor = row.actor_name or "System"
            before, after = row.before or {}, row.after or {}
            texts = []
            if row.action == "create":
                texts.append(f"{actor} created this task and assigned it to {who(after.get('assignee'))}")
            elif row.action == "update":
                if before.get("assignee") != after.get("assignee"):
                    texts.append(
                        f"{actor} reassigned this from {who(before.get('assignee'))} to {who(after.get('assignee'))}"
                    )
                if before.get("status") != after.get("status"):
                    texts.append(
                        f"{actor} changed the status from {before.get('status')} to {after.get('status')}"
                    )
                if not texts:
                    texts.append(f"{actor} updated this task")
            else:
                texts.append(f"{actor}: {row.description or row.action}")
            text = "; ".join(texts)
            if row.comments:
                text = f"{text} — {row.comments}"
            lines.append({"id": row.pk, "text": text, "at": row.created_at})
        return Response(envelope(lines))

    @action(detail=True, methods=["post"])
    def complete(self, request, pk=None):
        """``{ outcome, nextAction, note, completedBy, targetStageId }`` (api.md §9.3)."""
        serializer = CompleteTaskSerializer(
            data=request.data, context=self.get_serializer_context()
        )
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        result = services.complete_task(
            self.get_object(),
            outcome=data.get("outcome"),
            next_action=data.get("nextAction"),
            note=data.get("note"),
            user=request.user,
            follow_up_at=data.get("followUpAt"),
            close_open_tasks=data.get("closeOpenTasks", False),
            # ``targetStageId`` is declared with source="target_stage", so that
            # is the key DRF stores it under -- the camelCase name is the wire.
            target_stage=data.get("target_stage"),
        )
        return Response(
            {
                "task": TaskSerializer(result["task"]).data,
                "followUpTask": (
                    TaskSerializer(result["followUpTask"]).data
                    if result["followUpTask"]
                    else None
                ),
                "createdTasks": TaskSerializer(result["createdTasks"], many=True).data,
                "stageChanged": result["stageChanged"],
                "movedToStage": result["movedToStage"],
            }
        )


class TaskAllocationViewSet(TenantModelViewSet):
    required_feature = "team_allocations"
    queryset = TaskAllocation.objects.select_related("assignee", "assigned_by").prefetch_related(
        "audit_entries"
    )
    serializer_class = TaskAllocationSerializer
    audit_entity_type = "CrmTaskAllocation"
    audit_label_field = "title"
    status_field = "status"
    search_fields = ["title", "description", "department"]
    ordering = ["-created_at"]
    filter_map = {"assigneeId": "assignee_id", "department": "department", "priority": "priority"}
    #: Holders of either see and edit every allocation (a Sales Manager has
    #: ``assign_task``); everyone else sees the work allocated to them and may
    #: only change its status.
    MANAGE_PERMISSIONS = ("manage_task_allocation", "assign_task")
    ASSIGNEE_WRITABLE = {"status", "note"}

    permission_map = {
        # Every employee reads and moves along the work allocated to them;
        # ``get_queryset`` keeps everyone else's out.
        "list": [],
        "retrieve": [],
        "create": [MANAGE_PERMISSIONS],
        "assign": [MANAGE_PERMISSIONS],
        "update": [MANAGE_PERMISSIONS],
        # An assignee may move their own allocation along; see perform_update.
        "partial_update": [],
        "destroy": [MANAGE_PERMISSIONS],
    }

    def _can_manage(self):
        return any(has_permission(self.request.user, p) for p in self.MANAGE_PERMISSIONS)

    def get_queryset(self):
        queryset = super().get_queryset()
        # Only the assignee and the person who assigned it see an allocation;
        # admins see them all.
        scope = access.task_scope(self.request.user)
        if scope is None:
            raise PermissionDenied(
                "You don't have permission to view CRM tasks.", code=access.VIEW_OWN_TASKS
            )
        if scope == "own":
            queryset = queryset.filter(assignee=self.request.user)
        if self.request.method not in SAFE_METHODS and not access.is_admin(self.request.user):
            # Seeing every allocation never means changing every allocation.
            queryset = queryset.filter(
                Q(assignee=self.request.user) | Q(assigned_by=self.request.user)
            )
        return queryset

    def _append_audit(self, allocation, action_name, text, note=None, previous=None, new=None):
        """Every assignment and status change appends a human-readable line;
        the server generates the string from the structured record (api.md §9.3)."""
        if note:
            text = f"{text} — {note}"
        TaskAllocationAudit.objects.create(
            client_id=allocation.client_id,
            allocation=allocation,
            action=action_name,
            text=text,
            actor=self.request.user,
            previous_assignee=previous,
            new_assignee=new,
            reason=note or "",
        )

    def perform_create(self, serializer):
        note = (serializer.validated_data.pop("note", None) or "").strip()
        serializer.validated_data.setdefault("assigned_by", self.request.user)
        allocation = super().perform_create(serializer)
        assignee = allocation.assignee.name if allocation.assignee_id else "nobody"
        self._append_audit(
            allocation,
            "assigned",
            f"{self.request.user.name} assigned this to {assignee}",
            note,
            new=allocation.assignee,
        )
        return allocation

    @transaction.atomic
    def perform_update(self, serializer):
        if not self._can_manage():
            changed = set(self.request.data.keys()) - self.ASSIGNEE_WRITABLE
            if changed:
                raise PermissionDenied(
                    "Only the status of an allocation assigned to you can be changed.",
                    code=self.MANAGE_PERMISSIONS[0],
                )
        note = (serializer.validated_data.pop("note", None) or "").strip()
        locked = TaskAllocation.objects.select_for_update().get(pk=serializer.instance.pk)
        previous_status = locked.status
        previous_assignee = locked.assignee_id
        previous_user = locked.assignee
        allocation = super().perform_update(serializer)

        if allocation.status != previous_status:
            self._append_audit(
                allocation,
                "status",
                f"{self.request.user.name} moved this to {allocation.status}",
                note,
            )
            note = None
        if allocation.assignee_id != previous_assignee:
            name = allocation.assignee.name if allocation.assignee_id else "nobody"
            self._append_audit(
                allocation,
                "reassigned",
                f"{self.request.user.name} reassigned this to {name}",
                note,
                previous=previous_user,
                new=allocation.assignee,
            )
        return allocation

    @action(detail=False, methods=["post"])
    def assign(self, request):
        """``POST /crm/task-allocations/assign/`` -- the AssignTaskModal."""
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        self.perform_create(serializer)
        return Response(serializer.data, status=status.HTTP_201_CREATED)


class TeamRosterView(APIView):
    """``GET /crm/team-roster/`` -- replaces the hardcoded ``CRM_TEAM_MEMBERS``."""

    permission_classes = [HasModulePermission]
    # Staff/employee roster is needed for Lead Owner, Deals, and Tasks even on Starter.
    required_feature = None
    # Any CRM/PMS user who can view/create leads, deals, tasks, or projects may list assignees.
    required_permissions = [
        ("view_lead", "create_lead", "manage_deals", "view_task", "view_pms", "view_user_locations", "edit_user_locations", "manage_user_allocations", "view_staff")
    ]

    def get(self, request):
        return Response({"roster": services.team_roster(request.client_id)})


# ---------------------------------------------------------------------------
# Round-robin calling pools and the calling report (upgrade spec section 3)
# ---------------------------------------------------------------------------
class CallingPoolViewSet(TenantModelViewSet):
    """``/crm/calling-pools/`` -- calling teams, their members and rotation."""

    required_feature = "calling_pools"
    queryset = CallingPoolConfig.objects.select_related("manager", "last_member").prefetch_related(
        "members__user"
    )
    serializer_class = CallingPoolSerializer
    audit_entity_type = "CrmCallingPool"
    audit_label_field = "name"
    search_fields = ["name", "description"]
    ordering = ["sort_order", "name"]
    permission_map = {"read": [POOL_READ_PERMISSIONS], "write": [POOL_WRITE_PERMISSIONS]}

    @transaction.atomic
    def perform_update(self, serializer):
        # Editing a pool waits for any allocation in flight on it.
        CallingPoolConfig.objects.select_for_update().filter(pk=serializer.instance.pk).first()
        return super().perform_update(serializer)

    @action(detail=False, methods=["get"], url_path="task-types")
    def task_types(self, request):
        """What a pool can take: new leads, each Tasks Master entry, and the
        roles tasks are generated for."""
        masters = MasterTask.objects.filter(
            client_id=request.client_id, deleted_at__isnull=True
        ).order_by("sort_order", "title")
        roles = set(
            StageTask.objects.filter(client_id=request.client_id, deleted_at__isnull=True)
            .exclude(assignee_role__isnull=True).exclude(assignee_role="")
            .values_list("assignee_role", flat=True)
        ) | set(
            masters.exclude(role__isnull=True).exclude(role="").values_list("role", flat=True)
        ) | {fallback["role"] for fallback in services.NEXT_ACTION_FALLBACKS.values()}
        return Response(
            {
                "types": [{"key": "lead", "label": "New leads (lead owner)"}]
                + [
                    {"key": str(m.id), "label": m.title, "role": m.role, "isActive": m.is_active}
                    for m in masters
                ],
                "roles": sorted(roles),
            }
        )


def calling_task_q(client_id, pools):
    """The CRM tasks a set of calling pools takes: allocated through a pool,
    or of a pool's task types / roles. Shared by the calling report and the
    dashboard KPIs, so the two always count the same tasks."""
    pools = list(pools)
    type_ids = {str(t) for p in pools for t in (p.task_types or []) if str(t) != "lead"}
    roles = {str(r) for p in pools for r in (p.task_roles or [])}
    calling = Q(
        pk__in=TaskAllocationAudit.objects.filter(
            client_id=client_id, pool__in=pools, task__isnull=False
        ).values("task_id")
    )
    if type_ids:
        calling |= Q(stage_task__master_task_id__in=type_ids)
    if roles:
        calling |= Q(assignee_role__in=roles)
    return calling


class CallingReportView(APIView):
    """``GET /crm/calling-report/`` -- employee-wise allocated, completed,
    pending and overdue calling tasks.

    Calling tasks are the ones a calling pool takes (its task types and roles,
    or allocated through it); ``scope=all`` counts every CRM task instead.
    Filters: ``date_from`` / ``date_to`` (task created), ``poolId``,
    ``userId``, ``scope``. ``?export=xlsx`` returns the same rows as .xlsx.
    """

    permission_classes = [HasModulePermission]
    required_feature = "calling_pools"
    required_permissions = [CALLING_REPORT_PERMISSIONS]

    def get(self, request):
        from apps.accounts.models import User

        import uuid

        client_id = request.client_id
        params = request.query_params
        for key in ("poolId", "userId"):
            if params.get(key):
                try:
                    uuid.UUID(str(params[key]))
                except ValueError:
                    raise ValidationFailed(f"Unknown {key}.", field_errors={key: ["Unknown id."]})
        today = timezone.localdate()
        tasks = Task.objects.filter(client_id=client_id, deleted_at__isnull=True).exclude(
            status="Cancelled"
        )
        if params.get("date_from"):
            tasks = tasks.filter(created_at__date__gte=params["date_from"])
        if params.get("date_to"):
            tasks = tasks.filter(created_at__date__lte=params["date_to"])
        if params.get("userId"):
            tasks = tasks.filter(assignee_id=params["userId"])

        pools = CallingPoolConfig.objects.filter(client_id=client_id, deleted_at__isnull=True)
        if params.get("poolId"):
            pools = pools.filter(pk=params["poolId"])
        scope = params.get("scope") or "pool"
        if scope != "all":
            tasks = tasks.filter(calling_task_q(client_id, pools))

        open_q = Q(status__in=allocation.OPEN_TASK_STATUSES)
        rows = (
            tasks.values("assignee_id")
            .annotate(
                allocated=Count("id"),
                completed=Count("id", filter=Q(status="Completed")),
                pending=Count("id", filter=open_q),
                overdue=Count("id", filter=open_q & Q(due_date__lt=today)),
            )
            .order_by()
        )
        names = {
            u.pk: u.name
            for u in User.objects.filter(
                client_id=client_id,
                is_superuser=False,
                deleted_at__isnull=True,
                pk__in=[r["assignee_id"] for r in rows if r["assignee_id"]],
            )
        }
        results = []
        for row in rows:
            allocated = row["allocated"]
            results.append(
                {
                    "userId": str(row["assignee_id"]) if row["assignee_id"] else None,
                    "employee": names.get(row["assignee_id"], "Unassigned") if row["assignee_id"] else "Unassigned",
                    "allocated": allocated,
                    "completed": row["completed"],
                    "pending": row["pending"],
                    "overdue": row["overdue"],
                    "completionRatePct": round(row["completed"] / allocated * 100, 1) if allocated else 0,
                }
            )
        results.sort(key=lambda r: (r["userId"] is None, -r["allocated"], r["employee"]))
        totals = {
            key: sum(r[key] for r in results) for key in ("allocated", "completed", "pending", "overdue")
        }
        if (params.get("export") or "").lower() == "xlsx":
            # The PMS reports' workbook helper: one sheet, same rows as the screen.
            from apps.core.xlsx import workbook_response

            return workbook_response("crm-calling-report.xlsx", [("Calling report", [
                ("Employee", "employee"), ("Allocated", "allocated"), ("Completed", "completed"),
                ("Pending", "pending"), ("Overdue", "overdue"), ("Completion %", "completionRatePct"),
            ], results)])
        return Response({**envelope(results), "totals": totals, "scope": scope})


# ---------------------------------------------------------------------------
# Deals, contracts, projects (api.md §9.4 - §9.6)
# ---------------------------------------------------------------------------
class DealViewSet(ApprovalActionsMixin, TenantModelViewSet):
    required_feature = "leads_deals"
    queryset = Deal.objects.select_related("party", "owner", "lead").prefetch_related(
        "contracts", "lead__products__item", "lead__quotations"
    )
    serializer_class = DealSerializer
    audit_entity_type = "CrmDeal"
    audit_label_field = "deal_number"
    status_field = "stage"
    search_fields = ["title", "deal_number", "party__name"]
    ordering = ["-created_at"]
    filter_map = {"ownerId": "owner_id", "customerId": "party_id", "stage": "stage"}
    default_date_field = "expected_close_date"
    # Read is scoped by ``get_queryset``: owners and assignees see their deals.
    permission_map = {
        "read": [],
        "write": ["manage_deals"],
        "request_approval": ["manage_deals"],
        "approve": ["approve_deal"],
        "reject": ["approve_deal"],
    }

    def get_queryset(self):
        queryset = super().get_queryset()
        if access.sees_all(self.request.user):
            return queryset
        return queryset.filter(pk__in=access.deal_ids(self.request.user))

    def get_aggregates(self, queryset):
        return queryset.aggregate(
            total=Count("id"),
            pipelineValue=money_sum("value"),
            won=Count("id", filter=Q(stage="Won")),
            lost=Count("id", filter=Q(stage="Lost")),
            openValue=money_sum("value", filter=~Q(stage__in=["Won", "Lost"])),
        )

    def perform_create(self, serializer):
        serializer.validated_data["deal_number"] = allocate_number(
            self.get_client_id(), "DEAL"
        )
        if not self.request.data.get("stage"):
            serializer.validated_data["stage"] = "Draft"
        deal = super().perform_create(serializer)
        DealActivity.objects.create(
            deal=deal, type="created", description="Deal created", actor=self.request.user
        )
        return deal

    def perform_update(self, serializer):
        previous = serializer.instance.stage
        target = serializer.validated_data.get("stage", previous)
        if previous == "Lost" and target != "Lost" and not services.is_crm_admin(self.request.user):
            raise PermissionDenied("Only an admin can reopen a lost deal.")
        if previous == "Won" and target == "Lost":
            raise ValidationFailed("A won deal cannot be moved to Lost.")
        lead = serializer.validated_data.get("lead", serializer.instance.lead)
        if target != previous and lead is not None:
            # The lead follows its deal: a lost one is reopened by an admin only.
            services.check_reopen_allowed(
                self.request.user,
                lead.stage,
                services.lead_stage_after_deal_move(lead, target, previous),
            )
        deal = super().perform_update(serializer)
        if deal.stage != previous:
            is_closed_stage = deal.stage in ("Won", "Lost", "Declined") or DealStage.objects.filter(
                client_id=deal.client_id,
                name__iexact=deal.stage,
                deleted_at__isnull=True,
            ).filter(Q(is_won=True) | Q(is_lost=True)).exists()
            if is_closed_stage and deal.closed_at is None:
                deal.closed_at = timezone.now()
                deal.save(update_fields=["closed_at", "updated_at"])
            DealActivity.objects.create(
                deal=deal,
                type="stage_change",
                description=f"Stage moved from {previous} to {deal.stage}",
                actor=self.request.user,
            )
            # Lost / Won / reopened: the deal's lead follows.
            services.sync_lead_after_deal_move(deal, previous, user=self.request.user)
        return deal

    @action(detail=True, methods=["get", "post"])
    def activities(self, request, pk=None):
        deal = self.get_object()
        if request.method == "GET":
            return Response(
                envelope(DealActivitySerializer(deal.activities.all(), many=True).data)
            )
        serializer = DealActivitySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        row = serializer.save(deal=deal, actor=request.user)
        return Response(DealActivitySerializer(row).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["get", "post"])
    def tasks(self, request, pk=None):
        deal = self.get_object()
        if request.method == "GET":
            scope = access.task_scope(request.user)
            if scope is None:
                raise PermissionDenied(
                    "You don't have permission to view CRM tasks.", code=access.VIEW_OWN_TASKS
                )
            rows = access.filter_visible_tasks(
                deal.tasks.filter(deleted_at__isnull=True), request.user
            )
            return Response(envelope(TaskSerializer(rows, many=True).data))

        serializer = TaskSerializer(data=request.data, context=self.get_serializer_context())
        serializer.is_valid(raise_exception=True)
        task = serializer.save(
            client_id=request.client_id,
            deal=deal,
            task_number=allocate_number(request.client_id, "TSK"),
            created_by=request.user,
        )
        return Response(TaskSerializer(task).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], url_path="create-quotation")
    @transaction.atomic
    def create_quotation(self, request, pk=None):
        raise ValidationFailed("Sales module is not enabled in this CRM-only deployment.")

    @action(detail=True, methods=["post"], url_path="create-project")
    @transaction.atomic
    def create_project(self, request, pk=None):
        """``{ name, startDate, endDate, team, projectType, description, managerName }``."""
        deal = self.get_object()
        if deal.crm_project_id:
            raise Conflict("This deal already has a project.", code=Codes.ALREADY_DONE)
        if deal.stage != "Won":
            raise ValidationFailed(
                "Only a Won deal can create a project.",
                field_errors={"stage": ["Move the deal to Won first."]},
            )

        serializer = CrmProjectSerializer(
            data={"name": deal.title, "status": "Active", **request.data},
            context=self.get_serializer_context(),
        )
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        project = serializer.save(
            client_id=request.client_id,
            code=allocate_number(request.client_id, "CPRJ"),
            party=data.get("party") or deal.party,
            customer_name=data.get("customer_name") or deal.client_name,
            deal=deal,
            owner=data.get("owner") or deal.owner or request.user,
            value=data.get("value") if data.get("value") is not None else deal.value,
            created_by=request.user,
        )
        deal.crm_project = project
        deal.save(update_fields=["crm_project", "updated_at"])
        DealActivity.objects.create(
            deal=deal,
            type="project-created",
            description=f"Project {project.code} created from this deal",
            actor=request.user,
        )
        return Response(
            CrmProjectSerializer(project, context=self.get_serializer_context()).data,
            status=status.HTTP_201_CREATED,
        )

    @action(detail=False, methods=["get"])
    def pipeline(self, request):
        """``GET /crm/deals/pipeline/`` -- stage totals and conversion rates."""
        queryset = self.filter_queryset(self.get_queryset())
        rows = (
            queryset.values("stage")
            .annotate(count=Count("id"), value=money_sum("value"))
            .order_by("stage")
        )
        total = queryset.count() or 1
        won = queryset.filter(stage="Won").count()
        return Response(
            {
                "stages": [
                    {
                        "stage": row["stage"],
                        "count": row["count"],
                        "value": round2(row["value"]),
                        "sharePct": round(row["count"] / total * 100, 1),
                    }
                    for row in rows
                ],
                "conversionRatePct": round(won / total * 100, 1),
                "totalDeals": queryset.count(),
                "totalValue": round2(
                    queryset.aggregate(value=money_sum("value"))["value"]
                ),
            }
        )

    @action(detail=False, methods=["get"], url_path="won-revenue-attribution")
    def won_revenue_attribution(self, request):
        """Matrix of closed-won deals grouped by month, sales rep (owner), and lead source."""
        qs = (
            self.filter_queryset(self.get_queryset())
            .filter(stage="Won")
            .select_related("owner", "lead__source")
        )
        year = request.query_params.get("year")
        if year:
            try:
                qs = qs.filter(closed_at__year=int(year))
            except ValueError:
                pass

        by_rep = {}
        by_source = {}
        by_month = {}
        total_won_value = Decimal("0.00")
        deals_list = []

        for deal in qs:
            val = deal.value or Decimal("0.00")
            total_won_value += val
            dt = deal.closed_at or deal.created_at
            month_key = dt.strftime("%Y-%m") if dt else "Unknown"

            # Month
            if month_key not in by_month:
                by_month[month_key] = {"month": month_key, "count": 0, "value": Decimal("0.00")}
            by_month[month_key]["count"] += 1
            by_month[month_key]["value"] += val

            # Rep
            rep_name = deal.owner.name if deal.owner and deal.owner.name else (deal.owner.email if deal.owner else "Unassigned")
            if rep_name not in by_rep:
                by_rep[rep_name] = {"rep": rep_name, "count": 0, "value": Decimal("0.00")}
            by_rep[rep_name]["count"] += 1
            by_rep[rep_name]["value"] += val

            # Source
            # ``Lead.source`` is a Source row: group on its name (the model
            # itself is not JSON-serialisable and made this endpoint 500).
            lead_source = deal.lead.source if deal.lead else None
            source = (lead_source.name if lead_source and lead_source.name else None) \
                or deal.source_label or "Direct / Unspecified"
            if source not in by_source:
                by_source[source] = {"source": source, "count": 0, "value": Decimal("0.00")}
            by_source[source]["count"] += 1
            by_source[source]["value"] += val

            deals_list.append({
                "id": deal.id,
                "deal_number": deal.deal_number,
                "title": deal.title,
                "customer_name": deal.client_name,
                "rep": rep_name,
                "source": source,
                "month": month_key,
                "value": float(val),
                "closed_at": deal.closed_at,
            })

        sorted_months = sorted(by_month.values(), key=lambda x: x["month"])
        for m in sorted_months:
            m["value"] = round2(m["value"])
        sorted_reps = sorted(by_rep.values(), key=lambda x: x["value"], reverse=True)
        for r in sorted_reps:
            r["value"] = round2(r["value"])
        sorted_sources = sorted(by_source.values(), key=lambda x: x["value"], reverse=True)
        for s in sorted_sources:
            s["value"] = round2(s["value"])

        return Response({
            "total_won_count": len(deals_list),
            "total_won_value": round2(total_won_value),
            "by_month": sorted_months,
            "by_rep": sorted_reps,
            "by_source": sorted_sources,
            "deals": deals_list,
        })



class ContractTemplateViewSet(TenantModelViewSet):
    """Tenant-customizable contract templates."""

    required_feature = "contracts"
    queryset = ContractTemplate.objects.all()
    serializer_class = ContractTemplateSerializer
    audit_entity_type = "ContractTemplate"
    audit_label_field = "name"
    status_field = None
    search_fields = ["name", "contract_type", "description"]
    ordering = ["name"]
    permission_map = {"read": [], "write": ["manage_contracts"]}


class ContractViewSet(TenantModelViewSet):
    required_feature = "contracts"
    queryset = Contract.objects.select_related("party", "deal")
    serializer_class = ContractSerializer
    audit_entity_type = "CrmContract"
    audit_label_field = "contract_number"
    status_field = "status"
    default_date_field = "start_date"
    search_fields = ["contract_number", "title", "party__name"]
    ordering = ["-start_date"]
    filter_map = {"customerId": "party_id", "dealId": "deal_id"}
    # Read is scoped by ``get_queryset``: the contracts of deals the user sees.
    permission_map = {"read": [], "write": ["manage_contracts"]}

    def get_queryset(self):
        queryset = super().get_queryset()
        if access.sees_all(self.request.user):
            return queryset
        return queryset.filter(pk__in=access.contract_ids(self.request.user))

    def perform_create(self, serializer):
        data = serializer.validated_data
        deal = data.get("deal")
        party = data.get("party") or (deal.party if deal else None)
        if party is None:
            from apps.masters.models import Party

            candidate_name = (
                data.get("customer_name")
                or (deal.client_name if deal else "")
                or ((deal.lead.company or deal.lead.name) if deal and deal.lead_id else "")
                or ""
            ).strip()
            if candidate_name:
                party = (
                    Party.objects.filter(
                        client_id=self.request.client_id,
                        name__iexact=candidate_name,
                        deleted_at__isnull=True,
                    ).first()
                )
                if party is None:
                    lead = deal.lead if deal and deal.lead_id else None
                    party = Party.objects.create(
                        client_id=self.request.client_id,
                        code=allocate_number(self.get_client_id(), "CUST"),
                        type="Customer",
                        name=candidate_name,
                        phone=lead.phone if lead else None,
                        email=lead.email if lead else None,
                        owner_id=deal.owner_id if deal else self.request.user.id,
                        created_by=self.request.user,
                    )
                if deal is not None and deal.party_id is None:
                    deal.party = party
                    deal.save(update_fields=["party", "updated_at"])
        if party is None:
            raise ValidationFailed(
                "Link this deal to a customer before creating a contract.",
                field_errors={"customerId": ["The deal has no customer record."]},
            )
        data["party"] = party
        data.setdefault("customer_name", party.name)
        if not data.get("title"):
            kind = data.get("contract_type") or "Contract"
            data["title"] = f"{kind} - {data.get('customer_name') or party.name}"
        data["contract_number"] = allocate_number(
            self.get_client_id(), "CON", data.get("start_date")
        )
        contract = super().perform_create(serializer)
        if deal is not None:
            DealActivity.objects.create(
                deal=deal,
                type="contract",
                description=f"Contract {contract.contract_number} created for {contract.customer_name}.",
                actor=self.request.user,
            )
        return contract

    @action(detail=True, methods=["post"], url_path="renew")
    @transaction.atomic
    def renew(self, request, pk=None):
        """Atomically create a renewed contract, close the original, and log activity."""
        original = self.get_object()
        start_date = request.data.get("startDate") or request.data.get("start_date")
        end_date = request.data.get("endDate") or request.data.get("end_date")
        amount = request.data.get("amount", original.value)
        if not start_date or not end_date:
            raise ValidationFailed("New startDate and endDate are required.")

        payload = {
            "dealId": str(original.deal_id) if original.deal_id else None,
            "customerId": str(original.party_id) if original.party_id else None,
            "customer_name": original.customer_name,
            "contract_type": original.contract_type,
            "value": amount,
            "start_date": start_date,
            "end_date": end_date,
            "description": original.description,
            "terms": original.terms,
            "template_key": original.template_key,
            "status": "Active",
        }
        serializer = self.get_serializer(data=payload)
        serializer.is_valid(raise_exception=True)
        renewed = self.perform_create(serializer)

        original.status = "Closed"
        original.updated_by = request.user
        original.save(update_fields=["status", "updated_at", "updated_by"])

        if original.deal_id:
            DealActivity.objects.create(
                deal=original.deal,
                type="contract",
                description=f"Contract {original.contract_number} renewed as {renewed.contract_number}.",
                actor=request.user,
            )
        return Response(self.get_serializer(renewed).data, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=["get"])
    def templates(self, request):
        """``CONTRACT_TEMPLATES`` (api.md §9.5), served from the server."""
        return Response(
            envelope(
                [
                    {
                        "key": "supply",
                        "name": "Supply Agreement",
                        "description": "Recurring supply of fabricated goods.",
                    },
                    {
                        "key": "amc",
                        "name": "Annual Maintenance Contract",
                        "description": "Scheduled servicing and spares cover.",
                    },
                    {
                        "key": "installation",
                        "name": "Installation & Commissioning",
                        "description": "On-site erection and handover.",
                    },
                    {
                        "key": "nda",
                        "name": "Non-Disclosure Agreement",
                        "description": "Mutual confidentiality.",
                    },
                ]
            )
        )

    @action(detail=True, methods=["get"])
    def print(self, request, pk=None):
        from apps.core.printing import print_payload

        contract = self.get_object()
        return Response(
            print_payload(
                contract, self.get_serializer_class(), request=request, title="Contract"
            )
        )

    @action(detail=True, methods=["post"], url_path="send-for-signature")
    @transaction.atomic
    def send_for_signature(self, request, pk=None):
        contract = self.get_object()
        contract.status = "Pending"
        contract.save(update_fields=["status", "updated_at"])
        self.write_audit(
            "send_for_signature",
            contract,
            description=f"Contract {contract.contract_number} sent for e-signature.",
        )
        return Response(
            {
                "success": True,
                "message": f"Contract {contract.contract_number} sent for signature.",
                "data": self.get_serializer(contract).data,
            }
        )

    @action(detail=True, methods=["post"], url_path="capture-signature")
    @transaction.atomic
    def capture_signature(self, request, pk=None):
        contract = self.get_object()
        signatory_type = (request.data.get("signatory_type") or request.data.get("role") or "client").lower()
        signature_data = request.data.get("signature") or request.data.get("signature_data")
        signatory_name = (
            request.data.get("signed_by")
            or request.data.get("signatory_name")
            or request.data.get("signatoryName")
            or getattr(request.user, "name", None)
            or getattr(request.user, "username", "Signatory")
        )

        if not signature_data:
            raise ValidationFailed("Signature drawing or data URL is required.")

        now = timezone.now()
        update_fields = ["updated_at"]

        if signatory_type == "company":
            contract.company_signature = signature_data
            contract.company_signed_by = signatory_name
            contract.company_signed_at = now
            update_fields.extend(["company_signature", "company_signed_by", "company_signed_at"])
        else:
            contract.client_signature = signature_data
            contract.client_signed_by = signatory_name
            contract.client_signed_at = now
            update_fields.extend(["client_signature", "client_signed_by", "client_signed_at"])

        # If both sides have signed, mark contract active / signed
        if contract.client_signature and contract.company_signature:
            contract.status = "Active"
            contract.signed_at = now
            update_fields.extend(["status", "signed_at"])

        contract.save(update_fields=update_fields)
        self.write_audit(
            "sign",
            contract,
            description=f"Contract {contract.contract_number} signed by {signatory_type} ({signatory_name}).",
        )
        return Response(
            {
                "success": True,
                "message": f"Signature captured for {signatory_type} representative.",
                "data": self.get_serializer(contract).data,
            }
        )

    @action(detail=True, methods=["post"], url_path="workflow-status")
    @transaction.atomic
    def workflow_status(self, request, pk=None):
        contract = self.get_object()
        target_status = request.data.get("status")
        rejection_reason = (
            request.data.get("rejection_reason")
            or request.data.get("rejectionReason")
            or request.data.get("reason")
            or ""
        )

        if target_status not in ("Accepted", "Declined", "Pending", "Active", "Closed", "Cancelled"):
            raise ValidationFailed(
                "Status must be Accepted, Declined, Pending, Active, Closed, or Cancelled."
            )

        if target_status == "Declined" and not rejection_reason.strip():
            raise ValidationFailed("A rejection reason is required when declining a contract.")

        prev_status = contract.status
        contract.status = target_status
        update_fields = ["status", "updated_at"]

        # The reason belongs to a decline only; accepting never stores a stale one.
        if target_status == "Declined":
            contract.rejection_reason = rejection_reason.strip()
            update_fields.append("rejection_reason")

        if target_status == "Accepted":
            contract.signed_at = contract.signed_at or timezone.now()
            update_fields.append("signed_at")

        contract.save(update_fields=update_fields)
        self.write_audit(
            "status_change",
            contract,
            from_value=prev_status,
            to_value=target_status,
            description=f"Contract {contract.contract_number} changed from {prev_status} to {target_status}. Reason: {rejection_reason or 'N/A'}",
        )
        return Response(
            {
                "success": True,
                "message": f"Contract status updated to {target_status}.",
                "data": self.get_serializer(contract).data,
            }
        )

    @action(detail=True, methods=["post"], url_path="generate-pdf")
    @transaction.atomic
    def generate_pdf(self, request, pk=None):
        contract = self.get_object()
        contract.pdf_generated_at = timezone.now()
        contract.save(update_fields=["pdf_generated_at", "updated_at"])
        self.write_audit(
            "generate_pdf",
            contract,
            description=f"Generated branded PDF for contract {contract.contract_number}.",
        )
        return Response(
            {
                "success": True,
                "message": f"Branded PDF generated for contract {contract.contract_number}.",
                "contract_number": contract.contract_number,
                "generated_at": contract.pdf_generated_at.isoformat(),
                "download_url": f"/api/v1/crm/contracts/{contract.id}/print/",
            }
        )

    @action(detail=True, methods=["post"], url_path="send-email")
    def send_email(self, request, pk=None):
        """Email the contract to the customer.

        The dispatch is recorded only after the mail backend accepts the
        message; a delivery failure surfaces as a 502 with the reason instead
        of a false ``success``."""
        from django.core.exceptions import ValidationError as DjangoValidationError
        from django.core.validators import validate_email

        from apps.core.emails import send_contract_email
        from apps.core.exceptions import EvenmoreAPIError

        contract = self.get_object()
        recipient_email = (
            request.data.get("email")
            or (contract.party.email if contract.party_id else None)
            or ""
        ).strip()
        if not recipient_email:
            raise ValidationFailed(
                "Customer email is required for dispatch.",
                field_errors={"email": ["Enter the recipient's email address."]},
            )
        try:
            validate_email(recipient_email)
        except DjangoValidationError:
            raise ValidationFailed(
                "Enter a valid email address.",
                field_errors={"email": ["Enter a valid email address."]},
            )

        result = send_contract_email(
            contract,
            recipient_email,
            client=contract.client,
            request=request,
            message=request.data.get("message") or "",
        )
        if not result.get("success"):
            error = EvenmoreAPIError(
                f"Contract email could not be sent: {result.get('error') or 'mail server error'}",
                code="EMAIL_DELIVERY_FAILED",
                detail="Check the outgoing mail (SMTP) settings and try again.",
            )
            error.status_code = status.HTTP_502_BAD_GATEWAY
            raise error

        with transaction.atomic():
            contract.email_dispatched_at = timezone.now()
            contract.save(update_fields=["email_dispatched_at", "updated_at"])
            if contract.deal_id:
                DealActivity.objects.create(
                    deal_id=contract.deal_id,
                    type="contract",
                    description=f"Contract {contract.contract_number} emailed to {recipient_email}.",
                    actor=request.user,
                )
            self.write_audit(
                "email_dispatch",
                contract,
                description=f"Contract {contract.contract_number} emailed to {recipient_email}.",
            )
        return Response(
            {
                "success": True,
                "message": f"Contract emailed to {recipient_email}.",
                "dispatched_at": contract.email_dispatched_at.isoformat(),
                "data": self.get_serializer(contract).data,
            }
        )


class CrmProjectViewSet(TenantModelViewSet):
    required_feature = "projects"
    queryset = CrmProject.objects.select_related("party", "deal", "owner")
    serializer_class = CrmProjectSerializer
    audit_entity_type = "CrmProject"
    audit_label_field = "name"
    status_field = "status"
    search_fields = ["name", "code", "party__name", "customer_name"]
    ordering = ["-created_at"]
    # Read is scoped by ``get_queryset``: owners and the people on its deal.
    permission_map = {"read": [], "write": [("manage_crm_projects", "manage_deals")]}

    def get_queryset(self):
        queryset = super().get_queryset()
        if access.sees_all_projects(self.request.user):
            return queryset
        return queryset.filter(pk__in=access.project_ids(self.request.user))

    def perform_create(self, serializer):
        serializer.validated_data["code"] = allocate_number(self.get_client_id(), "CPRJ")
        deal = serializer.validated_data.get("deal")
        if deal is not None and deal.crm_project_id:
            raise Conflict("This deal already has a project.", code=Codes.ALREADY_DONE)
        project = super().perform_create(serializer)
        if deal is not None:
            deal.crm_project = project
            deal.save(update_fields=["crm_project", "updated_at"])
            DealActivity.objects.create(
                deal=deal,
                type="project-created",
                description=f"Project {project.code} created from this deal",
                actor=self.request.user,
            )
        return project

    def perform_destroy(self, instance):
        # A soft-deleted project must not stay linked -- the deal can then start a new one.
        Deal.objects.filter(crm_project=instance).update(crm_project=None)
        return super().perform_destroy(instance)


# ---------------------------------------------------------------------------
# Configuration, allocation, tracking, forms (api.md §9.5 - §9.7)
# ---------------------------------------------------------------------------
class SourceViewSet(TenantModelViewSet):
    feature_map = {"create": "crm_setup", "update": "crm_setup", "partial_update": "crm_setup", "destroy": "crm_setup"}
    queryset = Source.objects.all()
    serializer_class = SourceSerializer
    audit_entity_type = "CrmSource"
    audit_label_field = "name"
    status_field = None
    ordering = ["name"]
    # Lookup data a lead or deal page renders; any employee assigned one reads it.
    permission_map = {"read": [], "write": ["manage_pipeline"]}


class IndustryViewSet(TenantModelViewSet):
    feature_map = {"create": "crm_setup", "update": "crm_setup", "partial_update": "crm_setup", "destroy": "crm_setup"}
    queryset = Industry.objects.all()
    serializer_class = IndustrySerializer
    audit_entity_type = "CrmIndustry"
    audit_label_field = "name"
    status_field = None
    ordering = ["name"]
    # Lookup data a lead or deal page renders; any employee assigned one reads it.
    permission_map = {"read": [], "write": ["manage_pipeline"]}


class LostReasonViewSet(TenantModelViewSet):
    feature_map = {"create": "crm_setup", "update": "crm_setup", "partial_update": "crm_setup", "destroy": "crm_setup"}
    queryset = LostReason.objects.all()
    serializer_class = LostReasonSerializer
    audit_entity_type = "CrmLostReason"
    audit_label_field = "name"
    status_field = None
    ordering = ["name"]
    # Lookup data a lead or deal page renders; any employee assigned one reads it.
    permission_map = {"read": [], "write": ["manage_pipeline"]}


class UserAllocationViewSet(TenantModelViewSet):
    required_feature = "team_allocations"
    queryset = UserAllocation.objects.select_related("user", "industry")
    serializer_class = UserAllocationSerializer
    audit_entity_type = "CrmUserAllocation"
    status_field = None
    ordering = ["user__name"]
    permission_map = {"read": [("view_task", "manage_user_allocations")], "write": [("manage_user_allocations", "manage_task_allocation")]}


class UserLocationViewSet(ReadOnlyTenantViewSet):
    """Field-user location tracking (api.md §9.6)."""

    required_feature = "user_locations"
    queryset = UserLocation.objects.select_related("user")
    serializer_class = UserLocationSerializer
    filter_soft_deleted = False
    status_field = None
    filter_map = {"userId": "user_id"}
    ordering = ["-recorded_at"]
    permission_map = {"read": [("view_user_locations", "edit_user_locations", "manage_user_allocations", "view_staff", "menu_crm")]}

    @staticmethod
    def tracks_team(user):
        """Who sees the whole team's locations and historical dates."""
        return bool(
            getattr(user, "is_superuser", False)
            or access.is_admin(user)
            or has_permission(
                user,
                ("view_user_locations", "edit_user_locations", "manage_user_allocations"),
            )
        )

    @staticmethod
    def can_edit_locations(user):
        """Who can edit/delete location records and record for others."""
        return bool(
            getattr(user, "is_superuser", False)
            or access.is_admin(user)
            or has_permission(user, ("edit_user_locations", "manage_user_allocations"))
        )

    @classmethod
    def is_view_only(cls, user):
        """Has view-all permission without edit permission."""
        return cls.tracks_team(user) and not cls.can_edit_locations(user)

    def get_queryset(self):
        queryset = super().get_queryset()
        if not self.tracks_team(self.request.user):
            queryset = queryset.filter(user=self.request.user)
        return queryset

    @staticmethod
    def _filter_by_date(queryset, target_date, offset_mins):
        from datetime import datetime, time, timedelta
        from datetime import timezone as dt_timezone

        if offset_mins is not None:
            start_utc = datetime.combine(target_date, time.min, tzinfo=dt_timezone.utc) + timedelta(minutes=offset_mins)
            end_utc = start_utc + timedelta(days=1)
            return queryset.filter(recorded_at__gte=start_utc, recorded_at__lt=end_utc)
        return queryset.filter(recorded_at__date=target_date)

    def filter_queryset(self, queryset):
        from datetime import datetime, timedelta
        from datetime import timezone as dt_timezone
        from django.utils.dateparse import parse_date

        queryset = super().filter_queryset(queryset)
        tz_offset = self.request.query_params.get("tzOffset")
        offset_mins = None
        if tz_offset is not None and tz_offset != "":
            try:
                offset_mins = int(tz_offset)
            except (TypeError, ValueError):
                raise ValidationFailed(
                    "Invalid tzOffset.",
                    field_errors={"tzOffset": ["Must be an integer number of minutes."]},
                )

        on_date = self.request.query_params.get("date")
        parsed_date = None
        if on_date:
            parsed_date = parse_date(on_date)
            if parsed_date is None:
                raise ValidationFailed(
                    "Invalid date format. Expected YYYY-MM-DD.",
                    field_errors={"date": ["Use YYYY-MM-DD format."]},
                )

        if not self.tracks_team(self.request.user):
            if offset_mins is not None:
                user_today = (datetime.now(dt_timezone.utc) - timedelta(minutes=offset_mins)).date()
            else:
                user_today = timezone.localdate()
            if parsed_date is not None and parsed_date != user_today:
                raise PermissionDenied(
                    "Employees can only view current day location data.",
                    code="view_user_locations",
                )
            return self._filter_by_date(queryset, user_today, offset_mins)

        if parsed_date is not None:
            queryset = self._filter_by_date(queryset, parsed_date, offset_mins)
        return queryset

    def create(self, request):
        """Mobile ping ``{ userId, lat, lng, accuracy, recordedAt }``."""
        from decimal import Decimal, InvalidOperation
        from django.utils.dateparse import parse_datetime

        raw_lat = request.data.get("lat")
        if raw_lat is None:
            raw_lat = request.data.get("latitude")
        raw_lng = request.data.get("lng")
        if raw_lng is None:
            raw_lng = request.data.get("longitude")
        if raw_lat is None or raw_lng is None or raw_lat == "" or raw_lng == "":
            raise ValidationFailed(
                "Latitude and longitude are required.",
                field_errors={"lat": ["Provide both lat and lng."]},
            )
        try:
            lat = Decimal(str(raw_lat)).quantize(Decimal("0.000001"))
            lng = Decimal(str(raw_lng)).quantize(Decimal("0.000001"))
        except (InvalidOperation, TypeError, ValueError):
            raise ValidationFailed(
                "Latitude and longitude must be valid numbers.",
                field_errors={"lat": ["Provide numeric lat and lng."]},
            )
        if lat < Decimal("-90") or lat > Decimal("90") or lng < Decimal("-180") or lng > Decimal("180"):
            raise ValidationFailed(
                "Coordinates out of range.",
                field_errors={"lat": ["lat must be in [-90, 90] and lng in [-180, 180]."]},
            )

        raw_acc = request.data.get("accuracy")
        accuracy = None
        if raw_acc is not None and raw_acc != "":
            try:
                accuracy = Decimal(str(raw_acc)).quantize(Decimal("0.01"))
            except (InvalidOperation, TypeError, ValueError):
                raise ValidationFailed(
                    "Accuracy must be a valid number.",
                    field_errors={"accuracy": ["Provide a numeric accuracy."]},
                )
            if accuracy < 0 or accuracy > Decimal("9999999.99"):
                raise ValidationFailed(
                    "Accuracy out of range.",
                    field_errors={"accuracy": ["Accuracy must be between 0 and 9999999.99."]},
                )

        raw_recorded_at = request.data.get("recordedAt")
        if raw_recorded_at:
            recorded_at = parse_datetime(str(raw_recorded_at))
            if recorded_at is None:
                raise ValidationFailed(
                    "Invalid recordedAt timestamp.",
                    field_errors={"recordedAt": ["Use ISO-8601 datetime format."]},
                )
            if timezone.is_naive(recorded_at):
                recorded_at = timezone.make_aware(recorded_at, timezone.get_current_timezone())
        else:
            recorded_at = timezone.now()

        if self.is_view_only(request.user):
            raise PermissionDenied(
                "You have view-only permission for user locations.",
                code="edit_user_locations",
            )

        user_id = request.data.get("userId") or request.user.id
        if str(user_id) != str(request.user.id):
            # Recording someone else's position is a manager's action, and the
            # person must belong to this tenant.
            if not self.can_edit_locations(request.user):
                raise PermissionDenied(
                    "You can only share your own location.", code="edit_user_locations"
                )
            from apps.accounts.models import User

            if not User.objects.filter(
                pk=user_id, client_id=request.client_id, deleted_at__isnull=True
            ).exists():
                raise ValidationFailed(
                    "Unknown user.", field_errors={"userId": ["Not a user in this workspace."]}
                )
        row = UserLocation.objects.create(
            client_id=request.client_id,
            user_id=user_id,
            latitude=lat,
            longitude=lng,
            accuracy=accuracy,
            recorded_at=recorded_at,
        )
        return Response(
            UserLocationSerializer(row).data, status=status.HTTP_201_CREATED
        )

    def destroy(self, request, *args, **kwargs):
        if not self.can_edit_locations(request.user):
            raise PermissionDenied(
                "You do not have permission to delete location records.",
                code="edit_user_locations",
            )
        instance = self.get_object()
        instance.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class FormViewSet(TenantModelViewSet):
    # Lead Task Forms were removed; their rows stay in the table but the API
    # no longer serves or creates them.
    required_feature = "public_forms"
    queryset = Form.objects.exclude(kind="task")
    serializer_class = FormSerializer
    audit_entity_type = "CrmForm"
    audit_label_field = "name"
    status_field = None
    search_fields = ["name", "slug"]
    ordering = ["name"]
    filter_map = {"kind": "kind", "isPublished": "is_published", "isActive": "is_active"}
    # Lookup data a lead or deal page renders; any employee assigned one reads it.
    permission_map = {"read": [], "write": [("manage_lead_forms", "manage_pipeline")]}

    @action(detail=False, methods=["get"], url_path="field-library")
    def field_library(self, request):
        """``FIELD_LIBRARY`` field types (api.md §9.7)."""
        return Response(
            envelope(
                [
                    {"type": "text", "label": "Single line text"},
                    {"type": "textarea", "label": "Paragraph"},
                    {"type": "number", "label": "Number"},
                    {"type": "email", "label": "Email"},
                    {"type": "phone", "label": "Phone"},
                    {"type": "date", "label": "Date"},
                    {"type": "select", "label": "Dropdown"},
                    {"type": "multiselect", "label": "Multi-select"},
                    {"type": "radio", "label": "Radio group"},
                    {"type": "checkbox", "label": "Checkbox"},
                    {"type": "file", "label": "File upload"},
                    {"type": "currency", "label": "Currency"},
                    {"type": "heading", "label": "Section heading"},
                ]
            )
        )

    @action(detail=True, methods=["post"])
    def publish(self, request, pk=None):
        """Produce a public capture URL (api.md §9.7)."""
        from django.utils.text import slugify

        form = self.get_object()
        if not form.slug:
            base = slugify(form.name)[:100] or "form"
            slug, suffix = base, 1
            while Form.objects.filter(
                client_id=request.client_id, slug=slug, deleted_at__isnull=True
            ).exclude(pk=form.pk).exists():
                suffix += 1
                slug = f"{base}-{suffix}"
            form.slug = slug

        form.is_published = True
        form.published_at = timezone.now()
        form.save(update_fields=["slug", "is_published", "published_at", "updated_at"])
        return Response(
            {
                "id": str(form.id),
                "slug": form.slug,
                "url": f"/public/forms/{form.id}/",
                "publishedAt": form.published_at,
            }
        )


class CrmSetupView(APIView):
    """``GET/PUT /crm/setup/`` -- stages, sources, industries, lost reasons."""

    permission_classes = [HasModulePermission]
    feature_map = {"write": "crm_setup"}
    permission_map = {"read": ["view_lead"], "write": ["manage_pipeline"]}

    def get(self, request):
        client_id = request.client_id
        return Response(
            {
                "stages": StageSerializer(
                    Stage.objects.filter(client_id=client_id, deleted_at__isnull=True)
                    .annotate(lead_count=Count("leads", filter=Q(leads__deleted_at__isnull=True)))
                    .order_by("sequence"),
                    many=True,
                ).data,
                "dealStages": DealStageSerializer(
                    DealStage.objects.filter(
                        client_id=client_id, deleted_at__isnull=True
                    ).order_by("sequence"),
                    many=True,
                ).data,
                "sources": SourceSerializer(
                    Source.objects.filter(client_id=client_id, deleted_at__isnull=True),
                    many=True,
                ).data,
                "industries": IndustrySerializer(
                    Industry.objects.filter(client_id=client_id, deleted_at__isnull=True),
                    many=True,
                ).data,
                "lostReasons": LostReasonSerializer(
                    LostReason.objects.filter(client_id=client_id, deleted_at__isnull=True),
                    many=True,
                ).data,
            }
        )

    @transaction.atomic
    def put(self, request):
        client_id = request.client_id
        created = {}
        for key, model, serializer_class in (
            ("sources", Source, SourceSerializer),
            ("industries", Industry, IndustrySerializer),
            ("lostReasons", LostReason, LostReasonSerializer),
        ):
            names = request.data.get(key)
            if names is None:
                continue
            existing = set(
                model.objects.filter(
                    client_id=client_id, deleted_at__isnull=True
                ).values_list("name", flat=True)
            )
            new_rows = [
                model(client_id=client_id, name=name)
                for name in names
                if name and name not in existing
            ]
            model.objects.bulk_create(new_rows)
            created[key] = len(new_rows)
        return self.get(request)


class CrmDashboardView(APIView):
    """``GET /crm/dashboard/`` -- funnel, by-source, by-owner, recent."""

    permission_classes = [HasModulePermission]
    required_feature = "leads_deals"
    required_permissions = ["show_crm_dashboard"]

    def get(self, request):
        client_id = request.client_id
        leads = Lead.objects.filter(client_id=client_id, deleted_at__isnull=True)
        deals = Deal.objects.filter(client_id=client_id, deleted_at__isnull=True)
        if not access.sees_all(request.user):
            visible_leads = access.lead_ids(request.user)
            leads = leads.filter(pk__in=visible_leads)
            deals = deals.filter(pk__in=access.deal_ids(request.user, leads=visible_leads))

        funnel = (
            leads.values("stage__name", "stage__sequence")
            .annotate(count=Count("id"), value=money_sum("amount"))
            .order_by("stage__sequence")
        )
        by_source = (
            leads.values("source__name").annotate(count=Count("id")).order_by("-count")[:10]
        )
        by_owner = (
            leads.values("owner__name")
            .annotate(count=Count("id"), value=money_sum("amount"))
            .order_by("-count")[:10]
        )
        recent = leads.order_by("-created_at")[:10]
        services.annotate_lead_counters(client_id, list(recent))

        return Response(
            {
                "kpis": {
                    "totalLeads": leads.count(),
                    "openDeals": deals.exclude(stage__in=["Won", "Lost"]).count(),
                    "wonDeals": deals.filter(stage="Won").count(),
                    "pipelineValue": round2(
                        deals.exclude(stage__in=["Won", "Lost"]).aggregate(
                            value=money_sum("value")
                        )["value"]
                    ),
                    "openTasks": access.filter_visible_tasks(
                        Task.objects.filter(
                            client_id=client_id, deleted_at__isnull=True
                        ).exclude(status="Completed"),
                        request.user,
                    ).count(),
                },
                "funnel": [
                    {
                        "stage": row["stage__name"],
                        "count": row["count"],
                        "value": round2(row["value"]),
                    }
                    for row in funnel
                ],
                "bySource": [
                    {"source": row["source__name"] or "Unknown", "count": row["count"]}
                    for row in by_source
                ],
                "byOwner": [
                    {
                        "owner": row["owner__name"] or "Unassigned",
                        "count": row["count"],
                        "value": round2(row["value"]),
                    }
                    for row in by_owner
                ],
                "recentLeads": LeadSerializer(recent, many=True).data,
            }
        )


class CrmReportView(APIView):
    """``GET /crm/reports/{reportKey}/``."""

    permission_classes = [HasModulePermission]
    required_feature = "reports_export"
    required_permissions = ["view_lead"]

    def get(self, request, report_key):
        client_id = request.client_id
        date_from = request.query_params.get("date_from")
        date_to = request.query_params.get("date_to")

        leads = Lead.objects.filter(client_id=client_id, deleted_at__isnull=True)
        deals = Deal.objects.filter(client_id=client_id, deleted_at__isnull=True)
        if not access.sees_all(request.user):
            visible_leads = access.lead_ids(request.user)
            leads = leads.filter(pk__in=visible_leads)
            deals = deals.filter(pk__in=access.deal_ids(request.user, leads=visible_leads))
        if date_from:
            leads = leads.filter(created_on__gte=date_from)
            deals = deals.filter(created_at__gte=date_from)
        if date_to:
            leads = leads.filter(created_on__lte=date_to)
            deals = deals.filter(created_at__lte=date_to)

        if report_key == "crm-pipeline":
            rows = (
                deals.values("stage")
                .annotate(count=Count("id"), value=money_sum("value"))
                .order_by("stage")
            )
            return Response(
                envelope(
                    [
                        {
                            "stage": row["stage"],
                            "count": row["count"],
                            "value": round2(row["value"]),
                        }
                        for row in rows
                    ]
                )
            )

        if report_key == "crm-conversion":
            total = leads.count() or 1
            converted = leads.filter(converted_deal__isnull=False).count()
            won = deals.filter(stage="Won").count()
            return Response(
                {
                    "totalLeads": leads.count(),
                    "converted": converted,
                    "conversionRatePct": round(converted / total * 100, 1),
                    "wonDeals": won,
                    "winRatePct": round(won / (deals.count() or 1) * 100, 1),
                }
            )

        raise NotFound(f"Unknown report '{report_key}'.")


class ReminderView(APIView):
    """``GET /crm/reminders/`` -- the reminder centre feed."""

    permission_classes = [HasModulePermission]
    required_feature = "calendar_meetings"
    required_permissions = ["view_task"]

    def get(self, request):
        today = timezone.localdate()
        tasks = Task.objects.filter(
            client_id=request.client_id, deleted_at__isnull=True, assignee=request.user
        ).exclude(status="Completed").select_related("lead").order_by("due_date")

        overdue = [t for t in tasks if t.due_date and t.due_date < today]
        due_today = [t for t in tasks if t.due_date == today]
        upcoming = [t for t in tasks if t.due_date and t.due_date > today][:20]

        return Response(
            {
                "overdue": TaskSerializer(overdue, many=True).data,
                "dueToday": TaskSerializer(due_today, many=True).data,
                "upcoming": TaskSerializer(upcoming, many=True).data,
                "counts": {
                    "overdue": len(overdue),
                    "dueToday": len(due_today),
                    "upcoming": len(upcoming),
                },
            }
        )


class MeetingViewSet(TenantModelViewSet):
    required_feature = "calendar_meetings"
    queryset = Meeting.objects.select_related("organizer", "lead", "deal").prefetch_related(
        "attendees"
    )
    serializer_class = MeetingSerializer
    audit_entity_type = "CrmMeeting"
    audit_label_field = "title"
    status_field = "status"
    default_date_field = "start_at"
    search_fields = ["title", "description", "location", "lead__name", "deal__title"]
    ordering = ["start_at", "-created_at"]
    filter_map = {
        "leadId": "lead_id",
        "dealId": "deal_id",
        "organizerId": "organizer_id",
        "meetingType": "meeting_type",
    }
    permission_map = {
        "list": [("view_meetings", "view_task")],
        "retrieve": [("view_meetings", "view_task")],
        "create": [("manage_meetings", "create_task")],
        "update": [("manage_meetings", "edit_task")],
        "partial_update": [("manage_meetings", "edit_task")],
        "destroy": [("manage_meetings", "delete_task")],
    }

    def get_queryset(self):
        queryset = super().get_queryset()
        scope = access.task_scope(self.request.user)
        if scope is None:
            raise PermissionDenied(
                "You don't have permission to view CRM meetings.",
                code=access.VIEW_OWN_TASKS,
            )
        if scope == "own":
            queryset = queryset.filter(
                Q(organizer=self.request.user)
                | Q(attendees=self.request.user)
                | Q(created_by=self.request.user)
            ).distinct()
        return queryset

    def filter_queryset(self, queryset):
        queryset = super().filter_queryset(queryset)
        start = self.request.query_params.get("start")
        end = self.request.query_params.get("end")
        if start:
            queryset = queryset.filter(end_at__date__gte=start)
        if end:
            queryset = queryset.filter(start_at__date__lte=end)
        if self.request.query_params.get("mine") == "true":
            queryset = queryset.filter(
                Q(organizer=self.request.user) | Q(attendees=self.request.user)
            ).distinct()
        return queryset

    def perform_create(self, serializer):
        if serializer.validated_data.get("organizer") is None:
            serializer.validated_data["organizer"] = self.request.user
        return super().perform_create(serializer)


class CalendarFeedView(APIView):
    """``GET /crm/calendar/`` -- unified feed of Meetings, CRM Tasks and Task Allocations."""

    permission_classes = [HasModulePermission]
    required_feature = "calendar_meetings"
    required_permissions = []

    def get(self, request):
        scope = access.task_scope(request.user)
        if scope is None:
            raise PermissionDenied(
                "You don't have permission to view the CRM calendar.",
                code=access.VIEW_OWN_TASKS,
            )

        start = request.query_params.get("start")
        end = request.query_params.get("end")
        types_raw = request.query_params.get("types", "meeting,task,allocation")
        wanted_types = {t.strip().lower() for t in types_raw.split(",") if t.strip()}
        assignee_id = request.query_params.get("assigneeId")
        client_id = request.client_id

        events = []

        if "meeting" in wanted_types:
            meetings_qs = (
                Meeting.objects.filter(client_id=client_id, deleted_at__isnull=True)
                .select_related("organizer", "lead", "deal")
                .prefetch_related("attendees")
            )
            if scope == "own":
                meetings_qs = meetings_qs.filter(
                    Q(organizer=request.user)
                    | Q(attendees=request.user)
                    | Q(created_by=request.user)
                ).distinct()
            if start:
                meetings_qs = meetings_qs.filter(end_at__date__gte=start)
            if end:
                meetings_qs = meetings_qs.filter(start_at__date__lte=end)
            if assignee_id:
                meetings_qs = meetings_qs.filter(
                    Q(organizer_id=assignee_id) | Q(attendees__id=assignee_id)
                ).distinct()

            for m in meetings_qs.order_by("start_at"):
                events.append(
                    {
                        "id": f"meeting-{m.id}",
                        "recordId": str(m.id),
                        "kind": "meeting",
                        "title": m.title,
                        "description": m.description or "",
                        "start": m.start_at.isoformat(),
                        "end": m.end_at.isoformat(),
                        "allDay": False,
                        "status": m.status,
                        "meetingType": m.meeting_type,
                        "location": m.location or "",
                        "meetingLink": m.meeting_link or "",
                        "assigneeId": str(m.organizer_id) if m.organizer_id else None,
                        "assigneeName": m.organizer.name if m.organizer else None,
                        "attendeeIds": [str(u.id) for u in m.attendees.all()],
                        "attendeeNames": [u.name for u in m.attendees.all()],
                        "leadId": str(m.lead_id) if m.lead_id else None,
                        "leadName": m.lead.name if m.lead else None,
                        "dealId": str(m.deal_id) if m.deal_id else None,
                        "dealTitle": m.deal.title if m.deal else None,
                    }
                )

        if "task" in wanted_types:
            tasks_qs = Task.objects.filter(
                client_id=client_id,
                deleted_at__isnull=True,
                due_date__isnull=False,
            ).select_related("assignee", "lead", "deal")
            if scope == "own":
                tasks_qs = tasks_qs.filter(access.own_task_q(request.user))
            if start:
                tasks_qs = tasks_qs.filter(due_date__gte=start)
            if end:
                tasks_qs = tasks_qs.filter(due_date__lte=end)
            if assignee_id:
                tasks_qs = tasks_qs.filter(assignee_id=assignee_id)

            for t in tasks_qs.order_by("due_date", "created_at"):
                due_time = (t.extra or {}).get("dueTime") if isinstance(t.extra, dict) else None
                date_str = t.due_date.isoformat()
                events.append(
                    {
                        "id": f"task-{t.id}",
                        "recordId": str(t.id),
                        "kind": "task",
                        "title": t.title,
                        "description": t.description or "",
                        "start": f"{date_str}T{due_time}" if due_time else date_str,
                        "end": f"{date_str}T{due_time}" if due_time else date_str,
                        "dueDate": date_str,
                        "dueTime": due_time,
                        "allDay": not bool(due_time),
                        "status": t.status,
                        "priority": t.priority,
                        "source": t.source,
                        "taskNumber": t.task_number,
                        "assigneeId": str(t.assignee_id) if t.assignee_id else None,
                        "assigneeName": t.assignee.name if t.assignee else None,
                        "leadId": str(t.lead_id) if t.lead_id else None,
                        "leadName": t.lead.name if t.lead else None,
                        "dealId": str(t.deal_id) if t.deal_id else None,
                        "dealTitle": t.deal.title if t.deal else None,
                    }
                )

        if "allocation" in wanted_types:
            alloc_qs = TaskAllocation.objects.filter(
                client_id=client_id,
                deleted_at__isnull=True,
                deadline__isnull=False,
            ).select_related("assignee", "assigned_by")
            if scope == "own":
                alloc_qs = alloc_qs.filter(assignee=request.user)
            if start:
                alloc_qs = alloc_qs.filter(deadline__date__gte=start)
            if end:
                alloc_qs = alloc_qs.filter(deadline__date__lte=end)
            if assignee_id:
                alloc_qs = alloc_qs.filter(assignee_id=assignee_id)

            for a in alloc_qs.order_by("deadline"):
                events.append(
                    {
                        "id": f"allocation-{a.id}",
                        "recordId": str(a.id),
                        "kind": "allocation",
                        "title": a.title,
                        "description": a.description or "",
                        "start": a.deadline.isoformat(),
                        "end": a.deadline.isoformat(),
                        "allDay": False,
                        "status": a.status,
                        "priority": a.priority,
                        "department": a.department or "",
                        "assigneeId": str(a.assignee_id) if a.assignee_id else None,
                        "assigneeName": a.assignee.name if a.assignee else None,
                    }
                )

        events.sort(key=lambda e: e["start"])
        return Response({"events": events})


# ---------------------------------------------------------------------------
# Greeting Templates & Logs
# ---------------------------------------------------------------------------
class GreetingTemplateViewSet(TenantModelViewSet):
    """Dynamic greeting templates for customers and employees."""

    required_feature = "greeting_templates"
    queryset = GreetingTemplate.objects.all()
    serializer_class = GreetingTemplateSerializer
    audit_entity_type = "GreetingTemplate"
    audit_label_field = "name"
    status_field = None
    permission_map = {
        "read": [("view_greetings", "manage_greetings", "manage_pipeline")],
        "write": [("manage_greetings", "manage_pipeline")],
    }

    def get_queryset(self):
        qs = super().get_queryset()
        audience = self.request.query_params.get("audience")
        greeting_type = self.request.query_params.get("greetingType")
        if audience and audience != "all":
            qs = qs.filter(Q(audience=audience) | Q(audience="both"))
        if greeting_type and greeting_type != "all":
            qs = qs.filter(greeting_type=greeting_type)
        return qs

    def list(self, request, *args, **kwargs):
        if (
            request.client_id
            and not GreetingTemplate.objects.filter(
                client_id=request.client_id, deleted_at__isnull=True
            ).exists()
        ):
            greetings.seed_default_templates(request.client_id, user=request.user)
        return super().list(request, *args, **kwargs)

    def _maybe_dispatch_if_today(self, instance):
        today = timezone.localdate()
        if (
            instance.is_active
            and instance.trigger_mode == "auto_daily"
            and instance.greeting_type in ("festival", "custom")
            and instance.scheduled_date == today
        ):
            import logging
            import threading
            from django.db import close_old_connections

            client_id = instance.client_id
            template_id = instance.id

            def _run_bg():
                close_old_connections()
                try:
                    greetings.run_daily_greetings(
                        target_date=today,
                        client_id=client_id,
                        template_id=template_id,
                    )
                except Exception:
                    logging.getLogger(__name__).exception(
                        "Background greeting dispatch failed for template %s", template_id
                    )
                finally:
                    close_old_connections()

            transaction.on_commit(
                lambda: threading.Thread(
                    target=_run_bg,
                    name=f"greeting-dispatch-{template_id}",
                    daemon=True,
                ).start()
            )

    def perform_create(self, serializer):
        super().perform_create(serializer)
        self._maybe_dispatch_if_today(serializer.instance)

    def perform_update(self, serializer):
        super().perform_update(serializer)
        self._maybe_dispatch_if_today(serializer.instance)

    @action(detail=False, methods=["get"], url_path="recipients")
    def recipients(self, request):
        from apps.accounts.models import User
        from apps.masters.models import Party, PartyContact

        client_id = request.client_id
        employees = [
            {
                "id": str(u.id),
                "name": u.name,
                "email": u.email,
                "department": u.department or "",
            }
            for u in User.objects.filter(
                client_id=client_id,
                deleted_at__isnull=True,
                is_active=True,
                status="Active",
                is_superuser=False,
                party__isnull=True,
            ).order_by("name")
        ]
        customers = [
            {
                "id": str(p.id),
                "name": p.name,
                "email": p.email or "",
            }
            for p in Party.objects.filter(
                client_id=client_id,
                deleted_at__isnull=True,
                status="Active",
                type__in=["Customer", "Both"],
            ).order_by("name")
        ]
        members = [
            {
                "id": str(c.id),
                "name": c.name or c.party.name,
                "email": c.email or c.party.email or "",
                "partyId": str(c.party_id),
                "partyName": c.party.name,
                "role": c.role or "",
            }
            for c in PartyContact.objects.filter(
                client_id=client_id,
                deleted_at__isnull=True,
                party__deleted_at__isnull=True,
                party__status="Active",
                party__type__in=["Customer", "Both"],
            )
            .select_related("party")
            .order_by("name")
        ]
        return Response(
            {
                "employees": employees,
                "customers": customers,
                "members": members,
            }
        )

    @action(detail=False, methods=["post"], url_path="seed-defaults")
    def seed_defaults(self, request):
        created = greetings.seed_default_templates(request.client_id, user=request.user)
        return Response(
            {
                "createdCount": len(created),
                "templates": GreetingTemplateSerializer(created, many=True).data,
            }
        )

    @action(detail=False, methods=["get"], url_path="variables")
    def variables(self, request):
        return Response({"variables": greetings.AVAILABLE_VARIABLES})

    @action(detail=True, methods=["post"])
    def preview(self, request, pk=None):
        template = self.get_object()
        sample_ctx = {
            "name": request.data.get("name") or "Aarav Sharma",
            "company_name": greetings.get_company_name(request.client_id),
            "years": request.data.get("years") or "3",
            "department": request.data.get("department") or "Sales",
            "sender_name": request.user.name or greetings.get_company_name(request.client_id),
            "date": timezone.localdate().strftime("%d-%m-%Y"),
        }
        rendered = greetings.render_template_content(template, sample_ctx)
        return Response(rendered)

    @action(detail=True, methods=["post"], url_path="send-test")
    def send_test(self, request, pk=None):
        template = self.get_object()
        target_email = (request.data.get("email") or request.user.email or "").strip()
        log = greetings.send_greeting_to_recipient(
            template=template,
            client_id=request.client_id,
            recipient_type="user",
            recipient_id=request.user.id,
            recipient_name=request.user.name,
            recipient_email=target_email,
            user_obj=request.user,
            context={
                "name": request.user.name,
                "years": "3",
                "department": request.user.department or "Team",
                "sender_name": request.user.name,
            },
            actor=request.user,
        )
        return Response(GreetingLogSerializer(log).data)

    @action(detail=True, methods=["post"], url_path="send-now")
    def send_now(self, request, pk=None):
        from apps.accounts.models import User
        from apps.masters.models import Party, PartyContact

        template = self.get_object()
        client_id = request.client_id
        user_ids = request.data.get("userIds") or []
        contact_ids = request.data.get("partyContactIds") or []
        party_ids = request.data.get("partyIds") or []
        send_all_audience = bool(request.data.get("sendAllAudience"))

        logs = []
        if send_all_audience:
            if (
                template.recipient_scope == "selected"
                and not user_ids
                and not contact_ids
                and not party_ids
            ):
                if template.audience in ("employee", "both"):
                    user_ids = [uid for uid in (template.target_user_ids or []) if uid]
                if template.audience in ("customer", "both"):
                    contact_ids = [cid_val for cid_val in (template.target_contact_ids or []) if cid_val]
                    party_ids = [pid for pid in (template.target_party_ids or []) if pid]
            else:
                if template.audience in ("employee", "both"):
                    users_qs = User.objects.filter(
                        client_id=client_id,
                        deleted_at__isnull=True,
                        is_active=True,
                        status="Active",
                        is_superuser=False,
                        greeting_opt_out=False,
                        party__isnull=True,
                    )
                    user_ids = list(users_qs.values_list("id", flat=True))
                if template.audience in ("customer", "both"):
                    contacts_qs = PartyContact.objects.filter(
                        client_id=client_id,
                        deleted_at__isnull=True,
                        greeting_opt_out=False,
                        party__deleted_at__isnull=True,
                        party__status="Active",
                        party__type__in=["Customer", "Both"],
                    )
                    if template.channel == "email":
                        contacts_qs = contacts_qs.exclude(
                            Q(email__isnull=True) | Q(email=""),
                            Q(party__email__isnull=True) | Q(party__email=""),
                        )
                    contact_ids = list(contacts_qs.values_list("id", flat=True))

        if user_ids:
            for u in User.objects.filter(
                client_id=client_id, id__in=user_ids, deleted_at__isnull=True
            ):
                logs.append(
                    greetings.send_greeting_to_recipient(
                        template=template,
                        client_id=client_id,
                        recipient_type="user",
                        recipient_id=u.id,
                        recipient_name=u.name,
                        recipient_email=u.email,
                        user_obj=u,
                        context={
                            "name": u.name,
                            "department": u.department or "the team",
                            "sender_name": request.user.name,
                        },
                        occasion_year=timezone.localdate().year,
                        actor=request.user,
                    )
                )

        if contact_ids:
            for c in PartyContact.objects.filter(
                client_id=client_id, id__in=contact_ids, deleted_at__isnull=True
            ).select_related("party"):
                logs.append(
                    greetings.send_greeting_to_recipient(
                        template=template,
                        client_id=client_id,
                        recipient_type="party_contact",
                        recipient_id=c.id,
                        recipient_name=c.name or c.party.name,
                        recipient_email=c.email or c.party.email or "",
                        context={
                            "name": c.name or c.party.name,
                            "sender_name": request.user.name,
                        },
                        occasion_year=timezone.localdate().year,
                        actor=request.user,
                    )
                )

        if party_ids:
            for p in Party.objects.filter(
                client_id=client_id, id__in=party_ids, deleted_at__isnull=True
            ):
                logs.append(
                    greetings.send_greeting_to_recipient(
                        template=template,
                        client_id=client_id,
                        recipient_type="party",
                        recipient_id=p.id,
                        recipient_name=p.name,
                        recipient_email=p.email or "",
                        context={"name": p.name, "sender_name": request.user.name},
                        occasion_year=timezone.localdate().year,
                        actor=request.user,
                    )
                )

        sent_count = sum(1 for l in logs if l.status == "sent")
        failed_count = sum(1 for l in logs if l.status == "failed")
        return Response(
            {
                "total": len(logs),
                "sent": sent_count,
                "failed": failed_count,
                "logs": GreetingLogSerializer(logs[:50], many=True).data,
            }
        )


class GreetingLogViewSet(ReadOnlyTenantViewSet):
    """Read-only delivery history for greetings."""

    required_feature = "greeting_templates"
    queryset = GreetingLog.objects.select_related("template").all()
    serializer_class = GreetingLogSerializer
    permission_map = {
        "read": [("view_greetings", "manage_greetings", "manage_pipeline")],
        "write": [("manage_greetings", "manage_pipeline")],
    }


class UpcomingCelebrationsView(APIView):
    """``GET /crm/greetings/upcoming/`` -- upcoming employee & customer birthdays/anniversaries."""

    required_feature = "greeting_templates"
    permission_classes = [HasModulePermission]
    required_permissions = [("view_greetings", "manage_greetings", "manage_pipeline")]

    def get(self, request):
        from datetime import timedelta
        from apps.accounts.models import User
        from apps.masters.models import PartyContact

        client_id = request.client_id
        days = min(max(int(request.query_params.get("days", 14)), 1), 60)
        today = timezone.localdate()
        end_date = today + timedelta(days=days)
        window = {(today + timedelta(days=offset)).strftime("%m-%d"): offset for offset in range(days + 1)}

        relevant_years = {today.year, end_date.year}
        sent_person_keys = set()
        sent_template_keys = set()
        for log in GreetingLog.objects.filter(
            client_id=client_id,
            status="sent",
            occasion_year__in=relevant_years,
        ).select_related("template"):
            if log.template_id and log.occasion_year is not None:
                sent_template_keys.add((str(log.template_id), log.occasion_year))
                if log.recipient_id:
                    sent_person_keys.add(
                        (log.recipient_type, str(log.recipient_id), log.template.greeting_type, log.occasion_year)
                    )

        def _is_person_sent(recipient_type, obj_id, occasion, days_until):
            occ_year = (today + timedelta(days=days_until)).year
            return (recipient_type, str(obj_id), occasion, occ_year) in sent_person_keys

        items = []
        for u in User.objects.filter(
            client_id=client_id,
            deleted_at__isnull=True,
            is_active=True,
            status="Active",
            is_superuser=False,
            party__isnull=True,
        ):
            if u.date_of_birth:
                md = u.date_of_birth.strftime("%m-%d")
                if md in window:
                    items.append(
                        {
                            "id": str(u.id),
                            "recipientType": "user",
                            "audience": "employee",
                            "occasion": "birthday",
                            "name": u.name,
                            "email": u.email,
                            "department": u.department or "",
                            "date": u.date_of_birth.isoformat(),
                            "daysUntil": window[md],
                            "years": None,
                            "alreadySent": _is_person_sent("user", u.id, "birthday", window[md]),
                        }
                    )
            if u.joined_date and u.joined_date < today:
                md = u.joined_date.strftime("%m-%d")
                if md in window:
                    items.append(
                        {
                            "id": str(u.id),
                            "recipientType": "user",
                            "audience": "employee",
                            "occasion": "work_anniversary",
                            "name": u.name,
                            "email": u.email,
                            "department": u.department or "",
                            "date": u.joined_date.isoformat(),
                            "daysUntil": window[md],
                            "years": today.year - u.joined_date.year,
                            "alreadySent": _is_person_sent("user", u.id, "work_anniversary", window[md]),
                        }
                    )

        for c in PartyContact.objects.filter(
            client_id=client_id,
            deleted_at__isnull=True,
            party__deleted_at__isnull=True,
            party__status="Active",
            party__type__in=["Customer", "Both"],
        ).select_related("party"):
            email = c.email or c.party.email or ""
            if c.date_of_birth:
                md = c.date_of_birth.strftime("%m-%d")
                if md in window:
                    items.append(
                        {
                            "id": str(c.id),
                            "recipientType": "party_contact",
                            "audience": "customer",
                            "occasion": "birthday",
                            "name": c.name or c.party.name,
                            "partyName": c.party.name,
                            "email": email,
                            "date": c.date_of_birth.isoformat(),
                            "daysUntil": window[md],
                            "years": None,
                            "alreadySent": _is_person_sent("party_contact", c.id, "birthday", window[md]),
                        }
                    )
            if c.anniversary_date:
                md = c.anniversary_date.strftime("%m-%d")
                if md in window:
                    items.append(
                        {
                            "id": str(c.id),
                            "recipientType": "party_contact",
                            "audience": "customer",
                            "occasion": "wedding_anniversary",
                            "name": c.name or c.party.name,
                            "partyName": c.party.name,
                            "email": email,
                            "date": c.anniversary_date.isoformat(),
                            "daysUntil": window[md],
                            "years": today.year - c.anniversary_date.year,
                            "alreadySent": _is_person_sent("party_contact", c.id, "wedding_anniversary", window[md]),
                        }
                    )

        for tpl in GreetingTemplate.objects.filter(
            client_id=client_id,
            deleted_at__isnull=True,
            is_active=True,
            trigger_mode="auto_daily",
            greeting_type__in=["festival", "custom"],
            scheduled_date__gte=today,
            scheduled_date__lte=end_date,
        ):
            target_count = (
                len(tpl.target_user_ids or [])
                + len(tpl.target_party_ids or [])
                + len(tpl.target_contact_ids or [])
            )
            items.append(
                {
                    "id": str(tpl.id),
                    "recipientType": "template",
                    "audience": tpl.audience,
                    "occasion": tpl.greeting_type,
                    "name": tpl.name,
                    "email": "",
                    "date": tpl.scheduled_date.isoformat(),
                    "daysUntil": (tpl.scheduled_date - today).days,
                    "years": None,
                    "recipientScope": tpl.recipient_scope,
                    "targetCount": target_count,
                    "alreadySent": (str(tpl.id), tpl.scheduled_date.year) in sent_template_keys,
                }
            )

        items.sort(key=lambda row: (row["daysUntil"], row["name"]))
        return Response({"results": items})
