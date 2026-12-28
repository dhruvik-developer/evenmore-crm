import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Plus,
  Search,
  Building2,
  Key,
  ShieldCheck,
  ToggleRight,
  ToggleLeft,
  Globe,
  Megaphone,
  ShoppingBag,
  FileText,
  Building,
  Home,
  Zap,
  Link2,
  Bot,
  X,
  RefreshCw,
  Share2,
  Phone,
  Cpu,
  Handshake,
  Check,
} from 'lucide-react';
import superadminService from '../../services/superadminService';
import { PageHeader } from '../../components/ui/PageHeader';

const CATEGORY_LABELS = {
  leads_ads: 'Leads & Ads',
  business_directories: 'Business Directories',
  real_estate_builders: 'Real Estate & Builders',
};

const CATEGORY_ICONS = {
  leads_ads: Megaphone,
  business_directories: Building2,
  real_estate_builders: Home,
};

const PROVIDER_ICONS = {
  meta: Megaphone,
  meta_conversions_api: Share2,
  facebook_lead: Megaphone,
  google_ads: Globe,
  google_form: FileText,
  shopify_lead: ShoppingBag,
  indiamart: Building,
  just_dial: Phone,
  software_suggest: Cpu,
  tradeindia: Handshake,
  ninety_nine_acres: Building,
  housing: Home,
  magicbricks: Home,
  wordpress_website: Globe,
  systeme_io: Zap,
  pabbly: Link2,
  ai_gen_post: Bot,
  website_lead: Globe,
};

function ProviderIcon({ providerKey, size = 14 }) {
  const Icon = PROVIDER_ICONS[providerKey] || ShieldCheck;
  return <Icon size={size} />;
}

