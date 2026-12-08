import DealDetailView from './DealDetailView';
import { useAsyncConfirm } from '../../../components/ui/useAsyncConfirm';
import CrmKpiCard from '../common/CrmKpiCard';
import Modal from '../../../components/ui/Modal';
import PageHeader from '../../../components/ui/PageHeader';
import { Pagination } from '../../../components/ui/Pagination';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Search,
  RotateCcw,
  Handshake,
  Trophy,
  Clock,
  TrendingUp,
  LayoutGrid,
  List as ListIcon,
  MoreVertical,
  X,
  Building2,
  Calendar,
  CheckCircle2,
  XCircle,
  Send,
  FileText,
  Edit2,
  Trash2,
  Phone,
  Tag,
  Globe,
  Package,
  Flag,
  UserRound,
  ChevronDown,
  Inbox,
  AlertTriangle,
  MoveRight,
  SlidersHorizontal,
  Printer,
  Info,
  ShoppingCart,
  AlertCircle,
  FileSpreadsheet,
} from 'lucide-react';

import PartySelector from '../../../components/common/PartySelector';
import { LineItemEditor } from '../../../components/common/LineItemEditor';
import { loadDeals, saveDeals, buildDeal, ownerIdFor, EMPTY_DEAL_FORM, getInitialsFromName, getAvatarColorFromName } from '../../../services/dealService';
import { useCrmStore } from '../../../stores/crmStore';
import { useERP } from '../../../context/ERPContext';
import { useAppStore } from '../../../stores/appStore';
import { sessionCan } from '../../../services/lazyModules';
import { toISODate } from '../../../utils/dateUtils';
import { api } from '../../../services/api';
import StageTaskFormModal from './StageTaskFormModal';

const DEFAULT_DEAL_STAGES = ['Draft', 'Sent', 'Open', 'Revised', 'Declined', 'Won', 'Lost'];
const DEFAULT_SOURCES = ['Website', 'Referral', 'Walk-in', 'Trade Show', 'Cold Call', 'Social Media'];
const DATE_RANGES = ['All Time', 'Last 30 Days', 'This Quarter', 'This Year'];

function uniqueLabels(values) {
  return [...new Set(values.map((v) => String(v || '').trim()).filter(Boolean))];
}

/** Whether a deal's date falls inside one of the `DATE_RANGES` windows. */
function inDateRange(deal, range) {
  if (!range || range === 'All Time') return true;
  const iso = toISODate(deal.createdAt ? String(deal.createdAt).slice(0, 10) : deal.date);
  if (!iso) return false;
  const now = new Date();
  let start;
  if (range === 'Last 30 Days') start = new Date(now.getTime() - 30 * 86400000);
  else if (range === 'This Quarter') start = new Date(now.getFullYear(), Math.floor(now.getMonth() / 3) * 3, 1);
  else if (range === 'This Year') start = new Date(now.getFullYear(), 0, 1);
  else return true;
  return iso >= toISODate(start);
}

function formatCompactINR(value) {
  const n = Number(value) || 0;
  if (n >= 10000000) return `₹ ${(n / 10000000).toFixed(2)} Cr`;
  if (n >= 100000) return `₹ ${(n / 100000).toFixed(1)} Lakh`;
  return `₹ ${Math.round(n).toLocaleString('en-IN')}`;
}

const STAGE_STYLES = {
  Draft: {
    title: 'Draft',
    icon: FileText,
    iconColor: 'bg-blue-50 text-blue-600 border border-blue-200',
    topBar: 'bg-blue-500',
    headerBadge: 'bg-blue-50 text-blue-700 border border-blue-200',
    countBadge: 'bg-blue-50 text-blue-700 border border-blue-200 font-bold',
    accentColor: 'text-blue-600',
  },
  Sent: {
    title: 'Sent',
    icon: Send,
    iconColor: 'bg-purple-50 text-purple-600 border border-purple-200',
    topBar: 'bg-purple-500',
    headerBadge: 'bg-purple-50 text-purple-700 border border-purple-200',
    countBadge: 'bg-purple-50 text-purple-700 border border-purple-200 font-bold',
    accentColor: 'text-purple-600',
  },
  Open: {
    title: 'Open',
    icon: Clock,
    iconColor: 'bg-amber-50 text-amber-600 border border-amber-200',
    topBar: 'bg-amber-500',
    headerBadge: 'bg-amber-50 text-amber-700 border border-amber-200',
    countBadge: 'bg-amber-50 text-amber-700 border border-amber-200 font-bold',
    accentColor: 'text-amber-600',
  },
  Revised: {
    title: 'Revised',
    icon: RotateCcw,
    iconColor: 'bg-indigo-50 text-indigo-600 border border-indigo-200',
    topBar: 'bg-indigo-500',
    headerBadge: 'bg-indigo-50 text-indigo-700 border border-indigo-200',
    countBadge: 'bg-indigo-50 text-indigo-700 border border-indigo-200 font-bold',
    accentColor: 'text-indigo-600',
  },
  Declined: {
    title: 'Declined',
    icon: AlertCircle,
    iconColor: 'bg-orange-50 text-orange-600 border border-orange-200',
    topBar: 'bg-orange-500',
    headerBadge: 'bg-orange-50 text-orange-700 border border-orange-200',
    countBadge: 'bg-orange-50 text-orange-700 border border-orange-200 font-bold',
    accentColor: 'text-orange-600',
  },
  Won: {
    title: 'Won',
    icon: CheckCircle2,
    iconColor: 'bg-emerald-50 text-emerald-600 border border-emerald-200',
    topBar: 'bg-emerald-500',
    headerBadge: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
    countBadge: 'bg-emerald-50 text-emerald-700 border border-emerald-200 font-bold',
    accentColor: 'text-emerald-600',
  },
  Lost: {
    title: 'Lost',
    icon: XCircle,
    iconColor: 'bg-rose-50 text-rose-600 border border-rose-200',
    topBar: 'bg-rose-500',
    headerBadge: 'bg-rose-50 text-rose-700 border border-rose-200',
    countBadge: 'bg-rose-50 text-rose-700 border border-rose-200 font-bold',
    accentColor: 'text-rose-600',
  },
};

