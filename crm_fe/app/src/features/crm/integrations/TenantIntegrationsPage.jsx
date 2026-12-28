import React, { useEffect, useState } from 'react';
import { formatDisplayDateTime } from '../../../utils/dateUtils';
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
  CheckCircle2,
  Trash2,
  ExternalLink,
  Lock,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { integrationService } from '../../../services/domainServices';
import { getApiBaseUrl } from '../../../services/api';
import { PageHeader } from '../../../components/ui/PageHeader';
import { useCrmStore } from '../../../stores/crmStore';
import { useAsyncConfirm } from '../../../components/ui/useAsyncConfirm';
import RenewPlanModal from '../../../components/common/RenewPlanModal';

const CATEGORY_LABELS = {
  leads_ads: 'LEADS & ADS',
  business_directories: 'BUSINESS DIRECTORIES',
  real_estate_builders: 'REAL ESTATE & BUILDERS',
  web_automation: 'WEBSITES & AUTOMATION',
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
  const navigate = useNavigate();
  const { confirm: confirmDialog, dialog: confirmDialogNode } = useAsyncConfirm();
  const stages = useCrmStore((s) => s.stages) || [];
  const teamMembers = useCrmStore((s) => s.teamMembers) || [];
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
    defaultStageId: '',
    defaultOwnerId: '',
    formIdsText: '',
    testEventCode: '',
    autoSendAllStages: false,
    stageMappings: {},
    credentials: {},
  });
  const [saving, setSaving] = useState(false);
  const [syncingId, setSyncingId] = useState('');
  const [notice, setNotice] = useState('');
  const [showUpgradeModal, setShowUpgradeModal] = useState(false);
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [capiEvents, setCapiEvents] = useState([]);
  const [capiLoading, setCapiLoading] = useState(false);
  const [capiActionBusy, setCapiActionBusy] = useState(false);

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
      const integList = Array.isArray(list) ? list : [];
      setIntegrations(integList);
      if (integList.some((i) => i.provider === 'meta_conversions_api' && i.is_active)) {
        loadCapiEvents();
      } else {
        setCapiEvents([]);
      }
    } catch (err) {
      setError(err?.message || 'Failed to load integrations.');
    } finally {
      setLoading(false);
    }
  };

  const loadCapiEvents = async () => {
    setCapiLoading(true);
    try {
      const res = await integrationService.getCapiEvents();
      setCapiEvents(Array.isArray(res?.events) ? res.events : []);
    } catch {
      setCapiEvents([]);
    } finally {
      setCapiLoading(false);
    }
  };

  const handleSendCapiTest = async () => {
    setCapiActionBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await integrationService.sendCapiTestEvent({ event_name: 'QualifiedLead' });
      if (res?.status === 'processed') {
        setNotice('Meta CAPI test event sent successfully.');
      } else {
        setError(res?.error_message || 'Meta CAPI test event failed.');
      }
      loadCapiEvents();
    } catch (err) {
      setError(err?.message || 'Failed to send Meta CAPI test event.');
    } finally {
      setCapiActionBusy(false);
    }
  };

  const handleRetryCapi = async () => {
    setCapiActionBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await integrationService.retryCapiEvents();
      setNotice(`Retried ${res?.retried || 0} failed Meta CAPI event(s).`);
      loadCapiEvents();
    } catch (err) {
      setError(err?.message || 'Failed to retry Meta CAPI events.');
    } finally {
      setCapiActionBusy(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const openConnectModal = (catalogItem, existing = null) => {
    setCopiedWebhook(false);
    const existingSettings = existing?.settings || {};
    setConnectModal({
      open: true,
      catalogItem,
      existing,
      name: existing?.name || catalogItem.label,
      externalAccountId: existing?.external_account_id || '',
      defaultStageId: existingSettings.default_stage_id || '',
      defaultOwnerId: existingSettings.default_owner_id || '',
      formIdsText: Array.isArray(existingSettings.form_ids) ? existingSettings.form_ids.join(', ') : '',
      testEventCode: existingSettings.test_event_code || '',
      autoSendAllStages: Boolean(existingSettings.auto_send_all_stages),
      stageMappings: existingSettings.stage_mappings && typeof existingSettings.stage_mappings === 'object'
        ? { ...existingSettings.stage_mappings }
        : {},
      credentials: existingSettings.poll_url ? { poll_url: existingSettings.poll_url } : {},
    });
  };

  const isConnectionFormValid = (() => {
    const item = connectModal.catalogItem;
    if (!item) return false;
    if (!String(connectModal.name || '').trim()) return false;
    const extField = item.external_account_field;
    if (extField && !String(connectModal.externalAccountId || '').trim()) return false;
    const configuredCreds = Array.isArray(connectModal.existing?.configured_credentials)
      ? connectModal.existing.configured_credentials
      : [];
    const requiredCreds = (item.requires || []).filter((field) => field !== extField);
    return requiredCreds.every((field) => {
      const hasInput = String(connectModal.credentials?.[field] || '').trim().length > 0;
      const hasExisting = Boolean(connectModal.existing) && configuredCreds.includes(field);
      return hasInput || hasExisting;
    });
  })();

  const handleSaveConnection = async (e) => {
    e.preventDefault();
    if (!connectModal.catalogItem || !isConnectionFormValid) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const { poll_url, ...rawCredFields } = connectModal.credentials || {};
      const credFields = Object.fromEntries(
        Object.entries(rawCredFields).filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '')
      );
      const extField = connectModal.catalogItem.external_account_field;
      if (extField && connectModal.externalAccountId && !credFields[extField]) {
        credFields[extField] = connectModal.externalAccountId.trim();
      }
      const nextSettings = { ...(connectModal.existing?.settings || {}) };
      if (poll_url !== undefined) {
        if (String(poll_url).trim()) {
          nextSettings.poll_url = String(poll_url).trim();
        } else {
          delete nextSettings.poll_url;
        }
      }
      if (connectModal.defaultStageId) {
        nextSettings.default_stage_id = connectModal.defaultStageId;
      } else {
        delete nextSettings.default_stage_id;
      }
      if (connectModal.defaultOwnerId) {
        nextSettings.default_owner_id = connectModal.defaultOwnerId;
      } else {
        delete nextSettings.default_owner_id;
      }
      if (connectModal.catalogItem.key === 'meta' || connectModal.catalogItem.key === 'facebook_lead') {
        const parsedForms = String(connectModal.formIdsText || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (parsedForms.length > 0) {
          nextSettings.form_ids = parsedForms;
        } else {
          delete nextSettings.form_ids;
        }
      }
      if (connectModal.catalogItem.key === 'meta_conversions_api') {
        if (String(connectModal.testEventCode || '').trim()) {
          nextSettings.test_event_code = String(connectModal.testEventCode).trim();
        } else {
          delete nextSettings.test_event_code;
        }
        nextSettings.auto_send_all_stages = Boolean(connectModal.autoSendAllStages);
        const cleanedMappings = Object.fromEntries(
          Object.entries(connectModal.stageMappings || {}).filter(([, v]) => String(v || '').trim() !== '')
        );
        if (Object.keys(cleanedMappings).length > 0) {
          nextSettings.stage_mappings = cleanedMappings;
        } else {
          delete nextSettings.stage_mappings;
        }
      }
      const payload = {
        provider: connectModal.catalogItem.key,
        name: connectModal.name || connectModal.catalogItem.label,
        external_account_id: connectModal.externalAccountId,
        credentials: credFields,
        settings: nextSettings,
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
        defaultStageId: '',
        defaultOwnerId: '',
        formIdsText: '',
        testEventCode: '',
        autoSendAllStages: false,
        stageMappings: {},
        credentials: {},
      });
      setNotice(`${connectModal.catalogItem.label} saved successfully.`);
      loadData();
    } catch (err) {
      setError(err?.message || 'Failed to save integration.');
    } finally {
      setSaving(false);
    }
  };

  const handleSync = async (item) => {
    setSyncingId(item.id);
    setError('');
    setNotice('');
    try {
      const res = await integrationService.syncIntegration(item.id);
      setNotice(
        `Synced ${item.name}: ${res.ingested || 0} new lead(s), ${res.duplicates || 0} duplicate(s) skipped.`
      );
      loadData();
    } catch (err) {
      setError(err?.message || `Failed to sync ${item.name}.`);
    } finally {
      setSyncingId('');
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
    const ok = await confirmDialog({
      title: 'Disconnect Integration',
      message: 'Disconnect this integration? Leads will stop syncing from this source until it is connected again.',
      confirmLabel: 'Disconnect',
      danger: true,
    });
    if (!ok) return;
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

  const catalogByKey = categories.reduce((acc, cat) => {
    (cat.integrations || []).forEach((item) => {
      acc[item.key] = item;
    });
    return acc;
  }, {});

  const q = search.trim().toLowerCase();

  const visibleCategories = categories
    .map((cat) => {
      const items = (cat.integrations || []).filter(
        (i) =>
          !q ||
          i.label.toLowerCase().includes(q) ||
          i.description.toLowerCase().includes(q) ||
          i.key.toLowerCase().includes(q)
      );
      return { ...cat, items };
    })
    .filter((cat) => cat.items.length > 0);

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

      {notice && (
        <div className="bg-emerald-500/10 border border-emerald-500/30 text-success-text px-4 py-3 rounded-xl text-sm flex items-center justify-between">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice('')} className="text-xs font-bold cursor-pointer">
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

      {/* Subscribed Integrations Marketplace */}
      <div className="bg-card rounded-2xl border border-border shadow-card p-5">
        {loading ? (
          <div className="text-sm text-muted text-center py-10">Loading integrations...</div>
        ) : visibleCategories.length === 0 ? (
          <div className="text-sm text-muted text-center py-10">
            {q
              ? 'No subscribed integrations match your search.'
              : 'No integrations are currently included in your subscription. Please contact your administrator to enable lead source integrations.'}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {visibleCategories.map((cat) => (
              <div key={cat.key} className="space-y-3">
                <div className="text-xs font-extrabold uppercase tracking-wider text-muted pb-2 border-b border-border-subtle">
                  {CATEGORY_LABELS[cat.key] || cat.label || cat.key}
                </div>
                <div className="space-y-2">
                  {cat.items.map((integ) => {
                    const existing = connectedByProvider[integ.key];
                    const isEntitled = Boolean(integ.is_subscribed) && integ.feature_enabled !== false;
                    return (
                      <div
                        key={integ.key}
                        onClick={() => (isEntitled ? openConnectModal(integ, existing) : setShowUpgradeModal(true))}
                        className={`p-3 rounded-xl border bg-card transition-colors cursor-pointer ${
                          isEntitled ? 'border-border hover:bg-soft' : 'border-amber-500/30 bg-amber-500/[0.03] hover:bg-amber-500/[0.07]'
                        }`}
                      >
                        <div className="flex items-start gap-3">
                          <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                            isEntitled ? 'bg-primary/10 text-primary' : 'bg-amber-500/10 text-amber-600'
                          }`}>
                            {isEntitled ? <ProviderIcon providerKey={integ.key} /> : <Lock size={15} />}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-bold text-sm text-text truncate">{integ.label}</span>
                              {!isEntitled ? (
                                <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-700 border border-amber-500/25 shrink-0">
                                  <Lock size={9} />
                                  Upgrade Required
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
            ))}
          </div>
        )}
      </div>

      <RenewPlanModal isOpen={showUpgradeModal} onClose={() => setShowUpgradeModal(false)} />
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
                      {item.last_synced_at
                        ? ` • Last synced: ${formatDisplayDateTime(item.last_synced_at)}`
                        : ''}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-wrap justify-end">
                  <button
                    type="button"
                    onClick={() => navigate(`/crm/leads?provider=${encodeURIComponent(item.provider)}`)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-soft hover:bg-card-hover text-xs font-semibold text-primary-text cursor-pointer"
                    title="View leads from this integration"
                  >
                    <span>{item.leads_count ?? 0} leads</span>
                    <ExternalLink size={12} />
                  </button>
                  {catalogByKey[item.provider]?.supports_polling && (
                    <button
                      type="button"
                      disabled={!item.is_active || syncingId === item.id}
                      onClick={() => handleSync(item)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-soft hover:bg-card-hover text-xs font-semibold text-text disabled:opacity-50 cursor-pointer"
                      title="Poll platform API now"
                    >
                      <RefreshCw size={13} className={syncingId === item.id ? 'animate-spin' : ''} />
                      {syncingId === item.id ? 'Syncing...' : 'Sync Now'}
                    </button>
                  )}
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

      {/* Meta Conversions API (CAPI) Outbound Event Log */}
      {integrations.some((i) => i.provider === 'meta_conversions_api' && i.is_active) && (
        <div className="bg-card rounded-2xl border border-border shadow-card overflow-hidden">
          <div className="px-6 py-4 border-b border-border-subtle flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-extrabold text-text">Meta Conversions API (CAPI) Event Log</h2>
              <p className="text-xs text-muted">
                Outbound server-side lead stage events sent to Meta Events Manager.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={capiActionBusy}
                onClick={handleSendCapiTest}
                className="px-3 py-1.5 rounded-lg border border-border bg-soft hover:bg-card-hover text-xs font-semibold text-text disabled:opacity-50 cursor-pointer"
              >
                Send Test Event
              </button>
              <button
                type="button"
                disabled={capiActionBusy}
                onClick={handleRetryCapi}
                className="px-3 py-1.5 rounded-lg bg-primary hover:bg-primary-hover text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
              >
                Retry Failed
              </button>
            </div>
          </div>
          {capiLoading ? (
            <div className="p-6 text-xs text-muted text-center">Loading CAPI events...</div>
          ) : capiEvents.length === 0 ? (
            <div className="p-6 text-xs text-muted text-center">
              No outbound CAPI events recorded yet. Map lead stages in Meta Conversions API settings or click Send Test Event.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-table-head text-muted uppercase tracking-wider text-[10px]">
                  <tr>
                    <th className="px-4 py-2.5">Lead</th>
                    <th className="px-4 py-2.5">Meta Event</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5">Attempts</th>
                    <th className="px-4 py-2.5">Error / Details</th>
                    <th className="px-4 py-2.5">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle">
                  {capiEvents.map((ev) => (
                    <tr key={ev.id}>
                      <td className="px-4 py-2.5 font-semibold text-text">{ev.lead_name || ev.lead_id || '-'}</td>
                      <td className="px-4 py-2.5 text-text">{ev.event_name || '-'}</td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            ev.status === 'processed'
                              ? 'bg-emerald-500/10 text-success-text'
                              : ev.status === 'failed'
                              ? 'bg-rose-500/10 text-danger-text'
                              : 'bg-amber-500/10 text-amber-600'
                          }`}
                        >
                          {ev.status}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-muted">{ev.attempts}</td>
                      <td className="px-4 py-2.5 text-muted max-w-xs truncate" title={ev.error_message || ''}>
                        {ev.error_message || 'Delivered'}
                      </td>
                      <td className="px-4 py-2.5 text-muted whitespace-nowrap">
                        {ev.created_at ? formatDisplayDateTime(ev.created_at, '-') : '-'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Connect / Configure Modal */}
      {connectModal.open && connectModal.catalogItem && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${connectModal.existing ? 'Update' : 'Connect'} ${connectModal.catalogItem.label}`}
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-card border border-border rounded-2xl shadow-modal w-full max-w-md max-h-[90vh] overflow-y-auto">
            <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between bg-table-head">
              <div className="flex items-center gap-2">
                <ProviderIcon providerKey={connectModal.catalogItem.key} />
                <h2 className="text-base font-extrabold text-text">
                  {connectModal.existing ? 'Update' : 'Connect'} {connectModal.catalogItem.label}
                </h2>
              </div>
              <button
                type="button"
                aria-label="Close"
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
                <label className="text-xs font-bold text-text-secondary block">
                  Connection Name <span className="text-danger-text">*</span>
                </label>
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
                  {connectModal.catalogItem.external_account_field && (
                    <span className="text-danger-text"> *</span>
                  )}
                </label>
                <input
                  required={Boolean(connectModal.catalogItem.external_account_field)}
                  value={connectModal.externalAccountId}
                  onChange={(e) =>
                    setConnectModal((prev) => ({ ...prev, externalAccountId: e.target.value }))
                  }
                  placeholder="Enter ID..."
                  className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
                />
              </div>
              {(connectModal.catalogItem.requires || [])
                .filter((field) => field !== connectModal.catalogItem.external_account_field)
                .map((field) => {
                  const isConfigured =
                    Boolean(connectModal.existing) &&
                    Array.isArray(connectModal.existing.configured_credentials) &&
                    connectModal.existing.configured_credentials.includes(field);
                  return (
                <div key={field} className="space-y-1">
                  <label className="text-xs font-bold text-text-secondary block capitalize">
                    {field.replace(/_/g, ' ')} <span className="text-danger-text">*</span>
                  </label>
                  <input
                    required={!isConfigured}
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
                    placeholder={
                      isConfigured && (field.includes('secret') || field.includes('key') || field.includes('token'))
                        ? 'Leave blank to keep existing secret'
                        : `Enter ${field.replace(/_/g, ' ')}`
                    }
                    className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
                  />
                </div>
                  );
                })}
              {connectModal.catalogItem.supports_polling && (
                <div className="space-y-1">
                  <label className="text-xs font-bold text-text-secondary block">
                    API Poll URL (Optional)
                  </label>
                  <input
                    type="url"
                    value={connectModal.credentials?.poll_url || ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      setConnectModal((prev) => ({
                        ...prev,
                        credentials: { ...(prev.credentials || {}), poll_url: val },
                      }));
                    }}
                    placeholder="https://... (custom JSON pull endpoint if applicable)"
                    className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
                  />
                </div>
              )}
              {(connectModal.catalogItem.key === 'meta' || connectModal.catalogItem.key === 'facebook_lead') && (
                <div className="space-y-1">
                  <label className="text-xs font-bold text-text-secondary block">
                    Lead Form IDs for Sync/Backfill (Optional, comma-separated)
                  </label>
                  <input
                    value={connectModal.formIdsText}
                    onChange={(e) =>
                      setConnectModal((prev) => ({ ...prev, formIdsText: e.target.value }))
                    }
                    placeholder="e.g. 123456789012345, 987654321098765"
                    className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
                  />
                </div>
              )}
              {connectModal.catalogItem.key === 'meta_conversions_api' && (
                <div className="space-y-3 p-3 rounded-xl bg-soft border border-border-subtle">
                  <div className="text-xs font-bold text-text-secondary">
                    Stage-to-Meta Event Mapping
                  </div>
                  <div className="space-y-2 max-h-40 overflow-y-auto pr-1">
                    {stages
                      .filter((s) => s.isActive !== false)
                      .map((s) => (
                        <div key={s.id} className="grid grid-cols-2 gap-2 items-center">
                          <span className="text-xs text-text truncate" title={s.name}>
                            {s.name}
                          </span>
                          <input
                            value={connectModal.stageMappings?.[s.id] || ''}
                            onChange={(e) => {
                              const val = e.target.value;
                              setConnectModal((prev) => ({
                                ...prev,
                                stageMappings: { ...(prev.stageMappings || {}), [s.id]: val },
                              }));
                            }}
                            placeholder="e.g. QualifiedLead"
                            className="w-full px-2.5 py-1.5 rounded-lg border border-border bg-card text-text text-xs focus:outline-none focus:border-primary"
                          />
                        </div>
                      ))}
                  </div>
                  <label className="flex items-center gap-2 text-xs text-text cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(connectModal.autoSendAllStages)}
                      onChange={(e) =>
                        setConnectModal((prev) => ({ ...prev, autoSendAllStages: e.target.checked }))
                      }
                      className="rounded border-border"
                    />
                    Auto-send unmapped stages using stage name
                  </label>
                  <div className="space-y-1">
                    <label className="text-xs font-bold text-text-secondary block">
                      Test Event Code (Optional)
                    </label>
                    <input
                      value={connectModal.testEventCode}
                      onChange={(e) =>
                        setConnectModal((prev) => ({ ...prev, testEventCode: e.target.value }))
                      }
                      placeholder="e.g. TEST12345"
                      className="w-full px-3 py-1.5 rounded-lg border border-border bg-card text-text text-xs focus:outline-none focus:border-primary"
                    />
                  </div>
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-bold text-text-secondary block">
                    Default Lead Stage
                  </label>
                  <select
                    value={connectModal.defaultStageId}
                    onChange={(e) =>
                      setConnectModal((prev) => ({ ...prev, defaultStageId: e.target.value }))
                    }
                    className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
                  >
                    <option value="">Default (First Stage)</option>
                    {stages
                      .filter((s) => s.isActive !== false)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-bold text-text-secondary block">
                    Default Lead Owner
                  </label>
                  <select
                    value={connectModal.defaultOwnerId}
                    onChange={(e) =>
                      setConnectModal((prev) => ({ ...prev, defaultOwnerId: e.target.value }))
                    }
                    className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
                  >
                    <option value="">Unassigned / Auto</option>
                    {teamMembers.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name || m.email}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="space-y-1 bg-soft p-3 rounded-xl border border-border-subtle">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider">
                    Inbound Webhook URL
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const rawUrl =
                        connectModal.existing?.webhook_url ||
                        `${getApiBaseUrl()}/webhooks/leads/${connectModal.catalogItem.key}/`;
                      const url = rawUrl.startsWith('/') ? `${window.location.origin}${rawUrl}` : rawUrl;
                      navigator.clipboard?.writeText(url);
                      setCopiedWebhook(true);
                      setTimeout(() => setCopiedWebhook(false), 2000);
                    }}
                    className="text-[11px] font-semibold text-primary-text hover:underline cursor-pointer"
                  >
                    {copiedWebhook ? 'Copied!' : 'Copy URL'}
                  </button>
                </div>
                <div className="text-[11px] font-mono text-muted break-all">
                  {(() => {
                    const rawUrl =
                      connectModal.existing?.webhook_url ||
                      `${getApiBaseUrl()}/webhooks/leads/${connectModal.catalogItem.key}/`;
                    return rawUrl.startsWith('/') ? `${window.location.origin}${rawUrl}` : rawUrl;
                  })()}
                </div>
              </div>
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
                  disabled={saving || !isConnectionFormValid}
                  className="px-5 py-2 rounded-[var(--btn-radius)] text-sm font-semibold bg-primary hover:bg-primary-hover text-white disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  {saving ? 'Saving...' : 'Save Connection'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {confirmDialogNode}
    </div>
  );
}
