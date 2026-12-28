"""
Meta Conversions API (CAPI) provider adapter.
Provider key: meta_conversions_api
"""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import hmac
import json
import logging
from typing import Any, Dict, List, Optional

from django.conf import settings
from django.db import close_old_connections, transaction
from django.http import HttpRequest, HttpResponse

from ..base import InboundLeadEvent, LeadSourceProvider, NormalizedLead, verify_shared_secret_or_token
from ..crypto import decrypt_credentials

logger = logging.getLogger(__name__)

_CAPI_EXECUTOR = ThreadPoolExecutor(max_workers=2, thread_name_prefix="meta_capi_worker")


class MetaConversionsApiLeadSourceProvider(LeadSourceProvider):
    """Adapter for Meta Conversions API events (server-side lead tracking)."""

    @property
    def key(self) -> str:
        return "meta_conversions_api"

    def handle_verification(self, request: HttpRequest) -> Optional[HttpResponse]:
        return None

    def verify_authenticity(self, request: HttpRequest) -> bool:
        token = getattr(settings, "META_CAPI_WEBHOOK_SECRET", "") or ""
        if token:
            provided = request.headers.get("X-Meta-CAPI-Token", "")
            if provided and hmac.compare_digest(provided, token):
                return True
        return verify_shared_secret_or_token(
            request,
            self.key,
            header_names=("X-Meta-CAPI-Token", "X-Webhook-Secret", "X-Webhook-Token"),
        )

    def parse_events(self, request: HttpRequest) -> List[InboundLeadEvent]:
        events: List[InboundLeadEvent] = []
        try:
            payload = json.loads(request.body.decode("utf-8") or "{}")
        except Exception:
            return []

        event_data = payload.get("event_data", []) if isinstance(payload, dict) else []
        if not isinstance(event_data, list):
            event_data = [payload] if isinstance(payload, dict) else []

        for item in event_data:
            if not isinstance(item, dict):
                continue
            event_id = str(item.get("event_id") or item.get("id") or "")
            if not event_id:
                continue
            events.append(
                InboundLeadEvent(
                    external_lead_id=event_id,
                    external_account_id=str(item.get("page_id") or item.get("account_id") or ""),
                    external_ad_id=str(item.get("ad_id") or "") if item.get("ad_id") else None,
                    raw_payload=item,
                )
            )
        return events

    def fetch_lead_details(self, event: InboundLeadEvent, integration: Any) -> Dict[str, Any]:
        credentials = decrypt_credentials(getattr(integration, "encrypted_credentials", ""))
        access_token = credentials.get("access_token") or credentials.get("page_access_token") or ""
        # CAPI does not return lead details via a GET; details arrive in the payload.
        return event.raw_payload or {}

    def normalize(self, details: Dict[str, Any], event: Optional[InboundLeadEvent] = None) -> NormalizedLead:
        user_data = details.get("user_data", {}) if isinstance(details.get("user_data"), dict) else {}
        custom_data = details.get("custom_data", {}) if isinstance(details.get("custom_data"), dict) else {}
        return NormalizedLead(
            provider=self.key,
            external_lead_id=str(details.get("event_id") or details.get("id") or (event.external_lead_id if event else "")),
            full_name=user_data.get("first_name") and user_data.get("last_name")
                and f"{user_data.get('first_name')} {user_data.get('last_name')}" or user_data.get("name"),
            email=user_data.get("email") or details.get("email"),
            phone=user_data.get("phone") or details.get("phone"),
            city=user_data.get("city") or details.get("city"),
            company=custom_data.get("company") or details.get("company"),
            custom_fields={**custom_data, "event_name": details.get("event_name"), "event_source": details.get("event_source")},
            attribution={
                "campaignId": details.get("campaign_id"),
                "campaignName": details.get("campaign_name"),
                "adSetId": details.get("adset_id"),
                "adId": details.get("ad_id"),
                "platform": "meta_conversions_api",
            },
            submitted_at=None,
            raw=details,
        )

    def backfill(self, integration: Any, since=None) -> List[NormalizedLead]:
        return []


def _sha256_norm(val: Optional[str]) -> Optional[str]:
    if not val:
        return None
    cleaned = str(val).strip().lower()
    if not cleaned:
        return None
    return hashlib.sha256(cleaned.encode("utf-8")).hexdigest()


def _sha256_phone(val: Optional[str]) -> Optional[str]:
    if not val:
        return None
    digits = "".join(ch for ch in str(val) if ch.isdigit())
    if not digits:
        return None
    if len(digits) == 10:
        digits = "91" + digits
    return hashlib.sha256(digits.encode("utf-8")).hexdigest()


