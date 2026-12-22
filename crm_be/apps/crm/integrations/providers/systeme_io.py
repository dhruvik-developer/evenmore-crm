"""
Systeme.io lead provider adapter (funnel / automation leads).
Provider key: systeme_io
"""
import json
import logging
from typing import Any, Dict, List, Optional

from django.http import HttpRequest, HttpResponse

from ..base import InboundLeadEvent, LeadSourceProvider, NormalizedLead, verify_shared_secret_or_token
from ..crypto import decrypt_credentials

logger = logging.getLogger(__name__)


class SystemeIoLeadSourceProvider(LeadSourceProvider):
    """Adapter for Systeme.io funnel/contact form leads."""

    @property
    def key(self) -> str:
        return "systeme_io"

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

        contacts = payload.get("contacts", []) if isinstance(payload, dict) else []
        if not isinstance(contacts, list):
            contacts = [payload] if isinstance(payload, dict) else []

        for item in contacts:
            if not isinstance(item, dict):
                continue
            contact_id = str(item.get("id") or item.get("contact_id") or "")
            if not contact_id:
                continue
            events.append(
                InboundLeadEvent(
                    external_lead_id=contact_id,
                    external_account_id=str(item.get("funnel_id") or ""),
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
            external_lead_id=str(details.get("id") or details.get("contact_id") or (event.external_lead_id if event else "")),
            full_name=details.get("name") or details.get("full_name"),
            email=details.get("email"),
            phone=details.get("phone"),
            city=details.get("city"),
            company=details.get("company"),
            custom_fields={
                "funnel_id": details.get("funnel_id"),
                "step_id": details.get("step_id"),
                "tags": details.get("tags"),
            },
            attribution={"source": "systeme.io", "funnel_id": details.get("funnel_id")},
            raw=details,
        )

    def backfill(self, integration: Any, since=None) -> List[NormalizedLead]:
        return []
