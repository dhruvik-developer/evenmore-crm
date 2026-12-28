"""REST API views for live employee chat & department groups."""
from django.db import transaction
from django.db.models import Count, F, Prefetch, Q
from django.utils import timezone
from rest_framework import status
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import Department, User
from apps.core.models import File
from apps.core.permissions import HasModulePermission, is_portal_customer
from apps.core.realtime import emit, user_room

from .models import ChatMessage, ChatParticipant, ChatRoom
from .serializers import (
    ChatEmployeeSerializer,
    ChatMessageSerializer,
    ChatRoomSerializer,
)


def _active_employees_qs(client_id):
    """All active non-customer users in the tenant."""
    return (
        User.live_objects.filter(
            client_id=client_id,
            is_active=True,
            status="Active",
            is_superuser=False,
            party_id__isnull=True,
        )
        .exclude(role__code="CU")
        .exclude(role__name__icontains="customer")
        .select_related("role")
        .order_by("name")
    )


def _room_queryset(client_id):
    return ChatRoom.live_objects.filter(client_id=client_id).select_related(
        "last_message_sender"
    ).prefetch_related(
        Prefetch(
            "participants",
            queryset=ChatParticipant.live_objects.select_related("user", "user__role").order_by("created_at"),
        )
    )


def _is_chat_admin(user):
    """Only tenant admins (AD/FC/Administrator) or superusers may create/manage groups."""
    if user is None or not getattr(user, "is_authenticated", False):
        return False
    if getattr(user, "is_superuser", False):
        return True
    role = getattr(user, "role", None) if getattr(user, "role_id", None) else None
    if role is None:
        return False
    code = (getattr(role, "code", "") or "").upper()
    name = (getattr(role, "name", "") or "").strip().lower()
    return code in ("AD", "FC") or name in ("admin", "administrator")


def _message_preview(body, attachment=None):
    text = (body or "").strip()
    if text:
        return text[:200]
    if attachment is not None:
        is_image = (attachment.content_type or "").startswith("image/")
        prefix = "Image: " if is_image else "Document: "
        return f"{prefix}{attachment.file_name}"[:200]
    return ""


def _require_participant(room, user):
    participant = ChatParticipant.live_objects.filter(
        room=room, user=user
    ).first()
    if participant is None:
        raise PermissionDenied("You are not a member of this chat.")
    return participant


def _unread_counts_for_user(user, rooms):
    if not rooms:
        return {}
    room_ids = [r.id for r in rooms]
    my_parts = ChatParticipant.live_objects.filter(
        room_id__in=room_ids, user=user
    ).values_list("room_id", "last_read_at")
    read_at_by_room = dict(my_parts)

    unread_map = {}
    # Compute unread counts cleanly per room
    for rid in room_ids:
        last_read = read_at_by_room.get(rid)
        qs = ChatMessage.live_objects.filter(room_id=rid).exclude(sender=user)
        if last_read is not None:
            qs = qs.filter(created_at__gt=last_read)
        unread_map[rid] = qs.count()
    return unread_map


def _emit_room_changed(room, action, extra_user_ids=None):
    user_ids = set(
        ChatParticipant.live_objects.filter(room=room).values_list("user_id", flat=True)
    )
    if extra_user_ids:
        user_ids.update(extra_user_ids)
    payload = {"roomId": str(room.id), "action": action}
    for uid in user_ids:
        emit("chat:room_changed", payload, room=user_room(uid))


class ChatEmployeesView(APIView):
    """GET /api/v1/chat/employees/ — colleagues and distinct departments."""

    permission_classes = [HasModulePermission]
    required_feature = "live_chat"
    required_permissions = [("use_team_chat", "use_live_chat")]

    def get(self, request):
        qs = _active_employees_qs(request.client_id)
        department = (request.query_params.get("department") or "").strip()
        search = (request.query_params.get("search") or "").strip()

        managed_departments = (
            Department.live_objects.filter(client_id=request.client_id, is_active=True)
            .values_list("name", flat=True)
        )
        employee_departments = (
            qs.exclude(department__isnull=True)
            .exclude(department__exact="")
            .values_list("department", flat=True)
        )
        seen_departments = {}
        for raw in (*managed_departments, *employee_departments):
            name = (raw or "").strip()
            if not name or name.lower() == "any":
                continue
            key = name.lower()
            if key not in seen_departments:
                seen_departments[key] = name
        departments = sorted(seen_departments.values(), key=str.lower)

        if department:
            qs = qs.filter(department__iexact=department)
        if search:
            qs = qs.filter(
                Q(name__icontains=search)
                | Q(email__icontains=search)
                | Q(department__icontains=search)
            )

        employees = ChatEmployeeSerializer(qs, many=True).data
        return Response({"employees": employees, "departments": departments})


