"""HRMS views: daily attendance, attendance reports, leave requests, types, and balances."""
from datetime import date, datetime, timedelta
from decimal import Decimal

from django.db import IntegrityError, transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import User
from apps.core.audit import snapshot
from apps.core.exceptions import Codes, NotFound, PermissionDenied, ValidationFailed
from apps.core.pagination import envelope
from apps.core.permissions import HasModulePermission, IsAuthenticatedInTenant, has_permission
from apps.core.viewsets import TenantModelViewSet

from .models import AttendanceBreak, AttendanceRecord, LeaveBalance, LeaveRequest, LeaveType
from .serializers import (
    AttendanceRecordSerializer,
    CheckInOutSerializer,
    LeaveActionSerializer,
    LeaveBalanceAdjustSerializer,
    LeaveBalanceSerializer,
    LeaveRequestSerializer,
    LeaveTypeSerializer,
)
from .services import (
    ensure_default_leave_types,
    ensure_user_leave_balances,
    get_or_create_balance,
    sync_balance_on_transition,
)


def _parse_iso_date(raw, field_name="date"):
    if not raw:
        return None
    try:
        return date.fromisoformat(str(raw).strip()[:10])
    except ValueError:
        raise ValidationFailed(
            f"Invalid {field_name}. Expected YYYY-MM-DD.",
            field_errors={field_name: ["Expected YYYY-MM-DD."]},
        )


def _can_view_team_attendance(user):
    return has_permission(user, "view_team_attendance") or has_permission(user, "view_attendance_report")


