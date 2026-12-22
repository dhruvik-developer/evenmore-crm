import CrmKpiCard from '../common/CrmKpiCard';
import { useEffect, useMemo, useRef, useState } from 'react';
import PageHeader from '../../../components/ui/PageHeader';
import LeadsTabs from './LeadsTabs';
import FilterPanel from './FilterPanel';
import LeadsTable from './LeadsTable';
import LeadCardGridView from './LeadCardGridView';
import LeadGridView from './LeadGridView';
import LeadMapView from './LeadMapView';
import Pagination from '../../../components/ui/Pagination';
import NotesDrawer from './NotesDrawer';
import CreateLeadModal from './CreateLeadModal';
import ConvertLeadModal from './ConvertLeadModal';
import MarkLostLeadModal from './MarkLostLeadModal';
import LeadGuideModal from './LeadGuideModal';
import BulkAssignModal from './components/BulkAssignModal';
import InfoBanner from '../common/InfoBanner';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAppStore } from '../../../stores/appStore';
import { Users, UserPlus, Clock, TrendingUp, Download, Printer, IndianRupee, Layers } from 'lucide-react';
import { computeCrmKpis, isLeadNew } from '../common/crmKpis';
import { isTaskOpen, taskDueISO } from '../common/crmTaskStatus';
import { toISODate, getCurrentISODate } from '../../../utils/dateUtils';
import { useCrmStore } from '../../../stores/crmStore';
import { formatCurrency, tenantCurrencySymbol } from '../../../utils/currencyUtils';
import { describeError } from '../../../services/crmSync';
import { exportToCSV } from '../../../services/exportUtils';
import { runLeadStageAutomation } from '../../../services/leadStageAutomation';
import { emitCrmEvent, CRM_EVENT_TYPES } from '../../../services/crmEventNotifications';
import { useERP } from '../../../context/ERPContext';
import { attachLeadSubResources } from './leadSubResources';
import { activeLeadForm } from '../../../services/leadFormFields';
import { setActiveFormId } from '../../../services/crmForms';
import { getLeadOrigin } from '../../../utils/leadOrigin';
import { uploadFileToBackend } from '../../../services/fileUploadService';
import api from '../../../services/api';

const INITIAL_FILTERS = { statuses: [], sources: [], origins: [], systemDefined: [], provider: '', search: '' };
const INITIAL_SORT = { field: 'dueDate', direction: 'ascending' };

const SORT_OPTIONS = [
  { value: '', label: 'None' },
  { value: 'dueDate', label: 'Due Date' },
  { value: 'leadNumber', label: 'Lead ID' },
  { value: 'name', label: 'Lead Name' },
  { value: 'company', label: 'Company' },
  { value: 'email', label: 'Email' },
  { value: 'phone', label: 'Phone' },
  { value: 'source', label: 'Lead Source' },
  { value: 'owner', label: 'Lead Owner' },
  { value: 'status', label: 'Lead Status' },
  { value: 'createdOn', label: 'Created On' },
];

const LEAD_EXPORT_FIELDS = [
  ['Lead Name', 'name'],
  ['Company', 'company'],
  ['Email', 'email'],
  ['Phone', 'phone'],
  ['Lead Source', 'source'],
  ['Title', 'jobTitle'],
  ['Industry', 'industry'],
  ['Lead Owner', 'owner'],
  ['Status', 'status'],
  ['Created On', 'createdOn'],
];

function escapeExportHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function exportLeadRows(rows) {
  return rows.map((lead) => LEAD_EXPORT_FIELDS.map(([, key]) => lead[key] ?? ''));
}

