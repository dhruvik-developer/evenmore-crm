import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Briefcase, Search, ArrowRight, CalendarDays, UserRound, FolderOpen } from 'lucide-react';
import { useCrmStore } from '../../../stores/crmStore';
import { PageLoadingSkeleton } from '../../../components/common/PageLoadingSkeleton';

function formatDate(value) {
  if (!value) return 'Not specified';
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value);
  return Number.isNaN(d.getTime())
    ? value
    : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

const STATUS_BADGES = {
  Planning: 'bg-slate-100 text-slate-700 border-slate-200',
  Active: 'bg-blue-50 text-blue-700 border-blue-200',
  'In Progress': 'bg-blue-50 text-blue-700 border-blue-200',
  Completed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  'On Hold': 'bg-amber-50 text-amber-700 border-amber-200',
  Cancelled: 'bg-rose-50 text-rose-700 border-rose-200',
};

export default function ProjectsPage() {
  const projects = useCrmStore((s) => s.projects) || [];
  const status = useCrmStore((s) => s.status);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('All');

  const statuses = useMemo(() => {
    const set = new Set(projects.map((p) => p.status).filter(Boolean));
    return ['All', ...Array.from(set)];
  }, [projects]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return projects.filter((p) => {
      if (statusFilter !== 'All' && p.status !== statusFilter) return false;
      if (!q) return true;
      return (
        String(p.name || '').toLowerCase().includes(q) ||
        String(p.projectNumber || '').toLowerCase().includes(q) ||
        String(p.customerName || p.companyName || '').toLowerCase().includes(q) ||
        String(p.projectManager || p.ownerName || '').toLowerCase().includes(q)
      );
    });
  }, [projects, search, statusFilter]);

  if (!status?.loaded && !status?.error && projects.length === 0) {
    return <PageLoadingSkeleton />;
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-text tracking-tight flex items-center gap-2">
            <Briefcase size={22} className="text-primary" />
            Projects
          </h1>
          <p className="text-xs text-muted mt-0.5">
            Track CRM projects converted from won deals and monitor delivery timelines.
          </p>
        </div>
        <Link
          to="/crm/deals"
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-border bg-card hover:bg-soft text-xs font-semibold text-text transition-colors self-start sm:self-auto"
        >
          <span>View Deals Pipeline</span>
          <ArrowRight size={14} />
        </Link>
      </div>

      <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between bg-card border border-border rounded-xl p-3">
        <div className="relative flex-1 max-w-md">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by project #, name, customer, or manager..."
            className="w-full h-9 pl-9 pr-3 rounded-lg border border-border bg-soft text-xs text-text focus:outline-none focus:border-primary"
          />
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {statuses.map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                statusFilter === st
                  ? 'bg-primary text-white'
                  : 'bg-soft text-muted hover:text-text'
              }`}
            >
              {st}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="bg-card border border-border rounded-2xl p-10 text-center space-y-2">
          <FolderOpen size={30} className="mx-auto text-muted" />
          <h2 className="text-sm font-bold text-text">No projects found</h2>
          <p className="text-xs text-muted max-w-md mx-auto">
            {projects.length === 0
              ? 'Projects are created from Won deals in the Deals pipeline.'
              : 'Try adjusting your search or status filter.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filtered.map((project) => {
            const badgeClass = STATUS_BADGES[project.status] || 'bg-slate-100 text-slate-700 border-slate-200';
            return (
              <Link
                key={project.id}
                to={`/crm/projects/${encodeURIComponent(project.id)}`}
                className="group bg-card border border-border hover:border-primary/40 rounded-2xl p-4 shadow-xs hover:shadow-md transition-all flex flex-col justify-between gap-3"
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-primary bg-primary/10 px-2 py-0.5 rounded-md">
                      {project.projectNumber || `PRJ-${project.id}`}
                    </span>
                    <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${badgeClass}`}>
                      {project.status || 'Active'}
                    </span>
                  </div>
                  <h3 className="text-sm font-bold text-text group-hover:text-primary transition-colors line-clamp-2">
                    {project.name || 'Untitled Project'}
                  </h3>
                  {(project.customerName || project.companyName) && (
                    <p className="text-xs text-muted truncate">
                      {project.customerName || project.companyName}
                    </p>
                  )}
                </div>

                <div className="pt-3 border-t border-border-subtle flex items-center justify-between text-[11px] text-muted gap-2">
                  <span className="inline-flex items-center gap-1 truncate">
                    <UserRound size={12} />
                    {project.projectManager || project.ownerName || 'Unassigned'}
                  </span>
                  <span className="inline-flex items-center gap-1 shrink-0">
                    <CalendarDays size={12} />
                    {formatDate(project.expectedEndDate || project.startDate)}
                  </span>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
