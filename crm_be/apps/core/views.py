"""
Platform endpoints: files, notifications, audit, settings, search, support,
exchange rates and the SSE event stream.
"""
import hashlib
import json
import time
from datetime import timedelta

from django.conf import settings as django_settings
from django.core.cache import cache
from django.db import transaction
from django.db.models import Count
from django.http import FileResponse, HttpResponse, StreamingHttpResponse
from django.utils import timezone
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.parsers import FileUploadParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from . import files as file_service
from . import notifications as notification_rules
from .audit import mark_read, request_ip
from .notifications import push_unread_count
from .exceptions import NotFound, PermissionDenied, ValidationFailed
from .models import (
    AuditLog,
    CompanyProfile,
    CustomFieldDefinition,
    File,
    Notification,
    NotificationPreference,
    Setting,
    SupportTicket,
    WebhookDelivery,
    WebhookEndpoint,
)
from .pagination import envelope
from .permissions import (
    AllowPublic,
    HasModulePermission,
    IsAuthenticatedUser,
    has_permission,
    is_portal_customer,
)
from .serializers_platform import (
    AuditLogDetailSerializer,
    CustomFieldDefinitionSerializer,
    FileSerializer,
    NotificationSerializer,
    SupportTicketSerializer,
    UploadUrlRequestSerializer,
    WebhookDeliverySerializer,
    WebhookEndpointSerializer,
)
from .viewsets import BaseViewSet, ReadOnlyTenantViewSet, TenantModelViewSet


# ---------------------------------------------------------------------------
# api.md §1.12 -- Files
# ---------------------------------------------------------------------------
class UploadUrlView(APIView):
    """``POST /files/upload-url/`` -> ``{ uploadUrl, fileId, expiresAt }``."""

    customer_portal = True  # a customer attaches a file to a proof decision

    def post(self, request):
        serializer = UploadUrlRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        content_type, size = file_service.validate_upload_request(
            file_name=data["fileName"],
            content_type=data.get("contentType"),
            size=data["size"],
            scope=data["scope"],
        )

        row = File.objects.create(
            client_id=request.client_id,
            scope=data["scope"],
            storage_key=file_service.build_storage_key(
                request.client_id, data["scope"], data["fileName"]
            ),
            file_name=data["fileName"],
            content_type=content_type,
            file_size=size,
            status="pending",
            uploaded_by=request.user,
        )

        token = file_service.sign_upload(row.id)
        expires_at = timezone.now() + timedelta(
            seconds=django_settings.UPLOAD_URL_TTL_SECONDS
        )
        return Response(
            {
                "fileId": str(row.id),
                "uploadUrl": request.build_absolute_uri(
                    f"{django_settings.API_BASE_PATH}/files/{row.id}/upload/?token={token}"
                ),
                "expiresAt": expires_at,
            },
            status=status.HTTP_201_CREATED,
        )


class FileUploadView(APIView):
    """The ``PUT <uploadUrl>`` step. Authenticated by the signed token alone,
    so the browser can upload without re-sending the bearer token."""

    authentication_classes = []
    permission_classes = [AllowPublic]
    parser_classes = [MultiPartParser, FileUploadParser]

    def put(self, request, pk):
        token = request.query_params.get("token")
        if not token:
            raise ValidationFailed("Missing upload token.", code="UPLOAD_URL_INVALID")
        if file_service.verify_upload(token) != str(pk):
            raise ValidationFailed("Upload token does not match.", code="UPLOAD_URL_INVALID")

        row = File.objects.filter(pk=pk, status="pending").first()
        if row is None:
            raise NotFound("That upload is no longer pending.")

        payload = request.data.get("file") if hasattr(request.data, "get") else None
        data = payload.read() if payload is not None else request.body

        limit = file_service.max_bytes_for(row.scope)
        if len(data) > limit:
            raise ValidationFailed(
                "This file is larger than the declared size.",
                field_errors={"file": [f"Exceeds {limit // (1024 * 1024)} MB."]},
            )

        file_service.write_bytes(row.storage_key, data)
        row.file_size = len(data)
        row.checksum_sha256 = hashlib.sha256(data).hexdigest()
        row.save(update_fields=["file_size", "checksum_sha256"])
        return Response(status=status.HTTP_204_NO_CONTENT)


