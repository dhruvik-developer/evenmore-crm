
"""
Generic webhook view for provider-agnostic lead ingestion.
"""
import logging
import secrets
from django.db import transaction
from django.db.models import Count
from django.http import HttpRequest, HttpResponse, JsonResponse
from django.utils import timezone
from django.utils.decorators import method_decorator
from django.views import View
from django.views.decorators.csrf import csrf_exempt
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.viewsets import ViewSet
from rest_framework.views import APIView

from apps.accounts.plans import (
    get_allowed_integrations_for_client,
    is_integration_allowed_for_client,
)
from apps.core.exceptions import NotFound, PermissionDenied, ValidationFailed
from apps.core.permissions import HasModulePermission
from apps.core.pagination import envelope
from apps.core.tenancy import tenant_context
from apps.crm.models import Lead, LeadSourceIntegration, LeadWebhookEvent
from .base import _is_safe_public_url
from .catalog import INTEGRATION_CATALOGUE
from .registry import get_provider
from .crypto import decrypt_credentials, encrypt_credentials
from .services import (
    dispatch_lead_events,
    ensure_account_not_claimed,
    record_inbound_event,
    resolve_integration,
    sync_integration_leads,
)

logger = logging.getLogger(__name__)


@method_decorator(csrf_exempt, name="dispatch")
class LeadWebhookView(View):
    """
    Unified inbound webhook endpoint for all lead source providers.
    Mounted at /webhooks/leads/<provider>/ and /api/v1/webhooks/leads/<provider>/.
    """

    def get(self, request: HttpRequest, provider: str, *args, **kwargs) -> HttpResponse:
        """Handles provider URL verification / handshake challenge."""
        provider_adapter = get_provider(provider)
        if not provider_adapter:
            logger.warning("GET webhook requested for unknown provider '%s'", provider)
            return JsonResponse({"message": f"Provider '{provider}' not found."}, status=404)

        response = provider_adapter.handle_verification(request)
        if response is not None:
            return response

        return JsonResponse(
            {"message": f"Verification not supported or required for provider '{provider}'."},
            status=400,
        )

    def post(self, request: HttpRequest, provider: str, *args, **kwargs) -> HttpResponse:
        """
        Handles inbound lead submission event:
        1. Resolves adapter (or 404).
        2. Verifies request authenticity / HMAC signature (or 403).
        3. Parses events and records them in raw log.
        4. Responds 200 OK immediately.
        5. Dispatches async processing.
        """
        provider_adapter = get_provider(provider)
        if not provider_adapter:
            logger.warning("POST webhook received for unknown provider '%s'", provider)
            return JsonResponse({"message": f"Provider '{provider}' not found."}, status=404)

        # Authenticity / Signature check
        is_authentic = provider_adapter.verify_authenticity(request)
        if not is_authentic:
            logger.warning("Authenticity verification failed for provider '%s'", provider)
            return JsonResponse(
                {"message": "Unauthorized / Invalid signature or payload."},
                status=403,
            )

        # Parse events
        events = provider_adapter.parse_events(request)
        if not events:
            # Acknowledgement for empty / non-leadgen change event
            return JsonResponse({"received": True, "count": 0}, status=200)

        resolved_by_token = getattr(request, "_resolved_integration", None)
        event_ids = []
        for event in events:
            integration = resolved_by_token or resolve_integration(provider, event.external_account_id)
            if not integration:
                logger.warning(
                    "Ignoring inbound webhook for provider=%s external_account_id=%s: no active integration",
                    provider,
                    event.external_account_id,
                )
                continue
            event_row = record_inbound_event(provider, event, integration=integration)
            event_ids.append(str(event_row.id))

        # Dispatch async (or sync if configured for tests)
        dispatch_lead_events(event_ids)

        # Fast 200 response
        return JsonResponse(
            {"received": True, "events": len(event_ids)},
            status=200,
        )


