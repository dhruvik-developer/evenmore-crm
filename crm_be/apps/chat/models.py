"""Live employee chat models: direct messages & department-based groups."""
from django.conf import settings
from django.db import models

from apps.core.models import TenantModel


class ChatRoom(TenantModel):
    TYPE_DIRECT = "direct"
    TYPE_GROUP = "group"
    TYPE_CHOICES = [
        (TYPE_DIRECT, "Direct"),
        (TYPE_GROUP, "Group"),
    ]

    type = models.TextField(choices=TYPE_CHOICES, default=TYPE_DIRECT)
    name = models.TextField(null=True, blank=True)
    description = models.TextField(null=True, blank=True)
    department = models.TextField(null=True, blank=True, db_index=True)
    direct_key = models.TextField(null=True, blank=True)
    last_message_at = models.DateTimeField(null=True, blank=True, db_index=True)
    last_message_preview = models.TextField(null=True, blank=True)
    last_message_sender = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="+",
    )

    class Meta:
        db_table = "chat_rooms"
        ordering = ["-last_message_at", "-created_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["client", "direct_key"],
                condition=models.Q(deleted_at__isnull=True, direct_key__isnull=False),
                name="uq_chat_rooms_direct_key",
            )
        ]

    def __str__(self):
        return self.name or f"{self.type}:{self.id}"

    @staticmethod
    def build_direct_key(user_id_a, user_id_b):
        a, b = sorted([str(user_id_a), str(user_id_b)])
        return f"{a}:{b}"


class ChatParticipant(TenantModel):
    ROLE_ADMIN = "admin"
    ROLE_MEMBER = "member"
    ROLE_CHOICES = [
        (ROLE_ADMIN, "Admin"),
        (ROLE_MEMBER, "Member"),
    ]

    room = models.ForeignKey(ChatRoom, on_delete=models.CASCADE, related_name="participants")
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="chat_participations",
    )
    role = models.TextField(choices=ROLE_CHOICES, default=ROLE_MEMBER)
    last_read_at = models.DateTimeField(null=True, blank=True)
    muted = models.BooleanField(default=False)

    class Meta:
        db_table = "chat_participants"
        constraints = [
            models.UniqueConstraint(
                fields=["room", "user"],
                condition=models.Q(deleted_at__isnull=True),
                name="uq_chat_participant_room_user",
            )
        ]

    def __str__(self):
        return f"{self.room_id}:{self.user_id}"


class ChatMessage(TenantModel):
    TYPE_TEXT = "text"
    TYPE_SYSTEM = "system"
    TYPE_CHOICES = [
        (TYPE_TEXT, "Text"),
        (TYPE_SYSTEM, "System"),
    ]

    room = models.ForeignKey(ChatRoom, on_delete=models.CASCADE, related_name="messages")
    sender = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="sent_chat_messages",
    )
    body = models.TextField(blank=True, default="")
    message_type = models.TextField(choices=TYPE_CHOICES, default=TYPE_TEXT)
    attachment = models.ForeignKey(
        "core.File",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="+",
    )
    reply_to = models.ForeignKey(
        "self",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="replies",
    )
    edited_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "chat_messages"
        ordering = ["created_at", "id"]
        indexes = [
            models.Index(fields=["room", "created_at"], name="ix_chat_msg_room_created"),
        ]

    def __str__(self):
        return f"{self.sender_id}: {self.body[:40]}"