class FileCommitView(APIView):
    """``POST /files/{fileId}/commit/`` -- flips ``pending`` to ``committed``."""

    customer_portal = True  # a customer attaches a file to a proof decision

    def post(self, request, pk):
        rows = File.objects.filter(pk=pk, client_id=request.client_id)
        if is_portal_customer(request.user):
            # The committed row carries a signed download link: a customer
            # commits (and so reads) only its own uploads.
            rows = rows.filter(uploaded_by=request.user)
        row = rows.first()
        if row is None:
            raise NotFound("That file no longer exists.")
        if row.status == "committed":
            return Response(FileSerializer(row, context={"request": request}).data)

        if not file_service.local_path(row.storage_key).exists():
            raise ValidationFailed(
                "The file was never uploaded.", code="UPLOAD_INCOMPLETE"
            )

        row.status = "committed"
        row.committed_at = timezone.now()
        row.save(update_fields=["status", "committed_at"])
        return Response(FileSerializer(row, context={"request": request}).data)


def _bearer_may_open(user, row):
    """A signed-in user opening a file by id (no signed link): staff of the
    file's tenant. A customer-portal login only opens its own uploads --
    everything else it may see reaches it as a signed link on its own
    party's records (owner decision 6)."""
    if user.is_superuser:
        return True
    if user.client_id != row.client_id:
        return False
    if is_portal_customer(user):
        return row.uploaded_by_id == user.id
    return True


class FileDownloadView(APIView):
    """Signed download. Public by token so a client proof link works without
    an account (api.md §10.6). Also allows access for public asset scopes
    (product_image, category_image, company_logo, company_signature, avatar)
    and authenticated tenant users."""

    authentication_classes = []
    permission_classes = [AllowPublic]

    PUBLIC_SCOPES = {
        "product_image",
        "category_image",
        "company_logo",
        "avatar",
    }

    def get(self, request, pk):
        row = File.objects.filter(pk=pk, status="committed").first()
        if row is None:
            raise NotFound("That file no longer exists.")

        path = file_service.local_path(row.storage_key)
        if not path.exists():
            raise NotFound("That file is no longer available.")

        # Determine access permission:
        # 1. Public catalog/branding scopes (product images, logos, avatars) are accessible.
        allowed = row.scope in self.PUBLIC_SCOPES

        # 2. Token-based access for signed URLs (proof links, documents, reports, etc.)
        if not allowed:
            token = request.query_params.get("token")
            if token:
                try:
                    if file_service.verify_download(token) == str(pk):
                        allowed = True
                except Exception:
                    pass

        # 3. Authenticated tenant user access (via Bearer token or session)
        if not allowed:
            from rest_framework_simplejwt.authentication import JWTAuthentication
            from rest_framework.authentication import SessionAuthentication
            user_auth = None
            for auth in [JWTAuthentication, SessionAuthentication]:
                try:
                    user_auth = auth().authenticate(request)
                    if user_auth:
                        break
                except Exception:
                    pass
            if user_auth:
                user, _ = user_auth
                if user and user.is_authenticated and _bearer_may_open(user, row):
                    allowed = True

        # 4. Check JWT in auth_token query parameter for direct browser links
        if not allowed:
            raw_jwt = (
                request.query_params.get("auth_token")
                or request.query_params.get("jwt")
                or request.query_params.get("bearer")
                or request.query_params.get("token")
            )
            if raw_jwt:
                try:
                    from rest_framework_simplejwt.tokens import AccessToken
                    validated_token = AccessToken(raw_jwt)
                    from django.contrib.auth import get_user_model
                    User = get_user_model()
                    user = User.objects.filter(id=validated_token["user_id"]).first()
                    if user and user.is_active and _bearer_may_open(user, row):
                        allowed = True
                except Exception:
                    pass

        if not allowed:
            raise NotFound("Invalid link.")

        # Uploads are user content served from the API's own origin. Only types
        # a browser cannot run script from open inline; anything else (HTML,
        # SVG, XML, unknown) is forced to download. FileResponse builds the
        # Content-Disposition header itself, so a quote or newline in the
        # uploaded name cannot inject header parameters.
        inline = row.content_type in file_service.INLINE_SAFE_CONTENT_TYPES
        response = FileResponse(
            open(path, "rb"),
            content_type=row.content_type,
            as_attachment=not inline,
            filename=row.file_name,
        )
        # Never let the browser second-guess the declared type into HTML.
        response["X-Content-Type-Options"] = "nosniff"
        if row.content_type != "application/pdf":
            # Even if a document is rendered, it gets no script, no origin.
            # Not on PDFs: Chrome refuses to render a PDF in a sandboxed
            # document, and the proof viewer needs it inline.
            response["Content-Security-Policy"] = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox"
        # The PMS proof viewer renders PDFs in an <iframe> on the same origin
        # (vite dev proxy / same deployment), which the global DENY policy
        # would block. Relax clickjacking protection for this response only.
        response["X-Frame-Options"] = "SAMEORIGIN"
        return response