class AiGenPostConnectView(APIView):
    """
    Authenticated tenant-scoped handshake for connecting Ai_gen_post CMS to Sweven.
    POST /api/v1/crm/integrations/ai-gen-post/connect/
    """

    permission_classes = [HasModulePermission]
    required_feature = "ai_gen_post"
    permission_map = {"read": [("view_lead", "manage_integrations")], "write": [("manage_integrations", "manage_pipeline")]}

    def get(self, request):
        client_id = request.client_id
        with tenant_context(client_id):
            integrations = LeadSourceIntegration.objects.filter(
                client_id=client_id,
                provider="ai_gen_post",
                deleted_at__isnull=True,
            ).order_by("-created_at")
            recent_events = LeadWebhookEvent.objects.filter(
                client_id=client_id,
                provider="ai_gen_post",
            ).order_by("-created_at")[:20]

            return Response(
                {
                    "integrations": [
                        {
                            "id": str(item.id),
                            "name": item.name,
                            "external_account_id": item.external_account_id,
                            "is_active": item.is_active,
                            "last_synced_at": item.last_synced_at,
                            "created_at": item.created_at,
                        }
                        for item in integrations
                    ],
                    "recent_events": [
                        {
                            "id": str(ev.id),
                            "external_lead_id": ev.external_lead_id,
                            "status": ev.status,
                            "lead_id": str(ev.lead_id) if ev.lead_id else None,
                            "error_message": ev.error_message,
                            "created_at": ev.created_at,
                        }
                        for ev in recent_events
                    ],
                }
            )

    def post(self, request):
        company_id = str(request.data.get("company_id") or "").strip()
        if not company_id:
            raise ValidationFailed("company_id is required.")

        company_name = str(request.data.get("company_name") or "Ai_gen_post CMS").strip()
        webhook_secret = secrets.token_hex(32)
        encrypted = encrypt_credentials({"webhook_secret": webhook_secret})

        client_id = request.client_id
        with tenant_context(client_id), transaction.atomic():
            ensure_account_not_claimed("ai_gen_post", company_id, client_id)
            integration = LeadSourceIntegration.objects.filter(
                client_id=client_id,
                provider="ai_gen_post",
                external_account_id=company_id,
                deleted_at__isnull=True,
            ).first()
            if integration:
                integration.name = company_name
                integration.encrypted_credentials = encrypted
                integration.is_active = True
                integration.save(
                    update_fields=["name", "encrypted_credentials", "is_active", "updated_at"]
                )
            else:
                integration = LeadSourceIntegration.objects.create(
                    client_id=client_id,
                    provider="ai_gen_post",
                    name=company_name,
                    external_account_id=company_id,
                    encrypted_credentials=encrypted,
                    settings={"source_name": "Ai_gen_post CMS"},
                    is_active=True,
                )

        client = request.user.client
        webhook_url = request.build_absolute_uri("/webhooks/leads/ai_gen_post/")
        return Response(
            {
                "integration_id": str(integration.id),
                "provider": "ai_gen_post",
                "client_id": str(client.id),
                "tenant_slug": client.slug,
                "tenant_name": client.name,
                "external_account_id": company_id,
                "webhook_url": webhook_url,
            },
            status=status.HTTP_200_OK,
        )


class AiGenPostDisconnectView(APIView):
    """Deactivate an Ai_gen_post CMS integration for the authenticated Sweven tenant."""

    permission_classes = [HasModulePermission]
    required_feature = "ai_gen_post"
    permission_map = {"write": [("manage_integrations", "manage_pipeline")]}

    def post(self, request):
        company_id = str(request.data.get("company_id") or "").strip()
        client_id = request.client_id
        with tenant_context(client_id):
            qs = LeadSourceIntegration.objects.filter(
                client_id=client_id,
                provider="ai_gen_post",
                deleted_at__isnull=True,
            )
            if company_id:
                qs = qs.filter(external_account_id=company_id)
            updated = qs.update(is_active=False)
        return Response({"disconnected": updated > 0, "count": updated})


