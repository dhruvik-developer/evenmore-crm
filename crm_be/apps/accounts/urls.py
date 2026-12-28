"""Auth (api.md §2) and Administration (api.md §3) routes."""
from django.urls import include, path
from rest_framework.routers import DefaultRouter

from . import views
from .superadmin import (
    SuperAdminAccessControlView,
    SuperAdminAllIntegrationsView,
    SuperAdminClientViewSet,
    SuperAdminDashboardView,
    SuperAdminLeadListView,
    SuperAdminPlanViewSet,
    SuperAdminPricingCatalogueView,
    SuperAdminRenewalRequestApproveView,
    SuperAdminRenewalRequestListView,
    SuperAdminRenewalRequestRejectView,
    SuperAdminSetIntegrationCredentialsView,
    SuperAdminSubscriptionHistoryListView,
    SuperAdminTenantIntegrationSubscriptionsView,
    SuperAdminTenantIntegrationsView,
    SuperAdminSyncIntegrationView,
    SuperAdminToggleIntegrationView,
    SuperAdminUserListView,
    SuperAdminIntegrationCatalogView,
)

router = DefaultRouter(trailing_slash=True)
router.register("users", views.UserViewSet, basename="admin-users")
router.register("roles", views.RoleViewSet, basename="admin-roles")
router.register("clients", views.ClientViewSet, basename="admin-clients")
router.register("departments", views.DepartmentViewSet, basename="admin-departments")

superadmin_router = DefaultRouter(trailing_slash=True)
superadmin_router.register("clients", SuperAdminClientViewSet, basename="superadmin-clients")
superadmin_router.register("plans", SuperAdminPlanViewSet, basename="superadmin-plans")

auth_urlpatterns = [
    path("signup/", views.TenantSignupView.as_view(), name="auth-signup"),
    path("login/", views.LoginView.as_view(), name="auth-login"),
    # Development-only test-account picker (settings.TEST_LOGIN_PICKER).
    path("test-accounts/", views.TestAccountsView.as_view(), name="auth-test-accounts"),
    path("refresh/", views.RefreshView.as_view(), name="auth-refresh"),
    path("logout/", views.LogoutView.as_view(), name="auth-logout"),
    path("me/", views.MeView.as_view(), name="auth-me"),
    path("change-password/", views.ChangePasswordView.as_view(), name="auth-change-password"),
    path("forgot-password/", views.ForgotPasswordView.as_view(), name="auth-forgot-password"),
    path("verify-otp/", views.VerifyOTPView.as_view(), name="auth-verify-otp"),
    path("reset-password/", views.ResetPasswordView.as_view(), name="auth-reset-password"),
    path("sessions/", views.SessionListView.as_view(), name="auth-sessions"),
    path("sessions/<uuid:pk>/", views.SessionDetailView.as_view(), name="auth-session-detail"),
    path("impersonate-customer/", views.ImpersonateCustomerView.as_view(), name="auth-impersonate-customer"),
    path("subscription/renew-request/", views.TenantSubscriptionRenewRequestView.as_view(), name="auth-subscription-renew-request"),
]

admin_urlpatterns = [
    path("permissions/", views.PermissionCatalogueView.as_view(), name="admin-permissions"),
    path("", include(router.urls)),
]

superadmin_urlpatterns = [
    path("dashboard/", SuperAdminDashboardView.as_view(), name="superadmin-dashboard"),
    path("users/", SuperAdminUserListView.as_view(), name="superadmin-users"),
    path("leads/", SuperAdminLeadListView.as_view(), name="superadmin-leads"),
    path("access-control/", SuperAdminAccessControlView.as_view(), name="superadmin-access-control"),
    path("pricing-catalogue/", SuperAdminPricingCatalogueView.as_view(), name="superadmin-pricing-catalogue"),
    path("integrations/catalog/", SuperAdminIntegrationCatalogView.as_view(), name="superadmin-integration-catalog"),
    path("integrations/", SuperAdminAllIntegrationsView.as_view(), name="superadmin-all-integrations"),
    path("clients/<uuid:client_id>/integrations/", SuperAdminTenantIntegrationsView.as_view(), name="superadmin-tenant-integrations"),
    path("clients/<uuid:client_id>/integrations/subscriptions/", SuperAdminTenantIntegrationSubscriptionsView.as_view(), name="superadmin-tenant-integration-subscriptions"),
    path("clients/<uuid:client_id>/integrations/<uuid:integration_id>/credentials/", SuperAdminSetIntegrationCredentialsView.as_view(), name="superadmin-set-integration-credentials"),
    path("clients/<uuid:client_id>/integrations/<uuid:integration_id>/toggle/", SuperAdminToggleIntegrationView.as_view(), name="superadmin-toggle-integration"),
    path("clients/<uuid:client_id>/integrations/<uuid:integration_id>/sync/", SuperAdminSyncIntegrationView.as_view(), name="superadmin-sync-integration"),
    path("renewal-requests/", SuperAdminRenewalRequestListView.as_view(), name="superadmin-renewal-requests"),
    path("renewal-requests/<uuid:pk>/approve/", SuperAdminRenewalRequestApproveView.as_view(), name="superadmin-renewal-request-approve"),
    path("renewal-requests/<uuid:pk>/reject/", SuperAdminRenewalRequestRejectView.as_view(), name="superadmin-renewal-request-reject"),
    path("subscription-history/", SuperAdminSubscriptionHistoryListView.as_view(), name="superadmin-subscription-history"),
    path("", include(superadmin_router.urls)),
]