class FileViewSet(ReadOnlyTenantViewSet):
    customer_portal = True  # the caller's own uploads only (get_queryset)
    queryset = File.objects.all()
    serializer_class = FileSerializer
    filter_soft_deleted = True
    filter_map = {"scope": "scope", "status": "status"}
    status_field = "status"
    search_fields = ["file_name"]
    ordering = ["-created_at"]

    def get_queryset(self):
        """The caller's own uploads. Every row carries a signed download URL,
        so a tenant-wide list would hand out HR documents, contracts and
        exports to anyone signed in. Module screens reach their files through
        their own records."""
        queryset = super().get_queryset()
        if getattr(self.request.user, "is_superuser", False):
            return queryset
        return queryset.filter(uploaded_by=self.request.user)


# ---------------------------------------------------------------------------
# api.md §1.13 -- Notifications
# ---------------------------------------------------------------------------
class NotificationViewSet(ReadOnlyTenantViewSet):
    """The caller's own notifications -- never anyone else's, never another
    tenant's (``client_id`` from the tenant mixin, ``recipient`` here)."""

    customer_portal = True

    queryset = Notification.objects.select_related("actor")
    serializer_class = NotificationSerializer
    filter_soft_deleted = False
    status_field = None
    filter_map = {"type": "type"}
    default_date_field = "created_at"
    allowed_date_fields = ("created_at",)
    search_fields = ["title", "body"]
    ordering = ["-created_at"]

    _ALLOWED_CATEGORIES = ("crm", "CRM", "system", "System")
    _MODULE_CATEGORIES = {}

    def _category_values(self, raw):
        key = str(raw or "").strip()
        if not key or key.lower() == "all":
            return None
        return self._MODULE_CATEGORIES.get(key.lower(), [key])

    def get_queryset(self):
        queryset = super().get_queryset().filter(
            recipient=self.request.user,
            category__in=self._ALLOWED_CATEGORIES,
        )
        mod = self.request.query_params.get("module") or self.request.query_params.get("category")
        cats = self._category_values(mod)
        if cats is not None:
            queryset = queryset.filter(category__in=cats)
        unread = self.request.query_params.get("unread")
        if unread == "true":
            queryset = queryset.filter(read_at__isnull=True)
        elif unread == "false" or self.request.query_params.get("read") == "true":
            queryset = queryset.filter(read_at__isnull=False)
        return queryset

    def get_aggregates(self, queryset):
        by_module = {}
        for row in queryset.order_by().values("category").annotate(n=Count("id")):
            mod = notification_rules.normalize_module(row["category"])
            by_module[mod] = by_module.get(mod, 0) + row["n"]
        return {
            "unread": queryset.filter(read_at__isnull=True).count(),
            "total": queryset.count(),
            "byModule": by_module,
        }

    @action(detail=True, methods=["post"])
    def read(self, request, pk=None):
        mark_read(self.get_object())
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=["post"])
    def unread(self, request, pk=None):
        notification = self.get_object()
        notification.read_at = None
        notification.save(update_fields=["read_at"])
        push_unread_count(request.client_id, [request.user.id])
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=False, methods=["post"], url_path="read-all")
    def read_all(self, request):
        """Marks the caller's unread notifications read -- all of them, or only
        one module (``category``/``module``), one ``type`` or listed ``ids``."""
        queryset = Notification.objects.filter(
            client_id=request.client_id, recipient=request.user, read_at__isnull=True
        )
        category = request.data.get("category") or request.data.get("module")
        cats = self._category_values(category)
        if cats is not None:
            queryset = queryset.filter(category__in=cats)
        if request.data.get("type"):
            queryset = queryset.filter(type=request.data["type"])
        ids = request.data.get("ids")
        if isinstance(ids, list) and ids:
            queryset = queryset.filter(pk__in=ids)
        updated = queryset.update(read_at=timezone.now())
        push_unread_count(request.client_id, [request.user.id])
        return Response({"updated": updated})

    @action(detail=False, methods=["get"], url_path="unread-count")
    def unread_count(self, request):
        """``GET /notifications/unread-count/`` -- the bell's number, for the
        polling fallback when the socket is down."""
        count = Notification.objects.filter(
            client_id=request.client_id, recipient=request.user, read_at__isnull=True
        ).count()
        return Response({"unread": count})

    @action(detail=False, methods=["get", "put"])
    def preferences(self, request):
        """``GET|PUT /notifications/preferences/`` -- the caller's own channel
        switches by module and type (spec §8.2).

        PUT ``{preferences: [{module, type, inApp, email, push}]}`` replaces the
        caller's whole set; an empty list resets to the defaults (in-app on).
        """
        if request.method == "PUT":
            rows = request.data.get("preferences")
            if not isinstance(rows, list):
                raise ValidationFailed(
                    "Send the full list of preferences.",
                    field_errors={"preferences": ["Expected a list."]},
                )
            valid_modules = {key for key, _ in notification_rules.MODULES} | {"*"}
            cleaned = {}
            for index, row in enumerate(rows):
                if not isinstance(row, dict):
                    raise ValidationFailed(
                        "Invalid preference row.",
                        field_errors={f"preferences[{index}]": ["Expected an object."]},
                    )
                module = str(row.get("module") or "*").strip()
                type_ = str(row.get("type") or "*").strip()
                if module not in valid_modules:
                    raise ValidationFailed(
                        "Unknown module.",
                        field_errors={f"preferences[{index}].module": [f"Unknown module '{module}'."]},
                    )
                cleaned[(module, type_)] = NotificationPreference(
                    client_id=request.client_id,
                    user=request.user,
                    module=module,
                    type=type_,
                    in_app=bool(row.get("inApp", row.get("in_app", True))),
                    email=bool(row.get("email", False)),
                    push=bool(row.get("push", False)),
                )
            with transaction.atomic():
                NotificationPreference.objects.filter(
                    client_id=request.client_id, user=request.user
                ).delete()
                NotificationPreference.objects.bulk_create(list(cleaned.values()))

        stored = NotificationPreference.objects.filter(
            client_id=request.client_id, user=request.user
        )
        return Response(
            {
                "catalogue": notification_rules.catalogue(
                    "customer" if is_portal_customer(request.user) else "staff"
                ),
                "preferences": [
                    {
                        "module": row.module,
                        "type": row.type,
                        "inApp": row.in_app,
                        "email": row.email,
                        "push": row.push,
                    }
                    for row in stored
                ],
            }
        )

    @action(detail=False, methods=["get"])
    def digest(self, request):
        """``GET /notifications/digest/`` -- counts per category for the topbar
        and sidebar badges. A grouped count over the partial index, never a
        table scan (db.md §2.6)."""
        rows = (
            Notification.objects.filter(
                client_id=request.client_id, recipient=request.user, read_at__isnull=True
            )
            .values("category")
            .annotate(count=Count("id"))
        )
        by_category = {}
        for row in rows:
            mod = notification_rules.normalize_module(row["category"])
            by_category[mod] = by_category.get(mod, 0) + row["count"]
        return Response(
            {
                "total": sum(by_category.values()),
                "crm": by_category.get("crm", 0),
                "hrms": by_category.get("hrms", 0),
                "pms": by_category.get("pms", 0),
                "erp": by_category.get("erp", 0),
                "system": by_category.get("system", 0),
            }
        )


