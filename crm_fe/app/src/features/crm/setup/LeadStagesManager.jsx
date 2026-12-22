import CrmKpiCard from '../common/CrmKpiCard';
import { useEffect, useMemo, useState } from 'react';
import {
  Users,
  Plus,
  Search,
  Pencil,
  Copy,
  Trash2,
  GripVertical,
  X,
  Info,
  User,
  FileText,
  FileCheck,
  Clock,
  CheckCircle2,
  MessageSquare,
  Trophy,
  XCircle,
  ShieldCheck,
  GitBranch,
} from 'lucide-react';
import { useCrmStore } from '../../../stores/crmStore';
import { isServerId } from '../../../services/resourceSync';

/**
 * Write a reordered / edited pipeline back. Rows the server has not seen are
 * created, changed rows are patched and removed rows are deleted, so a drag or
 * a rename is saved without the screen having to know about HTTP.
 */
function syncStages(key, next, previous) {
  const store = useCrmStore.getState();
  const before = new Map(previous.map((row) => [String(row.id), row]));
  const after = new Set(next.map((row) => String(row.id)));

  next.forEach((row, index) => {
    const withOrder = { ...row, order: index + 1 };
    const existing = before.get(String(row.id));
    if (!existing) {
      store.createRecord(key, withOrder).catch(warn);
    } else if (isServerId(row.id) && JSON.stringify({ ...existing, order: index + 1 }) !== JSON.stringify(withOrder)) {
      store.updateRecord(key, row.id, withOrder).catch(warn);
    }
  });

  previous.forEach((row) => {
    if (!after.has(String(row.id)) && isServerId(row.id)) {
      store.deleteRecord(key, row.id).catch(warn);
    }
  });
}

function warn(err) {
  console.warn('[CRM] stage not saved:', err?.message || err);
}

const BANNER_KEY = 'evenmore-crm-stages-banner-v1';

const DEAL_STAGE_OPTIONS = ['Draft', 'In Progress', 'Lost', 'Won'];

const DEAL_STAGE_BADGE = {
  Draft: 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-500/15 dark:text-blue-300 dark:border-blue-500/30',
  'In Progress': 'bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-500/15 dark:text-purple-300 dark:border-purple-500/30',
  Lost: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30',
  Won: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30',
};

const DEAL_STAGE_ICON_CLASS = {
  Draft: 'bg-blue-50 text-blue-600 border border-blue-200/70 dark:bg-blue-500/15 dark:text-blue-300 dark:border-blue-500/30',
  'In Progress': 'bg-purple-50 text-purple-600 border border-purple-200/70 dark:bg-purple-500/15 dark:text-purple-300 dark:border-purple-500/30',
  Lost: 'bg-rose-50 text-rose-600 border border-rose-200/70 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30',
  Won: 'bg-emerald-50 text-emerald-600 border border-emerald-200/70 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30',
};

function inferDealStage(stage) {
  const configured = String(stage?.dealStage || stage?.deal_stage || '').trim();
  if (DEAL_STAGE_OPTIONS.includes(configured)) return configured;
  if (stage?.isWon || stage?.is_won) return 'Won';
  if (stage?.isLost || stage?.is_lost) return 'Lost';
  const name = String(stage?.name || '').trim().toLowerCase();
  if (name === 'won' || name === 'closed won') return 'Won';
  if (name === 'lost' || name === 'closed lost' || name === 'deal lost') return 'Lost';
  if (!name || name === 'draft' || name === 'new lead' || name === 'new') return 'Draft';
  return 'In Progress';
}

function LeadStageIcon({ icon, dealStage }) {
  const size = 14;
  const cls = `w-6 h-6 rounded-md flex items-center justify-center shrink-0 ${DEAL_STAGE_ICON_CLASS[dealStage] || 'bg-soft text-text-secondary border border-border'}`;
  if (icon === 'file') return <span className={cls}><FileText size={size} /></span>;
  if (icon === 'filecheck') return <span className={cls}><FileCheck size={size} /></span>;
  if (icon === 'clock') return <span className={cls}><Clock size={size} /></span>;
  if (icon === 'check') return <span className={cls}><CheckCircle2 size={size} /></span>;
  if (icon === 'chat') return <span className={cls}><MessageSquare size={size} /></span>;
  if (icon === 'trophy') return <span className={cls}><Trophy size={size} /></span>;
  if (icon === 'lost') return <span className={cls}><XCircle size={size} /></span>;
  if (icon === 'future') return <span className={cls}><Clock size={size} /></span>;
  return <span className={cls}><User size={size} /></span>;
}

