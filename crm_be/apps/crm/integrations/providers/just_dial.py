"""
Just Dial lead provider adapter.
Provider key: just_dial
"""
import json
import logging
from typing import Any, Dict, List, Optional

from django.http import HttpRequest, HttpResponse

from ..base import InboundLeadEvent, LeadSourceProvider, NormalizedLead, poll_via_configured_url, verify_shared_secret_or_token
from ..crypto import decrypt_credentials

logger = logging.getLogger(__name__)


class JustDialLeadSourceProvider(LeadSourceProvider):
    """Adapter for Just Dial lead inquiries."""

    @property
    def key(self) -> str:
        return "just_dial"

    def handle_verification(self, request: HttpRequest) -> Optional[HttpResponse]:
        return None

    def verify_authenticity(self, request: HttpRequest) -> bool:
        return verify_shared_secret_or_token(request, self.key)

    def parse_events(self, request: HttpRequest) -> List[InboundLeadEvent]:
        events: List[InboundLeadEvent] = []
        try:
            payload = json.loads(request.body.decode("utf-8") or "{}")
        except Exception:
            return []

        leads = payload.get("leads", []) if isinstance(payload, dict) else []
        if not isinstance(leads, list):
            leads = [payload] if isinstance(payload, dict) else []

        for item in leads:
            if not isinstance(item, dict):
                continue
            lead_id = str(item.get("lead_id") or item.get("id") or "")
            if not lead_id:
                continue
            events.append(
                InboundLeadEvent(
                    external_lead_id=lead_id,
                    external_account_id=str(item.get("business_id") or ""),
                    raw_payload=item,
                )
            )
        return events

    def fetch_lead_details(self, event: InboundLeadEvent, integration: Any) -> Dict[str, Any]:
        credentials = decrypt_credentials(getattr(integration, "encrypted_credentials", ""))
        api_key = credentials.get("api_key") or ""
        return event.raw_payload or {}

    def normalize(self, details: Dict[str, Any], event: Optional[InboundLeadEvent] = None) -> NormalizedLead:
        return NormalizedLead(
            provider=self.key,
            external_lead_id=str(details.get("lead_id") or details.get("id") or (event.external_lead_id if event else "")),
            full_name=details.get("customer_name") or details.get("name"),
            email=details.get("email"),
            phone=details.get("phone") or details.get("mobile"),
            city=details.get("city"),
            company=details.get("company"),
            custom_fields={
                "requirement": details.get("requirement"),
                "budget": details.get("budget"),
                "category": details.get("category"),
            },
            attribution={"source": "just_dial", "business_id": details.get("business_id")},
            raw=details,
        )

    def backfill(self, integration: Any, since=None) -> List[NormalizedLead]:
        return poll_via_configured_url(self, integration)
