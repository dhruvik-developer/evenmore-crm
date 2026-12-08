import React, { useEffect, useState } from 'react';
import {
  Plus,
  Search,
  Key,
  ToggleRight,
  ToggleLeft,
  RefreshCw,
  Facebook,
  Google,
  ShoppingBag,
  FileText,
  Building,
  Home,
  Globe,
  Zap,
  Link,
  Bot,
  X,
  ChevronRight,
} from 'lucide-react';
import { integrationService } from '../../services/domainServices';
import { useAppStore } from '../../stores/appStore';
import { PageHeader } from '../../components/ui/PageHeader';

const PROVIDER_ICONS = {
  meta: Facebook,
  facebook_lead: Facebook,
  google_ads: Google,
  google_form: FileText,
  shopify_lead: ShoppingBag,
  indiamart: Building,
  just_dial: Globe,
  software_suggest: FileText,
  tradeindia: Building,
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
  const Icon = PROVIDER_ICONS[key] || Key;
  return <Icon size={14} />;
}

export default function TenantIntegrationsPage() {
  const [integrations, setIntegrations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');

  const loadIntegrations = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await integrationService.getTenantIntegrations();
      const list = res.results || res.data || res || [];
      setIntegrations(Array.isArray(list) ? list : []);
    } catch (err) {
      setError(err?.message || 'Failed to load integrations.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadIntegrations();
  }, []);

  const handleConnect = (provider) => {
    // Placeholder: in a full implementation this would open an OAuth flow
    // or a credential entry form for the specific provider.
    alert(
      `Connect ${provider.replace(/_/g, ' ')} — this opens the provider's OAuth/credential flow.`
    );
  };

  const handleToggle = async (id, isActive) => {
    try {
      await integrationService.updateIntegration(id, { is_active: !isActive });
      loadIntegrations();
    } catch (err) {
      setError(err?.message || 'Failed to update integration status.');
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Disconnect this integration?')) return;
    try {
      await integrationService.deleteIntegration(id);
      loadIntegrations();
    } catch (err) {
      setError(err?.message || 'Failed to disconnect integration.');
    }
  };

  const filtered = integrations.filter((i) => {
    const q = search.toLowerCase();
    return (
      i.name.toLowerCase().includes(q) ||
      i.provider.toLowerCase().includes(q) ||
      (i.external_account_id || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="Lead Source Integrations"
        subtitle="Connect and manage lead sources that feed into your CRM."
        breadcrumb={[
          { label: 'CRM', path: '/crm/dashboard' },
          { label: 'Integrations', isCurrent: true },
        ]}
        actions={
          <>
            <button
              type="button"
              onClick={() => handleConnect('meta')}
              className="inline-flex items-center gap-1.5 bg-primary hover:bg-primary-hover text-white text-xs font-semibold px-4 py-2 rounded-[var(--btn-radius)] cursor-pointer"
            >
              <Facebook size={13} />
              Connect Meta Ads
            </button>
            <button
              type="button"
              onClick={loadIntegrations}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-border bg-card hover:bg-card-hover text-sm font-medium text-text cursor-pointer"
            >
              <RefreshCw size={14} />
              Refresh
            </button>
          </>
        }
      />

      {error && (
        <div className="bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-danger-text px-4 py-3 rounded-xl text-sm">
          {error}
        </div>
      )}

      <div className="bg-card rounded-2xl border border-border shadow-card overflow-hidden">
        <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between">
          <div>
            <h2 className="text-base font-extrabold text-text">Connected Integrations</h2>
            <div className="text-xs text-muted">
              {integrations.length} active connection(s) for this workspace
            </div>
          </div>
          <div className="relative flex-1 min-w-[260px]">
            <Search size={15} className="text-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search integration name or provider..."
              className="w-full pl-10 pr-4 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
            />
          </div>
        </div>

        <div className="p-4">
          {loading ? (
            <div className="py-10 text-center text-muted">Loading integrations...</div>
          ) : filtered.length === 0 ? (
            <div className="py-10 text-center text-muted">
              No integrations connected yet. Click "Connect Meta Ads" or other providers above to get started.
            </div>
          ) : (
            <div className="space-y-2">
              {filtered.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between p-3 rounded-xl bg-soft border border-border"
                >
                  <div className="flex items-center gap-3 flex-1">
                    <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                      <ProviderIcon key={item.provider} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="font-bold text-text">{item.name}</div>
                      <div className="text-xs text-muted capitalize">
                        {item.provider.replace(/_/g, ' ')}
                      </div>
                      {item.external_account_id && (
                        <div className="text-xs text-muted">
                          External Account: {item.external_account_id}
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
                      onClick={() => handleToggle(item.id, item.is_active)}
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
                      onClick={() => handleDelete(item.id)}
                      className="p-1.5 rounded-lg text-muted hover:text-danger hover:bg-rose-50 cursor-pointer"
                      title="Disconnect"
                    >
                      <X size={12} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Available Providers to Connect */}
      <div className="bg-card rounded-2xl border border-border shadow-card overflow-hidden">
        <div className="px-6 py-4 border-b border-border-subtle">
          <h2 className="text-base font-extrabold text-text">Available Lead Sources</h2>
          <p className="text-xs text-muted mt-1">
            Select a provider to connect. Your plan determines which integrations are available.
          </p>
        </div>
        <div className="p-4 grid grid-cols-1 md:grid-cols-3 gap-3">
          {[
            { key: 'meta', label: 'Meta Ads', icon: Facebook },
            { key: 'facebook_lead', label: 'Facebook Lead', icon: Facebook },
            { key: 'google_ads', label: 'Google Ads', icon: Google },
            { key: 'google_form', label: 'Google Form', icon: FileText },
            { key: 'shopify_lead', label: 'Shopify', icon: ShoppingBag },
            { key: 'indiamart', label: 'IndiaMart', icon: Building },
            { key: 'just_dial', label: 'Just Dial', icon: Globe },
            { key: 'ninety_nine_acres', label: '99acres', icon: Building },
            { key: 'housing', label: 'Housing', icon: Home },
            { key: 'magicbricks', label: 'Magicbricks', icon: Home },
            { key: 'wordpress_website', label: 'WordPress', icon: Globe },
            { key: 'systeme_io', label: 'Systeme.io', icon: Zap },
            { key: 'pabbly', label: 'Pabbly', icon: Link },
          ].map((provider) => {
            const alreadyConnected = integrations.some(
              (i) => i.provider === provider.key
            );
            const Icon = provider.icon;
            return (
              <button
                key={provider.key}
                type="button"
                onClick={() => handleConnect(provider.key)}
                disabled={alreadyConnected}
                className={`flex flex-col items-center gap-2 p-3 rounded-xl border ${
                  alreadyConnected
                    ? 'border-emerald-200 bg-emerald-50/50'
                    : 'border-border bg-card hover:border-primary hover:bg-primary/5'
                } transition-colors`}
              >
                <Icon size={18} className={`${alreadyConnected ? 'text-success-text' : 'text-muted'}`} />
                <span className="text-xs font-bold capitalize text-center">
                  {provider.label}
                </span>
                {alreadyConnected && (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-success-text">
                    Connected
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
