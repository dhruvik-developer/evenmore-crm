import React, { useState, useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { 
  Headphones, 
  Search, 
  RotateCcw, 
  CheckCircle2, 
  Clock, 
  AlertCircle, 
  Filter, 
  ExternalLink, 
  User, 
  Mail, 
  MessageSquare,
  Shield,
  Send,
  X,
  FileText,
  ChevronRight,
  HelpCircle,
  Calendar,
  Eye,
  Phone,
  Settings
} from 'lucide-react';
import { api } from '../../services/api';
import { useAppStore } from '../../stores/appStore';
import { formatDisplayDate, formatDisplayDateTime } from '../../utils/dateUtils';
import { useDialogA11y } from '../../hooks/useDialogA11y';
import { canOpenPath } from '../../utils/navAccess';
import Pagination from '../../components/ui/Pagination';

const DEFAULT_HELPDESK = {
  title: 'Help & Support',
  email: 'support@evenmore.io',
  phone: '+91 800 425 9000',
  hours: 'Mon–Sat, 9 AM – 7 PM IST',
  slaNote: 'Evenmore Cloud SLA',
  description: 'Support team online',
};

/** Local-calendar `YYYY-MM-DD` of a timestamp, or '' when it is missing/invalid. */
function localDay(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * The API answers in camelCase (`createdAt`, `raisedByName`, …) while this
 * screen was written against snake_case, so every date read `undefined` and
 * printed "Invalid Date" and every requester showed as "User" (BUG-090).
 * Accept either spelling.
 */
const normalizeTicket = (t) => (t ? {
  ...t,
  ticket_number: t.ticket_number ?? t.ticketNumber,
  page_url: t.page_url ?? t.pageUrl,
  created_at: t.created_at ?? t.createdAt,
  resolved_at: t.resolved_at ?? t.resolvedAt,
  raised_by_name: t.raised_by_name ?? t.raisedByName,
  raised_by_email: t.raised_by_email ?? t.raisedByEmail,
} : t);

/**
 * Resolve a stored ticket `page_url` to a same-app relative path
 * (`pathname + search + hash`) so links work even if the ticket was raised
 * on a different origin, port, or scheme (e.g. localhost vs ngrok vs prod).
 */
function getPageContextPath(pageUrl) {
  if (!pageUrl || typeof pageUrl !== 'string') return null;
  const trimmed = pageUrl.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/')) {
    return trimmed.startsWith('//') ? null : trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return `${parsed.pathname}${parsed.search}${parsed.hash}` || '/';
  } catch {
    return null;
  }
}

export default function SupportTicketsPage() {
  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  // Inclusive `YYYY-MM-DD` bounds on the ticket's created date (local day).
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(10);
  const [selectedTicket, setSelectedTicket] = useState(null);
  const [updating, setUpdating] = useState(false);
  const [editStatus, setEditStatus] = useState('Open');
  const [editResolution, setEditResolution] = useState('');
  const setToast = useAppStore((s) => s.setToast);
  const currentUser = useAppStore((s) => s.currentUser);
  const permissions = useAppStore((s) => s.permissions) || [];
  const planFeatures = useAppStore((s) => s.planFeatures);
  const canOpenSettings = canOpenPath('/administration/settings', permissions, currentUser, planFeatures);

  const [helpdesk, setHelpdesk] = useState(() => {
    try {
      const stored = localStorage.getItem('evenmore_it_helpdesk');
      if (stored) return { ...DEFAULT_HELPDESK, ...JSON.parse(stored) };
    } catch (e) {}
    return DEFAULT_HELPDESK;
  });

  const fetchTickets = async () => {
    setLoading(true);
    try {
      const res = await api.get('/support/tickets/');
      const list = Array.isArray(res) ? res : (res?.results || []);
      setTickets(list.map(normalizeTicket));
    } catch (err) {
      setToast?.(err?.message || 'Failed to load support tickets');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchTickets();
  }, []);

  useEffect(() => {
    const handleHelpdeskUpdate = () => {
      try {
        const stored = localStorage.getItem('evenmore_it_helpdesk');
        if (stored) setHelpdesk((prev) => ({ ...prev, ...JSON.parse(stored) }));
      } catch (e) {}
    };
    window.addEventListener('helpdesk_settings_updated', handleHelpdeskUpdate);
    window.addEventListener('storage', handleHelpdeskUpdate);
    api.get('/settings/helpdesk/')
      .then((data) => {
        if (data && typeof data === 'object') {
          const merged = { ...DEFAULT_HELPDESK, ...data };
          setHelpdesk(merged);
          try {
            localStorage.setItem('evenmore_it_helpdesk', JSON.stringify(merged));
          } catch (e) {}
        }
      })
      .catch(() => {});
    return () => {
      window.removeEventListener('helpdesk_settings_updated', handleHelpdeskUpdate);
      window.removeEventListener('storage', handleHelpdeskUpdate);
    };
  }, []);

  // Solved means the status says so -- a ticket is never "Solved" while its
  // status reads Open (BUG-061). Saving a resolution on an Open ticket marks it
  // Resolved on the server.
  const isTicketSolved = (t) => {
    if (!t) return false;
    const s = (t.status || '').toLowerCase();
    return s === 'resolved' || s === 'closed';
  };
  const ticketDialog = useDialogA11y(Boolean(selectedTicket), () => setSelectedTicket(null));

  const openResolveModal = (ticket) => {
    setSelectedTicket(ticket);
    const alreadySolved = isTicketSolved(ticket);
    setEditStatus(alreadySolved ? (ticket.status || 'Resolved') : 'Resolved');
    setEditResolution(ticket.resolution || '');
  };

  const handleUpdateTicket = async (e) => {
    e?.preventDefault();
    if (!selectedTicket || isTicketSolved(selectedTicket)) return;
    setUpdating(true);
    try {
      const updated = await api.patch(`/support/tickets/${selectedTicket.id}/`, {
        status: editStatus,
        resolution: editResolution.trim(),
      });
      setToast?.(`Ticket #${selectedTicket.ticket_number || selectedTicket.id.slice(0, 8)} updated.`);
      setTickets((prev) => prev.map((t) => (t.id === selectedTicket.id ? normalizeTicket({ ...t, ...updated }) : t)));
      setSelectedTicket(null);
    } catch (err) {
      setToast?.(err?.message || 'Failed to update ticket');
    } finally {
      setUpdating(false);
    }
  };

  // KPIs
  const kpis = useMemo(() => {
    const total = tickets.length;
    const open = tickets.filter((t) => (t.status || '').toLowerCase() === 'open').length;
    const inProgress = tickets.filter((t) => (t.status || '').toLowerCase() === 'in progress').length;
    const resolved = tickets.filter((t) => ['resolved', 'closed'].includes((t.status || '').toLowerCase())).length;
    return { total, open, inProgress, resolved };
  }, [tickets]);

  // Filtered tickets
  const filteredTickets = useMemo(() => {
    return tickets.filter((t) => {
      if (fromDate || toDate) {
        const day = localDay(t.created_at);
        if (!day) return false;
        // Single-date selection filters to that exact day; both bounds filter an inclusive range.
        const effectiveFrom = fromDate || toDate;
        const effectiveTo = toDate || fromDate;
        if (day < effectiveFrom || day > effectiveTo) return false;
      }
      const matchesStatus = statusFilter === 'ALL' || (t.status || '').toUpperCase() === statusFilter.toUpperCase();
      const term = searchTerm.toLowerCase().trim();
      if (!term) return matchesStatus;
      const matchSearch =
        (t.ticket_number && t.ticket_number.toLowerCase().includes(term)) ||
        (t.id && t.id.toLowerCase().includes(term)) ||
        (t.subject && t.subject.toLowerCase().includes(term)) ||
        (t.message && t.message.toLowerCase().includes(term)) ||
        (t.raised_by_name && t.raised_by_name.toLowerCase().includes(term)) ||
        (t.raised_by_email && t.raised_by_email.toLowerCase().includes(term));
      return matchesStatus && matchSearch;
    });
  }, [tickets, statusFilter, searchTerm, fromDate, toDate]);

  // Any filter change starts again from the first page.
  useEffect(() => {
    setPage(1);
  }, [searchTerm, statusFilter, fromDate, toDate]);

  const totalPages = Math.max(1, Math.ceil(filteredTickets.length / perPage));
  const safePage = Math.min(page, totalPages);
  const pagedTickets = useMemo(
    () => filteredTickets.slice((safePage - 1) * perPage, safePage * perPage),
    [filteredTickets, safePage, perPage],
  );
  const dateRangeInvalid = Boolean(fromDate && toDate && fromDate > toDate);

  const getStatusBadge = (status) => {
    const s = (status || 'Open').toLowerCase();
    if (s === 'open') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
          <Clock size={11} /> Open
        </span>
      );
    }
    if (s === 'in progress') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200">
          <RotateCcw size={11} className="animate-spin-slow" /> In Progress
        </span>
      );
    }
    if (s === 'resolved') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
          <CheckCircle2 size={11} /> Resolved
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-700 border border-slate-200">
        Closed
      </span>
    );
  };

  return (
    <div className="w-full flex-1 flex flex-col space-y-5 sm:space-y-6">
      {/* Breadcrumb Navigation */}
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Link to="/crm/dashboard" className="hover:text-blue-600 transition-colors">
          Dashboard
        </Link>
        <ChevronRight size={13} className="text-slate-400" />
        <span className="text-slate-600 font-medium">Administration</span>
        <ChevronRight size={13} className="text-slate-400" />
        <span className="text-slate-900 font-semibold">Support Tickets</span>
      </div>

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-border">
        <div className="flex items-start sm:items-center gap-3">
          <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-xl bg-blue-600/10 border border-blue-500/20 text-blue-600 flex items-center justify-center shrink-0 shadow-2xs">
            <Headphones size={22} className="sm:w-6 sm:h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight">
                {helpdesk.title ? `${helpdesk.title} — Support Tickets` : 'Helpdesk & Support Tickets'}
              </h1>
              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                {tickets.length} {tickets.length === 1 ? 'ticket' : 'tickets'}
              </span>
            </div>
            <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
              {helpdesk.description || 'Review and resolve questions, issues, and support tickets submitted by team members across the organization.'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 self-start sm:self-auto shrink-0">
          {canOpenSettings && (
            <Link
              to="/administration/settings"
              className="px-3 py-2 text-xs font-semibold rounded-lg border border-border bg-white hover:bg-slate-50 text-slate-700 flex items-center gap-1.5 transition shadow-2xs"
            >
              <Settings size={14} />
              <span>Desk Settings</span>
            </Link>
          )}
          <button
            onClick={fetchTickets}
            disabled={loading}
            className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-border bg-white hover:bg-slate-50 text-slate-700 flex items-center gap-1.5 transition cursor-pointer shadow-2xs hover:shadow-xs disabled:opacity-50 active:scale-[0.98]"
          >
            <RotateCcw size={14} className={loading ? 'animate-spin text-blue-600' : ''} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Configured Support Desk Details */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl border border-border bg-slate-50/80 text-xs">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
          {helpdesk.email && (
            <a
              href={`mailto:${helpdesk.email}`}
              className="inline-flex items-center gap-1.5 text-slate-700 hover:text-blue-600 font-medium transition-colors"
            >
              <Mail size={13} className="text-blue-600 shrink-0" />
              <span>{helpdesk.email}</span>
            </a>
          )}
          {helpdesk.phone && (
            <a
              href={`tel:${String(helpdesk.phone).replace(/\s+/g, '')}`}
              className="inline-flex items-center gap-1.5 text-slate-700 hover:text-blue-600 font-medium transition-colors"
            >
              <Phone size={13} className="text-emerald-600 shrink-0" />
              <span>{helpdesk.phone}</span>
            </a>
          )}
          {helpdesk.hours && (
            <span className="inline-flex items-center gap-1.5 text-slate-600">
              <Clock size={13} className="text-slate-400 shrink-0" />
              <span>{helpdesk.hours}</span>
            </span>
          )}
        </div>
        {helpdesk.slaNote && (
          <span className="text-[11px] font-semibold text-blue-700 bg-blue-50 border border-blue-200 px-2.5 py-0.5 rounded-full">
            {helpdesk.slaNote}
          </span>
        )}
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="p-3.5 sm:p-4 rounded-xl border border-border bg-white shadow-2xs hover:shadow-xs transition">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">Total Tickets</span>
            <div className="w-7 h-7 rounded-lg bg-slate-100 flex items-center justify-center text-slate-500">
              <FileText size={15} />
            </div>
          </div>
          <p className="text-xl sm:text-2xl font-bold text-slate-900 mt-2">{kpis.total}</p>
        </div>
        <div className="p-3.5 sm:p-4 rounded-xl border border-amber-200/80 bg-amber-50/40 shadow-2xs hover:shadow-xs transition">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-amber-800">Open Tickets</span>
            <div className="w-7 h-7 rounded-lg bg-amber-100/80 flex items-center justify-center text-amber-600">
              <Clock size={15} />
            </div>
          </div>
          <p className="text-xl sm:text-2xl font-bold text-amber-900 mt-2">{kpis.open}</p>
        </div>
        <div className="p-3.5 sm:p-4 rounded-xl border border-blue-200/80 bg-blue-50/40 shadow-2xs hover:shadow-xs transition">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-blue-800">In Progress</span>
            <div className="w-7 h-7 rounded-lg bg-blue-100/80 flex items-center justify-center text-blue-600">
              <RotateCcw size={15} />
            </div>
          </div>
          <p className="text-xl sm:text-2xl font-bold text-blue-900 mt-2">{kpis.inProgress}</p>
        </div>
        <div className="p-3.5 sm:p-4 rounded-xl border border-emerald-200/80 bg-emerald-50/40 shadow-2xs hover:shadow-xs transition">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-emerald-800">Resolved / Closed</span>
            <div className="w-7 h-7 rounded-lg bg-emerald-100/80 flex items-center justify-center text-emerald-600">
              <CheckCircle2 size={15} />
            </div>
          </div>
          <p className="text-xl sm:text-2xl font-bold text-emerald-900 mt-2">{kpis.resolved}</p>
        </div>
      </div>

      {/* Search & Filters */}
      <div className="flex flex-col md:flex-row md:flex-wrap items-stretch md:items-center gap-3 bg-white p-2.5 sm:p-3 rounded-xl border border-border shadow-2xs">
        <div className="relative flex-1 min-w-[220px]">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search tickets…"
            aria-label="Search tickets by ID, subject, requester or message"
            title="Search by ticket ID, subject, requester or message"
            className="w-full pl-9 pr-8 py-2 text-xs rounded-lg border border-border bg-slate-50/60 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500 transition"
          />
          {searchTerm && (
            <button
              onClick={() => setSearchTerm('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-0.5 cursor-pointer"
              title="Clear search"
              aria-label="Clear search"
            >
              <X size={14} />
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 min-w-0 max-w-full">
          <span className="text-xs text-muted-foreground mr-1 flex items-center gap-1 shrink-0">
            <Filter size={12} /> Status:
          </span>
          {['ALL', 'Open', 'In Progress', 'Resolved', 'Closed'].map((label) => (
            <button
              key={label}
              onClick={() => setStatusFilter(label)}
              className={`px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer whitespace-nowrap flex items-center gap-1.5 shrink-0 ${
                statusFilter.toUpperCase() === label.toUpperCase()
                  ? 'bg-blue-600 text-white shadow-2xs font-semibold'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200/80 hover:text-slate-800'
              }`}
            >
              <span>{label}</span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 shrink-0" role="group" aria-label="Filter by created date">
          <span className="text-xs text-muted-foreground flex items-center gap-1">
            <Calendar size={12} /> Date:
          </span>
          <input
            type="date"
            value={fromDate}
            max={toDate || undefined}
            onChange={(e) => setFromDate(e.target.value)}
            aria-label="From date"
            title="From date"
            className="h-8 px-2 text-xs rounded-lg border border-border bg-slate-50/60 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500"
          />
          <span className="text-xs text-muted-foreground">to</span>
          <input
            type="date"
            value={toDate}
            min={fromDate || undefined}
            onChange={(e) => setToDate(e.target.value)}
            aria-label="To date"
            title="To date"
            className="h-8 px-2 text-xs rounded-lg border border-border bg-slate-50/60 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500"
          />
          {(fromDate || toDate) && (
            <button
              type="button"
              onClick={() => { setFromDate(''); setToDate(''); }}
              className="h-8 px-2 inline-flex items-center gap-1 text-xs font-medium rounded-lg text-slate-500 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              title="Clear date filter"
            >
              <X size={13} /> Clear
            </button>
          )}
          {dateRangeInvalid && <span role="alert" className="text-[11px] text-rose-600">From date is after To date.</span>}
        </div>
      </div>

      {/* Tickets List / Table Container */}
      <div className="bg-white rounded-xl border border-border overflow-hidden shadow-2xs flex-1 flex flex-col min-h-[380px] sm:min-h-[440px]">
        {loading ? (
          <div className="flex-1 flex flex-col items-center justify-center p-12 text-center text-muted-foreground text-xs space-y-3">
            <RotateCcw size={28} className="animate-spin text-blue-600" />
            <p className="font-medium text-slate-700">Loading support tickets...</p>
            <p className="text-[11px] text-slate-400">Fetching latest ticket records from server</p>
          </div>
        ) : filteredTickets.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 sm:p-12 text-center text-muted-foreground space-y-3">
            <div className="w-14 h-14 rounded-full bg-slate-100 flex items-center justify-center text-slate-400 mx-auto">
              <Headphones size={28} />
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-800">No support tickets found</p>
              <p className="text-xs text-slate-500 max-w-sm mt-1 leading-relaxed">
                {searchTerm || statusFilter !== 'ALL'
                  ? 'Try adjusting your search query or switching to another status filter.'
                  : 'Tickets submitted by team members from the Help & Support desk will appear here.'}
              </p>
            </div>
            {(searchTerm || statusFilter !== 'ALL') && (
              <button
                onClick={() => {
                  setSearchTerm('');
                  setStatusFilter('ALL');
                }}
                className="mt-1 px-3 py-1.5 text-xs font-semibold text-blue-600 hover:text-blue-700 bg-blue-50 hover:bg-blue-100/80 rounded-lg transition cursor-pointer"
              >
                Reset Filters
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Desktop Table View (>= 768px) */}
            <div className="hidden md:block overflow-x-auto flex-1">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50/80 border-b border-border text-slate-600 font-semibold uppercase tracking-wider text-[11px]">
                  <tr>
                    <th className="py-3 px-4 w-32">Ticket</th>
                    <th className="py-3 px-4 min-w-[200px]">Subject &amp; Issue</th>
                    <th className="py-3 px-4 w-48">Raised By</th>
                    <th className="py-3 px-4 w-44">Page Context</th>
                    <th className="py-3 px-4 w-32">Status</th>
                    <th className="py-3 px-4 w-36">Filed On</th>
                    <th className="py-3 px-4 text-right w-36">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {pagedTickets.map((ticket) => (
                    <tr key={ticket.id} className="hover:bg-slate-50/70 transition">
                      <td className="py-3.5 px-4 font-mono font-bold text-blue-600 whitespace-nowrap">
                        #{ticket.ticket_number || `SPT-${ticket.id.slice(0, 8).toUpperCase()}`}
                      </td>
                      <td className="py-3.5 px-4">
                        <p className="font-semibold text-slate-900 truncate max-w-md" title={ticket.subject}>
                          {ticket.subject}
                        </p>
                        <p className="text-[11px] text-muted-foreground truncate max-w-md mt-0.5" title={ticket.message}>
                          {ticket.message}
                        </p>
                        {ticket.resolution && (ticket.status || '').toLowerCase() !== 'open' && (
                          <div className="mt-1.5 p-1.5 bg-emerald-50 border border-emerald-200 rounded text-[11px] text-emerald-800 flex items-start gap-1">
                            <span className="font-semibold shrink-0">Resolution:</span>
                            <span className="truncate">{ticket.resolution}</span>
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        <p className="font-medium text-slate-800 flex items-center gap-1.5">
                          <User size={13} className="text-slate-400 shrink-0" />
                          <span className="truncate">{ticket.raised_by_name || 'System User'}</span>
                        </p>
                        {ticket.raised_by_email && (
                          <p className="text-[11px] text-muted-foreground flex items-center gap-1.5 mt-0.5">
                            <Mail size={12} className="text-slate-400 shrink-0" />
                            <span className="truncate">{ticket.raised_by_email}</span>
                          </p>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        {(() => {
                          const contextPath = getPageContextPath(ticket.page_url);
                          if (!contextPath) return <span className="text-slate-400">—</span>;
                          return (
                            <a
                              href={contextPath}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-slate-600 hover:text-blue-600 truncate max-w-[180px]"
                              title={contextPath}
                            >
                              <ExternalLink size={12} className="shrink-0 text-slate-400" />
                              <span className="truncate">{contextPath}</span>
                            </a>
                          );
                        })()}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        {getStatusBadge(ticket.status)}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap text-muted-foreground">
                        {formatDisplayDateTime(ticket.created_at)}
                      </td>
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        {/* The status column says whether it is solved; this column
                            only holds actions (BUG-061). */}
                        {isTicketSolved(ticket) ? (
                          <button
                            type="button"
                            onClick={() => openResolveModal(ticket)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 transition cursor-pointer"
                            title="View ticket details"
                          >
                            <Eye size={13} />
                            <span>View</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => openResolveModal(ticket)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition cursor-pointer active:scale-[0.98]"
                          >
                            <CheckCircle2 size={13} />
                            <span>Mark Solved</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Card View (< 768px) */}
            <div className="block md:hidden divide-y divide-border">
              {pagedTickets.map((ticket) => (
                <div key={ticket.id} className="p-4 space-y-3 hover:bg-slate-50/50 transition">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-xs text-blue-600">
                      #{ticket.ticket_number || `SPT-${ticket.id.slice(0, 8).toUpperCase()}`}
                    </span>
                    {getStatusBadge(ticket.status)}
                  </div>
                  <div>
                    <h3 className="text-xs font-bold text-slate-900 leading-snug">
                      {ticket.subject}
                    </h3>
                    <p className="text-xs text-slate-600 mt-1 line-clamp-2">
                      {ticket.message}
                    </p>
                  </div>
                  {ticket.resolution && (
                    <div className="p-2 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800">
                      <span className="font-bold">Resolution: </span>
                      {ticket.resolution}
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground pt-1 border-t border-slate-100">
                    <div className="flex items-center gap-1 truncate">
                      <User size={12} className="text-slate-400 shrink-0" />
                      <span className="truncate">{ticket.raised_by_name || 'User'}</span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0 text-slate-400">
                      <Calendar size={12} />
                      <span>
                        {formatDisplayDate(ticket.created_at)}
                      </span>
                    </div>
                  </div>
                  <div className="pt-1">
                    {isTicketSolved(ticket) ? (
                      <button
                        type="button"
                        onClick={() => openResolveModal(ticket)}
                        className="w-full py-2 text-xs font-medium text-slate-600 hover:text-slate-900 bg-slate-100 rounded-lg transition cursor-pointer flex items-center justify-center gap-1"
                      >
                        <Eye size={12} />
                        <span>View</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => openResolveModal(ticket)}
                        className="w-full py-2 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition cursor-pointer flex items-center justify-center gap-1.5"
                      >
                        <CheckCircle2 size={13} />
                        <span>Mark Solved</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <div className="border-t border-border-subtle px-3">
              <Pagination
                total={filteredTickets.length}
                page={safePage}
                pageSize={perPage}
                pageSizeOptions={[10, 20, 50, 100]}
                onPageSizeChange={(size) => { setPerPage(size); setPage(1); }}
                onChange={setPage}
              />
            </div>
          </>
        )}
      </div>

      {/* Review / Resolve Modal */}
      {selectedTicket && (() => {
        const isViewOnly = isTicketSolved(selectedTicket);
        return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-3 sm:p-4">
          <div {...ticketDialog.dialogProps} className="bg-white rounded-2xl border border-border shadow-2xl max-w-lg w-full max-h-[92vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            {/* Modal Header */}
            <div className="flex items-center justify-between p-4 border-b border-border bg-slate-50 shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-blue-100 text-blue-700 flex items-center justify-center font-bold shrink-0">
                  <Headphones size={16} />
                </div>
                <div>
                  <h3 id={ticketDialog.titleId} className="text-sm font-bold text-slate-900">
                    Ticket #{selectedTicket.ticket_number || selectedTicket.id.slice(0, 8).toUpperCase()}
                  </h3>
                  <p className="text-[11px] text-muted-foreground">
                    Filed by {selectedTicket.raised_by_name || 'User'}
                    {selectedTicket.raised_by_email && (
                      <>
                        {' '}(
                        <a
                          href={`mailto:${selectedTicket.raised_by_email}?subject=${encodeURIComponent(`Re: [${selectedTicket.ticket_number || selectedTicket.id.slice(0, 8).toUpperCase()}] ${selectedTicket.subject || ''}`)}`}
                          className="text-blue-600 hover:underline"
                        >
                          {selectedTicket.raised_by_email}
                        </a>
                        )
                      </>
                    )}{' '}
                    on {formatDisplayDateTime(selectedTicket.created_at, 'an unknown date')}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTicket(null)}
                aria-label="Close"
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            {/* Modal Body */}
            <form onSubmit={handleUpdateTicket} className="flex-1 flex flex-col overflow-hidden">
              <div className="p-4 sm:p-5 space-y-4 overflow-y-auto flex-1">
                <div>
                  <label className="text-xs font-bold text-slate-700 block mb-1">Issue Subject</label>
                  <div className="p-2.5 rounded-lg bg-slate-50 border border-border text-xs text-slate-900 font-medium">
                    {selectedTicket.subject}
                  </div>
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-700 block mb-1">Requester's Message</label>
                  <div className="p-2.5 rounded-lg bg-slate-50 border border-border text-xs text-slate-800 whitespace-pre-wrap max-h-36 overflow-y-auto leading-relaxed">
                    {selectedTicket.message}
                  </div>
                </div>

                <div className="pt-2 border-t border-border">
                  <label className="text-xs font-bold text-slate-700 block mb-1">
                    {isViewOnly ? 'Status' : 'Update Status'}
                  </label>
                  {isViewOnly ? (
                    <div className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-slate-50 border border-border">
                      {getStatusBadge(selectedTicket.status)}
                      {selectedTicket.resolved_at && (
                        <span className="text-[11px] text-muted-foreground">
                          Resolved on {formatDisplayDateTime(selectedTicket.resolved_at)}
                        </span>
                      )}
                    </div>
                  ) : (
                    <select
                      value={editStatus}
                      onChange={(e) => setEditStatus(e.target.value)}
                      className="w-full text-xs p-2 rounded-lg border border-border bg-white focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500"
                    >
                      <option value="Open">Open</option>
                      <option value="In Progress">In Progress</option>
                      <option value="Resolved">Resolved</option>
                      <option value="Closed">Closed</option>
                    </select>
                  )}
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-700 block mb-1">
                    Resolution Notes / Answer to User
                  </label>
                  {isViewOnly ? (
                    <div className="p-2.5 rounded-lg bg-slate-50 border border-border text-xs text-slate-800 whitespace-pre-wrap max-h-36 overflow-y-auto leading-relaxed">
                      {selectedTicket.resolution || 'No resolution notes provided.'}
                    </div>
                  ) : (
                    <textarea
                      rows={3}
                      value={editResolution}
                      onChange={(e) => setEditResolution(e.target.value)}
                      placeholder="Provide resolution details or actions taken to help the requester..."
                      className="w-full text-xs p-2.5 rounded-lg border border-border bg-white focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500 resize-none"
                    />
                  )}
                </div>
              </div>

              {/* Modal Footer */}
              <div className="p-3.5 sm:p-4 border-t border-border bg-slate-50/70 shrink-0 flex items-center justify-end gap-2">
                {isViewOnly ? (
                  <button
                    type="button"
                    onClick={() => setSelectedTicket(null)}
                    className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-slate-800 hover:bg-slate-900 text-white transition cursor-pointer"
                  >
                    Close
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => setSelectedTicket(null)}
                      className="px-3.5 py-1.5 text-xs font-medium rounded-lg text-slate-600 hover:bg-slate-200/60 transition cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={updating}
                      className="px-4 py-1.5 text-xs font-bold rounded-lg bg-blue-600 hover:bg-blue-700 text-white flex items-center gap-1.5 transition cursor-pointer shadow-2xs disabled:opacity-50"
                    >
                      {updating ? <RotateCcw size={13} className="animate-spin" /> : <Send size={13} />}
                      <span>Save Updates</span>
                    </button>
                  </>
                )}
              </div>
            </form>
          </div>
        </div>
        );
      })()}
    </div>
  );
}
