import React, { useEffect, useMemo, useState } from 'react';
import {
  Save,
  RotateCcw,
  Search,
  Layers,
  Link2,
  CheckCircle2,
  AlertCircle,
  IndianRupee,
} from 'lucide-react';
import superadminService from '../../services/superadminService';
import { PageHeader } from '../../components/ui/PageHeader';
import { formatMoney } from '../../utils/currencyUtils';

const TABS = [
  { key: 'all', label: 'All Items' },
  { key: 'features', label: 'Modules / Features' },
  { key: 'integrations', label: 'Integrations' },
];

export default function SuperAdminPricingCataloguePage() {
  const [features, setFeatures] = useState([]);
  const [integrations, setIntegrations] = useState([]);
  const [featureDraft, setFeatureDraft] = useState({});
  const [integrationDraft, setIntegrationDraft] = useState({});
  const [originalFeatures, setOriginalFeatures] = useState({});
  const [originalIntegrations, setOriginalIntegrations] = useState({});

  const [tab, setTab] = useState('all');
  const [search, setSearch] = useState('');
  const [applyToPlans, setApplyToPlans] = useState(false);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const hydrateFromPayload = (res) => {
    const featList = res?.features || [];
    const intList = res?.integrations || [];
    const fp = {};
    featList.forEach((f) => {
      fp[f.key] = Number(f.defaultPrice ?? 0);
    });
    const ip = {};
    intList.forEach((i) => {
      ip[i.key] = Number(i.defaultPrice ?? 0);
    });
    setFeatures(featList);
    setIntegrations(intList);
    setFeatureDraft(fp);
    setIntegrationDraft(ip);
    setOriginalFeatures(fp);
    setOriginalIntegrations(ip);
  };

  const loadCatalogue = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await superadminService.getPricingCatalogue();
      hydrateFromPayload(res);
    } catch (err) {
      setError(err?.message || 'Failed to load pricing catalogue.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadCatalogue();
  }, []);

  const changedFeatureEntries = useMemo(() => {
    const out = {};
    Object.keys(featureDraft).forEach((key) => {
      const nextVal = Number(featureDraft[key] ?? 0);
      const origVal = Number(originalFeatures[key] ?? 0);
      if (nextVal !== origVal) out[key] = nextVal;
    });
    return out;
  }, [featureDraft, originalFeatures]);

  const changedIntegrationEntries = useMemo(() => {
    const out = {};
    Object.keys(integrationDraft).forEach((key) => {
      const nextVal = Number(integrationDraft[key] ?? 0);
      const origVal = Number(originalIntegrations[key] ?? 0);
      if (nextVal !== origVal) out[key] = nextVal;
    });
    return out;
  }, [integrationDraft, originalIntegrations]);

  const changedCount =
    Object.keys(changedFeatureEntries).length + Object.keys(changedIntegrationEntries).length;

  const query = search.trim().toLowerCase();

  const filteredFeatures = useMemo(() => {
    if (tab === 'integrations') return [];
    if (!query) return features;
    return features.filter(
      (f) =>
        f.label?.toLowerCase().includes(query) ||
        f.key?.toLowerCase().includes(query) ||
        f.category?.toLowerCase().includes(query) ||
        f.description?.toLowerCase().includes(query)
    );
  }, [features, tab, query]);

  const filteredIntegrations = useMemo(() => {
    if (tab === 'features') return [];
    if (!query) return integrations;
    return integrations.filter(
      (i) =>
        i.label?.toLowerCase().includes(query) ||
        i.key?.toLowerCase().includes(query) ||
        i.categoryLabel?.toLowerCase().includes(query) ||
        i.category?.toLowerCase().includes(query) ||
        i.description?.toLowerCase().includes(query)
    );
  }, [integrations, tab, query]);

  const groupedFeatures = useMemo(() => {
    return filteredFeatures.reduce((acc, item) => {
      const cat = item.category || 'Other';
      if (!acc[cat]) acc[cat] = [];
      acc[cat].push(item);
      return acc;
    }, {});
  }, [filteredFeatures]);

  const groupedIntegrations = useMemo(() => {
    return filteredIntegrations.reduce((acc, item) => {
      const cat = item.categoryLabel || item.category || 'Other';
      if (!acc[cat]) acc[cat] = [];
      acc[cat].push(item);
      return acc;
    }, {});
  }, [filteredIntegrations]);

  const handleReset = () => {
    setFeatureDraft({ ...originalFeatures });
    setIntegrationDraft({ ...originalIntegrations });
    setSuccess('');
    setError('');
  };

  const handleSave = async () => {
    if (changedCount === 0) return;
    setError('');
    setSuccess('');
    for (const [k, v] of Object.entries(changedFeatureEntries)) {
      if (Number.isNaN(v) || v < 0) {
        setError(`Price for module "${k}" cannot be negative.`);
        return;
      }
    }
    for (const [k, v] of Object.entries(changedIntegrationEntries)) {
      if (Number.isNaN(v) || v < 0) {
        setError(`Price for integration "${k}" cannot be negative.`);
        return;
      }
    }

    setSaving(true);
    try {
      const res = await superadminService.updatePricingCatalogue({
        featurePrices: changedFeatureEntries,
        integrationPrices: changedIntegrationEntries,
        applyToPlans,
      });
      hydrateFromPayload(res);
      const updatedTotal = (res.updatedFeatures || 0) + (res.updatedIntegrations || 0);
      const planNote =
        applyToPlans && res.updatedPlansCount > 0
          ? ` and synced to ${res.updatedPlansCount} INR plan${res.updatedPlansCount === 1 ? '' : 's'}`
          : '';
      setSuccess(
        `Saved ${updatedTotal} price change${updatedTotal === 1 ? '' : 's'}${planNote}.`
      );
    } catch (err) {
      setError(err?.message || 'Failed to update pricing catalogue.');
    } finally {
      setSaving(false);
    }
  };

  const totalFeaturePrice = useMemo(
    () => Object.values(featureDraft).reduce((s, v) => s + Number(v || 0), 0),
    [featureDraft]
  );
  const totalIntegrationPrice = useMemo(
    () => Object.values(integrationDraft).reduce((s, v) => s + Number(v || 0), 0),
    [integrationDraft]
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="Modules & Integrations Pricing"
        subtitle="View all CRM modules and lead integrations in one place and manage their default monthly pricing (INR)."
        breadcrumb={[
          { label: 'SuperAdmin', path: '/superadmin/dashboard' },
          { label: 'Pricing Catalogue', isCurrent: true },
        ]}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleReset}
              disabled={changedCount === 0 || saving}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-[var(--btn-radius)] border border-border bg-card text-text-secondary text-xs font-semibold hover:bg-soft disabled:opacity-50 cursor-pointer"
            >
              <RotateCcw size={14} />
              Reset
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={changedCount === 0 || saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-[var(--btn-radius)] bg-primary hover:bg-primary-hover text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
            >
              <Save size={14} />
              {saving ? 'Saving...' : `Save Changes${changedCount > 0 ? ` (${changedCount})` : ''}`}
            </button>
          </div>
        }
      />

      {/* Summary KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-card border border-border rounded-2xl p-4 shadow-card flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-soft text-primary flex items-center justify-center">
            <Layers size={18} />
          </div>
          <div>
            <div className="text-xs font-semibold text-muted">Modules / Features</div>
            <div className="text-lg font-extrabold text-text">
              {features.length}{' '}
              <span className="text-xs font-medium text-muted">
                (sum {formatMoney(totalFeaturePrice, 'INR', { maxDecimals: 0 })}/mo)
              </span>
            </div>
          </div>
        </div>

        <div className="bg-card border border-border rounded-2xl p-4 shadow-card flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-soft text-primary flex items-center justify-center">
            <Link2 size={18} />
          </div>
          <div>
            <div className="text-xs font-semibold text-muted">Lead Integrations</div>
            <div className="text-lg font-extrabold text-text">
              {integrations.length}{' '}
              <span className="text-xs font-medium text-muted">
                (sum {formatMoney(totalIntegrationPrice, 'INR', { maxDecimals: 0 })}/mo)
              </span>
            </div>
          </div>
        </div>

        <div className="bg-card border border-border rounded-2xl p-4 shadow-card flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-soft text-primary flex items-center justify-center">
            <IndianRupee size={18} />
          </div>
          <div>
            <div className="text-xs font-semibold text-muted">Unsaved Changes</div>
            <div className="text-lg font-extrabold text-text">{changedCount}</div>
          </div>
        </div>
      </div>

      {/* Filters & Apply Toggle */}
      <div className="bg-card border border-border rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 bg-soft p-1 rounded-xl">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                tab === t.key
                  ? 'bg-card text-primary-text shadow-xs'
                  : 'text-muted hover:text-text'
              }`}
            >
              {t.label}
              {t.key === 'features' ? ` (${features.length})` : ''}
              {t.key === 'integrations' ? ` (${integrations.length})` : ''}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3 flex-1 justify-end min-w-[240px]">
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-text-secondary cursor-pointer">
            <input
              type="checkbox"
              checked={applyToPlans}
              onChange={(e) => setApplyToPlans(e.target.checked)}
              className="accent-[var(--primary)] rounded"
            />
            Also update existing INR plans
          </label>
          <div className="relative w-full sm:w-64">
            <Search
              size={14}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-muted"
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search modules or integrations..."
              className="w-full pl-9 pr-3 py-2 rounded-xl border border-border bg-card text-text text-xs focus:outline-none focus:border-primary"
            />
          </div>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-danger-text px-4 py-3 rounded-xl text-sm">
          <AlertCircle size={16} className="shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {success && (
        <div className="flex items-center gap-2 bg-emerald-500/10 border border-emerald-500/30 text-success-text px-4 py-3 rounded-xl text-sm">
          <CheckCircle2 size={16} className="shrink-0" />
          <span>{success}</span>
        </div>
      )}

      {loading ? (
        <div className="bg-card border border-border rounded-2xl p-10 text-center text-sm text-muted">
          Loading pricing catalogue...
        </div>
      ) : (
        <div className="space-y-6">
          {/* Modules / Features Section */}
          {filteredFeatures.length > 0 && (
            <div className="bg-card border border-border rounded-2xl shadow-card overflow-hidden">
              <div className="px-5 py-3.5 bg-table-head border-b border-border-subtle flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Layers size={16} className="text-primary" />
                  <h2 className="text-sm font-extrabold text-text">
                    Modules / Features ({filteredFeatures.length})
                  </h2>
                </div>
                <span className="text-[11px] font-semibold text-muted">
                  Default Monthly Price (INR)
                </span>
              </div>

              <div className="divide-y divide-border-subtle">
                {Object.entries(groupedFeatures).map(([category, items]) => (
                  <div key={category} className="p-4 space-y-2.5">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-primary-text">
                      {category}
                    </div>
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
                      {items.map((item) => {
                        const isDirty = Object.prototype.hasOwnProperty.call(
                          changedFeatureEntries,
                          item.key
                        );
                        return (
                          <div
                            key={item.key}
                            className={`flex items-center justify-between gap-3 p-3 rounded-xl border transition-colors ${
                              isDirty
                                ? 'bg-amber-500/5 border-amber-500/40'
                                : 'bg-card-alt border-border-subtle'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-bold text-text truncate">
                                  {item.label}
                                </span>
                                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-soft text-muted shrink-0">
                                  {item.key}
                                </span>
                                {item.core && (
                                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-500/10 text-success-text shrink-0">
                                    Core
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-muted truncate mt-0.5">
                                {item.description}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <span className="text-xs font-semibold text-muted">₹</span>
                              <input
                                type="number"
                                min="0"
                                step="1"
                                value={featureDraft[item.key] ?? 0}
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  setFeatureDraft((prev) => ({
                                    ...prev,
                                    [item.key]: raw === '' ? '' : Math.max(0, Number(raw)),
                                  }));
                                  setSuccess('');
                                }}
                                className="w-24 px-2.5 py-1.5 text-xs font-bold rounded-lg border border-border bg-card text-text text-right focus:outline-none focus:border-primary"
                              />
                              <span className="text-[11px] text-muted">/mo</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Integrations Section */}
          {filteredIntegrations.length > 0 && (
            <div className="bg-card border border-border rounded-2xl shadow-card overflow-hidden">
              <div className="px-5 py-3.5 bg-table-head border-b border-border-subtle flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Link2 size={16} className="text-primary" />
                  <h2 className="text-sm font-extrabold text-text">
                    Lead Integrations ({filteredIntegrations.length})
                  </h2>
                </div>
                <span className="text-[11px] font-semibold text-muted">
                  Default Monthly Price (INR)
                </span>
              </div>

              <div className="divide-y divide-border-subtle">
                {Object.entries(groupedIntegrations).map(([category, items]) => (
                  <div key={category} className="p-4 space-y-2.5">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-primary-text">
                      {category}
                    </div>
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
                      {items.map((item) => {
                        const isDirty = Object.prototype.hasOwnProperty.call(
                          changedIntegrationEntries,
                          item.key
                        );
                        return (
                          <div
                            key={item.key}
                            className={`flex items-center justify-between gap-3 p-3 rounded-xl border transition-colors ${
                              isDirty
                                ? 'bg-amber-500/5 border-amber-500/40'
                                : 'bg-card-alt border-border-subtle'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-bold text-text truncate">
                                  {item.label}
                                </span>
                                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-soft text-muted shrink-0">
                                  {item.key}
                                </span>
                              </div>
                              <div className="text-[11px] text-muted truncate mt-0.5">
                                {item.description}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <span className="text-xs font-semibold text-muted">₹</span>
                              <input
                                type="number"
                                min="0"
                                step="1"
                                value={integrationDraft[item.key] ?? 0}
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  setIntegrationDraft((prev) => ({
                                    ...prev,
                                    [item.key]: raw === '' ? '' : Math.max(0, Number(raw)),
                                  }));
                                  setSuccess('');
                                }}
                                className="w-24 px-2.5 py-1.5 text-xs font-bold rounded-lg border border-border bg-card text-text text-right focus:outline-none focus:border-primary"
                              />
                              <span className="text-[11px] text-muted">/mo</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {filteredFeatures.length === 0 && filteredIntegrations.length === 0 && (
            <div className="bg-card border border-border rounded-2xl p-10 text-center text-sm text-muted">
              No modules or integrations match "{search}".
            </div>
          )}
        </div>
      )}
    </div>
  );
}
