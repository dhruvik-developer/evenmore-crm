import CrmKpiCard from '../common/CrmKpiCard';
import { useEffect, useMemo, useState } from 'react';
import { formatDisplayDateTime } from '../../../utils/dateUtils';
import {
  Download,
  Printer,
  RefreshCw,
  LayoutDashboard,
  Users,
  Globe,
  Layers,
  Trophy,
  Percent,
  Clock,
  AlertTriangle,
  IndianRupee,
  UserPlus,
  UserCheck,
  TrendingUp,
} from 'lucide-react';
import PageHeader from '../../../components/ui/PageHeader';
import { PageLoadingSkeleton } from '../../../components/common/PageLoadingSkeleton';
import { Pagination } from '../../../components/ui/Pagination';
import { exportTable } from '../../../services/exportUtils';
import { appAlert } from '../../../components/ui/useAsyncConfirm';
import { getLeadStageOrder, DEFAULT_STAGE_ORDER, loadLeadRows } from '../../../services/taskCompletionService';
import { CRM_EVENT } from '../../../services/leadStageAutomation';
import { useCrmStore } from '../../../stores/crmStore';
import { fetchWonRevenueAttribution } from '../../../services/upgradeService';
import { formatTenantAmount, tenantCurrencySymbol } from '../../../utils/currencyUtils';
import { computeCrmKpis, isLeadWon, isLeadStageWon, isLeadLost, leadStage } from '../common/crmKpis';
import { isTaskOpen, isTaskOverdue, taskDueISO } from '../common/crmTaskStatus';


// One currency style across CRM: the tenant's symbol and digit grouping (BUG-031).
// Amounts are already in the tenant currency, so they are never converted.
function formatINR(value) {
  return formatTenantAmount(Math.round(Number(value) || 0), { space: false, maxDecimals: 0 });
}

function formatPct(value) {
  return (Number(value) || 0).toFixed(1) + '%';
}

function daysOverdue(dateStr) {
  if (!dateStr) return 0;
  let iso = dateStr;
  if (/^\d{4}-\d{2}-\d{2}/.test(iso)) iso = iso.slice(0, 10);
  else {
    const match = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(iso);
    if (match) iso = `${match[3]}-${match[2]}-${match[1]}`;
  }
  const diff = (new Date().toISOString().slice(0, 10)) > iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 86400000) : 0;
  return diff > 0 ? diff : 0;
}

function groupRows(list, keyFn, valueFn) {
  const map = new Map();
  list.forEach((item) => {
    const name = keyFn(item) || 'Unassigned';
    const current = map.get(name) || { name, count: 0, value: 0 };
    current.count += 1;
    current.value += valueFn(item);
    map.set(name, current);
  });
  return Array.from(map.values());
}

function isLeadConverted(lead) {
  return (
    Boolean(
      lead?.convertedDealId ||
      lead?.converted_deal ||
      lead?.party ||
      lead?.customerId ||
      lead?.conversionDate
    ) || /convert/i.test(leadStage(lead))
  );
}

function isRightAlignedHeader(header) {
  if (!header) return false;
  const h = String(header).trim().toLowerCase();
  return [
    'value',
    'lead count',
    'leads',
    'pipeline value',
    'share %',
    'deals',
    'price',
    'amount',
    'days overdue',
    'metric value',
    'converted',
    'won',
    'lost',
    'open',
    '%',
  ].some((k) => h.includes(k));
}

function isRightAlignedCell(cell, header) {
  if (isRightAlignedHeader(header)) return true;
  if (typeof cell === 'number') return true;
  if (!cell) return false;
  const str = String(cell).trim();
  const symbol = tenantCurrencySymbol().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`^-?${symbol}\\s?[\\d,]+(\\.\\d+)?$`).test(str)) return true;
  if (/^\d+(\.\d+)?%$/.test(str)) return true;
  if (/^\d+$/.test(str)) return true;
  return false;
}

const EXPORT_FORMATS = [
  { key: 'csv', label: 'CSV' },
  { key: 'xlsx', label: 'XLSX' },
  { key: 'pdf', label: 'PDF' },
];

/**
 * Compact CSV / XLSX / PDF button group for one report. `onExport(format)` may
 * be async (XLSX loads its writer on demand); a failure is shown, not swallowed.
 */
function ExportButtons({ onExport }) {
  const [busy, setBusy] = useState('');
  const run = async (format) => {
    if (busy) return;
    setBusy(format);
    try {
      await onExport(format);
    } catch (err) {
      appAlert({ title: 'Export failed', message: err?.message || `Could not create the ${format.toUpperCase()} file.` });
    } finally {
      setBusy('');
    }
  };
  return (
    <div className="inline-flex items-center rounded-lg border border-border bg-card shadow-2xs overflow-hidden whitespace-nowrap" role="group" aria-label="Download report">
      <span className="inline-flex items-center h-8 pl-2.5 pr-1.5 text-muted" aria-hidden="true">
        <Download size={13} className="text-primary" />
      </span>
      {EXPORT_FORMATS.map((f, i) => (
        <button
          key={f.key}
          type="button"
          onClick={() => run(f.key)}
          disabled={Boolean(busy)}
          title={`Download ${f.label}`}
          className={`h-8 px-2.5 text-[11px] font-semibold text-text hover:bg-soft transition cursor-pointer disabled:opacity-60 disabled:cursor-wait ${i > 0 ? 'border-l border-border' : ''}`}
        >
          {busy === f.key ? '…' : f.label}
        </button>
      ))}
    </div>
  );
}

