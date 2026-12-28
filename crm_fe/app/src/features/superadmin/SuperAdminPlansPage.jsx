import React, { useEffect, useState } from 'react';
import {
  Plus,
  Edit3,
  Trash2,
  Check,
  X,
  Sparkles,
  Users,
  Database,
  Layers,
  Calculator,
} from 'lucide-react';
import superadminService from '../../services/superadminService';
import { PageHeader } from '../../components/ui/PageHeader';
import { useAsyncConfirm } from '../../components/ui/useAsyncConfirm';
import {
  convertCurrencyAmount,
  currencySymbolFor,
  fetchLiveExchangeRates,
  formatMoney,
  normalizeCurrencyCode,
  roundCurrencyAmount,
} from '../../utils/currencyUtils';

/** The feature catalogue's default prices are INR-denominated. */
const CATALOGUE_CURRENCY = 'INR';

const EMPTY_FORM = {
  code: '',
  name: '',
  description: '',
  priceMonthly: 999,
  priceYearly: 9990,
  currency: 'INR',
  maxUsers: 5,
  pricePerExtraUser: 299,
  maxLeads: 1000,
  maxStorageMb: 1024,
  isActive: true,
  sortOrder: 1,
  features: {},
  featurePrices: {},
  allowedIntegrations: [],
  integrationPrices: {},
};

