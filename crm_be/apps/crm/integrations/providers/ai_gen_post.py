"""
Ai_gen_post (CMS) lead source provider adapter.

Receives tenant-scoped, HMAC-SHA256 signed lead webhooks pushed from Ai_gen_post.
"""
from datetime import datetime, timezone as dt_timezone
import hashlib
import hmac
import json
import logging
import time
from typing import Any, Dict, List, Optional

from django.http import HttpRequest, HttpResponse
from django.utils import timezone

from apps.crm.models import LeadSourceIntegration

from ..base import InboundLeadEvent, LeadSourceProvider, NormalizedLead
from ..crypto import decrypt_credentials

logger = logging.getLogger(__name__)

MAX_TIMESTAMP_SKEW_SECONDS = 300  # 5 minutes replay window


def _parse_iso_datetime(value: Any) -> Optional[datetime]:
    if not value:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=dt_timezone.utc)
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=dt_timezone.utc)
    except Exception:
        return None


def compute_webhook_signature(secret: str, timestamp: str, raw_body: bytes) -> str:
    """Compute HMAC-SHA256 hex digest over ``{timestamp}.{raw_body}``."""
    signed_payload = f"{timestamp}.".encode("utf-8") + raw_body
    return hmac.new(secret.encode("utf-8"), signed_payload, hashlib.sha256).hexdigest()


class AiGenPostLeadSourceProvider(LeadSourceProvider):
    """Adapter for inbound leads pushed from the Ai_gen_post CMS."""

    @property
    def key(self) -> str:
        return "ai_gen_post"

    def handle_verification(self, request: HttpRequest) -> Optional[HttpResponse]:
        challenge = request.GET.get("challenge")
        if challenge is not None:
            return HttpResponse(challenge, content_type="text/plain", status=200)
        return None

    def verify_authenticity(self, request: HttpRequest) -> bool:
        external_account_id = (request.headers.get("X-External-Account-Id") or "").strip()
        timestamp_str = (request.headers.get("X-Webhook-Timestamp") or "").strip()
        signature = (request.headers.get("X-Webhook-Signature") or "").strip()

        if not external_account_id or not timestamp_str or not signature:
            logger.warning("Ai_gen_post webhook missing required security headers")
            return False

        try:
            timestamp_int = int(timestamp_str)
        except ValueError:
            logger.warning("Ai_gen_post webhook invalid timestamp header")
            return False

        if abs(time.time() - timestamp_int) > MAX_TIMESTAMP_SKEW_SECONDS:
            logger.warning("Ai_gen_post webhook timestamp outside replay window")
            return False

        from apps.core.tenancy import bypass_rls_context

        with bypass_rls_context():
            matches = list(
                LeadSourceIntegration.objects.filter(
                    provider=self.key,
                    external_account_id=external_account_id,
                    is_active=True,
                    deleted_at__isnull=True,
                )[:2]
            )
        if not matches:
            logger.warning(
                "Ai_gen_post webhook no active integration for external_account_id=%s",
                external_account_id,
            )
            return False
        if len(matches) > 1:
            logger.warning(
                "Ai_gen_post webhook ambiguous active integrations for external_account_id=%s",
                external_account_id,
            )
            return False
        integration = matches[0]

        creds = decrypt_credentials(integration.encrypted_credentials)
        secret = str(creds.get("webhook_secret") or "")
        if not secret:
            logger.warning(
                "Ai_gen_post integration %s has no webhook_secret", integration.id
            )
            return False

        expected = compute_webhook_signature(secret, timestamp_str, request.body or b"")
        provided = signature[7:] if signature.startswith("sha256=") else signature
        if hmac.compare_digest(expected, provided):
            request._resolved_integration = integration
            return True
        return False

    def parse_events(self, request: HttpRequest) -> List[InboundLeadEvent]:
        try:
            payload = json.loads((request.body or b"{}").decode("utf-8"))
        except Exception:
            logger.warning("Ai_gen_post webhook invalid JSON payload")
            return []

        header_account_id = (request.headers.get("X-External-Account-Id") or "").strip() or None
        raw_items = payload.get("events") if isinstance(payload, dict) and isinstance(payload.get("events"), list) else [payload]

        events: List[InboundLeadEvent] = []
        for item in raw_items:
            if not isinstance(item, dict):
                continue
            lead_id = str(item.get("lead_id") or item.get("id") or "").strip()
            if not lead_id:
                continue
            account_id = str(item.get("company_id") or header_account_id or "").strip() or None
            created_time = _parse_iso_datetime(item.get("submitted_at") or item.get("created_at"))
            events.append(
                InboundLeadEvent(
                    external_lead_id=lead_id,
                    external_account_id=account_id,
                    external_form_id=str(item.get("connection_id") or "") or None,
                    created_time=created_time or timezone.now(),
                    raw_payload=item,
                )
            )
        return events

    def fetch_lead_details(self, event: InboundLeadEvent, integration: Any) -> Dict[str, Any]:
        return event.raw_payload or {}

    def normalize(
        self, details: Dict[str, Any], event: Optional[InboundLeadEvent] = None
    ) -> NormalizedLead:
        ext_id = str(
            details.get("lead_id")
            or details.get("id")
            or (event.external_lead_id if event else "")
        )
        return NormalizedLead(
            provider=self.key,
            external_lead_id=ext_id,
            full_name=(
                details.get("display_name")
                or details.get("full_name")
                or details.get("name")
                or details.get("contact_name")
                or details.get("customer_name")
                or details.get("lead_name")
            ),
            first_name=details.get("first_name"),
            last_name=details.get("last_name"),
            email=details.get("email"),
            phone=details.get("phone"),
            company=details.get("company") or details.get("company_name"),
            job_title=details.get("title") or details.get("job_title"),
            custom_fields={},
            attribution={"platform": "ai_gen_post"},
            submitted_at=_parse_iso_datetime(details.get("submitted_at") or details.get("created_at")),
            raw=details,
        )
