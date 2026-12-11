"""
Google Lead Form / Google Form provider adapter.
Provider key: google_form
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


class GoogleFormLeadSourceProvider(LeadSourceProvider):
    """Adapter for Google Lead Form submissions."""

    @property
    def key(self) -> str:
        return "google_form"

    def handle_verification(self, request: HttpRequest) -> Optional[HttpResponse]:
        return None

    def verify_authenticity(self, request: HttpRequest) -> bool:
        return verify_shared_secret_or_token(request, self.key)

    def parse_events(self, request: HttpRequest) -> List[InboundLeadEvent]:
        import hashlib

        events: List[InboundLeadEvent] = []
        try:
            payload = json.loads(request.body.decode("utf-8") or "{}")
        except Exception:
            return []

        if isinstance(payload, dict):
            submissions = payload.get("responses")
            if not isinstance(submissions, list):
                submissions = [payload]
        elif isinstance(payload, list):
            submissions = payload
        else:
            submissions = []

        for item in submissions:
            if not isinstance(item, dict):
                continue
            response_id = str(item.get("responseId") or item.get("id") or "").strip()
            if not response_id:
                canonical = json.dumps(item, sort_keys=True, default=str)
                response_id = "gform_" + hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:24]
            events.append(
                InboundLeadEvent(
                    external_lead_id=response_id,
                    external_account_id=str(item.get("formId") or item.get("form_id") or ""),
                    external_form_id=str(item.get("formId") or item.get("form_id") or "") if (item.get("formId") or item.get("form_id")) else None,
                    raw_payload=item,
                )
            )
        return events

    def fetch_lead_details(self, event: InboundLeadEvent, integration: Any) -> Dict[str, Any]:
        credentials = decrypt_credentials(getattr(integration, "encrypted_credentials", ""))
        access_token = credentials.get("access_token") or ""
        # Could fetch full response via Google Forms API using access_token.
        return event.raw_payload or {}

    def normalize(self, details: Dict[str, Any], event: Optional[InboundLeadEvent] = None) -> NormalizedLead:
        answers = details.get("answers", {}) if isinstance(details.get("answers"), dict) else {}
        return NormalizedLead(
            provider=self.key,
            external_lead_id=str(details.get("responseId") or details.get("id") or (event.external_lead_id if event else "")),
            full_name=answers.get("name") or details.get("name"),
            email=answers.get("email") or details.get("email"),
            phone=answers.get("phone") or details.get("phone"),
            city=answers.get("city") or details.get("city"),
            company=answers.get("company") or details.get("company"),
            custom_fields=answers if isinstance(answers, dict) else {},
            attribution={"source": "google_form", "form_id": details.get("formId") or details.get("form_id")},
            raw=details,
        )

    def backfill(self, integration: Any, since=None) -> List[NormalizedLead]:
        custom_leads = poll_via_configured_url(self, integration)
        if custom_leads:
            return custom_leads

        creds = decrypt_credentials(getattr(integration, "encrypted_credentials", ""))
        access_token = (creds.get("access_token") or "").strip()
        form_id = (creds.get("form_id") or getattr(integration, "external_account_id", "") or "").strip()
        if not access_token or not form_id:
            return []

        url = f"https://forms.googleapis.com/v1/forms/{form_id}/responses"
        records = fetch_json_records(url, headers={"Authorization": f"Bearer {access_token}"})
        leads: List[NormalizedLead] = []
        for rec in records:
            normalized = self.normalize(rec)
            if normalized.external_lead_id:
                leads.append(normalized)
        return leads
