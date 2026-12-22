"""
TradeIndia lead provider adapter.
Provider key: tradeindia
"""
import json
import logging
from typing import Any, Dict, List, Optional

from django.http import HttpRequest, HttpResponse

from ..base import (
    InboundLeadEvent,
    LeadSourceProvider,
    NormalizedLead,
    fetch_json_records,
    poll_via_configured_url,
    verify_shared_secret_or_token,
)
from ..crypto import decrypt_credentials

logger = logging.getLogger(__name__)


class TradeIndiaLeadSourceProvider(LeadSourceProvider):
    """Adapter for TradeIndia lead inquiries."""

    @property
    def key(self) -> str:
        return "tradeindia"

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
                    external_account_id=str(item.get("member_id") or ""),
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
            full_name=details.get("buyer_name") or details.get("name"),
            email=details.get("email"),
            phone=details.get("phone") or details.get("mobile"),
            city=details.get("city"),
            company=details.get("company"),
            custom_fields={
                "product": details.get("product"),
                "quantity": details.get("quantity"),
                "requirement": details.get("requirement"),
            },
            attribution={"source": "tradeindia", "member_id": details.get("member_id")},
            raw=details,
        )

    def backfill(self, integration: Any, since=None) -> List[NormalizedLead]:
        from datetime import timedelta
        import urllib.parse
        from django.utils import timezone

        custom_leads = poll_via_configured_url(self, integration)
        if custom_leads:
            return custom_leads

        creds = decrypt_credentials(getattr(integration, "encrypted_credentials", ""))
        api_key = (creds.get("api_key") or "").strip()
        userid = (creds.get("userid") or getattr(integration, "external_account_id", "") or "").strip()
        profile_id = (creds.get("profile_id") or userid).strip()
        if not api_key or not userid:
            return []

        end_dt = timezone.now()
        start_dt = since or (end_dt - timedelta(days=1))
        params = urllib.parse.urlencode({
            "userid": userid,
            "profile_id": profile_id,
            "key": api_key,
            "from_date": start_dt.strftime("%Y-%m-%d"),
            "to_date": end_dt.strftime("%Y-%m-%d"),
        })
        url = f"https://www.tradeindia.com/utils/my_inquiry.html?{params}"
        records = fetch_json_records(url)
        leads: List[NormalizedLead] = []
        for rec in records:
            normalized = self.normalize(rec)
            if normalized.external_lead_id:
                leads.append(normalized)
        return leads
