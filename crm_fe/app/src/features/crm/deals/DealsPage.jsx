import DealDetailView from './DealDetailView';
import { useLeadDetailStore } from '../../../stores/leadDetailStore';
import { pushDealActivity } from '../../../services/crmSync';
import { isServerId } from '../../../services/resourceSync';
import { PageLoadingSkeleton } from '../../../components/common/PageLoadingSkeleton';
import { hasPlanFeature } from '../../../utils/navAccess';
import { useAsyncConfirm } from '../../../components/ui/useAsyncConfirm';
import CrmKpiCard from '../common/CrmKpiCard';
import Modal from '../../../components/ui/Modal';
import PageHeader from '../../../components/ui/PageHeader';
import { Pagination } from '../../../components/ui/Pagination';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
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
  Eye,
  Edit2,
  Phone,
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
  AlertCircle,
} from 'lucide-react';

import { loadDeals, saveDeals, buildDeal, ownerIdFor, EMPTY_DEAL_FORM, FIXED_DEAL_STAGES, getInitialsFromName, getAvatarColorFromName } from '../../../services/dealService';
import { useCrmStore } from '../../../stores/crmStore';
import { useERP } from '../../../context/ERPContext';
import { useAppStore } from '../../../stores/appStore';
import { sessionCan } from '../../../services/lazyModules';
import { toISODate } from '../../../utils/dateUtils';
import { api } from '../../../services/api';
import StageTaskFormModal from './StageTaskFormModal';
import WonDealProductModal from './WonDealProductModal';
import DealQuotationPreview, { toPreviewQuotation } from './DealQuotationPreview';
import { dealTotals } from './DealTabContent';
import { formatTenantAmount, formatTenantCompact, tenantCurrencySymbol } from '../../../utils/currencyUtils';

const DEFAULT_SOURCES = ['Website', 'Referral', 'Walk-in', 'Trade Show', 'Cold Call', 'Social Media'];
const DATE_RANGES = ['All Time', 'Last 30 Days', 'This Quarter', 'This Year'];

function uniqueLabels(values) {
  return [...new Set(values.map((v) => String(v || '').trim()).filter(Boolean))];
}

function isWonStage(stage) {
  const n = String(stage || '').trim().toLowerCase();
  return n === 'won' || n === 'closed won';
}

function isLostStage(stage) {
  const n = String(stage || '').trim().toLowerCase();
  return n === 'lost' || n === 'closed lost' || n === 'deal lost' || n === 'declined';
}

function isDraftStage(stage) {
  const n = String(stage || '').trim().toLowerCase();
  return n === '' || n === 'draft' || n === 'new lead' || n === 'new';
}

function isSameStage(a, b) {
  return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
}

function mapStageNameToDealStage(rawStage, stageObjByLower) {
  const raw = String(rawStage || '').trim();
  const key = raw.toLowerCase();
  if (!key) return 'Draft';

  if (key === 'draft') return 'Draft';
  if (key === 'in progress') return 'In Progress';
  if (key === 'lost') return 'Lost';
  if (key === 'won') return 'Won';

  const stageObj = stageObjByLower?.get(key);
  if (stageObj) {
    const mapped = String(stageObj.dealStage || stageObj.deal_stage || '').trim();
    if (FIXED_DEAL_STAGES.includes(mapped)) return mapped;
    if (stageObj.isWon || stageObj.is_won) return 'Won';
    if (stageObj.isLost || stageObj.is_lost) return 'Lost';
  }

  if (isWonStage(key)) return 'Won';
  if (isLostStage(key)) return 'Lost';
  if (isDraftStage(key)) return 'Draft';
  return 'In Progress';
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
  return formatTenantCompact(value, { lakhLabel: 'Lakh' });
}

