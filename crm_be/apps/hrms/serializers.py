"""Serializers for HRMS attendance and leave endpoints."""
from decimal import Decimal

from rest_framework import serializers

from apps.core.serializers import BaseModelSerializer, BaseSerializer, TenantPrimaryKeyRelatedField

from .models import AttendanceBreak, AttendanceRecord, LeaveBalance, LeaveRequest, LeaveType


class AttendanceBreakSerializer(BaseModelSerializer):
    duration_minutes = serializers.SerializerMethodField()

    class Meta:
        model = AttendanceBreak
        fields = [
            "id",
            "break_in",
            "break_out",
            "duration_minutes",
            "notes",
        ]
        read_only_fields = ["id"]

    def get_duration_minutes(self, obj):
        if obj.break_in and obj.break_out and obj.break_out >= obj.break_in:
            return max(0, int((obj.break_out - obj.break_in).total_seconds() // 60))
        return 0


class AttendanceRecordSerializer(BaseModelSerializer):
    user_id = TenantPrimaryKeyRelatedField(
        model="accounts.User", source="user", required=False
    )
    employee_name = serializers.CharField(source="user.name", read_only=True)
    employee_email = serializers.EmailField(source="user.email", read_only=True)
    department = serializers.CharField(source="user.department", read_only=True)
    working_hours = serializers.SerializerMethodField()
    break_hours = serializers.SerializerMethodField()
    overtime_hours = serializers.SerializerMethodField()
    is_on_break = serializers.SerializerMethodField()
    breaks = serializers.SerializerMethodField()

    class Meta:
        model = AttendanceRecord
        fields = [
            "id",
            "user_id",
            "employee_name",
            "employee_email",
            "department",
            "date",
            "check_in",
            "check_out",
            "status",
            "work_location",
            "shift",
            "working_minutes",
            "working_hours",
            "break_minutes",
            "break_hours",
            "is_on_break",
            "breaks",
            "late_minutes",
            "overtime_minutes",
            "overtime_hours",
            "notes",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "working_minutes",
            "break_minutes",
            "overtime_minutes",
            "created_at",
            "updated_at",
        ]

    def validate(self, attrs):
        attrs = super().validate(attrs)
        instance = getattr(self, "instance", None)
        check_in = attrs["check_in"] if "check_in" in attrs else getattr(instance, "check_in", None)
        check_out = attrs["check_out"] if "check_out" in attrs else getattr(instance, "check_out", None)
        if check_in and check_out and check_out < check_in:
            raise serializers.ValidationError(
                {"check_out": ["Check-out time cannot be earlier than check-in time."]}
            )
        return attrs

    def get_working_hours(self, obj):
        return round((obj.working_minutes or 0) / 60.0, 2)

    def get_break_hours(self, obj):
        return round((obj.break_minutes or 0) / 60.0, 2)

    def get_overtime_hours(self, obj):
        return round((obj.overtime_minutes or 0) / 60.0, 2)

    def _active_breaks(self, obj):
        # Use prefetched breaks when available, filtering out soft-deleted rows.
        return [b for b in obj.breaks.all() if b.deleted_at is None]

    def get_is_on_break(self, obj):
        return any(b.break_out is None for b in self._active_breaks(obj))

    def get_breaks(self, obj):
        return AttendanceBreakSerializer(self._active_breaks(obj), many=True).data


class CheckInOutSerializer(BaseSerializer):
    work_location = serializers.CharField(required=False, allow_blank=True, default="Office")
    notes = serializers.CharField(required=False, allow_blank=True, allow_null=True)
    shift = serializers.CharField(required=False, allow_blank=True, default="General")


class LeaveTypeSerializer(BaseModelSerializer):
    class Meta:
        model = LeaveType
        fields = [
            "id",
            "name",
            "code",
            "annual_quota",
            "is_paid",
            "requires_approval",
            "carry_forward",
            "max_carry_forward",
            "color",
            "description",
            "is_active",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["id", "created_at", "updated_at"]

    def validate_code(self, value):
        return str(value or "").strip().upper()


class LeaveBalanceSerializer(BaseModelSerializer):
    user_id = serializers.UUIDField(source="user.id", read_only=True)
    employee_name = serializers.CharField(source="user.name", read_only=True)
    leave_type_id = serializers.UUIDField(source="leave_type.id", read_only=True)
    leave_type_name = serializers.CharField(source="leave_type.name", read_only=True)
    leave_type_code = serializers.CharField(source="leave_type.code", read_only=True)
    leave_type_color = serializers.CharField(source="leave_type.color", read_only=True)
    is_paid = serializers.BooleanField(source="leave_type.is_paid", read_only=True)
    available = serializers.SerializerMethodField()

    class Meta:
        model = LeaveBalance
        fields = [
            "id",
            "user_id",
            "employee_name",
            "leave_type_id",
            "leave_type_name",
            "leave_type_code",
            "leave_type_color",
            "is_paid",
            "year",
            "allocated",
            "used",
            "pending",
            "carried_forward",
            "available",
        ]

    def get_available(self, obj):
        return float(obj.available)


class LeaveBalanceAdjustSerializer(BaseSerializer):
    user_id = TenantPrimaryKeyRelatedField(model="accounts.User")
    leave_type_id = TenantPrimaryKeyRelatedField(model="hrms.LeaveType")
    year = serializers.IntegerField(min_value=2000, max_value=2100)
    allocated = serializers.DecimalField(max_digits=6, decimal_places=2, min_value=Decimal("0"))
    carried_forward = serializers.DecimalField(
        max_digits=6, decimal_places=2, min_value=Decimal("0"), required=False, default=Decimal("0")
    )


class LeaveRequestSerializer(BaseModelSerializer):
    user_id = TenantPrimaryKeyRelatedField(
        model="accounts.User", source="user", required=False
    )
    employee_name = serializers.CharField(source="user.name", read_only=True)
    employee_email = serializers.EmailField(source="user.email", read_only=True)
    department = serializers.CharField(source="user.department", read_only=True)
    leave_type_id = TenantPrimaryKeyRelatedField(
        model="hrms.LeaveType", source="leave_type"
    )
    leave_type_name = serializers.CharField(source="leave_type.name", read_only=True)
    leave_type_code = serializers.CharField(source="leave_type.code", read_only=True)
    leave_type_color = serializers.CharField(source="leave_type.color", read_only=True)
    reviewed_by_name = serializers.CharField(source="reviewed_by.name", read_only=True, default=None)

    class Meta:
        model = LeaveRequest
        fields = [
            "id",
            "user_id",
            "employee_name",
            "employee_email",
            "department",
            "leave_type_id",
            "leave_type_name",
            "leave_type_code",
            "leave_type_color",
            "from_date",
            "to_date",
            "days",
            "is_half_day",
            "half_day_session",
            "reason",
            "status",
            "reviewed_by_name",
            "reviewed_at",
            "remark",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "status",
            "reviewed_by_name",
            "reviewed_at",
            "created_at",
            "updated_at",
        ]

    def validate(self, attrs):
        from_date = attrs.get("from_date") or getattr(self.instance, "from_date", None)
        to_date = attrs.get("to_date") or getattr(self.instance, "to_date", None)
        if from_date and to_date and to_date < from_date:
            raise serializers.ValidationError({"toDate": "End date cannot be before start date."})
        return attrs


class LeaveActionSerializer(BaseSerializer):
    remark = serializers.CharField(required=False, allow_blank=True, allow_null=True)
