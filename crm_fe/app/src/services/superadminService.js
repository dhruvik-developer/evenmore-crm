import { api, buildQuery } from './api';

export const superadminService = {
  getDashboard(config) {
    return api.get('/superadmin/dashboard/', config);
  },

  // Plans & Feature Pricing
  listPlans() {
    return api.get('/superadmin/plans/');
  },
  createPlan(payload) {
    return api.post('/superadmin/plans/', payload);
  },
  updatePlan(id, payload) {
    return api.patch(`/superadmin/plans/${id}/`, payload);
  },
  deletePlan(id) {
    return api.delete(`/superadmin/plans/${id}/`);
  },
  getFeatureCatalogue() {
    return api.get('/superadmin/plans/feature-catalogue/');
  },
  getPricingCatalogue() {
    return api.get('/superadmin/pricing-catalogue/');
  },
  updatePricingCatalogue(payload) {
    return api.patch('/superadmin/pricing-catalogue/', payload);
  },

  // Tenants / Customers
  listTenants(params = {}) {
    return api.get(`/superadmin/clients/${buildQuery(params)}`);
  },
  createTenant(payload) {
    return api.post('/superadmin/clients/', payload);
  },
  updateTenant(id, payload) {
    return api.patch(`/superadmin/clients/${id}/`, payload);
  },
  deleteTenant(id) {
    return api.delete(`/superadmin/clients/${id}/`);
  },
  assignPlan(id, payload) {
    return api.post(`/superadmin/clients/${id}/assign-plan/`, payload);
  },
  suspendTenant(id) {
    return api.post(`/superadmin/clients/${id}/suspend/`, {});
  },
  activateTenant(id) {
    return api.post(`/superadmin/clients/${id}/activate/`, {});
  },
  grantExtraTime(id, payload) {
    return api.post(`/superadmin/clients/${id}/grant-extra-time/`, payload);
  },
  listRenewalRequests(params = {}) {
    return api.get(`/superadmin/renewal-requests/${buildQuery(params)}`);
  },
  approveRenewalRequest(id, payload = {}) {
    return api.post(`/superadmin/renewal-requests/${id}/approve/`, payload);
  },
  rejectRenewalRequest(id, payload = {}) {
    return api.post(`/superadmin/renewal-requests/${id}/reject/`, payload);
  },
  listSubscriptionHistory(params = {}) {
    return api.get(`/superadmin/subscription-history/${buildQuery(params)}`);
  },
  getTenantSubscriptionHistory(id, params = {}) {
    return api.get(`/superadmin/clients/${id}/subscription-history/${buildQuery(params)}`);
  },
  listTenantUsers(id) {
    return api.get(`/superadmin/clients/${id}/users/`);
  },
  createTenantUser(id, payload) {
    return api.post(`/superadmin/clients/${id}/users/`, payload);
  },
  changeTenantPassword(id, payload) {
    return api.post(`/superadmin/clients/${id}/change-password/`, payload);
  },
  listTenantRoles(id) {
    return api.get(`/superadmin/clients/${id}/roles/`);
  },
  createTenantRole(id, payload) {
    return api.post(`/superadmin/clients/${id}/roles/`, payload);
  },
  updateTenantRole(id, roleId, payload) {
    return api.patch(`/superadmin/clients/${id}/roles/${roleId}/`, payload);
  },
  deleteTenantRole(id, roleId) {
    return api.delete(`/superadmin/clients/${id}/roles/${roleId}/`);
  },
  getPermissionCatalogue() {
    return api.get('/superadmin/clients/permission-catalogue/');
  },
  switchTenantToken(id) {
    return api.post(`/superadmin/clients/${id}/switch-token/`, {});
  },

  // Platform Directories
  listUsers(params = {}) {
    return api.get(`/superadmin/users/${buildQuery(params)}`);
  },
  listLeads(params = {}) {
    return api.get(`/superadmin/leads/${buildQuery(params)}`);
  },
  getAccessControl() {
    return api.get('/superadmin/access-control/');
  },

  // Integration Management (SuperAdmin)
  getIntegrationCatalogue() {
    return api.get('/superadmin/integrations/catalog/');
  },
  listAllIntegrations(params = {}) {
    return api.get(`/superadmin/integrations/${buildQuery(params)}`);
  },
  listTenantIntegrations(clientId) {
    return api.get(`/superadmin/clients/${clientId}/integrations/`);
  },
  createTenantIntegration(clientId, payload) {
    return api.post(`/superadmin/clients/${clientId}/integrations/`, payload);
  },
  setTenantAllowedIntegrations(clientId, allowedIntegrations) {
    return api.post(`/superadmin/clients/${clientId}/integrations/subscriptions/`, {
      allowed_integrations: allowedIntegrations,
    });
  },
  setIntegrationCredentials(clientId, integrationId, credentials, extra = {}) {
    return api.post(`/superadmin/clients/${clientId}/integrations/${integrationId}/credentials/`, {
      credentials,
      ...extra,
    });
  },
  toggleIntegration(clientId, integrationId, isActive) {
    return api.post(`/superadmin/clients/${clientId}/integrations/${integrationId}/toggle/`, { is_active: isActive });
  },
  syncIntegration(clientId, integrationId, data = {}) {
    return api.post(`/superadmin/clients/${clientId}/integrations/${integrationId}/sync/`, data);
  },
};

export default superadminService;