class ChatRoomListCreateView(APIView):
    """GET / POST /api/v1/chat/rooms/"""

    permission_classes = [HasModulePermission]
    required_feature = "live_chat"
    required_permissions = [("use_team_chat", "use_live_chat")]

    def get(self, request):
        rooms = list(
            _room_queryset(request.client_id)
            .filter(participants__user=request.user, participants__deleted_at__isnull=True)
            .distinct()
            .order_by(F("last_message_at").desc(nulls_last=True), "-created_at")
        )
        unread_map = _unread_counts_for_user(request.user, rooms)
        data = ChatRoomSerializer(
            rooms, many=True, context={"user": request.user, "unread_map": unread_map}
        ).data
        return Response({"rooms": data})

    @transaction.atomic
    def post(self, request):
        room_type = (request.data.get("type") or ChatRoom.TYPE_DIRECT).strip().lower()
        if room_type not in (ChatRoom.TYPE_DIRECT, ChatRoom.TYPE_GROUP):
            raise ValidationError({"type": "Must be 'direct' or 'group'."})

        employees_qs = _active_employees_qs(request.client_id)

        if room_type == ChatRoom.TYPE_DIRECT:
            recipient_id = request.data.get("recipientId")
            if not recipient_id:
                member_ids = request.data.get("memberIds") or []
                recipient_id = member_ids[0] if member_ids else None
            if not recipient_id:
                raise ValidationError({"recipientId": "Recipient employee is required."})
            if str(recipient_id) == str(request.user.id):
                raise ValidationError({"recipientId": "Cannot start a direct chat with yourself."})

            recipient = employees_qs.filter(id=recipient_id).first()
            if recipient is None:
                raise ValidationError({"recipientId": "Selected employee was not found."})

            direct_key = ChatRoom.build_direct_key(request.user.id, recipient.id)
            existing = _room_queryset(request.client_id).filter(direct_key=direct_key).first()
            if existing is not None:
                # Ensure both participants are active in the room
                for u in (request.user, recipient):
                    ChatParticipant.objects.update_or_create(
                        room=existing,
                        user=u,
                        defaults={"client_id": request.client_id, "deleted_at": None, "deleted_by": None},
                    )
                existing = _room_queryset(request.client_id).get(id=existing.id)
                unread_map = _unread_counts_for_user(request.user, [existing])
                return Response(
                    ChatRoomSerializer(
                        existing, context={"user": request.user, "unread_map": unread_map}
                    ).data,
                    status=status.HTTP_200_OK,
                )

            room = ChatRoom.objects.create(
                client_id=request.client_id,
                type=ChatRoom.TYPE_DIRECT,
                direct_key=direct_key,
                created_by=request.user,
            )
            now = timezone.now()
            ChatParticipant.objects.create(
                client_id=request.client_id,
                room=room,
                user=request.user,
                role=ChatParticipant.ROLE_MEMBER,
                last_read_at=now,
                created_by=request.user,
            )
            ChatParticipant.objects.create(
                client_id=request.client_id,
                room=room,
                user=recipient,
                role=ChatParticipant.ROLE_MEMBER,
                created_by=request.user,
            )
            _emit_room_changed(room, "created")
            room = _room_queryset(request.client_id).get(id=room.id)
            return Response(
                ChatRoomSerializer(room, context={"user": request.user, "unread_map": {}}).data,
                status=status.HTTP_201_CREATED,
            )

        # Group chat (optionally scoped/populated by department)
        if not _is_chat_admin(request.user):
            raise PermissionDenied("Only admins can create groups.")

        name = (request.data.get("name") or "").strip()
        department = (request.data.get("department") or "").strip() or None
        description = (request.data.get("description") or "").strip() or None
        include_dept_members = bool(request.data.get("includeDepartmentMembers", False))
        raw_member_ids = request.data.get("memberIds") or []

        if not name:
            if department:
                name = f"{department} Team"
            else:
                raise ValidationError({"name": "Group name is required."})

        member_ids = {str(uid) for uid in raw_member_ids if uid}
        if include_dept_members and department:
            dept_user_ids = employees_qs.filter(department__iexact=department).values_list("id", flat=True)
            member_ids.update(str(uid) for uid in dept_user_ids)
        member_ids.discard(str(request.user.id))

        valid_members = list(employees_qs.filter(id__in=member_ids)) if member_ids else []
        now = timezone.now()

        room = ChatRoom.objects.create(
            client_id=request.client_id,
            type=ChatRoom.TYPE_GROUP,
            name=name,
            description=description,
            department=department,
            last_message_at=now,
            last_message_preview=f"{request.user.name} created group {name}",
            last_message_sender=request.user,
            created_by=request.user,
        )
        ChatParticipant.objects.create(
            client_id=request.client_id,
            room=room,
            user=request.user,
            role=ChatParticipant.ROLE_ADMIN,
            last_read_at=now,
            created_by=request.user,
        )
        for member in valid_members:
            ChatParticipant.objects.create(
                client_id=request.client_id,
                room=room,
                user=member,
                role=ChatParticipant.ROLE_MEMBER,
                created_by=request.user,
            )
        ChatMessage.objects.create(
            client_id=request.client_id,
            room=room,
            sender=request.user,
            body=f"{request.user.name} created group {name}" + (f" ({department})" if department else ""),
            message_type=ChatMessage.TYPE_SYSTEM,
            created_by=request.user,
        )
        _emit_room_changed(room, "created")
        room = _room_queryset(request.client_id).get(id=room.id)
        return Response(
            ChatRoomSerializer(room, context={"user": request.user, "unread_map": {}}).data,
            status=status.HTTP_201_CREATED,
        )