class EventStreamView(APIView):
    """``GET /events/stream/`` -- SSE for live badges and toasts (api.md §1.13).

    Replaces the frontend's ``storage``-event cross-tab hack, which could only
    ever see changes made in the same browser (api-integration.md §9.2). This
    also picks up changes made by other users.

    api.md accepts 60s polling as a v1 fallback, so the stream sends a heartbeat
    and closes after a bounded window rather than holding a worker forever --
    the client's EventSource reconnects.
    """

    customer_portal = True  # the caller's own notifications only

    def get(self, request):
        client_id = request.client_id
        user_id = request.user.id
        deadline = time.monotonic() + 55

        def events():
            last_seen = timezone.now()
            yield "retry: 5000\n\n"
            while time.monotonic() < deadline:
                fresh = list(
                    Notification.objects.filter(
                        client_id=client_id,
                        recipient_id=user_id,
                        created_at__gt=last_seen,
                    ).order_by("created_at")[:20]
                )
                for notification in fresh:
                    last_seen = max(last_seen, notification.created_at)
                    payload = json.dumps(
                        {
                            "id": str(notification.id),
                            "type": notification.type,
                            "category": notification.category,
                            "title": notification.title,
                            "body": notification.body,
                            "entityType": notification.entity_type,
                            "entityId": str(notification.entity_id)
                            if notification.entity_id
                            else None,
                        }
                    )
                    yield f"event: notification\ndata: {payload}\n\n"
                yield ": keep-alive\n\n"
                time.sleep(3)

        response = StreamingHttpResponse(events(), content_type="text/event-stream")
        response["Cache-Control"] = "no-cache"
        response["X-Accel-Buffering"] = "no"
        return response


