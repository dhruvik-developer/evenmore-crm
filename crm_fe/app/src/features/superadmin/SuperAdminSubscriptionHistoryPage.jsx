import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Calendar,
  Clock,
  Eye,
  History,
  RefreshCw,
  Search,
  User,
  X,
} from 'lucide-react';
import superadminService from '../../services/superadminService';
import { PageHeader } from '../../components/ui/PageHeader';
import { Pagination } from '../../components/ui/Pagination';
import { formatDisplayDate } from '../../utils/dateUtils';

const EVENT_BADGE_STYLES = {
  subscribed: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/25',
  renewed: 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/25',
  upgraded: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/25',
  downgraded: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/25',
  plan_changed: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/25',
  suspended: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/25',
  activated: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/25',
  cancelled: 'bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/25',
  expired: 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/25',
  extra_time_granted: 'bg-teal-500/15 text-teal-700 dark:text-teal-300 border-teal-500/25',
  extra_time_cleared: 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/25',
  extra_seat_added: 'bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/25',
  integrations_updated: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/25',
  renewal_rejected: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/25',
};

function formatPrice(amount, currency = 'INR') {
  if (amount === null || amount === undefined || Number.isNaN(Number(amount))) return '—';
  const symbol = currency === 'USD' ? '$' : currency === 'EUR' ? '€' : '₹';
  return `${symbol}${Number(amount).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

function formatDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${formatDisplayDate(iso)} ${d.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
  })}`;
}