class ChatRoomDetailView(APIView):
    """GET / PATCH / DELETE /api/v1/chat/rooms/<pk>/"""

    permission_classes = [HasModulePermission]
    required_feature = "live_chat"
    required_permissions = [("use_team_chat", "use_live_chat")]

    def _get_room(self, request, pk):
        room = _room_queryset(request.client_id).filter(id=pk).first()
        if room is None:
            raise NotFound("Chat room not found.")
        participant = _require_participant(room, request.user)
        return room, participant

    def get(self, request, pk):
        room, _ = self._get_room(request, pk)
        unread_map = _unread_counts_for_user(request.user, [room])
        return Response(
            ChatRoomSerializer(
                room, context={"user": request.user, "unread_map": unread_map}
            ).data
        )

    @transaction.atomic
    def patch(self, request, pk):
        room, participant = self._get_room(request, pk)
        if room.type != ChatRoom.TYPE_GROUP:
            raise ValidationError("Only group chats can be edited.")
        if not _is_chat_admin(request.user):
            raise PermissionDenied("Only admins can update group details.")

        changed = []
        if "name" in request.data:
            new_name = (request.data.get("name") or "").strip()
            if not new_name:
                raise ValidationError({"name": "Group name cannot be empty."})
            room.name = new_name
            changed.append("name")
        if "description" in request.data:
            room.description = (request.data.get("description") or "").strip() or None
            changed.append("description")
        if "department" in request.data:
            room.department = (request.data.get("department") or "").strip() or None
            changed.append("department")

        if changed:
            room.updated_by = request.user
            room.save(update_fields=[*changed, "updated_by", "updated_at"])
            _emit_room_changed(room, "updated")

        room = _room_queryset(request.client_id).get(id=room.id)
        unread_map = _unread_counts_for_user(request.user, [room])
        return Response(
            ChatRoomSerializer(
                room, context={"user": request.user, "unread_map": unread_map}
            ).data
        )


class ChatRoomMembersView(APIView):
    """POST /api/v1/chat/rooms/<pk>/members/ — add employees or a whole department."""

    permission_classes = [HasModulePermission]
    required_feature = "live_chat"
    required_permissions = [("use_team_chat", "use_live_chat")]

    @transaction.atomic
    def post(self, request, pk):
        room = _room_queryset(request.client_id).filter(id=pk).first()
        if room is None:
            raise NotFound("Chat room not found.")
        participant = _require_participant(room, request.user)
        if room.type != ChatRoom.TYPE_GROUP:
            raise ValidationError("Cannot add members to a direct chat.")
        if not _is_chat_admin(request.user):
            raise PermissionDenied("Only admins can add members to groups.")

        employees_qs = _active_employees_qs(request.client_id)
        member_ids = {str(uid) for uid in (request.data.get("memberIds") or []) if uid}
        department = (request.data.get("department") or "").strip()
        if department:
            dept_ids = employees_qs.filter(department__iexact=department).values_list("id", flat=True)
            member_ids.update(str(uid) for uid in dept_ids)

        if not member_ids:
            raise ValidationError({"memberIds": "Select at least one employee or department."})

        existing_ids = set(
            str(uid)
            for uid in ChatParticipant.live_objects.filter(room=room).values_list("user_id", flat=True)
        )
        to_add = employees_qs.filter(id__in=member_ids - existing_ids)
        added_names = []
        for member in to_add:
            ChatParticipant.objects.update_or_create(
                room=room,
                user=member,
                defaults={
                    "client_id": request.client_id,
                    "role": ChatParticipant.ROLE_MEMBER,
                    "deleted_at": None,
                    "deleted_by": None,
                    "created_by": request.user,
                },
            )
            added_names.append(member.name)

        if added_names:
            now = timezone.now()
            summary = ", ".join(added_names[:3]) + (
                f" and {len(added_names) - 3} more" if len(added_names) > 3 else ""
            )
            body = f"{request.user.name} added {summary}"
            ChatMessage.objects.create(
                client_id=request.client_id,
                room=room,
                sender=request.user,
                body=body,
                message_type=ChatMessage.TYPE_SYSTEM,
                created_by=request.user,
            )
            room.last_message_at = now
            room.last_message_preview = body[:200]
            room.last_message_sender = request.user
            room.save(update_fields=["last_message_at", "last_message_preview", "last_message_sender", "updated_at"])
            _emit_room_changed(room, "members_added")

        room = _room_queryset(request.client_id).get(id=room.id)
        unread_map = _unread_counts_for_user(request.user, [room])
        return Response(
            ChatRoomSerializer(
                room, context={"user": request.user, "unread_map": unread_map}
            ).data
        )