function StatusPill({ status, onToggle }) {
  const active = status === 'Active';
  return (
    <button
      type="button"
      onClick={onToggle}
      title="Click to toggle status"
      className={active
        ? 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30 cursor-pointer'
        : 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-500 border border-slate-200 dark:bg-slate-500/15 dark:text-slate-300 dark:border-slate-500/30 cursor-pointer'}
    >
      <span className={active ? 'w-1.5 h-1.5 rounded-full bg-emerald-500 dark:bg-emerald-400' : 'w-1.5 h-1.5 rounded-full bg-slate-400'} />
      {status}
    </button>
  );
}

/**
 * Reusable Lead Stages CRUD + drag-and-drop reordering panel, backed by
 * `useCrmStore` (`/crm/stages/`).
 */
export default function LeadStagesManager() {
  const storeLeadStages = useCrmStore((s) => s.stages);
  const [leadStages, setLeadStages] = useState([]);

  useEffect(() => { setLeadStages(storeLeadStages); }, [storeLeadStages]);
  const [leadQuery, setLeadQuery] = useState('');
  const [leadFilter, setLeadFilter] = useState('All');
  const [showBanner, setShowBanner] = useState(() => {
    try {
      if (typeof localStorage === 'undefined') return true;
      return localStorage.getItem(BANNER_KEY) !== 'hidden';
    } catch {
      return true;
    }
  });
  const [leadModal, setLeadModal] = useState(null);
  const [deleteModal, setDeleteModal] = useState(null);
  const [showDifferenceModal, setShowDifferenceModal] = useState(false);
  const [dragLead, setDragLead] = useState(null);

  function commitLeadStages(update) {
    const next = typeof update === 'function' ? update(leadStages) : update;
    setLeadStages(next);
    syncStages('stages', next, storeLeadStages);
  }

  const leadActive = useMemo(() => leadStages.filter((s) => s.status === 'Active').length, [leadStages]);
  const leadInactive = leadStages.length - leadActive;

  const visibleLeads = useMemo(() => {
    return leadStages.filter((s) => {
      if (leadFilter !== 'All' && s.status !== leadFilter) return false;
      if (leadQuery && !String(s.name ?? '').toLowerCase().includes(leadQuery.toLowerCase())) return false;
      return true;
    });
  }, [leadStages, leadQuery, leadFilter]);

  function hideBanner() {
    setShowBanner(false);
    try {
      localStorage.setItem(BANNER_KEY, 'hidden');
    } catch {
      return;
    }
  }

  function openAddLead() {
    setLeadModal({ id: null, name: '', status: 'Active', dealStage: 'In Progress' });
  }

  function openEditLead(stage) {
    setLeadModal({ id: stage.id, name: stage.name, status: stage.status, dealStage: inferDealStage(stage) });
  }

  function saveLeadModal() {
    const name = leadModal.name.trim();
    if (!name) {
      setLeadModal({ ...leadModal, error: 'Stage Name is required.' });
      return;
    }
    if (leadStages.some((s) => s.id !== leadModal.id && String(s.name || '').trim().toLowerCase() === name.toLowerCase())) {
      setLeadModal({ ...leadModal, error: `A stage named "${name}" already exists.` });
      return;
    }
    const dealStage = DEAL_STAGE_OPTIONS.includes(leadModal.dealStage) ? leadModal.dealStage : 'In Progress';
    const isWon = dealStage === 'Won';
    const isLost = dealStage === 'Lost';
    if (leadModal.id) {
      const isActive = leadModal.status !== 'Inactive';
      commitLeadStages((prev) => prev.map((s) => (
        s.id === leadModal.id
          ? { ...s, name, status: leadModal.status, isActive, dealStage, deal_stage: dealStage, isWon, isLost }
          : s
      )));
    } else {
      const item = { id: `ld-${Date.now()}`, name, status: leadModal.status, isActive: leadModal.status !== 'Inactive', dealStage, deal_stage: dealStage, isWon, isLost, count: 0, icon: 'user', bg: '#e8f1ff', fg: '#2563eb' };
      commitLeadStages((prev) => [...prev, item]);
    }
    setLeadModal(null);
  }

  function duplicateLead(id) {
    const found = leadStages.find((s) => s.id === id);
    if (!found) return;
    commitLeadStages((prev) => [...prev, { ...found, id: `ld-${Date.now()}`, name: `${found.name} Copy`, count: 0 }]);
  }

  function confirmDelete() {
    if (!deleteModal) return;
    if (deleteModal.type === 'lead') commitLeadStages((prev) => prev.filter((s) => s.id !== deleteModal.id));
    setDeleteModal(null);
  }

  function toggleLeadStatus(id) {
    commitLeadStages((prev) => prev.map((s) => {
      if (s.id !== id) return s;
      const nextStatus = s.status === 'Active' ? 'Inactive' : 'Active';
      return { ...s, status: nextStatus, isActive: nextStatus === 'Active' };
    }));
  }

  function dropLead(targetIndex) {
    if (dragLead === null) return;
    commitLeadStages((prev) => {
      const order = visibleLeads.map((s) => s.id);
      const fromId = order[dragLead];
      const toId = order[targetIndex];
      if (!fromId || !toId || fromId === toId) return prev;
      const fromIdx = prev.findIndex((s) => s.id === fromId);
      const toIdx = prev.findIndex((s) => s.id === toId);
      const next = [...prev];
      const moved = next.splice(fromIdx, 1)[0];
      next.splice(toIdx, 0, moved);
      return next;
    });
    setDragLead(null);
  }

  return (
    <div className="space-y-4">
      {showBanner && (
        <div className="bg-blue-50/60 border border-blue-100 dark:bg-blue-500/10 dark:border-blue-500/20 rounded-xl px-4 py-3 flex items-start gap-3">
          <span className="w-7 h-7 rounded-full bg-blue-100/70 border border-blue-200/70 text-blue-600 dark:bg-blue-500/20 dark:border-blue-500/30 dark:text-blue-300 flex items-center justify-center shrink-0 mt-0.5">
            <Info size={15} />
          </span>
          <div className="flex-1 min-w-0">
            <p className="text-[13px] font-bold text-text">Automatic Deal Stage Flow</p>
            <p className="text-xs text-text-secondary mt-0.5 leading-relaxed">
              The Deals page is fixed to 4 stages: <strong className="text-text">Draft</strong> → <strong className="text-text">In Progress</strong> → <strong className="text-text">Lost</strong> → <strong className="text-text">Won</strong>. New leads start in <strong className="text-text">Draft</strong>, move to <strong className="text-text">In Progress</strong> after any call or task is completed, move to <strong className="text-text">Won</strong> when converted, and move to <strong className="text-text">Lost</strong> when marked lost. You can also map each lead stage below to a deal stage.
            </p>
            <button type="button" onClick={() => setShowDifferenceModal(true)} className="text-xs font-semibold text-blue-600 dark:text-blue-400 mt-1 hover:underline cursor-pointer">Learn More</button>
          </div>
          <button type="button" onClick={hideBanner} className="text-muted hover:text-text p-1 cursor-pointer" aria-label="Dismiss">
            <X size={15} />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 items-start">
        <div id="lead-panel" className="bg-card rounded-xl border border-border shadow-xs overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-10 h-10 rounded-lg bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-300 flex items-center justify-center shrink-0">
                <Users size={20} />
              </span>
              <div className="min-w-0">
                <h3 className="font-bold text-[15px] text-text leading-tight">Lead Stages</h3>
                <p className="text-xs text-muted">Manage stages for your lead follow-up process.</p>
              </div>
            </div>
            <button type="button" onClick={openAddLead} className="h-9 px-4 rounded-xl bg-primary hover:bg-primary-dark text-white text-xs font-semibold flex items-center gap-1.5 shrink-0 shadow-2xs active:scale-[0.99] cursor-pointer">
              <Plus size={14} /> Add Lead Stage
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 sm:gap-3 px-4">
            <CrmKpiCard label="Total Stages" value={leadStages.length} icon={Users} tone="blue" />
            <CrmKpiCard label="Active" value={leadActive} icon={ShieldCheck} tone="emerald" />
            <CrmKpiCard label="Inactive" value={leadInactive} icon={GitBranch} tone="rose" />
          </div>

          <div className="flex flex-col sm:flex-row gap-2 px-4 mt-3">
            <div className="relative flex-1 min-w-0">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input value={leadQuery} onChange={(e) => setLeadQuery(e.target.value)} placeholder="Search lead stages..." aria-label="Search lead stages" className="w-full h-9 bg-card text-text border border-border rounded-lg pl-8 pr-3 text-xs outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100" />
            </div>
            <select aria-label="Filter by status" value={leadFilter} onChange={(e) => setLeadFilter(e.target.value)} className="h-9 w-full sm:w-auto border border-border rounded-lg px-2.5 text-xs font-medium text-text outline-none bg-card">
              <option value="All">All Status</option>
              <option value="Active">Active</option>
              <option value="Inactive">Inactive</option>
            </select>
          </div>

          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-xs min-w-[520px]">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wider text-text-secondary bg-table-head border-y border-border whitespace-nowrap">
                  <th className="py-2.5 pl-4 pr-1 font-semibold w-10"><span className="sr-only">Reorder</span></th>
                  <th className="py-2.5 px-2 font-semibold w-8">#</th>
                  <th className="py-2.5 px-2 font-semibold">Stage Name</th>
                  <th className="py-2.5 px-2 font-semibold">Deal Stage</th>
                  <th className="py-2.5 px-2 font-semibold">Status</th>
                  <th className="py-2.5 px-2 font-semibold text-right">Leads</th>
                  <th className="py-2.5 px-2 pr-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {visibleLeads.map((s, idx) => {
                  const ds = inferDealStage(s);
                  return (
                  <tr
                    key={s.id}
                    draggable
                    onDragStart={() => setDragLead(idx)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => dropLead(idx)}
                    className="border-b border-border-subtle hover:bg-soft/50 transition-colors"
                  >
                    <td className="pl-4 pr-1 py-2.5 text-muted cursor-grab"><GripVertical size={15} /></td>
                    <td className="px-2 py-2.5 text-muted font-medium">{leadStages.findIndex((x) => x.id === s.id) + 1}</td>
                    <td className="px-2 py-2.5">
                      <span className="flex items-center gap-2 font-semibold text-text whitespace-nowrap">
                        <LeadStageIcon icon={s.icon} dealStage={ds} />
                        {s.name}
                      </span>
                    </td>
                    <td className="px-2 py-2.5">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border whitespace-nowrap ${DEAL_STAGE_BADGE[ds] || 'bg-soft text-text-secondary border-border'}`}>
                        {ds}
                      </span>
                    </td>
                    <td className="px-2 py-2.5"><StatusPill status={s.status} onToggle={() => toggleLeadStatus(s.id)} /></td>
                    <td className="px-2 py-2.5 text-text-secondary font-medium text-right tabular-nums">{s.count}</td>
                    <td className="px-2 pr-4 py-2.5">
                      <span className="flex items-center justify-end gap-1">
                        <button type="button" onClick={() => openEditLead(s)} className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 hover:bg-blue-100 dark:bg-blue-500/15 dark:text-blue-300 dark:hover:bg-blue-500/25 flex items-center justify-center cursor-pointer" title="Edit" aria-label={`Edit ${s.name}`}><Pencil size={13} /></button>
                        <button type="button" onClick={() => duplicateLead(s.id)} className="w-8 h-8 rounded-lg bg-soft text-text-secondary flex items-center justify-center hover:bg-border cursor-pointer" title="Duplicate" aria-label={`Duplicate ${s.name}`}><Copy size={13} /></button>
                        <button type="button" onClick={() => setDeleteModal({ type: 'lead', id: s.id, name: s.name })} className="w-8 h-8 rounded-lg bg-red-50 text-red-600 hover:bg-red-100 dark:bg-red-500/15 dark:text-red-300 dark:hover:bg-red-500/25 flex items-center justify-center cursor-pointer" title="Delete" aria-label={`Delete ${s.name}`}><Trash2 size={13} /></button>
                      </span>
                    </td>
                  </tr>
                  );
                })}
                {visibleLeads.length === 0 && (
                  <tr><td colSpan={7} className="text-center py-8 text-muted">No lead stages found.</td></tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="h-3" />
        </div>
      </div>

      {showDifferenceModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4" onClick={() => setShowDifferenceModal(false)}>
          <div className="bg-card rounded-xl border border-border shadow-2xl w-full max-w-lg p-4 sm:p-5 max-h-[95vh] overflow-y-auto" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Lead stages and deal stages difference">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-text">Lead Stages vs Deal Stages</h2>
              <button type="button" onClick={() => setShowDifferenceModal(false)} className="text-muted hover:text-text p-1 cursor-pointer" aria-label="Close">
                <X size={16} />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              <div className="rounded-lg border border-blue-100 bg-blue-50/60 dark:border-blue-500/25 dark:bg-blue-500/10 p-4">
                <p className="text-sm font-bold text-text">Lead Stages</p>
                <p className="mt-1 text-xs leading-relaxed text-text-secondary">
                  Lead stages are used before a customer is confirmed. They track the journey from first contact, follow-up, qualification, demo, and negotiation until the lead is ready to convert.
                </p>
                <p className="mt-2 text-xs text-muted">
                  Example: New Lead, Details Collected, Demo Pending, Negotiation
                </p>
              </div>

              <div className="rounded-lg border border-purple-100 bg-purple-50/60 dark:border-purple-500/25 dark:bg-purple-500/10 p-4">
                <p className="text-sm font-bold text-text">Deal Stages</p>
                <p className="mt-1 text-xs leading-relaxed text-text-secondary">
                  Deal stages are used after the opportunity becomes a real sales deal. They track quotation progress, proposal movement, revision, approval, win, or loss.
                </p>
                <p className="mt-2 text-xs text-muted">
                  Example: Draft, Sent, Open, Revised, Won, Lost
                </p>
              </div>

              <div className="rounded-lg border border-border bg-soft p-4">
                <p className="text-sm font-bold text-text">Simple Difference</p>
                <p className="mt-1 text-xs leading-relaxed text-text-secondary">
                  Lead stages help manage possible customers. Deal stages help manage the actual business transaction after the opportunity is confirmed.
                </p>
              </div>
            </div>

            <div className="mt-5 flex justify-end">
              <button type="button" onClick={() => setShowDifferenceModal(false)} className="h-9 px-4 rounded-xl bg-primary hover:bg-primary-dark text-white text-xs font-semibold shadow-2xs active:scale-[0.99] cursor-pointer">
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {leadModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4" onClick={() => setLeadModal(null)}>
          <div className="bg-card rounded-xl border border-border shadow-2xl w-full max-w-md p-4 sm:p-5 max-h-[95vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-text">{leadModal.id ? 'Edit Lead Stage' : 'Add Lead Stage'}</h2>
              <button type="button" onClick={() => setLeadModal(null)} className="text-muted hover:text-text p-1 cursor-pointer"><X size={16} /></button>
            </div>
            <div className="space-y-3 mt-4">
              <div>
                <label className="text-xs font-semibold text-text-secondary">Stage Name *</label>
                <input value={leadModal.name} onChange={(e) => setLeadModal({ ...leadModal, name: e.target.value, error: '' })} placeholder="e.g. New Lead" aria-invalid={Boolean(leadModal.error)} className={`mt-1 w-full h-10 bg-card text-text border rounded-lg px-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100 ${leadModal.error ? 'border-rose-400' : 'border-border'}`} />
                {leadModal.error && <p role="alert" className="mt-1 text-xs text-rose-500">{leadModal.error}</p>}
              </div>
              <div>
                <label className="text-xs font-semibold text-text-secondary">Maps to Deal Stage</label>
                <select value={leadModal.dealStage || 'In Progress'} onChange={(e) => setLeadModal({ ...leadModal, dealStage: e.target.value })} className="mt-1 w-full h-10 border border-border rounded-lg px-3 text-sm outline-none bg-card text-text">
                  {DEAL_STAGE_OPTIONS.map((ds) => (
                    <option key={ds} value={ds}>{ds}</option>
                  ))}
                </select>
                <p className="mt-1 text-[11px] text-muted">When a lead moves to this stage, its deal shows in this column on the Deals page.</p>
              </div>
              <div>
                <label className="text-xs font-semibold text-text-secondary">Status</label>
                <select value={leadModal.status} onChange={(e) => setLeadModal({ ...leadModal, status: e.target.value })} className="mt-1 w-full h-10 border border-border rounded-lg px-3 text-sm outline-none bg-card text-text">
                  <option value="Active">Active</option>
                  <option value="Inactive">Inactive</option>
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2 mt-5">
              <button type="button" onClick={() => setLeadModal(null)} className="btn-outline">Cancel</button>
              <button type="button" onClick={saveLeadModal} className="h-9 px-4 rounded-xl bg-primary hover:bg-primary-dark text-white text-xs font-semibold shadow-2xs active:scale-[0.99] cursor-pointer transition-colors">Save Stage</button>
            </div>
          </div>
        </div>
      )}

      {deleteModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4" onClick={() => setDeleteModal(null)}>
          <div className="bg-card rounded-xl border border-border shadow-2xl w-full max-w-sm p-4 sm:p-5 max-h-[95vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="w-10 h-10 rounded-lg bg-red-50 text-red-500 border border-red-100 dark:bg-red-500/15 dark:text-red-300 dark:border-red-500/30 flex items-center justify-center"><Trash2 size={17} /></div>
            <h2 className="text-sm font-bold text-text mt-3">Delete {deleteModal.type === 'lead' ? 'Lead' : 'Deal'} Stage?</h2>
            <p className="text-xs text-muted mt-1">Are you sure you want to delete <strong className="text-text">{deleteModal.name}</strong>? This action is permanent.</p>
            <div className="flex justify-end gap-2 mt-5">
              <button type="button" onClick={() => setDeleteModal(null)} className="btn-outline">Cancel</button>
              <button type="button" onClick={confirmDelete} className="btn-danger">Delete</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
