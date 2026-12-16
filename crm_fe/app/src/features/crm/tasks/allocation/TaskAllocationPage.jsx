import Pagination from '../../../../components/ui/Pagination';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Plus, Search, RotateCcw, Eye, Trash2, ChevronUp, ChevronDown, ChevronsUpDown, CalendarClock, ListFilter, AlertTriangle, ClipboardList, Clock, Activity, CheckCircle2, Users, BarChart3 } from 'lucide-react';
import AssignTaskModal from './AssignTaskModal';
import InfoBanner from '../../common/InfoBanner';
import KpiCard from '../../../../components/ui/KpiCard';
import { useAppStore } from '../../../../stores/appStore';
import { canOpenPath } from '../../../../utils/navAccess';
import { describeError } from '../../../../services/crmSync';
import { useCrmStore } from '../../../../stores/crmStore';
import { parseDateTime, toISODate } from '../../../../utils/dateUtils';
import { taskDisplayStatus, normaliseTaskStatus } from '../../common/crmTaskStatus';
import PageHeader from '../../../../components/ui/PageHeader';
import {
  useAllocationTasks,
  useCanManageAllocations,
  useCanViewAllCrmTasks,
  createAllocation,
  deleteAllocation,
  formatDeadline,
  EMPLOYEES,
  STATUSES,
  useDepartmentOptions,
} from './taskAllocationStore';

function initials(name) {
  if (!name) return '?';
  return name.split(' ').map((p) => p[0]).join('').slice(0, 2).toUpperCase();
}

function priorityStyle(priority) {
  if (priority === 'High') return 'bg-rose-50 text-rose-600 border-rose-200';
  if (priority === 'Low') return 'bg-emerald-50 text-emerald-600 border-emerald-200';
  return 'bg-amber-50 text-amber-600 border-amber-200';
}

function priorityDot(priority) {
  if (priority === 'High') return 'bg-rose-500';
  if (priority === 'Low') return 'bg-emerald-500';
  return 'bg-amber-500';
}

function statusStyle(status) {
  if (status === 'Overdue') return 'bg-rose-50 text-rose-600 border-rose-200';
  if (status === 'Completed') return 'bg-emerald-50 text-emerald-600 border-emerald-200';
  if (status === 'In Progress') return 'bg-sky-50 text-sky-600 border-sky-200';
  return 'bg-slate-100 text-slate-500 border-slate-200';
}

function statusDot(status) {
  if (status === 'Overdue') return 'bg-rose-500';
  if (status === 'Completed') return 'bg-emerald-500';
  if (status === 'In Progress') return 'bg-sky-500';
  return 'bg-slate-400';
}

/**
 * A lead task's status in this page's Pending / In Progress / Completed filter
 * terms. What is *shown* goes through the shared CRM vocabulary
 * (taskDisplayStatus): "Pending" reads as "Open", and an open task past its
 * deadline reads "Overdue" — the same words the Tasks list and Dashboard use
 * (BUG-033).
 */
const LEAD_TASK_STATUS = { Open: 'Pending', Waiting: 'Pending', 'In Progress': 'In Progress', Completed: 'Completed' };

/** A CRM lead task as a row of this table, beside the allocations. */
/** The task's deadline: its `extra.dueAt` (date and time, DD/MM/YYYY) when set, else its due date. */
function taskDeadline(task) {
  const due = parseDateTime(task.extra?.dueAt);
  if (due) return due.toISOString();
  return toISODate(task.dueDate) || '';
}

function leadTaskRow(task) {
  return {
    id: `lead-task-${task.id}`,
    kind: 'lead',
    leadId: task.leadId,
    leadNumber: task.leadNumber || '',
    leadName: task.leadName || task.lead || '',
    title: task.title,
    assignee: task.assigneeName || task.extra?.allocationStatus || 'Unassigned',
    assignedBy: task.createdByName || (task.source === 'Created by Lead Stage Automation' ? 'Lead Stage Automation' : '—'),
    department: task.department || '',
    priority: task.priority || 'Medium',
    deadline: taskDeadline(task),
    status: LEAD_TASK_STATUS[task.status] || task.status,
  };
}

