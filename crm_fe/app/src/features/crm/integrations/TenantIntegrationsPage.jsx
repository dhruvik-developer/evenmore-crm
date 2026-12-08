import React, { useEffect, useState } from 'react';
import {
  Search,
  Key,
  ToggleRight,
  ToggleLeft,
  RefreshCw,
  Megaphone,
  ShoppingBag,
  FileText,
  Building,
  Building2,
  Home,
  Globe,
  Zap,
  Link2,
  Bot,
  X,
  Share2,
  Phone,
  Cpu,
  Handshake,
  Lock,
  CheckCircle2,
  Trash2,
} from 'lucide-react';
import { integrationService } from '../../../services/domainServices';
import { PageHeader } from '../../../components/ui/PageHeader';

const CATEGORY_LABELS = {
  leads_ads: 'LEADS & ADS',
  business_directories: 'BUSINESS DIRECTORIES',
  real_estate_builders: 'REAL ESTATE & BUILDERS',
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

function ProviderIcon({ providerKey, size = 16 }) {
  const Icon = PROVIDER_ICONS[providerKey] || Key;
  return <Icon size={size} />;
}

export default function TenantIntegrationsPage() {
  const [categories, setCategories] = useState([]);
  const [integrations, setIntegrations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');

  const [connectModal, setConnectModal] = useState({
    open: false,
    catalogItem: null,
    existing: null,
    name: '',
    externalAccountId: '',
    credentials: {},
  });
  const [saving, setSaving] = useState(false);

  const loadData = async () => {
    setLoading(true);
    setError('');
    try {
      const [catRes, listRes] = await Promise.all([
        integrationService.getIntegrationCatalogue(),
        integrationService.getTenantIntegrations(),
      ]);
      const catList = catRes.categories || catRes.data?.categories || [];
      setCategories(Array.isArray(catList) ? catList : []);
      const list = listRes.results || listRes.data || listRes || [];
      setIntegrations(Array.isArray(list) ? list : []);
    } catch (err) {
      setError(err?.message || 'Failed to load integrations.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const openConnectModal = (catalogItem, existing = null) => {
    setConnectModal({
      open: true,
      catalogItem,
      existing,
      name: existing?.name || catalogItem.label,
      externalAccountId: existing?.external_account_id || '',
      credentials: {},
    });
  };

  const handleSaveConnection = async (e) => {
    e.preventDefault();
    if (!connectModal.catalogItem) return;
    setSaving(true);
    setError('');
    try {
      const payload = {
        provider: connectModal.catalogItem.key,
        name: connectModal.name || connectModal.catalogItem.label,
        external_account_id: connectModal.externalAccountId,
        credentials: connectModal.credentials,
        is_active: true,
      };
      if (connectModal.existing) {
        await integrationService.updateIntegration(connectModal.existing.id, payload);
      } else {
        await integrationService.connectIntegration(payload);
      }
      setConnectModal({
        open: false,
        catalogItem: null,
        existing: null,
        name: '',
        externalAccountId: '',
        credentials: {},
      });
      loadData();
    } catch (err) {
      setError(err?.message || 'Failed to save integration.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (id, isActive) => {
    try {
      await integrationService.updateIntegration(id, { is_active: !isActive });
      loadData();
    } catch (err) {
      setError(err?.message || 'Failed to update integration status.');
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Disconnect this integration?')) return;
    try {
      await integrationService.deleteIntegration(id);
      loadData();
    } catch (err) {
      setError(err?.message || 'Failed to disconnect integration.');
    }
  };

  const connectedByProvider = integrations.reduce((acc, item) => {
    acc[item.provider] = item;
    return acc;
  }, {});

  const q = search.trim().toLowerCase();

  return (
    <div className="space-y-5">
      <PageHeader
        title="Lead Source Integrations"
        subtitle="View your subscribed lead sources and manage connected accounts."
        breadcrumb={[
          { label: 'CRM', path: '/crm/dashboard' },
          { label: 'Integrations', isCurrent: true },
        ]}
        actions={
          <button
            type="button"
            onClick={loadData}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-border bg-card hover:bg-card-hover text-sm font-medium text-text cursor-pointer"
          >
            <RefreshCw size={14} />
            Refresh
          </button>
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

      {/* Search Bar */}
      <div className="relative max-w-md">
        <Search size={15} className="text-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search integrations (e.g. Meta, IndiaMart, 99acres)..."
          className="w-full pl-10 pr-4 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
        />
      </div>

      {/* 3-Column Integration Marketplace */}
      <div className="bg-card rounded-2xl border border-border shadow-card p-5">
        {loading ? (
          <div className="text-sm text-muted text-center py-10">Loading integrations...</div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {categories.map((cat) => {
              const items = (cat.integrations || []).filter(
                (i) =>
                  !q ||
                  i.label.toLowerCase().includes(q) ||
                  i.description.toLowerCase().includes(q) ||
                  i.key.toLowerCase().includes(q)
              );
              return (
                <div key={cat.key} className="space-y-3">
                  <div className="text-xs font-extrabold uppercase tracking-wider text-muted pb-2 border-b border-border-subtle">
                    {CATEGORY_LABELS[cat.key] || cat.label || cat.key}
                  </div>
                  <div className="space-y-2">
                    {items.map((integ) => {
                      const existing = connectedByProvider[integ.key];
                      const subscribed = Boolean(integ.is_subscribed);
                      return (
                        <div
                          key={integ.key}
                          onClick={() => subscribed && openConnectModal(integ, existing)}
                          className={`p-3 rounded-xl border transition-colors ${
                            subscribed
                              ? 'border-border bg-card hover:bg-soft cursor-pointer'
                              : 'border-border-subtle bg-soft/40 opacity-65 cursor-not-allowed'
                          }`}
                        >
                          <div className="flex items-start gap-3">
                            <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0 mt-0.5">
                              <ProviderIcon providerKey={integ.key} />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-bold text-sm text-text truncate">{integ.label}</span>
                                {!subscribed ? (
                                  <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-soft text-muted border border-border shrink-0">
                                    <Lock size={10} />
                                    Locked
                                  </span>
                                ) : existing?.is_active ? (
                                  <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/10 text-success-text border border-emerald-500/20 shrink-0">
                                    <CheckCircle2 size={10} />
                                    Active
                                  </span>
                                ) : (
                                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-primary/10 text-primary shrink-0">
                                    Available
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-muted line-clamp-2 mt-1">{integ.description}</p>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Connected Integrations List */}
      {integrations.length > 0 && (
        <div className="bg-card rounded-2xl border border-border shadow-card overflow-hidden">
          <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between">
            <h2 className="text-base font-extrabold text-text">Connected Accounts</h2>
            <span className="text-xs text-muted">{integrations.length} configured</span>
          </div>
          <div className="divide-y divide-border-subtle">
            {integrations.map((item) => (
              <div key={item.id} className="px-6 py-3.5 flex items-center justify-between gap-4">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                    <ProviderIcon providerKey={item.provider} />
                  </div>
                  <div className="min-w-0">
                    <div className="font-bold text-sm text-text truncate">{item.name}</div>
                    <div className="text-xs text-muted">
                      {item.provider.replace(/_/g, ' ')}
                      {item.external_account_id ? ` • Account: ${item.external_account_id}` : ''}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleToggle(item.id, item.is_active)}
                    className="p-1.5 rounded-lg hover:bg-soft cursor-pointer"
                    title={item.is_active ? 'Deactivate' : 'Activate'}
                  >
                    {item.is_active ? (
                      <ToggleRight size={18} className="text-success-text" />
                    ) : (
                      <ToggleLeft size={18} className="text-muted" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(item.id)}
                    className="p-1.5 rounded-lg hover:bg-soft text-danger-text cursor-pointer"
                    title="Disconnect"
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Connect / Configure Modal */}
      {connectModal.open && connectModal.catalogItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl shadow-modal w-full max-w-md overflow-hidden">
            <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between bg-table-head">
              <div className="flex items-center gap-2">
                <ProviderIcon providerKey={connectModal.catalogItem.key} />
                <h2 className="text-base font-extrabold text-text">
                  {connectModal.existing ? 'Update' : 'Connect'} {connectModal.catalogItem.label}
                </h2>
              </div>
              <button
                type="button"
                onClick={() =>
                  setConnectModal({
                    open: false,
                    catalogItem: null,
                    existing: null,
                    name: '',
                    externalAccountId: '',
                    credentials: {},
                  })
                }
                className="p-1.5 rounded-lg hover:bg-soft text-muted cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleSaveConnection} className="p-6 space-y-4">
              <div className="space-y-1">
                <label className="text-xs font-bold text-text-secondary block">Connection Name</label>
                <input
                  required
                  value={connectModal.name}
                  onChange={(e) => setConnectModal((prev) => ({ ...prev, name: e.target.value }))}
                  className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-bold text-text-secondary block">
                  {connectModal.catalogItem.external_account_label || 'External Account / Page ID'}
                </label>
                <input
                  value={connectModal.externalAccountId}
                  onChange={(e) =>
                    setConnectModal((prev) => ({ ...prev, externalAccountId: e.target.value }))
                  }
                  placeholder="Enter ID..."
                  className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
                />
              </div>
              {(connectModal.catalogItem.requires || []).map((field) => (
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
                    value={connectModal.credentials?.[field] || ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      setConnectModal((prev) => ({
                        ...prev,
                        credentials: { ...(prev.credentials || {}), [field]: val },
                      }));
                    }}
                    placeholder={`Enter ${field.replace(/_/g, ' ')}`}
                    className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
                  />
                </div>
              ))}
              <div className="flex justify-end gap-2 pt-3 border-t border-border-subtle">
                <button
                  type="button"
                  onClick={() =>
                    setConnectModal({
                      open: false,
                      catalogItem: null,
                      existing: null,
                      name: '',
                      externalAccountId: '',
                      credentials: {},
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
                  {saving ? 'Saving...' : 'Save Connection'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
