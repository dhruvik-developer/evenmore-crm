"""CRM routes (api.md §9). Paths for leads, tasks and forms match ``crmService``."""
from django.urls import include, path
from rest_framework.routers import DefaultRouter

from . import views
from .integrations.views import (
    AiGenPostConnectView,
    AiGenPostDisconnectView,
    IntegrationCatalogView,
    LeadSourceIntegrationViewSet,
    LeadWebhookView,
    MetaCapiEventsView,
    MetaLeadIntegrationStatusView,
)

router = DefaultRouter(trailing_slash=True)
router.register("leads", views.LeadViewSet, basename="crm-leads")
router.register("stages", views.StageViewSet, basename="crm-stages")
router.register("deal-stages", views.DealStageViewSet, basename="crm-deal-stages")
router.register("stage-tasks", views.StageTaskViewSet, basename="crm-stage-tasks")
router.register("master-tasks", views.MasterTaskViewSet, basename="crm-master-tasks")
router.register("tasks", views.TaskViewSet, basename="crm-tasks")
router.register("meetings", views.MeetingViewSet, basename="crm-meetings")
router.register(
    "task-allocations", views.TaskAllocationViewSet, basename="crm-task-allocations"
)
router.register("calling-pools", views.CallingPoolViewSet, basename="crm-calling-pools")
router.register("deals", views.DealViewSet, basename="crm-deals")
router.register("contracts", views.ContractViewSet, basename="crm-contracts")
router.register("contract-templates", views.ContractTemplateViewSet, basename="crm-contract-templates")
router.register("projects", views.CrmProjectViewSet, basename="crm-projects")
router.register("sources", views.SourceViewSet, basename="crm-sources")
router.register("industries", views.IndustryViewSet, basename="crm-industries")
router.register("lost-reasons", views.LostReasonViewSet, basename="crm-lost-reasons")
router.register(
    "user-allocations", views.UserAllocationViewSet, basename="crm-user-allocations"
)
router.register("user-locations", views.UserLocationViewSet, basename="crm-user-locations")
router.register("forms", views.FormViewSet, basename="crm-forms")
router.register("greeting-templates", views.GreetingTemplateViewSet, basename="crm-greeting-templates")
router.register("greeting-logs", views.GreetingLogViewSet, basename="crm-greeting-logs")

urlpatterns = [
    path("webhooks/<str:provider>/", LeadWebhookView.as_view(), name="crm-lead-webhook"),
    path("integrations/catalog/", IntegrationCatalogView.as_view(), name="crm-integration-catalog"),
    path("integrations/", LeadSourceIntegrationViewSet.as_view({"get": "list", "post": "create"}), name="crm-integration-list"),
    path("integrations/<uuid:pk>/", LeadSourceIntegrationViewSet.as_view({"get": "retrieve", "patch": "partial_update", "delete": "destroy"}), name="crm-integration-detail"),
    path("integrations/<uuid:pk>/sync/", LeadSourceIntegrationViewSet.as_view({"post": "sync"}), name="crm-integration-sync"),
    path("integrations/meta/", MetaLeadIntegrationStatusView.as_view(), name="crm-meta-status"),
    path("integrations/capi/events/", MetaCapiEventsView.as_view(), name="crm-capi-events"),
    path("integrations/ai-gen-post/", AiGenPostConnectView.as_view(), name="crm-ai-gen-post-status"),
    path("integrations/ai-gen-post/connect/", AiGenPostConnectView.as_view(), name="crm-ai-gen-post-connect"),
    path("integrations/ai-gen-post/disconnect/", AiGenPostDisconnectView.as_view(), name="crm-ai-gen-post-disconnect"),
    path("team-roster/", views.TeamRosterView.as_view(), name="crm-team-roster"),
    path("setup/", views.CrmSetupView.as_view(), name="crm-setup"),
    path("dashboard/", views.CrmDashboardView.as_view(), name="crm-dashboard"),
    path("reminders/", views.ReminderView.as_view(), name="crm-reminders"),
    path("calendar/", views.CalendarFeedView.as_view(), name="crm-calendar"),
    path("greetings/upcoming/", views.UpcomingCelebrationsView.as_view(), name="crm-greetings-upcoming"),
    path("reports/<str:report_key>/", views.CrmReportView.as_view(), name="crm-reports"),
    path("calling-report/", views.CallingReportView.as_view(), name="crm-calling-report"),
    path("", include(router.urls)),
]