function formatPriceINR(value) {
  const n = Number(value) || 0;
  return `₹ ${n.toLocaleString('en-IN')}`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatStageSummary(totalAmount, count) {
  const n = Number(totalAmount) || 0;
  let formatted = '';
  if (n >= 10000000) {
    formatted = `₹ ${(n / 10000000).toFixed(2)} Cr`;
  } else if (n >= 100000) {
    formatted = `₹ ${(n / 100000).toFixed(1)} Lakh`;
  } else {
    formatted = `₹ ${n.toLocaleString('en-IN')}`;
  }
  return `${count} deals • ${formatted}`;
}

export default function DealsPage() {
  const {
    addEstimate,
    updateEstimate,
    addQuotation,
    addSalesOrder,
    customers = [],
    items: catalogItems = [],
  } = useERP() || {};
  const estimates = [];
  const salesOrders = [];
  const { confirm: confirmDialog, dialog: confirmDialogEl } = useAsyncConfirm();
  const navigate = useNavigate();
  const storeDeals = useCrmStore((s) => s.deals);
  const storeStages = useCrmStore((s) => s.stages);
  const storeStageTasks = useCrmStore((s) => s.stageTasks);
  const storeForms = useCrmStore((s) => s.forms);
  const teamMembers = useCrmStore((s) => s.teamMembers);
  const storeSources = useCrmStore((s) => s.sources);
  const crmLeads = useCrmStore((s) => s.leads);
  const currentUserName = useAppStore((s) => s.currentUser?.name);
  const [deals, setDeals] = useState([]);

  const STAGES = useMemo(() => {
    const active = (storeStages || [])
      .filter((s) => s && s.isActive !== false && s.status !== 'Inactive' && s.name)
      .slice()
      .sort((a, b) => (Number(a.sequence ?? a.order ?? 0) - Number(b.sequence ?? b.order ?? 0)));
    if (active.length > 0) {
      return uniqueLabels(active.map((s) => s.name));
    }
    return DEFAULT_DEAL_STAGES;
  }, [storeStages]);

  useEffect(() => { setDeals(storeDeals); }, [storeDeals]);
  // The server moves deals on its own (a new lead's Draft deal, an estimate
  // sent or accepted, a lead marked lost), so the pipeline re-reads on open.
  useEffect(() => {
    const store = useCrmStore.getState();
    store.refresh('deals').catch(() => {});
    store.refresh('stages').catch(() => {});
    store.refresh('stageTasks').catch(() => {});
    store.refresh('forms').catch(() => {});
  }, []);

  // Each handler below writes its own change to `/crm/deals/`. There is no
  // "save whatever changed" effect: one on [deals, storeDeals] compared a local
  // copy a render behind the store and wrote again on every server reply.

  const [searchParams, setSearchParams] = useSearchParams();
  const linkedDealId = searchParams.get('deal');

  useEffect(() => {
    const sync = () => {
      try { setDeals(loadDeals()); }
      catch (error) { console.error('[CRM Deals] Refresh failed:', error); }
    };
    window.addEventListener('crm:data-updated', sync);
    window.addEventListener('storage', sync);
    return () => { window.removeEventListener('crm:data-updated', sync); window.removeEventListener('storage', sync); };
  }, []);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedProduct, setSelectedProduct] = useState('All Products');
  const [selectedStage, setSelectedStage] = useState('All Stages');
  const [selectedSource, setSelectedSource] = useState('All Sources');
  const [selectedUser, setSelectedUser] = useState('All Users');
  const [dateRange, setDateRange] = useState('All Time');
  const [viewMode, setViewMode] = useState('kanban');
  const [listPage, setListPage] = useState(1);
  const [listPageSize, setListPageSize] = useState(10);

  const [expandedColumns, setExpandedColumns] = useState({});
  const [openMenuDealId, setOpenMenuDealId] = useState(null);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [editingDeal, setEditingDeal] = useState(null);
  const [dealToDelete, setDealToDelete] = useState(null);
  const [toastMessage, setToastMessage] = useState(null);
  const [dragOverStage, setDragOverStage] = useState(null);
  const [formState, setFormState] = useState(EMPTY_DEAL_FORM);
  const [formError, setFormError] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [showLearnMoreBanner, setShowLearnMoreBanner] = useState(true);
  const [isLearnMoreOpen, setIsLearnMoreOpen] = useState(false);

  // Modal for Estimate Requirement during stage drag/drop or manual moves
  const [estimateModalContext, setEstimateModalContext] = useState(null);
  const [estimatePartyData, setEstimatePartyData] = useState({
    isOneTimeParty: false,
    customerId: '',
    customer: '',
    partyName: '',
    partyType: 'Customer',
    selectedLeadId: '',
  });
  const [estimateLineItems, setEstimateLineItems] = useState([]);
  const [estimateFormError, setEstimateFormError] = useState('');
  const [isEstimateSubmitting, setIsEstimateSubmitting] = useState(false);

  // Modal for Stage Task Forms when moving a deal to a stage that has linked forms
  const [stageFormModalContext, setStageFormModalContext] = useState(null);
  const [isStageFormSubmitting, setIsStageFormSubmitting] = useState(false);

  const getStageTaskFormsForStage = (stageName) => {
    const wanted = String(stageName || '').trim().toLowerCase();
    const stageObj = (storeStages || []).find(
      (s) => String(s?.name || '').trim().toLowerCase() === wanted
    );
    if (!stageObj) return [];
    const formById = new Map(
      (storeForms || [])
        .filter((f) => f && f.isActive !== false && f.is_active !== false)
        .map((f) => [String(f.id), f])
    );
    return (storeStageTasks || [])
      .filter((t) => String(t.stageId) === String(stageObj.id) && t.formId)
      .slice()
      .sort((a, b) => (Number(a.order ?? a.sort_order ?? 0) - Number(b.order ?? b.sort_order ?? 0)))
      .map((t) => ({ task: t, form: formById.get(String(t.formId)) }))
      .filter((pair) => Boolean(pair.form));
  };

  const getDealEstimate = useCallback((deal) => {
    if (!deal) return null;
    return (estimates || []).find((e) =>
      (deal.leadId && String(e.leadId) === String(deal.leadId)) ||
      (deal.id && e.dealId && String(e.dealId) === String(deal.id)) ||
      (deal.client && (
        String(e.customer || '').trim().toLowerCase() === String(deal.client).trim().toLowerCase() ||
        String(e.partyName || '').trim().toLowerCase() === String(deal.client).trim().toLowerCase()
      ))
    ) || null;
  }, [estimates]);

  const getDealSalesOrder = useCallback((deal) => {
    if (!deal) return null;
    return (salesOrders || []).find((so) =>
      (deal.leadId && String(so.leadId) === String(deal.leadId)) ||
      (deal.id && so.dealId && String(so.dealId) === String(deal.id)) ||
      (deal.client && (
        String(so.customer || '').trim().toLowerCase() === String(deal.client).trim().toLowerCase() ||
        String(so.partyName || '').trim().toLowerCase() === String(deal.client).trim().toLowerCase()
      ))
    ) || null;
  }, [salesOrders]);

  const getEffectiveDealPrice = useCallback((deal) => {
    if (!deal) return 0;
    const directPrice = Number(deal.price || deal.value) || 0;
    if (directPrice > 0) return directPrice;
    const est = getDealEstimate(deal);
    if (est && Number(est.amount) > 0) return Number(est.amount);
    const so = getDealSalesOrder(deal);
    if (so && Number(so.amount || so.totalSalesValue) > 0) return Number(so.amount || so.totalSalesValue);
    return 0;
  }, [getDealEstimate, getDealSalesOrder]);

  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (!e.target.closest('.deal-action-menu-container')) {
        setOpenMenuDealId(null);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  const showNotification = (msg) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  const PRODUCTS = useMemo(
    () => ['All Products', ...uniqueLabels([...(catalogItems || []).map((item) => item?.name), ...deals.map((d) => d.product)])],
    [catalogItems, deals],
  );
  const SOURCES = useMemo(
    () => ['All Sources', ...uniqueLabels([...(storeSources || []).map((src) => src?.name), ...DEFAULT_SOURCES, ...deals.map((d) => d.source)])],
    [storeSources, deals],
  );
  const USERS = useMemo(
    () => ['All Users', ...uniqueLabels([...(teamMembers || []).map((m) => m?.name), currentUserName, ...deals.map((d) => d.assignedUser)])],
    [teamMembers, currentUserName, deals],
  );

  const filteredDeals = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return deals.filter((d) => {
      if (selectedProduct !== 'All Products' && d.product !== selectedProduct) return false;
      if (selectedStage !== 'All Stages' && d.stage !== selectedStage) return false;
      if (selectedSource !== 'All Sources' && d.source !== selectedSource) return false;
      if (selectedUser !== 'All Users' && d.assignedUser !== selectedUser) return false;
      if (!inDateRange(d, dateRange)) return false;
      if (q && !`${d.name} ${d.client} ${d.phone} ${d.product}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [deals, searchQuery, selectedProduct, selectedStage, selectedSource, selectedUser, dateRange]);

  useEffect(() => {
    setListPage(1);
  }, [searchQuery, selectedProduct, selectedStage, selectedSource, selectedUser, dateRange]);

  const pagedDeals = useMemo(() => {
    const start = (listPage - 1) * listPageSize;
    return filteredDeals.slice(start, start + listPageSize);
  }, [filteredDeals, listPage, listPageSize]);

  const stats = useMemo(() => {
    const totalDeals = deals.length;
    const valueSum = deals.reduce((sum, d) => sum + getEffectiveDealPrice(d), 0);
    const wonList = deals.filter((d) => d.stage === 'Won');
    const lostDeals = deals.filter((d) => d.stage === 'Lost').length;
    const closedDeals = wonList.length + lostDeals;

    return {
      totalDeals,
      totalValue: formatCompactINR(valueSum),
      wonDeals: wonList.length,
      avgDealSize: formatCompactINR(totalDeals ? valueSum / totalDeals : 0),
      conversionRate: `${closedDeals ? Math.round((wonList.length / closedDeals) * 100) : 0}%`,
      openDeals: totalDeals - closedDeals,
      wonValue: formatCompactINR(wonList.reduce((sum, d) => sum + getEffectiveDealPrice(d), 0)),
      lostDeals,
    };
  }, [deals, getEffectiveDealPrice]);

  const handleResetFilters = () => {
    setSearchQuery('');
    setSelectedProduct('All Products');
    setSelectedStage('All Stages');
    setSelectedSource('All Sources');
    setSelectedUser('All Users');
    setDateRange('All Time');
    showNotification('Filters reset.');
  };

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (selectedProduct !== 'All Products') count += 1;
    if (selectedStage !== 'All Stages') count += 1;
    if (selectedSource !== 'All Sources') count += 1;
    if (selectedUser !== 'All Users') count += 1;
    if (dateRange !== 'All Time') count += 1;
    return count;
  }, [dateRange, selectedProduct, selectedSource, selectedStage, selectedUser]);

  const handlePrintDeals = () => {
    const printWindow = window.open('', '_blank', 'width=1100,height=800');
    if (!printWindow) {
      showNotification('Please allow popups to print deals.');
      return;
    }

    const rows = filteredDeals.map((deal, index) => `
      <tr>
        <td>${index + 1}</td>
        <td>${escapeHtml(deal.name)}</td>
        <td>${escapeHtml(deal.client)}</td>
        <td>${escapeHtml(deal.phone)}</td>
        <td>${escapeHtml(deal.stage)}</td>
        <td>${escapeHtml(deal.product)}</td>
        <td>${escapeHtml(deal.source)}</td>
        <td>${escapeHtml(deal.assignedUser)}</td>
        <td>${escapeHtml(deal.date)}</td>
        <td>${escapeHtml(formatPriceINR(getEffectiveDealPrice(deal)))}</td>
      </tr>
    `).join('');

    const today = new Date().toLocaleDateString('en-GB');
    const activeFilters = [
      selectedProduct !== 'All Products' ? `Product: ${selectedProduct}` : '',
      selectedStage !== 'All Stages' ? `Stage: ${selectedStage}` : '',
      selectedSource !== 'All Sources' ? `Source: ${selectedSource}` : '',
      selectedUser !== 'All Users' ? `Assigned User: ${selectedUser}` : '',
      dateRange !== 'All Time' ? `Date Range: ${dateRange}` : '',
      searchQuery.trim() ? `Search: ${searchQuery.trim()}` : '',
    ].filter(Boolean);
    const summaryValue = filteredDeals.reduce((sum, deal) => sum + getEffectiveDealPrice(deal), 0);

    const reportHtml = `
      <!doctype html>
      <html>
        <head>
          <title>Deals Report</title>
          <style>
            body { font-family: Arial, sans-serif; color: #0f172a; margin: 0; padding: 32px; }
            h1 { margin: 0 0 6px; font-size: 28px; }
            .sub { margin: 0; color: #64748b; font-size: 13px; }
            .meta { margin-top: 18px; display: flex; gap: 12px; flex-wrap: wrap; }
            .pill { background: #eff6ff; color: #1d4ed8; border-radius: 999px; padding: 6px 10px; font-size: 12px; font-weight: 700; }
            .grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin: 20px 0; }
            .card { border: 1px solid #e2e8f0; border-radius: 14px; padding: 14px 16px; }
            .card small { color: #64748b; display: block; margin-bottom: 6px; font-size: 12px; font-weight: 700; }
            .card strong { font-size: 24px; }
            table { width: 100%; border-collapse: collapse; margin-top: 18px; table-layout: fixed; }
            thead { display: table-header-group; }
            tr { page-break-inside: avoid; break-inside: avoid; }
            th, td { border: 1px solid #e2e8f0; padding: 7px 8px; text-align: left; font-size: 10px; vertical-align: top; word-break: break-word; overflow-wrap: anywhere; }
            th { background: #f8fafc; color: #475569; text-transform: uppercase; letter-spacing: .04em; }
            .filters { margin-top: 12px; color: #475569; font-size: 12px; }
            .empty { margin-top: 24px; padding: 18px; border: 1px dashed #cbd5e1; border-radius: 14px; color: #64748b; font-size: 13px; }
            @page { size: A4 landscape; margin: 10mm; }
            @media print { body { padding: 0; } }
          </style>
        </head>
        <body>
          <h1>Deals Report</h1>
          <p class="sub">Printed on ${escapeHtml(today)}</p>
          <div class="meta">
            <span class="pill">${escapeHtml(`${filteredDeals.length} deals`)}</span>
            <span class="pill">${escapeHtml(dateRange)}</span>
          </div>
          ${activeFilters.length > 0 ? `<p class="filters"><strong>Active Filters:</strong> ${escapeHtml(activeFilters.join(' | '))}</p>` : ''}
          <div class="grid">
            <div class="card"><small>Total Deals</small><strong>${escapeHtml(String(filteredDeals.length))}</strong></div>
            <div class="card"><small>Total Value</small><strong>${escapeHtml(formatPriceINR(summaryValue))}</strong></div>
            <div class="card"><small>View</small><strong>${escapeHtml(viewMode === 'kanban' ? 'Kanban' : 'List')}</strong></div>
          </div>
          ${filteredDeals.length === 0 ? `
            <div class="empty">No deals match the current filters.</div>
          ` : `
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Deal Name</th>
                  <th>Client</th>
                  <th>Phone</th>
                  <th>Stage</th>
                  <th>Product</th>
                  <th>Source</th>
                  <th>Assigned User</th>
                  <th>Date</th>
                  <th>Amount</th>
                </tr>
              </thead>
              <tbody>${rows}</tbody>
            </table>
          `}
        </body>
      </html>
    `;

    printWindow.document.open();
    printWindow.document.write(reportHtml);
    printWindow.document.close();
    printWindow.focus();
    window.setTimeout(() => {
      printWindow.print();
    }, 300);
    showNotification('Print report opened.');
  };

  const handleOpenEditModal = (deal) => {
    if (!linkedDealId) {
      handleOpenDealDetail(deal);
      return;
    }
    setEditingDeal(deal);
    setFormState({
      name: deal.name,
      price: deal.price,
      client: deal.client,
      phone: deal.phone,
      product: deal.product || '',
      stage: deal.stage || 'Draft',
      source: deal.source || 'Website',
      assignedUser: deal.assignedUser || '',
      date: deal.date ?? '',
      tag: deal.tag || '',
    });
    setFormError('');
    setOpenMenuDealId(null);
    setIsCreateModalOpen(true);
  };

  const handleOpenDealDetail = (deal) => {
    setIsCreateModalOpen(false);
    setEditingDeal(null);
    setOpenMenuDealId(null);
    setSearchParams({ deal: String(deal.id) });
  };

  const handleSaveDeal = (e) => {
    e.preventDefault();
    if (!formState.name.trim()) {
      setFormError('Deal name is required.');
      return;
    }
    if (!formState.client.trim()) {
      setFormError('Client name is required.');
      return;
    }
    if (!formState.phone.trim()) {
      setFormError('Phone number is required.');
      return;
    }

    const priceNum = Number(formState.price) || 0;
    const initials = getInitialsFromName(formState.client);
    const avatarColor = getAvatarColorFromName(formState.client);

    if (editingDeal) {
      const updatedFields = {
        name: formState.name.trim(),
        title: formState.name.trim(),
        price: priceNum,
        value: priceNum,
        client: formState.client.trim(),
        initials,
        avatarColor,
        phone: formState.phone.trim(),
        product: formState.product,
        stage: formState.stage,
        source: formState.source,
        assignedUser: formState.assignedUser,
        ownerId: ownerIdFor(formState.assignedUser),
        date: formState.date || editingDeal.date,
        tag: formState.tag || editingDeal.tag,
      };
      setDeals((prev) =>
        prev.map((d) =>
          d.id === editingDeal.id
            ? { ...d, ...updatedFields }
            : d
        )
      );
      useCrmStore.getState().updateRecord('deals', editingDeal.id, updatedFields).catch(console.warn);
      showNotification(`Deal "${formState.name.trim()}" updated successfully!`);
    } else {
      const newDeal = { ...buildDeal(formState), ownerId: ownerIdFor(formState.assignedUser) };
      setDeals((prev) => [newDeal, ...prev]);
      useCrmStore.getState().createRecord('deals', newDeal).catch((err) => {
        console.warn('[CRM Deals] Server save error:', err);
      });
      showNotification(`New deal "${newDeal.name}" added!`);
    }

    setIsCreateModalOpen(false);
    setEditingDeal(null);
  };

  const handleDeleteDeal = () => {
    if (!dealToDelete) return;
    const targetId = dealToDelete.id;
    setDeals((prev) => prev.filter((d) => d.id !== targetId));
    useCrmStore.getState().deleteRecord('deals', targetId).catch((err) => {
      console.warn('[CRM Deals] Server delete error:', err);
    });
    showNotification(`Deal "${dealToDelete.name}" deleted.`);
    setDealToDelete(null);
  };

  // A lost deal (and its lead) is reopened by an admin only; the server
  // refuses anyone else too.
  const isAdmin = sessionCan('menu_admin');

  const openMakeEstimateModal = (deal, targetStage, message, title) => {
    const matchedCustomer = (customers || []).find((c) =>
      c.name?.toLowerCase() === deal.client?.toLowerCase() ||
      c.company?.toLowerCase() === deal.client?.toLowerCase()
    );

    const initialPartyData = {
      isOneTimeParty: !matchedCustomer && !deal.leadId,
      customerId: matchedCustomer?.id || deal.customerId || '',
      customer: deal.client || matchedCustomer?.name || '',
      partyName: deal.client || matchedCustomer?.name || '',
      partyType: matchedCustomer ? 'Customer' : (deal.leadId ? 'Lead' : 'Walk-in'),
      selectedLeadId: deal.leadId ? String(deal.leadId) : '',
      partyPhone: deal.phone || matchedCustomer?.phone || '',
      partyEmail: deal.email || matchedCustomer?.email || '',
    };

    let initialLines = [];
    if (Array.isArray(deal.products) && deal.products.length > 0) {
      initialLines = deal.products.map((p, idx) => ({
        id: `li-${Date.now()}-${idx}`,
        name: p.name || p.description || deal.product || 'Product Item',
        description: p.description || p.name || '',
        qty: Number(p.qty) || 1,
        rate: Number(p.rate) || Number(deal.price) || 0,
        amount: Number(p.amount) || ((Number(p.qty) || 1) * (Number(p.rate) || Number(deal.price) || 0)),
        uom: p.uom || p.unit || 'Nos',
        lineKind: 'Custom',
        isCustomManual: true,
      }));
    } else {
      const dealAmount = Number(deal.price || deal.value) || 0;
      initialLines = [
        {
          id: `li-${Date.now()}-1`,
          name: deal.product || deal.name || 'Sales Product / Fabrication',
          description: `Estimate item for ${deal.name}`,
          qty: 1,
          rate: dealAmount,
          amount: dealAmount,
          uom: 'Nos',
          lineKind: 'Custom',
          isCustomManual: true,
        },
      ];
    }

    setEstimatePartyData(initialPartyData);
    setEstimateLineItems(initialLines);
    setEstimateFormError('');
    setOpenMenuDealId(null);
    setEstimateModalContext({
      deal,
      targetStage,
      title: title || 'Create Estimate to Proceed',
      message: message || `An estimate must be created before moving this deal to ${targetStage}.`,
    });
  };

  const handleSaveEstimateFromModal = async (e) => {
    if (e) e.preventDefault();
    if (!estimateModalContext) return;
    const { deal, targetStage } = estimateModalContext;

    if (!estimatePartyData.customer && !estimatePartyData.partyName) {
      setEstimateFormError('Customer or Party name is required.');
      return;
    }

    const validItems = (estimateLineItems || []).filter(
      (it) => (it.name || it.description) && (Number(it.qty) > 0 || Number(it.rate) > 0)
    );
    if (validItems.length === 0) {
      setEstimateFormError('Please add at least one line item with a description and rate/quantity.');
      return;
    }

    const computedTotal = validItems.reduce(
      (sum, it) => sum + (Number(it.amount) || ((Number(it.qty) || 1) * (Number(it.rate) || 0))),
      0
    );

    if (computedTotal <= 0) {
      setEstimateFormError('Estimate total amount must be greater than zero.');
      return;
    }

    setIsEstimateSubmitting(true);
    setEstimateFormError('');

    try {
      const partyDisplayName = estimatePartyData.partyName || estimatePartyData.customer || deal.client;
      const newEstimateNumber = `EST-2026-${String((estimates || []).length + 1).padStart(3, '0')}`;
      const estimateRecord = {
        id: `est-${Date.now()}`,
        estimateNumber: newEstimateNumber,
        isOneTimeParty: Boolean(estimatePartyData.isOneTimeParty),
        customerId: estimatePartyData.customerId || deal.customerId || '',
        customer: partyDisplayName,
        partyName: partyDisplayName,
        partyType: estimatePartyData.partyType || 'Customer',
        partyPhone: estimatePartyData.partyPhone || deal.phone || '',
        partyEmail: estimatePartyData.partyEmail || deal.email || '',
        leadId: estimatePartyData.selectedLeadId || deal.leadId || '',
        leadName: estimatePartyData.selectedLeadId ? partyDisplayName : (deal.client || ''),
        dealId: deal.id,
        amount: computedTotal,
        date: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
        items: validItems,
        status: targetStage === 'Sent' ? 'Sent' : 'Draft',
      };

      if (typeof addEstimate === 'function') {
        addEstimate(estimateRecord);
      }

      const nextTag = targetStage === 'Won' ? 'Won' : targetStage === 'Lost' ? 'Lost' : deal.tag;
      const dealUpdates = {
        stage: targetStage,
        tag: nextTag,
        price: computedTotal,
        value: computedTotal,
        product: validItems[0]?.name || deal.product,
        products: validItems,
      };

      setDeals((prev) =>
        prev.map((d) => (d.id === deal.id ? { ...d, ...dealUpdates } : d))
      );

      await useCrmStore.getState().updateRecord('deals', deal.id, {
        stage: targetStage,
        tag: nextTag,
        price: computedTotal,
        value: computedTotal,
        product: validItems[0]?.name || deal.product,
        lineItems: validItems,
      });

      if (deal.leadId) {
        useCrmStore.getState().refresh('leads').catch(() => {});
      }

      showNotification(`Estimate ${newEstimateNumber} generated (₹ ${computedTotal.toLocaleString('en-IN')})! Deal moved to ${targetStage}.`);
      setEstimateModalContext(null);
    } catch (err) {
      console.error('[CRM Deals] Estimate creation error:', err);
      setEstimateFormError(err?.message || 'Could not save estimate and update deal.');
    } finally {
      setIsEstimateSubmitting(false);
    }
  };

  const handleStageDrop = async (dealId, targetStage) => {
    const current = deals.find((d) => d.id === dealId);
    if (!current || current.stage === targetStage) {
      setOpenMenuDealId(null);
      return;
    }

    if (current.stage === 'Lost' && !isAdmin) {
      setOpenMenuDealId(null);
      showNotification('Only an admin can reopen a lost deal.');
      return;
    }

    // Losing a deal also marks its lead Lost and only an admin can reopen it:
    // never a one-click move (QA 2026-11-26).
    if (targetStage === 'Lost' && !(await confirmDialog({ title: 'Mark Deal Lost', message: `Mark deal "${current.name || current.title || ''}" as Lost?${current.leadId ? '\n\nIts lead is marked Lost too.' : ''} Only an admin can reopen it.`, confirmLabel: 'Mark Lost', danger: true }))) {
      setOpenMenuDealId(null);
      return;
    }

    // Check if the target stage has stage tasks with linked forms (from Lead Stage Tasks)
    const stageTaskForms = getStageTaskFormsForStage(targetStage);
    if (stageTaskForms.length > 0) {
      setOpenMenuDealId(null);
      setStageFormModalContext({
        deal: current,
        targetStage,
        stageTaskForms,
      });
      return;
    }

    const est = getDealEstimate(current);
    const so = getDealSalesOrder(current);
    const hasValidEstimate = Boolean(
      (est && (est.items?.length > 0 || Number(est.amount) > 0)) ||
      (Number(current.price) > 0 && current.products?.length > 0)
    );
    const hasValidSalesOrder = Boolean(
      so && (so.items?.length > 0 || Number(so.amount || so.totalSalesValue) > 0)
    );
    const isEstimateRejected = Boolean(
      est && (est.status === 'Rejected' || est.status === 'Declined' || est.status === 'Need Improvement')
    );

    // Rule 1: Draft -> Sent: If estimate is not done, show make estimate form
    if (current.stage === 'Draft' && targetStage === 'Sent') {
      if (!hasValidEstimate) {
        openMakeEstimateModal(
          current,
          'Sent',
          'Estimate is not done yet. Please create an estimate to move this deal to Sent.',
          'Create Estimate to Move to Sent'
        );
        return;
      }
    }

    // Rule 2: Draft -> Open: Estimate or sales order must be present
    if (current.stage === 'Draft' && targetStage === 'Open') {
      if (!hasValidEstimate && !hasValidSalesOrder) {
        openMakeEstimateModal(
          current,
          'Open',
          'An estimate or sales order must be present before moving a deal from Draft to Open.',
          'Create Estimate to Move to Open'
        );
        return;
      }
    }

    // Rule 3: Direct to Won: Must present order like product and its sales order or estimate
    if (targetStage === 'Won') {
      const hasProducts = Boolean(
        (current.products?.length > 0) || (est?.items?.length > 0) || (so?.items?.length > 0)
      );
      const hasOrderOrEstimate = (hasValidEstimate || hasValidSalesOrder) && (Number(current.price) > 0 || est?.amount > 0 || so?.amount > 0);

      if (!hasProducts || !hasOrderOrEstimate) {
        openMakeEstimateModal(
          current,
          'Won',
          'Cannot mark deal as Won without product details and an estimate or sales order. Please create an estimate first.',
          'Create Estimate to Mark Deal as Won'
        );
        return;
      }
    }

    // Sync effective amount from estimate or sales order if current deal price is 0
    const effectiveAmount = getEffectiveDealPrice(current);
    const extraUpdates = {};
    if ((!current.price || Number(current.price) === 0) && effectiveAmount > 0) {
      extraUpdates.price = effectiveAmount;
      extraUpdates.value = effectiveAmount;
    }
    if ((!current.products || current.products.length === 0) && est?.items?.length > 0) {
      extraUpdates.products = est.items;
    }

    let successMessage = `Deal moved to ${targetStage}`;
    if (current.stage === 'Sent' && targetStage === 'Open') {
      if (isEstimateRejected) {
        successMessage = 'Estimate was rejected by client; deal moved to Open for revision';
      } else {
        successMessage = 'Deal moved to Open';
      }
    }

    handleMoveStage(dealId, targetStage, successMessage, extraUpdates);
  };

  const handleStageFormSubmit = async (valuesByFormId) => {
    if (!stageFormModalContext) return;
    const { deal, targetStage, stageTaskForms } = stageFormModalContext;
    setIsStageFormSubmitting(true);
    try {
      const summaryParts = stageTaskForms.map(({ task, form }) => {
        const vals = valuesByFormId[String(form.id)] || {};
        const entries = Object.entries(vals)
          .filter(([, v]) => v !== '' && v !== false && !(Array.isArray(v) && v.length === 0))
          .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`);
        return `${form.name} (${task.name || task.title})${entries.length ? ': ' + entries.join('; ') : ''}`;
      });
      if (summaryParts.length > 0) {
        await api.post(`/crm/deals/${deal.id}/activities/`, {
          type: 'stage_form',
          description: `Stage form submitted for ${targetStage} — ${summaryParts.join(' | ')}`,
        }).catch(() => {});
      }
      setStageFormModalContext(null);
      handleMoveStage(deal.id, targetStage, `Form submitted & deal moved to ${targetStage}`);
    } finally {
      setIsStageFormSubmitting(false);
    }
  };

  const handleMoveStage = (dealId, targetStage, message, extraUpdates = {}) => {
    const current = deals.find((d) => d.id === dealId);
    if (!current || current.stage === targetStage) {
      setOpenMenuDealId(null);
      return;
    }
    if (current.stage === 'Lost' && !isAdmin) {
      setOpenMenuDealId(null);
      showNotification('Only an admin can reopen a lost deal.');
      return;
    }

    const nextTag = targetStage === 'Won' ? 'Won' : targetStage === 'Lost' ? 'Lost' : current.tag === 'Won' || current.tag === 'Lost' ? '' : current.tag;
    const updatedRecord = {
      ...current,
      ...extraUpdates,
      stage: targetStage,
      tag: nextTag,
    };

    setDeals((prev) =>
      prev.map((d) => (d.id === dealId ? updatedRecord : d))
    );
    setOpenMenuDealId(null);

    const payload = {
      stage: targetStage,
      tag: nextTag,
      ...(extraUpdates.price !== undefined ? { price: extraUpdates.price, value: extraUpdates.price } : {}),
      ...(extraUpdates.products ? { lineItems: extraUpdates.products } : {}),
    };

    useCrmStore.getState().updateRecord('deals', dealId, payload)
      // The deal's lead follows Won / Lost / reopened on the server.
      .then(() => { if (current.leadId) return useCrmStore.getState().refresh('leads'); return null; })
      .catch((err) => {
        console.warn('[CRM Deals] Server stage update error:', err);
        setDeals((prev) => prev.map((d) => (d.id === dealId ? current : d)));
        showNotification(err?.message || 'Could not move the deal.');
      });
    showNotification(message || `Deal moved to ${targetStage}`);
  };

  const handleCreateErpQuotation = (deal) => {
    const matchedCustomer = (customers || []).find((c) => 
      c.name?.toLowerCase() === deal.client?.toLowerCase() ||
      c.company?.toLowerCase() === deal.client?.toLowerCase()
    ) || (customers || [])[0];

    const dealAmount = Number(deal.price) || 0;
    const items = [
      {
        id: `item-${Date.now()}-1`,
        name: deal.product || deal.name || 'Custom Product / Service',
        description: `Generated from CRM Deal: ${deal.name}`,
        qty: 1,
        rate: dealAmount,
        amount: dealAmount,
      }
    ];

    const quote = addQuotation?.({
      customerId: matchedCustomer?.id,
      customer: deal.client || matchedCustomer?.name || '',
      dealId: String(deal.id || ''),
      dealName: deal.name || '',
      date: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
      validUntil: '30 Days',
      amount: dealAmount,
      status: 'Draft',
      items,
      notes: `Created from CRM Deal: ${deal.name} (${deal.stage || 'Draft'})`,
    });

    setOpenMenuDealId(null);
    showNotification(`Quotation ${quote?.quoteNumber || ''} created!`);
  };

  const handleCreateErpSalesOrder = (deal) => {
    const matchedCustomer = (customers || []).find((c) => 
      c.name?.toLowerCase() === deal.client?.toLowerCase() ||
      c.company?.toLowerCase() === deal.client?.toLowerCase()
    ) || (customers || [])[0];

    const dealAmount = Number(deal.price) || 0;
    const items = [
      {
        id: `item-${Date.now()}-1`,
        name: deal.product || deal.name || 'Custom Product / Service',
        description: `Generated from CRM Deal: ${deal.name}`,
        qty: 1,
        orderedQty: 1,
        rate: dealAmount,
        amount: dealAmount,
      }
    ];

    const order = addSalesOrder?.({
      customerId: matchedCustomer?.id,
      customer: deal.client || matchedCustomer?.name || '',
      dealId: String(deal.id || ''),
      dealName: deal.name || '',
      amount: dealAmount,
      stage: deal.stage === 'Won' ? 'Confirmed' : 'Draft',
      status: deal.stage === 'Won' ? 'Confirmed' : 'Draft',
      items,
      notes: `Created from CRM Deal: ${deal.name}`,
    });

    setOpenMenuDealId(null);
    showNotification(`Sales Order ${order?.orderNumber || ''} created in ERP!`);
    if (order?.id) {
      navigate('/sales/orders');
    }
  };

  const toggleExpandColumn = (st) => {
    setExpandedColumns((prev) => ({
      ...prev,
      [st]: !prev[st],
    }));
  };

  return (
    <div className="min-h-screen bg-[#f8fafc] text-slate-800 space-y-6">
      {toastMessage && (
        <div className="fixed top-6 right-6 z-50 bg-[#0f172a] text-white px-4 py-3 rounded-xl shadow-2xl flex items-center gap-3 border border-slate-700 animate-in fade-in slide-in-from-top-4 duration-200">
          <CheckCircle2 size={18} className="text-emerald-400" />
          <span className="text-sm font-medium">{toastMessage}</span>
        </div>
      )}

      {linkedDealId ? <DealDetailView key={linkedDealId} deal={deals.find((item) => String(item.id) === linkedDealId)} onEdit={handleOpenEditModal} onNotify={showNotification} onDelete={setDealToDelete} onUpdate={(patch) => {
        const updated = loadDeals().map((item) => String(item.id) === linkedDealId ? { ...item, ...patch } : item);
        setDeals(updated);
        saveDeals(updated);
      }} onDuplicate={(deal) => {
        const copy = buildDeal({ name: `${deal.name} (copy)`, client: deal.client, phone: deal.phone, price: deal.price, product: deal.product, products: deal.products, source: deal.source, assignedUser: deal.assignedUser, team: deal.team, description: deal.description, stage: 'Draft', createdAt: new Date().toISOString() }, `dl-${crypto.randomUUID()}`);
        const updated = [copy, ...loadDeals()];
        setDeals(updated);
        saveDeals(updated);
        setSearchParams({ deal: copy.id });
        showNotification('Deal duplicated as a new draft.');
      }} /> : <>
      <PageHeader
        title="Manage Deals"
        breadcrumb={[{ label: 'Dashboard', path: '/dashboard' }, { label: 'CRM', path: '/crm/dashboard' }, { label: 'Deals' }]}
        subtitle={(
          <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>Track pipeline stages, deal values, conversion rates, and client opportunities.</span>
            <span className="px-2 py-0.5 rounded-full bg-soft text-text-secondary border border-border text-[11px] font-semibold whitespace-nowrap">
              {filteredDeals.length} of {deals.length} deals
            </span>
          </span>
        )}
        actions={(
          <button
            type="button"
            onClick={handlePrintDeals}
            className="btn-outline inline-flex items-center gap-2"
          >
            <Printer size={16} />
            <span>Print</span>
          </button>
        )}
      />

      {showLearnMoreBanner && (
        <div className="rounded-xl border border-primary/15 bg-primary-subtle px-4 py-3 shadow-2xs">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-3">
              <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-blue-100 bg-card text-primary">
                <Info size={16} />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-bold text-text">Understand the Difference</p>
                <p className="mt-1 text-xs text-text-secondary">
                  Lead Stages are used to track and nurture potential leads. Deal Stages are used to track confirmed deals in the sales pipeline.
                </p>
                <button
                  type="button"
                  onClick={() => setIsLearnMoreOpen(true)}
                  aria-haspopup="dialog"
                  className="mt-2 text-[13px] font-semibold text-primary transition hover:text-primary-dark cursor-pointer"
                >
                  Learn More →
                </button>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowLearnMoreBanner(false)}
              className="shrink-0 p-1 text-slate-400 hover:text-slate-600"
              aria-label="Close information banner"
            >
              <X size={16} />
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
        <CrmKpiCard label="Total Deals" value={stats.totalDeals} icon={Handshake} tone="blue">
          <div className="text-[11px] mt-0.5 text-muted">{stats.openDeals} open</div>
        </CrmKpiCard>

        <CrmKpiCard label="Total Value" value={stats.totalValue} symbol="₹" tone="emerald">
          <div className="text-[11px] mt-0.5 text-muted">across all stages</div>
        </CrmKpiCard>

        <CrmKpiCard label="Won Deals" value={stats.wonDeals} icon={Trophy} tone="amber">
          <div className="text-[11px] mt-0.5 text-muted">{stats.wonValue} won</div>
        </CrmKpiCard>

        <CrmKpiCard label="Average Deal Size" value={stats.avgDealSize} icon={Clock} tone="purple">
          <div className="text-[11px] mt-0.5 text-muted">per deal</div>
        </CrmKpiCard>

        <CrmKpiCard label="Conversion Rate" value={stats.conversionRate} icon={TrendingUp} tone="rose">
          <div className="text-[11px] mt-0.5 text-muted">won of closed ({stats.lostDeals} lost)</div>
        </CrmKpiCard>
      </div>

      <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-2xs space-y-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowFilters((current) => !current)}
              className={`inline-flex h-9 items-center gap-2 rounded-xl border px-3.5 text-xs font-semibold transition-colors ${
                showFilters || activeFilterCount > 0
                  ? 'border-blue-200 bg-blue-50 text-[#1f6bff]'
                  : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
              }`}
            >
              <SlidersHorizontal size={14} />
              <span>Filters</span>
              {activeFilterCount > 0 && (
                <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-white px-1.5 py-0.5 text-[11px] font-bold text-[#1f6bff]">
                  {activeFilterCount}
                </span>
              )}
            </button>

            {activeFilterCount > 0 && (
              <div className="text-[11px] font-medium text-slate-500">
                {activeFilterCount} active filter{activeFilterCount > 1 ? 's' : ''}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 self-end sm:self-auto">
            <button
              type="button"
              onClick={handleResetFilters}
              title="Reset Filters"
              aria-label="Reset filters"
              className="w-9 h-9 flex items-center justify-center bg-card hover:bg-soft border border-border rounded-xl text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
            >
              <RotateCcw size={15} />
            </button>

            <div className="flex items-center bg-soft p-1 rounded-xl border border-border gap-1">
              <button
                type="button"
                aria-pressed={viewMode === 'kanban'}
                onClick={() => setViewMode('kanban')}
                className={`inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  viewMode === 'kanban'
                    ? 'bg-[var(--primary)] text-white shadow-xs'
                    : 'text-text-secondary hover:text-text'
                }`}
              >
                <LayoutGrid size={14} />
                <span>Kanban</span>
              </button>

              <button
                type="button"
                aria-pressed={viewMode === 'list'}
                onClick={() => setViewMode('list')}
                className={`inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  viewMode === 'list'
                    ? 'bg-[var(--primary)] text-white shadow-xs'
                    : 'text-text-secondary hover:text-text'
                }`}
              >
                <ListIcon size={14} />
                <span>List</span>
              </button>
            </div>
          </div>
        </div>

        {showFilters && (
          <div className="grid grid-cols-1 gap-3 border-t border-slate-100 pt-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5">
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Product</label>
              <div className="relative">
                <Package size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                <select
                  value={selectedProduct}
                  onChange={(e) => setSelectedProduct(e.target.value)}
                  className="w-full pl-9 pr-8 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-700 appearance-none focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {PRODUCTS.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
                <ChevronDown size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Stage</label>
              <div className="relative">
                <Flag size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                <select
                  value={selectedStage}
                  onChange={(e) => setSelectedStage(e.target.value)}
                  className="w-full pl-9 pr-8 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-700 appearance-none focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="All Stages">All Stages</option>
                  {STAGES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
                <ChevronDown size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Source</label>
              <div className="relative">
                <Globe size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                <select
                  value={selectedSource}
                  onChange={(e) => setSelectedSource(e.target.value)}
                  className="w-full pl-9 pr-8 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-700 appearance-none focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {SOURCES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
                <ChevronDown size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Assigned User</label>
              <div className="relative">
                <UserRound size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                <select
                  value={selectedUser}
                  onChange={(e) => setSelectedUser(e.target.value)}
                  className="w-full pl-9 pr-8 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-700 appearance-none focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {USERS.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
                <ChevronDown size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Date Range</label>
              <div className="relative">
                <Calendar size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                <select
                  value={dateRange}
                  onChange={(e) => setDateRange(e.target.value)}
                  className="w-full pl-9 pr-8 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-700 appearance-none focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {DATE_RANGES.map((range) => (
                    <option key={range} value={range}>{range}</option>
                  ))}
                </select>
                <ChevronDown size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              </div>
            </div>
          </div>
        )}

        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-1">
          <div className="relative flex-1 w-full">
            <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="Search by deal name, client, phone, notes..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-4 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
        </div>
      </div>

      {/* Kanban Pipeline / List View */}
      {viewMode === 'kanban' ? (
        <div className="flex gap-4 items-start overflow-x-auto pb-4 pt-1 snap-x">
          {STAGES.map((st, idx) => {
            const items = filteredDeals.filter((d) =>
              idx === 0 ? (d.stage === st || !STAGES.includes(d.stage)) : d.stage === st
            );
            const stageStyle = STAGE_STYLES[st] || {
              title: st,
              icon: FileText,
              iconColor: 'bg-slate-50 text-slate-600 border border-slate-200',
              topBar: 'bg-slate-400',
              headerBadge: 'bg-slate-50 text-slate-700 border border-slate-200',
              countBadge: 'bg-slate-50 text-slate-700 border border-slate-200 font-bold',
              accentColor: 'text-slate-600',
            };
            const StageIcon = stageStyle.icon || FileText;
            const totalStageAmount = items.reduce((sum, d) => sum + getEffectiveDealPrice(d), 0);
            const isDragOver = dragOverStage === st;
            const isExpanded = Boolean(expandedColumns[st]);
            const visibleItems = isExpanded ? items : items.slice(0, 3);
            const remainingCount = items.length - 3;

            return (
              <div
                key={st}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverStage(st);
                }}
                onDragLeave={() => setDragOverStage(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOverStage(null);
                  const droppedId = e.dataTransfer.getData('text/plain');
                  if (droppedId) {
                    handleStageDrop(droppedId, st);
                  }
                }}
                className={`w-[min(290px,85vw)] min-w-[min(280px,85vw)] shrink-0 snap-start border rounded-2xl p-3.5 flex flex-col space-y-3 transition-all duration-200 shadow-2xs relative ${
                  isDragOver ? 'ring-2 ring-blue-500/40 border-blue-400' : ''
                }`}
                style={{
                  backgroundColor: 'var(--soft, #edf2f8)',
                  borderColor: 'var(--border, #dce5f4)',
                }}
              >
                {/* Column Top Accent Strip */}
                <div className={`h-1 w-full rounded-full ${stageStyle.topBar}`} />

                {/* Column Header */}
                <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-200/70">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className={`w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0 ${stageStyle.iconColor}`}>
                      <StageIcon size={14} />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-sm font-bold text-slate-900 leading-tight">{stageStyle.title || st}</h3>
                      <p className="text-[11px] text-slate-500 font-medium truncate">
                        {formatStageSummary(totalStageAmount, items.length)}
                      </p>
                    </div>
                  </div>

                  <span className={`px-2 py-0.5 rounded-full text-[11px] ${stageStyle.countBadge}`}>
                    {items.length}
                  </span>
                </div>

                {/* Deal Cards Container */}
                <div className="space-y-3 min-h-[120px]">
                  {items.length === 0 ? (
                    <div
                      className="border border-dashed rounded-xl p-6 text-center"
                      style={{
                        backgroundColor: 'var(--card, #ffffff)',
                        borderColor: 'var(--border, #dce5f4)',
                      }}
                    >
                      <Inbox size={22} className="text-slate-300 mx-auto mb-1" />
                      <p className="text-xs font-medium text-slate-400">No deals in {st}</p>
                    </div>
                  ) : (
                    visibleItems.map((deal) => {
                      const isMenuOpen = openMenuDealId === deal.id;
                      const effectivePrice = getEffectiveDealPrice(deal);
                      const dealEst = getDealEstimate(deal);
                      const dealSo = getDealSalesOrder(deal);

                      return (
                        <div
                          key={deal.id}
                          draggable={true}
                          tabIndex={0}
                          role="link"
                          aria-label={`View deal ${deal.name}`}
                          onClick={(event) => {
                            if (!event.target.closest('a, button, .deal-action-menu-container')) handleOpenDealDetail(deal);
                          }}
                          onKeyDown={(event) => {
                            if (event.target === event.currentTarget && event.key === 'Enter') handleOpenDealDetail(deal);
                          }}
                          onDragStart={(e) => {
                            e.dataTransfer.setData('text/plain', deal.id);
                          }}
                          className="bg-white border border-slate-200 hover:border-blue-400 rounded-xl p-3.5 shadow-2xs hover:shadow-md transition-all cursor-grab active:cursor-grabbing relative group space-y-2.5"
                        >
                          {/* Deal Header */}
                          <div className="flex items-start justify-between gap-2">
                            <h4 className="text-sm font-bold text-slate-900 leading-snug truncate flex-1" title={deal.name}>
                              <Link to={`?deal=${encodeURIComponent(deal.id)}`} className="hover:text-blue-600 hover:underline">{deal.name}</Link>
                            </h4>

                            <div className="relative deal-action-menu-container flex-shrink-0" onClick={(e) => e.stopPropagation()}>
                              <button
                                type="button"
                                onClick={(e) => {
                                   e.stopPropagation();
                                   setOpenMenuDealId((prev) => (prev === deal.id ? null : deal.id));
                                }}
                                aria-label={`Deal actions for ${deal.name}`}
                                aria-expanded={isMenuOpen}
                                className={`w-6 h-6 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                                  isMenuOpen
                                    ? 'bg-slate-200 text-slate-800'
                                    : 'text-slate-400 hover:text-slate-700 hover:bg-slate-100'
                                }`}
                              >
                                <MoreVertical size={14} />
                              </button>

                              {isMenuOpen && (
                                <div className="absolute right-0 top-full mt-1.5 w-44 bg-white border border-slate-200 rounded-xl shadow-xl z-30 py-1.5 animate-in fade-in zoom-in-95 duration-150">
                                  <button
                                    type="button"
                                    onClick={() => handleOpenDealDetail(deal)}
                                    className="w-full px-3.5 py-2 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                                  >
                                    <Edit2 size={13} className="text-blue-600" />
                                    <span>View Deal</span>
                                  </button>

                                  {deal.stage === 'Lost' && isAdmin && (
                                    <button
                                      type="button"
                                      onClick={() => handleStageDrop(deal.id, 'Open')}
                                      className="w-full px-3.5 py-2 text-left text-xs font-semibold text-emerald-700 hover:bg-emerald-50 flex items-center gap-2.5 cursor-pointer"
                                    >
                                      <RotateCcw size={13} className="text-emerald-600" />
                                      <span>{deal.leadId ? 'Reopen Lead' : 'Reopen Deal'}</span>
                                    </button>
                                  )}

                                  {deal.stage === 'Lost' && !isAdmin ? (
                                    <p className="px-3.5 py-1.5 text-[11px] text-slate-400 border-t border-slate-100 mt-1">
                                      Only an admin can reopen a lost deal.
                                    </p>
                                  ) : (
                                  <>
                                  <div className="px-3.5 py-1 text-[11px] uppercase font-bold text-slate-400 border-t border-slate-100 mt-1">
                                    Move to
                                  </div>
                                  <div className="grid grid-cols-2 gap-1 px-2 pb-1">
                                    {STAGES.filter((s) => s !== deal.stage).map((s) => (
                                      <button
                                        key={s}
                                        type="button"
                                        onClick={() => handleStageDrop(deal.id, s)}
                                        className="px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-100 rounded text-left truncate cursor-pointer"
                                      >
                                        → {s}
                                      </button>
                                    ))}
                                  </div>
                                  </>
                                  )}

                                  <div className="px-3.5 py-1 text-[11px] uppercase font-bold text-slate-400 border-t border-slate-100 mt-1">
                                    ERP Documents
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => openMakeEstimateModal(deal, deal.stage, 'Create or revise an estimate for this deal', 'Create Deal Estimate')}
                                    className="w-full px-3.5 py-1.5 text-left text-xs font-semibold text-indigo-700 hover:bg-indigo-50 flex items-center gap-2 cursor-pointer"
                                  >
                                    <FileText size={12} className="text-indigo-600" />
                                    <span>Create Estimate</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleCreateErpQuotation(deal)}
                                    className="w-full px-3.5 py-1.5 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                                  >
                                    <FileText size={12} className="text-blue-600" />
                                    <span>Create Quotation</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleCreateErpSalesOrder(deal)}
                                    className="w-full px-3.5 py-1.5 text-left text-xs font-semibold text-emerald-700 hover:bg-emerald-50 flex items-center gap-2 cursor-pointer"
                                  >
                                    <ShoppingCart size={12} className="text-emerald-600" />
                                    <span>Create Sales Order</span>
                                  </button>

                                  <div className="my-1 border-t border-slate-100" />

                                  <button
                                    type="button"
                                    onClick={() => {
                                      setDealToDelete(deal);
                                      setOpenMenuDealId(null);
                                    }}
                                    className="w-full px-3.5 py-2 text-left text-xs font-semibold text-rose-600 hover:bg-rose-50 flex items-center gap-2.5 cursor-pointer"
                                  >
                                    <Trash2 size={13} className="text-rose-500" />
                                    <span>Delete Deal</span>
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Deal Value & Status Tag */}
                          <div className="flex items-center justify-between">
                            <span className="text-base font-bold text-slate-900 tracking-tight">
                              {formatPriceINR(effectivePrice)}
                            </span>

                            {deal.tag && (
                              <span
                                className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${
                                  deal.tag === 'Won'
                                    ? 'bg-emerald-50 text-emerald-600 border-emerald-200'
                                    : deal.tag === 'Lost'
                                    ? 'bg-rose-50 text-rose-600 border-rose-200'
                                    : 'bg-rose-50 text-rose-600 border-rose-200'
                                }`}
                              >
                                {deal.tag}
                              </span>
                            )}
                          </div>

                          {/* Estimate / Sales Order Badges */}
                          {dealEst && (
                            <div className="flex flex-wrap gap-1">
                              {dealEst.status === 'Rejected' || dealEst.status === 'Declined' || dealEst.status === 'Need Improvement' ? (
                                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded px-1.5 py-0.5" title="Estimate was rejected by client; deal is in Open stage for revision">
                                  <XCircle size={10} className="text-rose-600" /> Estimate Rejected ({dealEst.estimateNumber || 'EST'})
                                </span>
                              ) : dealEst.status === 'Sent' ? (
                                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-purple-700 bg-purple-50 border border-purple-200 rounded px-1.5 py-0.5">
                                  <Send size={10} className="text-purple-600" /> Estimate Sent ({dealEst.estimateNumber || 'EST'})
                                </span>
                              ) : dealEst.status === 'Accepted' || dealEst.status === 'Converted' ? (
                                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-1.5 py-0.5">
                                  <CheckCircle2 size={10} className="text-emerald-600" /> Estimate Won ({dealEst.estimateNumber || 'EST'})
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 bg-slate-50 border border-slate-200 rounded px-1.5 py-0.5">
                                  <FileText size={10} className="text-slate-500" /> Estimate Draft ({dealEst.estimateNumber || 'EST'})
                                </span>
                              )}
                            </div>
                          )}
                          {dealSo && !dealEst && (
                            <div className="flex flex-wrap gap-1">
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 rounded px-1.5 py-0.5">
                                <ShoppingCart size={10} className="text-indigo-600" /> SO: {dealSo.orderNumber || ''}
                              </span>
                            </div>
                          )}

                          {/* Product Pill */}
                          {deal.product && (
                            <div>
                              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 bg-slate-50 border border-slate-200 px-2 py-0.5 rounded-md truncate max-w-full">
                                <Tag size={10} className="text-slate-400 flex-shrink-0" />
                                <span className="truncate">{deal.product}</span>
                              </span>
                            </div>
                          )}

                          {/* Divider & Metadata Footer */}
                          <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100 text-xs text-slate-500">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <div
                                className={`w-5 h-5 rounded-full flex items-center justify-center font-bold text-[11px] flex-shrink-0 ${
                                  deal.avatarColor || 'bg-blue-100 text-blue-700'
                                }`}
                              >
                                {deal.initials || 'CL'}
                              </div>
                              <span className="truncate font-medium text-slate-600 text-[11px]">{deal.client}</span>
                            </div>

                            <div className="flex items-center gap-1 text-[11px] text-slate-400 flex-shrink-0">
                              <Calendar size={11} className="text-slate-400" />
                              <span>{deal.date}</span>
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Show More/Less Button */}
                {remainingCount > 0 && (
                  <button
                    type="button"
                    onClick={() => toggleExpandColumn(st)}
                    className="w-full py-1.5 text-xs font-semibold text-blue-600 hover:bg-blue-50/50 rounded-xl transition-colors text-center cursor-pointer"
                  >
                    {isExpanded ? 'Show less' : `+ ${remainingCount} more deals`}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        /* List View */
        <div className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] lg:min-w-0 text-left text-xs text-slate-700">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase tracking-wider text-[11px] font-semibold">
                <tr>
                  <th className="py-3.5 px-4">Deal Name</th>
                  <th className="py-3.5 px-4">Client</th>
                  <th className="py-3.5 px-4">Product</th>
                  <th className="py-3.5 px-4">Stage</th>
                  <th className="py-3.5 px-4 text-right">Value (₹)</th>
                  <th className="py-3.5 px-4">Date</th>
                  <th className="py-3.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pagedDeals.map((deal) => (
                  <tr key={deal.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-3.5 px-4 font-bold text-slate-900"><Link to={`?deal=${encodeURIComponent(deal.id)}`} className="hover:text-blue-600 hover:underline">{deal.name}</Link></td>
                    <td className="py-3.5 px-4">
                      <div className="flex items-center gap-2">
                        <div
                          className={`w-6 h-6 rounded-full flex items-center justify-center font-bold text-[11px] flex-shrink-0 ${
                            deal.avatarColor || 'bg-blue-100 text-blue-700'
                          }`}
                        >
                          {deal.initials || 'CL'}
                        </div>
                        <span className="font-medium text-slate-700">{deal.client}</span>
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-slate-600">{deal.product}</td>
                    <td className="py-3.5 px-4">
                      <span
                        className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${
                          STAGE_STYLES[deal.stage]?.headerBadge || 'bg-slate-100 text-slate-600 border-slate-200'
                        }`}
                      >
                        {deal.stage}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-right font-bold text-slate-900">
                      {formatPriceINR(getEffectiveDealPrice(deal))}
                    </td>
                    <td className="py-3.5 px-4 text-slate-500">{deal.date}</td>
                    <td className="py-3.5 px-4 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => openMakeEstimateModal(deal, 'Sent', `Create an estimate for ${deal.name} before sending to client.`)}
                          className="p-1.5 bg-amber-50 hover:bg-amber-100 text-amber-700 rounded-lg border border-amber-200 cursor-pointer"
                          title="Create / Link Estimate"
                          aria-label={`Make estimate for ${deal.name}`}
                        >
                          <FileSpreadsheet size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCreateErpQuotation(deal)}
                          className="p-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 rounded-lg border border-blue-200 cursor-pointer"
                          title="Create Quotation in ERP"
                          aria-label={`Create quotation for ${deal.name}`}
                        >
                          <FileText size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCreateErpSalesOrder(deal)}
                          className="p-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 rounded-lg border border-emerald-200 cursor-pointer"
                          title="Create Sales Order in ERP"
                          aria-label={`Create sales order for ${deal.name}`}
                        >
                          <ShoppingCart size={13} />
                        </button>
                        <button
                          onClick={() => handleOpenDealDetail(deal)}
                          className="p-1.5 bg-slate-50 hover:bg-slate-100 text-slate-600 rounded-lg border border-slate-200 cursor-pointer"
                          title="View Deal"
                          aria-label={`View deal ${deal.name}`}
                        >
                          <Edit2 size={13} />
                        </button>
                        <button
                          onClick={() => setDealToDelete(deal)}
                          className="p-1.5 bg-rose-50 hover:bg-rose-100 text-rose-600 rounded-lg border border-rose-200 cursor-pointer"
                          title="Delete"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {filteredDeals.length > 0 && (
            <div className="border-t border-slate-200 bg-slate-50 px-4 py-2">
              <Pagination
                total={filteredDeals.length}
                page={listPage}
                pageSize={listPageSize}
                pageSizeOptions={[10, 20, 50, 100]}
                onPageSizeChange={(newSize) => {
                  setListPageSize(newSize);
                  setListPage(1);
                }}
                onChange={setListPage}
              />
            </div>
          )}
        </div>
      )}

      </>}
      <Modal
        isOpen={isLearnMoreOpen}
        onClose={() => setIsLearnMoreOpen(false)}
        title="Lead Stages vs Deal Stages"
        size="lg"
        footer={
          <button type="button" onClick={() => setIsLearnMoreOpen(false)} className="rounded-xl bg-primary hover:bg-primary-dark h-9 px-4 text-xs font-semibold text-white shadow-2xs active:scale-[0.99] cursor-pointer">
            Got it
          </button>
        }
      >
        <div className="space-y-4">
          <p className="text-sm leading-relaxed text-slate-600">Use lead stages to track a potential customer's interest and deal stages to track a specific sales opportunity through to its outcome.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="rounded-2xl border border-blue-100 bg-blue-50 p-4">
              <h3 className="text-sm font-bold text-slate-900">Lead Stages</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">Track enquiries, collect requirements and follow up with potential customers as you assess their needs.</p>
              <p className="mt-3 text-xs font-semibold text-blue-700">Example: New Lead → Details Collected → Demo Done</p>
            </div>
            <div className="rounded-2xl border border-purple-100 bg-purple-50 p-4">
              <h3 className="text-sm font-bold text-slate-900">Deal Stages</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">Track a sales opportunity, its value and progress. Update its stage as the proposal moves forward, then record whether it was won or lost.</p>
              <p className="mt-3 text-xs font-semibold text-purple-700">Stages: Draft, Sent, Open, Revised, Declined, Won, and Lost</p>
            </div>
          </div>
          <p className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm leading-relaxed text-slate-600">For example, a customer asking about a product starts as a lead. A proposal for that product is a deal whose value and outcome you can track here.</p>
        </div>
      </Modal>

      {isCreateModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-xl border border-slate-100 my-8">
            <div className="flex items-center justify-between p-5 border-b border-slate-100">
              <h3 className="text-base font-bold text-slate-900">
                {editingDeal ? 'Edit Deal' : 'Create New Deal'}
                {editingDeal?.leadId != null && <Link className="ml-3 text-xs text-blue-600 hover:underline" to={`/crm/leads/${editingDeal.leadId}`}>Source Lead: {editingDeal.leadNumber || editingDeal.leadId} - View Lead</Link>}
              </h3>
              <button
                type="button"
                onClick={() => setIsCreateModalOpen(false)}
                className="w-7 h-7 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700"
              >
                <X size={16} />
              </button>
            </div>


            {formError && (
              <div className="m-5 mb-0 p-3 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-xl flex items-center gap-2">
                <AlertTriangle size={14} />
                <span>{formError}</span>
              </div>
            )}

            <form onSubmit={handleSaveDeal} className="p-5 space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Deal Name <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Diamond Ring Inquiry"
                    value={formState.name}
                    onChange={(e) => setFormState({ ...formState, name: e.target.value })}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-xs"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Client Name <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Priya Patel"
                    value={formState.client}
                    onChange={(e) => setFormState({ ...formState, client: e.target.value })}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-xs"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Phone Number <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. +91 98765 43210"
                    value={formState.phone}
                    onChange={(e) => setFormState({ ...formState, phone: e.target.value })}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-xs"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Price (₹)</label>
                  <input
                    type="number"
                    min="0"
                    placeholder="e.g. 500000"
                    value={formState.price}
                    onChange={(e) => setFormState({ ...formState, price: e.target.value })}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-xs"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Product</label>
                  <select
                    value={formState.product}
                    onChange={(e) => setFormState({ ...formState, product: e.target.value })}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-xs font-medium"
                  >
                    <option value="">Select product</option>
                    {PRODUCTS.filter((p) => p !== 'All Products').map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Stage</label>
                  <select
                    value={formState.stage}
                    onChange={(e) => setFormState({ ...formState, stage: e.target.value })}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-xs font-medium"
                  >
                    {STAGES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Source</label>
                  <select
                    value={formState.source}
                    onChange={(e) => setFormState({ ...formState, source: e.target.value })}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-xs font-medium"
                  >
                    {SOURCES.filter((s) => s !== 'All Sources').map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Assigned User</label>
                  <select
                    value={formState.assignedUser}
                    onChange={(e) => setFormState({ ...formState, assignedUser: e.target.value })}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-xs font-medium"
                  >
                    <option value="">Select user</option>
                    {USERS.filter((u) => u !== 'All Users').map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsCreateModalOpen(false)}
                  className="btn-outline"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 h-9 bg-primary hover:bg-primary-dark text-white rounded-xl font-semibold text-xs shadow-2xs active:scale-[0.99] transition-all cursor-pointer"
                >
                  {editingDeal ? 'Save Changes' : 'Create Deal'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {dealToDelete && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-4 sm:p-6 max-h-[95vh] overflow-y-auto shadow-2xl border border-slate-100">
            <div className="flex items-center gap-3 text-rose-600 mb-3">
              <div className="w-10 h-10 rounded-full bg-rose-100 flex items-center justify-center">
                <AlertTriangle size={20} />
              </div>
              <h3 className="text-base font-bold text-slate-900">Delete Deal?</h3>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              Are you sure you want to delete <strong>{dealToDelete.name}</strong>? This action will remove this deal from the sales pipeline.
            </p>

            <div className="flex items-center justify-end gap-2 mt-6 pt-3 border-t border-slate-100 text-xs">
              <button
                type="button"
                onClick={() => setDealToDelete(null)}
                className="btn-outline"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteDeal}
                className="btn-danger"
              >
                Yes, Delete Deal
              </button>
            </div>
          </div>
        </div>
      )}

      {estimateModalContext && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl border border-slate-200 my-8 overflow-hidden flex flex-col max-h-[92vh]">
            {/* Header */}
            <div className="flex items-center justify-between p-4 sm:p-5 border-b border-slate-100 bg-slate-50/70">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center font-bold">
                  <FileSpreadsheet size={18} />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    {estimateModalContext.title || 'Create Estimate'}
                  </h3>
                  <p className="text-xs text-slate-500">
                    Deal: <span className="font-semibold text-slate-700">{estimateModalContext.deal?.name}</span>
                    {estimateModalContext.targetStage && (
                      <> &bull; Moving to stage <span className="font-semibold text-blue-600">{estimateModalContext.targetStage}</span></>
                    )}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEstimateModalContext(null)}
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            {/* Instruction Banner */}
            {estimateModalContext.message && (
              <div className="mx-5 mt-4 p-3 bg-amber-50/80 border border-amber-200 text-amber-800 text-xs rounded-xl flex items-start gap-2.5">
                <AlertCircle size={15} className="text-amber-600 mt-0.5 shrink-0" />
                <span className="leading-relaxed">{estimateModalContext.message}</span>
              </div>
            )}

            {estimateFormError && (
              <div className="mx-5 mt-3 p-3 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-xl flex items-center gap-2">
                <AlertTriangle size={15} className="shrink-0" />
                <span>{estimateFormError}</span>
              </div>
            )}

            <form onSubmit={handleSaveEstimateFromModal} className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
              {/* Customer / Party Selection */}
              <div>
                <label className="block font-bold text-slate-700 mb-2">Customer & Contact Information</label>
                <PartySelector
                  value={estimatePartyData}
                  onChange={setEstimatePartyData}
                  customers={customers}
                  leads={crmLeads}
                />
              </div>

              {/* Line Items Section */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="font-bold text-slate-700">Estimate Line Items & Pricing</label>
                  <span className="text-xs text-slate-500">
                    Total: <strong className="text-slate-900 text-sm">
                      {formatPriceINR(
                        (estimateLineItems || []).reduce(
                          (sum, it) => sum + (Number(it.amount) || ((Number(it.qty) || 1) * (Number(it.rate) || 0))),
                          0
                        )
                      )}
                    </strong>
                  </span>
                </div>
                <LineItemEditor
                  allowCustomLines
                  items={estimateLineItems}
                  onChange={setEstimateLineItems}
                  type="sales"
                />
              </div>

              {/* Actions Footer */}
              <div className="flex items-center justify-end gap-2 pt-4 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEstimateModalContext(null)}
                  className="btn-outline"
                  disabled={isEstimateSubmitting}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isEstimateSubmitting}
                  className="px-5 h-9 bg-primary hover:bg-primary-dark text-white rounded-xl font-semibold text-xs shadow-2xs active:scale-[0.99] transition-all cursor-pointer flex items-center gap-2 disabled:opacity-50"
                >
                  {isEstimateSubmitting ? (
                    <>
                      <RotateCcw size={13} className="animate-spin" />
                      <span>Saving Estimate...</span>
                    </>
                  ) : (
                    <>
                      <FileSpreadsheet size={13} />
                      <span>Create Estimate & Move Deal</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <StageTaskFormModal
        open={Boolean(stageFormModalContext)}
        deal={stageFormModalContext?.deal || null}
        targetStage={stageFormModalContext?.targetStage || ''}
        stageTaskForms={stageFormModalContext?.stageTaskForms || []}
        submitting={isStageFormSubmitting}
        onCancel={() => setStageFormModalContext(null)}
        onSubmit={handleStageFormSubmit}
      />
      {confirmDialogEl}
    </div>
  );
}
