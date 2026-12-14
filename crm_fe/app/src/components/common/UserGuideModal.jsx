import React, { useState, useMemo, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  BookOpen,
  Search,
  Target,
  HelpCircle,
  Sparkles,
  ChevronRight,
  ListChecks,
  TrendingUp,
  Building2,
  Settings,
  PieChart
} from 'lucide-react';

const GUIDE_MODULES = [
  {
    id: 'getting-started',
    title: 'Platform Overview & Quickstart',
    icon: Sparkles,
    badge: 'Core',
    badgeColor: 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20',
    summary: 'A unified CRM workspace for lead capture, calling & task execution, deal pipelines, contracts, and customer management.',
    sections: [
      {
        heading: 'CRM Architecture & End-to-End Flow',
        content: 'Evenmore CRM connects Lead Capture, Task & Calling Pools, User Tracking, Deals, Contracts, Parties, and Product Inventory in real time. Leads progress from initial inquiry through scheduled follow-ups into Deals, Contracts, and Party records.'
      },
      {
        heading: 'Global Navigation & Quick Actions',
        content: 'Use the Command Palette (Ctrl+K or Topbar Search) and the left sidebar to jump directly to CRM Dashboard, CRM Reports, Leads, Tasks, Deals, Parties, Product Inventory, and any plan-enabled modules such as Contracts or Administration.'
      },
      {
        heading: 'Dashboard, Reports & Regional Settings',
        content: 'Monitor pipeline health on the CRM Dashboard and analyze conversion metrics in CRM Reports. Admins with access can configure company profile, currency, and workspace preferences under Administration > System Settings.'
      }
    ],
    tips: [
      'Use Ctrl+K anywhere to bring up the universal command palette and fast search.',
      'Check the CRM Dashboard daily for overdue tasks, active pipeline value, and recent lead activity.'
    ]
  },
  {
    id: 'leads',
    title: 'Leads & Pipeline Setup',
    icon: Target,
    badge: 'Capture',
    badgeColor: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/20',
    summary: 'Capture inbound prospects, customize lead intake forms, configure stage-based tasks, and qualify leads into deals.',
    sections: [
      {
        heading: 'Lead Ingestion & Stage Progression',
        content: 'Track prospects in the Leads module across configured pipeline stages. Assign owners, update lead status, log notes, and monitor estimated values from first touch through qualification.'
      },
      {
        heading: 'Lead Create Form',
        content: 'Build and manage structured Lead Create Forms to standardize how new inquiries enter the CRM with required fields, sources, and product interests.'
      },
      {
        heading: 'Lead Tasks Master & Stage Tasks',
        content: 'Define reusable task templates in Lead Tasks Master and map them to specific stages in Lead Stage Tasks so every stage transition automatically guides your team on the next required action.'
      }
    ],
    tips: [
      'Use Lead Stage Tasks to enforce consistent follow-up checklists across your sales team.',
      'Convert qualified leads into Deals and Parties to keep your active pipeline clean and accurate.'
    ]
  },
  {
    id: 'tasks-calling',
    title: 'Tasks, Calling Pools & Tracking',
    icon: ListChecks,
    badge: 'Follow-Up',
    badgeColor: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20',
    summary: 'Coordinate daily follow-ups, allocate workloads, manage calling pools, and review team calling performance.',
    sections: [
      {
        heading: 'Tasks List & Task Allocation',
        content: 'View pending, in-progress, and completed activities in the Tasks List. Use Task Allocation to distribute follow-up tasks across team members based on capacity and priority.'
      },
      {
        heading: 'Calling Pools & Calling Report',
        content: 'Organize outbound call queues using Calling Pools so reps can work through assigned prospects systematically. Review call outcomes, volume, and conversion trends in the Calling Report.'
      },
      {
        heading: 'User Tracking',
        content: 'Monitor team allocation, active workloads, and user-level lead/task assignments from the User Tracking view.'
      }
    ],
    tips: [
      'Review Task Allocation regularly to balance call queues and prevent unassigned leads.',
      'Use Calling Reports to identify peak outreach windows and follow-up bottlenecks.'
    ]
  },
  {
    id: 'deals-contracts',
    title: 'Deals & Contracts',
    icon: TrendingUp,
    badge: 'Pipeline',
    badgeColor: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20',
    summary: 'Manage active sales opportunities from qualification to close and track finalized customer contracts.',
    sections: [
      {
        heading: 'Deals Pipeline Management',
        content: 'Track active opportunities in the Deals view, update deal stages, link associated products and parties, and monitor expected close dates and deal values.'
      },
      {
        heading: 'Contracts Management',
        content: 'Create, store, and track customer Contracts linked to your won deals and parties, keeping agreement terms, statuses, and renewal dates centralized.'
      }
    ],
    tips: [
      'Keep deal stages and expected values updated so CRM Reports reflect an accurate revenue forecast.',
      'Link every finalized deal to a Contract and Party record for clean handoff and tracking.'
    ]
  },
  {
    id: 'parties-products',
    title: 'Parties & Product Inventory',
    icon: Building2,
    badge: 'Catalog',
    badgeColor: 'bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/20',
    summary: 'Maintain your directory of customers and prospects alongside the product catalog referenced in leads and deals.',
    sections: [
      {
        heading: 'Parties Directory',
        content: 'Manage customer and prospect organizations in Parties, including contact details, addresses, and linked CRM activity.'
      },
      {
        heading: 'Product Inventory',
        content: 'Maintain your Product Inventory catalog with product details, pricing, and availability so reps can attach accurate items to leads and deals.'
      }
    ],
    tips: [
      'Keep Party contact records up to date so all linked leads, deals, and contracts share one source of truth.'
    ]
  },
  {
    id: 'reports-analytics',
    title: 'CRM Dashboard & Reports',
    icon: PieChart,
    badge: 'Analytics',
    badgeColor: 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 border-cyan-500/20',
    summary: 'Real-time visibility into lead conversion, pipeline velocity, team activity, and calling performance.',
    sections: [
      {
        heading: 'CRM Dashboard',
        content: 'Get an at-a-glance summary of total leads, active deals, task completion, and recent pipeline movement.'
      },
      {
        heading: 'CRM Reports',
        content: 'Drill into conversion funnels, stage-by-stage breakdowns, rep performance, and source effectiveness in CRM Reports.'
      }
    ],
    tips: [
      'Filter reports by date range, owner, or stage to spot trends during weekly pipeline reviews.'
    ]
  },
  {
    id: 'crm-setup-admin',
    title: 'CRM Setup & Administration',
    icon: Settings,
    badge: 'Admin',
    badgeColor: 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20',
    summary: 'Configure CRM workflows, manage users and role permissions, update system settings, and handle support tickets.',
    sections: [
      {
        heading: 'CRM System Setup',
        content: 'Customize pipeline stages, lead sources, statuses, and CRM workflow rules under CRM System Setup to match your team’s sales process.'
      },
      {
        heading: 'Users, Roles & Permissions',
        content: 'Create user accounts under Administration > Users and define granular module and action permissions under Administration > Roles.'
      },
      {
        heading: 'System Settings & Support Tickets',
        content: 'Update organization-wide preferences in System Settings and submit or track operational issues via Support Tickets.'
      }
    ],
    tips: [
      'Assign least-privilege roles to team members so each user sees only the CRM modules they need.',
      'Update CRM System Setup before onboarding new reps so stages and lead sources stay consistent.'
    ]
  }
];

