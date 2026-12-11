"""
IndiaMart lead provider adapter.
Provider key: indiamart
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


class IndiaMartLeadSourceProvider(LeadSourceProvider):
    """Adapter for IndiaMart lead inquiries."""

    @property
    def key(self) -> str:
        return "indiamart"

    def handle_verification(self, request: HttpRequest) -> Optional[HttpResponse]:
        return None

    def verify_authenticity(self, request: HttpRequest) -> bool:
        return verify_shared_secret_or_token(
            request,
            self.key,
            header_names=("X-Indiamart-Api-Key", "X-Webhook-Secret", "X-Webhook-Token", "X-Api-Key"),
        )

    def parse_events(self, request: HttpRequest) -> List[InboundLeadEvent]:
        events: List[InboundLeadEvent] = []
        try:
            payload = json.loads(request.body.decode("utf-8") or "{}")
        except Exception:
            return []

        if isinstance(payload, dict):
            leads = payload.get("RESPONSE") or payload.get("leads")
            if not isinstance(leads, list):
                leads = [payload]
        elif isinstance(payload, list):
            leads = payload
        else:
            leads = []

        for item in leads:
            if not isinstance(item, dict):
                continue
            lead_id = str(
                item.get("UNIQUE_QUERY_ID") or item.get("lead_id") or item.get("id") or ""
            ).strip()
            if not lead_id:
                continue
            events.append(
                InboundLeadEvent(
                    external_lead_id=lead_id,
                    external_account_id=str(item.get("account_id") or item.get("RECEIVER_MOBILE") or ""),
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
            external_lead_id=str(
                details.get("UNIQUE_QUERY_ID")
                or details.get("lead_id")
                or details.get("id")
                or (event.external_lead_id if event else "")
            ),
            full_name=details.get("SENDER_NAME") or details.get("buyer_name") or details.get("name") or details.get("contact_name"),
            email=details.get("SENDER_EMAIL") or details.get("email") or details.get("contact_email"),
            phone=details.get("SENDER_MOBILE") or details.get("phone") or details.get("contact_phone") or details.get("mobile"),
            city=details.get("SENDER_CITY") or details.get("city") or details.get("location"),
            company=details.get("SENDER_COMPANY") or details.get("company_name") or details.get("company"),
            custom_fields={
                "product": details.get("QUERY_PRODUCT_NAME") or details.get("product"),
                "quantity": details.get("quantity"),
                "budget": details.get("budget"),
                "requirement": details.get("QUERY_MESSAGE") or details.get("requirement"),
            },
            attribution={"source": "indiamart", "account_id": details.get("account_id")},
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
        if not api_key:
            return []

        end_dt = timezone.now()
        start_dt = since or (end_dt - timedelta(days=1))
        params = urllib.parse.urlencode({
            "glusr_crm_key": api_key,
            "start_time": start_dt.strftime("%d-%b-%Y%H:%M:%S"),
            "end_time": end_dt.strftime("%d-%b-%Y%H:%M:%S"),
        })
        url = f"https://mapi.indiamart.com/wservce/crm/crmListing/v2/?{params}"
        records = fetch_json_records(url)
        leads: List[NormalizedLead] = []
        for rec in records:
            normalized = self.normalize(rec)
            if normalized.external_lead_id:
                leads.append(normalized)
        return leads
