"""
Facebook Lead Ads provider adapter.
Provider key: facebook_lead
"""
import hashlib
import hmac
import json
import logging
from datetime import datetime, timezone as dt_timezone
from typing import Any, Dict, List, Optional

from django.conf import settings
from django.http import HttpRequest, HttpResponse

from ..base import InboundLeadEvent, LeadSourceProvider, NormalizedLead
from ..crypto import decrypt_credentials

logger = logging.getLogger(__name__)


class FacebookLeadSourceProvider(LeadSourceProvider):
    """Adapter for Facebook Lead Ads webhooks and Graph API lead retrieval."""

    @property
    def key(self) -> str:
        return "facebook_lead"

    def handle_verification(self, request: HttpRequest) -> Optional[HttpResponse]:
        mode = request.GET.get("hub.mode")
        verify_token = request.GET.get("hub.verify_token", "")
        challenge = request.GET.get("hub.challenge", "")

        configured_token = getattr(settings, "META_WEBHOOK_VERIFY_TOKEN", "") or ""

        if mode == "subscribe" and configured_token and hmac.compare_digest(verify_token, configured_token):
            logger.info("Facebook Lead webhook verification successful")
            return HttpResponse(challenge, content_type="text/plain", status=200)

        return HttpResponse("Verification failed", content_type="text/plain", status=403)

    def verify_authenticity(self, request: HttpRequest) -> bool:
        signature_header = (
            request.headers.get("X-Hub-Signature-256")
            or request.META.get("HTTP_X_HUB_SIGNATURE_256", "")
        )
        if not signature_header or not signature_header.startswith("sha256="):
            return False

        received_hash = signature_header[7:].strip()
        raw_body = getattr(request, "body", b"")

        secrets_to_try = []
        app_secret = getattr(settings, "META_APP_SECRET", "") or ""
        if app_secret:
            secrets_to_try.append(app_secret)
        else:
            from apps.crm.models import LeadSourceIntegration
            for row in LeadSourceIntegration.objects.filter(
                provider=self.key, is_active=True, deleted_at__isnull=True
            ).only("encrypted_credentials"):
                creds = decrypt_credentials(row.encrypted_credentials)
                tenant_secret = creds.get("app_secret")
                if tenant_secret:
                    secrets_to_try.append(str(tenant_secret))

        for secret in secrets_to_try:
            computed_hash = hmac.new(
                secret.encode("utf-8"), raw_body, hashlib.sha256
            ).hexdigest()
            if hmac.compare_digest(computed_hash, received_hash):
                return True
        return False

    def parse_events(self, request: HttpRequest) -> List[InboundLeadEvent]:
        events: List[InboundLeadEvent] = []
        try:
            payload = json.loads(request.body.decode("utf-8") or "{}")
        except Exception:
            return []

        for entry in payload.get("entry", []):
            entry_page_id = str(entry.get("id", "")) if entry.get("id") else None
            for change in entry.get("changes", []):
                if change.get("field") != "leadgen":
                    continue
                val = change.get("value", {})
                if not isinstance(val, dict):
                    continue
                leadgen_id = str(val.get("leadgen_id") or "")
                if not leadgen_id:
                    continue
                created_ts = val.get("created_time")
                created_dt = None
                if created_ts:
                    try:
                        created_dt = datetime.fromtimestamp(int(created_ts), tz=dt_timezone.utc)
                    except (ValueError, TypeError, OverflowError):
                        pass
                page_id = str(val.get("page_id") or entry_page_id or "")
                form_id = str(val.get("form_id") or "") if val.get("form_id") else None
                ad_id = str(val.get("ad_id") or "") if val.get("ad_id") else None
                adset_id = str(val.get("adgroup_id") or val.get("adset_id") or "") if (val.get("adgroup_id") or val.get("adset_id")) else None
                events.append(
                    InboundLeadEvent(
                        external_lead_id=leadgen_id,
                        external_account_id=page_id or None,
                        external_form_id=form_id,
                        external_adset_id=adset_id,
                        external_ad_id=ad_id,
                        created_time=created_dt,
                        raw_payload=val,
                    )
                )
        return events

    def fetch_lead_details(self, event: InboundLeadEvent, integration: Any) -> Dict[str, Any]:
        credentials = decrypt_credentials(getattr(integration, "encrypted_credentials", ""))
        access_token = credentials.get("access_token") or credentials.get("page_access_token")
        if not access_token:
            raise ValueError(f"Integration {integration.id} has no valid Facebook access token")

        version = getattr(settings, "META_GRAPH_API_VERSION", "v21.0") or "v21.0"
        import urllib.parse
        import urllib.request
        url = (
            f"https://graph.facebook.com/{version}/{event.external_lead_id}?"
            + urllib.parse.urlencode({
                "fields": "id,created_time,field_data,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,platform",
                "access_token": access_token,
            })
        )
        req = urllib.request.Request(url, headers={"User-Agent": "Evenmore-CRM/1.0"})
        with urllib.request.urlopen(req, timeout=15) as resp:
            return json.loads(resp.read().decode("utf-8"))

    def normalize(self, details: Dict[str, Any], event: Optional[InboundLeadEvent] = None) -> NormalizedLead:
        external_lead_id = str(details.get("id") or (event.external_lead_id if event else ""))
        field_data = details.get("field_data", [])
        custom_fields: Dict[str, Any] = {}
        first_name = last_name = full_name = email = phone = city = company = job_title = None
        for item in field_data:
            if not isinstance(item, dict):
                continue
            name = (item.get("name") or "").strip().lower()
            values = item.get("values", [])
            val = values[0].strip() if (values and isinstance(values[0], str)) else (values[0] if values else None)
            if val is None:
                continue
            if name in ("full_name", "fullname", "name"):
                full_name = str(val)
            elif name in ("first_name", "firstname"):
                first_name = str(val)
            elif name in ("last_name", "lastname"):
                last_name = str(val)
            elif name in ("email", "email_address"):
                email = str(val).strip().lower()
            elif name in ("phone_number", "phone", "mobile", "contact_number"):
                phone = str(val)
            elif name in ("city", "town"):
                city = str(val)
            elif name in ("company_name", "company", "organization"):
                company = str(val)
            elif name in ("job_title", "jobtitle", "designation", "title"):
                job_title = str(val)
            else:
                custom_fields[item.get("name") or name] = val if len(values) <= 1 else values
        attribution = {
            "platform": str(details.get("platform") or "facebook").lower(),
            "campaignId": details.get("campaign_id"),
            "campaignName": details.get("campaign_name"),
            "adSetId": details.get("adset_id") or (event.external_adset_id if event else None),
            "adSetName": details.get("adset_name"),
            "adId": details.get("ad_id") or (event.external_ad_id if event else None),
            "adName": details.get("ad_name"),
            "formId": details.get("form_id") or (event.external_form_id if event else None),
            "formName": details.get("form_name"),
        }
        return NormalizedLead(
            provider=self.key,
            external_lead_id=external_lead_id,
            first_name=first_name,
            last_name=last_name,
            full_name=full_name,
            email=email,
            phone=phone,
            city=city,
            company=company,
            job_title=job_title,
            custom_fields=custom_fields,
            attribution=attribution,
            submitted_at=details.get("created_time") and datetime.fromisoformat(
                details["created_time"].replace("+0000", "+00:00")
            ) or None,
            raw=details,
        )

    def backfill(self, integration: Any, since=None) -> List[NormalizedLead]:
        return []
