import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, ClipboardList, Clock, Download, RotateCcw, Search, Settings2 } from 'lucide-react';
import PageHeader from '../../../components/ui/PageHeader';
import KpiCard from '../../../components/ui/KpiCard';
import Pagination from '../../../components/ui/Pagination';
import { useAppStore } from '../../../stores/appStore';
import { useCrmStore } from '../../../stores/crmStore';
import { describeError } from '../../../services/crmSync';
import { exportToCSV } from '../../../services/exportUtils';
import { downloadXlsx } from '../../../services/pmsQualitySync';
import { fetchCallingReport, listCallingPools } from '../../../services/crmCallingService';
import { loadEmployees } from '../tasks/allocation/taskAllocationStore';

const selectCls = 'w-full h-10 px-3 bg-card border border-border rounded-lg text-[13px] text-text focus:outline-none focus:border-blue-500';
const EMPTY_FILTERS = { date_from: '', date_to: '', poolId: '', userId: '', scope: 'pool' };

/**
 * CRM Calling Report (upgrade spec section 3): employee-wise allocated,
 * completed, pending and overdue calling tasks.
 */
export default function CallingReportPage() {
  const showToast = useAppStore((s) => s.showToast);
  const permissions = useAppStore((s) => s.permissions) || [];
  const canConfigure = ['manage_calling_pool', 'manage_pipeline', 'assign_task', 'manage_task_allocation', '*'].some((p) => permissions.includes(p));
  const teamMembers = useCrmStore((s) => s.teamMembers);
  const employees = useMemo(() => loadEmployees(), [teamMembers]); // eslint-disable-line react-hooks/exhaustive-deps

  const [draft, setDraft] = useState(EMPTY_FILTERS);
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [pools, setPools] = useState([]);
  const [data, setData] = useState({ results: [], totals: {} });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  useEffect(() => {
    listCallingPools().then((body) => setPools(body?.results || [])).catch(() => setPools([]));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const body = await fetchCallingReport(filters);
      setData({ results: body?.results || [], totals: body?.totals || {} });
    } catch (err) {
      setError(describeError(err));
    } finally {
      setLoading(false);
    }
  }, [filters]);

  useEffect(() => { load(); }, [load]);

  const totalPages = Math.max(1, Math.ceil(data.results.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageResults = data.results.slice((safePage - 1) * pageSize, safePage * pageSize);

  useEffect(() => { setPage(1); }, [filters, pageSize]);
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);

  const totals = data.totals || {};

  function handleExport() {
    if (!data.results.length) {
      showToast?.('Nothing to export.');
      return;
    }
    exportToCSV(
      'CRM_Calling_Report',
      ['Employee', 'Allocated', 'Completed', 'Pending', 'Overdue', 'Completion %'],
      data.results.map((r) => [r.employee, r.allocated, r.completed, r.pending, r.overdue, `${r.completionRatePct}%`]),
    );
  }

  const update = (key, value) => setDraft((d) => ({ ...d, [key]: value }));

  return (
    <section className="w-full space-y-4">
      <PageHeader
        title="CRM Calling Report"
        breadcrumb={[{ label: 'CRM', path: '/crm/dashboard' }, { label: 'Task Allocation', path: '/crm/tasks/allocation' }, { label: 'Calling Report' }]}
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            {canConfigure && (
              <Link to="/crm/tasks/calling-pools" className="btn-outline h-9 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5">
                <Settings2 size={14} /> Calling Pools
              </Link>
            )}
            <button type="button" onClick={handleExport} className="btn-outline h-9 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5">
              <Download size={14} /> Export CSV
            </button>
            <button
              type="button"
              onClick={() => downloadXlsx('/crm/calling-report/', filters, 'crm-calling-report.xlsx').catch((err) => showToast?.(describeError(err)))}
              className="btn-primary h-9 px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Download size={14} /> Export Excel
            </button>
          </div>
        )}
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard label="Allocated" value={totals.allocated ?? 0} icon={ClipboardList} tone="blue" loading={loading} />
        <KpiCard label="Completed" value={totals.completed ?? 0} icon={CheckCircle2} tone="emerald" loading={loading} />
        <KpiCard label="Pending" value={totals.pending ?? 0} icon={Clock} tone="amber" loading={loading} />
        <KpiCard label="Overdue" value={totals.overdue ?? 0} icon={AlertTriangle} tone="rose" loading={loading} />
      </div>

      <div className="bg-card rounded-xl border border-border shadow-xs p-3 sm:p-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_1fr_1fr_auto] gap-3 items-end">
          <div>
            <label className="block text-xs font-semibold text-text-secondary mb-1.5" htmlFor="cr-from">From</label>
            <input id="cr-from" type="date" className={selectCls} value={draft.date_from} onChange={(e) => update('date_from', e.target.value)} />
          </div>
          <div>
            <label className="block text-xs font-semibold text-text-secondary mb-1.5" htmlFor="cr-to">To</label>
            <input id="cr-to" type="date" className={selectCls} value={draft.date_to} onChange={(e) => update('date_to', e.target.value)} />
          </div>
          <div>
            <label className="block text-xs font-semibold text-text-secondary mb-1.5" htmlFor="cr-pool">Calling pool</label>
            <select id="cr-pool" className={selectCls} value={draft.poolId} onChange={(e) => update('poolId', e.target.value)}>
              <option value="">All pools</option>
              {pools.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-text-secondary mb-1.5" htmlFor="cr-user">Employee</label>
            <select id="cr-user" className={selectCls} value={draft.userId} onChange={(e) => update('userId', e.target.value)}>
              <option value="">All employees</option>
              {employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-text-secondary mb-1.5" htmlFor="cr-scope">Tasks</label>
            <select id="cr-scope" className={selectCls} value={draft.scope} onChange={(e) => update('scope', e.target.value)}>
              <option value="pool">Calling tasks (pool task types)</option>
              <option value="all">All CRM tasks</option>
            </select>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setFilters(draft)} className="btn-primary h-10 px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5">
              <Search size={14} /> Apply
            </button>
            <button type="button" onClick={() => { setDraft(EMPTY_FILTERS); setFilters(EMPTY_FILTERS); }} aria-label="Reset filters" className="h-10 w-10 grid place-items-center border border-border rounded-xl text-muted hover:text-text">
              <RotateCcw size={14} />
            </button>
          </div>
        </div>
      </div>

      {error && <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">{error}</p>}

      <div className="bg-card rounded-xl border border-border shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[13px] border-collapse min-w-[640px]">
            <thead>
              <tr className="bg-table-head border-b border-border text-[11px] font-semibold text-text-secondary uppercase tracking-wider">
                <th className="px-4 py-2.5">Employee</th>
                <th className="px-4 py-2.5 text-right">Allocated</th>
                <th className="px-4 py-2.5 text-right">Completed</th>
                <th className="px-4 py-2.5 text-right">Pending</th>
                <th className="px-4 py-2.5 text-right">Overdue</th>
                <th className="px-4 py-2.5 text-right">Completion %</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {pageResults.map((row) => (
                <tr key={row.userId || 'unassigned'} className="hover:bg-card-hover">
                  <td className="px-4 py-2.5 font-semibold text-text">{row.employee}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{row.allocated}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-emerald-700">{row.completed}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-amber-700">{row.pending}</td>
                  <td className={`px-4 py-2.5 text-right tabular-nums ${row.overdue ? 'text-rose-600 font-semibold' : ''}`}>{row.overdue}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{row.completionRatePct}%</td>
                </tr>
              ))}
              {!loading && data.results.length === 0 && (
                <tr><td colSpan={6} className="px-4 py-10 text-center text-xs text-muted">No calling tasks match these filters.</td></tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="border-t border-border-subtle px-3">
          <Pagination
            total={data.results.length}
            page={safePage}
            pageSize={pageSize}
            pageSizeOptions={[10, 20, 50, 100]}
            onPageSizeChange={(sz) => { setPageSize(sz); setPage(1); }}
            onChange={setPage}
          />
        </div>
      </div>
    </section>
  );
}
