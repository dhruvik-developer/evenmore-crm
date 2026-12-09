"""
Provider adapter interface and standard normalized data structures.
"""
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Dict, List, Optional
from django.http import HttpRequest, HttpResponse


@dataclass
class NormalizedLead:
    """
    Standard common representation of an ingested lead regardless of provider source.
    """
    provider: str
    external_lead_id: str
    first_name: Optional[str] = None
    last_name: Optional[str] = None
    full_name: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    city: Optional[str] = None
    company: Optional[str] = None
    job_title: Optional[str] = None
    custom_fields: Dict[str, Any] = field(default_factory=dict)
    attribution: Dict[str, Any] = field(default_factory=dict)
    submitted_at: Optional[datetime] = None
    raw: Dict[str, Any] = field(default_factory=dict)

    @property
    def name(self) -> str:
        """Resolved display name: full_name or combined first + last name ("" if none)."""
        if self.full_name and self.full_name.strip():
            return self.full_name.strip()
        parts = [p for p in (self.first_name, self.last_name) if p and p.strip()]
        if parts:
            return " ".join(parts).strip()
        return ""


@dataclass
class InboundLeadEvent:
    """
    Extracted lead event parsed from an inbound webhook payload.
    """
    external_lead_id: str
    external_account_id: Optional[str] = None  # e.g. Page ID, Ad Account ID
    external_form_id: Optional[str] = None
    external_campaign_id: Optional[str] = None
    external_adset_id: Optional[str] = None
    external_ad_id: Optional[str] = None
    created_time: Optional[datetime] = None
    raw_payload: Dict[str, Any] = field(default_factory=dict)


class LeadSourceProvider(ABC):
    """
    Common provider adapter interface. Every external lead source (Meta, Google, LinkedIn, etc.)
    implements this interface.
    """

    @property
    @abstractmethod
    def key(self) -> str:
        """Unique provider identifier (e.g. 'meta', 'google', 'linkedin')."""
        pass

    @abstractmethod
    def handle_verification(self, request: HttpRequest) -> Optional[HttpResponse]:
        """
        Handles provider-specific URL verification / webhook handshake.
        Return an HttpResponse (e.g. 200 with challenge) or None if verification is not supported.
        """
        pass

    @abstractmethod
    def verify_authenticity(self, request: HttpRequest) -> bool:
        """
        Validates that the incoming request is genuine.
        Uses HMAC signature, shared key, or token based on provider requirement.
        """
        pass

    @abstractmethod
    def parse_events(self, request: HttpRequest) -> List[InboundLeadEvent]:
        """
        Extracts one or more lead events from the webhook payload.
        A single request may contain multiple entries/events.
        """
        pass

    @abstractmethod
    def fetch_lead_details(self, event: InboundLeadEvent, integration: Any) -> Dict[str, Any]:
        """
        Retrieves full lead data. If the webhook only contained IDs (like Meta Graph API),
        makes an API call using integration credentials. If full data is already in payload,
        returns the payload.
        """
        pass

    @abstractmethod
    def normalize(self, details: Dict[str, Any], event: Optional[InboundLeadEvent] = None) -> NormalizedLead:
        """
        Converts provider-specific data dictionary into a canonical NormalizedLead object.
        """
        pass

    def backfill(self, integration: Any, since: Optional[datetime] = None) -> List[NormalizedLead]:
        """
        Optional: Pulls leads via provider API to recover any submissions missed
        while the server was down or unhooked.
        """
        return []


def fetch_json_records(
    url: str,
    headers: Optional[Dict[str, str]] = None,
    timeout: int = 20,
    list_keys: tuple = ("RESPONSE", "leads", "data", "orders", "responses", "results", "items"),
) -> List[Dict[str, Any]]:
    """Fetch JSON from an external polling endpoint and extract a list of record dicts."""
    import json
    import urllib.error
    import urllib.request

    if not url:
        return []

    req_headers = {"Accept": "application/json", "User-Agent": "SwevenCRM/1.0"}
    if headers:
        req_headers.update({k: v for k, v in headers.items() if v})

    req = urllib.request.Request(url, headers=req_headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            payload = json.loads(raw or "{}")
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")[:300]
        raise RuntimeError(f"Polling HTTP {exc.code} from {url}: {body}") from exc
    except Exception as exc:
        raise RuntimeError(f"Polling request failed for {url}: {exc}") from exc

    if isinstance(payload, list):
        return [item for item in payload if isinstance(item, dict)]
    if isinstance(payload, dict):
        for key in list_keys:
            val = payload.get(key)
            if isinstance(val, list):
                return [item for item in val if isinstance(item, dict)]
        if payload.get("lead_id") or payload.get("id") or payload.get("UNIQUE_QUERY_ID"):
            return [payload]
    return []


def poll_via_configured_url(provider: LeadSourceProvider, integration: Any) -> List[NormalizedLead]:
    """Poll a tenant-configured ``poll_url`` (from credentials or settings) and normalize records."""
    from .crypto import decrypt_credentials

    creds = decrypt_credentials(getattr(integration, "encrypted_credentials", ""))
    settings_dict = getattr(integration, "settings", None)
    if not isinstance(settings_dict, dict):
        settings_dict = {}

    poll_url = (creds.get("poll_url") or settings_dict.get("poll_url") or "").strip()
    if not poll_url:
        return []

    api_key = (creds.get("api_key") or creds.get("access_token") or "").strip()
    headers = {}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
        headers["X-Api-Key"] = api_key

    records = fetch_json_records(poll_url, headers=headers)
    results: List[NormalizedLead] = []
    for rec in records:
        normalized = provider.normalize(rec)
        if normalized.external_lead_id:
            results.append(normalized)
    return results
