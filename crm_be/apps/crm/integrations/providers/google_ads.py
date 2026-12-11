"""
Google Ads Lead Form Extensions provider adapter.
Provider key: google_ads
"""
import hashlib
import hmac
import json
import logging
from datetime import datetime, timezone as dt_timezone
from typing import Any, Dict, List, Optional

from django.conf import settings
from django.http import HttpRequest, HttpResponse

from ..base import InboundLeadEvent, LeadSourceProvider, NormalizedLead, poll_via_configured_url, verify_shared_secret_or_token
from ..crypto import decrypt_credentials

logger = logging.getLogger(__name__)


class GoogleAdsLeadSourceProvider(LeadSourceProvider):
    """Adapter for Google Ads Lead Form webhook notifications."""

    @property
    def key(self) -> str:
        return "google_ads"

    def handle_verification(self, request: HttpRequest) -> Optional[HttpResponse]:
        return None

    def verify_authenticity(self, request: HttpRequest) -> bool:
        # Google Ads sends a JWT signed with the configured secret.
        secret = getattr(settings, "GOOGLE_ADS_WEBHOOK_SECRET", "") or ""
        if not secret:
            return verify_shared_secret_or_token(request, self.key)
        provided = request.headers.get("Authorization", "").replace("Bearer ", "", 1)
        if not provided:
            return False
        try:
            # Expect HS256 JWT; verify signature only (minimal).
            import base64
            parts = provided.split(".")
            if len(parts) != 3:
                return False
            signing_input = f"{parts[0]}.{parts[1]}".encode("utf-8")
            sig = base64.urlsafe_b64decode(parts[2] + "==")
            expected = hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
            return hmac.compare_digest(sig, expected)
        except Exception:
            return False

    def parse_events(self, request: HttpRequest) -> List[InboundLeadEvent]:
        events: List[InboundLeadEvent] = []
        try:
            payload = json.loads(request.body.decode("utf-8") or "{}")
        except Exception:
            return []

        # Google Ads lead webhook payload structure may vary; handle generically.
        leads = payload.get("leads", []) if isinstance(payload, dict) else []
        if not isinstance(leads, list):
            leads = [payload] if isinstance(payload, dict) else []

        for item in leads:
            if not isinstance(item, dict):
                continue
            lead_id = str(item.get("leadId") or item.get("id") or "")
            if not lead_id:
                continue
            created_ts = item.get("createTime") or item.get("created_time")
            created_dt = None
            if created_ts:
                try:
                    created_dt = datetime.fromisoformat(str(created_ts).replace("+0000", "+00:00"))
                except (ValueError, TypeError):
                    pass
            events.append(
                InboundLeadEvent(
                    external_lead_id=lead_id,
                    external_account_id=str(item.get("campaignId") or item.get("account_id") or ""),
                    external_form_id=str(item.get("formId") or "") if item.get("formId") else None,
                    created_time=created_dt,
                    raw_payload=item,
                )
            )
        return events

    def fetch_lead_details(self, event: InboundLeadEvent, integration: Any) -> Dict[str, Any]:
        # Google Ads leads typically include full details in the webhook payload.
        credentials = decrypt_credentials(getattr(integration, "encrypted_credentials", ""))
        access_token = credentials.get("access_token") or ""
        # If a full fetch is needed via Google Ads API, use access_token here.
        return event.raw_payload or {}

    def normalize(self, details: Dict[str, Any], event: Optional[InboundLeadEvent] = None) -> NormalizedLead:
        contact_info = details.get("contactInfo", {}) if isinstance(details.get("contactInfo"), dict) else {}
        return NormalizedLead(
            provider=self.key,
            external_lead_id=str(details.get("leadId") or details.get("id") or (event.external_lead_id if event else "")),
            full_name=contact_info.get("name") or details.get("name"),
            email=contact_info.get("email") or details.get("email"),
            phone=contact_info.get("phone") or details.get("phone"),
            city=contact_info.get("city") or details.get("city"),
            company=details.get("company"),
            custom_fields={k: v for k, v in details.items() if k not in ("leadId", "id", "contactInfo")},
            attribution={
                "campaignId": details.get("campaignId"),
                "campaignName": details.get("campaignName"),
                "adGroupId": details.get("adGroupId"),
                "adId": details.get("adId"),
                "formId": details.get("formId"),
            },
            submitted_at=event.created_time if event else None,
            raw=details,
        )

    def backfill(self, integration: Any, since=None) -> List[NormalizedLead]:
        return poll_via_configured_url(self, integration)
