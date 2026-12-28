import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Building2, ChevronDown, ChevronRight, KeyRound, LayoutList, RefreshCw, Search, Shield } from 'lucide-react';
import superadminService from '../../services/superadminService';
import { PageHeader } from '../../components/ui/PageHeader';
import { Pagination } from '../../components/ui/Pagination';
import { formatDisplayDate } from '../../utils/dateUtils';

export function SuperAdminAccessControlPage() {
  const [data, setData] = useState({ superusers: [], permissions: [], roleSummary: [] });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    superadminService
      .getAccessControl()
      .then((res) => setData(res || { superusers: [], permissions: [], roleSummary: [] }))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Access Control"
        subtitle="Platform super-administrators, tenant role distribution, and global permission catalogue."
        breadcrumb={[
          { label: 'SuperAdmin', path: '/superadmin/dashboard' },
          { label: 'Access Control', isCurrent: true },
        ]}
      />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="bg-card rounded-2xl border border-border p-5 shadow-card">
          <div className="flex items-center gap-2.5 mb-4">
            <KeyRound size={18} className="text-primary" />
            <h2 className="text-sm font-bold text-text">Platform SuperAdmins</h2>
          </div>
          {loading ? (
            <div className="text-sm text-muted py-6 text-center">Loading...</div>
          ) : (
            <div className="space-y-2.5">
              {data.superusers.map((u) => (
                <div
                  key={u.id}
                  className="flex items-center justify-between p-3 rounded-xl bg-soft border border-border"
                >
                  <div>
                    <div className="text-sm font-bold text-text">{u.name}</div>
                    <div className="text-xs text-muted">{u.email}</div>
                  </div>
                  <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-primary text-white">
                    {u.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-card rounded-2xl border border-border p-5 shadow-card">
          <div className="flex items-center gap-2.5 mb-4">
            <Shield size={18} className="text-primary" />
            <h2 className="text-sm font-bold text-text">Role Templates Across Tenants</h2>
          </div>
          {loading ? (
            <div className="text-sm text-muted py-6 text-center">Loading...</div>
          ) : (
            <div className="space-y-2 max-h-72 overflow-y-auto">
              {data.roleSummary.map((r) => (
                <div
                  key={`${r.code}-${r.name}`}
                  className="flex items-center justify-between px-3 py-2 rounded-xl bg-card-alt border border-border-subtle text-xs"
                >
                  <div>
                    <span className="font-bold text-text">{r.name}</span>
                    <span className="ml-2 text-muted font-mono">{r.code}</span>
                  </div>
                  <span className="font-semibold text-primary-text">
                    {r.tenantCount} {r.tenantCount === 1 ? 'tenant' : 'tenants'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="bg-card rounded-2xl border border-border p-5 shadow-card">
        <h2 className="text-sm font-bold text-text mb-3">
          Global Permission Catalogue ({data.permissions.length})
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {data.permissions.map((p) => (
            <div key={p.id} className="p-2.5 rounded-xl bg-card-alt border border-border-subtle text-xs">
              <div className="font-bold text-text">{p.name}</div>
              <div className="text-[11px] text-muted font-mono mt-0.5">
                {p.module} • {p.code}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function SuperAdminUsersPage() {
  const [users, setUsers] = useState([]);
  const [totalUsers, setTotalUsers] = useState(0);
  const [tenants, setTenants] = useState([]);
  const [selectedTenant, setSelectedTenant] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const requestSeqRef = useRef(0);
  const didMountSearchRef = useRef(false);
  const searchTimerRef = useRef(null);

  const load = async (overrides = {}) => {
    const requestId = ++requestSeqRef.current;
    const targetPage = overrides.page ?? page;
    const targetPageSize = overrides.pageSize ?? pageSize;
    const targetTenant = overrides.tenantId ?? selectedTenant;
    const targetSearch = overrides.search ?? search;
    setLoading(true);
    try {
      const params = {
        search: targetSearch,
        page: targetPage,
        page_size: targetPageSize,
      };
      if (targetTenant) params.clientId = targetTenant;
      const res = await superadminService.listUsers(params);
      if (requestId !== requestSeqRef.current) return;
      const list = res.results || res.data || res || [];
      setUsers(Array.isArray(list) ? list : []);
      setTotalUsers(res.count ?? (Array.isArray(list) ? list.length : 0));
    } finally {
      if (requestId === requestSeqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    superadminService
      .listTenants({ page_size: 200 })
      .then((res) => {
        const list = res?.results || res?.data || res || [];
        setTenants(Array.isArray(list) ? list : []);
      })
      .catch(() => setTenants([]));
  }, []);

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize]);

  useEffect(() => {
    if (!didMountSearchRef.current) {
      didMountSearchRef.current = true;
      return;
    }
    searchTimerRef.current = setTimeout(() => {
      searchTimerRef.current = null;
      if (page !== 1) {
        setPage(1);
      } else {
        load({ page: 1, search });
      }
    }, 300);
    return () => {
      if (searchTimerRef.current) {
        clearTimeout(searchTimerRef.current);
        searchTimerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  return (
    <div className="space-y-5">
      <PageHeader
        title="User Models"
        subtitle="All registered users and tenant admins across the platform."
        breadcrumb={[
          { label: 'SuperAdmin', path: '/superadmin/dashboard' },
          { label: 'User Models', isCurrent: true },
        ]}
      />

      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (searchTimerRef.current) {
            clearTimeout(searchTimerRef.current);
            searchTimerRef.current = null;
          }
          if (page !== 1) {
            setPage(1);
          } else {
            load({ page: 1 });
          }
        }}
        className="bg-card rounded-2xl border border-border p-4 flex flex-wrap items-center gap-3 shadow-card"
      >
        <div className="relative flex-1 min-w-[220px]">
          <Search size={15} className="text-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by user name or email..."
            className="w-full pl-10 pr-4 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
          />
        </div>
        <select
          value={selectedTenant}
          onChange={(e) => {
            const nextTenant = e.target.value;
            setSelectedTenant(nextTenant);
            if (page !== 1) {
              setPage(1);
            } else {
              load({ tenantId: nextTenant, page: 1 });
            }
          }}
          aria-label="Filter by tenant"
          className="px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary min-w-[180px]"
        >
          <option value="">All Tenants</option>
          {tenants.map((t) => (
            <option key={t.id} value={t.id}>
              {t.slug ? `${t.name} (${t.slug})` : t.name}
            </option>
          ))}
        </select>
        <button
          type="submit"
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-[var(--btn-radius)] bg-primary hover:bg-primary-hover text-white text-sm font-semibold cursor-pointer"
        >
          <Search size={14} />
          Search
        </button>
      </form>

      <div className="bg-card rounded-2xl border border-border shadow-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-table-head border-b border-border text-[11px] font-bold uppercase tracking-wider text-muted">
                <th className="py-3.5 px-5">User</th>
                <th className="py-3.5 px-4">Tenant</th>
                <th className="py-3.5 px-4">Role</th>
                <th className="py-3.5 px-4">Status</th>
                <th className="py-3.5 px-4">Last Login</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle text-sm">
              {loading ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-muted">
                    Loading users...
                  </td>
                </tr>
              ) : users.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-muted">
                    No users found.
                  </td>
                </tr>
              ) : (
                users.map((u) => (
                  <tr key={u.id} className="hover:bg-table-row-hover">
                    <td className="py-3 px-5">
                      <div className="font-bold text-text">{u.name}</div>
                      <div className="text-xs text-muted">{u.email}</div>
                    </td>
                    <td className="py-3 px-4 text-text-secondary font-medium">{u.clientName}</td>
                    <td className="py-3 px-4">
                      <span className="inline-block whitespace-nowrap text-xs font-bold px-2.5 py-0.5 rounded-full bg-soft text-primary-text">
                        {u.roleName}
                      </span>
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full ${
                          u.status === 'Active'
                            ? 'bg-emerald-500/10 text-success-text'
                            : 'bg-soft text-muted'
                        }`}
                      >
                        {u.status}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-xs text-muted">
                      {u.lastLogin ? formatDisplayDate(u.lastLogin, 'Never') : 'Never'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        {!loading && (
          <div className="border-t border-border-subtle px-3">
            <Pagination
              total={totalUsers}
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
        )}
      </div>
    </div>
  );
}

export function SuperAdminLeadsPage() {
  const [leads, setLeads] = useState([]);
  const [tenantSummary, setTenantSummary] = useState([]);
  const [totalLeads, setTotalLeads] = useState(0);
  const [tenants, setTenants] = useState([]);
  const [search, setSearch] = useState('');
  const [selectedTenant, setSelectedTenant] = useState('');
  const [viewMode, setViewMode] = useState('grouped'); // 'grouped' | 'flat'
  const [collapsedTenants, setCollapsedTenants] = useState({});
  const [loading, setLoading] = useState(true);

  // Pagination state for Flat List (server-side)
  const [flatPage, setFlatPage] = useState(1);
  const [flatPageSize, setFlatPageSize] = useState(10);

  // Pagination state for By Tenant (per-tenant leads)
  const [tenantPagination, setTenantPagination] = useState({});

  const load = async ({
    tenantId = selectedTenant,
    mode = viewMode,
    page = flatPage,
    pageSize = flatPageSize,
    resetGroupPagination = false,
  } = {}) => {
    setLoading(true);
    try {
      const params = { search };
      if (tenantId) params.clientId = tenantId;
      if (mode === 'flat') {
        params.page = page;
        params.page_size = pageSize;
      } else {
        params.page = 1;
        params.page_size = 500;
      }
      const res = await superadminService.listLeads(params);
      const list = res?.results || res?.data || res || [];
      const arr = Array.isArray(list) ? list : [];
      setLeads(arr);
      setTenantSummary(Array.isArray(res?.tenantSummary) ? res.tenantSummary : []);
      setTotalLeads(typeof res?.count === 'number' ? res.count : arr.length);
      if (resetGroupPagination) {
        setTenantPagination({});
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load({ mode: 'grouped', resetGroupPagination: true });
    superadminService
      .listTenants({ page_size: 200 })
      .then((res) => {
        const list = res?.results || res?.data || res || [];
        setTenants(Array.isArray(list) ? list : []);
      })
      .catch(() => setTenants([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const tenantGroups = useMemo(() => {
    const summaryMap = new Map(tenantSummary.map((s) => [s.clientId, s]));
    const map = new Map();
    for (const lead of leads) {
      const key = lead.clientId || lead.clientName || 'unknown';
      if (!map.has(key)) {
        const s = summaryMap.get(key);
        map.set(key, {
          key,
          clientName: lead.clientName || s?.clientName || 'Unknown Tenant',
          leads: [],
          totalCount: s?.totalCount ?? null,
          totalAmount: s?.totalAmount ?? 0,
          hasServerSummary: Boolean(s),
        });
      }
      const group = map.get(key);
      group.leads.push(lead);
      if (!group.hasServerSummary) {
        group.totalAmount += Number(lead.amount || 0);
      }
    }
    return Array.from(map.values()).sort((a, b) => a.clientName.localeCompare(b.clientName));
  }, [leads, tenantSummary]);

  const getTenantPager = (key) => tenantPagination[key] || { page: 1, pageSize: 5 };

  const setTenantPager = (key, patch) => {
    setTenantPagination((prev) => {
      const current = prev[key] || { page: 1, pageSize: 5 };
      return { ...prev, [key]: { ...current, ...patch } };
    });
  };

  const toggleTenantCollapse = (key) => {
    setCollapsedTenants((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const renderLeadRow = (l, showTenantColumn) => (
    <tr key={l.id} className="hover:bg-table-row-hover">
      <td className="py-3 px-5">
        <div className="font-bold text-text">
          {l.name}{' '}
          <span className="text-xs font-normal text-muted">({l.leadNumber})</span>
        </div>
        <div className="text-xs text-muted">
          {l.company || '—'} • {l.email || l.phone || '—'}
        </div>
      </td>
      {showTenantColumn && (
        <td className="py-3 px-4 font-medium text-text-secondary">{l.clientName}</td>
      )}
      <td className="py-3 px-4">
        <span className="inline-block whitespace-nowrap text-xs font-bold px-2.5 py-0.5 rounded-full bg-soft text-primary-text">
          {l.stageName || '—'}
        </span>
      </td>
      <td className="py-3 px-4 font-semibold text-text">
        ₹{Number(l.amount || 0).toLocaleString('en-IN')}
      </td>
      <td className="py-3 px-4 text-xs text-muted">{l.ownerName || '—'}</td>
    </tr>
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="Platform Leads Overview"
        subtitle="Recent leads across all registered SaaS tenants."
        breadcrumb={[
          { label: 'SuperAdmin', path: '/superadmin/dashboard' },
          { label: 'Leads', isCurrent: true },
        ]}
      />

      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (viewMode === 'flat') {
            setFlatPage(1);
            load({ mode: 'flat', page: 1, pageSize: flatPageSize });
          } else {
            load({ mode: 'grouped', resetGroupPagination: true });
          }
        }}
        className="bg-card rounded-2xl border border-border p-4 flex flex-wrap items-center gap-3 shadow-card"
      >
        <div className="relative flex-1 min-w-[220px]">
          <Search size={15} className="text-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search lead name, company, email, or tenant..."
            className="w-full pl-10 pr-4 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
          />
        </div>

        <select
          value={selectedTenant}
          onChange={(e) => {
            const nextTenant = e.target.value;
            setSelectedTenant(nextTenant);
            if (viewMode === 'flat') {
              setFlatPage(1);
              load({ tenantId: nextTenant, mode: 'flat', page: 1, pageSize: flatPageSize });
            } else {
              load({ tenantId: nextTenant, mode: 'grouped', resetGroupPagination: true });
            }
          }}
          aria-label="Filter by tenant"
          className="px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary min-w-[180px]"
        >
          <option value="">All Tenants</option>
          {tenants.map((t) => (
            <option key={t.id} value={t.id}>
              {t.slug ? `${t.name} (${t.slug})` : t.name}
            </option>
          ))}
        </select>

        <div className="inline-flex rounded-xl border border-border bg-soft p-0.5">
          <button
            type="button"
            onClick={() => {
              if (viewMode !== 'grouped') {
                setViewMode('grouped');
                load({ mode: 'grouped', resetGroupPagination: true });
              }
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] text-xs font-semibold cursor-pointer transition-colors ${
              viewMode === 'grouped'
                ? 'bg-card text-text shadow-xs'
                : 'text-muted hover:text-text'
            }`}
          >
            <Building2 size={13} />
            By Tenant
          </button>
          <button
            type="button"
            onClick={() => {
              if (viewMode !== 'flat') {
                setViewMode('flat');
                setFlatPage(1);
                load({ mode: 'flat', page: 1, pageSize: flatPageSize });
              }
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] text-xs font-semibold cursor-pointer transition-colors ${
              viewMode === 'flat'
                ? 'bg-card text-text shadow-xs'
                : 'text-muted hover:text-text'
            }`}
          >
            <LayoutList size={13} />
            Flat List
          </button>
        </div>

        <button
          type="submit"
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-[var(--btn-radius)] bg-primary hover:bg-primary-hover text-white text-sm font-semibold cursor-pointer"
        >
          <Search size={14} />
          Search
        </button>
      </form>

      {loading ? (
        <div className="bg-card rounded-2xl border border-border shadow-card py-10 text-center text-sm text-muted">
          Loading leads...
        </div>
      ) : leads.length === 0 ? (
        <div className="bg-card rounded-2xl border border-border shadow-card py-10 text-center text-sm text-muted">
          No leads found.
        </div>
      ) : viewMode === 'grouped' ? (
        <div className="space-y-4">
          {tenantGroups.map((group) => {
            const isCollapsed = !!collapsedTenants[group.key];
            const pager = getTenantPager(group.key);
            const totalTenantPages = Math.max(1, Math.ceil(group.leads.length / pager.pageSize));
            const safeTenantPage = Math.min(pager.page, totalTenantPages);
            const pagedGroupLeads = group.leads.slice(
              (safeTenantPage - 1) * pager.pageSize,
              safeTenantPage * pager.pageSize
            );
            return (
              <div
                key={group.key}
                className="bg-card rounded-2xl border border-border shadow-card overflow-hidden"
              >
                <button
                  type="button"
                  onClick={() => toggleTenantCollapse(group.key)}
                  className="w-full px-4 sm:px-5 py-3 sm:py-3.5 bg-table-head border-b border-border flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 sm:gap-3 text-left cursor-pointer hover:bg-table-row-hover transition-colors"
                >
                  <div className="flex items-center gap-2 min-w-0 flex-wrap">
                    {isCollapsed ? (
                      <ChevronRight size={16} className="text-muted shrink-0" />
                    ) : (
                      <ChevronDown size={16} className="text-muted shrink-0" />
                    )}
                    <Building2 size={16} className="text-primary shrink-0" />
                    <span className="font-bold text-sm text-text break-words">
                      {group.clientName}
                    </span>
                    <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-soft text-primary-text shrink-0 whitespace-nowrap">
                      {group.totalCount != null && group.totalCount > group.leads.length
                        ? `${group.leads.length} of ${group.totalCount} leads`
                        : `${group.leads.length} ${group.leads.length === 1 ? 'lead' : 'leads'}`}
                    </span>
                  </div>
                  <div className="text-xs font-semibold text-text-secondary shrink-0 pl-6 sm:pl-0">
                    Total Value: ₹{group.totalAmount.toLocaleString('en-IN')}
                  </div>
                </button>

                {!isCollapsed && (
                  <>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-border text-[11px] font-bold uppercase tracking-wider text-muted">
                            <th className="py-3 px-5">Lead</th>
                            <th className="py-3 px-4">Stage</th>
                            <th className="py-3 px-4">Value</th>
                            <th className="py-3 px-4">Owner</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border-subtle text-sm">
                          {pagedGroupLeads.map((l) => renderLeadRow(l, false))}
                        </tbody>
                      </table>
                    </div>
                    <div className="border-t border-border-subtle px-3">
                      <Pagination
                        total={group.leads.length}
                        page={safeTenantPage}
                        pageSize={pager.pageSize}
                        pageSizeOptions={[5, 10, 20, 50]}
                        onPageSizeChange={(sz) =>
                          setTenantPager(group.key, { pageSize: sz, page: 1 })
                        }
                        onChange={(nextPage) => setTenantPager(group.key, { page: nextPage })}
                      />
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="bg-card rounded-2xl border border-border shadow-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-table-head border-b border-border text-[11px] font-bold uppercase tracking-wider text-muted">
                  <th className="py-3.5 px-5">Lead</th>
                  <th className="py-3.5 px-4">Tenant</th>
                  <th className="py-3.5 px-4">Stage</th>
                  <th className="py-3.5 px-4">Value</th>
                  <th className="py-3.5 px-4">Owner</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle text-sm">
                {leads.map((l) => renderLeadRow(l, true))}
              </tbody>
            </table>
          </div>
          <div className="border-t border-border-subtle px-3">
            <Pagination
              total={totalLeads}
              page={flatPage}
              pageSize={flatPageSize}
              pageSizeOptions={[10, 20, 50, 100]}
              onPageSizeChange={(sz) => {
                setFlatPageSize(sz);
                setFlatPage(1);
                load({ mode: 'flat', page: 1, pageSize: sz });
              }}
              onChange={(nextPage) => {
                setFlatPage(nextPage);
                load({ mode: 'flat', page: nextPage, pageSize: flatPageSize });
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
