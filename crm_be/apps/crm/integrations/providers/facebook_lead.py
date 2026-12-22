"""
Facebook Lead Ads provider adapter.
Provider key: facebook_lead
"""
from .meta import MetaLeadSourceProvider


class FacebookLeadSourceProvider(MetaLeadSourceProvider):
    """Adapter for Facebook Lead Ads webhooks and Graph API lead retrieval."""

    @property
    def key(self) -> str:
        return "facebook_lead"