const STAGE_STYLES = {
  'New Lead': {
    title: 'New Lead',
    icon: FileText,
    iconColor: 'bg-blue-50 text-blue-600 border border-blue-200',
    topBar: 'bg-blue-500',
    headerBadge: 'bg-blue-50 text-blue-700 border border-blue-200',
    countBadge: 'bg-blue-50 text-blue-700 border border-blue-200 font-bold',
    accentColor: 'text-blue-600',
  },
  Processing: {
    title: 'Processing',
    icon: Clock,
    iconColor: 'bg-purple-50 text-purple-600 border border-purple-200',
    topBar: 'bg-purple-500',
    headerBadge: 'bg-purple-50 text-purple-700 border border-purple-200',
    countBadge: 'bg-purple-50 text-purple-700 border border-purple-200 font-bold',
    accentColor: 'text-purple-600',
  },
  Draft: {
    title: 'Draft',
    icon: FileText,
    iconColor: 'bg-blue-50 text-blue-600 border border-blue-200',
    topBar: 'bg-blue-500',
    headerBadge: 'bg-blue-50 text-blue-700 border border-blue-200',
    countBadge: 'bg-blue-50 text-blue-700 border border-blue-200 font-bold',
    accentColor: 'text-blue-600',
  },
  'In Progress': {
    title: 'In Progress',
    icon: Clock,
    iconColor: 'bg-purple-50 text-purple-600 border border-purple-200',
    topBar: 'bg-purple-500',
    headerBadge: 'bg-purple-50 text-purple-700 border border-purple-200',
    countBadge: 'bg-purple-50 text-purple-700 border border-purple-200 font-bold',
    accentColor: 'text-purple-600',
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
  return formatTenantAmount(value, { maxDecimals: 3 });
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
  const formatted = n >= 100000 ? formatTenantCompact(n, { lakhLabel: 'Lakh' }) : formatTenantAmount(n, { maxDecimals: 3 });
  return `${count} ${count === 1 ? 'deal' : 'deals'} • ${formatted}`;
}

export default function DealsPage() {
  const {
    quotations: erpQuotations = [],
    customers = [],
    items: catalogItems = [],
  } = useERP() || {};
  const [quotePreview, setQuotePreview] = useState(null);
  const { confirm: confirmDialog, dialog: confirmDialogEl } = useAsyncConfirm();
  const navigate = useNavigate();
  const storeDeals = useCrmStore((s) => s.deals);
  const storeLeads = useCrmStore((s) => s.leads);
  const storeStages = useCrmStore((s) => s.stages);
  const crmStatus = useCrmStore((s) => s.status);
  const [dealsRefreshing, setDealsRefreshing] = useState(true);
  const storeStageTasks = useCrmStore((s) => s.stageTasks);
  const storeForms = useCrmStore((s) => s.forms);
  const teamMembers = useCrmStore((s) => s.teamMembers);
  const storeSources = useCrmStore((s) => s.sources);
  const currentUserName = useAppStore((s) => s.currentUser?.name);
  const planFeatures = useAppStore((s) => s.planFeatures);
  const hasPartiesProducts = hasPlanFeature('parties_products', planFeatures);
  const hasStageTasks = hasPlanFeature('stage_tasks', planFeatures);
  const hasPublicForms = hasPlanFeature('public_forms', planFeatures);
  const [deals, setDeals] = useState([]);

  // Fixed 4-column deal pipeline order: Draft, In Progress, Lost, Won.
  const STAGES = FIXED_DEAL_STAGES;
  const KANBAN_STAGES = FIXED_DEAL_STAGES;

  const reopenTargetStage = 'In Progress';
  const lostTargetStage = 'Lost';

  const stageObjByLower = useMemo(() => {
    const map = new Map();
    (storeStages || []).forEach((s) => {
      if (s && s.name) {
        map.set(String(s.name).trim().toLowerCase(), s);
      }
    });
    return map;
  }, [storeStages]);

  const leadStageById = useMemo(() => {
    const map = new Map();
    (storeLeads || []).forEach((lead) => {
      if (!lead || lead.id == null) return;
      const rawStage = String(lead.stage || lead.status || '').trim();
      if (rawStage) {
        map.set(String(lead.id), mapStageNameToDealStage(rawStage, stageObjByLower));
      }
    });
    return map;
  }, [storeLeads, stageObjByLower]);

  const resolveDealStage = useCallback((deal) => {
    const raw = String(deal?.stage || '').trim();
    if (raw) {
      return mapStageNameToDealStage(raw, stageObjByLower);
    }
    if (deal?.leadId != null) {
      const fromLead = leadStageById.get(String(deal.leadId));
      if (fromLead) return fromLead;
    }
    return 'Draft';
  }, [stageObjByLower, leadStageById]);

  useEffect(() => { setDeals(storeDeals); }, [storeDeals]);
  // The server moves deals on its own (a new lead's Draft deal, an estimate
  // sent or accepted, a lead marked lost), so the pipeline re-reads on open.
  useEffect(() => {
    const store = useCrmStore.getState();
    let mounted = true;
    store.refresh('deals')
      .catch(() => {})
      .finally(() => { if (mounted) setDealsRefreshing(false); });
    store.refresh('stages').catch(() => {});
    store.refresh('leads').catch(() => {});
    if (hasStageTasks) store.refresh('stageTasks').catch(() => {});
    if (hasPublicForms) store.refresh('forms').catch(() => {});
    store.refresh('tasks').catch(() => {});
    return () => { mounted = false; };
  }, [hasStageTasks, hasPublicForms]);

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
  const [toastMessage, setToastMessage] = useState(null);
  const [dragOverStage, setDragOverStage] = useState(null);
  const [formState, setFormState] = useState(EMPTY_DEAL_FORM);
  const [formError, setFormError] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [showLearnMoreBanner, setShowLearnMoreBanner] = useState(true);
  const [isLearnMoreOpen, setIsLearnMoreOpen] = useState(false);

  // Modal for Stage Task Forms when moving a deal to a stage that has linked forms
  const [stageFormModalContext, setStageFormModalContext] = useState(null);
  const [isStageFormSubmitting, setIsStageFormSubmitting] = useState(false);

  // Modal for capturing interested/purchased product & amount when moving a 0-amount deal to Won
  const [wonProductModalDeal, setWonProductModalDeal] = useState(null);
  const [isWonProductSubmitting, setIsWonProductSubmitting] = useState(false);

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
      .filter((t) => String(t.stageId) === String(stageObj.id) && (t.formId || t.form_id))
      .slice()
      .sort((a, b) => (Number(a.order ?? a.sort_order ?? 0) - Number(b.order ?? b.sort_order ?? 0)))
      .map((t) => ({ task: t, form: formById.get(String(t.formId || t.form_id)) }))
      .filter((pair) => Boolean(pair.form));
  };

  /** The deal's value; with none set, what its line items add up to. */
  const getEffectiveDealPrice = useCallback((deal) => {
    if (!deal) return 0;
    const directPrice = Number(deal.price || deal.value) || 0;
    if (directPrice > 0) return directPrice;
    if (Array.isArray(deal.products) && deal.products.length > 0) {
      return dealTotals(deal.products, deal.discount, deal.taxRate).total;
    }
    return 0;
  }, []);

  /** Product label for cards and rows: line items / lead products, else the legacy text. */
  const dealProductLabel = (deal) => {
    const names = Array.isArray(deal?.productNames) && deal.productNames.length
      ? deal.productNames
      : (Array.isArray(deal?.products) ? deal.products.map((p) => p?.name).filter(Boolean) : []);
    if (!names.length) return deal?.product || '';
    return names.length > 1 ? `${names[0]} +${names.length - 1} more` : names[0];
  };
  const dealProductCount = (deal) => {
    if (Number(deal?.productCount) > 0) return Number(deal.productCount);
    return Array.isArray(deal?.products) ? deal.products.length : 0;
  };
  const erpQuotesForDeal = (deal) => (erpQuotations || []).filter((q) => q.dealId && String(q.dealId) === String(deal.id));
  const dealQuotationCount = (deal) => (Number(deal?.quotationCount) || 0) + erpQuotesForDeal(deal).length;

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
    () => [
      'All Products',
      ...uniqueLabels([
        ...(catalogItems || [])
          .filter((item) => item && item.isActive !== false && item.status !== 'Inactive' && item.status !== 'Archived')
          .map((item) => item.name),
        ...deals.map((d) => d.product),
      ]),
    ],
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
      if (selectedStage !== 'All Stages' && resolveDealStage(d) !== selectedStage) return false;
      if (selectedSource !== 'All Sources' && d.source !== selectedSource) return false;
      if (selectedUser !== 'All Users' && d.assignedUser !== selectedUser) return false;
      if (!inDateRange(d, dateRange)) return false;
      if (q && !`${d.name} ${d.client} ${d.phone} ${d.product}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [deals, searchQuery, selectedProduct, selectedStage, selectedSource, selectedUser, dateRange, resolveDealStage]);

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
    const wonList = deals.filter((d) => isWonStage(resolveDealStage(d)));
    const lostDeals = deals.filter((d) => isLostStage(resolveDealStage(d))).length;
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
  }, [deals, getEffectiveDealPrice, resolveDealStage]);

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
    setEditingDeal(deal);
    setFormState({
      name: deal.name,
      price: deal.price,
      client: deal.client,
      phone: deal.phone,
      product: deal.product || '',
      stage: resolveDealStage(deal),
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
      useCrmStore.getState().updateRecord('deals', editingDeal.id, updatedFields).catch((err) => {
        setFormError(err?.message || 'Failed to update deal on server.');
      });
      showNotification(`Deal "${formState.name.trim()}" updated successfully!`);
    } else {
      const newDeal = { ...buildDeal(formState), ownerId: ownerIdFor(formState.assignedUser) };
      setDeals((prev) => [newDeal, ...prev]);
      useCrmStore.getState().createRecord('deals', newDeal).catch((err) => {
        setFormError(err?.message || 'Failed to save deal on server.');
      });
      showNotification(`New deal "${newDeal.name}" added!`);
    }

    setIsCreateModalOpen(false);
    setEditingDeal(null);
  };

  // A lost deal (and its lead) is reopened by an admin only; the server
  // refuses anyone else too.
  const isAdmin = sessionCan('menu_admin');

  const handleStageDrop = async (dealId, targetStage) => {
    const current = deals.find((d) => String(d.id) === String(dealId));
    const currentStage = current ? resolveDealStage(current) : '';
    if (!current || isSameStage(currentStage, targetStage)) {
      setOpenMenuDealId(null);
      return;
    }

    if (isLostStage(currentStage) && !isAdmin) {
      setOpenMenuDealId(null);
      showNotification('Only an admin can reopen a lost deal.');
      return;
    }
    if (isWonStage(currentStage) && isLostStage(targetStage)) {
      setOpenMenuDealId(null);
      showNotification('A won deal cannot be moved to Lost.');
      return;
    }

    // Losing a deal also marks its lead Lost and only an admin can reopen it:
    // never a one-click move (QA 2026-11-26).
    if (isLostStage(targetStage) && !(await confirmDialog({ title: 'Mark Deal Lost', message: `Mark deal "${current.name || current.title || ''}" as Lost?${current.leadId ? '\n\nIts lead is marked Lost too.' : ''} Only an admin can reopen it.`, confirmLabel: 'Mark Lost', danger: true }))) {
      setOpenMenuDealId(null);
      return;
    }

    // Sync the effective amount (line items total) if the deal price is 0
    const effectiveAmount = getEffectiveDealPrice(current);

    // Moving to Won with amount 0: ask for the interested/purchased product(s) & price first.
    if (isWonStage(targetStage) && effectiveAmount <= 0) {
      setOpenMenuDealId(null);
      setWonProductModalDeal(current);
      return;
    }

    const extraUpdates = {};
    if ((!current.price || Number(current.price) === 0) && effectiveAmount > 0) {
      extraUpdates.price = effectiveAmount;
      extraUpdates.value = effectiveAmount;
    }

    // Check if the target stage has stage tasks with linked forms (from Lead Stage Tasks)
    const stageTaskForms = getStageTaskFormsForStage(targetStage);
    if (stageTaskForms.length > 0) {
      setOpenMenuDealId(null);
      setStageFormModalContext({
        deal: current,
        targetStage,
        stageTaskForms,
        extraUpdates,
      });
      return;
    }

    const successMessage = `Deal moved to ${targetStage}`;

    handleMoveStage(current.id, targetStage, successMessage, extraUpdates);
  };

  const handleStageFormSubmit = async (valuesByFormId) => {
    if (!stageFormModalContext) return;
    const { deal, targetStage, stageTaskForms, extraUpdates = {} } = stageFormModalContext;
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
      const moved = await handleMoveStage(
        deal.id,
        targetStage,
        `Form submitted & deal moved to ${targetStage}`,
        extraUpdates
      );
      if (moved) {
        setStageFormModalContext(null);
      }
    } finally {
      setIsStageFormSubmitting(false);
    }
  };

  const handleWonProductSubmit = async (extraUpdates) => {
    if (!wonProductModalDeal) return;
    const deal = wonProductModalDeal;
    const stageTaskForms = getStageTaskFormsForStage('Won');
    if (stageTaskForms.length > 0) {
      setWonProductModalDeal(null);
      setStageFormModalContext({
        deal,
        targetStage: 'Won',
        stageTaskForms,
        extraUpdates,
      });
      return;
    }
    setIsWonProductSubmitting(true);
    try {
      const moved = await handleMoveStage(
        deal.id,
        'Won',
        `Product details saved & deal moved to Won`,
        extraUpdates
      );
      if (moved) {
        const productSummary = (extraUpdates.products || [])
          .map((p) => `${p.name} (${p.qty} × ${p.rate})`)
          .join(', ');
        if (isServerId(deal.id) && productSummary) {
          api.post(`/crm/deals/${deal.id}/activities/`, {
            type: 'won_products',
            description: `Purchased product(s) recorded on Won: ${productSummary}`,
          }).catch(() => {});
        }
        setWonProductModalDeal(null);
      }
    } finally {
      setIsWonProductSubmitting(false);
    }
  };

  const handleMoveStage = async (dealId, targetStage, message, extraUpdates = {}) => {
    const current = deals.find((d) => String(d.id) === String(dealId));
    const currentStage = current ? resolveDealStage(current) : '';
    if (!current || isSameStage(currentStage, targetStage)) {
      setOpenMenuDealId(null);
      return false;
    }
    if (isLostStage(currentStage) && !isAdmin) {
      setOpenMenuDealId(null);
      showNotification('Only an admin can reopen a lost deal.');
      return false;
    }
    if (isWonStage(currentStage) && isLostStage(targetStage)) {
      setOpenMenuDealId(null);
      showNotification('A won deal cannot be moved to Lost.');
      return false;
    }

    const nextTag = isWonStage(targetStage) ? 'Won' : isLostStage(targetStage) ? 'Lost' : current.tag === 'Won' || current.tag === 'Lost' ? '' : current.tag;
    const updatedRecord = {
      ...current,
      ...extraUpdates,
      stage: targetStage,
      tag: nextTag,
    };

    setDeals((prev) =>
      prev.map((d) => (String(d.id) === String(dealId) ? updatedRecord : d))
    );
    setOpenMenuDealId(null);

    const payload = {
      stage: targetStage,
      tag: nextTag,
      ...(extraUpdates.price !== undefined ? { price: extraUpdates.price, value: extraUpdates.price } : {}),
      ...(extraUpdates.products ? { lineItems: extraUpdates.products } : {}),
      ...(extraUpdates.product !== undefined ? { product: extraUpdates.product } : {}),
      ...(extraUpdates.notes !== undefined ? { notes: extraUpdates.notes } : {}),
    };

    try {
      await useCrmStore.getState().updateRecord('deals', current.id, payload);
      // The deal's lead follows stage changes (including Won / Lost / reopened) on the server.
      if (current.leadId) {
        await useCrmStore.getState().refresh('leads');
      }
      showNotification(message || `Deal moved to ${targetStage}`);
      return true;
    } catch (err) {
      console.warn('[CRM Deals] Server stage update error:', err);
      setDeals((prev) => prev.map((d) => (String(d.id) === String(dealId) ? current : d)));
      showNotification(err?.message || 'Could not move the deal.');
      return false;
    }
  };

  /**
   * Open the deal's latest quotation -- never generate a new one. Quotations
   * live on the source lead (and, for ERP quotes, carry the deal id); with
   * none linked the deal opens on its Quotations tab.
   */
  const handleViewQuotation = async (deal) => {
    setOpenMenuDealId(null);
    let leadQuotes = [];
    if (deal.leadId != null && deal.leadId !== '') {
      try {
        const detail = await useLeadDetailStore.getState().load(deal.leadId, { force: true });
        leadQuotes = detail?.quotations || [];
      } catch {
        leadQuotes = [];
      }
    }
    const byNewest = (a, b) => (Date.parse(b.createdAt || b.date || '') || 0) - (Date.parse(a.createdAt || a.date || '') || 0);
    const latestLead = [...leadQuotes].sort(byNewest)[0];
    const latestErp = [...erpQuotesForDeal(deal)].sort(byNewest)[0];
    const latest = latestLead
      ? { ...latestLead, quoteNumber: latestLead.quotationNumber || latestLead.estimateNumber, _raw: latestLead }
      : latestErp;
    if (latest) {
      setQuotePreview(toPreviewQuotation(latest, deal.client));
      return;
    }
    showNotification('No quotation is linked to this deal yet. Create one on the source lead.');
    setSearchParams({ deal: String(deal.id), tab: 'Quotations' });
  };

  const handleCreateErpQuotation = async (deal) => {
    const matchedCustomer = (customers || []).find((c) =>
      c.name?.toLowerCase() === deal.client?.toLowerCase() ||
      c.company?.toLowerCase() === deal.client?.toLowerCase()
    ) || (customers || [])[0];

    const dealAmount = Number(getEffectiveDealPrice(deal)) || 0;
    const rawItems = Array.isArray(deal.products) && deal.products.length > 0
      ? deal.products.map((it, idx) => {
          const qty = Number(it.qty ?? it.quantity ?? 1) || 1;
          const rate = Number(it.rate ?? it.price ?? 0) || 0;
          return {
            id: it.id || `item-${Date.now()}-${idx + 1}`,
            name: it.name || it.product || deal.name || 'Product / Service',
            description: it.details || it.description || '',
            qty,
            rate,
            amount: qty * rate,
          };
        })
      : [
          {
            id: `item-${Date.now()}-1`,
            name: deal.product || deal.name || 'Custom Product / Service',
            description: `Generated from CRM Deal: ${deal.name}`,
            qty: 1,
            rate: dealAmount,
            amount: dealAmount,
          },
        ];
    const totalAmount = rawItems.reduce((sum, it) => sum + (Number(it.amount) || 0), 0) || dealAmount;
    const quoteNumber = `QUO-${new Date().getFullYear()}-${String(Date.now()).slice(-4)}`;
    const customerName = deal.client || matchedCustomer?.name || 'Customer';
    const notes = `Created from CRM Deal: ${deal.name} (${deal.stage || 'Draft'})`;

    const quote = {
      id: `quo-${Date.now()}`,
      quoteNumber,
      quotationNumber: quoteNumber,
      customerId: matchedCustomer?.id,
      customer: customerName,
      dealId: String(deal.id || ''),
      dealReference: deal.dealNumber || deal.id,
      date: new Date().toISOString().slice(0, 10),
      validUntil: '30 Days',
      amount: totalAmount,
      total: totalAmount,
      status: 'Draft',
      items: rawItems,
      notes,
    };

    if (!isServerId(deal.leadId)) {
      showNotification('Cannot generate quotation: deal is not linked to a saved lead.');
      return;
    }
    try {
      await useLeadDetailStore.getState().add(deal.leadId, 'quotations', {
        quotationNumber: quoteNumber,
        customer: customerName,
        validUntil: '30 Days',
        amount: totalAmount,
        status: 'Draft',
        sourceType: 'generated',
        items: rawItems,
        notes,
      });
    } catch (err) {
      console.warn('[CRM Deals] Quotation save to lead failed:', err);
      showNotification(`Failed to save quotation ${quoteNumber}. Please try again.`);
      return;
    }
    if (isServerId(deal.id)) {
      pushDealActivity(deal.id, { type: 'quotation-created', title: `Quotation ${quoteNumber} generated` }).catch(() => {});
    }

    setOpenMenuDealId(null);
    setQuotePreview(toPreviewQuotation(quote, customerName));
    showNotification(`Quotation ${quoteNumber} generated!`);
  };

  const toggleExpandColumn = (st) => {
    setExpandedColumns((prev) => ({
      ...prev,
      [st]: !prev[st],
    }));
  };

  return (
    <div className="text-text space-y-4">
      <DealQuotationPreview quotation={quotePreview} onClose={() => setQuotePreview(null)} />
      {toastMessage && createPortal(
        <div className="fixed top-20 right-6 z-[2147483000] bg-[#0f172a] text-white px-4 py-3 rounded-xl shadow-2xl flex items-center gap-3 border border-slate-700 animate-in fade-in slide-in-from-top-4 duration-200 pointer-events-auto">
          <CheckCircle2 size={18} className="text-emerald-400" />
          <span className="text-sm font-medium">{toastMessage}</span>
        </div>,
        document.body
      )}

      {linkedDealId ? (() => {
        const linkedDeal = deals.find((item) => String(item.id) === linkedDealId);
        if (!linkedDeal && (!crmStatus.loaded || crmStatus.loading || dealsRefreshing)) {
          return <PageLoadingSkeleton />;
        }
        return <DealDetailView key={linkedDealId} deal={linkedDeal} initialTab={searchParams.get('tab') || undefined} onEdit={handleOpenEditModal} onNotify={showNotification} onUpdate={async (patch) => {
        const current = loadDeals().find((item) => String(item.id) === linkedDealId);
        if (!current) throw new Error('Deal was not found.');
        if (!isServerId(current.id)) {
          // Not on the server yet: the collection sync creates it.
          const updated = loadDeals().map((item) => String(item.id) === linkedDealId ? { ...item, ...patch } : item);
          setDeals(updated);
          await saveDeals(updated);
          return;
        }
        // Patch the one deal and let the error reach the editor; the store
        // applies the server copy (or rolls back) and `deals` mirrors it.
        // PATCH only the fields changed in the detail view. Re-sending the
        // whole cached deal can include stale foreign-key ids (for example an
        // owner/customer that was removed), causing an unrelated summary edit
        // to fail with "Invalid pk ... object does not exist".
        return useCrmStore.getState().updateRecord('deals', current.id, patch);
      }} onDuplicate={(deal) => {
        const copy = buildDeal({ name: `${deal.name} (copy)`, client: deal.client, phone: deal.phone, price: deal.price, product: deal.product, products: deal.products, source: deal.source, assignedUser: deal.assignedUser, team: deal.team, description: deal.description, stage: 'Draft', createdAt: new Date().toISOString() }, `dl-${crypto.randomUUID()}`);
        const updated = [copy, ...loadDeals()];
        setDeals(updated);
        saveDeals(updated);
        setSearchParams({ deal: copy.id });
        showNotification('Deal duplicated as a new draft.');
      }} />;
      })() : <>
      <PageHeader
        title="Manage Deals"
        breadcrumb={[{ label: 'Dashboard', path: '/crm/dashboard' }, { label: 'CRM', path: '/crm/dashboard' }, { label: 'Deals' }]}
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

        <CrmKpiCard label="Total Value" value={stats.totalValue} symbol={tenantCurrencySymbol()} tone="emerald">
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
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 items-start pb-4 pt-1">
          {KANBAN_STAGES.map((st) => {
            const items = filteredDeals.filter((d) => {
              const stName = String(resolveDealStage(d) || '').trim().toLowerCase();
              return stName === String(st).trim().toLowerCase();
            });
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
                className={`w-full min-w-0 border rounded-2xl p-3.5 flex flex-col space-y-3 transition-all duration-200 shadow-2xs relative ${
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
                <div className="space-y-3 min-h-[180px]">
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
                      const productLabel = dealProductLabel(deal);
                      const productCount = dealProductCount(deal);
                      const quotationCount = dealQuotationCount(deal);

                      return (
                        <div
                          key={deal.id}
                          draggable={true}
                          onClick={(event) => {
                            if (!event.target.closest('a, button, .deal-action-menu-container')) handleOpenDealDetail(deal);
                          }}
                          onDragStart={(e) => {
                            e.dataTransfer.setData('text/plain', String(deal.id));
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

                                  {isLostStage(resolveDealStage(deal)) && isAdmin && (
                                    <button
                                      type="button"
                                      onClick={() => handleStageDrop(deal.id, reopenTargetStage)}
                                      className="w-full px-3.5 py-2 text-left text-xs font-semibold text-emerald-700 hover:bg-emerald-50 flex items-center gap-2.5 cursor-pointer"
                                    >
                                      <RotateCcw size={13} className="text-emerald-600" />
                                      <span>{deal.leadId ? 'Reopen Lead' : 'Reopen Deal'}</span>
                                    </button>
                                  )}

                                  {isLostStage(resolveDealStage(deal)) && !isAdmin ? (
                                    <p className="px-3.5 py-1.5 text-[11px] text-slate-400 border-t border-slate-100 mt-1">
                                      Only an admin can reopen a lost deal.
                                    </p>
                                  ) : (
                                  <>
                                  <div className="px-3.5 py-1 text-[11px] uppercase font-bold text-slate-400 border-t border-slate-100 mt-1">
                                    Move to
                                  </div>
                                  <div className="grid grid-cols-2 gap-1 px-2 pb-1">
                                    {KANBAN_STAGES.filter((s) => !isSameStage(s, resolveDealStage(deal)) && !(isWonStage(resolveDealStage(deal)) && isLostStage(s))).map((s) => (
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
                                    Documents
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => handleViewQuotation(deal)}
                                    className="w-full px-3.5 py-1.5 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                                  >
                                    <FileText size={12} className="text-blue-600" />
                                    <span>View Quotation{quotationCount ? ` (${quotationCount})` : ''}</span>
                                  </button>
                                  {hasPartiesProducts && (
                                    <button
                                      type="button"
                                      onClick={() => handleCreateErpQuotation(deal)}
                                      className="w-full px-3.5 py-1.5 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                                    >
                                      <FileText size={12} className="text-blue-600" />
                                      <span>Generate Quotation</span>
                                    </button>
                                  )}

                                  <div className="my-1 border-t border-slate-100" />

                                  {!isLostStage(resolveDealStage(deal)) && !isWonStage(resolveDealStage(deal)) && (
                                    <button
                                      type="button"
                                      onClick={() => handleStageDrop(deal.id, lostTargetStage)}
                                      className="w-full px-3.5 py-2 text-left text-xs font-semibold text-rose-600 hover:bg-rose-50 flex items-center gap-2.5 cursor-pointer"
                                    >
                                      <XCircle size={13} className="text-rose-500" />
                                      <span>Mark as Lost</span>
                                    </button>
                                  )}
                                  {isLostStage(resolveDealStage(deal)) && isAdmin && (
                                    <button
                                      type="button"
                                      onClick={() => handleStageDrop(deal.id, reopenTargetStage)}
                                      className="w-full px-3.5 py-2 text-left text-xs font-semibold text-emerald-700 hover:bg-emerald-50 flex items-center gap-2.5 cursor-pointer"
                                    >
                                      <RotateCcw size={13} className="text-emerald-600" />
                                      <span>{deal.leadId ? 'Reopen Lead' : 'Reopen Deal'}</span>
                                    </button>
                                  )}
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

                          {/* Products & quotations linked to the deal */}
                          {(productLabel || quotationCount > 0) && (
                            <div className="flex flex-wrap items-center gap-1">
                              {productLabel && (
                                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 bg-slate-50 border border-slate-200 px-2 py-0.5 rounded-md truncate max-w-full" title={(deal.productNames || []).join(', ') || productLabel}>
                                  <Package size={10} className="text-slate-400 flex-shrink-0" />
                                  <span className="truncate">{productLabel}</span>
                                  {productCount > 1 && <span className="text-slate-400">· {productCount}</span>}
                                </span>
                              )}
                              {quotationCount > 0 && (
                                <button
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); handleViewQuotation(deal); }}
                                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 bg-blue-50 border border-blue-200 rounded px-1.5 py-0.5 cursor-pointer"
                                  title="View latest quotation"
                                >
                                  <FileText size={10} className="text-blue-600" /> {quotationCount} {quotationCount === 1 ? 'Quotation' : 'Quotations'}
                                </button>
                              )}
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
                  <th className="py-3.5 px-4 text-right">Value ({tenantCurrencySymbol()})</th>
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
                    <td className="py-3.5 px-4 text-slate-600">
                      {dealProductLabel(deal) ? (
                        <span title={(deal.productNames || []).join(', ') || dealProductLabel(deal)}>{dealProductLabel(deal)}</span>
                      ) : <span className="text-slate-400">—</span>}
                      {dealQuotationCount(deal) > 0 && (
                        <span className="block text-[11px] text-blue-600">{dealQuotationCount(deal)} {dealQuotationCount(deal) === 1 ? 'quotation' : 'quotations'}</span>
                      )}
                    </td>
                    <td className="py-3.5 px-4">
                      <span
                        className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${
                          STAGE_STYLES[resolveDealStage(deal)]?.headerBadge || 'bg-slate-100 text-slate-600 border-slate-200'
                        }`}
                      >
                        {resolveDealStage(deal)}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-right font-bold text-slate-900">
                      {formatPriceINR(getEffectiveDealPrice(deal))}
                    </td>
                    <td className="py-3.5 px-4 text-slate-500">{deal.date}</td>
                    <td className="py-3.5 px-4 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        {dealQuotationCount(deal) > 0 && (
                          <button
                            type="button"
                            onClick={() => handleViewQuotation(deal)}
                            className="p-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 rounded-lg border border-blue-200 cursor-pointer"
                            title="View Quotation"
                            aria-label={`View quotation for ${deal.name}`}
                          >
                            <FileText size={13} />
                          </button>
                        )}
                        {hasPartiesProducts && (
                          <button
                            type="button"
                            onClick={() => handleCreateErpQuotation(deal)}
                            className="p-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 rounded-lg border border-blue-200 cursor-pointer"
                            title="Generate Quotation"
                            aria-label={`Generate quotation for ${deal.name}`}
                          >
                            <Edit2 size={13} />
                          </button>
                        )}
                        {!isLostStage(resolveDealStage(deal)) && !isWonStage(resolveDealStage(deal)) && (
                          <button
                            type="button"
                            onClick={() => handleStageDrop(deal.id, lostTargetStage)}
                            className="p-1.5 bg-rose-50 hover:bg-rose-100 text-rose-600 rounded-lg border border-rose-200 cursor-pointer"
                            title="Lost Deal (Mark as Lost)"
                            aria-label={`Mark deal ${deal.name} as lost`}
                          >
                            <XCircle size={13} />
                          </button>
                        )}
                        {isLostStage(resolveDealStage(deal)) && isAdmin && (
                          <button
                            type="button"
                            onClick={() => handleStageDrop(deal.id, reopenTargetStage)}
                            className="p-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 rounded-lg border border-emerald-200 cursor-pointer"
                            title={deal.leadId ? 'Reopen Lead' : 'Reopen Deal'}
                            aria-label={`Reopen deal ${deal.name}`}
                          >
                            <RotateCcw size={13} />
                          </button>
                        )}
                        <button
                          onClick={() => handleOpenDealDetail(deal)}
                          className="p-1.5 bg-slate-50 hover:bg-slate-100 text-slate-600 rounded-lg border border-slate-200 cursor-pointer"
                          title="View Deal"
                          aria-label={`View deal ${deal.name}`}
                        >
                          <Eye size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {filteredDeals.length > 0 && (
            <div className="border-t border-border-subtle px-3">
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
              <p className="mt-3 text-xs font-semibold text-purple-700">Fixed 4 Deal Stages: Draft → In Progress → Lost → Won (new lead starts in Draft, call or task moves to In Progress, converted moves to Won, lost moves to Lost).</p>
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
                  <label className="block font-semibold text-slate-700 mb-1">Price ({tenantCurrencySymbol()})</label>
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

      <WonDealProductModal
        open={Boolean(wonProductModalDeal)}
        deal={wonProductModalDeal}
        catalogItems={catalogItems}
        submitting={isWonProductSubmitting}
        onCancel={() => setWonProductModalDeal(null)}
        onSubmit={handleWonProductSubmit}
      />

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
