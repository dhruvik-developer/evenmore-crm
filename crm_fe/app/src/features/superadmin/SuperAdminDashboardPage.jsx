import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatDisplayDate } from '../../utils/dateUtils';
import {
  Users,
  CheckCircle2,
  Clock,
  IndianRupee,
  UserPlus,
  AlertCircle,
  Ban,
  ShieldCheck,
  TrendingUp,
  RefreshCw,
  Plus,
} from 'lucide-react';
import superadminService from '../../services/superadminService';
import { PageHeader } from '../../components/ui/PageHeader';
import KpiCard from '../../components/ui/KpiCard';
import { Pagination } from '../../components/ui/Pagination';

function formatMoneyCompact(val) {
  const num = Number(val || 0);
  if (num >= 100000) return `₹${(num / 100000).toFixed(1)}L`;
  if (num >= 1000) return `₹${(num / 1000).toFixed(1)}k`;
  return `₹${num.toLocaleString('en-IN')}`;
}

export default function SuperAdminDashboardPage() {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [expiringPage, setExpiringPage] = useState(1);
  const [expiringPageSize, setExpiringPageSize] = useState(5);

  const loadDashboard = async (force = false) => {
    setLoading(true);
    setError('');
    try {
      const res = await superadminService.getDashboard(force ? { params: { _t: Date.now() } } : undefined);
      setData(res);
      setExpiringPage(1);
    } catch (err) {
      setError(err?.message || 'Failed to load SuperAdmin dashboard.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDashboard();
  }, []);

  const kpis = data?.kpis || {
    totalTenants: 0,
    activeSubscriptions: 0,
    activePercent: 0,
    trialing: 0,
    monthlyRevenue: 0,
    newThisMonth: 0,
    expiringSoon: 0,
    needAttention: 0,
    tenantAdmins: 0,
    plansAvailable: 0,
  };

  const expiringList = data?.expiringAndExpired || [];
  const totalExpiringPages = Math.max(1, Math.ceil(expiringList.length / expiringPageSize));
  const safeExpiringPage = Math.min(expiringPage, totalExpiringPages);
  const paginatedExpiringList = expiringList.slice(
    (safeExpiringPage - 1) * expiringPageSize,
    safeExpiringPage * expiringPageSize
  );
  const planDist = data?.planDistribution || [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Platform Overview"
        subtitle="Tenants, subscriptions, and platform-wide activity at a glance."
        breadcrumb={[{ label: 'SuperAdmin', path: '/superadmin/dashboard' }, { label: 'Dashboard', isCurrent: true }]}
        actions={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => loadDashboard(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-[var(--btn-radius)] border border-border bg-card hover:bg-card-hover text-xs font-semibold text-text cursor-pointer"
            >
              <RefreshCw size={14} />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => navigate('/superadmin/tenants')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-[var(--btn-radius)] bg-primary hover:bg-primary-hover text-white text-xs font-semibold cursor-pointer"
            >
              <Plus size={14} />
              Manage Tenants
            </button>
          </div>
        }
      />

      {error && (
        <div className="bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-danger-text px-4 py-3 rounded-xl text-sm flex items-center justify-between">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => loadDashboard(true)}
            className="inline-flex items-center gap-1.5 text-xs font-semibold bg-card px-3 py-1.5 rounded-lg border border-border cursor-pointer"
          >
            <RefreshCw size={13} /> Retry
          </button>
        </div>
      )}

      {/* 8 KPI Cards using the project's native KpiCard */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div onClick={() => navigate('/superadmin/tenants')} className="cursor-pointer">
          <KpiCard
            label="Total Tenants"
            value={kpis.totalTenants}
            icon={Users}
            tone="blue"
            loading={loading}
          >
            <span className="text-[11px] text-muted">All registered clients</span>
          </KpiCard>
        </div>

        <div onClick={() => navigate('/superadmin/tenants?status=Active')} className="cursor-pointer">
          <KpiCard
            label="Active Subscriptions"
            value={kpis.activeSubscriptions}
            icon={CheckCircle2}
            tone="emerald"
            loading={loading}
          >
            <span className="text-[11px] text-muted">{kpis.activePercent}% of total tenants</span>
          </KpiCard>
        </div>

        <KpiCard
          label="Trialing"
          value={kpis.trialing}
          icon={Clock}
          tone="sky"
          loading={loading}
        >
          <span className="text-[11px] text-muted">On free trial</span>
        </KpiCard>

        <div onClick={() => navigate('/superadmin/plans')} className="cursor-pointer">
          <KpiCard
            label="Monthly Recurring Revenue"
            value={formatMoneyCompact(kpis.monthlyRevenue)}
            icon={IndianRupee}
            tone="teal"
            loading={loading}
          >
            <span className="text-[11px] text-muted">From active plans</span>
          </KpiCard>
        </div>

        <KpiCard
          label="New This Month"
          value={kpis.newThisMonth}
          icon={UserPlus}
          tone="blue"
          loading={loading}
        >
          <span className="text-[11px] text-muted">Signups since the 1st</span>
        </KpiCard>

        <KpiCard
          label="Expiring Soon"
          value={kpis.expiringSoon}
          icon={AlertCircle}
          tone="amber"
          loading={loading}
        >
          <span className="text-[11px] text-muted">Within 30 days</span>
        </KpiCard>

        <div onClick={() => navigate('/superadmin/tenants?status=attention')} className="cursor-pointer">
          <KpiCard
            label="Need Attention"
            value={kpis.needAttention}
            icon={Ban}
            tone="rose"
            loading={loading}
          >
            <span className="text-[11px] text-muted">Expired / suspended / past due</span>
          </KpiCard>
        </div>

        <div onClick={() => navigate('/superadmin/users')} className="cursor-pointer">
          <KpiCard
            label="Tenant Admins"
            value={kpis.tenantAdmins}
            icon={ShieldCheck}
            tone="emerald"
            loading={loading}
          >
            <span className="text-[11px] text-muted">{kpis.plansAvailable} active {kpis.plansAvailable === 1 ? 'plan' : 'plans'}</span>
          </KpiCard>
        </div>
      </div>

      {/* Bottom 2-Column Section */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Expiring & Expired Subscriptions */}
        <div className="lg:col-span-7 bg-card rounded-2xl border border-border shadow-card p-5">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-amber-500/10 text-warning-text flex items-center justify-center">
                <AlertCircle size={18} />
              </div>
              <div>
                <h2 className="text-sm font-bold text-text">
                  Expiring &amp; Expired Subscriptions
                </h2>
                <p className="text-xs text-muted">
                  Plans ending in 30 days or already lapsed
                </p>
              </div>
            </div>
            {kpis.needAttention > 0 && (
              <span className="text-xs font-semibold text-warning-text bg-amber-500/10 border border-amber-500/20 px-3 py-1 rounded-full">
                {kpis.needAttention} need attention
              </span>
            )}
          </div>

          {expiringList.length === 0 ? (
            <div className="py-10 text-center text-sm text-muted">
              {loading
                ? 'Loading subscription status...'
                : 'All tenant subscriptions are healthy and active.'}
            </div>
          ) : (
            <>
              <div className="space-y-2.5">
                {paginatedExpiringList.map((item) => {
                  const isExpired = item.status !== 'expiring_soon';
                  const badgeText =
                    item.daysDelta < 0
                      ? `Expired ${Math.abs(item.daysDelta)}d ago`
                      : item.status === 'expiring_soon'
                        ? `Expires in ${item.daysDelta}d`
                        : item.status.replace('_', ' ');
                  const formattedDate = item.expiresAt
                    ? formatDisplayDate(item.expiresAt)
                    : '—';

                  return (
                    <div
                      key={item.id}
                      onClick={() => navigate('/superadmin/tenants')}
                      className={`flex items-center justify-between px-4 py-3 rounded-xl border cursor-pointer transition-colors ${
                        isExpired
                          ? 'bg-rose-500/5 border-rose-500/20 hover:bg-rose-500/10'
                          : 'bg-amber-500/5 border-amber-500/20 hover:bg-amber-500/10'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-9 h-9 rounded-full bg-soft text-primary-text font-bold text-sm flex items-center justify-center shrink-0">
                          {(item.name || 'T')[0].toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <div className="text-sm font-bold text-text truncate">
                            {item.name}
                          </div>
                          <div className="text-xs text-muted truncate">
                            {item.slug} • {item.planName}
                          </div>
                        </div>
                      </div>

                      <div className="text-right shrink-0 ml-3">
                        <span
                          className={`inline-block text-[11px] font-bold px-2.5 py-0.5 rounded-full capitalize ${
                            isExpired
                              ? 'bg-danger text-white'
                              : 'bg-warning text-white'
                          }`}
                        >
                          {badgeText}
                        </span>
                        <div className="text-[11px] text-muted mt-1">{formattedDate}</div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="border-t border-border-subtle mt-4 pt-3">
                <Pagination
                  total={expiringList.length}
                  page={safeExpiringPage}
                  pageSize={expiringPageSize}
                  pageSizeOptions={[5, 10, 20]}
                  onChange={setExpiringPage}
                  onPageSizeChange={(size) => {
                    setExpiringPageSize(size);
                    setExpiringPage(1);
                  }}
                />
              </div>
            </>
          )}
        </div>

        {/* Plan Distribution */}
        <div className="lg:col-span-5 bg-card rounded-2xl border border-border shadow-card p-5">
          <div className="flex items-center gap-3 mb-5">
            <div className="w-9 h-9 rounded-xl bg-soft text-primary-text flex items-center justify-center">
              <TrendingUp size={18} />
            </div>
            <div>
              <h2 className="text-sm font-bold text-text">Plan Distribution</h2>
              <p className="text-xs text-muted">Tenants per subscription plan</p>
            </div>
          </div>

          {planDist.length === 0 ? (
            <div className="py-10 text-center text-sm text-muted">
              {loading ? 'Loading plan breakdown...' : 'No tenants registered yet.'}
            </div>
          ) : (
            <div className="space-y-4">
              {planDist.map((p) => (
                <div key={p.planName} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-text">{p.planName}</span>
                    <span className="text-muted font-medium">
                      {p.count} {p.count === 1 ? 'tenant' : 'tenants'}
                    </span>
                  </div>
                  <div className="w-full h-2.5 bg-soft rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full bg-primary transition-all duration-500"
                      style={{ width: `${Math.max(p.percentage, 6)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
