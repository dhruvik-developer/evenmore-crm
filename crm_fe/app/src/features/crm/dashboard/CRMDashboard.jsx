import CrmKpiCard from '../common/CrmKpiCard';
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Users, UserPlus, Clock, TrendingUp, IndianRupee, DollarSign, Euro, PoundSterling, Search, Phone, Mail, CalendarDays, FileText, ClipboardList, Video, Send, CheckCircle2 } from "lucide-react";
import { useCrmStore } from "../../../stores/crmStore";
import { initials, describeError } from "../../../services/crmSync";
import { useERP } from "../../../context/ERPContext";
import { useAppStore } from "../../../stores/appStore";
import { canOpenPath, canUse } from "../../../utils/navAccess";
import { completeTaskWithOutcome, resolveLeadForTask, NEXT_ACTION_LABELS } from "../../../services/taskCompletionService";
import CompleteTaskModal from "../tasks/CompleteTaskModal";
import CreateLeadModal from "../leads/CreateLeadModal";
import { runLeadStageAutomation } from "../../../services/leadStageAutomation";
import { attachLeadSubResources } from "../leads/leadSubResources";
import { toISODate, getCurrentISODate } from "../../../utils/dateUtils";
import { computeCrmKpis } from "../common/crmKpis";
import Pagination from "../../../components/ui/Pagination";
import { isTaskOverdue, taskDueISO, normaliseTaskStatus } from "../common/crmTaskStatus";
import { formatTenantCompact, tenantCurrencySymbol, currencySymbolFor } from '../../../utils/currencyUtils';
// Default fallback if no Lead Stages are configured yet (matches DealsPage).
const DEFAULT_LEAD_STAGES = ["New Lead", "Processing", "Won", "Lost"];
const SOURCE_COLORS = ["#2f6fed", "#7c3aed", "#f59e0b", "#10b981", "#ec4899", "#06b6d4", "#64748b"];
const AVATAR_COLORS = ["#2f6fed", "#7c3aed", "#059669", "#ea580c", "#db2777", "#0891b2", "#4f46e5"];
// Pipeline stage cards: light-mode pastel surfaces + dark text, dark-mode
// translucent surfaces + bright text. Picked by the saved theme so the card
// reads clearly on both a light page and a dark page.
const PIPELINE_STAGES_LIGHT = [
  { bg: "#eef4ff", fg: "#1d4ed8" },
  { bg: "#f5f0ff", fg: "#6d28d9" },
  { bg: "#fef3c7", fg: "#b45309" },
  { bg: "#e0e7ff", fg: "#4338ca" },
  { bg: "#ffedd5", fg: "#c2410c" },
  { bg: "#ecfdf5", fg: "#059669" },
  { bg: "#fef2f2", fg: "#b91c1c" }
];
const PIPELINE_STAGES_DARK = [
  { bg: "rgba(29,78,216,0.16)", fg: "#60a5fa" },
  { bg: "rgba(109,40,217,0.16)", fg: "#a78bfa" },
  { bg: "rgba(180,83,9,0.16)", fg: "#fbbf24" },
  { bg: "rgba(67,56,202,0.16)", fg: "#818cf8" },
  { bg: "rgba(194,65,12,0.16)", fg: "#f97316" },
  { bg: "rgba(5,150,105,0.16)", fg: "#34d399" },
  { bg: "rgba(185,28,28,0.16)", fg: "#f87171" }
];
function pipelineStageStyle(index, theme) {
  const palette = theme === "dark" ? PIPELINE_STAGES_DARK : PIPELINE_STAGES_LIGHT;
  return palette[index % palette.length];
}
/** Lower-cased text, safe on a field the server left unset. */
function text(value) {
  return String(value ?? '').toLowerCase();
}

function splitLeadName(full) {
  const text = full || "";
  const open = text.indexOf("(");
  const close = text.indexOf(")");
  if (open > 0 && close > open) {
    return { lead: text.slice(0, open).trim(), company: text.slice(open + 1, close).trim() };
  }
  return { lead: text, company: "" };
}
function normalizeTask(t) {
  const parts = splitLeadName(t.lead);
  return {
    id: t.id,
    title: t.title,
    lead: parts.lead || t.lead,
    company: parts.company,
    due: t.dueDate,
    dueDate: t.dueDate,
    priority: t.priority,
    status: t.status,
    owner: t.owner
  };
}
function avatarColor(name) {
  let h = 0;
  for (let i = 0; i < (name || "").length; i++) h = (h * 31 + name.charCodeAt(i)) % 997;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}