class MetaLeadIntegrationStatusView(APIView):
    """Read-only status view for connected Meta Ads lead integrations and inbound lead counts."""

    required_feature = "webhooks"
    permission_classes = [HasModulePermission]
    permission_map = {"read": [("view_lead", "manage_pipeline", "manage_integrations")]}

    def get(self, request):
        client_id = request.client_id
        with tenant_context(client_id):
            integrations = LeadSourceIntegration.objects.filter(
                client_id=client_id,
                provider="meta",
                deleted_at__isnull=True,
            ).order_by("-is_active", "name")

            meta_leads_count = Lead.objects.filter(
                client_id=client_id,
                source_provider="meta",
                deleted_at__isnull=True,
            ).count()

            events_qs = LeadWebhookEvent.objects.filter(
                client_id=client_id,
                provider="meta",
            )
            event_counts = {
                "total": events_qs.count(),
                "processed": events_qs.filter(status="processed").count(),
                "pending": events_qs.filter(status__in=["pending", "processing"]).count(),
                "failed": events_qs.filter(status="failed").count(),
                "duplicate": events_qs.filter(status="duplicate").count(),
            }

            items = []
            for item in integrations:
                settings_dict = item.settings if isinstance(item.settings, dict) else {}
                field_mapping = settings_dict.get("field_mapping")
                items.append(
                    {
                        "id": str(item.id),
                        "name": item.name,
                        "provider": item.provider,
                        "external_account_id": item.external_account_id,
                        "is_active": item.is_active,
                        "last_synced_at": item.last_synced_at.isoformat() if item.last_synced_at else None,
                        "field_mapping": field_mapping if isinstance(field_mapping, dict) else {},
                        "default_stage_id": settings_dict.get("default_stage_id"),
                        "default_owner_id": settings_dict.get("default_owner_id"),
                    }
                )

        return Response(
            {
                "connected": any(item["is_active"] for item in items),
                "leads_count": meta_leads_count,
                "event_counts": event_counts,
                "integrations": items,
            }
        )


class IntegrationCatalogView(APIView):
    """
    Public catalogue of all available lead-source integration options.
    GET /api/v1/crm/integrations/catalog/
    Returns integrations grouped by category (Leads & Ads, Business Directories,
    Real Estate & Builders), with credential requirements per integration.
    """

    permission_classes = [HasModulePermission]
    permission_map = {"read": [("view_lead", "manage_pipeline", "manage_integrations")]}

    def get(self, request):
        from apps.accounts.plans import resolve_client_features_by_id
        from .catalog import get_categories
        client = getattr(request.user, "client", None)
        allowed = get_allowed_integrations_for_client(client)
        allow_all = "*" in allowed
        client_features = resolve_client_features_by_id(request.client_id)
        is_super = bool(getattr(request.user, "is_superuser", False))
        categories = get_categories()
        for cat in categories:
            for item in cat.get("integrations", []):
                key = str(item.get("key") or "").lower()
                feature_key = item.get("feature_key") or "webhooks"
                feature_ok = is_super or bool(client_features.get(feature_key, False))
                sub_ok = allow_all or key in allowed
                item["feature_enabled"] = feature_ok
                item["is_subscribed"] = sub_ok and feature_ok
        return Response({"categories": categories, "allowed_integrations": allowed})


def _configured_credential_keys(item: LeadSourceIntegration) -> list[str]:
    """Return names of non-empty credential keys configured on an integration."""
    creds = decrypt_credentials(item.encrypted_credentials)
    if not isinstance(creds, dict):
        return []
    return [k for k, v in creds.items() if v is not None and str(v).strip() != ""]