/** The list's search, filters, sort and page, kept for the tab so Back from a task returns to them. */
const LIST_STATE_KEY = 'taskAllocationListV1';

function readListState() {
  try {
    return JSON.parse(sessionStorage.getItem(LIST_STATE_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

const selectCls = 'w-full h-11 px-3.5 bg-slate-50/60 border border-slate-200 rounded-xl text-[13px] font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 focus:bg-white transition cursor-pointer';

export default function TaskAllocationPage() {
  const navigate = useNavigate();
  const allocations = useAllocationTasks();
  const crmTasks = useCrmStore((s) => s.tasks);
  // Allocations plus every lead task. The server already sends each user only
  // the tasks assigned to them (or by them); admins get them all.
  const tasks = useMemo(() => [
    ...allocations,
    ...crmTasks.filter((t) => t.leadId && t.status !== 'Cancelled').map(leadTaskRow),
  ], [allocations, crmTasks]);
  const canManage = useCanManageAllocations();
  const canViewAll = useCanViewAllCrmTasks();
  const departmentOptions = useDepartmentOptions();
  const showToast = useAppStore((s) => s.showToast);
  const permissions = useAppStore((s) => s.permissions) || [];
  const currentUser = useAppStore((s) => s.currentUser);
  const planFeatures = useAppStore((s) => s.planFeatures);
  const canOpenCallingPools = canOpenPath('/crm/tasks/calling-pools', permissions, currentUser, planFeatures);
  const canOpenCallingReport = canOpenPath('/crm/tasks/calling-report', permissions, currentUser, planFeatures);
  const [saved] = useState(readListState);
  const [statusFilter, setStatusFilter] = useState(saved.statusFilter || 'Any');
  const [assigneeFilter, setAssigneeFilter] = useState(saved.assigneeFilter || 'Anyone');
  const [deptFilter, setDeptFilter] = useState(saved.deptFilter || 'Any');
  const [draftStatus, setDraftStatus] = useState(saved.statusFilter || 'Any');
  const [draftAssignee, setDraftAssignee] = useState(saved.assigneeFilter || 'Anyone');
  const [draftDept, setDraftDept] = useState(saved.deptFilter || 'Any');
  const [search, setSearch] = useState(saved.search || '');
  const [perPage, setPerPage] = useState(saved.perPage || 10);
  const [page, setPage] = useState(saved.page || 1);
  const [sortKey, setSortKey] = useState(saved.sortKey || '');
  const [sortDir, setSortDir] = useState(saved.sortDir || 'asc');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [deleteId, setDeleteId] = useState(null);
  const [showFilters, setShowFilters] = useState(false);

  // A changed filter starts from page 1 -- but not on the first render, which
  // has just restored the page the user left from.
  const restoring = useRef(true);
  useEffect(() => {
    if (restoring.current) {
      restoring.current = false;
      return;
    }
    setPage(1);
  }, [statusFilter, assigneeFilter, deptFilter, search, perPage]);

  useEffect(() => {
    try {
      sessionStorage.setItem(LIST_STATE_KEY, JSON.stringify({
        statusFilter, assigneeFilter, deptFilter, search, perPage, page, sortKey, sortDir,
      }));
    } catch { /* ignore */ }
  }, [statusFilter, assigneeFilter, deptFilter, search, perPage, page, sortKey, sortDir]);

  const assigneeOptions = useMemo(() => [...new Set([...EMPLOYEES.map((e) => e.name), ...tasks.map((t) => t.assignee)].filter(Boolean))], [tasks]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const out = tasks.filter((t) => {
      if (statusFilter !== 'Any' && t.status !== statusFilter) return false;
      if (assigneeFilter !== 'Anyone' && t.assignee !== assigneeFilter) return false;
      if (deptFilter !== 'Any' && t.department !== deptFilter) return false;
      if (q && !`${t.title} ${t.assignee} ${t.assignedBy} ${t.department} ${t.leadNumber || ''} ${t.leadName || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
    if (!sortKey) return out;
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...out].sort((a, b) => {
      const av = String(a[sortKey] ?? '').toLowerCase();
      const bv = String(b[sortKey] ?? '').toLowerCase();
      if (av < bv) return -1 * dir;
      if (av > bv) return 1 * dir;
      return 0;
    });
  }, [tasks, statusFilter, assigneeFilter, deptFilter, search, sortKey, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / perPage));
  const safePage = Math.min(page, totalPages);
  const pageItems = filtered.slice((safePage - 1) * perPage, safePage * perPage);
  const startRow = filtered.length === 0 ? 0 : (safePage - 1) * perPage + 1;
  const endRow = (safePage - 1) * perPage + pageItems.length;

  function toggleSort(key) {
    if (sortKey !== key) {
      setSortKey(key);
      setSortDir('asc');
      return;
    }
    setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
  }

  function sortIcon(key) {
    if (sortKey !== key) return <ChevronsUpDown size={13} className="text-slate-300" />;
    return sortDir === 'asc' ? <ChevronUp size={13} className="text-blue-600" /> : <ChevronDown size={13} className="text-blue-600" />;
  }

  function applyFilters() {
    setStatusFilter(draftStatus);
    setAssigneeFilter(draftAssignee);
    setDeptFilter(draftDept);
  }

  function resetFilters() {
    setDraftStatus('Any');
    setDraftAssignee('Anyone');
    setDraftDept('Any');
    setStatusFilter('Any');
    setAssigneeFilter('Anyone');
    setDeptFilter('Any');
    setSearch('');
  }

  async function handleCreate(data) {
    setIsModalOpen(false);
    try {
      // The server records who assigned it and writes the first audit line.
      await createAllocation({ ...data, status: 'Pending' });
    } catch (err) {
      showToast?.(`Task not assigned — ${describeError(err)}`);
    }
  }

  async function confirmDelete() {
    if (!deleteId) return;
    const id = deleteId;
    setDeleteId(null);
    try {
      await deleteAllocation(id);
    } catch (err) {
      showToast?.(`Task not deleted — ${describeError(err)}`);
    }
  }

  // The task name and the eye icon open the same detail screen, for an
  // allocation and a lead task (`lead-task-<id>`) alike.
  function openDetail(row) {
    navigate(`/crm/tasks/allocation/${encodeURIComponent(row.id)}`);
  }

  const hasActiveFilters = statusFilter !== 'Any' || assigneeFilter !== 'Anyone' || deptFilter !== 'Any' || search.trim() !== '';
  const activeFilterCount = (statusFilter !== 'Any' ? 1 : 0) + (assigneeFilter !== 'Anyone' ? 1 : 0) + (deptFilter !== 'Any' ? 1 : 0);

  return (
    <section className="w-full space-y-4">
      <PageHeader
        title="Task Allocation"
        breadcrumb={[{ label: 'CRM', path: '/crm/dashboard' }, { label: 'Tasks', path: '/crm/tasks' }, { label: 'Task Allocation' }]}
        subtitle={(
          <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-soft border border-border text-[11px] font-semibold text-text-secondary">{filtered.length} tasks</span>
        )}
        actions={canManage ? (
          <div className="flex flex-wrap items-center gap-2">
            {canOpenCallingPools && (
              <Link to="/crm/tasks/calling-pools" className="btn-outline h-9 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5">
                <Users size={14} /> Calling Pools
              </Link>
            )}
            {canOpenCallingReport && (
              <Link to="/crm/tasks/calling-report" className="btn-outline h-9 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5">
                <BarChart3 size={14} /> Calling Report
              </Link>
            )}
            <button
              type="button"
              onClick={() => setIsModalOpen(true)}
              className="btn-primary h-9 px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs cursor-pointer"
            >
              <Plus size={15} strokeWidth={2.5} />
              Assign Task
            </button>
          </div>
        ) : null}
      />

      <InfoBanner
        storageKey="taskAllocationInfoBannerV1"
        title="Why use Task Allocation?"
        text="Assign tasks to team members, set priorities and deadlines, and track progress in one place. Filter by assignee, department or status to review workloads, then open a task to view its details and activity."
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard label="Total Tasks" value={tasks.length} icon={ClipboardList} tone="blue" />
        <KpiCard label="Open" value={tasks.filter((task) => task.status === 'Pending').length} icon={Clock} tone="amber" />
        <KpiCard label="In Progress" value={tasks.filter((task) => task.status === 'In Progress').length} icon={Activity} tone="purple" />
        <KpiCard label="Completed" value={tasks.filter((task) => task.status === 'Completed').length} icon={CheckCircle2} tone="emerald" />
      </div>

      {showFilters && (
      <div className="bg-card rounded-xl border border-border shadow-xs p-3 sm:p-4">
        <div className="grid grid-cols-1 md:grid-cols-[1fr_1fr_1fr_auto] gap-3.5 items-end">
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1.5">Status</label>
            <select value={draftStatus} onChange={(e) => setDraftStatus(e.target.value)} className={selectCls}>
              <option value="Any">All statuses</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>{normaliseTaskStatus(s)}</option>
              ))}
            </select>
          </div>
          {canViewAll && (
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1.5">Assignee</label>
            <select value={draftAssignee} onChange={(e) => setDraftAssignee(e.target.value)} className={selectCls}>
              <option value="Anyone">All members</option>
              {assigneeOptions.map((a) => (
                <option key={a} value={a}>{a}</option>
              ))}
            </select>
          </div>
          )}
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1.5">Department</label>
            <select value={draftDept} onChange={(e) => setDraftDept(e.target.value)} className={selectCls}>
              <option value="Any">All departments</option>
              {departmentOptions.map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={applyFilters} className="btn-primary h-9 px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer">
              <Search size={15} strokeWidth={2.5} />
              Apply Filters
            </button>
            <button type="button" onClick={resetFilters} title="Reset filters" aria-label="Reset filters" className="h-9 w-9 grid place-items-center bg-card hover:bg-soft text-muted hover:text-text border border-border rounded-xl transition cursor-pointer">
              <RotateCcw size={15} />
            </button>
          </div>
        </div>
      </div>
      )}

      <div className="bg-card rounded-xl border border-border shadow-xs overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-border-subtle">
          <div>
            <h2 className="text-sm font-bold text-slate-900">Assigned Tasks</h2>
            <p className="mt-1 text-xs text-slate-500">Review ownership, priorities and progress across your team.</p>
          </div>
          {hasActiveFilters && (
            <button type="button" onClick={resetFilters} className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 hover:text-blue-700">
              <RotateCcw size={14} /> Clear filters
            </button>
          )}
        </div>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-3 border-b border-border-subtle bg-card-alt">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => setShowFilters((v) => !v)}
              aria-expanded={showFilters}
              className={`h-9 px-3.5 inline-flex items-center gap-2 text-xs font-semibold rounded-xl border transition cursor-pointer ${showFilters || hasActiveFilters ? 'bg-[var(--primary)] border-[var(--primary)] text-white shadow-xs' : 'bg-card border-border text-text-secondary hover:border-primary/40'}`}
            >
              <ListFilter size={15} />
              Filters
              {activeFilterCount > 0 && (
                <span className={`min-w-5 h-5 px-1 grid place-items-center rounded-full text-[11px] font-bold ${showFilters ? 'bg-white/25 text-white' : 'bg-blue-600 text-white'}`}>{activeFilterCount}</span>
              )}
              <ChevronDown size={14} className={`transition-transform ${showFilters ? 'rotate-180' : ''}`} />
            </button>

          </div>
          <div className="relative w-full sm:w-80">
            <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search tasks or team members"
              placeholder="Search tasks, people..."
              className="w-full h-9 pl-10 pr-4 bg-card border border-border rounded-xl text-[13px] text-text placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-[13px] border-collapse min-w-[1040px]">
            <thead>
              <tr className="bg-table-head border-b border-border text-[11px] font-semibold text-text-secondary uppercase tracking-wider whitespace-nowrap">
                <th className="px-4 py-2.5">
                  <button type="button" onClick={() => toggleSort('leadNumber')} className="inline-flex items-center gap-1.5 uppercase tracking-wider hover:text-primary transition cursor-pointer">Lead ID {sortIcon('leadNumber')}</button>
                </th>
                <th className="px-4 py-2.5">
                  <button type="button" onClick={() => toggleSort('title')} className="inline-flex items-center gap-1.5 uppercase tracking-wider hover:text-primary transition cursor-pointer">Task {sortIcon('title')}</button>
                </th>
                <th className="px-4 py-2.5">
                  <button type="button" onClick={() => toggleSort('assignee')} className="inline-flex items-center gap-1.5 uppercase tracking-wider hover:text-primary transition cursor-pointer">Assignee {sortIcon('assignee')}</button>
                </th>
                <th className="px-4 py-2.5">
                  <button type="button" onClick={() => toggleSort('assignedBy')} className="inline-flex items-center gap-1.5 uppercase tracking-wider hover:text-primary transition cursor-pointer">Assigned By {sortIcon('assignedBy')}</button>
                </th>
                <th className="px-4 py-2.5">
                  <button type="button" onClick={() => toggleSort('priority')} className="inline-flex items-center gap-1.5 uppercase tracking-wider hover:text-primary transition cursor-pointer">Priority {sortIcon('priority')}</button>
                </th>
                <th className="px-4 py-2.5">
                  <button type="button" onClick={() => toggleSort('deadline')} className="inline-flex items-center gap-1.5 uppercase tracking-wider hover:text-primary transition cursor-pointer">Deadline {sortIcon('deadline')}</button>
                </th>
                <th className="px-4 py-2.5">
                  <button type="button" onClick={() => toggleSort('status')} className="inline-flex items-center gap-1.5 uppercase tracking-wider hover:text-primary transition cursor-pointer">Status {sortIcon('status')}</button>
                </th>
                <th className="px-4 py-2.5 text-right sticky right-0 bg-table-head shadow-[-6px_0_6px_-6px_rgba(15,23,42,0.18)]">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {pageItems.map((t) => {
                const shownStatus = taskDisplayStatus({ status: t.status, dueDate: t.deadline });
                const overdue = shownStatus === 'Overdue';
                return (
                  <tr key={t.id} className="hover:bg-card-hover transition-colors group">
                    <td className="px-4 py-3 whitespace-nowrap">
                      {t.leadNumber && t.leadId
                        ? <Link to={`/crm/leads/${encodeURIComponent(t.leadId)}`} className="font-semibold text-blue-600 hover:underline">{t.leadNumber}</Link>
                        : t.leadNumber
                        ? <span className="font-semibold text-slate-700">{t.leadNumber}</span>
                        : <span className="text-slate-300">—</span>}
                    </td>
                    <td className="px-4 py-3">
                      <button type="button" onClick={() => openDetail(t)} className="flex items-start gap-3 text-left w-full">
                        <span className="w-8 h-8 shrink-0 grid place-items-center rounded-lg bg-blue-50 border border-blue-100 text-[12px] font-bold text-blue-600">
                          {initials(t.title)}
                        </span>
                        <span className="min-w-0">
                          <span className="block font-bold text-slate-800 group-hover:text-blue-700 text-[13px] leading-snug truncate transition">{t.title}</span>
                          <span className="block text-xs text-muted mt-0.5 font-medium">
                            {t.kind === 'lead' ? `Lead task · ${t.leadName}` : t.department}
                          </span>
                        </span>
                      </button>
                    </td>
                    <td className="px-4 py-3">
                      <span className="inline-flex items-center gap-2 min-w-0">
                        <span className="w-7 h-7 shrink-0 grid place-items-center rounded-full bg-blue-50 border border-blue-100 text-[11px] font-extrabold text-blue-700">{initials(t.assignee)}</span>
                        <span className="text-slate-600 font-medium truncate">{t.assignee}</span>
                      </span>
                    </td>
                    <td className="px-4 py-3 text-text-secondary font-medium whitespace-nowrap">{t.assignedBy}</td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold border ${priorityStyle(t.priority)}`}>
                        <span className={`w-1.5 h-1.5 rounded-full ${priorityDot(t.priority)}`} />
                        {t.priority}
                      </span>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {t.deadline ? (
                        <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${overdue ? 'text-rose-600' : 'text-text-secondary'}`}>
                          <CalendarClock size={14} className={overdue ? 'text-rose-400' : 'text-slate-300'} />
                          {formatDeadline(t.deadline)}
                        </span>
                      ) : (
                        <span className="text-xs text-muted italic font-medium">No deadline</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold border ${statusStyle(shownStatus)}`}>
                        <span className={`w-1.5 h-1.5 rounded-full ${statusDot(shownStatus)}`} />
                        {shownStatus}
                      </span>
                    </td>
                    <td className="px-4 py-3 sticky right-0 bg-card group-hover:bg-card-hover shadow-[-6px_0_6px_-6px_rgba(15,23,42,0.18)]">
                      <div className="flex items-center justify-end gap-1.5">
                        <button type="button" onClick={() => openDetail(t)} title="View details" aria-label={`View ${t.title}`} className="w-8 h-8 grid place-items-center bg-card text-muted hover:text-blue-600 hover:border-blue-200 hover:bg-blue-50 border border-slate-200 rounded-lg transition">
                          <Eye size={15} />
                        </button>
                        {canManage && t.kind !== 'lead' && (
                          <button type="button" onClick={() => setDeleteId(t.id)} title="Delete task" aria-label={`Delete ${t.title}`} className="w-8 h-8 grid place-items-center bg-card text-muted hover:text-rose-600 hover:border-rose-200 hover:bg-rose-50 border border-slate-200 rounded-lg transition">
                            <Trash2 size={15} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {pageItems.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-5 py-14 text-center">
                    <div className="mx-auto w-11 h-11 grid place-items-center rounded-2xl bg-slate-50 border border-slate-100 text-slate-300 mb-3">
                      <Search size={18} />
                    </div>
                    <p className="text-[13px] font-semibold text-slate-600">No tasks found</p>
                    <p className="text-xs text-slate-400 mt-1">Try adjusting your filters or search.</p>
                    {hasActiveFilters && (
                      <button type="button" onClick={resetFilters} className="mt-3 text-xs font-semibold text-blue-600 hover:underline">Clear all filters</button>
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <p className="table-scroll-hint">Scroll sideways to see every column.</p>

        <div className="border-t border-slate-100 bg-slate-50/50">
          <Pagination
            total={filtered.length}
            page={safePage}
            pageSize={perPage}
            pageSizeOptions={[10, 20, 50, 100]}
            onPageSizeChange={(sz) => { setPerPage(sz); setPage(1); }}
            onChange={setPage}
          />
        </div>
      </div>

      {/* Keyed so each opening starts from a blank form. */}
      <AssignTaskModal key={isModalOpen ? 'open' : 'closed'} isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} onSubmit={handleCreate} />

      {deleteId && (
        <div className="fixed inset-0 bg-slate-900/45 backdrop-blur-[2px] flex items-center justify-center z-[70] p-2 sm:p-4" onClick={() => setDeleteId(null)}>
          <div onClick={(e) => e.stopPropagation()} className="bg-white rounded-2xl shadow-2xl w-full max-w-sm border border-slate-200 p-4 sm:p-6">
            <div className="w-10 h-10 grid place-items-center rounded-xl bg-rose-50 border border-rose-100 text-rose-500 mb-3">
              <AlertTriangle size={18} />
            </div>
            <h2 className="text-[15px] font-extrabold text-slate-900">Delete this task?</h2>
            <p className="text-[13px] text-slate-500 mt-1 leading-relaxed">This action cannot be undone. The task will be permanently removed.</p>
            <div className="flex items-center justify-end gap-2 mt-5">
              <button type="button" onClick={() => setDeleteId(null)} className="h-9 px-4 bg-white hover:bg-slate-50 text-slate-600 text-[13px] font-semibold rounded-xl border border-slate-200 transition">Cancel</button>
              <button type="button" onClick={confirmDelete} className="h-9 px-4 bg-rose-600 hover:bg-rose-700 active:scale-[0.98] text-white text-[13px] font-semibold rounded-xl shadow-sm shadow-rose-600/25 transition">Delete</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
