"""Serializers for live employee chat."""
from rest_framework import serializers

from apps.accounts.models import User
from apps.core.files import public_url
from apps.core.permissions import is_portal_customer

from .models import ChatMessage, ChatParticipant, ChatRoom


def _user_summary(user):
    if user is None:
        return None
    return {
        "id": str(user.id),
        "name": user.name,
        "email": user.email,
        "department": user.department or "",
        "roleName": user.display_role or "",
        "avatarUrl": user.avatar_url or "",
    }


class ChatEmployeeSerializer(serializers.ModelSerializer):
    roleName = serializers.SerializerMethodField()
    avatarUrl = serializers.CharField(source="avatar_url", read_only=True)
    department = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = ["id", "name", "email", "department", "roleName", "avatarUrl"]

    def get_roleName(self, obj):
        return obj.display_role or ""

    def get_department(self, obj):
        return obj.department or ""


class ChatParticipantSerializer(serializers.ModelSerializer):
    userId = serializers.UUIDField(source="user_id", read_only=True)
    name = serializers.CharField(source="user.name", read_only=True)
    email = serializers.CharField(source="user.email", read_only=True)
    department = serializers.SerializerMethodField()
    roleName = serializers.SerializerMethodField()
    avatarUrl = serializers.CharField(source="user.avatar_url", read_only=True)
    lastReadAt = serializers.DateTimeField(source="last_read_at", read_only=True)

    class Meta:
        model = ChatParticipant
        fields = [
            "id",
            "userId",
            "name",
            "email",
            "department",
            "roleName",
            "avatarUrl",
            "role",
            "lastReadAt",
            "muted",
        ]

    def get_department(self, obj):
        return obj.user.department or ""

    def get_roleName(self, obj):
        return obj.user.display_role or ""


def _serialize_attachment(file_obj, request=None):
    if file_obj is None or file_obj.status != "committed":
        return None
    content_type = file_obj.content_type or "application/octet-stream"
    return {
        "id": str(file_obj.id),
        "fileName": file_obj.file_name,
        "contentType": content_type,
        "fileSize": file_obj.file_size,
        "url": public_url(file_obj, request=request),
        "isImage": content_type.startswith("image/"),
    }


class ChatReplyPreviewSerializer(serializers.ModelSerializer):
    senderId = serializers.UUIDField(source="sender_id", read_only=True)
    senderName = serializers.CharField(source="sender.name", read_only=True)
    attachmentName = serializers.SerializerMethodField()

    class Meta:
        model = ChatMessage
        fields = ["id", "senderId", "senderName", "body", "message_type", "attachmentName"]

    def get_attachmentName(self, obj):
        if obj.attachment_id and obj.attachment and obj.attachment.status == "committed":
            return obj.attachment.file_name
        return None


class ChatMessageSerializer(serializers.ModelSerializer):
    roomId = serializers.UUIDField(source="room_id", read_only=True)
    senderId = serializers.UUIDField(source="sender_id", read_only=True)
    senderName = serializers.CharField(source="sender.name", read_only=True)
    senderDepartment = serializers.SerializerMethodField()
    senderAvatarUrl = serializers.CharField(source="sender.avatar_url", read_only=True)
    messageType = serializers.CharField(source="message_type", read_only=True)
    attachment = serializers.SerializerMethodField()
    replyTo = serializers.SerializerMethodField()
    createdAt = serializers.DateTimeField(source="created_at", read_only=True)
    editedAt = serializers.DateTimeField(source="edited_at", read_only=True)

    class Meta:
        model = ChatMessage
        fields = [
            "id",
            "roomId",
            "senderId",
            "senderName",
            "senderDepartment",
            "senderAvatarUrl",
            "body",
            "messageType",
            "attachment",
            "replyTo",
            "createdAt",
            "editedAt",
        ]

    def get_senderDepartment(self, obj):
        return obj.sender.department or ""

    def get_attachment(self, obj):
        if not obj.attachment_id:
            return None
        return _serialize_attachment(obj.attachment, request=self.context.get("request"))

    def get_replyTo(self, obj):
        if not obj.reply_to_id or obj.reply_to is None or obj.reply_to.deleted_at is not None:
            return None
        return ChatReplyPreviewSerializer(obj.reply_to).data


class ChatRoomSerializer(serializers.ModelSerializer):
    participants = serializers.SerializerMethodField()
    unreadCount = serializers.SerializerMethodField()
    myRole = serializers.SerializerMethodField()
    lastMessageAt = serializers.DateTimeField(source="last_message_at", read_only=True)
    lastMessagePreview = serializers.CharField(source="last_message_preview", read_only=True)
    lastMessageSenderId = serializers.UUIDField(source="last_message_sender_id", read_only=True)
    lastMessageSenderName = serializers.SerializerMethodField()
    createdAt = serializers.DateTimeField(source="created_at", read_only=True)

    class Meta:
        model = ChatRoom
        fields = [
            "id",
            "type",
            "name",
            "description",
            "department",
            "participants",
            "unreadCount",
            "myRole",
            "lastMessageAt",
            "lastMessagePreview",
            "lastMessageSenderId",
            "lastMessageSenderName",
            "createdAt",
        ]

    def get_participants(self, obj):
        parts = [
            p for p in obj.participants.all()
            if p.deleted_at is None and not is_portal_customer(p.user)
        ]
        return ChatParticipantSerializer(parts, many=True).data

    def get_myRole(self, obj):
        me = self.context.get("user")
        if not me:
            return None
        for p in obj.participants.all():
            if p.deleted_at is None and p.user_id == me.id:
                return p.role
        return None

    def get_unreadCount(self, obj):
        unread_map = self.context.get("unread_map")
        if unread_map is not None:
            return unread_map.get(obj.id, 0)
        return 0

    def get_lastMessageSenderName(self, obj):
        if obj.last_message_sender_id and obj.last_message_sender:
            return obj.last_message_sender.name
        return None