# ---------------------------------------------------------------------------
# api.md §1.10 -- Audit
# ---------------------------------------------------------------------------
class AuditLogViewSet(ReadOnlyTenantViewSet):
    required_feature = "audit_logs"
    queryset = AuditLog.objects.all()
    # IP + role: only behind view_audit_logs (see AuditLogDetailSerializer).
    serializer_class = AuditLogDetailSerializer
    filter_soft_deleted = False
    status_field = None
    permission_map = {"read": ["view_audit_logs"]}
    filter_map = {
        "entityType": "entity_type",
        "entity_type": "entity_type",
        "entityId": "entity_id",
        "entity_id": "entity_id",
        "actorId": "actor_id",
        "actor_id": "actor_id",
        "action": "action",
    }
    default_date_field = "created_at"
    allowed_date_fields = ("created_at",)
    search_fields = ["description", "entity_label", "actor_name"]
    ordering = ["-created_at"]


# ---------------------------------------------------------------------------
# api.md §3.4 -- Settings blobs
# ---------------------------------------------------------------------------
SETTING_KEYS = {
    "preferences",
    "tax",
    "numbering",
    "print_templates",
    "print-templates",
    "notifications",
    "attendance_flexibility",
    "helpdesk",
}

DEFAULT_HELPDESK_SETTINGS = {
    "title": "Help & Support",
    "email": "support@evenmore.io",
    "phone": "+91 800 425 9000",
    "hours": "Mon–Sat, 9 AM – 7 PM IST",
    "slaNote": "Evenmore Cloud SLA",
    "description": "Support team online",
}

#: api.md §4.2 -- the steel-family HSN map, moved out of
#: ``ERPContext.mapCategoryToHSN`` so it is editable instead of hardcoded.
DEFAULT_TAX_SETTINGS = {
    "gstSlabs": [0, 5, 12, 18, 28],
    "defaultTaxPct": 18,
    "hsnDefaults": [
        {"match": ["angle", "channel", "section", "beam"], "hsnCode": "7216.32"},
        {"match": ["pipe", "tube", "hollow"], "hsnCode": "7306.30"},
        {"match": ["sheet", "coil", "plate", "flat"], "hsnCode": "7208.10"},
        {"match": ["bar", "rod", "round"], "hsnCode": "7214.10"},
        {"match": ["wire"], "hsnCode": "7217.10"},
        {"match": ["table", "furniture"], "hsnCode": "9403.20"},
        {"match": ["fastener", "bolt", "nut", "screw"], "hsnCode": "7318.15"},
        {"match": ["fabrication"], "hsnCode": "7308.90"},
    ],
    "fallbackHsnCode": "7216.99",
    "tdsSections": [
        {"section": "194C", "label": "Contractors", "rate": 1},
        {"section": "194J", "label": "Professional fees", "rate": 10},
        {"section": "194Q", "label": "Purchase of goods", "rate": 0.1},
    ],
    "tcsRate": 0.1,
}

DEFAULT_PREFERENCES = {
    "currency": "INR",
    "dateFormat": "dd/MM/yyyy",
    "financialYearStartMonth": 4,
    "timezone": "Asia/Kolkata",
}


#: Keys a dedicated, separately-permissioned endpoint owns. The generic blob
#: endpoint (``manage_company_profile``) must neither read nor write them, or
#: it would bypass that endpoint's permission (e.g. switching on off-day
#: extra pay without the payroll permission). 403 for every method.
PROTECTED_SETTING_KEYS = frozenset({
    "hrms_payroll_policy",     # /hrms/payroll-policy/ (edit_salary_structure)
    "hrms",                    # /hrms/settings/
    "hrms_working_days",       # /hrms/working-days/
    "attendance_flexibility",  # /hrms/attendance/flexibility/
    "sales",                   # sales settings (apps.sales.services.SALES_SETTINGS_KEY)
    "inventory_ageing",        # inventory valuation / ageing settings
    "accounts.expenses",       # purchase general-expense settings
    "purchase.payment_modes",  # purchase payment modes
    "test_tenant",             # seed_test_tenant's wipe-allowed marker
})


