"""Reports, dashboard and public routes (api.md §12, and the public surfaces)."""
from django.urls import path

from . import dashboard_kpis, public_views, views

report_urlpatterns = [
    path("", views.ReportCatalogueView.as_view(), name="reports-catalogue"),
    path(
        "<str:report_key>/export/",
        views.ReportExportView.as_view(),
        name="reports-export",
    ),
    path("<str:report_key>/", views.ReportView.as_view(), name="reports-run"),
]

dashboard_urlpatterns = [
    path("kpis/", dashboard_kpis.DashboardKpisView.as_view(), name="dashboard-kpis"),
]

public_urlpatterns = [
    # Public lead forms (api.md §9.7)
    path(
        "forms/<uuid:form_id>/",
        public_views.PublicFormView.as_view(),
        name="public-form",
    ),
    path(
        "forms/<uuid:form_id>/submit/",
        public_views.PublicFormSubmitView.as_view(),
        name="public-form-submit",
    ),
]