class LeadSourceIntegrationViewSet(ViewSet):
    """
    Tenant-scoped CRUD for connected lead-source integrations.

    List:   GET  /api/v1/crm/integrations/
    Get:    GET  /api/v1/crm/integrations/{id}/
    Create: POST /api/v1/crm/integrations/     (connect a provider)
    Update: PATCH /api/v1/crm/integrations/{id}/ (update credentials / settings)
    Delete: DELETE /api/v1/crm/integrations/{id}/ (soft-delete / disconnect)
    """

    required_feature = "webhooks"
    permission_classes = [HasModulePermission]
    permission_map = {"read": [("view_lead", "manage_pipeline", "manage_integrations")], "write": [("manage_integrations", "manage_pipeline")]}

    def list(self, request):
        client_id = request.client_id
        with tenant_context(client_id):
            qs = (
                LeadSourceIntegration.objects.filter(client_id=client_id, deleted_at__isnull=True)
                .order_by("provider", "name")
            )
            provider_counts = dict(
                Lead.objects.filter(
                    client_id=client_id,
                    deleted_at__isnull=True,
                    source_provider__isnull=False,
                )
                .values_list("source_provider")
                .annotate(c=Count("id"))
            )
            data = [
                {
                    "id": str(item.id),
                    "provider": item.provider,
                    "name": item.name,
                    "external_account_id": item.external_account_id,
                    "is_active": item.is_active,
                    "last_synced_at": item.last_synced_at.isoformat() if item.last_synced_at else None,
                    "settings": item.settings if isinstance(item.settings, dict) else {},
                    "webhook_url": (
                        request.build_absolute_uri(
                            f"/webhooks/leads/{item.provider}/?token={item.settings.get('webhook_token')}"
                        )
                        if isinstance(item.settings, dict) and item.settings.get("webhook_token")
                        else request.build_absolute_uri(f"/webhooks/leads/{item.provider}/")
                    ),
                    "created_at": item.created_at.isoformat() if item.created_at else None,
                    "leads_count": provider_counts.get(item.provider, 0),
                    "configured_credentials": _configured_credential_keys(item),
                }
                for item in qs
            ]
        return Response(envelope(data))

    def retrieve(self, request, pk=None):
        client_id = request.client_id
        with tenant_context(client_id):
            item = LeadSourceIntegration.objects.filter(
                id=pk, client_id=client_id, deleted_at__isnull=True
            ).first()
            if not item:
                raise NotFound("Integration not found.")
            data = {
                "id": str(item.id),
                "provider": item.provider,
                "name": item.name,
                "external_account_id": item.external_account_id,
                "is_active": item.is_active,
                "last_synced_at": item.last_synced_at.isoformat() if item.last_synced_at else None,
                "settings": item.settings if isinstance(item.settings, dict) else {},
                "configured_credentials": _configured_credential_keys(item),
            }
        return Response(data)

    def create(self, request):
        client_id = request.client_id
        provider = str(request.data.get("provider") or "").strip()
        name = str(request.data.get("name") or "").strip()
        external_account_id = str(request.data.get("external_account_id") or "").strip()
        credentials = request.data.get("credentials") or {}
        raw_settings = request.data.get("settings") or {}
        settings_dict = dict(raw_settings) if isinstance(raw_settings, dict) else {}
        poll_url = (settings_dict.get("poll_url") or "").strip()
        if poll_url and not _is_safe_public_url(poll_url):
            raise ValidationFailed("poll_url must be a public HTTP/HTTPS URL.")
        if not settings_dict.get("webhook_token"):
            settings_dict["webhook_token"] = secrets.token_urlsafe(24)
        is_active = bool(request.data.get("is_active", True))

        if not provider:
            raise ValidationFailed("provider is required.")
        if not name:
            raise ValidationFailed("name is required.")

        # Validate provider exists in registry
        if not get_provider(provider):
            raise ValidationFailed(f"Provider '{provider}' is not supported.")

        allowed, reason = is_integration_allowed_for_client(getattr(request.user, "client", None), provider)
        if not allowed:
            raise PermissionDenied(reason, code="INTEGRATION_NOT_SUBSCRIBED")

        client_obj = getattr(request.user, "client", None)
        if client_obj and client_obj.status != "Active":
            raise PermissionDenied(
                "Cannot connect integrations while the tenant is not active.",
                code="TENANT_NOT_ACTIVE",
            )

        cleaned_creds = {
            k: v for k, v in (credentials.items() if isinstance(credentials, dict) else [])
            if v is not None and str(v).strip() != ""
        }
        encrypted = encrypt_credentials(cleaned_creds) if cleaned_creds else ""

        with transaction.atomic(), tenant_context(client_id):
            ensure_account_not_claimed(provider, external_account_id, client_id)
            existing = LeadSourceIntegration.objects.filter(
                client_id=client_id,
                provider=provider,
                external_account_id=external_account_id,
                deleted_at__isnull=True,
            ).first()
            if existing:
                existing_creds = decrypt_credentials(existing.encrypted_credentials)
                merged_creds = {**existing_creds, **cleaned_creds}
                existing_settings = existing.settings if isinstance(existing.settings, dict) else {}
                if existing_settings.get("webhook_token") and not raw_settings.get("webhook_token"):
                    settings_dict["webhook_token"] = existing_settings["webhook_token"]
                existing.name = name
                existing.external_account_id = external_account_id
                existing.encrypted_credentials = encrypt_credentials(merged_creds) if merged_creds else ""
                existing.settings = settings_dict
                existing.is_active = is_active
                existing.save(
                    update_fields=["name", "external_account_id", "encrypted_credentials", "settings", "is_active", "updated_at"]
                )
                item = existing
            else:
                item = LeadSourceIntegration.objects.create(
                    client_id=client_id,
                    provider=provider,
                    name=name,
                    external_account_id=external_account_id,
                    encrypted_credentials=encrypted,
                    settings=settings_dict,
                    is_active=is_active,
                )
        return Response({
            "id": str(item.id),
            "provider": item.provider,
            "name": item.name,
            "external_account_id": item.external_account_id,
            "is_active": item.is_active,
            "settings": item.settings if isinstance(item.settings, dict) else {},
            "webhook_url": request.build_absolute_uri(
                f"/webhooks/leads/{item.provider}/?token={item.settings.get('webhook_token')}"
            ),
            "configured_credentials": _configured_credential_keys(item),
        }, status=status.HTTP_201_CREATED)

    def partial_update(self, request, pk=None):
        client_id = request.client_id
        with transaction.atomic(), tenant_context(client_id):
            item = LeadSourceIntegration.objects.filter(
                id=pk, client_id=client_id, deleted_at__isnull=True
            ).first()
            if not item:
                raise NotFound("Integration not found.")

            fields = []
            if "name" in request.data:
                item.name = str(request.data["name"]).strip()
                fields.append("name")
            if "external_account_id" in request.data:
                item.external_account_id = str(request.data["external_account_id"]).strip()
                fields.append("external_account_id")
            if "credentials" in request.data and isinstance(request.data["credentials"], dict):
                incoming_creds = {
                    k: v for k, v in request.data["credentials"].items()
                    if v is not None and str(v).strip() != ""
                }
                if incoming_creds:
                    existing_creds = decrypt_credentials(item.encrypted_credentials)
                    merged_creds = {**existing_creds, **incoming_creds}
                    item.encrypted_credentials = encrypt_credentials(merged_creds)
                    fields.append("encrypted_credentials")
            if "settings" in request.data and isinstance(request.data["settings"], dict):
                next_settings = dict(request.data["settings"])
                poll_url = (next_settings.get("poll_url") or "").strip()
                if poll_url and not _is_safe_public_url(poll_url):
                    raise ValidationFailed("poll_url must be a public HTTP/HTTPS URL.")
                existing_settings = item.settings if isinstance(item.settings, dict) else {}
                if existing_settings.get("webhook_token") and not next_settings.get("webhook_token"):
                    next_settings["webhook_token"] = existing_settings["webhook_token"]
                item.settings = next_settings
                fields.append("settings")
            if "is_active" in request.data:
                new_active = bool(request.data["is_active"])
                if new_active:
                    allowed, reason = is_integration_allowed_for_client(
                        getattr(request.user, "client", None), item.provider
                    )
                    if not allowed:
                        raise PermissionDenied(reason, code="INTEGRATION_NOT_SUBSCRIBED")
                item.is_active = new_active
                fields.append("is_active")

            if fields:
                if "external_account_id" in fields or ("is_active" in fields and item.is_active):
                    ensure_account_not_claimed(item.provider, item.external_account_id, client_id)
                fields.append("updated_at")
                item.save(update_fields=fields)

        return Response({
            "id": str(item.id),
            "provider": item.provider,
            "name": item.name,
            "external_account_id": item.external_account_id,
            "is_active": item.is_active,
            "settings": item.settings if isinstance(item.settings, dict) else {},
            "configured_credentials": _configured_credential_keys(item),
        })

    def destroy(self, request, pk=None):
        client_id = request.client_id
        with tenant_context(client_id):
            item = LeadSourceIntegration.objects.filter(
                id=pk, client_id=client_id, deleted_at__isnull=True
            ).first()
            if not item:
                raise NotFound("Integration not found.")
            item.deleted_at = timezone.now()
            item.is_active = False
            item.save(update_fields=["deleted_at", "is_active", "updated_at"])
        return Response(status=status.HTTP_204_NO_CONTENT)

    def sync(self, request, pk=None):
        """Trigger an immediate API poll/backfill for this integration."""
        from datetime import timedelta

        client_id = request.client_id
        with tenant_context(client_id):
            item = LeadSourceIntegration.objects.filter(
                id=pk, client_id=client_id, deleted_at__isnull=True
            ).first()
            if not item:
                raise NotFound("Integration not found.")

        allowed, reason = is_integration_allowed_for_client(getattr(request.user, "client", None), item.provider)
        if not allowed:
            raise PermissionDenied(reason, code="INTEGRATION_NOT_SUBSCRIBED")
        if not item.is_active:
            raise ValidationFailed("Integration must be active before syncing.")

        days = request.data.get("days")
        since = None
        if days is not None:
            try:
                since = timezone.now() - timedelta(days=max(1, int(days)))
            except (TypeError, ValueError):
                raise ValidationFailed("days must be an integer.")
        elif item.last_synced_at:
            since = item.last_synced_at
        else:
            since = timezone.now() - timedelta(days=7)

        try:
            stats = sync_integration_leads(item, since=since)
        except Exception as exc:
            raise ValidationFailed(str(exc))

        return Response({
            "id": str(item.id),
            "provider": item.provider,
            **stats,
        })