export default function SuperAdminIntegrationsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [categories, setCategories] = useState([]);
  const [tenants, setTenants] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // All integrations across tenants (superadmin overview)
  const [allIntegrations, setAllIntegrations] = useState([]);
  const [allLoading, setAllLoading] = useState(false);

  // Selected tenant for detailed management
  const [selectedTenant, setSelectedTenant] = useState(null);
  const [tenantIntegrations, setTenantIntegrations] = useState([]);
  const [tenantAllowed, setTenantAllowed] = useState([]);
  const [tenantLoading, setTenantLoading] = useState(false);
  const [savingSubs, setSavingSubs] = useState(false);

  // Credentials modal (edit existing integration)
  const [credentialsModal, setCredentialsModal] = useState({
    open: false,
    integration: null,
    tenant: null,
    externalAccountId: '',
    _formData: {},
  });

  // Assign / Provision new integration modal (create for any tenant)
  const [assignModal, setAssignModal] = useState({
    open: false,
    tenantId: '',
    provider: 'meta',
    name: '',
    externalAccountId: '',
    credentials: {},
    subscribeTenant: true,
  });

  const [saving, setSaving] = useState(false);
  const [syncingId, setSyncingId] = useState('');
  const [syncNotice, setSyncNotice] = useState('');

  // Search / filters
  const [search, setSearch] = useState('');
  const [providerFilter, setProviderFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const allProviders = categories.flatMap((c) => c.integrations || []);

  const getCatalogEntry = (providerKey) =>
    allProviders.find((p) => p.key === providerKey) || null;

  const credentialFields = (providerKey) => {
    const entry = getCatalogEntry(providerKey);
    if (entry && Array.isArray(entry.requires)) return entry.requires;
    const fieldMap = {
      meta: ['access_token', 'page_id', 'app_secret'],
      meta_conversions_api: ['access_token', 'pixel_id', 'app_secret'],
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
    return fieldMap[providerKey] || [];
  };

  const loadCatalogueAndTenants = useCallback(async () => {
    setLoading(true);
    try {
      const [catRes, clientsRes] = await Promise.all([
        superadminService.getIntegrationCatalogue(),
        superadminService.listTenants({ page_size: 200 }),
      ]);
      const catList = catRes.categories || catRes.data?.categories || [];
      setCategories(Array.isArray(catList) ? catList : []);
      const clientList = clientsRes.results || clientsRes.data || [];
      setTenants(Array.isArray(clientList) ? clientList : []);
    } catch (err) {
      setError(err?.message || 'Failed to load integration catalogue.');
    } finally {
      setLoading(false);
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

  // Only the latest request may update the panel: switching tenants quickly
  // must not let a slower, older response overwrite the new tenant's data.
  const tenantRequestRef = useRef(0);
  const loadTenantIntegrations = useCallback(async (clientId) => {
    const requestId = ++tenantRequestRef.current;
    setTenantLoading(true);
    try {
      const res = await superadminService.listTenantIntegrations(clientId);
      if (requestId !== tenantRequestRef.current) return;
      const list = res.results || res.data || res || [];
      setTenantIntegrations(Array.isArray(list) ? list : []);
      setTenantAllowed(Array.isArray(res.allowedIntegrations) ? res.allowedIntegrations : []);
    } catch (err) {
      if (requestId !== tenantRequestRef.current) return;
      setError(err?.message || 'Failed to load tenant integrations.');
    } finally {
      if (requestId === tenantRequestRef.current) setTenantLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCatalogueAndTenants();
    loadAllIntegrations();
  }, [loadCatalogueAndTenants, loadAllIntegrations]);

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    loadAllIntegrations();
  };

  // The `?tenant=` URL param is the single source of truth for which tenant
  // is open; selecting a tenant only writes the URL and the effect below
  // loads it, so state and URL can never race each other.
  const paramTenantId = searchParams.get('tenant') || '';

  const openTenant = useCallback((tenant) => {
    if (!tenant?.id) return;
    // Show the heading straight away (also covers tenants not in the list).
    setSelectedTenant(tenant);
    setSearchParams({ tenant: String(tenant.id) }, { replace: true });
  }, [setSearchParams]);

  useEffect(() => {
    if (!paramTenantId) {
      setSelectedTenant(null);
      return;
    }
    const match = tenants.find((t) => String(t.id) === paramTenantId);
    if (match) setSelectedTenant(match);
    loadTenantIntegrations(paramTenantId);
  }, [paramTenantId, tenants, loadTenantIntegrations]);

  const isProviderSubscribed = (providerKey) => {
    if (!selectedTenant) return true;
    return tenantAllowed.includes('*') || tenantAllowed.includes(providerKey);
  };

  const openAssignModal = (presetProvider = 'meta', presetTenantId = '') => {
    const tenantId = presetTenantId || selectedTenant?.id || '';
    const entry = getCatalogEntry(presetProvider);
    setAssignModal({
      open: true,
      tenantId,
      provider: presetProvider,
      name: entry?.label || '',
      externalAccountId: '',
      credentials: {},
      subscribeTenant: true,
    });
  };

  const handleAssignSubmit = async (e) => {
    e.preventDefault();
    if (!assignModal.tenantId || !assignModal.provider) {
      setError('Please select both a tenant and an integration provider.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await superadminService.createTenantIntegration(assignModal.tenantId, {
        provider: assignModal.provider,
        name: assignModal.name || getCatalogEntry(assignModal.provider)?.label || assignModal.provider,
        external_account_id: assignModal.externalAccountId,
        credentials: assignModal.credentials,
        is_active: true,
        subscribe_tenant: assignModal.subscribeTenant,
      });
      const targetTenant = tenants.find((t) => String(t.id) === String(assignModal.tenantId)) || selectedTenant;
      setAssignModal((prev) => ({ ...prev, open: false }));
      if (targetTenant) {
        openTenant(targetTenant);
        // Same tenant already open: the URL does not change, so reload here.
        if (String(targetTenant.id) === paramTenantId) loadTenantIntegrations(targetTenant.id);
      }
      loadAllIntegrations();
    } catch (err) {
      setError(err?.message || 'Failed to assign integration to tenant.');
    } finally {
      setSaving(false);
    }
  };

  const openCredentialsModal = (tenant, integration) => {
    setCredentialsModal({
      open: true,
      integration,
      tenant,
      externalAccountId: integration.external_account_id || '',
      _formData: {},
    });
  };

  const handleSaveCredentials = async (e) => {
    e.preventDefault();
    if (!credentialsModal.integration || !credentialsModal.tenant) return;
    setSaving(true);
    setError('');
    try {
      const formData = credentialsModal._formData || {};
      await superadminService.setIntegrationCredentials(
        credentialsModal.tenant.id,
        credentialsModal.integration.id,
        formData,
        { external_account_id: credentialsModal.externalAccountId }
      );
      const tid = credentialsModal.tenant.id;
      setCredentialsModal({
        open: false,
        integration: null,
        tenant: null,
        externalAccountId: '',
        _formData: {},
      });
      loadTenantIntegrations(tid);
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

  const handleSyncIntegration = async (integration) => {
    if (!selectedTenant) return;
    setSyncingId(integration.id);
    setError('');
    setSyncNotice('');
    try {
      const res = await superadminService.syncIntegration(selectedTenant.id, integration.id);
      setSyncNotice(
        `Synced ${integration.name}: ${res.ingested || 0} new lead(s), ${res.duplicates || 0} duplicate(s).`
      );
      loadTenantIntegrations(selectedTenant.id);
      loadAllIntegrations();
    } catch (err) {
      setError(err?.message || `Failed to sync ${integration.name}.`);
    } finally {
      setSyncingId('');
    }
  };

  const handleToggleSubscriptionProvider = async (providerKey) => {
    if (!selectedTenant) return;
    setSavingSubs(true);
    try {
      let next;
      if (tenantAllowed.includes('*')) {
        next = allProviders.map((p) => p.key).filter((k) => k !== providerKey);
      } else if (tenantAllowed.includes(providerKey)) {
        next = tenantAllowed.filter((k) => k !== providerKey);
        if (next.length === 0) next = ['none'];
      } else {
        next = [...tenantAllowed.filter((k) => k !== 'none'), providerKey];
      }
      const res = await superadminService.setTenantAllowedIntegrations(selectedTenant.id, next);
      setTenantAllowed(res.effectiveIntegrations || next);
    } catch (err) {
      setError(err?.message || 'Failed to update tenant integration subscription.');
    } finally {
      setSavingSubs(false);
    }
  };

  const handleSetAllSubscriptions = async (allowAll) => {
    if (!selectedTenant) return;
    setSavingSubs(true);
    try {
      const next = allowAll ? ['*'] : ['none'];
      const res = await superadminService.setTenantAllowedIntegrations(selectedTenant.id, next);
      setTenantAllowed(res.effectiveIntegrations || next);
    } catch (err) {
      setError(err?.message || 'Failed to update tenant integration subscription.');
    } finally {
      setSavingSubs(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <PageHeader
        title="Lead Source Integrations"
        subtitle="Manage subscribed integrations and configure API keys for each tenant workspace."
        breadcrumb={[
          { label: 'SuperAdmin', path: '/superadmin/dashboard' },
          { label: 'Integrations', isCurrent: true },
        ]}
        actions={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => openAssignModal('meta')}
              className="inline-flex items-center gap-1.5 bg-primary hover:bg-primary-hover text-white text-xs font-semibold px-4 py-2 rounded-[var(--btn-radius)] cursor-pointer"
            >
              <Plus size={14} />
              Assign Integration to Tenant
            </button>
            <button
              type="button"
              onClick={() => {
                loadCatalogueAndTenants();
                loadAllIntegrations();
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-border bg-card hover:bg-card-hover text-sm font-medium text-text cursor-pointer"
            >
              <RefreshCw size={14} />
              Refresh
            </button>
          </div>
        }
      />

      {error && (
        <div className="bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-danger-text px-4 py-3 rounded-xl text-sm flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} className="text-xs font-bold cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {syncNotice && (
        <div className="bg-emerald-500/10 border border-emerald-500/30 text-success-text px-4 py-3 rounded-xl text-sm flex items-center justify-between">
          <span>{syncNotice}</span>
          <button type="button" onClick={() => setSyncNotice('')} className="text-xs font-bold cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {/* Integration Catalogue - 3-Column Marketplace */}
      <div className="bg-card rounded-2xl border border-border shadow-card overflow-hidden">
        <div className="px-6 py-4 border-b border-border-subtle flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-extrabold text-text">
              {selectedTenant ? `Subscribed Integrations — ${selectedTenant.name}` : 'Integration Catalogue'}
            </h2>
            <p className="text-xs text-muted mt-0.5">
              {selectedTenant
                ? `Showing only integrations subscribed by ${selectedTenant.name}. Click any option to set up API keys.`
                : 'Click any integration option to assign and configure API keys for a tenant.'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={paramTenantId}
              onChange={(e) => {
                const t = tenants.find((c) => String(c.id) === String(e.target.value));
                if (t) openTenant(t);
                else setSearchParams({}, { replace: true });
              }}
              className="px-3 py-1.5 rounded-xl border border-border bg-card text-text text-xs font-medium focus:outline-none focus:border-primary"
            >
              <option value="">Select Tenant to Manage...</option>
              {tenants.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.slug ? `${t.name} [${t.slug}]` : t.name} ({t.plan || 'Standard'})
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="p-4">
          {(() => {
            const visibleCategories = selectedTenant
              ? categories
                  .map((cat) => ({
                    ...cat,
                    integrations: (cat.integrations || []).filter((integ) =>
                      isProviderSubscribed(integ.key)
                    ),
                  }))
                  .filter((cat) => cat.integrations.length > 0)
              : categories;

            if (visibleCategories.length === 0 && !loading) {
              return (
                <div className="text-sm text-muted text-center py-8">
                  {selectedTenant
                    ? `No subscribed integrations enabled for ${selectedTenant.name}. Enable integrations in the "Subscribed Integrations" section below to configure them.`
                    : 'No integration categories found.'}
                </div>
              );
            }

            return (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {visibleCategories.map((cat) => {
                  const CatIcon = CATEGORY_ICONS[cat.key] || Building2;
                  return (
                    <div key={cat.key} className="rounded-xl border border-border bg-card p-4">
                      <div className="flex items-center gap-2 mb-3 pb-2 border-b border-border-subtle">
                        <div className="w-7 h-7 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                          <CatIcon size={15} />
                        </div>
                        <div className="text-xs font-extrabold uppercase tracking-wider text-text">
                          {CATEGORY_LABELS[cat.key] || cat.label || cat.key}
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        {(cat.integrations || []).map((integ) => (
                          <button
                            key={integ.key}
                            type="button"
                            onClick={() => openAssignModal(integ.key)}
                            className="w-full text-left flex items-start gap-2.5 p-2 rounded-lg hover:bg-soft cursor-pointer transition-colors"
                            title={integ.description}
                          >
                            <div className="w-7 h-7 rounded-lg bg-soft border border-border flex items-center justify-center shrink-0 mt-0.5 text-primary">
                              <ProviderIcon providerKey={integ.key} />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="text-sm font-bold text-text leading-tight">{integ.label}</div>
                              <div className="text-[11px] text-muted line-clamp-2 mt-0.5">
                                {integ.description}
                              </div>
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </div>
      </div>

      {/* Selected Tenant Management Panel (Subscriptions + Configured Keys) */}
      {selectedTenant && (
        <div className="bg-card rounded-2xl border border-border shadow-card overflow-hidden">
          <div className="px-6 py-4 border-b border-border-subtle flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                <Building2 size={16} />
              </div>
              <div>
                <div className="font-bold text-text">Tenant: {selectedTenant.name}</div>
                <div className="text-xs text-muted">{selectedTenant.id}</div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const firstSub = allProviders.find((p) => isProviderSubscribed(p.key))?.key || 'meta';
                  openAssignModal(firstSub, selectedTenant.id);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-white text-xs font-semibold hover:bg-primary-hover cursor-pointer"
              >
                <Plus size={13} />
                Add Integration
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedTenant(null);
                  setSearchParams({}, { replace: true });
                }}
                className="p-1.5 rounded-lg hover:bg-soft text-muted cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>
          </div>

          <div className="p-5 space-y-5">
            {/* Per-Integration Subscription Entitlements */}
            <div className="rounded-xl border border-border bg-soft/40 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-extrabold uppercase tracking-wider text-text">
                    Subscribed Integrations for {selectedTenant.name}
                  </div>
                  <div className="text-xs text-muted">
                    Control which integrations this tenant can access (e.g., Meta Lead Ads only).
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={savingSubs}
                    onClick={() => handleSetAllSubscriptions(true)}
                    className="px-2.5 py-1 rounded-lg border border-border bg-card text-xs font-semibold text-text hover:bg-card-hover cursor-pointer"
                  >
                    Allow All
                  </button>
                  <button
                    type="button"
                    disabled={savingSubs}
                    onClick={() => handleSetAllSubscriptions(false)}
                    className="px-2.5 py-1 rounded-lg border border-border bg-card text-xs font-semibold text-muted hover:bg-card-hover cursor-pointer"
                  >
                    Disable All
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {allProviders.map((p) => {
                  const enabled = tenantAllowed.includes('*') || tenantAllowed.includes(p.key);
                  return (
                    <button
                      key={p.key}
                      type="button"
                      disabled={savingSubs}
                      onClick={() => handleToggleSubscriptionProvider(p.key)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border cursor-pointer transition-colors ${
                        enabled
                          ? 'bg-emerald-500/10 text-success-text border-emerald-500/30'
                          : 'bg-card text-muted border-border hover:bg-soft'
                      }`}
                    >
                      {enabled && <Check size={12} />}
                      {p.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Configured Connections */}
            {tenantLoading ? (
              <div className="text-sm text-muted text-center py-6">Loading tenant integrations...</div>
            ) : tenantIntegrations.length === 0 ? (
              <div className="text-sm text-muted text-center py-6">
                No integration credentials configured for this tenant yet. Click &ldquo;Add Integration&rdquo; above to set API keys.
              </div>
            ) : (
              <div className="space-y-2">
                {tenantIntegrations.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between p-3 rounded-xl bg-soft border border-border"
                  >
                    <div className="flex items-center gap-3 flex-1">
                      <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                        <ProviderIcon providerKey={item.provider} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="font-bold text-text text-sm">{item.name}</div>
                        <div className="text-xs text-muted capitalize">{item.provider.replace(/_/g, ' ')}</div>
                        {item.external_account_id && (
                          <div className="text-xs text-muted">Account ID: {item.external_account_id}</div>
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
                          <ToggleRight size={16} className="text-success-text" />
                        ) : (
                          <ToggleLeft size={16} className="text-muted" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => openCredentialsModal(selectedTenant, item)}
                        className="p-1.5 rounded-lg text-primary-text hover:bg-card cursor-pointer"
                        title="Set API Keys / Credentials"
                      >
                        <Key size={14} />
                      </button>
                      {getCatalogEntry(item.provider)?.supports_polling && (
                        <button
                          type="button"
                          disabled={!item.is_active || syncingId === item.id}
                          onClick={() => handleSyncIntegration(item)}
                          className="p-1.5 rounded-lg text-primary-text hover:bg-card disabled:opacity-50 cursor-pointer"
                          title="Sync / Poll API Now"
                        >
                          <RefreshCw size={14} className={syncingId === item.id ? 'animate-spin' : ''} />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* All Integrations Overview */}
      <div className="bg-card rounded-2xl border border-border shadow-card overflow-hidden">
        <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between">
          <h2 className="text-base font-extrabold text-text">All Tenant Integrations</h2>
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
              {allProviders.map((i) => (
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
                    {search || providerFilter || statusFilter
                      ? 'No integrations match your current filters.'
                      : 'No integrations configured yet. Click “Assign Integration to Tenant” to set up Meta Ads or another provider.'}
                  </td>
                </tr>
              ) : (
                allIntegrations.map((item) => (
                  <tr key={item.id} className="hover:bg-table-row-hover transition-colors">
                    <td className="py-3.5 px-5">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-lg bg-soft flex items-center justify-center shrink-0 text-primary">
                          <ProviderIcon providerKey={item.provider} />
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
                        <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-emerald-500/10 text-success-text border border-emerald-500/20">
                          Configured
                        </span>
                      ) : (
                        <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-rose-500/10 text-danger-text border border-rose-500/20">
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
                        <button
                          type="button"
                          onClick={() => openCredentialsModal({ id: item.clientId, name: item.clientName }, item)}
                          className="p-2 rounded-lg text-primary-text hover:bg-soft cursor-pointer"
                          title="Set API Keys / Credentials"
                        >
                          <Key size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => openTenant({ id: item.clientId, name: item.clientName })}
                          className="px-3 py-1.5 rounded-lg bg-primary text-white text-xs font-semibold hover:bg-primary-hover cursor-pointer"
                        >
                          Manage
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Assign Integration Modal (Provision new integration + API keys for any tenant) */}
      {assignModal.open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Assign Integration & API Keys"
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-card border border-border rounded-2xl shadow-modal w-full max-w-lg max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between bg-table-head">
              <h2 className="text-base font-extrabold text-text">Assign Integration &amp; API Keys</h2>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setAssignModal((prev) => ({ ...prev, open: false }))}
                className="p-2 rounded-xl hover:bg-soft text-muted cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleAssignSubmit} className="flex-1 overflow-y-auto p-6 space-y-4">
              <div className="space-y-1">
                <label className="text-xs font-bold text-text-secondary block">Tenant Workspace *</label>
                <select
                  required
                  value={assignModal.tenantId}
                  onChange={(e) => setAssignModal((prev) => ({ ...prev, tenantId: e.target.value }))}
                  className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
                >
                  <option value="">Select tenant...</option>
                  {tenants.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.slug ? `${t.name} [${t.slug}]` : t.name} ({t.plan || 'Standard'})
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-bold text-text-secondary block">Integration Provider *</label>
                <select
                  required
                  value={assignModal.provider}
                  onChange={(e) => {
                    const p = e.target.value;
                    const entry = getCatalogEntry(p);
                    setAssignModal((prev) => ({
                      ...prev,
                      provider: p,
                      name: entry?.label || p,
                      credentials: {},
                    }));
                  }}
                  className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
                >
                  {(selectedTenant && assignModal.tenantId === selectedTenant.id && tenantAllowed.length > 0
                    ? allProviders.filter((p) => isProviderSubscribed(p.key))
                    : allProviders
                  ).map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-bold text-text-secondary block">Display Name</label>
                  <input
                    value={assignModal.name}
                    onChange={(e) => setAssignModal((prev) => ({ ...prev, name: e.target.value }))}
                    placeholder="e.g. Meta Lead Ads"
                    className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-bold text-text-secondary block">
                    {getCatalogEntry(assignModal.provider)?.external_account_label || 'External Account / Page ID'}
                  </label>
                  <input
                    value={assignModal.externalAccountId}
                    onChange={(e) =>
                      setAssignModal((prev) => ({ ...prev, externalAccountId: e.target.value }))
                    }
                    placeholder="e.g. 123456789012345"
                    className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
                  />
                </div>
              </div>

              <div className="space-y-3 pt-1">
                <div className="text-xs font-bold uppercase tracking-wider text-muted">
                  API Keys &amp; Credentials
                </div>
                {credentialFields(assignModal.provider).map((field) => (
                  <div key={field} className="space-y-1">
                    <label className="text-xs font-bold text-text-secondary block">
                      {field.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\bId\b/g, 'ID').replace(/\bApi\b/g, 'API').replace(/\bUrl\b/g, 'URL')}
                    </label>
                    <input
                      type={
                        field.includes('secret') || field.includes('key') || field.includes('token')
                          ? 'password'
                          : 'text'
                      }
                      value={assignModal.credentials?.[field] || ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        setAssignModal((prev) => ({
                          ...prev,
                          credentials: { ...(prev.credentials || {}), [field]: val },
                        }));
                      }}
                      placeholder={`Enter ${field.replace(/_/g, ' ')}`}
                      className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
                    />
                  </div>
                ))}
              </div>

              <label className="flex items-center gap-2 text-xs text-text-secondary cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={assignModal.subscribeTenant}
                  onChange={(e) =>
                    setAssignModal((prev) => ({ ...prev, subscribeTenant: e.target.checked }))
                  }
                />
                <span>Also add this integration to tenant&apos;s subscribed integrations</span>
              </label>

              <div className="flex justify-end gap-2 pt-3 border-t border-border-subtle">
                <button
                  type="button"
                  onClick={() => setAssignModal((prev) => ({ ...prev, open: false }))}
                  className="px-4 py-2 rounded-[var(--btn-radius)] text-sm font-semibold text-muted hover:bg-soft cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 rounded-[var(--btn-radius)] text-sm font-semibold bg-primary hover:bg-primary-hover text-white disabled:opacity-60 cursor-pointer"
                >
                  {saving ? 'Saving...' : 'Save & Activate'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Credentials / API Key Modal (Update existing) */}
      {credentialsModal.open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Set API Credentials"
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-card border border-border rounded-2xl shadow-modal w-full max-w-lg max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between bg-table-head">
              <h2 className="text-base font-extrabold text-text">Set API Credentials</h2>
              <button
                type="button"
                aria-label="Close"
                onClick={() =>
                  setCredentialsModal({
                    open: false,
                    integration: null,
                    tenant: null,
                    externalAccountId: '',
                    _formData: {},
                  })
                }
                className="p-2 rounded-xl hover:bg-soft text-muted cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-4">
              <div>
                <div className="flex items-center gap-2 mb-1">
                  <ProviderIcon providerKey={credentialsModal.integration.provider} />
                  <div className="font-bold text-text">{credentialsModal.integration.name}</div>
                </div>
                <div className="text-xs text-muted capitalize">
                  {credentialsModal.integration.provider.replace(/_/g, ' ')}
                </div>
                <div className="text-xs text-muted">Tenant: {credentialsModal.tenant.name}</div>
              </div>

              <form onSubmit={handleSaveCredentials} className="space-y-4">
                <div className="space-y-1">
                  <label className="text-xs font-bold text-text-secondary block">
                    External Account / Page ID
                  </label>
                  <input
                    value={credentialsModal.externalAccountId}
                    onChange={(e) =>
                      setCredentialsModal((prev) => ({
                        ...prev,
                        externalAccountId: e.target.value,
                      }))
                    }
                    placeholder="e.g. Meta Page ID / Pixel ID"
                    className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
                  />
                </div>

                <div className="text-xs font-bold uppercase tracking-wider text-muted mb-2">
                  Enter Credentials
                </div>
                <div className="space-y-3">
                  {credentialFields(credentialsModal.integration.provider).map((field) => (
                    <div key={field} className="space-y-1">
                      <label className="text-xs font-bold text-text-secondary block capitalize">
                        {field.replace(/_/g, ' ')}
                      </label>
                      <input
                        type={
                          field.includes('secret') || field.includes('key') || field.includes('token')
                            ? 'password'
                            : 'text'
                        }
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
                  {credentialFields(credentialsModal.integration.provider).length === 0 && (
                    <div className="text-xs text-muted">
                      No specific credential fields required for this provider.
                    </div>
                  )}
                </div>

                <div className="flex justify-end gap-2 pt-3 border-t border-border-subtle">
                  <button
                    type="button"
                    onClick={() =>
                      setCredentialsModal({
                        open: false,
                        integration: null,
                        tenant: null,
                        externalAccountId: '',
                        _formData: {},
                      })
                    }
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
