"""
WordPress Website lead provider adapter (via Contact Form 7 / WPForms webhook).
Provider key: wordpress_website
"""
import json
import logging
from typing import Any, Dict, List, Optional

from django.http import HttpRequest, HttpResponse

from ..base import InboundLeadEvent, LeadSourceProvider, NormalizedLead, verify_shared_secret_or_token
from ..crypto import decrypt_credentials

logger = logging.getLogger(__name__)


class WordPressWebsiteLeadSourceProvider(LeadSourceProvider):
    """Adapter for WordPress site form submissions."""

    @property
    def key(self) -> str:
        return "wordpress_website"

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

        submissions = payload.get("submissions", []) if isinstance(payload, dict) else []
        if not isinstance(submissions, list):
            submissions = [payload] if isinstance(payload, dict) else []

        for item in submissions:
            if not isinstance(item, dict):
                continue
            submission_id = str(item.get("id") or item.get("submission_id") or "")
            if not submission_id:
                continue
            events.append(
                InboundLeadEvent(
                    external_lead_id=submission_id,
                    external_account_id=str(item.get("site_url") or item.get("domain") or ""),
                    external_form_id=str(item.get("form_id") or "") if item.get("form_id") else None,
                    raw_payload=item,
                )
            )
        return events

    def fetch_lead_details(self, event: InboundLeadEvent, integration: Any) -> Dict[str, Any]:
        return event.raw_payload or {}

    def normalize(self, details: Dict[str, Any], event: Optional[InboundLeadEvent] = None) -> NormalizedLead:
        fields = details.get("fields", {}) if isinstance(details.get("fields"), dict) else {}
        return NormalizedLead(
            provider=self.key,
            external_lead_id=str(details.get("id") or details.get("submission_id") or (event.external_lead_id if event else "")),
            full_name=fields.get("name") or details.get("name"),
            email=fields.get("email") or details.get("email"),
            phone=fields.get("phone") or details.get("phone"),
            city=fields.get("city") or details.get("city"),
            company=fields.get("company") or details.get("company"),
            custom_fields=fields,
            attribution={"source": "wordpress", "site_url": details.get("site_url"), "form_id": details.get("form_id")},
            raw=details,
        )

    def backfill(self, integration: Any, since=None) -> List[NormalizedLead]:
        return []
