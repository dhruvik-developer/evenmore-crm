"""
Lead source integrations package.
"""
from .base import InboundLeadEvent, LeadSourceProvider, NormalizedLead
from .crypto import decrypt_credentials, encrypt_credentials
from .providers.ai_gen_post import AiGenPostLeadSourceProvider
from .providers.facebook_lead import FacebookLeadSourceProvider
from .providers.google_ads import GoogleAdsLeadSourceProvider
from .providers.google_form import GoogleFormLeadSourceProvider
from .providers.housing import HousingLeadSourceProvider
from .providers.indiamart import IndiaMartLeadSourceProvider
from .providers.just_dial import JustDialLeadSourceProvider
from .providers.magicbricks import MagicbricksLeadSourceProvider
from .providers.meta import MetaLeadSourceProvider
from .providers.meta_conversions_api import MetaConversionsApiLeadSourceProvider
from .providers.ninety_nine_acres import NinetyNineAcresLeadSourceProvider
from .providers.pabbly import PabblyLeadSourceProvider
from .providers.shopify_lead import ShopifyLeadSourceProvider
from .providers.software_suggest import SoftwareSuggestLeadSourceProvider
from .providers.systeme_io import SystemeIoLeadSourceProvider
from .providers.tradeindia import TradeIndiaLeadSourceProvider
from .providers.website_lead import WebsiteLeadSourceProvider
from .providers.wordpress_website import WordPressWebsiteLeadSourceProvider
from .registry import get_provider, list_providers, register_provider

# Register all providers
register_provider(MetaLeadSourceProvider())
register_provider(FacebookLeadSourceProvider())
register_provider(WebsiteLeadSourceProvider())
register_provider(GoogleAdsLeadSourceProvider())
register_provider(GoogleFormLeadSourceProvider())
register_provider(ShopifyLeadSourceProvider())
register_provider(MetaConversionsApiLeadSourceProvider())
register_provider(AiGenPostLeadSourceProvider())
register_provider(IndiaMartLeadSourceProvider())
register_provider(JustDialLeadSourceProvider())
register_provider(SoftwareSuggestLeadSourceProvider())
register_provider(TradeIndiaLeadSourceProvider())
register_provider(NinetyNineAcresLeadSourceProvider())
register_provider(HousingLeadSourceProvider())
register_provider(MagicbricksLeadSourceProvider())
register_provider(WordPressWebsiteLeadSourceProvider())
register_provider(SystemeIoLeadSourceProvider())
register_provider(PabblyLeadSourceProvider())

__all__ = [
    "LeadSourceProvider",
    "NormalizedLead",
    "InboundLeadEvent",
    "register_provider",
    "get_provider",
    "list_providers",
    "encrypt_credentials",
    "decrypt_credentials",
]