const getMatchScore = (module, rawTerm) => {
  const query = rawTerm.trim().toLowerCase();
  if (!query) return 1;
  const tokens = query.split(/\s+/).filter(Boolean);

  const title = String(module.title ?? '').toLowerCase();
  const badge = String(module.badge ?? '').toLowerCase();
  const summary = String(module.summary ?? '').toLowerCase();
  const headings = module.sections.map((s) => String(s.heading ?? '').toLowerCase());
  const contents = module.sections.map((s) => String(s.content ?? '').toLowerCase());
  const tips = (module.tips ?? []).map((t) => String(t ?? '').toLowerCase());
  const fullText = [title, badge, summary, ...headings, ...contents, ...tips].join(' ');

  // Require all search tokens to appear somewhere in the module
  if (!tokens.every((tok) => fullText.includes(tok))) {
    return 0;
  }

  let score = 0;
  if (title.includes(query)) score += 100;
  if (badge.includes(query)) score += 60;
  if (headings.some((h) => h.includes(query))) score += 50;
  if (summary.includes(query)) score += 30;
  if (contents.some((c) => c.includes(query))) score += 15;
  if (tips.some((t) => t.includes(query))) score += 10;

  for (const tok of tokens) {
    if (title.includes(tok)) score += 40;
    if (headings.some((h) => h.includes(tok))) score += 20;
    if (summary.includes(tok)) score += 10;
    if (contents.some((c) => c.includes(tok))) score += 5;
  }

  return score;
};