def build_capi_event_payload(
    lead: Any,
    event_name: str,
    stage_id: Optional[str] = None,
    test_event_code: Optional[str] = None,
) -> Dict[str, Any]:
    """Build a Meta Conversions API (CRM) payload with SHA-256 hashed PII."""
    import time

    user_data: Dict[str, Any] = {}
    em = _sha256_norm(getattr(lead, "email", None))
    ph = _sha256_phone(getattr(lead, "phone", None))
    if em:
        user_data["em"] = [em]
    if ph:
        user_data["ph"] = [ph]
    ext_id = str(getattr(lead, "external_lead_id", "") or "").strip()
    if ext_id.isdigit() and getattr(lead, "source_provider", "") in ("meta", "facebook_lead"):
        # Meta lead_id (15-17 digits) must NOT be hashed.
        user_data["lead_id"] = ext_id

    import uuid
    event_id = f"capi_{lead.id}_{event_name}_{stage_id or '0'}_{uuid.uuid4().hex[:8]}"
    event_obj: Dict[str, Any] = {
        "event_name": event_name,
        "event_time": int(time.time()),
        "event_id": event_id,
        "action_source": "system_generated",
        "user_data": user_data,
        "custom_data": {
            "event_source": "crm",
            "lead_event_source": "Sweven CRM",
            "lead_number": getattr(lead, "lead_number", ""),
        },
    }
    body: Dict[str, Any] = {"data": [event_obj]}
    if test_event_code:
        body["test_event_code"] = test_event_code
    return body


def send_capi_event(
    integration: Any,
    lead: Any,
    event_name: str,
    stage_id: Optional[str] = None,
    test_event_code: Optional[str] = None,
    existing_event: Any = None,
) -> Any:
    """Send an outbound Meta CAPI event and record/update its LeadWebhookEvent log."""
    import urllib.error
    import urllib.parse
    import urllib.request
    from django.utils import timezone
    from apps.crm.models import LeadWebhookEvent

    creds = decrypt_credentials(getattr(integration, "encrypted_credentials", ""))
    access_token = (creds.get("access_token") or "").strip()
    pixel_id = (creds.get("pixel_id") or getattr(integration, "external_account_id", "") or "").strip()

    body = build_capi_event_payload(lead, event_name, stage_id=stage_id, test_event_code=test_event_code)
    event_id = body["data"][0]["event_id"]

    if existing_event is not None:
        ev = existing_event
        ev.attempts += 1
        ev.payload = body
    else:
        ev = LeadWebhookEvent.objects.create(
            client_id=integration.client_id,
            integration=integration,
            provider="meta_conversions_api",
            external_lead_id=event_id,
            lead=lead,
            payload=body,
            status="pending",
            attempts=1,
        )

    if not access_token or not pixel_id:
        ev.status = "failed"
        ev.error_message = "Missing Meta CAPI access_token or pixel_id."
        ev.save(update_fields=["status", "error_message", "attempts", "payload", "updated_at"])
        return ev

    version = getattr(settings, "META_GRAPH_API_VERSION", "v21.0") or "v21.0"
    url = f"https://graph.facebook.com/{version}/{urllib.parse.quote(pixel_id)}/events?access_token={urllib.parse.quote(access_token)}"
    req = urllib.request.Request(
        url,
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            resp.read()
        ev.status = "processed"
        ev.processed_at = timezone.now()
        ev.error_message = ""
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")[:500]
        ev.status = "failed"
        ev.error_message = f"Meta CAPI HTTP {exc.code}: {err_body}"
    except Exception as exc:
        ev.status = "failed"
        ev.error_message = str(exc)[:500]

    ev.save(update_fields=["status", "processed_at", "error_message", "attempts", "payload", "updated_at"])
    return ev


def dispatch_capi_on_stage_change(lead: Any, stage: Any) -> None:
    """Trigger outbound Meta CAPI events when a lead enters a mapped stage."""
    from apps.crm.models import LeadSourceIntegration

    capi_integrations = LeadSourceIntegration.objects.filter(
        client_id=lead.client_id,
        provider="meta_conversions_api",
        is_active=True,
        deleted_at__isnull=True,
    )
    for integ in capi_integrations:
        settings_dict = integ.settings if isinstance(integ.settings, dict) else {}
        stage_mappings = settings_dict.get("stage_mappings")
        event_name = None
        if isinstance(stage_mappings, dict):
            event_name = stage_mappings.get(str(stage.id)) or stage_mappings.get(stage.name)
        if not event_name and settings_dict.get("auto_send_all_stages"):
            event_name = stage.name
        if event_name:
            test_code = settings_dict.get("test_event_code") or None
            if not getattr(settings, "LEAD_WEBHOOK_ASYNC", True):
                send_capi_event(
                    integ,
                    lead,
                    event_name=str(event_name),
                    stage_id=str(stage.id),
                    test_event_code=test_code,
                )
            else:
                def _run_capi(i=integ, l=lead, ev=str(event_name), sid=str(stage.id), tc=test_code):
                    from apps.core.tenancy import tenant_context
                    close_old_connections()
                    try:
                        with tenant_context(i.client_id):
                            send_capi_event(i, l, event_name=ev, stage_id=sid, test_event_code=tc)
                    except Exception:
                        logger.exception("Async Meta CAPI send failed for lead %s", getattr(l, "id", ""))
                    finally:
                        close_old_connections()

                transaction.on_commit(lambda fn=_run_capi: _CAPI_EXECUTOR.submit(fn))
