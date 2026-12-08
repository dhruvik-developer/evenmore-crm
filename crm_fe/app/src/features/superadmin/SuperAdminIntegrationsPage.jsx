import React, { useEffect, useState, useCallback } from 'react';
import {
  Plus,
  Search,
  Building2,
  CreditCard,
  Key,
  ShieldCheck,
  ToggleRight,
  ToggleLeft,
  ExternalLink,
  Globe,
  Facebook,
  Google,
  ShoppingBag,
  FileText,
  Building,
  Home,
  Zap,
  Link,
  Bot,
  ChevronDown,
  X,
  RefreshCw,
} from 'lucide-react';
import superadminService from '../../services/superadminService';
import { useAppStore } from '../../stores/appStore';
import { PageHeader } from '../../components/ui/PageHeader';

const CATEGORY_LABELS = {
  leads_ads: 'Leads & Ads',
  business_directories: 'Business Directories',
  real_estate_builders: 'Real Estate & Builders',
};

const CATEGORY_ICONS = {
  leads_ads: Facebook,
  business_directories: Building2,
  real_estate_builders: Home,
};

const PROVIDER_ICONS = {
  meta: Facebook,
  facebook_lead: Facebook,
  google_ads: Google,
  google_form: FileText,
  shopify_lead: ShoppingBag,
  indiamart: Building,
  just_dial: Globe,
  software_suggest: FileText,
  tradeindial: Building,
  ninety_nine_acres: Building,
  housing: Home,
  magicbricks: Home,
  wordpress_website: Globe,
  systeme_io: Zap,
  pabbly: Link,
  ai_gen_post: Bot,
  website_lead: Globe,
};

function ProviderIcon({ key }) {
  const Icon = PROVIDER_ICONS[key] || ShieldCheck;
  return <Icon size={14} />;
}