class AttendanceViewSet(TenantModelViewSet):
    required_feature = "hrms_attendance"
    queryset = AttendanceRecord.objects.select_related("user").prefetch_related("breaks").all()
    serializer_class = AttendanceRecordSerializer
    permission_classes = [IsAuthenticatedInTenant, HasModulePermission]
    permission_map = {
        "list": [("mark_attendance", "view_team_attendance", "view_attendance_report")],
        "retrieve": [("mark_attendance", "view_team_attendance", "view_attendance_report")],
        "create": ["view_team_attendance"],
        "update": ["view_team_attendance"],
        "partial_update": ["view_team_attendance"],
        "destroy": ["view_team_attendance"],
        "today": ["mark_attendance"],
        "check_in": ["mark_attendance"],
        "check_out": ["mark_attendance"],
        "break_in": ["mark_attendance"],
        "break_out": ["mark_attendance"],
        "report": [("view_attendance_report", "view_team_attendance")],
    }

    def get_queryset(self):
        qs = super().get_queryset()
        user = self.request.user
        if not _can_view_team_attendance(user):
            qs = qs.filter(user=user)

        params = self.request.query_params
        exact_date = _parse_iso_date(params.get("date"), "date")
        from_date = _parse_iso_date(params.get("fromDate") or params.get("from_date"), "fromDate")
        to_date = _parse_iso_date(params.get("toDate") or params.get("to_date"), "toDate")
        user_id = params.get("userId") or params.get("user_id")
        status_val = params.get("status")
        department = params.get("department")
        search = (params.get("search") or params.get("q") or "").strip()

        if exact_date:
            qs = qs.filter(date=exact_date)
        if from_date:
            qs = qs.filter(date__gte=from_date)
        if to_date:
            qs = qs.filter(date__lte=to_date)
        if user_id and _can_view_team_attendance(user):
            qs = qs.filter(user_id=user_id)
        if status_val:
            qs = qs.filter(status=status_val)
        if department:
            qs = qs.filter(user__department__iexact=department)
        if search:
            qs = qs.filter(
                Q(user__name__icontains=search)
                | Q(user__email__icontains=search)
                | Q(user__department__icontains=search)
            )
        return qs

    def get_aggregates(self, queryset):
        rows = list(queryset.values("status", "working_minutes"))
        present = sum(1 for r in rows if r["status"] == "Present")
        late = sum(1 for r in rows if r["status"] == "Late")
        half_day = sum(1 for r in rows if r["status"] == "Half Day")
        absent = sum(1 for r in rows if r["status"] == "Absent")
        on_leave = sum(1 for r in rows if r["status"] == "On Leave")
        total_hours = round(sum((r["working_minutes"] or 0) for r in rows) / 60.0, 2)
        return {
            "total": len(rows),
            "present": present,
            "late": late,
            "halfDay": half_day,
            "absent": absent,
            "onLeave": on_leave,
            "totalWorkingHours": total_hours,
        }

    @transaction.atomic
    def perform_create(self, serializer):
        user = serializer.validated_data.get("user") or self.request.user
        att_date = serializer.validated_data.get("date") or timezone.localdate()
        existing = AttendanceRecord.objects.filter(
            client_id=self.get_client_id(),
            user=user,
            date=att_date,
            deleted_at__isnull=True,
        ).first()
        if existing:
            raise self._duplicate_attendance_error()
        try:
            # Savepoint: a concurrent insert that wins the race trips the
            # partial unique constraint; surface it as the same clean 400.
            with transaction.atomic():
                instance = serializer.save(
                    client_id=self.get_client_id(),
                    user=user,
                    created_by=self.request.user,
                    updated_by=self.request.user,
                )
        except IntegrityError as exc:
            if "uq_hrms_attendance_user_date" in str(exc):
                raise self._duplicate_attendance_error()
            raise
        instance.recompute_minutes()
        instance.save(update_fields=["break_minutes", "working_minutes", "overtime_minutes", "updated_at"])
        self._created_instance = instance
        self._concurrency_instance = instance
        self.write_audit("create", instance, after=snapshot(instance))
        return instance

    @staticmethod
    def _duplicate_attendance_error():
        return ValidationFailed(
            "An attendance record already exists for this staff member on this date.",
            code=Codes.DUPLICATE,
            field_errors={"date": ["Attendance already recorded for this date."]},
        )

    def perform_update(self, serializer):
        instance = serializer.save(updated_by=self.request.user)
        instance.recompute_minutes()
        instance.save(update_fields=["break_minutes", "working_minutes", "overtime_minutes", "updated_at"])

    def _tenant_localdate(self):
        from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
        from apps.accounts.models import Client
        tz_name = (
            Client.objects.filter(pk=self.get_client_id())
            .values_list("timezone", flat=True)
            .first()
        )
        if tz_name:
            try:
                return timezone.now().astimezone(ZoneInfo(tz_name)).date()
            except (ZoneInfoNotFoundError, Exception):
                pass
        return timezone.localdate()

    @action(detail=False, methods=["get"], url_path="today")
    def today(self, request):
        today_date = self._tenant_localdate()
        record = AttendanceRecord.objects.filter(
            client_id=self.get_client_id(),
            user=request.user,
            date=today_date,
            deleted_at__isnull=True,
        ).select_related("user").prefetch_related("breaks").first()
        data = AttendanceRecordSerializer(record).data if record else None
        return Response({"date": today_date.isoformat(), "record": data})

    @action(detail=False, methods=["post"], url_path="check-in")
    def check_in(self, request):
        ser = CheckInOutSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        now = timezone.now()
        today_date = self._tenant_localdate()
        client_id = self.get_client_id()

        with transaction.atomic():
            record = AttendanceRecord.objects.filter(
                client_id=client_id,
                user=request.user,
                date=today_date,
                deleted_at__isnull=True,
            ).first()
            if record and record.check_in is not None:
                raise ValidationFailed(
                    "You have already checked in today.",
                    code="ALREADY_CHECKED_IN",
                )
            if record is None:
                record = AttendanceRecord(
                    client_id=client_id,
                    user=request.user,
                    date=today_date,
                    created_by=request.user,
                )
            record.check_in = now
            record.status = "Present"
            record.work_location = ser.validated_data.get("work_location") or "Office"
            record.shift = ser.validated_data.get("shift") or "General"
            if ser.validated_data.get("notes"):
                record.notes = ser.validated_data["notes"]
            record.updated_by = request.user
            record.save()

        return Response(AttendanceRecordSerializer(record).data, status=status.HTTP_200_OK)

    @action(detail=False, methods=["post"], url_path="check-out")
    def check_out(self, request):
        ser = CheckInOutSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        now = timezone.now()
        today_date = self._tenant_localdate()
        client_id = self.get_client_id()

        with transaction.atomic():
            record = AttendanceRecord.objects.filter(
                client_id=client_id,
                user=request.user,
                date=today_date,
                deleted_at__isnull=True,
            ).first()
            if record is None or record.check_in is None:
                raise ValidationFailed(
                    "Please check in before checking out.",
                    code="NOT_CHECKED_IN",
                )
            if record.check_out is not None:
                raise ValidationFailed(
                    "You have already checked out today.",
                    code="ALREADY_CHECKED_OUT",
                )
            if record.breaks.filter(break_out__isnull=True, deleted_at__isnull=True).exists():
                raise ValidationFailed(
                    "Please break out before punching out.",
                    code="ON_BREAK",
                )
            record.check_out = now
            if ser.validated_data.get("notes"):
                record.notes = (
                    f"{record.notes}\n{ser.validated_data['notes']}".strip()
                    if record.notes
                    else ser.validated_data["notes"]
                )
            record.recompute_minutes()
            if record.working_minutes < 240:
                record.status = "Half Day"
            record.updated_by = request.user
            record.save()

        return Response(AttendanceRecordSerializer(record).data, status=status.HTTP_200_OK)

    @action(detail=False, methods=["post"], url_path="break-in")
    def break_in(self, request):
        ser = CheckInOutSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        now = timezone.now()
        today_date = self._tenant_localdate()
        client_id = self.get_client_id()

        with transaction.atomic():
            record = AttendanceRecord.objects.filter(
                client_id=client_id,
                user=request.user,
                date=today_date,
                deleted_at__isnull=True,
            ).select_related("user").prefetch_related("breaks").first()
            if record is None or record.check_in is None:
                raise ValidationFailed(
                    "Please check in before starting a break.",
                    code="NOT_CHECKED_IN",
                )
            if record.check_out is not None:
                raise ValidationFailed(
                    "Cannot start a break after checking out.",
                    code="ALREADY_CHECKED_OUT",
                )
            if record.breaks.filter(break_out__isnull=True, deleted_at__isnull=True).exists():
                raise ValidationFailed(
                    "You are already on a break.",
                    code="ALREADY_ON_BREAK",
                )
            AttendanceBreak.objects.create(
                client_id=client_id,
                attendance=record,
                break_in=now,
                notes=ser.validated_data.get("notes") or None,
                created_by=request.user,
                updated_by=request.user,
            )
            record = AttendanceRecord.objects.select_related("user").prefetch_related("breaks").get(pk=record.pk)

        return Response(AttendanceRecordSerializer(record).data, status=status.HTTP_200_OK)

    @action(detail=False, methods=["post"], url_path="break-out")
    def break_out(self, request):
        ser = CheckInOutSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        now = timezone.now()
        today_date = self._tenant_localdate()
        client_id = self.get_client_id()

        with transaction.atomic():
            record = AttendanceRecord.objects.filter(
                client_id=client_id,
                user=request.user,
                date=today_date,
                deleted_at__isnull=True,
            ).select_related("user").prefetch_related("breaks").first()
            if record is None or record.check_in is None:
                raise ValidationFailed(
                    "Please check in first.",
                    code="NOT_CHECKED_IN",
                )
            if record.check_out is not None:
                raise ValidationFailed(
                    "You have already checked out today.",
                    code="ALREADY_CHECKED_OUT",
                )
            active_break = record.breaks.filter(
                break_out__isnull=True, deleted_at__isnull=True
            ).order_by("-break_in").first()
            if active_break is None:
                raise ValidationFailed(
                    "You are not currently on a break.",
                    code="NOT_ON_BREAK",
                )
            active_break.break_out = now
            if ser.validated_data.get("notes"):
                active_break.notes = (
                    f"{active_break.notes}\n{ser.validated_data['notes']}".strip()
                    if active_break.notes
                    else ser.validated_data["notes"]
                )
            active_break.updated_by = request.user
            active_break.save(update_fields=["break_out", "notes", "updated_by", "updated_at"])

            record.recompute_minutes()
            record.updated_by = request.user
            record.save(update_fields=["break_minutes", "working_minutes", "overtime_minutes", "updated_by", "updated_at"])
            record = AttendanceRecord.objects.select_related("user").prefetch_related("breaks").get(pk=record.pk)

        return Response(AttendanceRecordSerializer(record).data, status=status.HTTP_200_OK)

    @action(detail=False, methods=["get"], url_path="report")
    def report(self, request):
        client_id = self.get_client_id()
        today_date = self._tenant_localdate()
        from_date = _parse_iso_date(request.query_params.get("fromDate"), "fromDate") or today_date.replace(day=1)
        to_date = _parse_iso_date(request.query_params.get("toDate"), "toDate") or today_date
        if to_date < from_date:
            raise ValidationFailed("toDate cannot be before fromDate.")

        department = request.query_params.get("department")
        user_id = request.query_params.get("userId")
        search = (request.query_params.get("search") or "").strip()

        period_records_qs = AttendanceRecord.objects.filter(
            client_id=client_id,
            deleted_at__isnull=True,
            date__gte=from_date,
            date__lte=to_date,
        )
        recorded_user_ids = list(period_records_qs.values_list("user_id", flat=True).distinct())

        users_qs = (
            User.objects.filter(client_id=client_id, is_superuser=False, party__isnull=True)
            .exclude(role__code="CU")
            .filter(
                Q(deleted_at__isnull=True, status="Active")
                | Q(id__in=recorded_user_ids)
            )
            .distinct()
            .order_by("name")
        )
        if department:
            users_qs = users_qs.filter(department__iexact=department)
        if user_id:
            users_qs = users_qs.filter(id=user_id)
        if search:
            users_qs = users_qs.filter(Q(name__icontains=search) | Q(email__icontains=search))

        records = period_records_qs.filter(
            user__in=users_qs,
        ).values("user_id", "status", "working_minutes", "overtime_minutes")

        by_user = {}
        for rec in records:
            bucket = by_user.setdefault(
                rec["user_id"],
                {
                    "present": 0,
                    "late": 0,
                    "halfDay": 0,
                    "absent": 0,
                    "onLeave": 0,
                    "workingMinutes": 0,
                    "overtimeMinutes": 0,
                },
            )
            st = rec["status"]
            if st == "Present":
                bucket["present"] += 1
            elif st == "Late":
                bucket["late"] += 1
            elif st == "Half Day":
                bucket["halfDay"] += 1
            elif st == "Absent":
                bucket["absent"] += 1
            elif st == "On Leave":
                bucket["onLeave"] += 1
            bucket["workingMinutes"] += rec["working_minutes"] or 0
            bucket["overtimeMinutes"] += rec["overtime_minutes"] or 0

        total_period_days = (to_date - from_date).days + 1
        rows = []
        for u in users_qs:
            b = by_user.get(
                u.id,
                {
                    "present": 0,
                    "late": 0,
                    "halfDay": 0,
                    "absent": 0,
                    "onLeave": 0,
                    "workingMinutes": 0,
                    "overtimeMinutes": 0,
                },
            )
            attended_days = b["present"] + b["late"] + (b["halfDay"] * 0.5)
            logged_days = b["present"] + b["late"] + b["halfDay"] + b["absent"] + b["onLeave"]
            denom = logged_days if logged_days > 0 else total_period_days
            attendance_pct = round((attended_days / denom) * 100, 1) if denom > 0 else 0.0
            total_hours = round(b["workingMinutes"] / 60.0, 2)
            avg_hours = round(total_hours / max(1, b["present"] + b["late"] + b["halfDay"]), 2) if (b["present"] + b["late"] + b["halfDay"]) > 0 else 0.0
            rows.append(
                {
                    "userId": str(u.id),
                    "employeeName": u.name,
                    "employeeEmail": u.email,
                    "department": u.department or "",
                    "present": b["present"],
                    "late": b["late"],
                    "halfDay": b["halfDay"],
                    "absent": b["absent"],
                    "onLeave": b["onLeave"],
                    "loggedDays": logged_days,
                    "totalWorkingHours": total_hours,
                    "avgWorkingHours": avg_hours,
                    "overtimeHours": round(b["overtimeMinutes"] / 60.0, 2),
                    "attendancePercent": attendance_pct,
                }
            )

        aggregates = {
            "fromDate": from_date.isoformat(),
            "toDate": to_date.isoformat(),
            "staffCount": len(rows),
            "totalPresent": sum(r["present"] for r in rows),
            "totalLate": sum(r["late"] for r in rows),
            "totalHalfDay": sum(r["halfDay"] for r in rows),
            "totalAbsent": sum(r["absent"] for r in rows),
            "totalOnLeave": sum(r["onLeave"] for r in rows),
            "totalWorkingHours": round(sum(r["totalWorkingHours"] for r in rows), 2),
        }
        return Response(envelope(rows, aggregates=aggregates))


