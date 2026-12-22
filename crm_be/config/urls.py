"""
Root URL configuration.

Base path ``/api/v1`` with DRF trailing slashes (api.md §1.1). Every path here
matches what ``services/domainServices.js`` already emits -- api.md §0 is
explicit that those signatures are part of the contract.
"""
from django.conf import settings
from django.contrib import admin
from django.urls import include, path
from drf_spectacular.views import (
    SpectacularAPIView,
    SpectacularRedocView,
    SpectacularSwaggerView,
)

from apps.accounts.urls import admin_urlpatterns, auth_urlpatterns, superadmin_urlpatterns
from apps.crm.integrations.views import LeadWebhookView
from apps.reports.urls import dashboard_urlpatterns, public_urlpatterns, report_urlpatterns

api_v1 = [
    # Inbound lead webhooks (Meta, Google, etc.)
    path("webhooks/leads/<str:provider>/", LeadWebhookView.as_view(), name="lead-webhook-api"),
    # Identity and administration (api.md §2, §3)
    path("auth/", include(auth_urlpatterns)),
    path("admin/", include(admin_urlpatterns)),
    path("superadmin/", include(superadmin_urlpatterns)),
    # Shared parties & product/category masters
    path("parties/", include("apps.masters.urls")),
    path("masters/parties/", include("apps.masters.urls")),
    path("masters/", include("apps.masters.urls_products")),
    path("inventory/", include("apps.masters.urls_products")),
    # Modules (api.md §9, §11)
    path("crm/", include("apps.crm.urls")),
    path("chat/", include("apps.chat.urls")),
    path("hrms/", include("apps.hrms.urls")),
    # Reports and dashboards (api.md §12)
    path("reports/", include(report_urlpatterns)),
    path("dashboard/", include(dashboard_urlpatterns)),
    # Unauthenticated surfaces (api.md §5.3, §9.7, §10.6, §11.5)
    path("public/", include(public_urlpatterns)),
    # Platform: files, notifications, audit, settings, search, support
    path("", include("apps.core.urls")),
]

if settings.DEBUG or getattr(settings, "ENABLE_DOCS", False):
    api_v1.extend([
        # OpenAPI 3.1, generated from the models so it cannot drift (db.md §14.2)
        path("schema/", SpectacularAPIView.as_view(), name="schema"),
        path(
            "docs/",
            SpectacularSwaggerView.as_view(url_name="schema"),
            name="swagger-ui",
        ),
        path("redoc/", SpectacularRedocView.as_view(url_name="schema"), name="redoc"),
    ])

urlpatterns = [
    path("webhooks/leads/<str:provider>/", LeadWebhookView.as_view(), name="lead-webhook-root"),
    path("api/v1/", include(api_v1)),
]
if settings.DEBUG or getattr(settings, "ENABLE_DJANGO_ADMIN", False):
    urlpatterns.append(path("django-admin/", admin.site.urls))

# Uploads are never mounted at MEDIA_URL: they are served only through the
# signed FileDownloadView, which sets the anti-XSS headers (apps/core/views.py).

# Errors raised outside a DRF view (URL resolution, middleware) still answer in
# the api.md §1.5 envelope -- never Django's HTML pages.
handler400 = "apps.core.error_views.bad_request"
handler403 = "apps.core.error_views.permission_denied"
handler404 = "apps.core.error_views.not_found"
handler500 = "apps.core.error_views.server_error"
