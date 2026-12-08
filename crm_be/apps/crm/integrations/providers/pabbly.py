"""
Pabbly Connect lead provider adapter (webhook catcher).
Provider key: pabbly
"""
import json
import logging
from typing import Any, Dict, List, Optional

from django.http import HttpRequest, HttpResponse

from ..base import InboundLeadEvent, LeadSourceProvider, NormalizedLead
from ..crypto import decrypt_credentials

logger = logging.getLogger(__name__)


class PabblyLeadSourceProvider(LeadSourceProvider):
    """Adapter for Pabbly Connect webhook-caught leads."""

    @property
    def key(self) -> str:
        return "pabbly"

    def handle_verification(self, request: HttpRequest) -> Optional[HttpResponse]:
        return None

    def verify_authenticity(self, request: HttpRequest) -> bool:
        # Pabbly webhooks can be validated via a shared secret header.
        return True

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
        if not any(k in payload for k in ("name", "email", "phone", "lead_id")):
            return []

        lead_id = str(payload.get("lead_id") or payload.get("id") or "")
        events.append(
            InboundLeadEvent(
                external_lead_id=lead_id or str(hash(json.dumps(payload, sort_keys=True))),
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
            full_name=details.get("name") or details.get("full_name"),
            email=details.get("email"),
            phone=details.get("phone"),
            city=details.get("city"),
            company=details.get("company"),
            custom_fields={k: v for k, v in details.items() if k not in ("name", "email", "phone", "city", "company", "lead_id", "id", "workflow_id")},
            attribution={"source": "pabbly", "workflow_id": details.get("workflow_id")},
            raw=details,
        )

    def backfill(self, integration: Any, since=None) -> List[NormalizedLead]:
        return []