export default function SuperAdminSubscriptionHistoryPage() {
  const [rows, setRows] = useState([]);
  const [count, setCount] = useState(0);
  const [summary, setSummary] = useState({
    total: 0,
    subscribed: 0,
    renewed: 0,
    planChanges: 0,
    statusChanges: 0,
  });
  const [eventTypes, setEventTypes] = useState([]);
  const [tenants, setTenants] = useState([]);
  const [plans, setPlans] = useState([]);

  const [search, setSearch] = useState('');
  const [clientId, setClientId] = useState('');
  const [planId, setPlanId] = useState('');
  const [eventType, setEventType] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedRow, setSelectedRow] = useState(null);

  const reqSeqRef = useRef(0);
  const searchTimerRef = useRef(null);

  const load = async (overrides = {}) => {
    const seq = ++reqSeqRef.current;
    const params = {
      page: overrides.page ?? page,
      page_size: overrides.pageSize ?? pageSize,
    };
    const s = (overrides.search ?? search).trim();
    const cid = overrides.clientId ?? clientId;
    const pid = overrides.planId ?? planId;
    const et = overrides.eventType ?? eventType;
    const df = overrides.dateFrom ?? dateFrom;
    const dt = overrides.dateTo ?? dateTo;
    if (s) params.search = s;
    if (cid) params.client_id = cid;
    if (pid) params.plan_id = pid;
    if (et) params.event_type = et;
    if (df) params.date_from = df;
    if (dt) params.date_to = dt;

    setLoading(true);
    setError('');
    try {
      const res = await superadminService.listSubscriptionHistory(params);
      if (seq !== reqSeqRef.current) return;
      setRows(res?.results || []);
      setCount(Number(res?.count || 0));
      setSummary(
        res?.summary || { total: 0, subscribed: 0, renewed: 0, planChanges: 0, statusChanges: 0 }
      );
      if (Array.isArray(res?.eventTypes)) setEventTypes(res.eventTypes);
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setError(err?.message || 'Failed to load subscription history.');
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    load();
    Promise.allSettled([
      superadminService.listTenants({ page_size: 200 }),
      superadminService.listPlans(),
    ]).then(([tenantsRes, plansRes]) => {
      if (tenantsRes.status === 'fulfilled') {
        const list = tenantsRes.value?.results || tenantsRes.value || [];
        setTenants(Array.isArray(list) ? list : []);
      }
      if (plansRes.status === 'fulfilled') {
        const list = plansRes.value?.results || plansRes.value || [];
        setPlans(Array.isArray(list) ? list : []);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSearchChange = (value) => {
    setSearch(value);
    setPage(1);
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchTimerRef.current = setTimeout(() => {
      load({ search: value, page: 1 });
    }, 300);
  };

  const handleFilterChange = (key, value) => {
    const next = { page: 1, [key]: value };
    if (key === 'clientId') setClientId(value);
    if (key === 'planId') setPlanId(value);
    if (key === 'eventType') setEventType(value);
    if (key === 'dateFrom') setDateFrom(value);
    if (key === 'dateTo') setDateTo(value);
    setPage(1);
    load(next);
  };

  const handleResetFilters = () => {
    setSearch('');
    setClientId('');
    setPlanId('');
    setEventType('');
    setDateFrom('');
    setDateTo('');
    setPage(1);
    load({
      search: '',
      clientId: '',
      planId: '',
      eventType: '',
      dateFrom: '',
      dateTo: '',
      page: 1,
    });
  };

  const hasFilters = Boolean(search || clientId || planId || eventType || dateFrom || dateTo);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Subscription History"
        subtitle="Audit log of who subscribed to which plan, when, and every upgrade, renewal, status, or add-on change."
        breadcrumb={[
          { label: 'SuperAdmin', path: '/superadmin/dashboard' },
          { label: 'Subscription History', isCurrent: true },
        ]}
        actions={
          <button
            type="button"
            onClick={() => load()}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-border bg-card hover:bg-soft text-xs font-semibold text-text transition-colors cursor-pointer"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            Refresh
          </button>
        }
      />

      {/* Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        {[
          { label: 'Total Events', value: summary.total },
          { label: 'New Subscriptions', value: summary.subscribed },
          { label: 'Renewals', value: summary.renewed },
          { label: 'Plan Changes', value: summary.planChanges },
          { label: 'Status Changes', value: summary.statusChanges },
        ].map((card) => (
          <div
            key={card.label}
            className="bg-card rounded-2xl border border-border p-4 shadow-card"
          >
            <div className="text-[11px] font-semibold text-muted uppercase tracking-wide">
              {card.label}
            </div>
            <div className="text-2xl font-bold text-text mt-1">{card.value}</div>
          </div>
        ))}
      </div>

      {/* Filters */}
      <div className="bg-card rounded-2xl border border-border p-4 shadow-card space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-6 gap-3">
          <div className="lg:col-span-2 relative">
            <Search
              size={15}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-muted pointer-events-none"
            />
            <input
              type="text"
              value={search}
              onChange={(e) => handleSearchChange(e.target.value)}
              placeholder="Search tenant, plan, actor, or notes..."
              className="w-full pl-9 pr-3 py-2 rounded-xl border border-border bg-soft text-xs text-text placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
          </div>

          <select
            value={clientId}
            onChange={(e) => handleFilterChange('clientId', e.target.value)}
            className="w-full px-3 py-2 rounded-xl border border-border bg-soft text-xs text-text focus:outline-none focus:ring-2 focus:ring-primary/30"
          >
            <option value="">All Tenants</option>
            {tenants.map((t) => (
              <option key={t.id} value={t.id}>
                {t.slug ? `${t.name} (${t.slug})` : t.name}
              </option>
            ))}
          </select>

          <select
            value={planId}
            onChange={(e) => handleFilterChange('planId', e.target.value)}
            className="w-full px-3 py-2 rounded-xl border border-border bg-soft text-xs text-text focus:outline-none focus:ring-2 focus:ring-primary/30"
          >
            <option value="">All Plans</option>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          <select
            value={eventType}
            onChange={(e) => handleFilterChange('eventType', e.target.value)}
            className="w-full px-3 py-2 rounded-xl border border-border bg-soft text-xs text-text focus:outline-none focus:ring-2 focus:ring-primary/30"
          >
            <option value="">All Events</option>
            {eventTypes.map((et) => (
              <option key={et.value} value={et.value}>
                {et.label}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-2">
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => handleFilterChange('dateFrom', e.target.value)}
              title="From date"
              className="w-full px-2.5 py-2 rounded-xl border border-border bg-soft text-xs text-text focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
            <input
              type="date"
              value={dateTo}
              onChange={(e) => handleFilterChange('dateTo', e.target.value)}
              title="To date"
              className="w-full px-2.5 py-2 rounded-xl border border-border bg-soft text-xs text-text focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
          </div>
        </div>

        {hasFilters && (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={handleResetFilters}
              className="text-xs font-semibold text-primary hover:underline cursor-pointer"
            >
              Clear all filters
            </button>
          </div>
        )}
      </div>

      {/* Table */}
      <div className="bg-card rounded-2xl border border-border shadow-card overflow-hidden">
        {error && (
          <div className="px-5 py-3 bg-rose-500/10 border-b border-rose-500/20 text-xs font-medium text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-soft border-b border-border text-[11px] font-bold uppercase tracking-wide text-muted">
                <th className="px-4 py-3">Date &amp; Time</th>
                <th className="px-4 py-3">Tenant</th>
                <th className="px-4 py-3">Event</th>
                <th className="px-4 py-3">Plan</th>
                <th className="px-4 py-3">Cycle / Price</th>
                <th className="px-4 py-3">Period</th>
                <th className="px-4 py-3">Changed By</th>
                <th className="px-4 py-3 text-right">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {loading ? (
                <tr>
                  <td colSpan={8} className="px-4 py-12 text-center text-muted">
                    Loading subscription history...
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-12 text-center">
                    <History size={28} className="mx-auto text-muted/50 mb-2" />
                    <div className="text-sm font-semibold text-text">
                      No subscription history found
                    </div>
                    <div className="text-xs text-muted mt-1">
                      {hasFilters
                        ? 'Try adjusting your filters.'
                        : 'New subscriptions, renewals, plan changes, and status updates will appear here automatically.'}
                    </div>
                  </td>
                </tr>
              ) : (
                rows.map((row) => {
                  const badgeClass =
                    EVENT_BADGE_STYLES[row.eventType] ||
                    'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/25';
                  const planChanged =
                    row.previousPlanName &&
                    row.planName &&
                    row.previousPlanName !== row.planName;

                  return (
                    <tr
                      key={row.id}
                      className="hover:bg-card-hover transition-colors"
                    >
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="font-medium text-text flex items-center gap-1.5">
                          <Clock size={12} className="text-muted" />
                          {formatDateTime(row.createdAt)}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-bold text-text">{row.clientName || '—'}</div>
                        <div className="text-[11px] text-muted">{row.clientSlug || ''}</div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${badgeClass}`}
                        >
                          {row.eventLabel || row.eventType}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        {planChanged ? (
                          <div className="inline-flex items-center gap-1.5 flex-wrap">
                            <span className="text-muted">{row.previousPlanName}</span>
                            <ArrowRight size={12} className="text-muted shrink-0" />
                            <span className="font-bold text-text">{row.planName}</span>
                          </div>
                        ) : (
                          <span className="font-bold text-text">
                            {row.planName || row.previousPlanName || '—'}
                          </span>
                        )}
                        {row.status && (
                          <div className="text-[11px] text-muted capitalize mt-0.5">
                            Status: {row.status}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="font-semibold text-text">
                          {formatPrice(row.price, row.currency)}
                        </div>
                        <div className="text-[11px] text-muted capitalize">
                          {row.billingCycle || '—'}
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {row.periodStart || row.periodEnd ? (
                          <div className="text-text flex items-center gap-1">
                            <Calendar size={12} className="text-muted shrink-0" />
                            <span>
                              {row.periodStart ? formatDisplayDate(row.periodStart) : '—'} –{' '}
                              {row.periodEnd ? formatDisplayDate(row.periodEnd) : '—'}
                            </span>
                          </div>
                        ) : (
                          <span className="text-muted">—</span>
                        )}
                        {row.extraTimeUntil && (
                          <div className="text-[11px] text-teal-600 dark:text-teal-400 mt-0.5">
                            Extra until {formatDisplayDate(row.extraTimeUntil)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-text flex items-center gap-1.5">
                          <User size={12} className="text-muted shrink-0" />
                          <span className="truncate max-w-[160px]">{row.actorName}</span>
                        </div>
                        {row.actorEmail && (
                          <div className="text-[11px] text-muted truncate max-w-[160px]">
                            {row.actorEmail}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setSelectedRow(row)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-border bg-soft hover:bg-card-hover text-[11px] font-semibold text-text cursor-pointer transition-colors"
                        >
                          <Eye size={13} />
                          View
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="border-t border-border px-4 py-3">
          <Pagination
            page={page}
            pageSize={pageSize}
            total={count}
            onPageChange={(nextPage) => {
              setPage(nextPage);
              load({ page: nextPage });
            }}
            onPageSizeChange={(nextSize) => {
              setPageSize(nextSize);
              setPage(1);
              load({ page: 1, pageSize: nextSize });
            }}
          />
        </div>
      </div>

      {/* Details Modal */}
      {selectedRow && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={() => setSelectedRow(null)}
        >
          <div
            className="bg-card border border-border rounded-2xl shadow-popover w-full max-w-2xl max-h-[85vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-border sticky top-0 bg-card z-10">
              <div>
                <h3 className="text-sm font-bold text-text">
                  Subscription Event Details
                </h3>
                <p className="text-xs text-muted mt-0.5">
                  {selectedRow.clientName} · {formatDateTime(selectedRow.createdAt)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRow(null)}
                className="p-1.5 rounded-lg text-muted hover:text-text hover:bg-soft cursor-pointer"
                aria-label="Close modal"
              >
                <X size={16} />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-3 rounded-xl bg-soft border border-border">
                  <div className="text-[11px] text-muted uppercase font-semibold">Event</div>
                  <div className="font-bold text-text mt-1">
                    {selectedRow.eventLabel || selectedRow.eventType}
                  </div>
                  <div className="text-[11px] text-muted mt-0.5">
                    Source: {selectedRow.source}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-soft border border-border">
                  <div className="text-[11px] text-muted uppercase font-semibold">Changed By</div>
                  <div className="font-bold text-text mt-1">{selectedRow.actorName}</div>
                  <div className="text-[11px] text-muted mt-0.5">
                    {selectedRow.actorEmail || 'System action'}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-soft border border-border">
                  <div className="text-[11px] text-muted uppercase font-semibold">Plan Change</div>
                  <div className="font-bold text-text mt-1">
                    {selectedRow.previousPlanName || 'None'} → {selectedRow.planName || 'None'}
                  </div>
                  <div className="text-[11px] text-muted mt-0.5 capitalize">
                    Status: {selectedRow.previousStatus || '—'} → {selectedRow.status || '—'}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-soft border border-border">
                  <div className="text-[11px] text-muted uppercase font-semibold">Billing</div>
                  <div className="font-bold text-text mt-1">
                    {formatPrice(selectedRow.price, selectedRow.currency)} ({selectedRow.billingCycle || '—'})
                  </div>
                  <div className="text-[11px] text-muted mt-0.5">
                    Extra Users: {selectedRow.extraUsers ?? 0}
                  </div>
                </div>
              </div>

              <div className="p-3 rounded-xl bg-soft border border-border">
                <div className="text-[11px] text-muted uppercase font-semibold">Period</div>
                <div className="text-text font-medium mt-1">
                  Start: {formatDateTime(selectedRow.periodStart)} &nbsp;·&nbsp; End:{' '}
                  {formatDateTime(selectedRow.periodEnd)}
                </div>
                {selectedRow.extraTimeUntil && (
                  <div className="text-teal-600 dark:text-teal-400 font-medium mt-1">
                    Extra grace time until: {formatDateTime(selectedRow.extraTimeUntil)}
                  </div>
                )}
              </div>

              {selectedRow.notes && (
                <div className="p-3 rounded-xl bg-soft border border-border">
                  <div className="text-[11px] text-muted uppercase font-semibold">Notes</div>
                  <div className="text-text mt-1 whitespace-pre-wrap">{selectedRow.notes}</div>
                </div>
              )}

              {selectedRow.allowedIntegrations?.length > 0 && (
                <div className="p-3 rounded-xl bg-soft border border-border">
                  <div className="text-[11px] text-muted uppercase font-semibold mb-1.5">
                    Allowed Integrations Snapshot
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {selectedRow.allowedIntegrations.map((key) => (
                      <span
                        key={key}
                        className="px-2 py-0.5 rounded-full bg-card border border-border text-[11px] font-medium text-text"
                      >
                        {key}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {selectedRow.extraFeatures &&
                Object.keys(selectedRow.extraFeatures).length > 0 && (
                  <div className="p-3 rounded-xl bg-soft border border-border">
                    <div className="text-[11px] text-muted uppercase font-semibold mb-1.5">
                      Extra Features Snapshot
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {Object.keys(selectedRow.extraFeatures).map((key) => (
                        <span
                          key={key}
                          className="px-2 py-0.5 rounded-full bg-card border border-border text-[11px] font-medium text-text"
                        >
                          {key}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
