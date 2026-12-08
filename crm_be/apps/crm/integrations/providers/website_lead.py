"""
Website Lead (web form / embedded lead form) provider adapter.
Provider key: website_lead
"""
import json
import logging
from typing import Any, Dict, List, Optional

from django.http import HttpRequest, HttpResponse

from ..base import InboundLeadEvent, LeadSourceProvider, NormalizedLead
from ..crypto import decrypt_credentials

logger = logging.getLogger(__name__)


class WebsiteLeadSourceProvider(LeadSourceProvider):
    """Adapter for website-embedded lead capture forms."""

    @property
    def key(self) -> str:
        return "website_lead"

    def handle_verification(self, request: HttpRequest) -> Optional[HttpResponse]:
        # Website forms are usually verified via a shared secret token in headers.
        return None

    def verify_authenticity(self, request: HttpRequest) -> bool:
        # Optionally validate a shared secret from settings.
        expected_token = getattr(self, "_webhook_secret", None) or ""
        if not expected_token:
            return True  # No secret configured: accept all (behind firewall/CDN)
        provided = request.headers.get("X-Webhook-Secret", "")
        return bool(provided and __import__("hmac").compare_digest(provided, expected_token))

    def parse_events(self, request: HttpRequest) -> List[InboundLeadEvent]:
        events: List[InboundLeadEvent] = []
        try:
            payload = json.loads(request.body.decode("utf-8") or "{}")
        except Exception:
            return []

        if isinstance(payload, list):
            items = payload
        else:
            items = [payload]

        for item in items:
            if not isinstance(item, dict):
                continue
            lead_id = str(item.get("lead_id") or item.get("id") or "")
            if not lead_id:
                continue
            events.append(
                InboundLeadEvent(
                    external_lead_id=lead_id,
                    external_account_id=str(item.get("site_id") or item.get("domain") or ""),
                    external_form_id=str(item.get("form_id") or "") if item.get("form_id") else None,
                    raw_payload=item,
                )
            )
        return events

    def fetch_lead_details(self, event: InboundLeadEvent, integration: Any) -> Dict[str, Any]:
        # Website leads typically arrive with full data in the payload already.
        return event.raw_payload or {}

    def normalize(self, details: Dict[str, Any], event: Optional[InboundLeadEvent] = None) -> NormalizedLead:
        return NormalizedLead(
            provider=self.key,
            external_lead_id=str(details.get("lead_id") or details.get("id") or (event.external_lead_id if event else "")),
            first_name=details.get("first_name"),
            last_name=details.get("last_name"),
            full_name=details.get("full_name") or details.get("name"),
            email=details.get("email"),
            phone=details.get("phone"),
            city=details.get("city"),
            company=details.get("company"),
            job_title=details.get("job_title"),
            custom_fields=details.get("custom_fields", {}) if isinstance(details.get("custom_fields"), dict) else {},
            attribution={"source": "website_form", "form_id": details.get("form_id")},
            raw=details,
        )

    def backfill(self, integration: Any, since=None) -> List[NormalizedLead]:
        return []