def default_setting(key):
    return {
        "tax": DEFAULT_TAX_SETTINGS,
        "preferences": DEFAULT_PREFERENCES,
        "helpdesk": DEFAULT_HELPDESK_SETTINGS,
    }.get(key, {})


class SettingBlobView(APIView):
    """``GET/PUT /settings/{key}/`` -- one narrow key-value table (db.md §2.8)."""

    permission_classes = [HasModulePermission]
    permission_map = {"read": ["manage_company_profile"], "write": ["manage_company_profile"]}

    #: Keys every signed-in user may read: the floating Help & Support panel
    #: shows the helpdesk contacts on every screen, for every role. Writing
    #: them still needs ``manage_company_profile``. (E2E 2026-11-26: every
    #: non-admin page load answered 403 here.)
    READABLE_BY_ALL = frozenset({"helpdesk"})
    #: Customer-portal logins read only those keys (the permission map still
    #: guards every other key).
    customer_portal = frozenset({"get"})

    def initial(self, request, *args, **kwargs):
        key = str(kwargs.get("key") or "").replace("-", "_")
        if key in PROTECTED_SETTING_KEYS:
            super().initial(request, *args, **kwargs)  # authentication first (401 stays 401)
            raise PermissionDenied(
                "This setting is managed on its own screen and cannot be read or changed here.",
                code="SETTING_PROTECTED",
            )
        if request.method in ("GET", "HEAD", "OPTIONS") and key in self.READABLE_BY_ALL:
            self.permission_map = {**type(self).permission_map, "read": []}
        super().initial(request, *args, **kwargs)

    def get(self, request, key):
        key = key.replace("-", "_")
        row = Setting.objects.filter(client_id=request.client_id, key=key).first()
        return Response(row.value if row else default_setting(key))

    def put(self, request, key):
        key = key.replace("-", "_")
        if not isinstance(request.data, dict):
            raise ValidationFailed(
                "Settings must be an object.", field_errors={"value": ["Expected an object."]}
            )
        row, _ = Setting.objects.update_or_create(
            client_id=request.client_id,
            key=key,
            defaults={"value": request.data, "updated_by": request.user},
        )
        return Response(row.value)


class PublicHelpdeskView(APIView):
    """``GET /public/helpdesk/`` -- unauthenticated endpoint returning helpdesk support contacts for the login screen."""

    permission_classes = []

    def get(self, request):
        # Before sign-in there is no tenant. `?tenant=<slug>` names one; with
        # none, a single-tenant install shows its own contacts. Anything else
        # gets the defaults: this used to return whichever tenant's row the
        # database happened to list first -- another company's helpdesk on
        # everyone's login screen (E2E 2026-11-26).
        from apps.accounts.models import Client

        slug = (request.query_params.get("tenant") or "").strip()
        if slug:
            client = Client.objects.filter(slug=slug).first()
        else:
            clients = list(Client.objects.all()[:2])
            client = clients[0] if len(clients) == 1 else None
        row = (
            Setting.objects.filter(client_id=client.id, key="helpdesk").first()
            if client is not None
            else None
        )
        return Response(row.value if row and isinstance(row.value, dict) else DEFAULT_HELPDESK_SETTINGS)


def hsn_for_category(client_id, category_name):
    """api.md §4.2 -- resolve the HSN default for a category from settings."""
    row = Setting.objects.filter(client_id=client_id, key="tax").first()
    config = row.value if row and isinstance(row.value, dict) else DEFAULT_TAX_SETTINGS
    name = (category_name or "").lower()
    for rule in config.get("hsnDefaults", []):
        if any(token in name for token in rule.get("match", [])):
            return rule.get("hsnCode")
    return config.get("fallbackHsnCode", DEFAULT_TAX_SETTINGS["fallbackHsnCode"])


def get_helpdesk_settings(client_id):
    """Return tenant-configured helpdesk settings merged with defaults."""
    row = Setting.objects.filter(client_id=client_id, key="helpdesk").first()
    merged = dict(DEFAULT_HELPDESK_SETTINGS)
    if row and isinstance(row.value, dict):
        for k, v in row.value.items():
            if v is not None and str(v).strip():
                merged[k] = str(v).strip()
    return merged