class ChatRoomMemberRemoveView(APIView):
    """DELETE /api/v1/chat/rooms/<pk>/members/<user_id>/ — remove member or leave group."""

    permission_classes = [HasModulePermission]
    required_feature = "live_chat"
    required_permissions = [("use_team_chat", "use_live_chat")]

    @transaction.atomic
    def delete(self, request, pk, user_id):
        room = _room_queryset(request.client_id).filter(id=pk).first()
        if room is None:
            raise NotFound("Chat room not found.")
        actor_part = _require_participant(room, request.user)
        if room.type != ChatRoom.TYPE_GROUP:
            raise ValidationError("Cannot remove members from a direct chat.")

        is_self = str(user_id) == str(request.user.id)
        if not is_self and not _is_chat_admin(request.user):
            raise PermissionDenied("Only admins can remove other members.")

        target_part = ChatParticipant.live_objects.filter(room=room, user_id=user_id).select_related("user").first()
        if target_part is None:
            raise NotFound("Member not found in this group.")

        target_name = target_part.user.name
        target_part.soft_delete(user=request.user)

        now = timezone.now()
        body = f"{target_name} left the group" if is_self else f"{request.user.name} removed {target_name}"
        ChatMessage.objects.create(
            client_id=request.client_id,
            room=room,
            sender=request.user,
            body=body,
            message_type=ChatMessage.TYPE_SYSTEM,
            created_by=request.user,
        )
        room.last_message_at = now
        room.last_message_preview = body[:200]
        room.last_message_sender = request.user
        room.save(update_fields=["last_message_at", "last_message_preview", "last_message_sender", "updated_at"])

        _emit_room_changed(room, "member_removed", extra_user_ids=[user_id])
        return Response({"ok": True})


