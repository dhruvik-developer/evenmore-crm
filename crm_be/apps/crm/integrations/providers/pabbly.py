"""
Pabbly Connect lead provider adapter (webhook catcher).
Provider key: pabbly
"""
import hashlib
import json
import logging
from typing import Any, Dict, List, Optional

from django.http import HttpRequest, HttpResponse

from ..base import InboundLeadEvent, LeadSourceProvider, NormalizedLead, verify_shared_secret_or_token

logger = logging.getLogger(__name__)

_LEAD_HINT_KEYS = ("name", "full_name", "email", "phone", "mobile", "contact_number", "lead_id", "id")
_KNOWN_KEYS = {
    "name", "full_name", "first_name", "last_name",
    "email", "phone", "mobile", "contact_number",
    "city", "company", "lead_id", "id", "workflow_id",
}


class PabblyLeadSourceProvider(LeadSourceProvider):
    """Adapter for Pabbly Connect webhook-caught leads."""

    @property
    def key(self) -> str:
        return "pabbly"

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

        # Pabbly sends the full captured data as a flat object.
        if not isinstance(payload, dict):
            return []

        # Check if this looks like a lead payload.
        if not any(payload.get(k) for k in _LEAD_HINT_KEYS):
            return []

        lead_id = str(payload.get("lead_id") or payload.get("id") or "").strip()
        if not lead_id:
            canonical = json.dumps(payload, sort_keys=True, default=str)
            lead_id = "pabbly_" + hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:24]

        events.append(
            InboundLeadEvent(
                external_lead_id=lead_id,
                external_account_id=str(payload.get("workflow_id") or ""),
                raw_payload=payload,
            )
        )
        return events

    def fetch_lead_details(self, event: InboundLeadEvent, integration: Any) -> Dict[str, Any]:
        return event.raw_payload or {}

    def normalize(self, details: Dict[str, Any], event: Optional[InboundLeadEvent] = None) -> NormalizedLead:
        return NormalizedLead(
            provider=self.key,
            external_lead_id=str(details.get("lead_id") or details.get("id") or (event.external_lead_id if event else "")),
            first_name=details.get("first_name"),
            last_name=details.get("last_name"),
            full_name=details.get("name") or details.get("full_name"),
            email=details.get("email"),
            phone=details.get("phone") or details.get("mobile") or details.get("contact_number"),
            city=details.get("city"),
            company=details.get("company"),
            custom_fields={k: v for k, v in details.items() if k not in _KNOWN_KEYS},
            attribution={"source": "pabbly", "workflow_id": details.get("workflow_id")},
            raw=details,
        )

    def backfill(self, integration: Any, since=None) -> List[NormalizedLead]:
        return []