class LeaveTypeViewSet(TenantModelViewSet):
    required_feature = "hrms_leave"
    queryset = LeaveType.objects.all()
    serializer_class = LeaveTypeSerializer
    permission_classes = [IsAuthenticatedInTenant, HasModulePermission]
    permission_map = {
        "list": [("apply_leave", "approve_leave", "manage_leave_types")],
        "retrieve": [("apply_leave", "approve_leave", "manage_leave_types")],
        "create": ["manage_leave_types"],
        "update": ["manage_leave_types"],
        "partial_update": ["manage_leave_types"],
        "destroy": ["manage_leave_types"],
    }

    def list(self, request, *args, **kwargs):
        ensure_default_leave_types(self.get_client_id())
        return super().list(request, *args, **kwargs)


class LeaveBalanceView(APIView):
    permission_classes = [HasModulePermission]
    required_feature = "hrms_leave"
    permission_map = {"read": [("apply_leave", "approve_leave", "manage_leave_types")]}

    def get(self, request):
        if not (
            has_permission(request.user, "apply_leave")
            or has_permission(request.user, "approve_leave")
            or has_permission(request.user, "manage_leave_types")
        ):
            raise PermissionDenied("You do not have permission to view leave balances.", code="apply_leave")

        client_id = getattr(request, "client_id", None)
        year = int(request.query_params.get("year") or timezone.localdate().year)
        target_user_id = request.query_params.get("userId") or request.query_params.get("user_id")
        target_user = request.user
        if target_user_id and str(target_user_id) != str(request.user.id):
            if not (has_permission(request.user, "approve_leave") or has_permission(request.user, "manage_leave_types")):
                raise PermissionDenied("You can only view your own leave balances.", code="approve_leave")
            target_user = User.objects.filter(
                client_id=client_id, id=target_user_id, deleted_at__isnull=True
            ).first()
            if target_user is None:
                raise NotFound("Staff member not found.")

        balances = ensure_user_leave_balances(client_id, target_user, year)
        data = LeaveBalanceSerializer(balances, many=True).data
        return Response(envelope(data, aggregates={"year": year, "userId": str(target_user.id)}))