function polarToCartesian(cx, cy, r, angle) {
  const rad = ((angle - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}
function describeArc(cx, cy, r, a0, a1) {
  const s = polarToCartesian(cx, cy, r, a1);
  const e = polarToCartesian(cx, cy, r, a0);
  const f = a1 - a0 <= 180 ? "0" : "1";
  return ["M", s.x, s.y, "A", r, r, 0, f, 0, e.x, e.y].join(" ");
}
function statusPill(status) {
  const s = (status || "").toLowerCase();
  if (s.includes("new")) return { bg: "#eef4ff", fg: "#2f6fed" };
  if (s.includes("contact") || s.includes("attempt")) return { bg: "#f5f0ff", fg: "#7c3aed" };
  if (s.includes("qualif")) return { bg: "#ecfdf5", fg: "#059669" };
  if (s.includes("proposal") || s.includes("negot")) return { bg: "#fff7e8", fg: "#b45309" };
  if (s.includes("won") || s.includes("convert")) return { bg: "#ecfdf5", fg: "#15803d" };
  if (s.includes("lost")) return { bg: "#fee2e2", fg: "#b91c1c" };
  return { bg: "#f1f5f9", fg: "#475569" };
}
// The tenant's own currency symbol everywhere in CRM -- never "Rs" (BUG-031).
function formatShortINR(value) {
  return formatTenantCompact(value, { space: false, thousands: true, fullDecimals: 2 });
}
export default function DashboardView() {
  const { formatCurrency, items } = useERP() || {};
  const currentUser = useAppStore((s) => s.currentUser);
  const permissions = useAppStore((s) => s.permissions) || [];
  const planFeatures = useAppStore((s) => s.planFeatures);
  const theme = useAppStore((s) => s.theme) || "light";
  const canCreateLead = Boolean(currentUser?.isSuperuser || currentUser?.isAdmin || canUse('create_lead', permissions));
  const canOpenCalendar = canOpenPath('/crm/calendar', permissions, currentUser, planFeatures);
  const canOpenTasks = canOpenPath('/crm/tasks', permissions, currentUser, planFeatures);
  const canOpenReports = canOpenPath('/crm/reports', permissions, currentUser, planFeatures);
  const canOpenLeads = canOpenPath('/crm/leads', permissions, currentUser, planFeatures);
  const canOpenDeals = canOpenPath('/crm/deals', permissions, currentUser, planFeatures);
  const leads = useCrmStore((s) => s.leads);
  const deals = useCrmStore((s) => s.deals);
  const tasks = useCrmStore((s) => s.tasks);
  const crmStatus = useCrmStore((s) => s.status);
  const hydrateCrm = useCrmStore((s) => s.hydrate);
  const createLead = useCrmStore((s) => s.createLead);
  const completeCrmTask = useCrmStore((s) => s.completeTask);

  useEffect(() => {
    if (!crmStatus?.loaded && !crmStatus?.loading) {
      hydrateCrm?.();
    }
  }, [crmStatus?.loaded, crmStatus?.loading, hydrateCrm]);
  const firstStageId = useCrmStore((s) => (
    [...s.stages]
      .filter((stage) => stage.isActive !== false)
      .sort((a, b) => (Number(a.order ?? a.sequence) || 0) - (Number(b.order ?? b.sequence) || 0))[0]?.id
  ));
  const [tab, setTab] = useState("All");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [completeTarget, setCompleteTarget] = useState(null);
  const [isCreateLeadOpen, setIsCreateLeadOpen] = useState(false);

  async function handleCreateLead(data) {
    try {
      const newLead = await createLead({
        // The server requires the lead to enter the pipeline at a stage.
        stageId: data.stageId || firstStageId,
        name: data.leadName || 'Untitled Lead',
        company: data.company || '',
        phone: data.phone || '',
        email: data.email || '',
        ownerId: data.ownerId || undefined,
        sourceId: data.sourceId || undefined,
        industryId: data.industryId || undefined,
        jobTitle: data.titleValue || '',
        createdOn: data.createdOn || undefined,
      });
      if (newLead) {
        if ((data.products && data.products.length > 0) || (data.leadUsers && data.leadUsers.length > 0)) {
          try {
            await attachLeadSubResources(newLead.id, {
              products: data.products,
              leadUsers: data.leadUsers,
              items,
              teamMembers: useCrmStore.getState().teamMembers,
            });
          } catch (err) {
            console.error('[CRM] Error attaching sub-resources to new lead:', err);
          }
        }
      }
    } catch (err) {
      console.error('Error creating lead:', describeError(err));
    }
    setIsCreateLeadOpen(false);
  }
  const firstName = (currentUser?.name || "").split(" ")[0];
  const hour = new Date().getHours();
  const greet = hour < 12 ? "Good Morning" : hour < 17 ? "Good Afternoon" : "Good Evening";
  const todayStr = new Date().toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "short", year: "numeric" });
  // Local calendar day — the same "today" the shared task helpers use.
  const todayISO = getCurrentISODate();
  // Headline KPIs: the shared selector CRM Reports and Leads use too (BUG-030).
  const crmStages = useCrmStore((s) => s.stages) || [];
  const crmKpis = computeCrmKpis({ leads, tasks, deals }, todayISO);
  const totalLeads = crmKpis.totalLeads;
  const weekAgoISO = toISODate(new Date(Date.now() - 7 * 86400000));
  const leadsThisWeek = leads.filter((l) => toISODate(l.createdOn) >= weekAgoISO).length;
  const dealsTotal = crmKpis.pipelineValue;
  const isInitialLoading = Boolean(crmStatus?.loading && !crmStatus?.loaded);
  const tenantCurrency = useAppStore((s) => s.tenant?.currency);
  const currencyIcon = useMemo(() => {
    const sym = tenantCurrency ? currencySymbolFor(tenantCurrency) : tenantCurrencySymbol();
    if (sym === '$') return DollarSign;
    if (sym === '€') return Euro;
    if (sym === '£') return PoundSterling;
    return IndianRupee;
  }, [tenantCurrency]);
  const kpis = [
    { label: "Active Leads", value: isInitialLoading ? "—" : String(crmKpis.activeLeads), icon: Users, bg: "#eef4ff", fg: "#2f6fed", note: isInitialLoading ? "Loading..." : totalLeads + " total leads" },
    { label: "New Leads", value: isInitialLoading ? "—" : String(crmKpis.newLeads), icon: UserPlus, bg: "#ecfdf5", fg: "#10b981", note: isInitialLoading ? "Loading..." : leadsThisWeek + " added this week" },
    { label: "Pending Tasks", value: isInitialLoading ? "—" : String(crmKpis.pendingTasks), icon: Clock, bg: "#fff7e8", fg: "#f59e0b", note: isInitialLoading ? "Loading..." : crmKpis.overdueTasks + " overdue" },
    { label: "Deals in Pipeline", value: isInitialLoading ? "—" : String(crmKpis.pipelineDeals), icon: TrendingUp, bg: "#f5efff", fg: "#8b5cf6", note: isInitialLoading ? "Loading..." : formatShortINR(dealsTotal) },
    { label: "Expected Revenue", value: isInitialLoading ? "—" : formatCurrency(crmKpis.revenueExpected), icon: currencyIcon, bg: "#ffeef4", fg: "#f43f5e", note: "open deals" }
  ];
  const activePipelineStages = useMemo(() => {
    const configured = crmStages
      .filter((s) => s && s.isActive !== false && s.status !== "Inactive" && s.name)
      .slice()
      .sort((a, b) => (Number(a.sequence ?? a.order ?? 0) - Number(b.sequence ?? b.order ?? 0)))
      .map((s) => String(s.name).trim())
      .filter(Boolean);
    const unique = [...new Set(configured)];
    return unique.length > 0 ? unique : DEFAULT_LEAD_STAGES;
  }, [crmStages]);
  const pipeline = useMemo(() => {
    const FIXED = ["Draft", "In Progress", "Won", "Lost"];
    const grouped = new Map(FIXED.map((stage) => [stage, { count: 0, total: 0 }]));
    const stageByLower = new Map();
    crmStages.forEach((s) => {
      if (s?.name) stageByLower.set(String(s.name).trim().toLowerCase(), s);
    });

    const bucketDeal = (d) => {
      const key = String(d?.stage || "").trim().toLowerCase();
      if (!key || key === "draft" || key === "new lead" || key === "new") return "Draft";
      if (key === "won" || key === "closed won") return "Won";
      if (key === "lost" || key === "closed lost" || key === "deal lost" || key === "declined") return "Lost";
      if (key === "in progress") return "In Progress";
      const obj = stageByLower.get(key);
      if (obj) {
        const mapped = String(obj.dealStage || obj.deal_stage || "").trim();
        if (FIXED.includes(mapped)) return mapped;
        if (obj.isWon || obj.is_won) return "Won";
        if (obj.isLost || obj.is_lost) return "Lost";
      }
      return "In Progress";
    };

    deals.forEach((d) => {
      const entry = grouped.get(bucketDeal(d));
      if (!entry) return;
      entry.count += 1;
      entry.total += Number(d?.value) || Number(d?.price) || 0;
    });

    return FIXED.map((stage, i) => {
      const entry = grouped.get(stage) || { count: 0, total: 0 };
      return {
        label: stage,
        value: entry.count,
        total: entry.total,
        bg: pipelineStageStyle(i, theme).bg,
        fg: pipelineStageStyle(i, theme).fg
      };
    });
  }, [crmStages, deals, theme]);
  const allDealsTotal = useMemo(
    () => pipeline.reduce((sum, p) => sum + (Number(p.total) || 0), 0),
    [pipeline]
  );
  const sourceGroups = useMemo(() => {
    const m = new Map();
    leads.forEach((l) => {
      const k = l.source || "Others";
      m.set(k, (m.get(k) || 0) + 1);
    });
    return Array.from(m.entries()).map(([name, count], i) => ({
      name,
      count,
      pct: Math.round((count / (totalLeads || 1)) * 100),
      color: SOURCE_COLORS[i % SOURCE_COLORS.length]
    }));
  }, [leads, totalLeads]);
  let acc = 0;
  const donut = sourceGroups.map((s) => {
    const a0 = (acc / (totalLeads || 1)) * 360;
    acc += s.count;
    const a1 = (acc / (totalLeads || 1)) * 360;
    return { ...s, path: describeArc(90, 90, 62, a0, a1 >= 360 ? 359.9 : a1) };
  });
  const bucket = (t) => {
    if (normaliseTaskStatus(t.status) === "Completed") return "Completed";
    if (isTaskOverdue(t, todayISO)) return "Overdue";
    if (taskDueISO(t) === todayISO) return "Today";
    return "Upcoming";
  };
  const counts = {
    All: tasks.length,
    Overdue: tasks.filter((t) => bucket(t) === "Overdue").length,
    Today: tasks.filter((t) => bucket(t) === "Today").length,
    Upcoming: tasks.filter((t) => bucket(t) === "Upcoming").length
  };
  const bucketRank = (t) => {
    const st = normaliseTaskStatus(t.status);
    if (st === "Cancelled") return 4;
    if (st === "Completed") return 3;
    const b = bucket(t);
    if (b === "Overdue") return 0;
    if (b === "Today") return 1;
    return 2;
  };
  const filtered = tasks
    .filter((t) => {
      const okTab = tab === "All" || bucket(t) === tab;
      const q = query.trim().toLowerCase();
      const okQ = !q || text(t.title).includes(q) || text(t.lead).includes(q) || text(t.owner).includes(q);
      return okTab && okQ;
    })
    .sort((a, b) => {
      const rankDiff = bucketRank(a) - bucketRank(b);
      if (rankDiff !== 0) return rankDiff;
      return String(taskDueISO(a) || "9999-12-31").localeCompare(String(taskDueISO(b) || "9999-12-31"));
    });
  useEffect(() => { setPage(1); }, [tab, query, pageSize]);
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);
  const paginatedTasks = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);
  const completeTask = (t) => {
    const st = normaliseTaskStatus(t.status);
    if (st === "Completed" || st === "Cancelled") return;
    setCompleteTarget(t);
  };
  async function handleComplete(outcome, nextAction, note, options = {}) {
    if (!completeTarget) return { ok: false, message: "No task selected." };
    // `POST /crm/tasks/{id}/complete/` closes the task and, where the stage
    // rules call for it, creates the follow-up or advances the lead.
    return completeTaskWithOutcome({ task: completeTarget, outcome, nextAction, note, ...options });
  }
  const handleCompleteSuccess = () => setCompleteTarget(null);
  const recent = leads.slice(0, 5);
  const calendar = tasks
    .filter((t) => normaliseTaskStatus(t.status) !== "Completed" && taskDueISO(t) === todayISO)
    .slice(0, 4)
    .map((t) => ({
      id: t.id,
      time: t.dueTime || "Today",
      title: t.title + (t.lead ? " - " + t.lead : ""),
      sub: [t.company, t.owner].filter(Boolean).join(" | "),
      color: t.priority === "High" || t.priority === "Urgent" ? "#ef4444" : t.priority === "Medium" ? "#f59e0b" : "#2f6fed"
    }));
  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 14, minHeight: "100%", paddingBottom: 72 }}>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 800, color: "var(--text)" }}>{greet}, {firstName}!</h1>
          <p style={{ margin: "4px 0 0", fontSize: 12, color: "var(--muted)" }}>Here is what is happening with your CRM today.</p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, background: "var(--card)", border: "1px solid var(--border)", borderRadius: 10, padding: "8px 12px", fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>
            <CalendarDays size={15} color="#64748b" /> {todayStr}
          </div>
        </div>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-3">
        {kpis.map((k, index) => {
          return (
            <CrmKpiCard key={k.label} label={k.label} value={k.value} icon={k.icon} tone={['blue', 'emerald', 'amber', 'purple', 'rose'][index]}>
              {k.note && (
                <span className="flex flex-wrap items-center gap-1 text-[11px] font-semibold">
                  <em className="font-normal not-italic text-muted">{k.note}</em>
                </span>
              )}
            </CrmKpiCard>
          );
        })}
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,2fr)_minmax(280px,1fr)]" style={{ gap: 12 }}>
        <div style={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 14, padding: 16 }}>
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, marginBottom: 4 }}>
            <div className="min-w-0">
              <h3 style={{ margin: 0, fontSize: 14, fontWeight: 800, color: "var(--text)" }}>Sales Pipeline</h3>
              <p style={{ margin: "2px 0 0", fontSize: 11, color: "var(--muted)" }}>Deals by stage from Manage Deals | {formatShortINR(allDealsTotal)} total ({formatShortINR(dealsTotal)} open)</p>
            </div>
            <Link to="/crm/deals" className="shrink-0 whitespace-nowrap" style={{ fontSize: 12, fontWeight: 700, color: "var(--primary)" }}>View Pipeline</Link>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-[repeat(auto-fit,minmax(95px,1fr))] gap-1.5 mt-3">
            {pipeline.map((p, i) => (
              <div key={p.label} title={p.label + ": " + p.value + " deals " + formatShortINR(p.total)} style={{ position: "relative", background: p.bg, color: p.fg, borderRadius: 8, padding: "10px 6px", textAlign: "center", clipPath: i === 0 ? "polygon(0 0,calc(100% - 10px) 0,100% 50%,calc(100% - 10px) 100%,0 100%)" : i === pipeline.length - 1 ? "polygon(10px 0,100% 0,100% 100%,10px 100%,0 50%)" : "polygon(10px 0,calc(100% - 10px) 0,100% 50%,calc(100% - 10px) 100%,10px 100%,0 50%)" }}>
                <div style={{ fontSize: 11, fontWeight: 600, opacity: 0.9, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{p.label}</div>
                <div style={{ fontSize: 18, fontWeight: 800 }}>{p.value}</div>
              </div>
            ))}
          </div>
        </div>
        <div style={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 14, padding: 16 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
            <h3 style={{ margin: 0, fontSize: 14, fontWeight: 800, color: "var(--text)" }}>Leads by Source</h3>
            <span style={{ fontSize: 11, fontWeight: 700, border: "1px solid var(--border)", borderRadius: 8, padding: "4px 10px", color: "var(--text-secondary)" }}>This month</span>
          </div>
          <div className="flex flex-wrap gap-3.5 items-center justify-center sm:justify-start mt-2">
            <div style={{ position: "relative", width: 132, height: 132, flexShrink: 0 }}>
              <svg viewBox="0 0 180 180" style={{ width: "100%", height: "100%" }}>
                <circle cx="90" cy="90" r="62" fill="none" stroke={theme === "dark" ? "#1f2937" : "#eef2f7"} strokeWidth="22" />
                {donut.map((d) => (
                  <path key={d.name} d={d.path} stroke={d.color} strokeWidth="22" strokeLinecap="round" fill="none" />
                ))}
              </svg>
              <div style={{ position: "absolute", inset: 0, display: "grid", placeContent: "center", textAlign: "center" }}>
                <strong style={{ fontSize: 20, color: "var(--text)" }}>{totalLeads}</strong>
                <span style={{ fontSize: 11, color: "var(--muted)" }}>Total Leads</span>
              </div>
            </div>
            <div style={{ display: "grid", gap: 7, fontSize: 12, flex: 1, minWidth: 0, overflow: "hidden" }}>
              {sourceGroups.map((s) => (
                <div key={s.name} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, minWidth: 0 }}>
                  <span style={{ display: "flex", alignItems: "center", gap: 7, color: "var(--text-secondary)", fontWeight: 600, minWidth: 0 }}>
                    <span style={{ width: 8, height: 8, borderRadius: 99, background: s.color, flexShrink: 0 }} />
                    <span className="truncate">{s.name}</span>
                  </span>
                  <strong style={{ color: "var(--text)", flexShrink: 0 }}>{s.pct}%</strong>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
      <div style={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 14, padding: 16 }}>
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
          <h3 style={{ margin: 0, fontSize: 14, fontWeight: 800, color: "var(--text)" }}>My Tasks</h3>
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 min-w-0">
            <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filter my tasks">
              {["All", "Overdue", "Today", "Upcoming"].map((t) => (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  aria-selected={tab === t}
                  onClick={() => setTab(t)}
                  className={`h-8 px-3 shrink-0 whitespace-nowrap rounded-lg text-xs font-semibold border transition shadow-2xs cursor-pointer ${
                    tab === t
                      ? "bg-[var(--primary)] border-[var(--primary)] text-white"
                      : "bg-card border-border text-text-secondary hover:text-text hover:border-primary/40"
                  }`}
                >
                  {t} ({counts[t]})
                </button>
              ))}
            </div>
            <label className="flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-border bg-card text-muted focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20 sm:w-48">
              <Search size={14} className="shrink-0" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search tasks..." aria-label="Search my tasks" className="flex-1 min-w-0 bg-transparent border-0 outline-none text-xs text-text placeholder:text-muted" />
            </label>
          </div>
        </div>
        <div style={{ overflowX: "auto", marginTop: 10 }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12, minWidth: 760 }}>
            <thead>
              <tr className="whitespace-nowrap" style={{ textAlign: "left", color: "var(--muted)", fontSize: 11, textTransform: "uppercase", letterSpacing: 0.4 }}>
                <th style={{ padding: "8px" }}>Task</th>
                <th style={{ padding: "8px" }}>Lead</th>
                <th style={{ padding: "8px" }}>Due</th>
                <th style={{ padding: "8px" }}>Priority</th>
                <th style={{ padding: "8px" }}>Status</th>
                <th style={{ padding: "8px" }}>Assignee</th>
                <th style={{ padding: "8px", textAlign: "right" }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 && (
                <tr><td colSpan={7} style={{ padding: "18px 8px", textAlign: "center", color: "var(--muted)" }}>No tasks to show.</td></tr>
              )}
              {paginatedTasks.map((t) => {
                const b = bucket(t);
                const overdue = b === "Overdue";
                const isDark = theme === "dark";
                const pColor = t.priority === "High" || t.priority === "Urgent" ? (isDark ? "#f87171" : "#ef4444") : t.priority === "Medium" ? (isDark ? "#fbbf24" : "#f59e0b") : (isDark ? "#34d399" : "#10b981");
                const sBg = t.status === "Completed" ? (isDark ? "#064e3b" : "#dcfce7") : overdue ? (isDark ? "#7f1d1d" : "#fee2e2") : b === "Today" ? (isDark ? "#78350f" : "#fef3c7") : (isDark ? "#1e3a8a" : "#eef4ff");
                const sFg = t.status === "Completed" ? (isDark ? "#86efac" : "#15803d") : overdue ? (isDark ? "#fca5a5" : "#b91c1c") : b === "Today" ? (isDark ? "#fcd34d" : "#b45309") : (isDark ? "#93c5fd" : "#2f6fed");
                return (
                  <tr key={t.id} style={{ borderTop: "1px solid var(--border-subtle)" }}>
                    <td style={{ padding: "10px 8px", fontWeight: 700, color: "var(--text)" }}>
                      <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ width: 28, height: 28, borderRadius: 8, background: "var(--primary-subtle)", display: "grid", placeItems: "center", color: "var(--primary)" }}>
                          <Phone size={14} />
                        </span> {t.title}
                      </span>
                      {t.status === "Completed" && (t.completionOutcome || t.nextAction || t.completedBy) && (
                        <span style={{ display: "block", fontSize: 11, color: isDark ? "#86efac" : "#15803d", fontWeight: 700, marginTop: 3 }}>
                          {t.completionOutcome ? "Outcome: " + t.completionOutcome : ""}
                          {t.nextAction ? " · Next: " + (NEXT_ACTION_LABELS[t.nextAction] || t.nextAction) : ""}
                          {t.completedBy ? " · by " + t.completedBy : ""}
                        </span>
                      )}
                    </td>
                    <td style={{ padding: "10px 8px", color: "var(--text-secondary)" }}>{t.lead}<br /><span style={{ color: "var(--muted)", fontSize: 11 }}>{t.company}</span></td>
                    <td className="whitespace-nowrap tabular-nums" style={{ padding: "10px 8px", color: overdue ? (isDark ? "#fca5a5" : "#dc2626") : "var(--text-secondary)", fontWeight: overdue ? 700 : 400 }}>{t.due}</td>
                    <td style={{ padding: "10px 8px" }}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontWeight: 700, color: pColor }}>
                        <span style={{ width: 7, height: 7, borderRadius: 99, background: pColor }} /> {t.priority}
                      </span>
                    </td>
                    <td style={{ padding: "10px 8px" }}>
                      <span className="whitespace-nowrap" style={{ background: sBg, color: sFg, borderRadius: 99, padding: "4px 10px", fontSize: 11, fontWeight: 800 }}>{/* One vocabulary: the stored status, or the derived "Overdue" (BUG-033). */}
                        {b === "Overdue" ? "Overdue" : normaliseTaskStatus(t.status)}</span>
                    </td>
                    <td style={{ padding: "10px 8px", color: "var(--text-secondary)", fontWeight: 600 }}>
                      <span className="whitespace-nowrap" style={{ display: "flex", alignItems: "center", gap: 7 }}>
                        <span style={{ width: 26, height: 26, borderRadius: 99, background: avatarColor(t.owner), color: "#fff", display: "grid", placeItems: "center", fontSize: 11, fontWeight: 800, flexShrink: 0 }}>{initials(t.owner)}</span>
                        {t.owner}
                      </span>
                    </td>
                    <td style={{ padding: "10px 8px", textAlign: "right" }}>
                      {t.status === "Completed" ? (
                        // A finished task has nothing left to do: a status, not a button.
                        <span
                          className="inline-flex h-8 items-center gap-1.5 px-3 rounded-lg text-xs font-semibold border border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 select-none"
                          title="This task is already completed"
                        >
                          <CheckCircle2 size={13} /> Done
                        </span>
                      ) : normaliseTaskStatus(t.status) === "Cancelled" ? (
                        <span
                          className="inline-flex h-8 items-center gap-1.5 px-3 rounded-lg text-xs font-semibold border border-slate-500/25 bg-slate-500/10 text-slate-600 dark:text-slate-300 select-none"
                          title="This task was cancelled"
                        >
                          Cancelled
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => completeTask(t)}
                          className="btn-primary btn-sm cursor-pointer"
                        >
                          Complete
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {filtered.length > 0 && (
          <Pagination
            total={filtered.length}
            page={safePage}
            pageSize={pageSize}
            pageSizeOptions={[5, 10, 20, 50]}
            onChange={setPage}
            onPageSizeChange={(size) => { setPageSize(size); setPage(1); }}
          />
        )}
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(280px,1fr))]" style={{ gap: 12 }}>
        <div style={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 14, padding: 16 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <h3 style={{ margin: 0, fontSize: 14, fontWeight: 800, color: "var(--text)" }}>Recent Leads</h3>
            <Link to="/crm/leads" style={{ fontSize: 12, fontWeight: 700, color: "var(--primary)" }}>View All</Link>
          </div>
          <div style={{ display: "grid", gap: 12, marginTop: 12 }}>
            {recent.length === 0 && (
              <p style={{ margin: 0, fontSize: 12, color: "var(--muted)" }}>No leads yet.</p>
            )}
            {recent.map((l) => {
              const pill = statusPill(l.status);
              return (
                <Link key={l.id} to={"/crm/leads/" + l.id} style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <span style={{ width: 34, height: 34, borderRadius: 99, background: l.avatarColor || avatarColor(l.name), color: "#fff", display: "grid", placeItems: "center", fontSize: 12, fontWeight: 800, flexShrink: 0 }}>
                    {initials(l.name)}
                  </span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <strong style={{ display: "block", fontSize: 12, color: "var(--text)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{l.name}</strong>
                    <span style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6, marginTop: 3 }}>
                      <span style={{ background: pill.bg, color: pill.fg, borderRadius: 99, padding: "2px 8px", fontSize: 11, fontWeight: 800, whiteSpace: "nowrap", flexShrink: 0 }}>{l.status}</span>
                      <span style={{ fontSize: 11, color: "var(--muted)" }}>{[l.createdOn, l.source, formatCurrency(l.amount || 0)].filter(Boolean).join(' | ')}</span>
                    </span>
                  </span>
                </Link>
              );
            })}
          </div>
        </div>
        <div style={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 14, padding: 16 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <h3 style={{ margin: 0, fontSize: 14, fontWeight: 800, color: "var(--text)" }}>Today Calendar</h3>
            {canOpenCalendar && (
              <Link to="/crm/calendar" style={{ fontSize: 12, fontWeight: 700, color: "var(--primary)" }}>View Calendar</Link>
            )}
          </div>
          <div style={{ display: "grid", gap: 12, marginTop: 12 }}>
            {calendar.length === 0 && (
              <p style={{ margin: 0, fontSize: 12, color: "var(--muted)" }}>Nothing scheduled for today.</p>
            )}
            {calendar.map((c) => (
              <div key={c.id} style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                <span style={{ fontSize: 11, fontWeight: 800, color: "var(--text-secondary)", width: 64, flexShrink: 0, paddingTop: 2 }}>{c.time}</span>
                <span style={{ width: 3, borderRadius: 99, background: c.color, alignSelf: "stretch" }} />
                <span>
                  <strong style={{ display: "block", fontSize: 12, color: "var(--text)" }}>{c.title}</strong>
                  <span style={{ fontSize: 11, color: "var(--muted)" }}>{c.sub}</span>
                </span>
              </div>
            ))}
          </div>
        </div>
        <div style={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 14, padding: 16 }}>
          <h3 style={{ margin: 0, fontSize: 14, fontWeight: 800, color: "var(--text)" }}>Quick Actions</h3>
          <p style={{ margin: "2px 0 12px", fontSize: 11, color: "var(--muted)" }}>Perform tasks with one click | {deals.length} deals</p>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-center">
            {canCreateLead && canOpenLeads && (
              <button
                type="button"
                onClick={() => setIsCreateLeadOpen(true)}
                className="w-full flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-xl border border-border bg-card hover:bg-card-hover hover:border-primary/40 text-text text-xs font-semibold shadow-2xs transition-all active:scale-[0.98] cursor-pointer"
              >
                <span className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                  <UserPlus size={16} />
                </span>
                <span className="truncate w-full text-center text-[11px] font-semibold text-slate-700 dark:text-slate-200">Add Lead</span>
              </button>
            )}
            {canOpenTasks && (
              <Link
                to="/crm/tasks"
                className="w-full flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-xl border border-border bg-card hover:bg-card-hover hover:border-primary/40 text-text text-xs font-semibold shadow-2xs transition-all active:scale-[0.98] cursor-pointer"
              >
                <span className="w-8 h-8 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                  <ClipboardList size={16} />
                </span>
                <span className="truncate w-full text-center text-[11px] font-semibold text-slate-700 dark:text-slate-200">Add Task</span>
              </Link>
            )}
            {canOpenCalendar && (
              <Link
                to="/crm/calendar"
                className="w-full flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-xl border border-border bg-card hover:bg-card-hover hover:border-primary/40 text-text text-xs font-semibold shadow-2xs transition-all active:scale-[0.98] cursor-pointer"
              >
                <span className="w-8 h-8 rounded-lg bg-purple-50 dark:bg-purple-950/40 text-purple-600 dark:text-purple-400 flex items-center justify-center shrink-0">
                  <Video size={16} />
                </span>
                <span className="truncate w-full text-center text-[11px] font-semibold text-slate-700 dark:text-slate-200">Meeting</span>
              </Link>
            )}
            {canOpenLeads && (
              <Link
                to="/crm/leads"
                className="w-full flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-xl border border-border bg-card hover:bg-card-hover hover:border-primary/40 text-text text-xs font-semibold shadow-2xs transition-all active:scale-[0.98] cursor-pointer"
              >
                <span className="w-8 h-8 rounded-lg bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                  <Send size={16} />
                </span>
                <span className="truncate w-full text-center text-[11px] font-semibold text-slate-700 dark:text-slate-200">Send Email</span>
              </Link>
            )}
            {canOpenLeads && (
              <Link
                to="/crm/leads"
                className="w-full flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-xl border border-border bg-card hover:bg-card-hover hover:border-primary/40 text-text text-xs font-semibold shadow-2xs transition-all active:scale-[0.98] cursor-pointer"
              >
                <span className="w-8 h-8 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                  <Phone size={16} />
                </span>
                <span className="truncate w-full text-center text-[11px] font-semibold text-slate-700 dark:text-slate-200">Log Call</span>
              </Link>
            )}
            {canOpenReports && (
              <Link
                to="/crm/reports"
                className="w-full flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-xl border border-border bg-card hover:bg-card-hover hover:border-primary/40 text-text text-xs font-semibold shadow-2xs transition-all active:scale-[0.98] cursor-pointer"
              >
                <span className="w-8 h-8 rounded-lg bg-blue-50 dark:bg-blue-950/40 text-primary flex items-center justify-center shrink-0">
                  <FileText size={16} />
                </span>
                <span className="truncate w-full text-center text-[11px] font-semibold text-slate-700 dark:text-slate-200">Reports</span>
              </Link>
            )}
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            {canOpenLeads && (
              <Link to="/crm/leads" className="btn-primary h-9 flex-1 text-center justify-center px-4 rounded-xl text-xs font-semibold shadow-2xs transition active:scale-[0.99] cursor-pointer flex items-center gap-1.5">
                <Users size={14} /> Leads
              </Link>
            )}
            {canOpenDeals && (
              <Link to="/crm/deals" className="btn-outline h-9 flex-1 text-center justify-center px-4 rounded-xl text-xs font-semibold shadow-2xs transition cursor-pointer flex items-center justify-center">
                Deals
              </Link>
            )}
          </div>
        </div>
      </div>
      <CompleteTaskModal
        open={Boolean(completeTarget)}
        task={completeTarget ? { ...completeTarget, stage: completeTarget.stage || 'New Lead', dueAt: completeTarget.dueDate || completeTarget.due || '', assignee: completeTarget.owner || 'Unassigned' } : null}
        lead={resolveLeadForTask(completeTarget)}
        onCancel={handleCompleteSuccess}
        onComplete={handleComplete}
        onSuccess={handleCompleteSuccess}
      />
      <CreateLeadModal
        isOpen={isCreateLeadOpen}
        onClose={() => setIsCreateLeadOpen(false)}
        onCreate={handleCreateLead}
      />
    </div>
  );
}