export default function SuperAdminPlansPage() {
  const [plans, setPlans] = useState([]);
  const [catalogue, setCatalogue] = useState([]);
  const [integrationCatalogue, setIntegrationCatalogue] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [modalOpen, setModalOpen] = useState(false);
  const [modalError, setModalError] = useState('');
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [fxRates, setFxRates] = useState(null);
  const { confirm, dialog: confirmDialog } = useAsyncConfirm();

  useEffect(() => {
    let alive = true;
    fetchLiveExchangeRates()
      .then((rates) => {
        if (alive && rates) setFxRates(rates);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const roundPlanAmount = (amount, code = form.currency) => {
    const key = normalizeCurrencyCode(code);
    const num = Number(amount || 0);
    if (key === 'USD' || key === 'INR' || key === 'JPY') return Math.round(num);
    return roundCurrencyAmount(num, key);
  };

  const convertAmount = (amount, fromCode, toCode) =>
    roundPlanAmount(
      convertCurrencyAmount(Number(amount || 0), fromCode, toCode, fxRates),
      normalizeCurrencyCode(toCode)
    );
  /** A catalogue default price (INR) expressed in `code`. */
  const defaultPriceIn = (feature, code) =>
    convertAmount(feature?.defaultPrice || 0, CATALOGUE_CURRENCY, code);
  /** An integration catalogue default price (INR) expressed in `code`. */
  const defaultIntegrationPriceIn = (integ, code) =>
    convertAmount(integ?.defaultPrice || 0, CATALOGUE_CURRENCY, code);
  const currencySymbol = currencySymbolFor(form.currency);

  /** Switch the plan form's currency, converting every price it holds. */
  const changeFormCurrency = (nextCurrency) => {
    setForm((prev) => {
      const from = normalizeCurrencyCode(prev.currency);
      const to = normalizeCurrencyCode(nextCurrency);
      if (from === to) return { ...prev, currency: nextCurrency };
      const nextFeaturePrices = {};
      catalogue.forEach((f) => {
        const current = prev.featurePrices?.[f.key];
        nextFeaturePrices[f.key] =
          current !== undefined && current !== null
            ? convertAmount(current, from, to)
            : defaultPriceIn(f, to);
      });
      Object.keys(prev.featurePrices || {}).forEach((key) => {
        if (!(key in nextFeaturePrices)) {
          nextFeaturePrices[key] = convertAmount(prev.featurePrices[key], from, to);
        }
      });
      const nextIntegrationPrices = {};
      integrationCatalogue.forEach((integ) => {
        const current = prev.integrationPrices?.[integ.key];
        nextIntegrationPrices[integ.key] =
          current !== undefined && current !== null
            ? convertAmount(current, from, to)
            : defaultIntegrationPriceIn(integ, to);
      });
      Object.keys(prev.integrationPrices || {}).forEach((key) => {
        if (!(key in nextIntegrationPrices)) {
          nextIntegrationPrices[key] = convertAmount(prev.integrationPrices[key], from, to);
        }
      });
      return {
        ...prev,
        currency: nextCurrency,
        priceMonthly: convertAmount(prev.priceMonthly, from, to),
        priceYearly: convertAmount(prev.priceYearly, from, to),
        pricePerExtraUser: convertAmount(prev.pricePerExtraUser, from, to),
        featurePrices: nextFeaturePrices,
        integrationPrices: nextIntegrationPrices,
      };
    });
  };

  const loadPlans = async () => {
    setLoading(true);
    setError('');
    try {
      const [res, intRes] = await Promise.all([
        superadminService.listPlans(),
        superadminService.getIntegrationCatalogue().catch(() => ({ categories: [] })),
      ]);
      setPlans(res.results || []);
      setCatalogue(res.featureCatalogue || []);
      const cats = intRes.categories || intRes.data?.categories || [];
      setIntegrationCatalogue(cats.flatMap((c) => c.integrations || []));
    } catch (err) {
      setError(err?.message || 'Failed to load subscription plans.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadPlans();
  }, []);

  const openCreate = () => {
    const defaultFeatures = {};
    const defaultPrices = {};
    catalogue.forEach((f) => {
      defaultFeatures[f.key] = Boolean(f.core);
      defaultPrices[f.key] = f.defaultPrice || 0;
    });
    const defaultIntPrices = {};
    integrationCatalogue.forEach((integ) => {
      defaultIntPrices[integ.key] = integ.defaultPrice || 0;
    });
    const calcMonthly = catalogue
      .filter((f) => defaultFeatures[f.key])
      .reduce((sum, f) => sum + Number(defaultPrices[f.key] || 0), 0);

    setModalError('');
    setEditingId(null);
    setForm({
      ...EMPTY_FORM,
      sortOrder: plans.length + 1,
      features: defaultFeatures,
      featurePrices: defaultPrices,
      allowedIntegrations: [],
      integrationPrices: defaultIntPrices,
      priceMonthly: calcMonthly,
      priceYearly: calcMonthly * 10,
    });
    setModalOpen(true);
  };

  const openEdit = (plan) => {
    const mergedPrices = {};
    const mergedFeatures = {};
    catalogue.forEach((f) => {
      const hasExplicit =
        plan.features && Object.prototype.hasOwnProperty.call(plan.features, f.key);
      mergedFeatures[f.key] = hasExplicit ? Boolean(plan.features[f.key]) : Boolean(f.core);
      mergedPrices[f.key] =
        plan.featurePrices?.[f.key] !== undefined
          ? Number(plan.featurePrices[f.key])
          : defaultPriceIn(f, plan.currency || 'INR');
    });
    const mergedIntPrices = {};
    integrationCatalogue.forEach((integ) => {
      mergedIntPrices[integ.key] =
        plan.integrationPrices?.[integ.key] !== undefined
          ? Number(plan.integrationPrices[integ.key])
          : defaultIntegrationPriceIn(integ, plan.currency || 'INR');
    });
    setModalError('');
    setEditingId(plan.id);
    setForm({
      code: plan.code || '',
      name: plan.name || '',
      description: plan.description || '',
      priceMonthly: Number(plan.priceMonthly || 0),
      priceYearly: Number(plan.priceYearly || 0),
      currency: plan.currency || 'INR',
      maxUsers: Number(plan.maxUsers ?? 5),
      pricePerExtraUser: Number(plan.pricePerExtraUser ?? 0),
      maxLeads: Number(plan.maxLeads ?? 1000),
      maxStorageMb: Number(plan.maxStorageMb ?? 1024),
      isActive: plan.isActive !== false,
      sortOrder: Number(plan.sortOrder || 0),
      features: mergedFeatures,
      featurePrices: mergedPrices,
      allowedIntegrations: Array.isArray(plan.allowedIntegrations) ? plan.allowedIntegrations : [],
      integrationPrices: mergedIntPrices,
    });
    setModalOpen(true);
  };

  const computePlanPrices = (
    featuresMap,
    pricesMap,
    currencyCode = form.currency,
    integrationsList = form.allowedIntegrations,
    intPricesMap = form.integrationPrices
  ) => {
    const featureMonthly = catalogue.reduce((sum, f) => {
      if (!featuresMap[f.key]) return sum;
      return sum + Number(pricesMap[f.key] ?? f.defaultPrice ?? 0);
    }, 0);
    const list = Array.isArray(integrationsList) ? integrationsList : [];
    const allowAll = list.includes('*');
    const integrationMonthly = integrationCatalogue.reduce((sum, integ) => {
      if (!allowAll && !list.includes(integ.key)) return sum;
      return sum + Number(intPricesMap?.[integ.key] ?? integ.defaultPrice ?? 0);
    }, 0);
    const monthly = featureMonthly + integrationMonthly;
    return {
      priceMonthly: roundPlanAmount(monthly, currencyCode),
      priceYearly: roundPlanAmount(monthly * 10, currencyCode),
    };
  };

  const toggleFeature = (key) => {
    setForm((prev) => {
      const nextFeatures = { ...prev.features, [key]: !prev.features[key] };
      const { priceMonthly, priceYearly } = computePlanPrices(
        nextFeatures,
        prev.featurePrices,
        prev.currency,
        prev.allowedIntegrations,
        prev.integrationPrices
      );
      return {
        ...prev,
        features: nextFeatures,
        priceMonthly,
        priceYearly,
      };
    });
  };

  const setAllFeatures = (enabled) => {
    setForm((prev) => {
      const next = {};
      catalogue.forEach((f) => {
        next[f.key] = enabled;
      });
      const { priceMonthly, priceYearly } = computePlanPrices(
        next,
        prev.featurePrices,
        prev.currency,
        prev.allowedIntegrations,
        prev.integrationPrices
      );
      return { ...prev, features: next, priceMonthly, priceYearly };
    });
  };

  const updateFeaturePrice = (key, val) => {
    setForm((prev) => {
      const nextPrices = { ...prev.featurePrices, [key]: roundPlanAmount(val, prev.currency) };
      const { priceMonthly, priceYearly } = computePlanPrices(
        prev.features,
        nextPrices,
        prev.currency,
        prev.allowedIntegrations,
        prev.integrationPrices
      );
      return {
        ...prev,
        featurePrices: nextPrices,
        priceMonthly,
        priceYearly,
      };
    });
  };

  const setAllowedIntegrationsWithPrice = (nextList) => {
    setForm((prev) => {
      const { priceMonthly, priceYearly } = computePlanPrices(
        prev.features,
        prev.featurePrices,
        prev.currency,
        nextList,
        prev.integrationPrices
      );
      return {
        ...prev,
        allowedIntegrations: nextList,
        priceMonthly,
        priceYearly,
      };
    });
  };

  const toggleIntegration = (key) => {
    setForm((prev) => {
      const list = prev.allowedIntegrations || [];
      let nextList;
      if (list.includes('*')) {
        nextList = integrationCatalogue.map((i) => i.key).filter((k) => k !== key);
      } else if (list.includes(key)) {
        nextList = list.filter((k) => k !== key);
      } else {
        nextList = [...list, key];
      }
      const { priceMonthly, priceYearly } = computePlanPrices(
        prev.features,
        prev.featurePrices,
        prev.currency,
        nextList,
        prev.integrationPrices
      );
      return {
        ...prev,
        allowedIntegrations: nextList,
        priceMonthly,
        priceYearly,
      };
    });
  };

  const updateIntegrationPrice = (key, val) => {
    setForm((prev) => {
      const nextIntPrices = {
        ...prev.integrationPrices,
        [key]: roundPlanAmount(val, prev.currency),
      };
      const { priceMonthly, priceYearly } = computePlanPrices(
        prev.features,
        prev.featurePrices,
        prev.currency,
        prev.allowedIntegrations,
        nextIntPrices
      );
      return {
        ...prev,
        integrationPrices: nextIntPrices,
        priceMonthly,
        priceYearly,
      };
    });
  };

  const calculatePriceFromFeatures = () => {
    setForm((prev) => {
      const { priceMonthly, priceYearly } = computePlanPrices(
        prev.features,
        prev.featurePrices,
        prev.currency,
        prev.allowedIntegrations,
        prev.integrationPrices
      );
      return {
        ...prev,
        priceMonthly,
        priceYearly,
      };
    });
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setModalError('');
    const monthly = Number(form.priceMonthly || 0);
    const yearly = Number(form.priceYearly || 0);
    if (monthly < 0 || yearly < 0) {
      setModalError('Monthly and yearly prices cannot be negative.');
      return;
    }
    if (monthly === 0 && yearly === 0) {
      setModalError('Free plans are not allowed. Enter a non-zero monthly or yearly price.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const normalizedCurrency = normalizeCurrencyCode(form.currency);
      const payload = {
        ...form,
        priceMonthly: roundPlanAmount(monthly, normalizedCurrency),
        priceYearly: roundPlanAmount(yearly, normalizedCurrency),
        pricePerExtraUser: roundPlanAmount(form.pricePerExtraUser, normalizedCurrency),
        code: (form.code || form.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
      };
      if (editingId) {
        await superadminService.updatePlan(editingId, payload);
      } else {
        await superadminService.createPlan(payload);
      }
      setModalOpen(false);
      await loadPlans();
    } catch (err) {
      const fieldErrors = err?.payload?.field_errors;
      const firstFieldErr =
        fieldErrors &&
        Object.values(fieldErrors).flat().find((msg) => typeof msg === 'string' && msg.trim());
      setModalError(firstFieldErr || err?.message || 'Failed to save plan.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (plan) => {
    const ok = await confirm({
      title: 'Delete plan?',
      message: `Delete or deactivate plan "${plan.name}"? Tenants already on this plan keep their current subscription.`,
      confirmLabel: 'Delete Plan',
      danger: true,
    });
    if (!ok) return;
    try {
      await superadminService.deletePlan(plan.id);
      await loadPlans();
    } catch (err) {
      setError(err?.message || 'Failed to delete plan.');
    }
  };

  const groupedCatalogue = catalogue.reduce((acc, item) => {
    const cat = item.category || 'Other';
    if (!acc[cat]) acc[cat] = [];
    acc[cat].push(item);
    return acc;
  }, {});

  return (
    <div className="space-y-5">
      <PageHeader
        title="Subscription Plans & Feature Pricing"
        subtitle="Configure CRM packages, toggle modules per tier, and set feature-based pricing."
        breadcrumb={[
          { label: 'SuperAdmin', path: '/superadmin/dashboard' },
          { label: 'Subscription Plans', isCurrent: true },
        ]}
        actions={
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-1.5 bg-primary hover:bg-primary-hover text-white text-xs font-semibold px-4 py-2 rounded-[var(--btn-radius)] cursor-pointer"
          >
            <Plus size={15} />
            New Subscription Plan
          </button>
        }
      />

      {error && (
        <div className="bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-danger-text px-4 py-3 rounded-xl text-sm">
          {error}
        </div>
      )}

      {loading ? (
        <div className="bg-card border border-border rounded-2xl p-10 text-center text-sm text-muted">
          Loading subscription plans...
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {plans.map((plan) => {
            const enabledFeatures = catalogue.filter((f) => Boolean(plan.features?.[f.key]));
            const enabledCount = enabledFeatures.length;
            const planAllowedIntegrations = Array.isArray(plan.allowedIntegrations)
              ? plan.allowedIntegrations
              : [];
            const enabledIntegrations = planAllowedIntegrations.includes('*')
              ? integrationCatalogue
              : integrationCatalogue.filter((integ) =>
                  planAllowedIntegrations.includes(integ.key)
                );
            const planCurrency = normalizeCurrencyCode(plan.currency || 'INR');
            return (
              <div
                key={plan.id}
                className={`bg-card rounded-2xl border p-6 shadow-card flex flex-col justify-between transition-all ${
                  plan.isActive
                    ? 'border-border hover:border-primary/40'
                    : 'border-border opacity-70'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-lg font-extrabold text-text">{plan.name}</h3>
                        <span className="text-[11px] font-bold uppercase px-2 py-0.5 rounded-full bg-soft text-primary-text">
                          {plan.code}
                        </span>
                        {!plan.isActive && (
                          <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-soft text-muted">
                            Inactive
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-muted mt-1">{plan.description}</p>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEdit(plan)}
                        className="p-2 rounded-lg text-muted hover:text-primary-text hover:bg-soft cursor-pointer"
                        title="Edit Plan & Features"
                      >
                        <Edit3 size={15} />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(plan)}
                        className="p-2 rounded-lg text-muted hover:text-danger-text hover:bg-rose-500/10 cursor-pointer"
                        title="Delete Plan"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>

                  <div className="mt-5 pb-4 border-b border-border-subtle flex items-baseline gap-2">
                    <span className="text-3xl font-black text-text">
                      {formatMoney(plan.priceMonthly, planCurrency, normalizeCurrencyCode(planCurrency) === 'USD' ? { maxDecimals: 0 } : undefined)}
                    </span>
                    <span className="text-xs text-muted font-medium">/ month</span>
                    <span className="ml-auto text-xs font-semibold text-primary-text bg-soft px-2.5 py-1 rounded-full">
                      {formatMoney(plan.priceYearly, planCurrency, normalizeCurrencyCode(planCurrency) === 'USD' ? { maxDecimals: 0 } : undefined)} / yr
                    </span>
                  </div>

                  {/* Quotas */}
                  <div className="grid grid-cols-3 gap-2 my-4">
                    <div className="bg-soft rounded-xl p-2.5 text-center">
                      <Users size={14} className="text-primary mx-auto mb-1" />
                      <div className="text-xs font-bold text-text">
                        {plan.maxUsers === 0 ? 'Unlimited' : plan.maxUsers}
                      </div>
                      <div className="text-[10px] text-muted">
                        Users
                        {plan.maxUsers > 0 && Number(plan.pricePerExtraUser || 0) > 0
                          ? ` (+${formatMoney(plan.pricePerExtraUser, planCurrency, normalizeCurrencyCode(planCurrency) === 'USD' ? { maxDecimals: 0 } : undefined)}/extra)`
                          : ''}
                      </div>
                    </div>
                    <div className="bg-soft rounded-xl p-2.5 text-center">
                      <Layers size={14} className="text-primary mx-auto mb-1" />
                      <div className="text-xs font-bold text-text">
                        {plan.maxLeads === 0 ? 'Unlimited' : plan.maxLeads.toLocaleString()}
                      </div>
                      <div className="text-[10px] text-muted">Leads</div>
                    </div>
                    <div className="bg-soft rounded-xl p-2.5 text-center">
                      <Database size={14} className="text-primary mx-auto mb-1" />
                      <div className="text-xs font-bold text-text">
                        {plan.maxStorageMb === 0
                          ? 'Unlimited'
                          : `${Math.round(plan.maxStorageMb / 1024)} GB`}
                      </div>
                      <div className="text-[10px] text-muted">Storage</div>
                    </div>
                  </div>

                  {/* Enabled Modules Only */}
                  <div className="space-y-1.5 mt-3">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-muted">
                      Selected Modules ({enabledCount})
                    </div>
                    <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                      {enabledFeatures.length === 0 ? (
                        <div className="text-xs text-muted py-2 px-2 rounded-lg bg-card-alt">
                          No modules selected for this plan.
                        </div>
                      ) : (
                        enabledFeatures.map((f) => {
                          const modPrice =
                            plan.featurePrices?.[f.key] !== undefined && plan.featurePrices?.[f.key] !== null
                              ? Number(plan.featurePrices[f.key])
                              : defaultPriceIn(f, planCurrency);
                          return (
                            <div
                              key={f.key}
                              className="flex items-center justify-between gap-2 text-xs py-1 px-2 rounded-lg text-text bg-emerald-500/5"
                            >
                              <span className="flex items-center gap-2 truncate">
                                <Check size={13} className="text-success shrink-0" />
                                <span className="truncate">{f.label}</span>
                              </span>
                              <span className="text-[11px] font-semibold text-muted shrink-0">
                                {formatMoney(modPrice, planCurrency, normalizeCurrencyCode(planCurrency) === 'USD' ? { maxDecimals: 0 } : undefined)}
                              </span>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>

                  {/* Enabled Integrations */}
                  {enabledIntegrations.length > 0 && (
                    <div className="space-y-1.5 mt-3">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-muted">
                        Included Integrations ({planAllowedIntegrations.includes('*') ? 'All' : enabledIntegrations.length})
                      </div>
                      <div className="max-h-32 overflow-y-auto space-y-1 pr-1">
                        {enabledIntegrations.map((integ) => {
                          const integPrice =
                            plan.integrationPrices?.[integ.key] !== undefined &&
                            plan.integrationPrices?.[integ.key] !== null
                              ? Number(plan.integrationPrices[integ.key])
                              : defaultIntegrationPriceIn(integ, planCurrency);
                          return (
                            <div
                              key={integ.key}
                              className="flex items-center justify-between gap-2 text-xs py-1 px-2 rounded-lg text-text bg-emerald-500/5"
                            >
                              <span className="flex items-center gap-2 truncate">
                                <Check size={13} className="text-success shrink-0" />
                                <span className="truncate">{integ.label}</span>
                              </span>
                              <span className="text-[11px] font-semibold text-muted shrink-0">
                                {formatMoney(integPrice, planCurrency, normalizeCurrencyCode(planCurrency) === 'USD' ? { maxDecimals: 0 } : undefined)}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                <div className="mt-5 pt-3 border-t border-border-subtle flex items-center justify-between text-xs text-muted">
                  <span>
                    <strong className="text-text">{plan.tenantCount || 0}</strong> active {(plan.tenantCount || 0) === 1 ? 'tenant' : 'tenants'}
                  </span>
                  <button
                    type="button"
                    onClick={() => openEdit(plan)}
                    className="text-primary-text font-semibold hover:underline cursor-pointer"
                  >
                    Configure Features →
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create / Edit Plan Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl shadow-modal w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between bg-table-head">
              <div className="flex items-center gap-2.5">
                <Sparkles size={18} className="text-primary" />
                <h2 className="text-base font-extrabold text-text">
                  {editingId ? `Edit Plan: ${form.name}` : 'Create Subscription Plan'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-2 rounded-xl hover:bg-soft text-muted cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSave} className="flex-1 overflow-y-auto p-6 space-y-6">
              {modalError && (
                <div className="p-3 rounded-xl bg-danger-bg border border-danger-border text-danger-text text-xs font-semibold">
                  {modalError}
                </div>
              )}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-bold text-text-secondary mb-1">
                    Plan Name *
                  </label>
                  <input
                    required
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="e.g. Growth"
                    className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-text-secondary mb-1">
                    Plan Code
                  </label>
                  <input
                    value={form.code}
                    onChange={(e) => setForm({ ...form, code: e.target.value })}
                    placeholder="auto-generated if blank"
                    className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-text-secondary mb-1">
                    Currency
                  </label>
                  <select
                    value={form.currency}
                    onChange={(e) => changeFormCurrency(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
                  >
                    <option value="INR">INR (₹)</option>
                    <option value="USD">USD ($)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-text-secondary mb-1">
                  Description
                </label>
                <input
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  placeholder="Short summary for customers"
                  className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
                />
              </div>

              <div className="grid grid-cols-2 md:grid-cols-6 gap-3 bg-soft p-4 rounded-2xl border border-border">
                <div>
                  <label className="block text-[11px] font-bold text-text-secondary mb-1">
                    Monthly Price ({currencySymbol})
                  </label>
                  <input
                    type="number"
                    min="0"
                    step={normalizeCurrencyCode(form.currency) === 'USD' || normalizeCurrencyCode(form.currency) === 'INR' ? '1' : '0.01'}
                    value={form.priceMonthly}
                    onChange={(e) => setForm({ ...form, priceMonthly: roundPlanAmount(e.target.value, form.currency) })}
                    className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-text-secondary mb-1">
                    Yearly Price ({currencySymbol})
                  </label>
                  <input
                    type="number"
                    min="0"
                    step={normalizeCurrencyCode(form.currency) === 'USD' || normalizeCurrencyCode(form.currency) === 'INR' ? '1' : '0.01'}
                    value={form.priceYearly}
                    onChange={(e) => setForm({ ...form, priceYearly: roundPlanAmount(e.target.value, form.currency) })}
                    className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-text-secondary mb-1">
                    Max Users (0=∞)
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={form.maxUsers}
                    onChange={(e) => setForm({ ...form, maxUsers: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-text-secondary mb-1">
                    Extra Staff ({currencySymbol}/mo)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step={normalizeCurrencyCode(form.currency) === 'USD' || normalizeCurrencyCode(form.currency) === 'INR' ? '1' : '0.01'}
                    disabled={Number(form.maxUsers) === 0}
                    value={Number(form.maxUsers) === 0 ? 0 : form.pricePerExtraUser}
                    onChange={(e) =>
                      setForm({ ...form, pricePerExtraUser: roundPlanAmount(e.target.value, form.currency) })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm disabled:opacity-50"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-text-secondary mb-1">
                    Max Leads (0=∞)
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={form.maxLeads}
                    onChange={(e) => setForm({ ...form, maxLeads: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-text-secondary mb-1">
                    Storage MB (0=∞)
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={form.maxStorageMb}
                    onChange={(e) => setForm({ ...form, maxStorageMb: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                  />
                </div>
              </div>

              {/* Feature-Based Pricing Builder */}
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-extrabold text-text">
                      Feature Selection &amp; Per-Feature Pricing
                    </h3>
                    <p className="text-xs text-muted">
                      Toggle which CRM modules are included and set individual feature values.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setAllFeatures(true)}
                      className="text-xs font-semibold text-primary-text bg-soft hover:bg-primary/15 border border-border px-2.5 py-2 rounded-xl cursor-pointer"
                    >
                      Select All
                    </button>
                    <button
                      type="button"
                      onClick={() => setAllFeatures(false)}
                      className="text-xs font-semibold text-muted bg-soft hover:bg-card-alt border border-border px-2.5 py-2 rounded-xl cursor-pointer"
                    >
                      Deselect All
                    </button>
                    <button
                      type="button"
                      onClick={calculatePriceFromFeatures}
                      className="inline-flex items-center gap-1.5 text-xs font-bold text-primary-text bg-soft hover:bg-primary/15 border border-primary/20 px-3 py-2 rounded-xl cursor-pointer"
                    >
                      <Calculator size={14} />
                      Auto-Calculate Price (Features &amp; Integrations)
                    </button>
                  </div>
                </div>

                <div className="space-y-4">
                  {Object.entries(groupedCatalogue).map(([category, items]) => (
                    <div key={category} className="border border-border rounded-2xl p-4">
                      <div className="text-xs font-bold uppercase tracking-wider text-primary-text mb-3">
                        {category}
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                        {items.map((f) => {
                          const enabled = Boolean(form.features[f.key]);
                          return (
                            <div
                              key={f.key}
                              className={`flex items-center justify-between gap-3 p-2.5 rounded-xl border transition-colors ${
                                enabled
                                  ? 'bg-soft border-primary/30'
                                  : 'bg-card-alt border-border-subtle'
                              }`}
                            >
                              <label className="flex items-start gap-2.5 cursor-pointer flex-1 min-w-0">
                                <input
                                  type="checkbox"
                                  checked={enabled}
                                  onChange={() => toggleFeature(f.key)}
                                  className="mt-1 accent-[var(--primary)] rounded"
                                />
                                <div className="min-w-0">
                                  <div className="text-xs font-bold text-text truncate">
                                    {f.label}
                                  </div>
                                  <div className="text-[11px] text-muted truncate">
                                    {f.description}
                                  </div>
                                </div>
                              </label>
                              <div className="flex items-center gap-1 shrink-0">
                                <span className="text-[11px] text-muted">{currencySymbol}</span>
                                <input
                                  type="number"
                                  min="0"
                                  step={normalizeCurrencyCode(form.currency) === 'USD' || normalizeCurrencyCode(form.currency) === 'INR' ? '1' : '0.01'}
                                  value={form.featurePrices[f.key] ?? defaultPriceIn(f, form.currency)}
                                  onChange={(e) => updateFeaturePrice(f.key, e.target.value)}
                                  className="w-16 px-2 py-1 text-xs font-semibold rounded-lg border border-border bg-card text-text text-right"
                                  title="Monthly feature price"
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Allowed Lead Integrations & Pricing */}
              <div className="border border-border rounded-2xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold uppercase tracking-wider text-primary-text">
                      Included Lead Integrations &amp; Pricing
                    </div>
                    <div className="text-[11px] text-muted">
                      Select integrations and set individual monthly prices. Selected integration prices are automatically added to the plan price.
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setAllowedIntegrationsWithPrice(['meta', 'facebook_lead'])}
                      className="px-2 py-1 rounded-lg border border-border bg-soft text-[11px] font-semibold text-text hover:bg-card-hover cursor-pointer"
                    >
                      Meta Ads Only
                    </button>
                    <button
                      type="button"
                      onClick={() => setAllowedIntegrationsWithPrice(['*'])}
                      className="px-2 py-1 rounded-lg border border-border bg-soft text-[11px] font-semibold text-text hover:bg-card-hover cursor-pointer"
                    >
                      All
                    </button>
                    <button
                      type="button"
                      onClick={() => setAllowedIntegrationsWithPrice([])}
                      className="px-2 py-1 rounded-lg border border-border bg-card text-[11px] font-semibold text-muted hover:bg-soft cursor-pointer"
                    >
                      None / Feature-based
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {integrationCatalogue.map((integ) => {
                    const list = form.allowedIntegrations || [];
                    const selected = list.includes('*') || list.includes(integ.key);
                    return (
                      <div
                        key={integ.key}
                        className={`flex items-center justify-between gap-3 p-2.5 rounded-xl border transition-colors ${
                          selected
                            ? 'bg-soft border-primary/30'
                            : 'bg-card-alt border-border-subtle'
                        }`}
                      >
                        <label className="flex items-start gap-2.5 cursor-pointer flex-1 min-w-0">
                          <input
                            type="checkbox"
                            checked={selected}
                            onChange={() => toggleIntegration(integ.key)}
                            className="mt-1 accent-[var(--primary)] rounded"
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-text truncate">
                              {integ.label}
                            </div>
                            <div className="text-[11px] text-muted truncate">
                              {integ.description}
                            </div>
                          </div>
                        </label>
                        <div className="flex items-center gap-1 shrink-0">
                          <span className="text-[11px] text-muted">{currencySymbol}</span>
                          <input
                            type="number"
                            min="0"
                            step={normalizeCurrencyCode(form.currency) === 'USD' || normalizeCurrencyCode(form.currency) === 'INR' ? '1' : '0.01'}
                            value={
                              form.integrationPrices?.[integ.key] ??
                              defaultIntegrationPriceIn(integ, form.currency)
                            }
                            onChange={(e) => updateIntegrationPrice(integ.key, e.target.value)}
                            className="w-16 px-2 py-1 text-xs font-semibold rounded-lg border border-border bg-card text-text text-right"
                            title="Monthly integration price"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-between pt-4 border-t border-border-subtle">
                <label className="flex items-center gap-2 text-xs font-semibold text-text-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.isActive}
                    onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
                    className="accent-[var(--primary)]"
                  />
                  Plan is active and available for new tenants
                </label>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setModalOpen(false)}
                    className="px-4 py-2 rounded-[var(--btn-radius)] text-sm font-semibold text-muted hover:bg-soft cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-5 py-2 rounded-[var(--btn-radius)] text-sm font-semibold bg-primary hover:bg-primary-hover text-white disabled:opacity-60 cursor-pointer"
                  >
                    {saving ? 'Saving...' : editingId ? 'Save Changes' : 'Create Plan'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
      {confirmDialog}
    </div>
  );
}