class LeaveBalanceAdjustView(APIView):
    permission_classes = [HasModulePermission]
    required_feature = "hrms_leave"
    required_permissions = ["manage_leave_types"]

    def post(self, request):
        if not has_permission(request.user, "manage_leave_types"):
            raise PermissionDenied("You do not have permission to adjust leave balances.", code="manage_leave_types")
        ser = LeaveBalanceAdjustSerializer(data=request.data, context={"request": request, "client_id": request.client_id})
        ser.is_valid(raise_exception=True)
        target_user = ser.validated_data["user_id"]
        leave_type = ser.validated_data["leave_type_id"]
        year = ser.validated_data["year"]

        balance = get_or_create_balance(request.client_id, target_user, leave_type, year)
        balance.allocated = ser.validated_data["allocated"]
        balance.carried_forward = ser.validated_data.get("carried_forward", Decimal("0.00"))
        balance.updated_by = request.user
        balance.save(update_fields=["allocated", "carried_forward", "updated_at", "updated_by"])
        return Response(LeaveBalanceSerializer(balance).data)


class LeaveRequestViewSet(TenantModelViewSet):
    required_feature = "hrms_leave"
    queryset = LeaveRequest.objects.select_related("user", "leave_type", "reviewed_by").all()
    serializer_class = LeaveRequestSerializer
    permission_classes = [IsAuthenticatedInTenant, HasModulePermission]
    permission_map = {
        "list": [("apply_leave", "approve_leave")],
        "retrieve": [("apply_leave", "approve_leave")],
        "create": ["apply_leave"],
        "update": ["apply_leave"],
        "partial_update": ["apply_leave"],
        "destroy": ["apply_leave"],
        "approve": ["approve_leave"],
        "reject": ["approve_leave"],
        "cancel": [("apply_leave", "approve_leave")],
    }

    def get_queryset(self):
        qs = super().get_queryset()
        user = self.request.user
        can_approve = has_permission(user, "approve_leave")
        scope = self.request.query_params.get("scope")
        if not can_approve or scope == "mine":
            qs = qs.filter(user=user)

        status_val = self.request.query_params.get("status")
        user_id = self.request.query_params.get("userId")
        if status_val:
            qs = qs.filter(status=status_val)
        if user_id and can_approve:
            qs = qs.filter(user_id=user_id)
        return qs

    def get_aggregates(self, queryset):
        rows = list(queryset.values("status", "days"))
        return {
            "total": len(rows),
            "pending": sum(1 for r in rows if r["status"] == "Pending"),
            "approved": sum(1 for r in rows if r["status"] == "Approved"),
            "rejected": sum(1 for r in rows if r["status"] == "Rejected"),
            "cancelled": sum(1 for r in rows if r["status"] == "Cancelled"),
        }

    def perform_create(self, serializer):
        client_id = self.get_client_id()
        target_user = serializer.validated_data.get("user") or self.request.user
        if target_user.id != self.request.user.id and not has_permission(self.request.user, "approve_leave"):
            target_user = self.request.user

        from_date = serializer.validated_data["from_date"]
        to_date = serializer.validated_data["to_date"]
        is_half_day = serializer.validated_data.get("is_half_day", False)
        if is_half_day:
            days = Decimal("0.50")
            to_date = from_date
        else:
            if to_date < from_date:
                raise ValidationFailed("End date cannot be earlier than start date.")
            max_days = Decimal(str((to_date - from_date).days + 1))
            provided_days = serializer.validated_data.get("days")
            if provided_days is None:
                days = max_days
            elif provided_days < Decimal("0.50") or provided_days > max_days:
                raise ValidationFailed(
                    f"Leave days must be between 0.50 and {max_days}.",
                    field_errors={"days": [f"Must be between 0.50 and {max_days}."]},
                )
            else:
                days = provided_days

        with transaction.atomic():
            instance = serializer.save(
                client_id=client_id,
                user=target_user,
                to_date=to_date,
                days=days,
                status="Pending",
                created_by=self.request.user,
                updated_by=self.request.user,
            )
            sync_balance_on_transition(instance, None, "Pending")

    def perform_update(self, serializer):
        instance = serializer.instance
        if instance.status != "Pending":
            raise ValidationFailed(f"Cannot edit a {instance.status.lower()} leave request.")

        new_user = serializer.validated_data.get("user", instance.user)
        if new_user.id != instance.user_id and not has_permission(self.request.user, "approve_leave"):
            raise PermissionDenied("Only leave approvers can reassign a leave request.")

        from_date = serializer.validated_data.get("from_date", instance.from_date)
        to_date = serializer.validated_data.get("to_date", instance.to_date)
        is_half_day = serializer.validated_data.get("is_half_day", instance.is_half_day)
        if is_half_day:
            days = Decimal("0.50")
            to_date = from_date
        else:
            if to_date < from_date:
                raise ValidationFailed("End date cannot be earlier than start date.")
            max_days = Decimal(str((to_date - from_date).days + 1))
            if "days" in serializer.validated_data:
                provided_days = serializer.validated_data["days"]
                if provided_days is None or provided_days < Decimal("0.50") or provided_days > max_days:
                    raise ValidationFailed(
                        f"Leave days must be between 0.50 and {max_days}.",
                        field_errors={"days": [f"Must be between 0.50 and {max_days}."]},
                    )
                days = provided_days
            else:
                days = max_days

        with transaction.atomic():
            sync_balance_on_transition(instance, "Pending", "Cancelled")
            updated = serializer.save(
                to_date=to_date,
                days=days,
                updated_by=self.request.user,
            )
            sync_balance_on_transition(updated, None, "Pending")

    def perform_destroy(self, instance):
        if instance.status != "Pending":
            raise ValidationFailed(f"Cannot delete a {instance.status.lower()} leave request.")
        with transaction.atomic():
            sync_balance_on_transition(instance, "Pending", "Cancelled")
            super().perform_destroy(instance)

    @action(detail=True, methods=["post"], url_path="approve")
    def approve(self, request, pk=None):
        ser = LeaveActionSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        with transaction.atomic():
            instance = self.get_object()
            if instance.status != "Pending":
                raise ValidationFailed(f"Cannot approve a {instance.status.lower()} leave request.")
            old_status = instance.status
            instance.status = "Approved"
            instance.reviewed_by = request.user
            instance.reviewed_at = timezone.now()
            if ser.validated_data.get("remark") is not None:
                instance.remark = ser.validated_data["remark"]
            instance.updated_by = request.user
            instance.save()
            sync_balance_on_transition(instance, old_status, "Approved")
        return Response(LeaveRequestSerializer(instance).data)

    @action(detail=True, methods=["post"], url_path="reject")
    def reject(self, request, pk=None):
        ser = LeaveActionSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        with transaction.atomic():
            instance = self.get_object()
            if instance.status != "Pending":
                raise ValidationFailed(f"Cannot reject a {instance.status.lower()} leave request.")
            old_status = instance.status
            instance.status = "Rejected"
            instance.reviewed_by = request.user
            instance.reviewed_at = timezone.now()
            if ser.validated_data.get("remark") is not None:
                instance.remark = ser.validated_data["remark"]
            instance.updated_by = request.user
            instance.save()
            sync_balance_on_transition(instance, old_status, "Rejected")
        return Response(LeaveRequestSerializer(instance).data)

    @action(detail=True, methods=["post"], url_path="cancel")
    def cancel(self, request, pk=None):
        ser = LeaveActionSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        with transaction.atomic():
            instance = self.get_object()
            if instance.user_id != request.user.id and not has_permission(request.user, "approve_leave"):
                raise PermissionDenied("You can only cancel your own leave requests.", code="approve_leave")
            if instance.status in ("Rejected", "Cancelled"):
                raise ValidationFailed(f"Leave request is already {instance.status.lower()}.")
            if (
                instance.status == "Approved"
                and instance.from_date <= timezone.localdate()
                and not has_permission(request.user, "approve_leave")
            ):
                raise ValidationFailed("Cannot cancel approved leave that has already started or been taken.")
            old_status = instance.status
            instance.status = "Cancelled"
            if ser.validated_data.get("remark") is not None:
                instance.remark = ser.validated_data["remark"]
            instance.updated_by = request.user
            instance.save()
            sync_balance_on_transition(instance, old_status, "Cancelled")
        return Response(LeaveRequestSerializer(instance).data)