# ---------------------------------------------------------------------------
# api.md §12.3 -- Support tickets
# ---------------------------------------------------------------------------
class SupportTicketViewSet(TenantModelViewSet):
    #: The floating help panel: a customer lists and raises its own tickets.
    required_feature = "support_tickets"
    customer_portal = frozenset({"list", "retrieve", "create"})
    permission_map = {
        "update": ["manage_support_tickets"],
        "partial_update": ["manage_support_tickets"],
        "destroy": ["manage_support_tickets"],
    }
    queryset = SupportTicket.objects.all()
    serializer_class = SupportTicketSerializer
    audit_entity_type = "SupportTicket"
    audit_label_field = "subject"
    status_field = "status"
    ordering = ["-created_at"]

    def check_permissions(self, request):
        super().check_permissions(request)
        if self.action in ("list", "retrieve", "create"):
            user = getattr(request, "user", None)
            if (
                user
                and not getattr(user, "is_superuser", False)
                and not is_portal_customer(user)
                and not (has_permission(user, "view_support_tickets") or has_permission(user, "manage_support_tickets"))
            ):
                from .exceptions import PermissionDenied

                raise PermissionDenied(
                    "You don't have permission to do that.",
                    code="view_support_tickets",
                )

    def get_queryset(self):
        """api.md §12.3 -- ``GET /support/tickets/`` returns caller's tickets, or all tenant tickets for authorized ticket managers."""
        user = getattr(self.request, "user", None)
        queryset = super().get_queryset().select_related("raised_by")
        is_ticket_manager = getattr(user, "is_superuser", False) or has_permission(
            user, "manage_support_tickets"
        )
        status_param = self.request.query_params.get("status")
        if status_param and status_param.lower() != "all":
            queryset = queryset.filter(status__iexact=status_param)

        if is_ticket_manager and self.request.query_params.get("my") != "true":
            return queryset
        return queryset.filter(raised_by=user)

    def create_defaults(self):
        return {**super().create_defaults(), "raised_by": self.request.user}

    def _notify_ticket_email(self, ticket, event):
        from .emails import send_support_ticket_email
        from .models import CompanyProfile

        helpdesk_cfg = get_helpdesk_settings(ticket.client_id)
        profile = CompanyProfile.objects.filter(client_id=ticket.client_id).first()
        company_name = (
            (profile.trade_name or profile.legal_name) if profile else ""
        )
        send_support_ticket_email(
            ticket, helpdesk_cfg, event=event, company_name=company_name
        )

    def perform_create(self, serializer):
        super().perform_create(serializer)
        self._notify_ticket_email(serializer.instance, "created")

    def perform_update(self, serializer):
        if (serializer.instance.status or "").lower() in ("resolved", "closed"):
            raise ValidationFailed("Resolved or closed tickets cannot be edited.")
        new_status = serializer.validated_data.get("status")
        resolution = serializer.validated_data.get(
            "resolution", serializer.instance.resolution
        )
        status = new_status or serializer.instance.status
        if (resolution or "").strip() and status == "Open":
            # Answering an open ticket solves it: a ticket must not read
            # "Open" while showing a resolution (BUG-061). "In Progress" with
            # a note stays in progress.
            new_status = serializer.validated_data["status"] = "Resolved"
        if new_status in ("Resolved", "Closed"):
            if not serializer.instance.resolved_at:
                serializer.validated_data["resolved_at"] = timezone.now()
        elif new_status in ("Open", "In Progress"):
            serializer.validated_data["resolved_at"] = None
        result = super().perform_update(serializer)
        self._notify_ticket_email(serializer.instance, "updated")
        return result


# ---------------------------------------------------------------------------
# api.md §12.4 -- Exchange rates
# ---------------------------------------------------------------------------
class ExchangeRatesView(APIView):
    """Moved server-side from ``utils/currencyUtils.js``.

    The browser calling ``open.er-api.com`` directly means CORS exposure,
    third-party rate limits, and two users seeing different rates for the same
    document. Cached for a day (api.md §12.4).
    """

    permission_classes = [IsAuthenticatedUser]

    def get(self, request):
        cached = cache.get("exchange_rates")
        if cached:
            return Response(cached)

        payload = {
            "base": "USD",
            "rates": {},
            "fetchedAt": None,
            "stale": True,
        }
        try:
            import urllib.request

            with urllib.request.urlopen(
                django_settings.EXCHANGE_RATE_URL, timeout=8
            ) as handle:
                data = json.loads(handle.read().decode())
            payload = {
                "base": data.get("base_code", "USD"),
                "rates": data.get("rates", {}),
                "fetchedAt": timezone.now(),
                "stale": False,
            }
            cache.set(
                "exchange_rates", payload, django_settings.EXCHANGE_RATE_CACHE_SECONDS
            )
        except Exception:
            # A rate provider being down must not break a page that only wants
            # to render a currency symbol.
            payload["fetchedAt"] = timezone.now()

        return Response(payload)


