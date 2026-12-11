"""
Shopify Lead (via Shopify Flow / customer create webhook) provider adapter.
Provider key: shopify_lead
"""
import hashlib
import hmac
import json
import logging
from typing import Any, Dict, List, Optional

from django.conf import settings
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


class ShopifyLeadSourceProvider(LeadSourceProvider):
    """Adapter for Shopify customer/order webhooks converted into CRM leads."""

    @property
    def key(self) -> str:
        return "shopify_lead"

    def handle_verification(self, request: HttpRequest) -> Optional[HttpResponse]:
        # Shopify uses a handshake via X-Shopify-Hmac-SHA256 header.
        return None

    def verify_authenticity(self, request: HttpRequest) -> bool:
        import base64

        secret = getattr(settings, "SHOPIFY_WEBHOOK_SECRET", "") or ""
        provided = (
            request.headers.get("X-Shopify-Hmac-Sha256")
            or request.headers.get("X-Shopify-Hmac-SHA256", "")
        ).strip()
        if secret and provided:
            raw_body = getattr(request, "body", b"")
            digest = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).digest()
            expected_b64 = base64.b64encode(digest).decode("utf-8")
            expected_hex = digest.hex()
            return hmac.compare_digest(expected_b64, provided) or hmac.compare_digest(expected_hex, provided)

        return verify_shared_secret_or_token(
            request,
            self.key,
            header_names=("X-Webhook-Secret", "X-Webhook-Token", "X-Api-Key"),
        )

    def parse_events(self, request: HttpRequest) -> List[InboundLeadEvent]:
        events: List[InboundLeadEvent] = []
        try:
            payload = json.loads(request.body.decode("utf-8") or "{}")
        except Exception:
            return []

        if not isinstance(payload, dict):
            return []

        # Support Shopify Customer webhooks, Order Created webhooks, and Storefront #ContactForm payloads.
        customer = payload.get("customer", {}) if isinstance(payload.get("customer"), dict) else {}
        lead_id = str(
            customer.get("id")
            or payload.get("order_id")
            or payload.get("id")
            or ""
        ).strip()
        if not lead_id and (payload.get("customerEmail") or payload.get("customerMobile") or payload.get("email")):
            canonical = json.dumps(payload, sort_keys=True, default=str)
            lead_id = "shp_" + hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:24]

        if lead_id:
            events.append(
                InboundLeadEvent(
                    external_lead_id=lead_id,
                    external_account_id=str(
                        payload.get("shop_domain")
                        or request.headers.get("X-Shopify-Shop-Domain")
                        or ""
                    ),
                    raw_payload=payload,
                )
            )
        return events

    def fetch_lead_details(self, event: InboundLeadEvent, integration: Any) -> Dict[str, Any]:
        return event.raw_payload or {}

    def normalize(self, details: Dict[str, Any], event: Optional[InboundLeadEvent] = None) -> NormalizedLead:
        customer = details.get("customer", {}) if isinstance(details.get("customer"), dict) else details
        full_name = (
            (customer.get("first_name") and customer.get("last_name")
             and f"{customer.get('first_name')} {customer.get('last_name')}")
            or customer.get("name")
            or details.get("customerName")
        )
        return NormalizedLead(
            provider=self.key,
            external_lead_id=str(customer.get("id") or details.get("id") or (event.external_lead_id if event else "")),
            full_name=full_name,
            email=customer.get("email") or details.get("email") or details.get("customerEmail"),
            phone=customer.get("phone") or details.get("phone") or details.get("customerMobile"),
            city=customer.get("city") or details.get("city"),
            company=customer.get("company") or details.get("company"),
            custom_fields={
                "orders_count": customer.get("orders_count"),
                "total_spent": customer.get("total_spent") or details.get("total_price"),
                "state": customer.get("state"),
                "tags": customer.get("tags"),
                "comment": details.get("customerComment"),
            },
            attribution={"source": "shopify", "shop_domain": details.get("shop_domain")},
            raw=details,
        )

    def backfill(self, integration: Any, since=None) -> List[NormalizedLead]:
        import urllib.parse

        custom_leads = poll_via_configured_url(self, integration)
        if custom_leads:
            return custom_leads

        creds = decrypt_credentials(getattr(integration, "encrypted_credentials", ""))
        shop_domain = (creds.get("shop_domain") or getattr(integration, "external_account_id", "") or "").strip()
        access_token = (creds.get("api_key") or creds.get("access_token") or "").strip()
        if not shop_domain or not access_token:
            return []

        shop_domain = shop_domain.replace("https://", "").replace("http://", "").strip("/")
        query: Dict[str, str] = {"status": "any", "limit": "250"}
        if since is not None:
            query["created_at_min"] = since.isoformat()
        url = f"https://{shop_domain}/admin/api/2024-01/orders.json?{urllib.parse.urlencode(query)}"
        records = fetch_json_records(url, headers={"X-Shopify-Access-Token": access_token})
        leads: List[NormalizedLead] = []
        for rec in records:
            normalized = self.normalize(rec)
            if normalized.external_lead_id:
                leads.append(normalized)
        return leads
