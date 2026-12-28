"""Serializers for the platform endpoints (files, notifications, audit, settings)."""
from rest_framework import serializers

from .files import public_url
from .models import (
    AuditLog,
    CustomFieldDefinition,
    ExportJob,
    File,
    Notification,
    Setting,
    SupportTicket,
    WebhookDelivery,
    WebhookEndpoint,
)
from .serializers import BaseModelSerializer, BaseSerializer


class UploadUrlRequestSerializer(BaseSerializer):
    fileName = serializers.CharField()
    contentType = serializers.CharField(required=False, allow_blank=True)
    size = serializers.IntegerField()
    scope = serializers.ChoiceField(choices=[value for value, _ in File.SCOPES], default="other")


class FileSerializer(BaseModelSerializer):
    url = serializers.SerializerMethodField()

    class Meta:
        model = File
        fields = [
            "id", "file_name", "content_type", "file_size", "scope", "status",
            "url", "created_at", "committed_at",
        ]

    def get_url(self, file_row):
        return public_url(file_row, self.context.get("request"))


class AuditLogSerializer(BaseModelSerializer):
    """api.md §1.10 -- feeds the PMS activity tab, CRM lead timeline and
    Administration -> Audit Logs."""

    actorId = serializers.CharField(source="actor_id", read_only=True)
    actorName = serializers.CharField(source="actor_name", read_only=True)
    timestamp = serializers.DateTimeField(source="created_at", read_only=True)
    entityId = serializers.CharField(source="entity_id", read_only=True)

    class Meta:
        model = AuditLog
        fields = [
            "id", "actorId", "actorName", "action", "entity_type", "entityId",
            "entity_label", "description", "before", "after", "from_value",
            "to_value", "comments", "timestamp",
        ]


class AuditLogDetailSerializer(AuditLogSerializer):
    """The admin Audit Logs screen only (``AuditLogViewSet``, gated by
    ``view_audit_logs``): adds the caller's IP address and role.

    Deliberately a separate class: the base serializer is reused by activity
    feeds and record histories (PMS project activity, HRMS history) that any
    participant can read, and those must never carry IP addresses.
    """

    class Meta(AuditLogSerializer.Meta):
        fields = AuditLogSerializer.Meta.fields + ["ip", "actor_role"]


class NotificationSerializer(BaseModelSerializer):
    """Mirrors ``services/crmEventNotifications.js`` (api.md §1.13)."""

    read = serializers.SerializerMethodField()
    actorId = serializers.CharField(source="actor_id", read_only=True)
    entityId = serializers.CharField(source="entity_id", read_only=True)
    #: Alias of ``category`` -- the module the history page filters on.
    module = serializers.CharField(source="category", read_only=True)
    actorName = serializers.CharField(source="actor.name", read_only=True, default=None)

    class Meta:
        model = Notification
        fields = [
            "id", "type", "entity_type", "entityId", "actorId", "actorName", "title", "body",
            "channels", "read", "payload", "category", "module", "link", "read_at",
            "created_at",
        ]

    def get_read(self, notification):
        return notification.read_at is not None


class SettingSerializer(BaseModelSerializer):
    class Meta:
        model = Setting
        fields = ["key", "value", "updated_at"]


class SupportTicketSerializer(BaseModelSerializer):
    raised_by_name = serializers.CharField(source="raised_by.name", read_only=True, default=None)
    raised_by_email = serializers.CharField(source="raised_by.email", read_only=True, default=None)
    ticket_number = serializers.SerializerMethodField()

    class Meta:
        model = SupportTicket
        fields = [
            "id", "ticket_number", "subject", "message", "page_url", "app_version", "status",
            "resolution", "created_at", "resolved_at", "raised_by_name", "raised_by_email",
        ]
        read_only_fields = ["created_at", "resolved_at"]

    def get_ticket_number(self, obj):
        return f"SPT-{str(obj.id)[:8].upper()}"


class ExportJobSerializer(BaseModelSerializer):
    downloadUrl = serializers.SerializerMethodField()

    class Meta:
        model = ExportJob
        fields = [
            "id", "report_key", "format", "params", "status", "error",
            "downloadUrl", "created_at", "completed_at",
        ]

    def get_downloadUrl(self, job):
        return public_url(job.file, self.context.get("request")) if job.file_id else None


class CustomFieldDefinitionSerializer(BaseModelSerializer):
    class Meta:
        model = CustomFieldDefinition
        fields = [
            "id", "entity_type", "field_name", "field_label", "field_type",
            "options", "is_required", "default_value", "sort_order",
            "created_at", "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at"]


class WebhookDeliverySerializer(BaseModelSerializer):
    class Meta:
        model = WebhookDelivery
        fields = [
            "id", "event_name", "payload", "response_status", "response_body",
            "status", "error", "attempted_at",
        ]
        read_only_fields = ["attempted_at"]


import ipaddress
import socket
from urllib.parse import urlparse

def validate_webhook_url(url: str):
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise serializers.ValidationError("Webhook target URL must use http or https scheme.")
    hostname = parsed.hostname
    if not hostname:
        raise serializers.ValidationError("Webhook target URL must contain a valid host.")
    if hostname.lower() in ("localhost", "127.0.0.1", "0.0.0.0", "::1"):
        raise serializers.ValidationError("Webhook target URL cannot point to localhost.")
    def _is_blocked_ip(ip_obj):
        return (
            ip_obj.is_private
            or ip_obj.is_loopback
            or ip_obj.is_link_local
            or ip_obj.is_reserved
            or ip_obj.is_unspecified
            or ip_obj.is_multicast
        )

    try:
        ip = ipaddress.ip_address(hostname)
        if _is_blocked_ip(ip):
            raise serializers.ValidationError("Webhook target URL cannot point to local or private IP addresses.")
    except ValueError:
        try:
            infos = socket.getaddrinfo(hostname, None)
        except (socket.gaierror, socket.herror):
            raise serializers.ValidationError("Webhook target URL hostname could not be resolved.")
        for info in infos:
            ip_str = info[4][0]
            try:
                ip = ipaddress.ip_address(ip_str)
            except ValueError:
                continue
            if _is_blocked_ip(ip):
                raise serializers.ValidationError("Webhook target URL resolves to an internal/private address.")


class WebhookEndpointSerializer(BaseModelSerializer):
    deliveries = WebhookDeliverySerializer(many=True, read_only=True)
    has_secret = serializers.SerializerMethodField()

    class Meta:
        model = WebhookEndpoint
        fields = [
            "id", "name", "target_url", "secret_key", "has_secret", "events", "is_active",
            "description", "deliveries", "created_at", "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at"]
        extra_kwargs = {
            "secret_key": {"write_only": True, "required": False},
        }

    def validate_target_url(self, value):
        validate_webhook_url(value)
        return value

    def get_has_secret(self, obj):
        return bool(obj.secret_key)