function downloadLeadsAsExcel(rows) {
  const headers = LEAD_EXPORT_FIELDS.map(([label]) => label);
  const tableRows = rows.map((lead) => `<tr>${LEAD_EXPORT_FIELDS.map(([, key]) => `<td>${escapeExportHtml(lead[key])}</td>`).join('')}</tr>`).join('');
  const table = `<table><thead><tr>${headers.map((header) => `<th>${escapeExportHtml(header)}</th>`).join('')}</tr></thead><tbody>${tableRows}</tbody></table>`;
  const blob = new Blob([table], { type: 'application/vnd.ms-excel' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'leads_details.xls';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function printLeadsDocument(rows) {
  const printWindow = window.open('', '_blank', 'width=1200,height=800');
  if (!printWindow) return;
  const headers = LEAD_EXPORT_FIELDS.map(([label]) => `<th>${escapeExportHtml(label)}</th>`).join('');
  const tableRows = rows.map((lead) => `<tr>${LEAD_EXPORT_FIELDS.map(([, key]) => `<td>${escapeExportHtml(lead[key] || '—')}</td>`).join('')}</tr>`).join('');
  printWindow.document.write(`<!doctype html><html><head><title>Lead Details</title><style>
    @page { size: A4 landscape; margin: 10mm; }
    * { box-sizing: border-box; }
    body { font-family: Arial, sans-serif; color: #172033; margin: 0; padding: 16px; }
    h1 { font-size: 18px; margin: 0 0 4px; }
    .meta { font-size: 11px; color: #64748b; margin: 0 0 12px; }
    table { border-collapse: collapse; width: 100%; font-size: 10px; table-layout: fixed; }
    thead { display: table-header-group; }
    tr { page-break-inside: avoid; break-inside: avoid; }
    th, td { border: 1px solid #cbd5e1; padding: 5px 6px; text-align: left; vertical-align: top; word-break: break-word; overflow-wrap: anywhere; }
    th { background: #e2e8f0; font-weight: 700; }
    @media print { body { padding: 0; } }
  </style></head><body><h1>Lead Details</h1><p class="meta">Printed ${rows.length} lead records on ${new Date().toLocaleDateString('en-GB')}</p><table><thead><tr>${headers}</tr></thead><tbody>${tableRows}</tbody></table></body></html>`);
  printWindow.document.close();
  printWindow.focus();
  setTimeout(() => {
    printWindow.print();
  }, 250);
}

const leadsGuide = {
  title: 'CRM Leads',
  subtitle: 'Capture, qualify, and convert prospective customer opportunities.',
  purpose: 'A lead is a prospective customer or business opportunity that can be qualified, assigned, followed up, and converted into a customer or sales opportunity.',
  workflow: ['Lead Captured', 'Assigned to Owner', 'Qualification', 'Follow-up', 'Converted'],
  keyTerms: [
    { term: 'Lead', definition: 'A person or company that may become a customer.' },
    { term: 'Lead Source', definition: 'The channel that generated the lead, such as a referral, campaign, or website.' },
    { term: 'Lead Owner', definition: 'The team member responsible for follow-up and progress.' },
    { term: 'Qualification', definition: 'The process of confirming need, fit, timing, and purchase intent.' },
    { term: 'Follow-up', definition: 'A planned call, email, note, or task used to move the lead forward.' },
    { term: 'Conversion', definition: 'Turning a qualified lead into a customer or active sales opportunity.' },
  ],
};

function getSortValue(lead, field) {
  if (field === 'createdOn') {
    const ts = new Date(lead.createdOn).getTime();
    return Number.isNaN(ts) ? 0 : ts;
  }
  return String(lead[field] ?? '').toLowerCase();
}

export default function LeadsPage() {
  const navigate = useNavigate();
  const leadRows = useCrmStore((s) => s.leads);
  const stages = useCrmStore((s) => s.stages);
  const crmTasks = useCrmStore((s) => s.tasks);
  const crmDeals = useCrmStore((s) => s.deals);
  const leadKpis = useMemo(() => {
    const currency = localStorage.getItem('evenmore_currency') || 'INR (₹)';
    // Same selector as the CRM Dashboard and CRM Reports (BUG-030).
    const k = computeCrmKpis({ leads: leadRows, tasks: crmTasks, deals: crmDeals });
    return {
      total: k.totalLeads,
      active: k.activeLeads,
      fresh: k.newLeads,
      pendingTasks: k.pendingTasks,
      overdueTasks: k.overdueTasks,
      pipelineDeals: k.pipelineDeals,
      pipelineValue: formatCurrency(k.pipelineValue, currency, { noDecimals: true }),
      expected: formatCurrency(k.revenueExpected, currency),
    };
  }, [leadRows, crmTasks, crmDeals]);
  const crmLoading = useCrmStore((s) => s.status.loading);
  const crmError = useCrmStore((s) => s.status.error);
  const crmLoaded = useCrmStore((s) => s.status.loaded);
  const createLeadRecord = useCrmStore((s) => s.createLead);
  const updateLeadRecord = useCrmStore((s) => s.updateLead);
  const markLeadsLost = useCrmStore((s) => s.markLeadsLost);
  const reopenLeadRecord = useCrmStore((s) => s.reopenLead);
  const toggleLeadPin = useCrmStore((s) => s.toggleLeadPin);
  const convertLeadRecord = useCrmStore((s) => s.convertLead);
  const [convertTarget, setConvertTarget] = useState(null);
  const showToast = useAppStore((s) => s.showToast);
  const firstStageId = useCrmStore((s) => (
    [...s.stages]
      .filter((stage) => stage.isActive !== false)
      .sort((a, b) => (Number(a.order ?? a.sequence) || 0) - (Number(b.order ?? b.sequence) || 0))[0]?.id
  ));
  const { items } = useERP() || {};
  const teamMembers = useCrmStore((s) => s.teamMembers);
  const [activeTab, setActiveTab] = useState('All Leads');
  const [selected, setSelected] = useState([]);
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const permissions = useAppStore((s) => s.permissions) || [];
  const currentUser = useAppStore((s) => s.currentUser);
  const isSuperOrAdmin = Boolean(currentUser?.isSuperuser || currentUser?.isAdmin);
  const canCreateLead = Boolean(isSuperOrAdmin || permissions.includes('create_lead') || permissions.includes('*'));
  const canDeleteLead = Boolean(isSuperOrAdmin || permissions.includes('delete_lead') || permissions.includes('*'));
  const canEditLead = Boolean(isSuperOrAdmin || permissions.includes('edit_lead') || permissions.includes('*'));
  const canMoveLead = Boolean(isSuperOrAdmin || permissions.includes('move_lead') || permissions.includes('*'));
  // Matches backend is_crm_admin: only admins may reopen a lost lead.
  const canReopenLead = Boolean(isSuperOrAdmin || permissions.includes('menu_admin') || permissions.includes('*'));
  // Same rule as the server: only these roles may hand a lead to someone else.
  const canReassignLead = canEditLead && Boolean(
    isSuperOrAdmin || ['reassign_crm_task', 'assign_task', 'manage_task_allocation', '*'].some((p) => permissions.includes(p))
  );
  const canExportLead = Boolean(isSuperOrAdmin || permissions.includes('export_excel') || permissions.includes('*'));

  const [isSortOpen, setIsSortOpen] = useState(false);
  const [isCreateLeadOpen, setIsCreateLeadOpen] = useState(false);
  const [isBulkAssignOpen, setIsBulkAssignOpen] = useState(false);
  const refresh = useCrmStore((s) => s.refresh);
  const [searchParams, setSearchParams] = useSearchParams();

  // Leads also arrive without anyone here creating them -- from the lead
  // integrations' webhooks and public forms -- and nothing pushes those to the
  // browser. Re-read on opening the page and when the tab comes back into
  // view, so they show without a full reload.
  useEffect(() => {
    if (!refresh) return undefined;
    refresh('leads');
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh('leads');
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refresh]);

  useEffect(() => {
    if (searchParams.get('openCreate') === 'true') {
      setIsCreateLeadOpen(true);
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete('openCreate');
      setSearchParams(nextParams, { replace: true });
    }
    const originParam = searchParams.get('origin');
    if (originParam && ['manual_form', 'meta_ads', 'other'].includes(originParam)) {
      setAppliedFilters((prev) => ({ ...prev, origins: [originParam] }));
      setDraftFilters((prev) => ({ ...prev, origins: [originParam] }));
    }
    const providerParam = searchParams.get('provider');
    if (providerParam) {
      setAppliedFilters((prev) => ({ ...prev, provider: providerParam }));
      setDraftFilters((prev) => ({ ...prev, provider: providerParam }));
    }
  }, [searchParams, setSearchParams]);

  const [showCreateArrow, setShowCreateArrow] = useState(false);
  const [showLeadTour, setShowLeadTour] = useState(false);
  const [isPrintOpen, setIsPrintOpen] = useState(false);
  const [isGuideOpen, setIsGuideOpen] = useState(false);
  const [leadView, setLeadView] = useState('list');
  const [appliedFilters, setAppliedFilters] = useState(INITIAL_FILTERS);
  const [draftFilters, setDraftFilters] = useState(INITIAL_FILTERS);
  const [appliedSort, setAppliedSort] = useState(INITIAL_SORT);
  const [draftSort, setDraftSort] = useState(INITIAL_SORT);
  const [noteTarget, setNoteTarget] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [bulkDeleteTargets, setBulkDeleteTargets] = useState([]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const selectedLeads = useMemo(
    () => leadRows.filter((lead) => selected.includes(lead.id)),
    [leadRows, selected],
  );
  const selectedLead = selectedLeads[0] ?? null;

  const activeStageId = useMemo(
    () => (activeTab === 'All Leads' ? null : stages.find((st) => st.name === activeTab)?.id ?? null),
    [activeTab, stages],
  );

  const leadDueMap = useMemo(() => {
    const map = new Map();
    for (const task of crmTasks) {
      if (!isTaskOpen(task)) continue;
      const lid = String(task.leadId ?? '').trim();
      if (!lid) continue;
      const dueIso = taskDueISO(task);
      const existing = map.get(lid);
      if (!existing) {
        map.set(lid, { hasOpenTask: true, earliestDue: dueIso });
      } else if (dueIso && (!existing.earliestDue || dueIso < existing.earliestDue)) {
        existing.earliestDue = dueIso;
      }
    }
    return map;
  }, [crmTasks]);

  const rows = useMemo(() => {
    const filtered = leadRows.filter((l) => {
      if (activeTab !== 'All Leads' && l.status !== activeTab && (!activeStageId || l.stageId !== activeStageId)) return false;
      if (appliedFilters.statuses.length > 0 && !appliedFilters.statuses.includes(l.status)) return false;
      if (appliedFilters.sources.length > 0 && !appliedFilters.sources.includes(l.source)) return false;
      if (appliedFilters.origins.length > 0 && !appliedFilters.origins.includes(getLeadOrigin(l).key)) return false;
      if (appliedFilters.provider && String(l.sourceProvider || '').trim().toLowerCase() !== String(appliedFilters.provider).trim().toLowerCase()) return false;
      if (appliedFilters.search) {
        const h = `${l.name} ${l.company} ${l.email} ${l.phone}`.toLowerCase();
        if (!h.includes(String(appliedFilters.search ?? '').toLowerCase())) return false;
      }
      return true;
    });

    const todayISO = getCurrentISODate();
    const isFreshNewLead = (lead) => {
      if (!isLeadNew(lead)) return false;
      const createdISO = toISODate(lead.created_at || lead.createdOn);
      return Boolean(createdISO) && createdISO >= todayISO;
    };
    const createdTimestamp = (lead) => {
      const ts = new Date(lead.created_at || lead.createdOn || 0).getTime();
      return Number.isNaN(ts) ? 0 : ts;
    };

    const dir = appliedSort.direction === 'descending' ? -1 : 1;
    return [...filtered].sort((a, b) => {
      // 1. Pinned leads always appear at the very top of the list.
      const pinA = Boolean(a.isPinned);
      const pinB = Boolean(b.isPinned);
      if (pinA !== pinB) return pinA ? -1 : 1;

      // 2. Newly arrived leads (New stage created today) appear right after pinned leads.
      if (!appliedSort.field || appliedSort.field === 'dueDate') {
        const newA = isFreshNewLead(a);
        const newB = isFreshNewLead(b);
        if (newA !== newB) return newA ? -1 : 1;
        if (newA && newB) {
          const tsDiff = createdTimestamp(b) - createdTimestamp(a);
          if (tsDiff !== 0) return tsDiff;
          return String(b.leadNumber || b.id).localeCompare(String(a.leadNumber || a.id));
        }
      }

      if (!appliedSort.field) return 0;

      if (appliedSort.field === 'dueDate') {
        const infoA = leadDueMap.get(String(a.id));
        const infoB = leadDueMap.get(String(b.id));
        const dueA = infoA?.earliestDue || '';
        const dueB = infoB?.earliestDue || '';
        // Leads with a due task always appear before leads without one.
        if (Boolean(dueA) !== Boolean(dueB)) return dueA ? -1 : 1;
        if (dueA && dueB && dueA !== dueB) {
          return dueA.localeCompare(dueB) * dir;
        }
        const openA = Boolean(infoA?.hasOpenTask);
        const openB = Boolean(infoB?.hasOpenTask);
        if (openA !== openB) return openA ? -1 : 1;
        return String(a.leadNumber || a.id).localeCompare(String(b.leadNumber || b.id));
      }
      const av = getSortValue(a, appliedSort.field);
      const bv = getSortValue(b, appliedSort.field);
      if (av < bv) return -1 * dir;
      if (av > bv) return 1 * dir;
      return String(a.id).localeCompare(String(b.id));
    });
  }, [activeStageId, activeTab, appliedFilters, appliedSort, leadDueMap, leadRows]);

  useEffect(() => {
    // Other CRM views listen for this to re-read what the server now holds.
    window.dispatchEvent(new Event('crm:data-updated'));
  }, [leadRows]);

  useEffect(() => {
    setPage(1);
  }, [activeTab, appliedFilters, appliedSort, leadRows, pageSize]);

  // Say why the list is empty: still loading, failed, no leads at all, or filtered out.
  let leadsEmptyText = 'No leads match the current filters.';
  if (crmError && leadRows.length === 0) leadsEmptyText = `Leads could not be loaded: ${crmError}`;
  else if ((crmLoading || !crmLoaded) && leadRows.length === 0) leadsEmptyText = 'Loading leads…';
  else if (leadRows.length === 0) leadsEmptyText = 'No leads yet. Use Create Lead to add the first one.';

  const pagedRows = useMemo(() => {
    const start = (page - 1) * pageSize;
    return rows.slice(start, start + pageSize);
  }, [rows, page, pageSize]);

  function handlePageSizeChange(nextSize) {
    setPageSize(nextSize);
    setPage(1);
  }

  async function updateLead(id, updates) {
    const oldLead = leadRows.find((l) => l.id === id);
    const payload = { ...(updates || {}) };
    if (payload.source !== undefined && payload.sourceId === undefined) {
      const matchedSource = (useCrmStore.getState().sources || []).find(
        (s) => s && String(s.name || '').trim().toLowerCase() === String(payload.source || '').trim().toLowerCase()
      );
      if (matchedSource?.id) payload.sourceId = matchedSource.id;
    }
    if (payload.owner !== undefined && payload.ownerId === undefined) {
      const matchedOwner = (teamMembers || []).find(
        (u) => u && String(u.name || '').trim().toLowerCase() === String(payload.owner || '').trim().toLowerCase()
      );
      if (matchedOwner?.id) payload.ownerId = matchedOwner.id;
    }
    try {
      const saved = await updateLeadRecord(id, payload);
      const updatedLead = { ...(oldLead || {}), ...payload, ...(saved || {}) };
      if (oldLead && updates?.status && updates.status !== oldLead.status) {
        try {
          await runLeadStageAutomation(updatedLead, updates.status, { previousStage: oldLead.status });
        } catch (e) {
          console.error('[CRM Automation] Error in updateLead automation:', e);
        }
      }
    } catch (err) {
      showToast?.(`Lead not saved — ${describeError(err)}`);
    }
  }

  const toggleOne = (id) => setSelected((s) => s.includes(id) ? s.filter((x) => x !== id) : [...s, id]);
  const toggleAll = () => {
    const ids = rows.map((r) => r.id);
    const allIn = ids.length > 0 && ids.every((id) => selected.includes(id));
    setSelected(allIn ? selected.filter((id) => !ids.includes(id)) : [...new Set([...selected, ...ids])]);
  };

  function clearSelected() {
    setSelected([]);
  }

  function openNotes(lead) {
    setNoteTarget(lead ?? selectedLead);
  }

  function closeNotes() {
    setNoteTarget(null);
  }

  function openLeadDetails(lead, tab) {
    const target = lead ?? selectedLead;
    if (!target) return;
    navigate(`/crm/leads/${target.id}${tab ? `?tab=${encodeURIComponent(tab)}` : ''}`);
  }

  /** Opens the lead's own Edit Lead Information dialog. */
  function editLeadDetails(lead) {
    if (!lead) return;
    navigate(`/crm/leads/${lead.id}?edit=1`);
  }

  async function handleReopenLead(lead) {
    if (!lead) return;
    try {
      await reopenLeadRecord(lead.id);
      showToast?.(`${lead.name} reopened and moved to In Progress.`);
    } catch (err) {
      showToast?.(`Lead not reopened — ${describeError(err)}`);
    }
  }

  async function convertLeadToCustomer(lead) {
    try {
      const result = await convertLeadRecord(lead.id, { createCustomer: true });
      setConvertTarget(null);
      showToast(`${lead.name} converted to customer ${result?.customer?.name || lead.company || lead.name}.`);
    } catch (err) {
      showToast(err?.message || 'Could not convert the lead. Please try again.');
    }
  }

  function goToLeads() {
    navigate('/crm/leads');
  }

  function openTaskForm(lead) {
    const target = lead ?? selectedLead;
    if (target && !selected.includes(target.id)) {
      setSelected([target.id]);
    }
    navigate('/crm/tasks');
  }

  function openFilterPanel() {
    setDraftFilters(appliedFilters);
    setIsFilterOpen(true);
  }

  function closeFilterPanel() {
    setDraftFilters(appliedFilters);
    setIsFilterOpen(false);
  }

  function openSortPanel() {
    setDraftSort(appliedSort);
    setIsSortOpen(true);
  }

  function closeSortPanel() {
    setDraftSort(appliedSort);
    setIsSortOpen(false);
  }

  function updateDraftFilter(key, value) {
    setDraftFilters((current) => ({ ...current, [key]: value }));
  }

  function updateDraftSort(key, value) {
    setDraftSort((current) => ({ ...current, [key]: value }));
  }

  function clearDraftFilters() {
    setDraftFilters(INITIAL_FILTERS);
    setAppliedFilters(INITIAL_FILTERS);
  }

  function applyFilters() {
    setAppliedFilters(draftFilters);
    setIsFilterOpen(false);
  }

  function applySort() {
    setAppliedSort(draftSort.field ? draftSort : INITIAL_SORT);
    setIsSortOpen(false);
  }

  function clearSort() {
    const cleared = { field: '', direction: 'ascending' };
    setAppliedSort(cleared);
    setDraftSort(cleared);
    setIsSortOpen(false);
  }

  function handleColumnSort(field) {
    const nextSort = appliedSort.field === field
      ? { field, direction: appliedSort.direction === 'ascending' ? 'descending' : 'ascending' }
      : { field, direction: 'ascending' };
    setAppliedSort(nextSort);
    setDraftSort(nextSort);
  }

  async function exportLeads(format) {
    const headers = LEAD_EXPORT_FIELDS.map(([label]) => label);
    if (format === 'CSV') exportToCSV('leads_details', headers, exportLeadRows(rows));
    if (format === 'Excel') downloadLeadsAsExcel(rows);
    if (format === 'Print') printLeadsDocument(rows);
    setIsPrintOpen(false);
  }

  function openCreateLeadModal() {
    setShowLeadTour(showCreateArrow);
    setShowCreateArrow(false);
    setIsCreateLeadOpen(true);
  }

  function formatDisplayDate(value) {
    if (!value) return new Date().toLocaleDateString('en-GB');
    const parts = String(value).split('-');
    if (parts.length === 3) return `${parts[2]}/${parts[1]}/${parts[0]}`;
    return String(value);
  }

  const creatingLeadRef = useRef(false);

  async function handleCreateLead(formData) {
    if (creatingLeadRef.current) return;
    creatingLeadRef.current = true;
    const data = formData ?? {};
    // The server owns the id, the lead number and the stage defaults, so the
    // payload carries only what the user actually typed.
    let createdLead = null;
    try {
      createdLead = await createLeadRecord({
        // A lead has to enter the pipeline somewhere; the first configured
        // stage is where the automation expects it to start.
        stageId: data.stageId || firstStageId,
        name: data.leadName || 'Untitled Lead',
        company: data.company || '',
        phone: data.phone || '',
        email: data.email || '',
        ownerId: data.ownerId || undefined,
        sourceId: data.sourceId || undefined,
        industry: data.industry || undefined,
        jobTitle: data.titleValue || '',
        // Fields from the Lead Create Form builder, keyed by field id.
        customValues: data.customValues && Object.keys(data.customValues).length ? data.customValues : undefined,
        formId: data.formId || undefined,
        createdOn: data.createdOn || undefined,
        country: 'India',
      });
    } catch (err) {
      creatingLeadRef.current = false;
      showToast?.(`Lead not created — ${describeError(err)}`);
      return;
    }
    try {

    if (createdLead) {
      if ((data.products && data.products.length > 0) || (data.leadUsers && data.leadUsers.length > 0)) {
        try {
          await attachLeadSubResources(createdLead.id, {
            products: data.products,
            leadUsers: data.leadUsers,
            items,
            teamMembers,
          });
        } catch (err) {
          console.error('[CRM] Error attaching sub-resources to new lead:', err);
        }
      }
      if (data.taskDate) {
        try {
          await useCrmStore.getState().createTask?.({
            leadId: createdLead.id,
            title: `Follow up with ${createdLead.name || 'Lead'}`,
            dueDate: data.taskDate,
            dueTime: data.taskTime || undefined,
            assigneeId: data.ownerId || undefined,
            status: 'Pending',
            priority: 'Medium',
          });
        } catch (err) {
          console.warn('[CRM] Failed to create initial task for new lead:', err);
        }
      }
      if (data.photoPreview && String(data.photoPreview).startsWith('data:')) {
        try {
          const blob = await fetch(data.photoPreview).then((r) => r.blob());
          const fileId = await uploadFileToBackend(blob, 'lead-photo.png', 'lead_file');
          if (fileId) {
            await api.post(`/crm/leads/${createdLead.id}/files/`, { fileId });
          }
        } catch (err) {
          console.warn('[CRM] Failed to upload lead photo:', err);
        }
      }

      emitCrmEvent({
        type: CRM_EVENT_TYPES.LEAD_CREATED,
        entityType: 'lead',
        entityId: createdLead.id,
        payload: {
          leadRef: createdLead.leadNumber,
          leadName: createdLead.name,
          ownerName: createdLead.owner,
          path: `/crm/leads/${createdLead.id}`,
        },
      });
    }

    setIsCreateLeadOpen(false);
    setShowLeadTour(false);
    setActiveTab('All Leads');
    setAppliedFilters(INITIAL_FILTERS);
    setDraftFilters(INITIAL_FILTERS);
    setAppliedSort(INITIAL_SORT);
    setDraftSort(INITIAL_SORT);
    setLeadView('list');
    setPage(1);
    } finally {
      creatingLeadRef.current = false;
    }
  }

  function openLeadFormBuilder() {
    navigate('/crm/leads/form-builder');
  }

  function openLeadCreateForm() {
    navigate('/crm/leads/create-form');
  }

  function requestDeleteLead(lead) {
    setDeleteTarget(lead);
    setBulkDeleteTargets([]);
  }

  function requestDeleteAll(visibleLeads) {
    if (!visibleLeads || visibleLeads.length === 0) return;
    setDeleteTarget(null);
    setBulkDeleteTargets(visibleLeads);
  }

  // Replaced: also cleared the selection, so Cancel lost the ticked leads.
  // A successful delete drops the deleted ids from the selection itself.
  function closeDeleteLead() {
    setDeleteTarget(null);
    setBulkDeleteTargets([]);
  }

  // The Leads list no longer deletes: "Mark as Lost" moves the leads to the
  // Lost stage and their deals to the Deals pipeline's Lost column.
  async function markLost(leadsToMark, lostReasonId) {
    const ids = leadsToMark.map((lead) => lead.id);
    try {
      await markLeadsLost(ids, lostReasonId);
    } catch (err) {
      showToast?.(`Not marked as lost — ${describeError(err)}`);
      return;
    }
    setSelected((current) => current.filter((id) => !ids.includes(id)));
    closeDeleteLead();
    showToast?.(`${ids.length} ${ids.length === 1 ? 'lead' : 'leads'} marked as lost.`);
  }

  const pinnedLeadIds = useMemo(
    () => leadRows.filter((lead) => lead.isPinned).map((lead) => lead.id),
    [leadRows],
  );

  async function togglePinLead(lead) {
    if (!lead) return;
    try {
      await toggleLeadPin(lead.id);
    } catch (err) {
      showToast?.(`Pin not saved — ${describeError(err)}`);
    }
  }

  const recordActionLead = selectedLeads.length === 1 ? selectedLeads[0] : null;

  function requestDeleteSelection(target) {
    if (Array.isArray(target)) {
      requestDeleteAll(target);
      return;
    }

    const targetLead = leadRows.find((lead) => lead.id === target) ?? recordActionLead;
    if (targetLead) {
      requestDeleteLead(targetLead);
    }
  }

  return (
    <>
      <PageHeader
        title="Leads"
        subtitle="Manage and track all your CRM leads."
        guide={leadsGuide}
        actions={
          canCreateLead ? (
          <div className="relative inline-block">
            {showCreateArrow && (
              <div className="absolute right-0 top-[calc(100%+1px)] z-50 flex flex-col items-end">
                <svg width="72" height="42" viewBox="0 0 72 42" fill="none" className="mb-[-9px] mr-[52px]" aria-hidden="true">
                  <path d="M58 3 C 58 26, 40 37, 16 33" stroke="#1d6bff" strokeWidth="3.5" strokeLinecap="round" fill="none" />
                  <path d="M27 27 L15 33 L25 40" stroke="#1d6bff" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                </svg>
                <div className="inline-flex w-max max-w-[240px] items-start gap-2.5 rounded-[16px] bg-[#1d6bff] px-4 py-3 text-left text-[14px] font-medium leading-snug text-white shadow-[0_4px_14px_rgba(29,107,255,0.35)]">
                  <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white text-[15px] font-bold text-[#1d6bff]">2</span>
                  <span>Click the Create Lead</span>
                </div>
              </div>
            )}
            <button type="button" className="btn-primary" onClick={openCreateLeadModal}>
              + Create Lead
            </button>
          </div>
          ) : null
        }
      />

      <InfoBanner
        storageKey="infoBannerLeadsV1"
        title="Why use Leads?"
        text="These are potential customers tracked across stages. You capture a lead once, then calls, tasks, quotations and deals stay linked to it."
      />

      <div className="grid gap-3 my-4 grid-cols-2 sm:grid-cols-3 xl:grid-cols-6">
        <CrmKpiCard label="Total Leads" value={leadKpis.total} icon={Layers} tone="teal">
          <div className="text-[11px] mt-0.5 text-muted">{leadKpis.active} active</div>
        </CrmKpiCard>

        <CrmKpiCard label="Active Leads" value={leadKpis.active} icon={Users} tone="blue">
          <div className="text-[11px] mt-0.5 text-muted">{leadRows.length} total leads</div>
        </CrmKpiCard>

        <CrmKpiCard label="New Leads" value={leadKpis.fresh} icon={UserPlus} tone="emerald">
          <div className="text-[11px] mt-0.5 text-muted">in the New stage</div>
        </CrmKpiCard>

        <CrmKpiCard label="Pending Tasks" value={leadKpis.pendingTasks} icon={Clock} tone="amber">
          <div className="text-[11px] mt-0.5 text-muted">{leadKpis.overdueTasks} overdue</div>
        </CrmKpiCard>

        <CrmKpiCard label="Deals in Pipeline" value={leadKpis.pipelineDeals} icon={TrendingUp} tone="purple">
          <div className="text-[11px] mt-0.5 text-muted">{leadKpis.pipelineValue}</div>
        </CrmKpiCard>

        <CrmKpiCard label="Expected Revenue" value={leadKpis.expected} symbol={tenantCurrencySymbol()} tone="rose">
          <div className="text-[11px] mt-0.5 text-muted">open deals + open leads</div>
        </CrmKpiCard>
      </div>

      <LeadsTabs
        activeTab={activeTab}
        onChange={setActiveTab}
        isFilterOpen={isFilterOpen}
        onToggleFilter={() => (isFilterOpen ? closeFilterPanel() : openFilterPanel())}
        activeFilterCount={
          appliedFilters.statuses.length +
          appliedFilters.sources.length +
          appliedFilters.origins.length +
          appliedFilters.systemDefined.length
        }
        isSortOpen={isSortOpen}
        sortDraft={draftSort}
        sortApplied={appliedSort}
        sortOptions={SORT_OPTIONS}
        onToggleSort={() => (isSortOpen ? closeSortPanel() : openSortPanel())}
        onSortDraftChange={updateDraftSort}
        onApplySort={applySort}
        onCancelSort={closeSortPanel}
        onClearSort={clearSort}
        leadView={leadView}
        onLeadViewChange={setLeadView}
        onOpenGuide={() => setIsGuideOpen(true)}
        recordActionLead={recordActionLead}
        recordActionLeads={selectedLeads}
        onCloseRecordAction={clearSelected}
        onDeleteRecord={canDeleteLead ? requestDeleteSelection : undefined}
        onPrint={canExportLead ? () => setIsPrintOpen(true) : undefined}
        onBulkAssign={canReassignLead ? () => setIsBulkAssignOpen(true) : undefined}
      />

      {isPrintOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4" onClick={() => setIsPrintOpen(false)}>
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md p-6" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-sm font-bold text-slate-900">Export &amp; Print Leads</h2>
                <p className="text-xs text-slate-500 mt-1">Download or print {rows.length} lead records</p>
              </div>
              <button type="button" className="text-slate-400 hover:text-slate-700 text-lg cursor-pointer" onClick={() => setIsPrintOpen(false)} aria-label="Close export options">×</button>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <button type="button" className="btn-outline h-10 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer rounded-xl" onClick={() => exportLeads('CSV')}>
                <Download size={14} /> Download CSV
              </button>
              <button type="button" className="btn-outline h-10 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer rounded-xl" onClick={() => exportLeads('Excel')}>
                <Download size={14} /> Download Excel
              </button>
              <button type="button" className="btn-primary col-span-2 h-10 text-xs font-semibold flex items-center justify-center gap-1.5 bg-blue-600 hover:bg-blue-500 text-white cursor-pointer rounded-xl" onClick={() => exportLeads('Print')}>
                <Printer size={14} /> Print Document
              </button>
            </div>
          </div>
        </div>
      )}

      <div className={`content-grid${isFilterOpen && leadView !== 'map' ? '' : ' content-grid-wide'}`}>
        {isFilterOpen && leadView !== 'map' && (
          <FilterPanel
            statusFilters={draftFilters.statuses}
            sourceFilters={draftFilters.sources}
            originFilters={draftFilters.origins}
            systemDefinedFilters={draftFilters.systemDefined}
            searchFilter={draftFilters.search}
            onStatusChange={(v) => updateDraftFilter('statuses', v)}
            onSourceChange={(v) => updateDraftFilter('sources', v)}
            onOriginChange={(v) => updateDraftFilter('origins', v)}
            onSystemDefinedChange={(v) => updateDraftFilter('systemDefined', v)}
            onSearchChange={(v) => updateDraftFilter('search', v)}
            onApply={applyFilters}
            onClear={clearDraftFilters}
            onClose={closeFilterPanel}
          />
        )}
        <div className="table-col">
          {leadView === 'tile' ? (
            <>
              <LeadCardGridView
                rows={pagedRows}
                emptyText={leadsEmptyText}
                selected={selected}
                pinnedLeadIds={pinnedLeadIds}
                onTogglePin={canEditLead ? togglePinLead : undefined}
                onToggleOne={toggleOne}
                onRequestDelete={canDeleteLead ? requestDeleteLead : undefined}
                onAddNote={openNotes}
                onOpenLead={openLeadDetails}
              />
              <div className="table-card pager-wrap px-3" style={{ marginTop: 10 }}>
                <Pagination
                  total={rows.length}
                  page={page}
                  pageSize={pageSize}
                  onChange={setPage}
                  pageSizeOptions={[10, 20, 50, 100]}
                  onPageSizeChange={handlePageSizeChange}
                />
              </div>
            </>
          ) : leadView === 'map' ? (
            <LeadMapView
              rows={rows}
              selected={selected}
              onToggleOne={toggleOne}
              onAddNote={openNotes}
              onOpenListView={() => setLeadView('list')}
              onOpenLead={openLeadDetails}
            />
          ) : (
            <>
              <LeadsTable
                rows={pagedRows}
                emptyText={leadsEmptyText}
                selected={selected}
                pinnedLeadIds={pinnedLeadIds}
                stages={stages}
                sortField={appliedSort.field}
                sortDirection={appliedSort.direction}
                onSort={handleColumnSort}
                onTogglePin={canEditLead ? togglePinLead : undefined}
                onToggleOne={toggleOne}
                onRequestDelete={canDeleteLead ? requestDeleteLead : undefined}
                onToggleAll={toggleAll}
                onAddNote={openNotes}
                onOpenLead={openLeadDetails}
                onEditLead={canEditLead ? editLeadDetails : undefined}
                onConvertLead={canEditLead ? setConvertTarget : undefined}
                onMarkLost={canMoveLead ? requestDeleteLead : undefined}
                onReopenLead={canReopenLead ? handleReopenLead : undefined}
                onUpdateLead={canEditLead ? updateLead : undefined}
                canEditLead={canEditLead}
                canDeleteLead={canDeleteLead}
                footer={(
                  <Pagination
                    total={rows.length}
                    page={page}
                    pageSize={pageSize}
                    onChange={setPage}
                    pageSizeOptions={[10, 20, 50, 100]}
                    onPageSizeChange={handlePageSizeChange}
                  />
                )}
              />
            </>
          )}
        </div>
      </div>

      <NotesDrawer lead={noteTarget} isOpen={Boolean(noteTarget)} onClose={closeNotes} onCreateTask={openTaskForm} />
      {(deleteTarget || bulkDeleteTargets.length > 0) && (
        <MarkLostLeadModal
          lead={deleteTarget}
          leads={bulkDeleteTargets}
          onClose={closeDeleteLead}
          onConfirm={markLost}
        />
      )}
      <ConvertLeadModal
        lead={convertTarget}
        onClose={() => setConvertTarget(null)}
        onConfirm={convertLeadToCustomer}
      />
      <CreateLeadModal
        isOpen={isCreateLeadOpen}
        showTour={showLeadTour}
        onClose={() => { setIsCreateLeadOpen(false); setShowLeadTour(false); }}
        onCreate={handleCreateLead}
        onEditLayout={(draft) => {
          setIsCreateLeadOpen(false);
          setShowLeadTour(false);
          const active = activeLeadForm();
          const targetFormId = active?.id;
          if (targetFormId) {
            setActiveFormId(targetFormId);
          }
          navigate('/crm/leads/form-builder' + (targetFormId ? `?formId=${targetFormId}` : ''), {
            state: { draftData: draft, returnTo: '/crm/leads?openCreate=true' },
          });
        }}
      />
      <LeadGuideModal isOpen={isGuideOpen} onClose={() => setIsGuideOpen(false)} />
      <BulkAssignModal
        isOpen={isBulkAssignOpen}
        onClose={() => setIsBulkAssignOpen(false)}
        selectedLeads={selectedLeads}
        onSuccess={async () => {
          clearSelected();
          await Promise.all([refresh?.('leads'), refresh?.('tasks')]);
        }}
      />
    </>
  );
}