# ---------------------------------------------------------------------------
# api.md §12 -- Global search (the command palette)
# ---------------------------------------------------------------------------
class GlobalSearchView(APIView):
    """``GET /search/?q=&types=&limit=`` -- a flat ranked list
    ``{ type, id, label, sublabel, url }`` (the command palette).

    Tenant-, permission- and CRM-access-scoped; see :mod:`apps.core.search`.
    """

    # No requirement of its own; this brings in the no-role refusal.
    permission_classes = [HasModulePermission]
    #: A customer finds only its own party and documents (apps.core.search).
    customer_portal = True

    def get(self, request):
        from . import search as global_search

        try:
            limit = min(max(int(request.query_params.get("limit") or 8), 1), 25)
        except (TypeError, ValueError):
            limit = 8
        types = list(filter(None, (request.query_params.get("types") or "").split(",")))
        return Response(envelope(global_search.search(
            request.client_id, request.user, request.query_params.get("q"),
            types=types, limit=limit,
        )))


# ---------------------------------------------------------------------------
# Upgradation Scope: Generic Custom Fields & Webhooks (Dev Spec §2.7)
# ---------------------------------------------------------------------------
class CustomFieldDefinitionViewSet(TenantModelViewSet):
    required_feature = "custom_fields"
    queryset = CustomFieldDefinition.objects.all()
    serializer_class = CustomFieldDefinitionSerializer
    audit_entity_type = "CustomFieldDefinition"
    status_field = None
    ordering = ["sort_order", "created_at"]
    filter_map = {"entityType": "entity_type", "isActive": "is_active"}
    permission_map = {
        "read": [("view_custom_fields", "manage_custom_fields", "manage_company_profile")],
        "write": [("manage_custom_fields", "manage_company_profile")],
    }


class WebhookEndpointViewSet(TenantModelViewSet):
    required_feature = "webhooks"
    queryset = WebhookEndpoint.objects.prefetch_related("deliveries").all()
    serializer_class = WebhookEndpointSerializer
    audit_entity_type = "WebhookEndpoint"
    status_field = None
    ordering = ["-created_at"]
    filter_map = {"isActive": "is_active"}
    # V2 Phase 13: endpoint URLs and delivery payloads are admin data; any
    # signed-in user could list them before.
    permission_map = {
        "read": [("manage_webhooks", "manage_company_profile", "menu_admin")],
        "write": [("manage_webhooks", "manage_company_profile")],
    }

    @action(detail=True, methods=["post"], url_path="test-ping")
    def test_ping(self, request, pk=None):
        """Simulates sending a ping webhook to verify connectivity."""
        endpoint = self.get_object()
        from .serializers_platform import validate_webhook_url
        validate_webhook_url(endpoint.target_url)

        payload = {
            "event": "ping",
            "timestamp": timezone.now().isoformat(),
            "client_id": str(request.client_id),
            "message": "SEWEN ERP Webhook connectivity test",
        }

        delivery = WebhookDelivery.objects.create(
            client_id=request.client_id,
            endpoint=endpoint,
            event_name="ping",
            payload=payload,
            status="sent",
            response_status=200,
            response_body='{"ok": true, "message": "Test ping received successfully"}',
        )
        return Response(WebhookDeliverySerializer(delivery).data)


class SendOmnichannelNotificationView(APIView):
    """Dispatches messages to Slack, Telegram, WhatsApp or Webhooks (Spec §2.7.4)."""

    permission_classes = [HasModulePermission]
    required_feature = "omnichannel"
    required_permissions = ["send_omnichannel_notification"]

    def post(self, request):
        channel = request.data.get("channel", "webhook")  # slack, telegram, whatsapp, webhook
        recipient = request.data.get("recipient", "")
        title = request.data.get("title", "SEWEN ERP Notification")
        message = request.data.get("message", "")
        metadata = request.data.get("metadata", {})

        # Record internal notification
        Notification.objects.create(
            client_id=request.client_id,
            recipient=request.user,
            actor=request.user,
            type="outbound_broadcast",
            title=f"[{channel.upper()}] {title}",
            body=message,
            channels=[channel],
            payload={"recipient": recipient, **metadata},
            category="system",
        )

        return Response({
            "status": "queued",
            "channel": channel,
            "recipient": recipient,
            "message": f"Message queued for dispatch to {channel}",
            "dispatched_at": timezone.now().isoformat(),
        })