class MetaCapiEventsView(APIView):
    """Outbound Meta Conversions API (CAPI) Event Log, test event & retry endpoints."""

    required_feature = "webhooks"
    permission_classes = [HasModulePermission]
    permission_map = {
        "read": [("view_lead", "manage_integrations", "manage_pipeline")],
        "write": [("manage_integrations", "manage_pipeline")],
    }

    def get(self, request):
        client_id = request.client_id
        with tenant_context(client_id):
            events_qs = (
                LeadWebhookEvent.objects.filter(
                    client_id=client_id,
                    provider="meta_conversions_api",
                )
                .select_related("lead", "integration")
                .order_by("-created_at")[:50]
            )
            data = [
                {
                    "id": str(ev.id),
                    "external_lead_id": ev.external_lead_id,
                    "status": ev.status,
                    "attempts": ev.attempts,
                    "error_message": ev.error_message,
                    "lead_id": str(ev.lead_id) if ev.lead_id else None,
                    "lead_name": ev.lead.name if ev.lead else None,
                    "event_name": (
                        ev.payload.get("data", [{}])[0].get("event_name")
                        if isinstance(ev.payload, dict) and isinstance(ev.payload.get("data"), list) and ev.payload["data"]
                        else None
                    ),
                    "created_at": ev.created_at.isoformat() if ev.created_at else None,
                    "processed_at": ev.processed_at.isoformat() if ev.processed_at else None,
                }
                for ev in events_qs
            ]
        return Response({"events": data})

    def post(self, request):
        from .providers.meta_conversions_api import send_capi_event

        action_type = str(request.data.get("action") or "retry").strip().lower()
        client_id = request.client_id
        with tenant_context(client_id):
            if action_type == "test":
                integ = LeadSourceIntegration.objects.filter(
                    client_id=client_id,
                    provider="meta_conversions_api",
                    is_active=True,
                    deleted_at__isnull=True,
                ).first()
                if not integ:
                    raise ValidationFailed("No active Meta Conversions API integration configured.")
                lead_id = request.data.get("lead_id")
                lead = (
                    Lead.objects.filter(client_id=client_id, id=lead_id, deleted_at__isnull=True).first()
                    if lead_id
                    else Lead.objects.filter(client_id=client_id, deleted_at__isnull=True).order_by("-created_at").first()
                )
                if not lead:
                    raise ValidationFailed("No lead available to simulate test event.")
                event_name = str(request.data.get("event_name") or "QualifiedLead").strip()
                test_code = str(request.data.get("test_event_code") or "").strip() or None
                ev = send_capi_event(integ, lead, event_name=event_name, test_event_code=test_code)
                return Response({"id": str(ev.id), "status": ev.status, "error_message": ev.error_message})

            # Default: retry failed CAPI events
            failed_qs = LeadWebhookEvent.objects.filter(
                client_id=client_id,
                provider="meta_conversions_api",
                status="failed",
            ).select_related("integration", "lead")[:20]
            retried = 0
            for ev in failed_qs:
                if ev.integration and ev.lead:
                    event_name = "QualifiedLead"
                    if isinstance(ev.payload, dict) and isinstance(ev.payload.get("data"), list) and ev.payload["data"]:
                        event_name = ev.payload["data"][0].get("event_name") or event_name
                    send_capi_event(ev.integration, ev.lead, event_name=event_name, existing_event=ev)
                    retried += 1
            return Response({"retried": retried})