class ChatMessageListCreateView(APIView):
    """GET / POST /api/v1/chat/rooms/<pk>/messages/"""

    permission_classes = [HasModulePermission]
    required_feature = "live_chat"
    required_permissions = [("use_team_chat", "use_live_chat")]

    def get(self, request, pk):
        room = ChatRoom.live_objects.filter(client_id=request.client_id, id=pk).first()
        if room is None:
            raise NotFound("Chat room not found.")
        _require_participant(room, request.user)

        try:
            limit = min(max(int(request.query_params.get("limit", 80)), 1), 200)
        except (TypeError, ValueError):
            limit = 80

        qs = (
            ChatMessage.live_objects.filter(room=room)
            .select_related("sender", "attachment", "reply_to", "reply_to__sender", "reply_to__attachment")
            .order_by("-created_at", "-id")
        )
        before = request.query_params.get("before")
        if before:
            anchor = ChatMessage.live_objects.filter(room=room, id=before).first()
            if anchor is not None:
                qs = qs.filter(created_at__lt=anchor.created_at)

        batch = list(qs[:limit])
        batch.reverse()
        return Response({"messages": ChatMessageSerializer(batch, many=True, context={"request": request}).data})

    @transaction.atomic
    def post(self, request, pk):
        room = ChatRoom.live_objects.filter(client_id=request.client_id, id=pk).first()
        if room is None:
            raise NotFound("Chat room not found.")
        participant = _require_participant(room, request.user)

        body = (request.data.get("body") or "").strip()
        attachment_id = request.data.get("attachmentId")
        attachment = None
        if attachment_id:
            attachment_qs = File.objects.filter(
                id=attachment_id,
                client_id=request.client_id,
                status="committed",
            )
            if not request.user.is_superuser:
                attachment_qs = attachment_qs.filter(uploaded_by=request.user)
            attachment = attachment_qs.first()
            if attachment is None:
                raise ValidationError({"attachmentId": "Attached file was not found or is not ready."})

        if not body and attachment is None:
            raise ValidationError({"body": "Message cannot be empty."})

        reply_to = None
        reply_to_id = request.data.get("replyToId")
        if reply_to_id:
            reply_to = ChatMessage.live_objects.filter(room=room, id=reply_to_id).first()

        now = timezone.now()
        msg = ChatMessage.objects.create(
            client_id=request.client_id,
            room=room,
            sender=request.user,
            body=body,
            message_type=ChatMessage.TYPE_TEXT,
            attachment=attachment,
            reply_to=reply_to,
            created_by=request.user,
        )

        room.last_message_at = msg.created_at or now
        room.last_message_preview = _message_preview(body, attachment)
        room.last_message_sender = request.user
        room.save(update_fields=["last_message_at", "last_message_preview", "last_message_sender", "updated_at"])

        participant.last_read_at = msg.created_at or now
        participant.save(update_fields=["last_read_at", "updated_at"])

        recipient_ids = list(
            ChatParticipant.live_objects.filter(room=room).values_list("user_id", flat=True)
        )
        payload = {
            "roomId": str(room.id),
            "messageId": str(msg.id),
            "senderId": str(request.user.id),
            "change": "created",
        }
        for uid in recipient_ids:
            emit("chat:activity", payload, room=user_room(uid))

        msg = ChatMessage.live_objects.select_related(
            "sender", "attachment", "reply_to", "reply_to__sender", "reply_to__attachment"
        ).get(id=msg.id)
        return Response(ChatMessageSerializer(msg, context={"request": request}).data, status=status.HTTP_201_CREATED)


class ChatMessageDeleteView(APIView):
    """DELETE /api/v1/chat/rooms/<pk>/messages/<msg_id>/"""

    permission_classes = [HasModulePermission]
    required_feature = "live_chat"
    required_permissions = [("use_team_chat", "use_live_chat")]

    @transaction.atomic
    def delete(self, request, pk, msg_id):
        room = ChatRoom.live_objects.filter(client_id=request.client_id, id=pk).first()
        if room is None:
            raise NotFound("Chat room not found.")
        participant = _require_participant(room, request.user)
        msg = ChatMessage.live_objects.filter(room=room, id=msg_id).first()
        if msg is None:
            raise NotFound("Message not found.")
        if msg.sender_id != request.user.id and participant.role != ChatParticipant.ROLE_ADMIN and not request.user.is_superuser:
            raise PermissionDenied("You can only delete your own messages.")

        msg.soft_delete(user=request.user)
        latest = ChatMessage.live_objects.filter(room=room).select_related("attachment", "sender").order_by("-created_at", "-id").first()
        if latest:
            room.last_message_at = latest.created_at
            room.last_message_preview = _message_preview(latest.body, latest.attachment)
            room.last_message_sender = latest.sender
        else:
            room.last_message_at = None
            room.last_message_preview = None
            room.last_message_sender = None
        room.save(update_fields=["last_message_at", "last_message_preview", "last_message_sender", "updated_at"])

        recipient_ids = list(
            ChatParticipant.live_objects.filter(room=room).values_list("user_id", flat=True)
        )
        payload = {
            "roomId": str(room.id),
            "messageId": str(msg.id),
            "senderId": str(request.user.id),
            "change": "deleted",
        }
        for uid in recipient_ids:
            emit("chat:activity", payload, room=user_room(uid))
        return Response({"ok": True})


class ChatRoomReadView(APIView):
    """POST /api/v1/chat/rooms/<pk>/read/"""

    permission_classes = [HasModulePermission]
    required_feature = "live_chat"
    required_permissions = [("use_team_chat", "use_live_chat")]

    def post(self, request, pk):
        room = ChatRoom.live_objects.filter(client_id=request.client_id, id=pk).first()
        if room is None:
            raise NotFound("Chat room not found.")
        participant = _require_participant(room, request.user)
        participant.last_read_at = timezone.now()
        participant.save(update_fields=["last_read_at", "updated_at"])
        emit("chat:read", {"roomId": str(room.id)}, room=user_room(request.user.id))
        return Response({"ok": True, "lastReadAt": participant.last_read_at})
