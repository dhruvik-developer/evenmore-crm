import CrmKpiCard from '../common/CrmKpiCard';
import { Link } from 'react-router-dom';
import { useState, useMemo, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Calendar, User, Search, CheckCircle2, AlertTriangle, ArrowUpDown, ArrowUp, ArrowDown, Clock, Users, UserPlus, TrendingUp, IndianRupee, Plus } from 'lucide-react';
import PageHeader from '../../../components/ui/PageHeader';
import DataTable from '../../../components/ui/DataTable';
import StatusBadge from '../../../components/ui/StatusBadge';
import StatCard from '../../../components/ui/StatCard';
import {
  CRM_EVENT,
  TASK_SOURCE_AUTOMATION,
} from '../../../services/leadStageAutomation';
import { completeTaskWithOutcome, resolveLeadForTask, NEXT_ACTION_LABELS } from '../../../services/taskCompletionService';
import CompleteTaskModal from './CompleteTaskModal';
import { useCrmStore } from '../../../stores/crmStore';
import { useAppStore } from '../../../stores/appStore';
import { formatCurrency } from '../../../utils/currencyUtils';
import { computeCrmKpis } from '../common/crmKpis';
import { isTaskOpen, isTaskOverdue, normaliseTaskStatus, taskDisplayStatus, taskDueISO } from '../common/crmTaskStatus';
import { formatDateDDMMYYYY } from '../../../utils/dateUtils';
import { createAllocation, updateAllocation, useCanManageAllocations } from './allocation/taskAllocationStore';
import AssignTaskModal from './allocation/AssignTaskModal';
import { describeError } from '../../../services/crmSync';


const PRIORITY_OPTIONS = ['Low', 'Medium', 'High', 'Urgent'];
const STATUS_OPTIONS = ['Open', 'In Progress', 'Waiting', 'Completed'];

/** Map a Task Allocation record into the Tasks List row shape. */
function allocationTaskRow(allocation) {
  return {
    id: `allocation-${allocation.id}`,
    allocationId: allocation.id,
    isAllocation: true,
    leadNumber: '',
    leadId: null,
    lead: '',
    title: allocation.title || '',
    description: allocation.description || '',
    department: allocation.department || '',
    owner: allocation.assignee || 'Unassigned',
    assigneeName: allocation.assignee || 'Unassigned',
    dueDate: allocation.deadline ? formatDateDDMMYYYY(allocation.deadline) : '',
    deadline: allocation.deadline || '',
    priority: allocation.priority || 'Medium',
    status: normaliseTaskStatus(allocation.status),
    source: 'Task Allocation',
    createdAt: allocation.createdAt || '',
  };
}

