"""
Integration catalog — the full list of lead-source integration options
shown in the admin portal (mirrors the integration marketplace image).

Each entry:
  key         - provider key used in LeadSourceIntegration.provider
  label       - human-readable name
  category    - one of: leads_ads, business_directories, real_estate_builders
  description - short description shown in the admin portal
  icon        - lucide-react icon name (frontend)
  requires    - list of credential fields the admin must configure
  feature_key - SAAS_FEATURE_CATALOGUE key required to use this integration
  defaultPrice - default monthly add-on price in INR
"""
from typing import Dict, List

INTEGRATION_CATALOGUE: List[Dict] = [
    # ── LEADS & ADS ──────────────────────────────────────────────
    {
        "key": "meta",
        "label": "Meta Lead Ads",
        "category": "leads_ads",
        "description": "Connect Meta Lead Ads (Facebook & Instagram) to automatically capture lead form submissions in real time.",
        "icon": "facebook",
        "requires": ["access_token", "page_id", "app_secret"],
        "external_account_field": "page_id",
        "external_account_label": "Facebook Page ID",
        "feature_key": "webhooks",
        "defaultPrice": 499,
    },
    {
        "key": "meta_conversions_api",
        "label": "Meta Conversions API",
        "category": "leads_ads",
        "description": "Connect Meta Conversions API (CAPI) to send server-side lead stage events back to Facebook & Instagram ad campaigns.",
        "icon": "share2",
        "requires": ["access_token", "pixel_id"],
        "external_account_field": "pixel_id",
        "external_account_label": "Meta Pixel / Dataset ID",
        "feature_key": "webhooks",
        "defaultPrice": 399,
    },
    {
        "key": "facebook_lead",
        "label": "Facebook Lead",
        "category": "leads_ads",
        "description": "Use Third-party Facebook Lead Integrations to capture, track, and manage leads.",
        "icon": "facebook",
        "requires": ["access_token", "page_id", "app_secret"],
        "external_account_field": "page_id",
        "external_account_label": "Facebook Page ID",
        "feature_key": "webhooks",
        "defaultPrice": 299,
    },
    {
        "key": "website_lead",
        "label": "Website Lead",
        "category": "leads_ads",
        "description": "Best way to integrate website leads into your CRM to automate data capture.",
        "icon": "globe",
        "requires": ["webhook_secret"],
        "feature_key": "webhooks",
        "defaultPrice": 199,
    },
    {
        "key": "google_ads",
        "label": "Google Ads",
        "category": "leads_ads",
        "description": "Capture high-quality leads through Google Ads Forms, manage them.",
        "icon": "google",
        "requires": ["access_token", "developer_token", "webhook_secret"],
        "feature_key": "webhooks",
        "defaultPrice": 499,
    },
    {
        "key": "google_form",
        "label": "Google Form",
        "category": "leads_ads",
        "description": "Integrate Google Lead Forms into your CRM to capture and manage leads.",
        "icon": "file-text",
        "requires": ["access_token", "form_id"],
        "feature_key": "webhooks",
        "defaultPrice": 199,
    },
    {
        "key": "shopify_lead",
        "label": "Shopify Lead",
        "category": "leads_ads",
        "description": "Connect Shopify with Evenmore CRM using Shopify Flow. Auto-capture new order leads.",
        "icon": "shopping-bag",
        "requires": ["api_key", "api_secret", "shop_domain"],
        "feature_key": "webhooks",
        "defaultPrice": 399,
    },
    # ── BUSINESS DIRECTORIES ─────────────────────────────────────
    {
        "key": "indiamart",
        "label": "IndiaMart",
        "category": "business_directories",
        "description": "Simplify lead management by integrating IndiaMART inquiries.",
        "icon": "building-2",
        "requires": ["api_key"],
        "feature_key": "webhooks",
        "defaultPrice": 399,
    },
    {
        "key": "just_dial",
        "label": "Just Dial",
        "category": "business_directories",
        "description": "With Just Dial Integration, effortlessly reach and engage potential customers.",
        "icon": "phone",
        "requires": ["api_key"],
        "feature_key": "webhooks",
        "defaultPrice": 399,
    },
    {
        "key": "software_suggest",
        "label": "Software Suggest",
        "category": "business_directories",
        "description": "Use Software Suggest Integration to efficiently collect leads by presenting software recommendations.",
        "icon": "cpu",
        "requires": ["api_key"],
        "feature_key": "webhooks",
        "defaultPrice": 299,
    },
    {
        "key": "tradeindia",
        "label": "TradeIndia",
        "category": "business_directories",
        "description": "Evenmore CRM Software now integrates with TradeIndia, simplifying lead capture.",
        "icon": "handshake",
        "requires": ["api_key"],
        "feature_key": "webhooks",
        "defaultPrice": 399,
    },
    # ── REAL ESTATE & BUILDERS ───────────────────────────────────
    {
        "key": "ninety_nine_acres",
        "label": "99acres",
        "category": "real_estate_builders",
        "description": "Learn how 99 Acres Integration can supercharge your lead generation.",
        "icon": "building",
        "requires": ["api_key"],
        "feature_key": "webhooks",
        "defaultPrice": 399,
    },
    {
        "key": "housing",
        "label": "Housing",
        "category": "real_estate_builders",
        "description": "Use Housing Integration to gather valuable leads smoothly, simplified.",
        "icon": "home",
        "requires": ["api_key"],
        "feature_key": "webhooks",
        "defaultPrice": 399,
    },
    {
        "key": "magicbricks",
        "label": "Magicbricks",
        "category": "real_estate_builders",
        "description": "Magicbricks Integration helps you capture valuable leads. Simplify lead management.",
        "icon": "home",
        "requires": ["api_key"],
        "feature_key": "webhooks",
        "defaultPrice": 399,
    },
    {
        "key": "wordpress_website",
        "label": "WordPress Website",
        "category": "web_automation",
        "description": "Implement powerful integrations on your WordPress site to improve lead capture.",
        "icon": "wordpress",
        "requires": ["webhook_secret"],
        "feature_key": "webhooks",
        "defaultPrice": 199,
    },
    {
        "key": "systeme_io",
        "label": "Systeme.io",
        "category": "web_automation",
        "description": "Connect Systeme.io with your CRM for smooth lead capture, organized automation.",
        "icon": "zap",
        "requires": ["api_key"],
        "feature_key": "webhooks",
        "defaultPrice": 299,
    },
    {
        "key": "pabbly",
        "label": "Pabbly",
        "category": "web_automation",
        "description": "Pabbly Integration for better lead automation and workflow connectivity.",
        "icon": "link",
        "requires": ["webhook_secret"],
        "feature_key": "webhooks",
        "defaultPrice": 299,
    },
    # ── Existing (already implemented) ───────────────────────────
    {
        "key": "ai_gen_post",
        "label": "Ai Gen Post",
        "category": "leads_ads",
        "description": "Connect AI content generation and social lead workflows.",
        "icon": "bot",
        "requires": ["webhook_secret"],
        "feature_key": "ai_gen_post",
        "defaultPrice": 399,
    },
]

