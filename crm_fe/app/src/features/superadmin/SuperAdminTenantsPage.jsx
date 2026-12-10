import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Plus,
  Search,
  Building2,
  CreditCard,
  PauseCircle,
  PlayCircle,
  Users,
  LogIn,
  X,
  RefreshCw,
  Plug,
  Eye,
  EyeOff,
} from 'lucide-react';
import superadminService from '../../services/superadminService';
import { useAppStore } from '../../stores/appStore';
import { PageHeader } from '../../components/ui/PageHeader';
import { Pagination } from '../../components/ui/Pagination';

const STATUS_BADGE = {
  active: 'bg-emerald-500/10 text-success-text border-emerald-500/20',
  trialing: 'bg-sky-500/10 text-info-text border-sky-500/20',
  past_due: 'bg-amber-500/10 text-warning-text border-amber-500/20',
  suspended: 'bg-rose-500/10 text-danger-text border-rose-500/20',
  cancelled: 'bg-soft text-muted border-border',
  expired: 'bg-rose-500/15 text-danger-text border-rose-500/30',
};

export default function SuperAdminTenantsPage() {
  const navigate = useNavigate();
  const [tenants, setTenants] = useState([]);
  const [plans, setPlans] = useState([]);
  const [featureCatalogue, setFeatureCatalogue] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [totalTenants, setTotalTenants] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [showCreateAdminPassword, setShowCreateAdminPassword] = useState(false);
  const [createForm, setCreateForm] = useState({
    name: '',
    slug: '',
    industry: '',
    contact_name: '',
    contact_email: '',
    contact_phone: '',
    plan_id: '',
    billing_cycle: 'monthly',
    subscription_status: 'active',
    duration_days: 30,
    custom_price: '',
    admin_name: '',
    admin_email: '',
    admin_password: '',
    allowed_integrations: [],
  });
  const [integrationCatalogue, setIntegrationCatalogue] = useState([]);

  const [planModalTenant, setPlanModalTenant] = useState(null);
  const [planForm, setPlanForm] = useState({
    plan_id: '',
    billing_cycle: 'monthly',
    status: 'active',
    duration_days: 30,
    custom_price: '',
    notes: '',
  });
  const [assigning, setAssigning] = useState(false);

  const [usersModal, setUsersModal] = useState({ open: false, tenant: null, users: [], roles: [] });
  const [addEmployeeOpen, setAddEmployeeOpen] = useState(false);
  const [showAddEmployeePassword, setShowAddEmployeePassword] = useState(false);
  const [addEmployeeForm, setAddEmployeeForm] = useState({
    name: '',
    email: '',
    password: '',
    phone: '',
    department: '',
    roleId: '',
  });
  const [addingEmployee, setAddingEmployee] = useState(false);
  const [addEmployeeError, setAddEmployeeError] = useState('');

  const loadData = async (overrides = {}) => {
    const targetPage = overrides.page ?? page;
    const targetPageSize = overrides.pageSize ?? pageSize;
    setLoading(true);
    setError('');
    try {
      const [tenantsRes, plansRes, catRes] = await Promise.all([
        superadminService.listTenants({
          search,
          status: statusFilter,
          page: targetPage,
          page_size: targetPageSize,
        }),
        superadminService.listPlans(),
        superadminService.getIntegrationCatalogue().catch(() => ({ categories: [] })),
      ]);
      const tList = tenantsRes.results || tenantsRes.data || tenantsRes || [];
      const pList = plansRes.results || [];
      const cats = catRes.categories || catRes.data?.categories || [];
      setIntegrationCatalogue(cats.flatMap((c) => c.integrations || []));
      setTenants(Array.isArray(tList) ? tList : []);
      setTotalTenants(tenantsRes.count ?? (Array.isArray(tList) ? tList.length : 0));
      setPlans(pList);
      setFeatureCatalogue(plansRes.featureCatalogue || []);
      const activePlans = pList.filter((p) => p.isActive !== false);
      if ((activePlans.length > 0 || pList.length > 0) && !createForm.plan_id) {
        setCreateForm((prev) => ({ ...prev, plan_id: (activePlans[0] || pList[0]).id }));
      }
    } catch (err) {
      setError(err?.message || 'Failed to load tenants.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilter, page, pageSize]);

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    if (page !== 1) {
      setPage(1);
    } else {
      loadData({ page: 1 });
    }
  };

  const handleCreateTenant = async (e, openIntegrationsAfter = false) => {
    if (e?.preventDefault) e.preventDefault();
    setCreating(true);
    setError('');
    try {
      const payload = {
        ...createForm,
        custom_price: createForm.custom_price === '' ? null : Number(createForm.custom_price),
        duration_days: Number(createForm.duration_days || 30),
      };
      const created = await superadminService.createTenant(payload);
      setCreateOpen(false);
      setCreateForm((prev) => ({
        ...prev,
        name: '',
        slug: '',
        industry: '',
        contact_name: '',
        contact_email: '',
        contact_phone: '',
        custom_price: '',
        allowed_integrations: [],
        admin_name: '',
        admin_email: '',
        admin_password: '',
      }));
      if (openIntegrationsAfter && created?.id) {
        navigate(`/superadmin/integrations?tenant=${created.id}`);
        return;
      }
      await loadData();
    } catch (err) {
      setError(err?.message || 'Failed to create tenant.');
    } finally {
      setCreating(false);
    }
  };

  const openAssignPlan = (tenant) => {
    const sub = tenant.subscription;
    setPlanModalTenant(tenant);
    setPlanForm({
      plan_id: sub?.planId || plans[0]?.id || '',
      billing_cycle: sub?.billingCycle || 'monthly',
      status: sub?.status || 'active',
      duration_days: sub?.billingCycle === 'yearly' ? 365 : 30,
      custom_price: sub?.customPrice ?? '',
      notes: sub?.notes || '',
    });
  };

  const handleAssignPlan = async (e) => {
    e.preventDefault();
    if (!planModalTenant) return;
    setAssigning(true);
    setError('');
    try {
      await superadminService.assignPlan(planModalTenant.id, {
        ...planForm,
        custom_price: planForm.custom_price === '' ? null : Number(planForm.custom_price),
        duration_days: Number(planForm.duration_days || 30),
      });
      setPlanModalTenant(null);
      await loadData();
    } catch (err) {
      setError(err?.message || 'Failed to assign subscription plan.');
    } finally {
      setAssigning(false);
    }
  };

  const handleToggleSuspend = async (tenant) => {
    try {
      if (tenant.status === 'Suspended') {
        await superadminService.activateTenant(tenant.id);
      } else {
        await superadminService.suspendTenant(tenant.id);
      }
      await loadData();
    } catch (err) {
      setError(err?.message || 'Failed to update tenant status.');
    }
  };

  const handleViewUsers = async (tenant) => {
    try {
      const [usersRes, rolesRes] = await Promise.all([
        superadminService.listTenantUsers(tenant.id),
        superadminService.listTenantRoles(tenant.id).catch(() => ({ results: [] })),
      ]);
      const users = usersRes.results || usersRes.data || usersRes || [];
      const roles = rolesRes.results || rolesRes.data || rolesRes || [];
      setAddEmployeeOpen(false);
      setAddEmployeeError('');
      setAddEmployeeForm({ name: '', email: '', password: '', phone: '', department: '', roleId: '' });
      setUsersModal({
        open: true,
        tenant,
        users: Array.isArray(users) ? users : [],
        roles: Array.isArray(roles) ? roles : [],
      });
    } catch (err) {
      setError(err?.message || 'Failed to load tenant users.');
    }
  };

  const handleAddTenantEmployee = async (e) => {
    e.preventDefault();
    if (!usersModal.tenant) return;
    setAddEmployeeError('');
    if (!addEmployeeForm.name.trim() || !addEmployeeForm.email.trim()) {
      setAddEmployeeError('Name and email are required.');
      return;
    }
    setAddingEmployee(true);
    try {
      const payload = {
        name: addEmployeeForm.name.trim(),
        email: addEmployeeForm.email.trim(),
        phone: addEmployeeForm.phone.trim() || undefined,
        department: addEmployeeForm.department.trim() || undefined,
        roleId: addEmployeeForm.roleId || undefined,
      };
      if (addEmployeeForm.password.trim()) {
        payload.password = addEmployeeForm.password.trim();
      }
      await superadminService.createTenantUser(usersModal.tenant.id, payload);
      const usersRes = await superadminService.listTenantUsers(usersModal.tenant.id);
      const users = usersRes.results || usersRes.data || usersRes || [];
      setUsersModal((prev) => ({ ...prev, users: Array.isArray(users) ? users : [] }));
      setAddEmployeeForm({ name: '', email: '', password: '', phone: '', department: '', roleId: '' });
      setAddEmployeeOpen(false);
    } catch (err) {
      setAddEmployeeError(err?.message || 'Failed to add employee.');
    } finally {
      setAddingEmployee(false);
    }
  };

  const handleSwitchWorkspace = async (tenant) => {
    if (tenant?.status === 'Suspended' || tenant?.status === 'Cancelled') {
      setError(`Cannot enter "${tenant.name}" because its status is ${tenant.status}. Activate it first.`);
      return;
    }
    try {
      const res = await superadminService.switchTenantToken(tenant.id);
      if (res?.access) {
        localStorage.setItem('evenmore_auth_token', res.access);
        if (res.refresh) localStorage.setItem('evenmore_refresh_token', res.refresh);
        useAppStore.getState().setTenant?.(res.client);
        window.location.href = '/crm/dashboard';
      }
    } catch (err) {
      setError(err?.message || 'Failed to switch into tenant workspace.');
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Tenants & Customers"
        subtitle="Onboard new SaaS customers, manage subscriptions, and monitor tenant workspaces."
        breadcrumb={[
          { label: 'SuperAdmin', path: '/superadmin/dashboard' },
          { label: 'Tenants', isCurrent: true },
        ]}
        actions={
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-1.5 bg-primary hover:bg-primary-hover text-white text-xs font-semibold px-4 py-2 rounded-[var(--btn-radius)] cursor-pointer"
          >
            <Plus size={15} />
            Add Tenant / Customer
          </button>
        }
      />

      {/* Filters */}
      <div className="bg-card rounded-2xl border border-border p-4 flex flex-wrap items-center gap-3 shadow-card">
        <form onSubmit={handleSearchSubmit} className="relative flex-1 min-w-[220px]">
          <Search size={15} className="text-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search tenant name, slug, or contact email..."
            className="w-full pl-10 pr-4 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
          />
        </form>
        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
          className="px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
        >
          <option value="">All Statuses</option>
          <option value="Active">Active</option>
          <option value="Suspended">Suspended</option>
          <option value="Cancelled">Cancelled</option>
        </select>
        <button
          type="button"
          onClick={loadData}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-border bg-card hover:bg-card-hover text-sm font-medium text-text cursor-pointer"
        >
          <RefreshCw size={14} />
          Refresh
        </button>
      </div>

      {error && (
        <div className="bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-danger-text px-4 py-3 rounded-xl text-sm">
          {error}
        </div>
      )}

      {/* Tenants Table */}
      <div className="bg-card rounded-2xl border border-border shadow-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-table-head border-b border-border text-[11px] font-bold uppercase tracking-wider text-muted">
                <th className="py-3.5 px-5">Tenant / Customer</th>
                <th className="py-3.5 px-4">Plan</th>
                <th className="py-3.5 px-4">Subscription</th>
                <th className="py-3.5 px-4">MRR</th>
                <th className="py-3.5 px-4">Users</th>
                <th className="py-3.5 px-4">Expires</th>
                <th className="py-3.5 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle text-sm">
              {loading ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-muted">
                    Loading tenants...
                  </td>
                </tr>
              ) : tenants.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-muted">
                    No tenants found. Click &ldquo;Add Tenant / Customer&rdquo; to create one.
                  </td>
                </tr>
              ) : (
                tenants.map((t) => {
                  const sub = t.subscription;
                  const subStatus = sub?.status || (t.status === 'Active' ? 'active' : 'suspended');
                  const badgeCls =
                    STATUS_BADGE[subStatus] || 'bg-soft text-muted border-border';
                  return (
                    <tr key={t.id} className="hover:bg-table-row-hover transition-colors">
                      <td className="py-3.5 px-5">
                        <button
                          type="button"
                          onClick={() => navigate(`/superadmin/integrations?tenant=${t.id}`)}
                          className="flex items-center gap-3 text-left group cursor-pointer"
                          title="Click to configure integrations & API keys for this tenant"
                        >
                          <div className="w-9 h-9 rounded-xl bg-soft text-primary-text font-bold text-xs flex items-center justify-center shrink-0 group-hover:bg-primary group-hover:text-white transition-colors">
                            <Building2 size={16} />
                          </div>
                          <div>
                            <div className="font-bold text-text group-hover:text-primary-text transition-colors">{t.name}</div>
                            <div className="text-xs text-muted">
                              {t.slug} • {t.contactEmail || t.contact_email || '—'}
                            </div>
                          </div>
                        </button>
                      </td>
                      <td className="py-3.5 px-4">
                        <span className="inline-block whitespace-nowrap text-xs font-bold px-2.5 py-1 rounded-full bg-soft text-primary-text">
                          {sub?.planName || t.plan || 'Standard'}
                        </span>
                      </td>
                      <td className="py-3.5 px-4">
                        <span
                          className={`inline-block text-[11px] font-bold uppercase px-2.5 py-0.5 rounded-full border ${badgeCls}`}
                        >
                          {subStatus.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 font-semibold text-text">
                        {sub
                          ? `₹${Number(sub.effectiveMonthlyPrice || 0).toLocaleString('en-IN')}`
                          : '—'}
                      </td>
                      <td className="py-3.5 px-4 text-text-secondary">{t.userCount ?? 0}</td>
                      <td className="py-3.5 px-4 text-xs text-muted">
                        {sub?.currentPeriodEnd
                          ? new Date(sub.currentPeriodEnd).toLocaleDateString('en-IN')
                          : '—'}
                      </td>
                      <td className="py-3.5 px-5">
                        <div className="flex items-center justify-end gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => navigate(`/superadmin/integrations?tenant=${t.id}`)}
                            className="p-2 rounded-lg text-primary-text hover:bg-soft cursor-pointer shrink-0"
                            title="Manage Subscribed Integrations & API Keys"
                          >
                            <Plug size={16} />
                          </button>
                          <button
                            type="button"
                            onClick={() => openAssignPlan(t)}
                            className="p-2 rounded-lg text-primary-text hover:bg-soft cursor-pointer shrink-0"
                            title="Assign / Renew Plan"
                          >
                            <CreditCard size={16} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleViewUsers(t)}
                            className="p-2 rounded-lg text-muted hover:text-text hover:bg-soft cursor-pointer shrink-0"
                            title="View Tenant Users"
                          >
                            <Users size={16} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleSuspend(t)}
                            className={`p-2 rounded-lg cursor-pointer shrink-0 ${
                              t.status === 'Suspended'
                                ? 'text-success-text hover:bg-emerald-500/10'
                                : 'text-warning-text hover:bg-amber-500/10'
                            }`}
                            title={t.status === 'Suspended' ? 'Activate Tenant' : 'Suspend Tenant'}
                          >
                            {t.status === 'Suspended' ? (
                              <PlayCircle size={16} />
                            ) : (
                              <PauseCircle size={16} />
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={t.status === 'Suspended' || t.status === 'Cancelled'}
                            onClick={() => handleSwitchWorkspace(t)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-soft hover:bg-primary hover:text-white text-primary-text text-xs font-semibold cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                            title={t.status === 'Suspended' || t.status === 'Cancelled' ? `Tenant is ${t.status}` : 'Open Tenant CRM Workspace'}
                          >
                            <LogIn size={13} />
                            Enter
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <div className="border-t border-border-subtle px-4 py-2">
          <Pagination
            total={totalTenants}
            page={page}
            pageSize={pageSize}
            pageSizeOptions={[10, 20, 50, 100]}
            onPageSizeChange={(sz) => {
              setPageSize(sz);
              setPage(1);
            }}
            onChange={(nextPage) => setPage(nextPage)}
          />
        </div>
      </div>

      {/* Add Tenant / Customer Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl shadow-modal w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between bg-table-head">
              <h2 className="text-base font-extrabold text-text">
                Add New Tenant &amp; Customer
              </h2>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="p-2 rounded-xl hover:bg-soft text-muted cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleCreateTenant} autoComplete="off" className="flex-1 overflow-y-auto p-6 space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-text-secondary mb-1">
                    Company / Tenant Name *
                  </label>
                  <input
                    required
                    value={createForm.name}
                    onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })}
                    placeholder="Acme Corp"
                    className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-text-secondary mb-1">
                    Workspace Slug
                  </label>
                  <input
                    value={createForm.slug}
                    onChange={(e) => setCreateForm({ ...createForm, slug: e.target.value })}
                    placeholder="auto-generated if blank"
                    className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-text-secondary mb-1">
                    Customer Contact Name
                  </label>
                  <input
                    value={createForm.contact_name}
                    onChange={(e) =>
                      setCreateForm({ ...createForm, contact_name: e.target.value })
                    }
                    placeholder="Primary customer contact"
                    className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-text-secondary mb-1">
                    Contact Phone
                  </label>
                  <input
                    value={createForm.contact_phone}
                    onChange={(e) =>
                      setCreateForm({ ...createForm, contact_phone: e.target.value })
                    }
                    placeholder="+91 ..."
                    className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm"
                  />
                </div>
              </div>

              <div className="bg-soft border border-border rounded-2xl p-4 space-y-3">
                <div className="text-xs font-extrabold uppercase tracking-wider text-primary-text">
                  Subscription Package
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Select Plan *
                    </label>
                    <select
                      required
                      value={createForm.plan_id}
                      onChange={(e) => setCreateForm({ ...createForm, plan_id: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                    >
                      {plans
                        .filter((p) => p.isActive !== false || p.id === createForm.plan_id)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} (₹{Number(p.priceMonthly).toLocaleString('en-IN')}/mo)
                          </option>
                        ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Billing Cycle
                    </label>
                    <select
                      value={createForm.billing_cycle}
                      onChange={(e) =>
                        setCreateForm({
                          ...createForm,
                          billing_cycle: e.target.value,
                          duration_days: e.target.value === 'yearly' ? 365 : 30,
                        })
                      }
                      className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                    >
                      <option value="monthly">Monthly</option>
                      <option value="yearly">Yearly</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Initial Status
                    </label>
                    <select
                      value={createForm.subscription_status}
                      onChange={(e) =>
                        setCreateForm({
                          ...createForm,
                          subscription_status: e.target.value,
                          duration_days: e.target.value === 'trialing' ? 14 : 30,
                        })
                      }
                      className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                    >
                      <option value="active">Active (Paid)</option>
                      <option value="trialing">Free Trial</option>
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Duration (Days)
                    </label>
                    <input
                      type="number"
                      min="1"
                      value={createForm.duration_days}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, duration_days: e.target.value })
                      }
                      className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Custom Price Override (optional)
                    </label>
                    <input
                      type="number"
                      min="0"
                      value={createForm.custom_price}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, custom_price: e.target.value })
                      }
                      placeholder="Leave blank for plan price"
                      className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                    />
                  </div>
                </div>
                {(() => {
                  const selectedPlan = plans.find((p) => p.id === createForm.plan_id);
                  if (!selectedPlan) return null;
                  const enabledMods = featureCatalogue.filter((f) =>
                    Boolean(selectedPlan.features?.[f.key])
                  );
                  return (
                    <div className="pt-2 border-t border-border-subtle">
                      <div className="text-[11px] font-bold text-text-secondary mb-1.5">
                        Modules Visible to This Tenant ({enabledMods.length}):
                      </div>
                      {enabledMods.length === 0 ? (
                        <div className="text-[11px] text-muted">No modules enabled in this plan.</div>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {enabledMods.map((mod) => (
                            <span
                              key={mod.key}
                              className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/10 text-success-text border border-emerald-500/20"
                            >
                              {mod.label}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>

              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-extrabold uppercase tracking-wider text-muted">
                    Subscribed Lead Integrations (Optional)
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setCreateForm((prev) => ({
                          ...prev,
                          allowed_integrations: ['meta', 'facebook_lead'],
                        }))
                      }
                      className="px-2 py-1 rounded-lg border border-border bg-soft text-[11px] font-semibold text-text hover:bg-card-hover cursor-pointer"
                    >
                      Meta Ads Only
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setCreateForm((prev) => ({ ...prev, allowed_integrations: ['*'] }))
                      }
                      className="px-2 py-1 rounded-lg border border-border bg-soft text-[11px] font-semibold text-text hover:bg-card-hover cursor-pointer"
                    >
                      All
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setCreateForm((prev) => ({ ...prev, allowed_integrations: [] }))
                      }
                      className="px-2 py-1 rounded-lg border border-border bg-card text-[11px] font-semibold text-muted hover:bg-soft cursor-pointer"
                    >
                      Inherit from Plan
                    </button>
                  </div>
                </div>
                {(() => {
                  const selectedPlan = plans.find((p) => p.id === createForm.plan_id);
                  const planAllowed = Array.isArray(selectedPlan?.allowedIntegrations)
                    ? selectedPlan.allowedIntegrations
                    : [];
                  const isInheriting = (createForm.allowed_integrations || []).length === 0;
                  const effectiveList = isInheriting ? planAllowed : createForm.allowed_integrations;

                  return (
                    <>
                      <div className="text-[11px] text-muted">
                        {isInheriting
                          ? planAllowed.includes('*')
                            ? `Inheriting from ${selectedPlan?.name || 'Plan'}: All integrations allowed.`
                            : planAllowed.length > 0
                              ? `Inheriting from ${selectedPlan?.name || 'Plan'}: ${planAllowed.length} integration(s) included.`
                              : `Selected plan (${selectedPlan?.name || 'Plan'}) has no default integrations — pick below to override.`
                          : `Custom override: ${effectiveList.includes('*') ? 'All' : effectiveList.length} integration(s) selected.`}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {integrationCatalogue.map((integ) => {
                          const selected = effectiveList.includes('*') || effectiveList.includes(integ.key);
                          return (
                            <button
                              key={integ.key}
                              type="button"
                              onClick={() => {
                                const baseList = isInheriting ? [...planAllowed] : [...(createForm.allowed_integrations || [])];
                                let next;
                                if (baseList.includes('*')) {
                                  next = integrationCatalogue.map((i) => i.key).filter((k) => k !== integ.key);
                                } else if (baseList.includes(integ.key)) {
                                  next = baseList.filter((k) => k !== integ.key);
                                } else {
                                  next = [...baseList, integ.key];
                                }
                                setCreateForm((prev) => ({ ...prev, allowed_integrations: next }));
                              }}
                              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border cursor-pointer transition-colors ${
                                selected
                                  ? 'bg-emerald-500/10 text-success-text border-emerald-500/30'
                                  : 'bg-card text-muted border-border hover:bg-soft'
                              }`}
                            >
                              {integ.label}
                            </button>
                          );
                        })}
                      </div>
                    </>
                  );
                })()}
              </div>

              <div className="space-y-3">
                <div className="text-xs font-extrabold uppercase tracking-wider text-muted">
                  Initial Tenant Admin Account
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Admin Name
                    </label>
                    <input
                      value={createForm.admin_name}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, admin_name: e.target.value })
                      }
                      placeholder="Administrator"
                      className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Admin Email *
                    </label>
                    <input
                      required
                      type="email"
                      name="tenant_admin_email"
                      autoComplete="off"
                      value={createForm.admin_email}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, admin_email: e.target.value })
                      }
                      placeholder="xyz@gmail.com"
                      className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Password * (min 8 chars)
                    </label>
                    <div className="relative">
                      <input
                        required
                        type={showCreateAdminPassword ? 'text' : 'password'}
                        name="tenant_admin_password"
                        autoComplete="new-password"
                        minLength={8}
                        value={createForm.admin_password}
                        onChange={(e) =>
                          setCreateForm({ ...createForm, admin_password: e.target.value })
                        }
                        placeholder="Password"
                        className="w-full px-3 py-2 pr-9 rounded-xl border border-border bg-card text-text text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowCreateAdminPassword((prev) => !prev)}
                        aria-label={showCreateAdminPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted hover:text-text cursor-pointer"
                      >
                        {showCreateAdminPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap justify-end gap-2 pt-3 border-t border-border-subtle">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="px-4 py-2 rounded-[var(--btn-radius)] text-sm font-semibold text-muted hover:bg-soft cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => handleCreateTenant(null, true)}
                  className="px-4 py-2 rounded-[var(--btn-radius)] text-sm font-semibold border border-primary/40 text-primary-text hover:bg-primary/10 disabled:opacity-60 cursor-pointer"
                >
                  {creating ? 'Provisioning...' : 'Create & Setup Integrations'}
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="px-5 py-2 rounded-[var(--btn-radius)] text-sm font-semibold bg-primary hover:bg-primary-hover text-white disabled:opacity-60 cursor-pointer"
                >
                  {creating ? 'Provisioning...' : 'Create Tenant'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Assign / Renew Plan Modal */}
      {planModalTenant && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl shadow-modal w-full max-w-md overflow-hidden">
            <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between bg-table-head">
              <h2 className="text-base font-extrabold text-text">
                Subscription: {planModalTenant.name}
              </h2>
              <button
                type="button"
                onClick={() => setPlanModalTenant(null)}
                className="p-1.5 rounded-lg hover:bg-soft text-muted cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleAssignPlan} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-bold text-text-secondary mb-1">Plan</label>
                <select
                  required
                  value={planForm.plan_id}
                  onChange={(e) => setPlanForm({ ...planForm, plan_id: e.target.value })}
                  className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm"
                >
                  {plans.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} — ₹{Number(p.priceMonthly).toLocaleString('en-IN')}/mo
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-text-secondary mb-1">
                    Billing Cycle
                  </label>
                  <select
                    value={planForm.billing_cycle}
                    onChange={(e) =>
                      setPlanForm({
                        ...planForm,
                        billing_cycle: e.target.value,
                        duration_days: e.target.value === 'yearly' ? 365 : 30,
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                  >
                    <option value="monthly">Monthly</option>
                    <option value="yearly">Yearly</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-text-secondary mb-1">Status</label>
                  <select
                    value={planForm.status}
                    onChange={(e) => setPlanForm({ ...planForm, status: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                  >
                    <option value="active">Active</option>
                    <option value="trialing">Trialing</option>
                    <option value="past_due">Past Due</option>
                    <option value="suspended">Suspended</option>
                    <option value="cancelled">Cancelled</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-text-secondary mb-1">
                    Extend / Duration (Days)
                  </label>
                  <input
                    type="number"
                    min="1"
                    value={planForm.duration_days}
                    onChange={(e) =>
                      setPlanForm({ ...planForm, duration_days: e.target.value })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-text-secondary mb-1">
                    Custom Price (optional)
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={planForm.custom_price}
                    onChange={(e) =>
                      setPlanForm({ ...planForm, custom_price: e.target.value })
                    }
                    placeholder="Default plan price"
                    className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                  />
                </div>
              </div>
              {(() => {
                const selectedPlan = plans.find((p) => p.id === planForm.plan_id);
                if (!selectedPlan) return null;
                const enabledMods = featureCatalogue.filter((f) =>
                  Boolean(selectedPlan.features?.[f.key])
                );
                return (
                  <div className="bg-soft border border-border rounded-xl p-3">
                    <div className="text-[11px] font-bold text-text-secondary mb-1.5">
                      Included Modules ({enabledMods.length}):
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {enabledMods.map((mod) => (
                        <span
                          key={mod.key}
                          className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/10 text-success-text border border-emerald-500/20"
                        >
                          {mod.label}
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })()}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPlanModalTenant(null)}
                  className="px-4 py-2 rounded-[var(--btn-radius)] text-sm font-semibold text-muted hover:bg-soft cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={assigning}
                  className="px-5 py-2 rounded-[var(--btn-radius)] text-sm font-semibold bg-primary hover:bg-primary-hover text-white cursor-pointer"
                >
                  {assigning ? 'Saving...' : 'Save Subscription'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Tenant Users Modal */}
      {usersModal.open && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl shadow-modal w-full max-w-xl max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between bg-table-head">
              <h2 className="text-base font-extrabold text-text">
                Users in {usersModal.tenant?.name}
              </h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setAddEmployeeError('');
                    setAddEmployeeOpen((v) => !v);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-white text-xs font-semibold hover:bg-primary-dark cursor-pointer"
                >
                  <Plus size={14} />
                  {addEmployeeOpen ? 'Cancel' : 'Add Employee'}
                </button>
                <button
                  type="button"
                  onClick={() => setUsersModal({ open: false, tenant: null, users: [], roles: [] })}
                  className="p-1.5 rounded-lg hover:bg-soft text-muted cursor-pointer"
                >
                  <X size={16} />
                </button>
              </div>
            </div>
            <div className="p-6 overflow-y-auto space-y-3">
              {addEmployeeOpen && (
                <form
                  onSubmit={handleAddTenantEmployee}
                  autoComplete="off"
                  className="p-4 rounded-xl bg-soft border border-border space-y-3 mb-2"
                >
                  <div className="text-xs font-bold text-text">Add New Employee to {usersModal.tenant?.name}</div>
                  {addEmployeeError && (
                    <div className="text-xs text-rose-600 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                      {addEmployeeError}
                    </div>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <input
                      type="text"
                      required
                      placeholder="Full Name *"
                      value={addEmployeeForm.name}
                      onChange={(e) => setAddEmployeeForm((f) => ({ ...f, name: e.target.value }))}
                      className="px-3 py-2 text-xs rounded-lg border border-border bg-card text-text"
                    />
                    <input
                      type="email"
                      name="tenant_employee_email"
                      autoComplete="off"
                      required
                      placeholder="xyz@gmail.com"
                      value={addEmployeeForm.email}
                      onChange={(e) => setAddEmployeeForm((f) => ({ ...f, email: e.target.value }))}
                      className="px-3 py-2 text-xs rounded-lg border border-border bg-card text-text"
                    />
                    <div className="relative">
                      <input
                        type={showAddEmployeePassword ? 'text' : 'password'}
                        name="tenant_employee_password"
                        autoComplete="new-password"
                        placeholder="Password (optional - sends invite if blank)"
                        value={addEmployeeForm.password}
                        onChange={(e) => setAddEmployeeForm((f) => ({ ...f, password: e.target.value }))}
                        className="w-full px-3 py-2 pr-9 text-xs rounded-lg border border-border bg-card text-text"
                      />
                      <button
                        type="button"
                        onClick={() => setShowAddEmployeePassword((prev) => !prev)}
                        aria-label={showAddEmployeePassword ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted hover:text-text cursor-pointer"
                      >
                        {showAddEmployeePassword ? <EyeOff size={15} /> : <Eye size={15} />}
                      </button>
                    </div>
                    <select
                      value={addEmployeeForm.roleId}
                      onChange={(e) => setAddEmployeeForm((f) => ({ ...f, roleId: e.target.value }))}
                      className="px-3 py-2 text-xs rounded-lg border border-border bg-card text-text"
                    >
                      <option value="">Default Role (Staff)</option>
                      {usersModal.roles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      placeholder="Department (e.g. Sales)"
                      value={addEmployeeForm.department}
                      onChange={(e) => setAddEmployeeForm((f) => ({ ...f, department: e.target.value }))}
                      className="px-3 py-2 text-xs rounded-lg border border-border bg-card text-text"
                    />
                    <input
                      type="text"
                      placeholder="Phone"
                      value={addEmployeeForm.phone}
                      onChange={(e) => setAddEmployeeForm((f) => ({ ...f, phone: e.target.value }))}
                      className="px-3 py-2 text-xs rounded-lg border border-border bg-card text-text"
                    />
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={addingEmployee}
                      className="px-4 py-1.5 rounded-lg bg-primary text-white text-xs font-semibold hover:bg-primary-dark disabled:opacity-50 cursor-pointer"
                    >
                      {addingEmployee ? 'Adding...' : 'Create Employee'}
                    </button>
                  </div>
                </form>
              )}
              {usersModal.users.length === 0 ? (
                <div className="text-sm text-muted text-center py-6">
                  No users found in this tenant.
                </div>
              ) : (
                usersModal.users.map((u) => (
                  <div
                    key={u.id}
                    className="flex items-center justify-between p-3 rounded-xl bg-soft border border-border"
                  >
                    <div>
                      <div className="text-sm font-bold text-text">{u.name}</div>
                      <div className="text-xs text-muted">{u.email}{u.department ? ` · ${u.department}` : ''}</div>
                    </div>
                    <div className="text-right">
                      <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-card text-primary-text border border-border">
                        {u.role?.name || u.roleName || 'User'}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