export default function SuperAdminIntegrationsPage() {
  const [categories, setCategories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // All integrations across tenants (superadmin overview)
  const [allIntegrations, setAllIntegrations] = useState([]);
  const [allLoading, setAllLoading] = useState(false);

  // Selected tenant for detailed management
  const [selectedTenant, setSelectedTenant] = useState(null);
  const [tenantIntegrations, setTenantIntegrations] = useState([]);
  const [tenantLoading, setTenantLoading] = useState(false);

  // Modals
  const [credentialsModal, setCredentialsModal] = useState({
    open: false,
    integration: null,
    tenant: null,
  });
  const [saving, setSaving] = useState(false);

  // Search / filters
  const [search, setSearch] = useState('');
  const [providerFilter, setProviderFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const loadCatalogue = useCallback(async () => {
    try {
      const res = await superadminService.getIntegrationCatalogue();
      const catList = res.categories || res.data?.categories || [];
      setCategories(Array.isArray(catList) ? catList : []);
    } catch (err) {
      setError(err?.message || 'Failed to load integration catalogue.');
    }
  }, []);

  const loadAllIntegrations = useCallback(async () => {
    setAllLoading(true);
    try {
      const res = await superadminService.listAllIntegrations({
        search,
        provider: providerFilter,
        is_active: statusFilter || undefined,
      });
      const list = res.results || res.data || res || [];
      setAllIntegrations(Array.isArray(list) ? list : []);
    } catch (err) {
      setError(err?.message || 'Failed to load integrations.');
    } finally {
      setAllLoading(false);
    }
  }, [search, providerFilter, statusFilter]);

  const loadTenantIntegrations = useCallback(async (clientId) => {
    setTenantLoading(true);
    try {
      const res = await superadminService.listTenantIntegrations(clientId);
      const list = res.results || res.data || res || [];
      setTenantIntegrations(Array.isArray(list) ? list : []);
    } catch (err) {
      setError(err?.message || 'Failed to load tenant integrations.');
    } finally {
      setTenantLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCatalogue();
    loadAllIntegrations();
  }, [loadCatalogue, loadAllIntegrations]);

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    loadAllIntegrations();
  };

  const openTenant = (tenant) => {
    setSelectedTenant(tenant);
    loadTenantIntegrations(tenant.id);
  };

  const openCredentialsModal = (tenant, integration) => {
    setCredentialsModal({ open: true, integration, tenant });
  };

  const handleSaveCredentials = async (e) => {
    e.preventDefault();
    if (!credentialsModal.integration || !credentialsModal.tenant) return;
    setSaving(true);
    try {
      // Collect credentials from form data (stored in component state)
      const formData = credentialsModal._formData || {};
      await superadminService.setIntegrationCredentials(
        credentialsModal.tenant.id,
        credentialsModal.integration.id,
        formData
      );
      setCredentialsModal({ open: false, integration: null, tenant: null });
      loadTenantIntegrations(credentialsModal.tenant.id);
      loadAllIntegrations();
    } catch (err) {
      setError(err?.message || 'Failed to save credentials.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleIntegration = async (integration) => {
    if (!selectedTenant) return;
    try {
      await superadminService.toggleIntegration(
        selectedTenant.id,
        integration.id,
        !integration.is_active
      );
      loadTenantIntegrations(selectedTenant.id);
      loadAllIntegrations();
    } catch (err) {
      setError(err?.message || 'Failed to update integration status.');
    }
  };

  const credentialFields = (integration) => {
    // Map provider to required credential fields
    const fieldMap = {
      meta: ['access_token', 'page_id', 'app_secret'],
      facebook_lead: ['access_token', 'page_id', 'app_secret'],
      google_ads: ['access_token', 'developer_token', 'webhook_secret'],
      google_form: ['access_token', 'form_id'],
      shopify_lead: ['api_key', 'api_secret', 'shop_domain'],
      indiamart: ['api_key'],
      just_dial: ['api_key'],
      software_suggest: ['api_key'],
      tradeindia: ['api_key'],
      ninety_nine_acres: ['api_key'],
      housing: ['api_key'],
      magicbricks: ['api_key'],
      wordpress_website: ['webhook_secret'],
      systeme_io: ['api_key'],
      pabbly: ['webhook_url'],
      ai_gen_post: ['webhook_secret'],
      website_lead: ['webhook_secret'],
    };
    return fieldMap[integration.provider] || [];
  };

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <PageHeader
        title="Lead Source Integrations"
        subtitle="Configure API keys and credentials for tenant integrations across all workspaces."
        breadcrumb={[
          { label: 'SuperAdmin', path: '/superadmin/dashboard' },
          { label: 'Integrations', isCurrent: true },
        ]}
        actions={
          <button
            type="button"
            onClick={loadAllIntegrations}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-border bg-card hover:bg-card-hover text-sm font-medium text-text cursor-pointer"
          >
            <RefreshCw size={14} />
            Refresh
          </button>
        }
      />

      {error && (
        <div className="bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-danger-text px-4 py-3 rounded-xl text-sm">
          {error}
        </div>
      )}

      {/* Integration Catalogue - Available Options */}
      <div className="bg-card rounded-2xl border border-border shadow-card overflow-hidden">
        <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between">
          <h2 className="text-base font-extrabold text-text">
            Integration Catalogue
          </h2>
          <span className="text-[10px] font-bold uppercase tracking-wider text-primary-text px-2 py-1 rounded bg-primary/10 text-primary">
            Available to all tenants
          </span>
        </div>
        <div className="p-4">
          {categories.length === 0 && !loading ? (
            <div className="text-sm text-muted text-center py-8">No integration categories found.</div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {categories.map((cat) => {
                const CatIcon = CATEGORY_ICONS[cat.key] || Building2;
                return (
                  <div key={cat.key} className="rounded-xl border border-border bg-card p-4">
                    <div className="flex items-center gap-2 mb-3">
                      <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                        <CatIcon size={16} />
                      </div>
                      <div className="font-bold text-text">{CATEGORY_LABELS[cat.key] || cat.key}</div>
                    </div>
                    <div className="space-y-2">
                      {(cat.integrations || []).map((integ) => (
                        <div
                          key={integ.key}
                          className="flex items-center justify-between p-2 rounded-lg hover:bg-soft cursor-pointer transition-colors"
                          title={integ.description}
                        >
                          <div className="flex items-center gap-2">
                            <ProviderIcon key={integ.key} />
                            <div className="text-sm text-text truncate w-24">{integ.label}</div>
                          </div>
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-soft text-primary-text border border-border">
                            {integ.feature_key ? 'Feature: ' + integ.feature_key : 'Core'}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* All Integrations Overview */}
      <div className="bg-card rounded-2xl border border-border shadow-card overflow-hidden">
        <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between">
          <h2 className="text-base font-extrabold text-text">
            All Tenant Integrations
          </h2>
          <div className="text-[11px] font-bold uppercase tracking-wider text-muted">
            {allIntegrations.length} total
          </div>
        </div>

        {/* Filters */}
        <div className="px-6 py-4">
          <form onSubmit={handleSearchSubmit} className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[260px]">
              <Search size={15} className="text-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search integration name, provider, or tenant..."
                className="w-full pl-10 pr-4 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
              />
            </div>
            <select
              value={providerFilter}
              onChange={(e) => setProviderFilter(e.target.value)}
              className="px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
            >
              <option value="">All Providers</option>
              {categories.flatMap((c) => (c.integrations || [])).map((i) => (
                <option key={i.key} value={i.key}>
                  {i.label}
                </option>
              ))}
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
            >
              <option value="">All Statuses</option>
              <option value="true">Active</option>
              <option value="false">Inactive</option>
            </select>
            <button
              type="submit"
              className="px-3.5 py-2 rounded-xl border border-border bg-card hover:bg-card-hover text-sm font-medium text-text cursor-pointer"
            >
              Search
            </button>
          </form>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-table-head border-b border-border text-[11px] font-bold uppercase tracking-wider text-muted">
                <th className="py-3.5 px-5">Integration</th>
                <th className="py-3.5 px-5">Tenant</th>
                <th className="py-3.5 px-4">External Account</th>
                <th className="py-3.5 px-4 text-center">Credentials</th>
                <th className="py-3.5 px-4 text-center">Status</th>
                <th className="py-3.5 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle text-sm">
              {allLoading ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-muted">
                    Loading integrations...
                  </td>
                </tr>
              ) : allIntegrations.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-muted">
                    No integrations found.
                  </td>
                </tr>
              ) : (
                allIntegrations.map((item) => (
                  <tr key={item.id} className="hover:bg-table-row-hover transition-colors">
                    <td className="py-3.5 px-5">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-lg bg-soft flex items-center justify-center shrink-0">
                          <ProviderIcon key={item.provider} />
                        </div>
                        <div>
                          <div className="font-bold text-text">{item.name}</div>
                          <div className="text-xs text-muted capitalize">{item.provider.replace(/_/g, ' ')}</div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3.5 px-5">
                      <div className="text-sm font-bold text-text">{item.clientName}</div>
                      <div className="text-xs text-muted">{item.clientId.slice(0, 8)}...</div>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-muted truncate max-w-xs">
                      {item.external_account_id || '—'}
                    </td>
                    <td className="py-3.5 px-4 text-center">
                      {item.has_credentials ? (
                        <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-emerald-500/10 text-success-text border-emerald-500/20">
                          Configured
                        </span>
                      ) : (
                        <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-rose-500/10 text-danger-text border-rose-500/20">
                          Not Set
                        </span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-center">
                      <span
                        className={`inline-block text-[10px] font-bold uppercase px-2.5 py-0.5 rounded-full border ${
                          item.is_active
                            ? 'bg-emerald-500/10 text-success-text border-emerald-500/20'
                            : 'bg-soft text-muted border-border'
                        }`}
                      >
                        {item.is_active ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td className="py-3.5 px-5">
                      <div className="flex items-center justify-end gap-1.5">
                        {selectedTenant && selectedTenant.id === item.clientId ? (
                          <>
                            <button
                              type="button"
                              onClick={() => handleToggleIntegration(item)}
                              className="p-2 rounded-lg cursor-pointer transition-colors"
                              title={item.is_active ? 'Deactivate' : 'Activate'}
                            >
                              {item.is_active ? (
                                <ToggleRight size={14} className="text-success-text" />
                              ) : (
                                <ToggleLeft size={14} className="text-muted" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => openCredentialsModal(selectedTenant, item)}
                              className="p-2 rounded-lg text-primary-text hover:bg-soft cursor-pointer"
                              title="Set API Keys / Credentials"
                            >
                              <Key size={14} />
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => openTenant({ id: item.clientId, name: item.clientName })}
                            className="px-3 py-1.5 rounded-lg bg-primary text-white text-xs font-semibold hover:bg-primary-hover cursor-pointer"
                          >
                            Manage
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Tenant Detail Management Panel */}
      {selectedTenant && (
        <div className="bg-card rounded-2xl border border-border shadow-card overflow-hidden">
          <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                <Building2 size={16} />
              </div>
              <div>
                <div className="font-bold text-text">Tenant: {selectedTenant.name}</div>
                <div className="text-xs text-muted">{selectedTenant.id}</div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSelectedTenant(null)}
              className="p-1.5 rounded-lg hover:bg-soft text-muted cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>

          <div className="p-4">
            {tenantLoading ? (
              <div className="text-sm text-muted text-center py-8">Loading tenant integrations...</div>
            ) : tenantIntegrations.length === 0 ? (
              <div className="text-sm text-muted text-center py-8">
                No integrations connected for this tenant yet.
              </div>
            ) : (
              <div className="space-y-2">
                {tenantIntegrations.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between p-3 rounded-xl bg-soft border border-border"
                  >
                    <div className="flex items-center gap-3 flex-1">
                      <div className="w-7 h-7 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                        <ProviderIcon key={item.provider} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="font-bold text-text">{item.name}</div>
                        <div className="text-xs text-muted capitalize">{item.provider.replace(/_/g, ' ')}</div>
                        {item.external_account_id && (
                          <div className="text-xs text-muted">
                            Account: {item.external_account_id}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-block text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border ${
                          item.is_active
                            ? 'bg-emerald-500/10 text-success-text border-emerald-500/20'
                            : 'bg-soft text-muted border-border'
                        }`}
                      >
                        {item.is_active ? 'Active' : 'Inactive'}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleToggleIntegration(item)}
                        className="p-1.5 rounded-lg cursor-pointer transition-colors"
                        title={item.is_active ? 'Deactivate' : 'Activate'}
                      >
                        {item.is_active ? (
                          <ToggleRight size={12} className="text-success-text" />
                        ) : (
                          <ToggleLeft size={12} className="text-muted" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => openCredentialsModal(selectedTenant, item)}
                        className="p-1.5 rounded-lg text-primary-text hover:bg-soft cursor-pointer"
                        title="Set API Keys / Credentials"
                      >
                        <Key size={12} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Credentials / API Key Modal */}
      {credentialsModal.open && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl shadow-modal w-full max-w-lg max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between bg-table-head">
              <h2 className="text-base font-extrabold text-text">
                Set API Credentials
              </h2>
              <button
                type="button"
                onClick={() => setCredentialsModal({ open: false, integration: null, tenant: null })}
                className="p-2 rounded-xl hover:bg-soft text-muted cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-4">
              <div>
                <div className="flex items-center gap-2 mb-1">
                  <ProviderIcon key={credentialsModal.integration.provider} />
                  <div className="font-bold text-text">{credentialsModal.integration.name}</div>
                </div>
                <div className="text-xs text-muted capitalize">
                  {credentialsModal.integration.provider.replace(/_/g, ' ')}
                </div>
                <div className="text-xs text-muted">
                  Tenant: {credentialsModal.tenant.name}
                </div>
              </div>

              <form onSubmit={handleSaveCredentials} className="space-y-4">
                <div className="text-xs font-bold uppercase tracking-wider text-muted mb-2">
                  Enter Credentials
                </div>
                <div className="space-y-3">
                  {credentialFields(credentialsModal.integration).map((field) => (
                    <div key={field} className="space-y-1">
                      <label className="text-xs font-bold text-text-secondary block">
                        {field.replace(/_/g, ' ')}
                      </label>
                      <input
                        type={field.includes('secret') || field.includes('key') || field.includes('token') ? 'password' : 'text'}
                        value={credentialsModal._formData?.[field] || ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          setCredentialsModal((prev) => ({
                            ...prev,
                            _formData: { ...(prev._formData || {}), [field]: val },
                          }));
                        }}
                        placeholder={field.replace(/_/g, ' ')}
                        className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
                      />
                    </div>
                  ))}
                  {credentialFields(credentialsModal.integration).length === 0 && (
                    <div className="text-xs text-muted">No specific credential fields required for this provider.</div>
                  )}
                </div>

                <div className="flex justify-end gap-2 pt-3 border-t border-border-subtle">
                  <button
                    type="button"
                    onClick={() => setCredentialsModal({ open: false, integration: null, tenant: null })}
                    className="px-4 py-2 rounded-[var(--btn-radius)] text-sm font-semibold text-muted hover:bg-soft cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-5 py-2 rounded-[var(--btn-radius)] text-sm font-semibold bg-primary hover:bg-primary-hover text-white disabled:opacity-60 cursor-pointer"
                  >
                    {saving ? 'Saving...' : 'Save Credentials'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