export default function TasksPage() {
  const crmTasks = useCrmStore((s) => s.tasks);
  const crmStatus = useCrmStore((s) => s.status);
  const isLoading = Boolean(crmStatus?.loading && !crmStatus?.loaded);
  const taskAllocations = useCrmStore((s) => s.taskAllocations);
  const tasks = useMemo(
    () => [...crmTasks, ...taskAllocations.map(allocationTaskRow)],
    [crmTasks, taskAllocations]
  );
  const leads = useCrmStore((s) => s.leads);
  const deals = useCrmStore((s) => s.deals);
  const kpis = useMemo(() => {
    const currency = localStorage.getItem('evenmore_currency') || 'INR (₹)';
    // Same selector as the CRM Dashboard, Reports and Leads (BUG-030).
    const k = computeCrmKpis({ leads, tasks: crmTasks, deals });
    return {
      ...k,
      pipelineValue: formatCurrency(k.pipelineValue, currency, { noDecimals: true }),
      expected: formatCurrency(k.revenueExpected, currency),
    };
  }, [leads, crmTasks, deals]);
  const permissions = useAppStore((s) => s.permissions) || [];
  const canViewTasks = ['view_all_crm_tasks', 'view_own_crm_tasks', '*'].some((code) => permissions.includes(code));
  const canManage = useCanManageAllocations();
  const [activeStatus, setActiveStatus] = useState('All');
  const [search, setSearch] = useState('');
  const [sortField, setSortField] = useState('dueDate');
  const [sortDirection, setSortDirection] = useState('asc');
  const [isModalOpen, setIsModalOpen] = useState(false);

  // Complete Task Modal state
  const [completeTarget, setCompleteTarget] = useState(null);
  const [successToast, setSuccessToast] = useState('');

  const stats = [
    { label: 'Total Tasks', value: tasks.length.toString(), icon: 'file', tone: 'blue' },
    { label: 'Pending', value: tasks.filter(isTaskOpen).length.toString(), icon: 'clock', tone: 'amber' },
    { label: 'Urgent/High', value: tasks.filter((t) => t.priority === 'High' || t.priority === 'Urgent').length.toString(), icon: 'filter', tone: 'pink' },
    { label: 'Completed', value: tasks.filter((t) => t.status === 'Completed').length.toString(), icon: 'chart', tone: 'green' },
  ];

  async function toggleComplete(task) {
    // A completed task is final here; completing goes through the modal so
    // the server can apply the outcome and next action.
    if (task.status === 'Completed') return;
    if (task.isAllocation) {
      try {
        await updateAllocation(task.allocationId, { status: 'Completed' });
        setSuccessToast('Task completed.');
        window.setTimeout(() => setSuccessToast(''), 2500);
      } catch (err) {
        useAppStore.getState().showToast?.(`Task not completed — ${describeError(err)}`);
      }
      return;
    }
    const lead = resolveLeadForTask(task);
    setCompleteTarget({ task, lead });
  }

  async function handleComplete(outcome, nextAction, note, options = {}) {
    if (!completeTarget?.task) return { ok: false, message: 'No task selected.' };
    const result = await completeTaskWithOutcome({
      task: completeTarget.task,
      outcome,
      nextAction,
      note,
      ...options,
    });
    if (result.ok !== false) {
      setSuccessToast(result.message || 'Task completed successfully.');
      window.setTimeout(() => setSuccessToast(''), 2500);
    }
    return result;
  }

  function handleCompleteSuccess() {
    setCompleteTarget(null);
  }

  async function handleAssignTask(data) {
    setIsModalOpen(false);
    try {
      if (data.leadId) {
        const due = data.deadline ? new Date(data.deadline) : null;
        const hasValidDue = due && !Number.isNaN(due.getTime());
        const pad = (n) => String(n).padStart(2, '0');
        const dueAt = hasValidDue
          ? `${pad(due.getDate())}/${pad(due.getMonth() + 1)}/${due.getFullYear()}, ${pad(due.getHours())}:${pad(due.getMinutes())}`
          : undefined;
        await useCrmStore.getState().createTask({
          title: data.title,
          leadId: data.leadId,
          assigneeId: data.assigneeId,
          department: data.department,
          priority: data.priority,
          status: data.status || 'Open',
          dueDate: hasValidDue ? data.deadline : undefined,
          description: data.description,
          extra: {
            ...(dueAt ? { dueAt } : {}),
            ...(data.fileName ? { fileName: data.fileName } : {}),
          },
        });
      } else {
        const allocationStatus = data.status === 'In Progress' || data.status === 'Completed'
          ? data.status
          : 'Pending';
        await createAllocation({
          title: data.title,
          department: data.department,
          assigneeId: data.assigneeId,
          priority: data.priority === 'Urgent' ? 'High' : data.priority,
          deadline: data.deadline,
          status: allocationStatus,
          description: data.description,
          fileName: data.fileName,
        });
      }
      setSuccessToast('Task assigned successfully.');
      window.setTimeout(() => setSuccessToast(''), 2500);
    } catch (err) {
      useAppStore.getState().showToast?.(`Task not assigned — ${describeError(err)}`);
    }
  }

  function handleSort(field) {
    if (sortField === field) {
      setSortDirection((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDirection('asc');
    }
  }

  const filteredTasks = useMemo(() => {
    const filtered = tasks.filter((t) => {
      const matchesStatus =
        activeStatus === 'All' ||
        (activeStatus === 'Overdue' && isTaskOverdue(t)) ||
        (activeStatus === 'Forwarded' && Boolean(t.isForwarded)) ||
        (activeStatus !== 'Overdue' && activeStatus !== 'Forwarded' && t.status === activeStatus);
      const q = search.trim().toLowerCase();
      const matchesSearch =
        !q ||
        (t.title && String(t.title ?? '').toLowerCase().includes(q)) ||
        (t.lead && String(t.lead ?? '').toLowerCase().includes(q)) ||
        (t.leadNumber && String(t.leadNumber).toLowerCase().includes(q)) ||
        (t.owner && String(t.owner ?? '').toLowerCase().includes(q)) ||
        (t.department && String(t.department ?? '').toLowerCase().includes(q)) ||
        (t.source && String(t.source ?? '').toLowerCase().includes(q));
      return matchesStatus && matchesSearch;
    });

    return [...filtered].sort((a, b) => {
      const dir = sortDirection === 'asc' ? 1 : -1;
      if (sortField === 'dueDate') {
        // Due / open tasks always appear before closed (Completed / Cancelled) tasks.
        const openA = isTaskOpen(a);
        const openB = isTaskOpen(b);
        if (openA !== openB) return openA ? -1 : 1;

        const isoA = taskDueISO(a);
        const isoB = taskDueISO(b);
        if (Boolean(isoA) !== Boolean(isoB)) return isoA ? -1 : 1;
        if (isoA && isoB && isoA !== isoB) {
          return isoA.localeCompare(isoB) * dir;
        }
        const timeA = String(a.dueTime || '');
        const timeB = String(b.dueTime || '');
        if (timeA !== timeB) return timeA.localeCompare(timeB) * dir;

        return String(a.leadNumber || a.id || '').localeCompare(String(b.leadNumber || b.id || ''));
      }
      if (sortField === 'priority') {
        const weight = { Urgent: 4, High: 3, Medium: 2, Low: 1 };
        return ((weight[a.priority] || 0) - (weight[b.priority] || 0)) * dir;
      }
      const valA = String(a[sortField] || '').toLowerCase();
      const valB = String(b[sortField] || '').toLowerCase();
      if (valA < valB) return -1 * dir;
      if (valA > valB) return 1 * dir;
      return 0;
    });
  }, [tasks, activeStatus, search, sortField, sortDirection]);

  function renderSortIcon(field) {
    if (sortField !== field) return <ArrowUpDown size={12} className="opacity-50" />;
    return sortDirection === 'asc'
      ? <ArrowUp size={12} className="text-primary" />
      : <ArrowDown size={12} className="text-primary" />;
  }

  const columns = [
    {
      key: 'leadNumber',
      label: (
        <span
          onClick={() => handleSort('leadNumber')}
          className="inline-flex items-center gap-1 whitespace-nowrap cursor-pointer hover:text-primary"
        >
          Lead ID {renderSortIcon('leadNumber')}
        </span>
      ),
      // The Lead ID opens that lead's page.
      render: (val, row) => (val && row.leadId
        ? <Link to={`/crm/leads/${encodeURIComponent(row.leadId)}`} className="font-semibold text-blue-600 hover:underline whitespace-nowrap">{val}</Link>
        : val
          ? <span className="font-semibold text-slate-700 whitespace-nowrap">{val}</span>
          : <span className="text-slate-300">—</span>),
    },
    {
      key: 'title',
      label: (
        <span
          onClick={() => handleSort('title')}
          className="inline-flex items-center gap-1 whitespace-nowrap cursor-pointer hover:text-primary"
        >
          Task Title {renderSortIcon('title')}
        </span>
      ),
      render: (val, row) => {
        const isAuto = row.source === TASK_SOURCE_AUTOMATION || row.source === 'Created by Lead Stage Automation';
        const isUnassigned = row.owner === 'Unassigned' || !row.owner;

        return (
          <div className="space-y-1 min-w-[220px]">
            <div className="flex items-center gap-2 flex-wrap">
              {row.isAllocation ? (
                <Link
                  to={`/crm/tasks/allocation/${encodeURIComponent(row.allocationId)}`}
                  className="text-[13px] font-semibold text-text hover:text-blue-600 hover:underline"
                >
                  {val}
                </Link>
              ) : (
                <strong className="text-[13px] font-semibold text-text">{val}</strong>
              )}
              {row.isAllocation && (
                <span className="badge badge-blue" title="Assigned via Task Allocation">
                  Allocated
                </span>
              )}
              {isAuto && (
                <span className="badge badge-blue" title="Created by Lead Stage Automation">
                  Auto · Lead Stage
                </span>
              )}
              {isUnassigned && (
                <span className="badge badge-yellow inline-flex items-center gap-1">
                  <AlertTriangle size={11} /> Unassigned
                </span>
              )}
            </div>
            {row.lead && (
              <span className="block text-xs text-muted">
                Related Lead: <span className="font-medium text-text-secondary">{row.lead}</span>
              </span>
            )}
            {row.isAllocation && row.department && (
              <span className="block text-xs text-muted">
                Department: <span className="font-medium text-text-secondary">{row.department}</span>
              </span>
            )}
            {row.completionOutcome && (
              <span className="block text-[11px] text-emerald-700">
                Outcome: <strong>{row.completionOutcome}</strong>
                {row.nextAction && <> · Next: <strong>{NEXT_ACTION_LABELS[row.nextAction] || row.nextAction}</strong></>}
                {row.completedBy && <> · By <strong>{row.completedBy}</strong></>}
              </span>
            )}
            {row.warning && (
              <span className="flex items-center gap-1 text-[11px] text-amber-700">
                <AlertTriangle size={11} className="shrink-0" /> {row.warning}
              </span>
            )}
          </div>
        );
      },
    },
    {
      key: 'owner',
      label: (
        <span
          onClick={() => handleSort('owner')}
          className="inline-flex items-center gap-1 whitespace-nowrap cursor-pointer hover:text-primary"
        >
          Assignee {renderSortIcon('owner')}
        </span>
      ),
      // Two-argument renders: DataTable hands a one-argument render the whole
      // row when the cell is undefined (a just-created task has no owner yet),
      // and rendering that object crashed the page.
      render: (val, row) => {
        const isUnassigned = val === 'Unassigned' || !val;
        return (
          <span
            className={`inline-flex items-center gap-1.5 whitespace-nowrap ${
              isUnassigned ? 'text-amber-700 font-semibold' : 'text-text-secondary'
            }`}
          >
            <User size={14} className={isUnassigned ? 'text-amber-600' : 'text-muted'} />
            {val || 'Unassigned'}
            {row?.isForwarded && (
              <span
                title="Reassigned with Forward (see Assignment History)"
                className="inline-flex items-center rounded-full border border-violet-200 bg-violet-50 px-1.5 py-0.5 text-[10px] font-bold text-violet-700"
              >
                Forwarded
              </span>
            )}
          </span>
        );
      },
    },
    {
      key: 'dueDate',
      label: (
        <span
          onClick={() => handleSort('dueDate')}
          className="inline-flex items-center gap-1 whitespace-nowrap cursor-pointer hover:text-primary"
        >
          Due {renderSortIcon('dueDate')}
        </span>
      ),
      render: (val, row) => (
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap tabular-nums text-[13px] text-text-secondary">
          <Calendar size={13} className="text-muted" /> {val || (row.isAllocation ? 'No deadline' : 'Today')}
        </span>
      ),
    },
    {
      key: 'priority',
      label: (
        <span
          onClick={() => handleSort('priority')}
          className="inline-flex items-center gap-1 whitespace-nowrap cursor-pointer hover:text-primary"
        >
          Priority {renderSortIcon('priority')}
        </span>
      ),
      render: (val, _row) => {
        const color =
          val === 'Urgent'
            ? 'badge-red'
            : val === 'High'
            ? 'badge-orange'
            : val === 'Medium'
            ? 'badge-blue'
            : 'badge-gray';
        return <span className={`badge ${color}`}>{val}</span>;
      },
    },
    {
      key: 'status',
      label: 'Status',
      // Stored status, or the derived "Overdue" for an open task past due (BUG-033).
      render: (_val, row) => <StatusBadge status={taskDisplayStatus(row)} />,
    },
    {
      key: 'actions',
      label: 'Actions',
      align: 'center',
      width: 72,
      render: (_, row) => (
        <div className="flex items-center justify-center gap-1.5">
          <button
            type="button"
            onClick={() => toggleComplete(row)}
            disabled={row.status === 'Completed'}
            title={row.status === 'Completed' ? 'Task completed' : 'Complete task'}
            aria-label={row.status === 'Completed' ? 'Task completed' : `Complete task ${row.title || ''}`}
            className={`inline-flex items-center justify-center w-8 h-8 rounded-lg border transition ${
              row.status === 'Completed'
                ? 'bg-emerald-50 text-emerald-600 border-emerald-200 cursor-default'
                : 'bg-card text-muted border-border hover:bg-card-hover hover:text-emerald-600 cursor-pointer'
            }`}
          >
            <CheckCircle2 size={15} />
          </button>
        </div>
      ),
    },
  ];

  if (!canViewTasks) {
    return (
      <div className="feature-page">
        <PageHeader
          title="CRM Tasks"
          subtitle="Track follow-ups, scheduled calls, demos, and sales milestones."
          breadcrumb={[{ label: 'CRM', to: '/crm/leads' }, { label: 'Tasks' }]}
        />
        <div className="my-8 text-center text-muted text-sm" data-testid="crm-tasks-no-permission">
          You do not have permission to view CRM tasks. Ask an administrator for the
          &quot;View own CRM tasks&quot; or &quot;View all CRM tasks&quot; permission.
        </div>
      </div>
    );
  }

  return (
    <div className="feature-page">
      <PageHeader
        title="CRM Tasks"
        subtitle="Track follow-ups, scheduled calls, demos, and sales milestones."
        breadcrumb={[{ label: 'CRM', to: '/crm/leads' }, { label: 'Tasks' }]}
        actions={canManage ? (
          <button
            type="button"
            onClick={() => setIsModalOpen(true)}
            className="btn-primary h-9 px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs cursor-pointer"
          >
            <Plus size={15} strokeWidth={2.5} />
            Assign Task
          </button>
        ) : null}
      />

      <div className="grid gap-3 my-4 grid-cols-2 sm:grid-cols-[repeat(auto-fit,minmax(180px,1fr))]">
        <CrmKpiCard label="Active Leads" value={kpis.activeLeads} icon={Users} tone="blue">
          <div className="text-[11px] mt-0.5 text-muted">{kpis.totalLeads} total leads</div>
        </CrmKpiCard>

        <CrmKpiCard label="New Leads" value={kpis.newLeads} icon={UserPlus} tone="emerald">
          <div className="text-[11px] mt-0.5 text-muted">in the New stage</div>
        </CrmKpiCard>

        <CrmKpiCard label="Pending Tasks" value={kpis.pendingTasks} icon={Clock} tone="amber">
          <div className="text-[11px] mt-0.5 text-muted">{kpis.overdueTasks} overdue · {crmTasks.length} total</div>
        </CrmKpiCard>

        <CrmKpiCard label="Deals in Pipeline" value={kpis.pipelineDeals} icon={TrendingUp} tone="purple">
          <div className="text-[11px] mt-0.5 text-muted">{kpis.pipelineValue}</div>
        </CrmKpiCard>

        <CrmKpiCard label="Expected Revenue" value={kpis.expected} icon={IndianRupee} tone="rose">
          <div className="text-[11px] mt-0.5 text-muted">open deals + open leads</div>
        </CrmKpiCard>
      </div>

      <div className="bg-card rounded-xl border border-border shadow-xs overflow-hidden">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 p-3 border-b border-border-subtle">
          <div
            role="tablist"
            aria-label="Filter tasks by status"
            className="flex flex-wrap gap-1.5 pb-0.5"
          >
            {['All', 'Open', 'In Progress', 'Waiting', 'Overdue', 'Completed', 'Cancelled', 'Forwarded'].map((status) => (
              <button
                key={status}
                type="button"
                role="tab"
                aria-selected={activeStatus === status}
                className={`h-8 px-3 shrink-0 whitespace-nowrap rounded-lg border text-xs font-semibold cursor-pointer transition ${
                  activeStatus === status
                    ? 'bg-[var(--primary)] border-[var(--primary)] text-white shadow-xs'
                    : 'bg-card border-border text-text-secondary hover:text-text hover:border-primary/40'
                }`}
                onClick={() => setActiveStatus(status)}
              >
                {status}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 w-full lg:w-auto shrink-0">
            <button
              type="button"
              onClick={() => setSortDirection((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
              title={`Currently ${sortDirection === 'asc' ? 'Ascending' : 'Descending'} — click to switch`}
              aria-label={`Sort order: ${sortDirection === 'asc' ? 'Ascending' : 'Descending'}`}
              className="h-9 px-2.5 shrink-0 inline-flex items-center gap-1.5 rounded-lg border border-border bg-card text-xs font-semibold text-text-secondary hover:text-text hover:border-primary/40 cursor-pointer transition"
            >
              {sortDirection === 'asc' ? <ArrowUp size={13} className="text-primary" /> : <ArrowDown size={13} className="text-primary" />}
              <span>{sortDirection === 'asc' ? 'Asc' : 'Desc'}</span>
            </button>
            <div className="relative flex-1 lg:w-72">
              <Search size={15} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
              <input
                type="text"
                placeholder="Search tasks, leads, assignee..."
                aria-label="Search tasks"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full h-9 pl-8 pr-3 rounded-lg border border-border bg-card text-[13px] text-text placeholder:text-muted focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
              />
            </div>
          </div>
        </div>

        <DataTable
          columns={columns}
          data={filteredTasks}
          rowKey="id"
          emptyMessage={isLoading ? 'Loading tasks...' : 'No tasks found matching your filters.'}
          embedded
        />
      </div>

      {/* Assign Task Modal */}
      <AssignTaskModal
        key={isModalOpen ? 'open' : 'closed'}
        isOpen={isModalOpen}
        showTaskFields
        onClose={() => setIsModalOpen(false)}
        onSubmit={handleAssignTask}
      />

      {/* Complete Task Modal */}
      <CompleteTaskModal
        open={Boolean(completeTarget)}
        task={completeTarget?.task || null}
        lead={completeTarget?.lead || null}
        onCancel={() => setCompleteTarget(null)}
        onComplete={handleComplete}
        onSuccess={handleCompleteSuccess}
      />

      {/* Success Toast */}
      {successToast && createPortal(
        <div className="fixed bottom-6 right-6 z-[2147483000] flex items-center gap-2 bg-emerald-600 text-white px-4 py-3 rounded-xl shadow-lg text-[13px] font-semibold animate-in fade-in slide-in-from-bottom-4 duration-200 pointer-events-auto">
          <CheckCircle2 size={16} />
          {successToast}
        </div>,
        document.body
      )}
    </div>
  );
}