const highlightText = (text, rawTerm) => {
  const str = String(text ?? '');
  const query = rawTerm.trim();
  if (!query) return str;
  const tokens = Array.from(
    new Set(query.split(/\s+/).filter(Boolean).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  );
  if (tokens.length === 0) return str;
  const regex = new RegExp(`(${tokens.join('|')})`, 'gi');
  const parts = str.split(regex);
  if (parts.length === 1) return str;
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="bg-amber-200/80 dark:bg-amber-500/30 text-inherit rounded px-0.5">
        {part}
      </mark>
    ) : (
      part
    )
  );
};

export const UserGuideModal = ({ isOpen, onClose }) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [activeModuleId, setActiveModuleId] = useState('getting-started');

  const filteredModules = useMemo(() => {
    if (!searchTerm.trim()) return GUIDE_MODULES;
    return GUIDE_MODULES.map((m, idx) => ({
      module: m,
      idx,
      score: getMatchScore(m, searchTerm)
    }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || a.idx - b.idx)
      .map((item) => item.module);
  }, [searchTerm]);

  const activeModule = useMemo(() => {
    if (filteredModules.length === 0) return null;
    return (
      filteredModules.find((m) => m.id === activeModuleId) ||
      filteredModules[0]
    );
  }, [filteredModules, activeModuleId]);

  const handleSearchChange = (value) => {
    setSearchTerm(value);
    if (!value.trim()) return;
    const bestMatch = GUIDE_MODULES.map((m, idx) => ({
      id: m.id,
      idx,
      score: getMatchScore(m, value)
    }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || a.idx - b.idx)[0];
    if (bestMatch) {
      setActiveModuleId(bestMatch.id);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const modalNode = (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-xs p-3 sm:p-6 animate-in fade-in duration-200 overflow-y-auto"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Interactive CRM User Guides"
      style={{ zIndex: 9999 }}
    >
      <div
        className="bg-card border border-border text-text rounded-2xl shadow-2xl max-w-5xl w-full flex flex-col overflow-hidden max-h-[90vh] my-auto transition-all"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-2 lg:gap-0 px-4 sm:px-6 py-4 border-b border-border bg-soft/50">
          <div className="flex items-center gap-3 min-w-0 lg:min-w-auto">
            <div className="w-10 h-10 rounded-xl bg-primary/10 border border-primary/20 text-primary flex items-center justify-center shrink-0">
              <BookOpen size={20} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base sm:text-lg font-bold text-text leading-tight">
                  Evenmore CRM Knowledge Base & User Guides
                </h2>
                <span className="hidden sm:inline-block px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                  v2.6 CRM
                </span>
              </div>
              <p className="text-xs text-muted mt-0.5">
                Standard operating procedures, CRM workflows, and guidelines for your sales and operations team.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-muted hover:text-text hover:bg-soft transition cursor-pointer"
            aria-label="Close user guide"
          >
            <X size={18} />
          </button>
        </div>

        {/* Search & Navigation Bar */}
        <div className="p-4 border-b border-border bg-card">
          <div className="relative">
            <Search
              size={16}
              className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted"
            />
            <input
              type="text"
              placeholder="Search guide topics, workflows (e.g., 'leads', 'calling pools', 'deals', 'contracts', 'parties')..."
              value={searchTerm}
              onChange={(e) => handleSearchChange(e.target.value)}
              className={`w-full pl-10 ${searchTerm ? 'pr-14' : 'pr-4'} py-2.5 rounded-xl border border-border bg-soft text-text placeholder:text-muted text-xs focus:outline-none focus:border-primary focus:bg-card transition`}
              autoFocus
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => handleSearchChange('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted hover:text-text text-xs p-1 cursor-pointer"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        {/* Body Layout */}
        <div className="flex-1 flex flex-col md:flex-row overflow-hidden min-h-[420px]">
          {/* Module Navigation Sidebar */}
          <div className="w-full md:w-64 border-r border-border bg-soft/30 overflow-y-auto p-2 space-y-1 shrink-0 max-h-48 md:max-h-none">
            <div className="px-2 py-1.5 text-[11px] font-bold uppercase tracking-wider text-muted">
              CRM Modules ({filteredModules.length})
            </div>
            {filteredModules.map((m) => {
              const Icon = m.icon;
              const isActive = activeModule?.id === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setActiveModuleId(m.id)}
                  className={`w-full flex items-center justify-between p-2.5 rounded-xl text-xs font-medium transition text-left cursor-pointer ${
                    isActive
                      ? 'bg-primary text-white shadow-xs font-semibold'
                      : 'text-text hover:bg-soft text-muted hover:text-text'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Icon size={16} className={isActive ? 'text-white' : 'text-muted'} />
                    <span className="truncate">{m.title}</span>
                  </div>
                  <ChevronRight
                    size={13}
                    className={`shrink-0 ${isActive ? 'text-white' : 'text-muted opacity-50'}`}
                  />
                </button>
              );
            })}
            {filteredModules.length === 0 && (
              <div className="p-4 text-center text-xs text-muted">
                No matching guide topics found.
              </div>
            )}
          </div>

          {/* Module Content Detail */}
          <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6 bg-card">
            {activeModule ? (
              <>
                {/* Module Title Banner */}
                <div className="border-b border-border pb-4">
                  <div className="flex items-center gap-2 mb-1.5">
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${activeModule.badgeColor}`}
                    >
                      {activeModule.badge}
                    </span>
                    <h3 className="text-lg font-bold text-text">
                      {highlightText(activeModule.title, searchTerm)}
                    </h3>
                  </div>
                  <p className="text-xs text-muted leading-relaxed">
                    {highlightText(activeModule.summary, searchTerm)}
                  </p>
                </div>

                {/* Section Explanations */}
                <div className="space-y-4">
                  {activeModule.sections.map((sec, idx) => (
                    <div
                      key={idx}
                      className="p-4 rounded-xl border border-border bg-soft/40 hover:bg-soft/70 transition"
                    >
                      <h4 className="text-xs font-bold text-text flex items-center gap-2 mb-1.5">
                        <span className="w-5 h-5 rounded-md bg-primary/10 text-primary flex items-center justify-center text-[11px] font-bold">
                          {idx + 1}
                        </span>
                        {highlightText(sec.heading, searchTerm)}
                      </h4>
                      <p className="text-xs text-muted leading-relaxed pl-7">
                        {highlightText(sec.content, searchTerm)}
                      </p>
                    </div>
                  ))}
                </div>

                {/* Pro Tips & Best Practices */}
                {activeModule.tips && activeModule.tips.length > 0 && (
                  <div className="p-4 rounded-xl border border-emerald-500/20 bg-emerald-500/5 space-y-2">
                    <div className="flex items-center gap-2 text-xs font-bold text-emerald-600 dark:text-emerald-400">
                      <Sparkles size={14} />
                      <span>Best Practices & Pro Tips</span>
                    </div>
                    <ul className="space-y-1.5 pl-5 list-disc text-xs text-muted">
                      {activeModule.tips.map((tip, idx) => (
                        <li key={idx} className="leading-relaxed">
                          {highlightText(tip, searchTerm)}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            ) : (
              <div className="h-full flex flex-col items-center justify-center text-center py-12 px-4">
                <Search size={28} className="text-muted/50 mb-3" />
                <p className="text-sm font-semibold text-text">No matching guide topics found</p>
                <p className="text-xs text-muted mt-1 max-w-sm">
                  Try searching for another CRM topic such as leads, tasks, calling pools, deals, contracts, parties, or reports.
                </p>
                <button
                  type="button"
                  onClick={() => handleSearchChange('')}
                  className="mt-4 px-3.5 py-1.5 rounded-xl bg-soft hover:bg-border/60 text-text text-xs font-semibold transition cursor-pointer"
                >
                  Clear Search
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Modal Footer */}
        <div className="px-4 sm:px-6 py-3 border-t border-border bg-soft/50 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-muted">
          <div className="flex items-center gap-2">
            <HelpCircle size={14} className="text-primary" />
            <span>Need dedicated operational assistance? Contact our support team (Mon–Sat, 9 AM – 7 PM IST).</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-xl bg-primary hover:bg-primary-hover text-white text-xs font-semibold transition cursor-pointer shadow-xs"
          >
            Got It, Close Guide
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode;
};

export default UserGuideModal;