/** Export one report table in the chosen format; the title is the file stem made readable. */
function runExport(format, filename, headers, rows) {
  const title = String(filename).replace(/^CRM_/, 'CRM ').replace(/_/g, ' ');
  return exportTable(format, { filename, title, subtitle: 'CRM Reports', headers, rows });
}

function ReportBlock({ title, subtitle, actions, columns, rows, empty, pageSize: initialPageSize = 10 }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(initialPageSize);

  useEffect(() => {
    setPage(1);
  }, [rows]);

  const pagedRows = useMemo(() => {
    const start = (page - 1) * pageSize;
    return rows.slice(start, start + pageSize);
  }, [rows, page, pageSize]);

  return (
    <div className="bg-card border border-border rounded-xl p-3 sm:p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-text">{title}</h3>
          {subtitle && <p className="text-xs text-muted mt-0.5">{subtitle}</p>}
        </div>
        {actions && <div className="flex flex-wrap lg:flex-nowrap items-center gap-2 shrink-0">{actions}</div>}
      </div>
      {rows.length === 0 ? (
        <div className="text-xs text-muted bg-card-alt border border-border-subtle rounded-lg px-3 py-6 text-center">
          {empty || 'No data available.'}
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-border">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs min-w-[480px]">
              <thead>
                <tr className="bg-table-head text-text-secondary text-[11px] uppercase tracking-wider">
                  {columns.map((col, i) => {
                    const isRight = i > 0 && isRightAlignedHeader(col);
                    return (
                      <th
                        key={i}
                        className={`px-3 py-2.5 font-semibold whitespace-nowrap ${
                          isRight ? 'text-right' : 'text-left'
                        }`}
                      >
                        {col}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {pagedRows.map((row, i) => (
                  <tr key={i} className="border-t border-border-subtle hover:bg-card-hover">
                    {row.map((cell, j) => {
                      const isRight = j > 0 && isRightAlignedCell(cell, columns[j]);
                      return (
                        <td
                          key={j}
                          className={
                            j === 0
                              ? 'px-3 py-2.5 font-semibold text-text whitespace-nowrap text-left'
                              : `px-3 py-2.5 text-text-secondary ${isRight ? 'text-right tabular-nums whitespace-nowrap' : 'text-left'}`
                          }
                        >
                          {cell}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length > 0 && (
            <div className="border-t border-border-subtle px-3">
              <Pagination
                total={rows.length}
                page={page}
                pageSize={pageSize}
                pageSizeOptions={[5, 10, 20, 50]}
                onPageSizeChange={(newSize) => {
                  setPageSize(newSize);
                  setPage(1);
                }}
                onChange={setPage}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const TABS = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'userWise', label: 'User-wise Report', icon: UserCheck },
  { id: 'byEmployee', label: 'Leads by Employee', icon: Users },
  { id: 'bySource', label: 'Leads by Source', icon: Globe },
  { id: 'byStage', label: 'Leads by Stage', icon: Layers },
  { id: 'wonLost', label: 'Won/Lost', icon: Trophy },
  { id: 'conversion', label: 'Conversion %', icon: Percent },
  { id: 'pendingTasks', label: 'Pending Tasks', icon: Clock },
  { id: 'overdueTasks', label: 'Overdue Tasks', icon: AlertTriangle },
  { id: 'dealValue', label: 'Deal Value', icon: IndianRupee },
  { id: 'attribution', label: 'Won-Revenue Attribution', icon: TrendingUp },
];

const reportsGuide = {
  title: 'CRM Reports',
  subtitle: 'Manager-level CRM analytics with downloadable reports.',
  purpose: 'Real-time CRM KPIs across leads by employee, source and stage, win/loss and conversion rates, task health, follow-up tracking, and total deal value.',
  keyTerms: [
    { term: 'Conversion %', definition: 'Percentage of total leads that were Won / Converted.' },
    { term: 'Win Rate', definition: 'Percentage of decided deals (Won vs Lost) that are Won.' },
    { term: 'Overdue Task', definition: 'An open task whose due date has already passed.' },
    { term: 'Follow-up Task', definition: 'A task auto-created as the next action after completing another task.' },
  ],
  tips: [
    'Every report has its own CSV / XLSX / PDF download buttons for a full export.',
  ],
  workflow: ['Leads Logged', 'Tasks Completed', 'Stages Advanced', 'Reports Computed', 'CSV / XLSX / PDF Downloaded'],
};

export default function CRMReportsPage() {
  const [activeTab, setActiveTab] = useState('overview');
  const [tick, setTick] = useState(0);
  const [printView, setPrintView] = useState(false);
  const [attributionYear, setAttributionYear] = useState(() => new Date().getFullYear());
  const [attribution, setAttribution] = useState(null);
  const [attributionLoading, setAttributionLoading] = useState(false);

  useEffect(() => {
    function refresh() {
      setTick((t) => t + 1);
    }
    window.addEventListener(CRM_EVENT, refresh);
    window.addEventListener('storage', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener(CRM_EVENT, refresh);
      window.removeEventListener('storage', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);

  // Ensure CRM data is hydrated so reports don't stall on an empty loading
  // skeleton when navigated to directly without visiting the dashboard first.
  const hydrateCrm = useCrmStore((s) => s.hydrate);
  const crmStatusForHydrate = useCrmStore((s) => s.status);
  useEffect(() => {
    if (!crmStatusForHydrate.loaded && !crmStatusForHydrate.loading) {
      hydrateCrm?.().catch(() => {});
    }
  }, [hydrateCrm, crmStatusForHydrate]);

  useEffect(() => {
    if (activeTab !== 'attribution') return;
    let isMounted = true;
    setAttributionLoading(true);
    fetchWonRevenueAttribution(attributionYear)
      .then((res) => {
        if (!isMounted) return;
        setAttribution(res?.data || res || null);
      })
      .catch((err) => {
        console.error('Failed to load won-revenue attribution:', err);
      })
      .finally(() => {
        if (isMounted) setAttributionLoading(false);
      });
    return () => {
      isMounted = false;
    };
  }, [activeTab, attributionYear, tick]);

  function handlePrint() {
    setPrintView(true);
    window.setTimeout(() => {
      window.print();
      setPrintView(false);
    }, 300);
  }

  // Reports run over exactly what the CRM screens are showing.
  const crmStatus = useCrmStore((s) => s.status);
  const leads = useCrmStore((s) => s.leads);
  const tasks = useCrmStore((s) => s.tasks);
  const deals = useCrmStore((s) => s.deals);

  const stageOrder = (() => {
    const order = getLeadStageOrder();
    return order && order.length > 0 ? order : DEFAULT_STAGE_ORDER;
  })();

  const totalLeads = leads.length;
  // Headline KPIs come from the shared selector the CRM Dashboard uses too.
  const kpis = computeCrmKpis({ leads, tasks, deals });
  const wonLeads = leads.filter(isLeadWon);
  const lostLeads = leads.filter(isLeadLost);
  const openLeads = Math.max(0, totalLeads - wonLeads.length - lostLeads.length);
  const conversionPct = totalLeads > 0 ? (wonLeads.length / totalLeads) * 100 : 0;
  const winRate = wonLeads.length + lostLeads.length > 0 ? (wonLeads.length / (wonLeads.length + lostLeads.length)) * 100 : 0;

  const wonLostLeads = [...wonLeads, ...lostLeads];
  const pendingTasks = tasks.filter(isTaskOpen);
  const overdueTasks = tasks.filter((t) => isTaskOverdue(t));
  const followUps = tasks.filter((t) => t.followUpFrom || (/follow|call|demo|quotation|quote/i.test(String(t.title || '')) && t.source === 'Created by Lead Stage Automation'));
  const pendingFollowUps = followUps.filter((t) => t.status !== 'Completed');
  const completedFollowUps = followUps.length - pendingFollowUps.length;
  const dealValue = deals.reduce((sum, d) => sum + (Number(d.value) || Number(d.price) || 0), 0);
  const avgDealValue = deals.length > 0 ? dealValue / deals.length : 0;
  const maxDeal = deals.reduce((max, d) => Math.max(max, Number(d.value) || Number(d.price) || 0), 0);
  const wonDeals = deals.filter((d) => /won/i.test(String(d.stage || '')));
  const lostDeals = deals.filter((d) => /lost|decline/i.test(String(d.stage || '')));
  const dealWinRate = wonDeals.length + lostDeals.length > 0 ? (wonDeals.length / (wonDeals.length + lostDeals.length)) * 100 : 0;

  const wonDealLeadIds = useMemo(
    () =>
      new Set(
        deals
          .filter((d) => /^won$/i.test(String(d.stage || '').trim()))
          .map((d) => String(d?.leadId ?? d?.lead ?? ''))
          .filter(Boolean)
      ),
    [deals]
  );

  const userWiseReport = useMemo(() => {
    const map = new Map();
    const ensureUser = (name) => {
      const key = name || 'Unassigned';
      if (!map.has(key)) {
        map.set(key, {
          name: key,
          totalLeads: 0,
          openLeads: 0,
          convertedLeads: 0,
          wonLeads: 0,
          lostLeads: 0,
          pipelineValue: 0,
          totalDeals: 0,
          wonDeals: 0,
          wonDealValue: 0,
        });
      }
      return map.get(key);
    };

    leads.forEach((l) => {
      const row = ensureUser(l.owner);
      row.totalLeads += 1;
      row.pipelineValue += Number(l.amount) || 0;
      const converted = isLeadConverted(l);
      const won = isLeadStageWon(l) || wonDealLeadIds.has(String(l?.id ?? ''));
      const lost = !won && isLeadLost(l);
      if (converted) row.convertedLeads += 1;
      if (won) row.wonLeads += 1;
      if (lost) row.lostLeads += 1;
      if (!won && !lost) row.openLeads += 1;
    });

    deals.forEach((d) => {
      const row = ensureUser(d.assignedUser);
      row.totalDeals += 1;
      if (/^won$/i.test(String(d.stage || '').trim())) {
        row.wonDeals += 1;
        row.wonDealValue += Number(d.value) || Number(d.price) || 0;
      }
    });

    return Array.from(map.values())
      .map((u) => ({
        ...u,
        conversionPct: u.totalLeads > 0 ? (u.convertedLeads / u.totalLeads) * 100 : 0,
        wonPct: u.totalLeads > 0 ? (u.wonLeads / u.totalLeads) * 100 : 0,
      }))
      .sort((a, b) => b.totalLeads - a.totalLeads || b.wonLeads - a.wonLeads);
  }, [leads, deals, wonDealLeadIds]);

  const byEmployee = useMemo(
    () => userWiseReport.filter((u) => u.totalLeads > 0),
    [userWiseReport]
  );
  const bySource = useMemo(
    () => groupRows(leads, (l) => l.source, (l) => Number(l.amount) || 0).sort((a, b) => b.count - a.count),
    [leads]
  );
  const byStage = (() => {
    const stageIndex = (name) => {
      const i = stageOrder.findIndex((s) => String(s).toLowerCase() === String(name).toLowerCase());
      return i < 0 ? 999 : i;
    };
    return groupRows(leads, (l) => l.status, (l) => Number(l.amount) || 0).sort(
      (a, b) => stageIndex(a.name) - stageIndex(b.name)
    );
  })();
  const dealByStage = useMemo(
    () => groupRows(deals, (d) => d.stage, (d) => Number(d.value) || Number(d.price) || 0).sort((a, b) => b.value - a.value),
    [deals]
  );
  const dealByEmployee = useMemo(
    () => groupRows(deals, (d) => d.assignedUser, (d) => Number(d.value) || Number(d.price) || 0).sort((a, b) => b.value - a.value),
    [deals]
  );

  const leadTableRows = byEmployee.map((e) => [
    e.name,
    e.totalLeads,
    e.convertedLeads,
    e.wonLeads,
    formatPct(e.conversionPct),
    formatPct(e.wonPct),
    formatINR(e.pipelineValue),
    formatPct((e.totalLeads / (totalLeads || 1)) * 100),
  ]);
  const userWiseTableRows = userWiseReport.map((u) => [
    u.name,
    u.totalLeads,
    u.openLeads,
    u.convertedLeads,
    u.wonLeads,
    u.lostLeads,
    formatPct(u.conversionPct),
    formatPct(u.wonPct),
    formatINR(u.pipelineValue),
    u.wonDeals,
    formatINR(u.wonDealValue),
  ]);
  const sourceTableRows = bySource.map((s) => [s.name, s.count, formatINR(s.value), formatPct((s.count / (totalLeads || 1)) * 100)]);
  const stageTableRows = byStage.map((s) => [s.name, s.count, formatINR(s.value), formatPct((s.count / (totalLeads || 1)) * 100)]);
  const wonLostTableRows = wonLostLeads.map((l) => [l.name, l.company, l.status, l.owner, l.createdOn]);
  const conversionTableRows = [
    ['Total Leads', totalLeads],
    ['Won / Converted Leads', wonLeads.length],
    ['Lost Leads', lostLeads.length],
    ['Open / In Progress Leads', openLeads],
    ['Lead Conversion % (Won / Total)', formatPct(conversionPct)],
    ['Lead Qualification Win Rate', formatPct(winRate)],
    ['Total Deals', deals.length],
    ['Deals Won', wonDeals.length],
    ['Deals Lost / Declined', lostDeals.length],
    ['Deal Win Rate (Won / Closed Deals)', formatPct(dealWinRate)],
  ];
  const pendingTaskRows = pendingTasks.map((t) => [t.id, t.title, t.lead, t.owner || t.assignee || 'Unassigned', t.priority, t.dueDate || t.dueAt || '—', t.stage || '—']);
  const overdueTaskRows = overdueTasks.map((t) => [t.id, t.title, t.lead, t.owner || t.assignee || 'Unassigned', t.priority, t.dueDate || t.dueAt || '—', daysOverdue(taskDueISO(t))]);
  const followUpRows = followUps.map((t) => [t.id, t.title, t.lead, t.owner || t.assignee || 'Unassigned', t.priority, t.dueDate || t.dueAt || '—', t.status, t.followUpFrom || '—']);
  const dealDetailRows = deals.map((d) => [d.name, d.client || d.product, d.stage, d.assignedUser, formatINR(d.value || d.price || 0)]);
  const dealStageRows = dealByStage.map((s) => [s.name, s.count, formatINR(s.value), formatPct((s.value / (dealValue || 1)) * 100)]);
  const dealEmployeeRows = dealByEmployee.map((e) => [e.name, e.count, formatINR(e.value), formatPct((e.value / (dealValue || 1)) * 100)]);

  const exportByEmployee = (fmt) =>
    runExport(
      fmt,
      'CRM_Leads_By_Employee',
      ['Employee', 'Lead Count', 'Converted', 'Won', 'Conversion %', 'Won %', 'Pipeline Value (INR)', 'Share %'],
      byEmployee.map((e) => [
        e.name,
        e.totalLeads,
        e.convertedLeads,
        e.wonLeads,
        e.conversionPct.toFixed(1) + '%',
        e.wonPct.toFixed(1) + '%',
        (Number(e.pipelineValue) || 0).toFixed(2),
        ((e.totalLeads / (totalLeads || 1)) * 100).toFixed(1) + '%',
      ])
    );
  const exportUserWise = (fmt) =>
    runExport(
      fmt,
      'CRM_User_Wise_Report',
      ['User', 'Total Leads', 'Open', 'Converted', 'Won', 'Lost', 'Conversion %', 'Won %', 'Pipeline Value (INR)', 'Won Deals', 'Won Value (INR)'],
      userWiseReport.map((u) => [
        u.name,
        u.totalLeads,
        u.openLeads,
        u.convertedLeads,
        u.wonLeads,
        u.lostLeads,
        u.conversionPct.toFixed(1) + '%',
        u.wonPct.toFixed(1) + '%',
        (Number(u.pipelineValue) || 0).toFixed(2),
        u.wonDeals,
        (Number(u.wonDealValue) || 0).toFixed(2),
      ])
    );
  const exportBySource = (fmt) =>
    runExport(fmt, 'CRM_Leads_By_Source', ['Source', 'Lead Count', 'Pipeline Value (INR)', 'Share %'], bySource.map((s) => [s.name, s.count, (Number(s.value) || 0).toFixed(2), ((s.count / (totalLeads || 1)) * 100).toFixed(1) + '%']));
  const exportByStage = (fmt) =>
    runExport(fmt, 'CRM_Leads_By_Stage', ['Stage', 'Lead Count', 'Pipeline Value (INR)', 'Share %'], byStage.map((s) => [s.name, s.count, (Number(s.value) || 0).toFixed(2), ((s.count / (totalLeads || 1)) * 100).toFixed(1) + '%']));
  const exportWonLost = (fmt) =>
    runExport(fmt, 'CRM_Won_Lost', ['Lead', 'Company', 'Status', 'Owner', 'Created On'], wonLostLeads.map((l) => [l.name, l.company, l.status, l.owner, l.createdOn]));
  const exportConversion = (fmt) =>
    runExport(fmt, 'CRM_Conversion_Rate', ['Metric', 'Value'], conversionTableRows);
  const exportPendingTasks = (fmt) =>
    runExport(fmt, 'CRM_Pending_Tasks', ['Task ID', 'Title', 'Lead', 'Assignee', 'Priority', 'Due Date', 'Stage'], pendingTaskRows);
  const exportOverdueTasks = (fmt) =>
    runExport(fmt, 'CRM_Overdue_Tasks', ['Task ID', 'Title', 'Lead', 'Assignee', 'Priority', 'Due Date', 'Days Overdue'], overdueTaskRows);
  const exportFollowUps = (fmt) =>
    runExport(fmt, 'CRM_Follow_Up_Tasks', ['Task ID', 'Title', 'Lead', 'Assignee', 'Priority', 'Due Date', 'Status', 'Follow-up From'], followUpRows);
  const exportDealValue = (fmt) =>
    runExport(fmt, 'CRM_Deal_Value', ['Deal', 'Client', 'Stage', 'Employee', 'Price (INR)'], dealDetailRows);
  const exportDealStages = (fmt) =>
    runExport(fmt, 'CRM_Deal_Value_By_Stage', ['Stage', 'Deals', 'Value (INR)', 'Share %'], dealByStage.map((s) => [s.name, s.count, (Number(s.value) || 0).toFixed(2), ((s.value / (dealValue || 1)) * 100).toFixed(1) + '%']));
  const exportDealEmployees = (fmt) =>
    runExport(fmt, 'CRM_Deal_Value_By_Employee', ['Employee', 'Deals', 'Value (INR)', 'Share %'], dealByEmployee.map((e) => [e.name, e.count, (Number(e.value) || 0).toFixed(2), ((e.value / (dealValue || 1)) * 100).toFixed(1) + '%']));

  const printSections = [
    { title: 'User-wise Lead & Conversion Report', columns: ['User', 'Total Leads', 'Open', 'Converted', 'Won', 'Lost', 'Conversion %', 'Won %', 'Pipeline Value', 'Won Deals', 'Won Value'], rows: userWiseTableRows },
    { title: 'Leads by Employee', columns: ['Employee', 'Lead Count', 'Converted', 'Won', 'Conversion %', 'Won %', 'Pipeline Value', 'Share %'], rows: leadTableRows },
    { title: 'Leads by Source', columns: ['Source', 'Lead Count', 'Pipeline Value', 'Share %'], rows: sourceTableRows },
    { title: 'Leads by Stage', columns: ['Stage', 'Lead Count', 'Pipeline Value', 'Share %'], rows: stageTableRows },
    { title: 'Won / Lost', columns: ['Lead', 'Company', 'Status', 'Owner', 'Created On'], rows: wonLostTableRows },
    { title: 'Conversion Rate', columns: ['Metric', 'Value'], rows: conversionTableRows },
    { title: 'Pending Tasks', columns: ['Task ID', 'Title', 'Lead', 'Assignee', 'Priority', 'Due Date', 'Stage'], rows: pendingTaskRows },
    { title: 'Overdue Tasks', columns: ['Task ID', 'Title', 'Lead', 'Assignee', 'Priority', 'Due Date', 'Days Overdue'], rows: overdueTaskRows },
    { title: 'Deal Value by Stage', columns: ['Stage', 'Deals', 'Value', 'Share %'], rows: dealStageRows },
    { title: 'Deal Value by Employee', columns: ['Employee', 'Deals', 'Value', 'Share %'], rows: dealEmployeeRows },
    { title: 'Deal Register', columns: ['Deal', 'Client / Product', 'Stage', 'Employee', 'Price'], rows: dealDetailRows },
  ];

  const printSummary = [
    ['Total Leads', String(totalLeads)],
    ['Won', String(wonLeads.length)],
    ['Lost', String(lostLeads.length)],
    ['Conversion %', formatPct(conversionPct)],
    ['Pending Tasks', String(pendingTasks.length)],
    ['Overdue Tasks', String(overdueTasks.length)],
    ['Deal Value', formatINR(dealValue)],
  ];

  if (printView) {
    return (
      <div className="printable-document p-6 sm:p-10 text-slate-800 font-sans text-xs space-y-6 bg-white">
        <div className="text-center border-b border-slate-300 pb-3">
          <h1 className="text-lg font-black uppercase tracking-wide text-slate-900">CRM Reports</h1>
          <p className="text-[11px] text-slate-500">{formatDisplayDateTime(new Date())}</p>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {printSummary.map(([label, value]) => (
            <div key={label} className="rounded border border-slate-300 bg-slate-50 px-2.5 py-2 text-center">
              <div className="text-[11px] uppercase tracking-wide text-slate-500 font-bold">{label}</div>
              <div className="text-sm font-black text-slate-900 mt-0.5">{value}</div>
            </div>
          ))}
        </div>

        {printSections.map((section) => (
          <div key={section.title}>
            <h2 className="text-[13px] font-bold text-slate-900 border-b border-slate-200 pb-1 mb-2">{section.title}</h2>
            {section.rows.length === 0 ? (
              <p className="text-[11px] text-slate-400">No data available.</p>
            ) : (
              <table className="w-full text-[11px] border-collapse">
                <thead>
                  <tr>
                    {section.columns.map((col, i) => (
                      <th key={i} className="border border-slate-300 bg-slate-100 px-2 py-1.5 text-left font-bold text-slate-700">{col}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {section.rows.map((row, i) => (
                    <tr key={i}>
                      {row.map((cell, j) => (
                        <td key={j} className={`border border-slate-300 px-2 py-1 text-slate-700 ${j === 0 ? 'font-semibold' : ''}`}>{cell}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        ))}
      </div>
    );
  }

  if (!crmStatus.loaded) {
    return (
      <div className="space-y-4">
        <p className="text-xs font-medium text-muted" role="status">Loading CRM reports…</p>
        <PageLoadingSkeleton />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="CRM Reports"
        subtitle="Manager analytics — leads by employee, source and stage, Won/Lost, conversion %, task health, follow-ups and deal value. Download every report as CSV, XLSX or PDF."
        guide={reportsGuide}
        actions={
          <div className="flex flex-wrap lg:flex-nowrap items-center gap-2">
            <button
              type="button"
              onClick={handlePrint}
              className="btn-outline inline-flex items-center gap-1.5"
            >
              <Printer size={14} /> Print Report
            </button>
            <button
              type="button"
              onClick={() => setTick((t) => t + 1)}
              className="btn-primary inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw size={14} /> Refresh Data
            </button>
          </div>
        }
      />

      <div className="grid gap-3 grid-cols-2 sm:grid-cols-[repeat(auto-fit,minmax(180px,1fr))]">
        <CrmKpiCard label="Active Leads" value={kpis.activeLeads} icon={Users} tone="blue">
          <div className="text-[11px] mt-0.5 text-muted">{kpis.totalLeads} total leads</div>
        </CrmKpiCard>

        <CrmKpiCard label="New Leads" value={kpis.newLeads} icon={UserPlus} tone="emerald">
          <div className="text-[11px] mt-0.5 text-muted">in the New stage</div>
        </CrmKpiCard>

        <CrmKpiCard label="Pending Tasks" value={kpis.pendingTasks} icon={Clock} tone="amber">
          <div className="text-[11px] mt-0.5 text-muted">{kpis.overdueTasks} overdue</div>
        </CrmKpiCard>

        <CrmKpiCard label="Deals in Pipeline" value={kpis.pipelineDeals} icon={TrendingUp} tone="purple">
          <div className="text-[11px] mt-0.5 text-muted">{formatINR(kpis.pipelineValue)}</div>
        </CrmKpiCard>

        <CrmKpiCard label="Expected Revenue" value={formatINR(kpis.revenueExpected)} symbol={tenantCurrencySymbol()} tone="rose">
          <div className="text-[11px] mt-0.5 text-muted">open deals + open leads</div>
        </CrmKpiCard>
      </div>

      <div role="tablist" aria-label="Report" className="flex flex-wrap gap-1.5 border-b border-border pb-3">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex shrink-0 items-center gap-1.5 h-8 px-3 rounded-lg border text-xs font-semibold whitespace-nowrap transition cursor-pointer ${
                isActive
                  ? 'bg-[var(--primary)] border-[var(--primary)] text-white shadow-xs'
                  : 'bg-card border-border text-text-secondary hover:text-text hover:border-primary/40'}`}
            >
              <Icon size={13} /> {tab.label}
            </button>
          );
        })}
      </div>

      {activeTab === 'overview' && (
        <div className="space-y-5">
          <ReportBlock
            title="Top Employees"
            subtitle="Leads assigned per employee with converted and won breakdown"
            actions={<ExportButtons onExport={exportByEmployee} />}
            columns={['Employee', 'Leads', 'Converted', 'Won', 'Conversion %', 'Won %', 'Pipeline Value', 'Share %']}
            rows={leadTableRows}
            empty="No leads available yet."
          />
        </div>
      )}

      {activeTab === 'userWise' && (
        <div className="space-y-4">
          <ReportBlock
            title="User-wise Lead & Conversion Report"
            subtitle="Per-user breakdown of total leads, open, converted, won, lost, conversion %, and won deal value"
            actions={<ExportButtons onExport={exportUserWise} />}
            columns={['User', 'Total Leads', 'Open', 'Converted', 'Won', 'Lost', 'Conversion %', 'Won %', 'Pipeline Value', 'Won Deals', 'Won Value']}
            rows={userWiseTableRows}
            empty="No leads or deals available yet."
          />
        </div>
      )}

      {activeTab === 'byEmployee' && (
        <div className="space-y-4">
          <ReportBlock
            title="Leads by Employee"
            subtitle="How many leads each sales person owns, converted, won, and their pipeline value"
            actions={<ExportButtons onExport={exportByEmployee} />}
            columns={['Employee', 'Lead Count', 'Converted', 'Won', 'Conversion %', 'Won %', 'Pipeline Value', 'Share %']}
            rows={leadTableRows}
            empty="No leads available yet."
          />
        </div>
      )}

      {activeTab === 'bySource' && (
        <div className="space-y-4">
          <ReportBlock
            title="Leads by Source"
            subtitle="Website, Cold Call, Referral and other acquisition channels"
            actions={<ExportButtons onExport={exportBySource} />}
            columns={['Source', 'Lead Count', 'Pipeline Value', 'Share %']}
            rows={sourceTableRows}
            empty="No leads available yet."
          />
        </div>
      )}

      {activeTab === 'byStage' && (
        <div className="space-y-4">
          <ReportBlock
            title="Leads by Stage"
            subtitle="Current pipeline distribution across lead stages"
            actions={<ExportButtons onExport={exportByStage} />}
            columns={['Stage', 'Lead Count', 'Pipeline Value', 'Share %']}
            rows={stageTableRows}
            empty="No leads available yet."
          />
        </div>
      )}

      {activeTab === 'wonLost' && (
        <div className="space-y-4">
          <ReportBlock
            title="Won / Lost Breakdown"
            subtitle="Every won and lost lead record"
            actions={<ExportButtons onExport={exportWonLost} />}
            columns={['Lead', 'Company', 'Status', 'Owner', 'Created On']}
            rows={wonLostTableRows}
            empty="No Won or Lost leads recorded yet."
          />
        </div>
      )}

      {activeTab === 'conversion' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-800">Conversion Rate</h3>
                <p className="text-[11px] text-slate-500 mt-0.5">Share of total leads converted into Won</p>
              </div>
              <ExportButtons onExport={exportConversion} />
            </div>
            <div>
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-600 mb-1.5">
                <span>{wonLeads.length} of {totalLeads} leads won</span>
                <span>{formatPct(conversionPct)}</span>
              </div>
              <div className="h-2.5 rounded-full bg-slate-100 overflow-hidden">
                <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${Math.min(100, conversionPct)}%` }} />
              </div>
            </div>
            <ReportBlock
              title="Conversion Summary"
              subtitle="Key conversion metrics"
              columns={['Metric', 'Value']}
              rows={conversionTableRows}
              empty="No leads available yet."
            />
          </div>
        </div>
      )}

      {activeTab === 'pendingTasks' && (
        <div className="space-y-4">
          <ReportBlock
            title="Pending Tasks"
            subtitle="All tasks that are not yet completed"
            actions={<ExportButtons onExport={exportPendingTasks} />}
            columns={['Task ID', 'Title', 'Lead', 'Assignee', 'Priority', 'Due Date', 'Stage']}
            rows={pendingTaskRows}
            empty="No pending tasks."
          />
        </div>
      )}

      {activeTab === 'overdueTasks' && (
        <div className="space-y-4">
          <ReportBlock
            title="Overdue Tasks"
            subtitle="Open tasks that have crossed their due date and need attention"
            actions={<ExportButtons onExport={exportOverdueTasks} />}
            columns={['Task ID', 'Title', 'Lead', 'Assignee', 'Priority', 'Due Date', 'Days Overdue']}
            rows={overdueTaskRows}
            empty="No overdue tasks — all caught up."
          />
        </div>
      )}

      {activeTab === 'dealValue' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <ReportBlock
              title="Deal Value by Stage"
              subtitle="Money locked at each deal stage"
              actions={<ExportButtons onExport={exportDealStages} />}
              columns={['Stage', 'Deals', 'Value', 'Share %']}
              rows={dealStageRows}
              empty="No deals available yet."
            />
            <ReportBlock
              title="Deal Value by Employee"
              subtitle="Sales value owned per employee"
              actions={<ExportButtons onExport={exportDealEmployees} />}
              columns={['Employee', 'Deals', 'Value', 'Share %']}
              rows={dealEmployeeRows}
              empty="No deals available yet."
            />
          </div>
          <ReportBlock
            title="Deal Register"
            subtitle="Every deal in the pipeline with its value"
            actions={<ExportButtons onExport={exportDealValue} />}
            columns={['Deal', 'Client / Product', 'Stage', 'Employee', 'Price']}
            rows={dealDetailRows}
            empty="No deals available yet."
          />
        </div>
      )}

      {activeTab === 'attribution' && (
        <div className="space-y-4 text-xs">
          <div className="flex items-center justify-between bg-card p-4 rounded-xl border border-border">
            <div>
              <h2 className="text-sm font-bold text-foreground">Closed-Won Revenue Attribution Matrix</h2>
              <p className="text-xs text-muted">Multi-dimensional attribution grouped by month, sales representative, and lead source.</p>
            </div>
            <div className="flex items-center gap-2">
              <label className="text-xs font-semibold text-muted">Year:</label>
              <select
                value={attributionYear}
                onChange={(e) => setAttributionYear(Number(e.target.value))}
                className="bg-card border border-border rounded-lg px-2.5 py-1 text-xs text-foreground"
              >
                {[2024, 2025, 2026, 2027].map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <CrmKpiCard
              label="Total Won Deals"
              value={attribution?.total_won_count ?? '0'}
              icon={Trophy}
              tone="emerald"
            >
              <div className="text-[11px] mt-0.5 text-muted">Decided closed-won transactions</div>
            </CrmKpiCard>
            <CrmKpiCard
              label="Won Revenue"
              value={formatINR(attribution?.total_won_value ?? 0)}
              symbol={tenantCurrencySymbol()}
              tone="teal"
            >
              <div className="text-[11px] mt-0.5 text-muted">Total closed-won contract value</div>
            </CrmKpiCard>
            <CrmKpiCard
              label="Top Performing Rep"
              value={attribution?.by_rep?.[0]?.rep || '—'}
              icon={UserCheck}
              tone="blue"
            >
              <div className="text-[11px] mt-0.5 text-muted">
                {attribution?.by_rep?.[0] ? `${formatINR(attribution.by_rep[0].value)} won` : 'No data'}
              </div>
            </CrmKpiCard>
            <CrmKpiCard
              label="Top Lead Source"
              value={attribution?.by_source?.[0]?.source || '—'}
              icon={Globe}
              tone="purple"
            >
              <div className="text-[11px] mt-0.5 text-muted">
                {attribution?.by_source?.[0] ? `${formatINR(attribution.by_source[0].value)} won` : 'No data'}
              </div>
            </CrmKpiCard>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <ReportBlock
              title="Attribution by Sales Rep"
              subtitle="Closed-won volume per representative"
              actions={<ExportButtons onExport={(fmt) => runExport(fmt, 'CRM_Attribution_By_Rep', ['Representative', 'Won Deals', 'Revenue Value (INR)'], (attribution?.by_rep || []).map((r) => [r.rep, r.count, Number(r.value) || 0]))} />}
              columns={['Representative', 'Won Deals', 'Revenue Value']}
              rows={(attribution?.by_rep || []).map((r) => [r.rep, r.count, formatINR(r.value)])}
              empty="No won deals attributed yet."
            />
            <ReportBlock
              title="Attribution by Lead Source"
              subtitle="Marketing & inbound channel performance"
              actions={<ExportButtons onExport={(fmt) => runExport(fmt, 'CRM_Attribution_By_Source', ['Lead Source', 'Won Deals', 'Revenue Value (INR)'], (attribution?.by_source || []).map((s) => [s.source, s.count, Number(s.value) || 0]))} />}
              columns={['Lead Source', 'Won Deals', 'Revenue Value']}
              rows={(attribution?.by_source || []).map((s) => [s.source, s.count, formatINR(s.value)])}
              empty="No won deals attributed yet."
            />
          </div>

          <ReportBlock
            title="Monthly Revenue Realization"
            subtitle="Closed-won revenue by month"
            actions={<ExportButtons onExport={(fmt) => runExport(fmt, 'CRM_Monthly_Revenue', ['Month', 'Won Deals', 'Total Value (INR)'], (attribution?.by_month || []).map((m) => [m.month, m.count, Number(m.value) || 0]))} />}
            columns={['Month', 'Won Deals', 'Total Value']}
            rows={(attribution?.by_month || []).map((m) => [m.month, m.count, formatINR(m.value)])}
            empty="No monthly won deals yet."
          />

          <ReportBlock
            title="Closed-Won Deals Detail Register"
            subtitle="Drilldown list of all won deals"
            actions={
              <ExportButtons
                onExport={(fmt) =>
                  runExport(
                    fmt,
                    'CRM_Won_Revenue_Attribution',
                    ['Deal No', 'Title', 'Customer', 'Representative', 'Source', 'Month', 'Value (INR)'],
                    (attribution?.deals || []).map((d) => [d.deal_number, d.title, d.customer_name, d.rep, d.source, d.month, d.value])
                  )
                }
              />
            }
            columns={['Deal No', 'Title', 'Customer', 'Representative', 'Source', 'Month', 'Value']}
            rows={(attribution?.deals || []).map((d) => [d.deal_number, d.title, d.customer_name || '—', d.rep, d.source, d.month, formatINR(d.value)])}
            empty="No deals available."
          />
        </div>
      )}
    </div>
  );
}