DEFAULT_INTEGRATION_PRICES: Dict[str, int] = {
    item["key"]: item.get("defaultPrice", 0) for item in INTEGRATION_CATALOGUE
}


POLLING_PROVIDER_KEYS = {
    "meta",
    "facebook_lead",
    "google_ads",
    "google_form",
    "shopify_lead",
    "indiamart",
    "just_dial",
    "software_suggest",
    "tradeindia",
    "ninety_nine_acres",
    "housing",
    "magicbricks",
}


def _enrich_item(item: Dict) -> Dict:
    enriched = dict(item)
    key = enriched.get("key", "")
    enriched["supports_polling"] = key in POLLING_PROVIDER_KEYS
    enriched["webhook_path"] = f"/webhooks/leads/{key}/"
    return enriched


def get_integration_by_key(key: str) -> Dict | None:
    for item in INTEGRATION_CATALOGUE:
        if item["key"] == key:
            return _enrich_item(item)
    return None


def get_categories() -> List[Dict]:
    """Return grouped categories with their integrations."""
    categories: Dict[str, List[Dict]] = {}
    for item in INTEGRATION_CATALOGUE:
        cat = item["category"]
        categories.setdefault(cat, []).append(_enrich_item(item))
    return [
        {
            "key": cat_key,
            "label": _category_label(cat_key),
            "integrations": cat_items,
        }
        for cat_key, cat_items in categories.items()
    ]


def _category_label(key: str) -> str:
    labels = {
        "leads_ads": "Leads & Ads",
        "business_directories": "Business Directories",
        "real_estate_builders": "Real Estate & Builders",
        "web_automation": "Websites & Automation",
    }
    return labels.get(key, key)
