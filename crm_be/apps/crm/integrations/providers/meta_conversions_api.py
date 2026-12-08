"""
Meta Conversions API (CAPI) provider adapter.
Provider key: meta_conversions_api
"""
import hashlib
import hmac
import json
import logging
from typing import Any, Dict, List, Optional

from django.conf import settings
from django.http import HttpRequest, HttpResponse

from ..base import InboundLeadEvent, LeadSourceProvider, NormalizedLead
from ..crypto import decrypt_credentials

logger = logging.getLogger(__name__)


class MetaConversionsApiLeadSourceProvider(LeadSourceProvider):
    """Adapter for Meta Conversions API events (server-side lead tracking)."""

    @property
    def key(self) -> str:
        return "meta_conversions_api"

    def handle_verification(self, request: HttpRequest) -> Optional[HttpResponse]:
        return None

    def verify_authenticity(self, request: HttpRequest) -> bool:
        # CAPI events can be validated via an app secret proof or shared token.
        token = getattr(settings, "META_CAPI_WEBHOOK_SECRET", "") or ""
        if not token:
            return True
        provided = request.headers.get("X-Meta-CAPI-Token", "")
        return bool(provided and hmac.compare_digest(provided, token))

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
