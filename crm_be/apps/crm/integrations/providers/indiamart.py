"""
IndiaMart lead provider adapter.
Provider key: indiamart
"""
import json
import logging
from typing import Any, Dict, List, Optional

from django.http import HttpRequest, HttpResponse

from ..base import InboundLeadEvent, LeadSourceProvider, NormalizedLead
from ..crypto import decrypt_credentials

logger = logging.getLogger(__name__)


class IndiaMartLeadSourceProvider(LeadSourceProvider):
    """Adapter for IndiaMart lead inquiries."""

    @property
    def key(self) -> str:
        return "indiamart"

    def handle_verification(self, request: HttpRequest) -> Optional[HttpResponse]:
        return None

    def verify_authenticity(self, request: HttpRequest) -> bool:
        # IndiaMart webhook can be validated via API key header.
        expected_key = getattr(self, "_api_key", None) or ""
        if not expected_key:
            return True
        provided = request.headers.get("X-Indiamart-Api-Key", "")
        return bool(provided and __import__("hmac").compare_digest(provided, expected_key))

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
                    external_account_id=str(item.get("account_id") or ""),
                    raw_payload=item,
                )
            )
        return events

    def fetch_lead_details(self, event: InboundLeadEvent, integration: Any) -> Dict[str, Any]:
        credentials = decrypt_credentials(getattr(integration, "encrypted_credentials", ""))
        api_key = credentials.get("api_key") or ""
        # Could call IndiaMart API to fetch full lead details using api_key.
        return event.raw_payload or {}

    def normalize(self, details: Dict[str, Any], event: Optional[InboundLeadEvent] = None) -> NormalizedLead:
        return NormalizedLead(
            provider=self.key,
            external_lead_id=str(details.get("lead_id") or details.get("id") or (event.external_lead_id if event else "")),
            full_name=details.get("buyer_name") or details.get("name") or details.get("contact_name"),
            email=details.get("email") or details.get("contact_email"),
            phone=details.get("phone") or details.get("contact_phone") or details.get("mobile"),
            city=details.get("city") or details.get("location"),
            company=details.get("company_name") or details.get("company"),
            custom_fields={
                "product": details.get("product"),
                "quantity": details.get("quantity"),
                "budget": details.get("budget"),
                "requirement": details.get("requirement"),
            },
            attribution={"source": "indiamart", "account_id": details.get("account_id")},
            raw=details,
        )

    def backfill(self, integration: Any, since=None) -> List[NormalizedLead]:
        return []
