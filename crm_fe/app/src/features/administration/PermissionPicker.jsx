import React, { useMemo, useState, useRef, useEffect, useCallback } from 'react';
import {
  Briefcase,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  Landmark,
  Layers,
  Menu,
  Package,
  Search,
  ShoppingBag,
  ShoppingCart,
  Sparkles,
  Target,
  UserCheck,
  Users,
  SlidersHorizontal,
  BookOpen,
  TrendingUp,
  ChevronsUpDown,
} from 'lucide-react';

/**
 * The permission catalogue as a checkbox tree: module tabs -> group cards ->
 * permissions. Everything it lists comes from `GET /admin/permissions/`
 * (`modules`), so a permission added on the server shows up here as-is.
 *
 * `selected` is an array of permission ids; `onChange` receives the next one.
 * `inherited` (optional) marks ids that come from the user's role.
 */

// Presentation only — an unknown module simply gets the fallback icon.
const MODULE_ICONS = {
  CRM: Target,
  Staff: Users,
  'Menu Access': Menu,
  Masters: BookOpen,
  'Other Modules': SlidersHorizontal,
};

const GROUP_TONES = [
  'bg-blue-100 text-blue-700',
  'bg-emerald-100 text-emerald-700',
  'bg-amber-100 text-amber-700',
  'bg-purple-100 text-purple-700',
  'bg-rose-100 text-rose-700',
  'bg-indigo-100 text-indigo-700',
  'bg-teal-100 text-teal-700',
];

function idsOf(groups) {
  return (groups || []).flatMap((g) => (g.permissions || []).map((p) => p.id));
}

function text(value) {
  return String(value ?? '').toLowerCase();
}

export function PermissionPicker({ modules = [], selected = [], onChange, readOnly = false, inherited }) {
  // Default to 'ALL' so every permission is shown when viewing or editing a role.
  const [activeModule, setActiveModule] = useState('ALL');
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState({});

  const tabsContainerRef = useRef(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const allIds = useMemo(() => modules.flatMap((m) => idsOf(m.groups)), [modules]);

  // Check scroll position to display/hide left & right arrow scroll buttons
  const checkScroll = useCallback(() => {
    const el = tabsContainerRef.current;
    if (!el) return;
    setCanScrollLeft(el.scrollLeft > 4);
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, []);

  useEffect(() => {
    const el = tabsContainerRef.current;
    if (!el) return;
    checkScroll();
    el.addEventListener('scroll', checkScroll, { passive: true });
    window.addEventListener('resize', checkScroll);
    return () => {
      el.removeEventListener('scroll', checkScroll);
      window.removeEventListener('resize', checkScroll);
    };
  }, [modules, checkScroll]);

  const scrollTabs = (direction) => {
    const el = tabsContainerRef.current;
    if (!el) return;
    const amount = 220;
    el.scrollBy({ left: direction === 'left' ? -amount : amount, behavior: 'smooth' });
  };

  const handleTabsWheel = (e) => {
    const el = tabsContainerRef.current;
    if (!el) return;
    if (e.deltaY) {
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    }
  };

  // While searching, matches from every module are shown together.
  const q = query.trim().toLowerCase();
  const visibleGroups = useMemo(() => {
    if (q) {
      return modules.flatMap((m) =>
        m.groups
          .map((g) => {
            const groupHit = text(g.group).includes(q) || text(m.module).includes(q);
            const permissions = groupHit
              ? g.permissions
              : g.permissions.filter(
                  (p) => text(p.label).includes(q) || text(p.id).includes(q) || text(p.description).includes(q)
                );
            return { ...g, module: m.module, permissions };
          })
          .filter((g) => g.permissions.length > 0)
      );
    }

    if (activeModule === 'ALL' || !activeModule) {
      return modules.flatMap((m) =>
        m.groups.map((g) => ({ ...g, module: m.module }))
      );
    }

    const currentMod = modules.find((m) => m.module === activeModule);
    return (currentMod?.groups || []).map((g) => ({ ...g, module: currentMod.module }));
  }, [q, modules, activeModule]);

  const visibleIds = useMemo(() => idsOf(visibleGroups), [visibleGroups]);

  const setMany = (ids, on) => {
    if (readOnly) return;
    const next = new Set(selected);
    ids.forEach((id) => (on ? next.add(id) : next.delete(id)));

    // Auto-select corresponding module menu permission if a module's permissions are chosen
    const MODULE_MENUS = {
      menu_crm: [
        'view_lead', 'create_lead', 'edit_lead', 'delete_lead', 'move_lead',
        'manage_pipeline', 'create_pipeline', 'edit_pipeline', 'delete_pipeline',
        'view_task', 'create_task', 'edit_task', 'delete_task', 'assign_task', 'manage_task_allocation',
        'view_all_crm_tasks', 'view_own_crm_tasks',
        'manage_calling_pool', 'reassign_crm_task', 'view_calling_report',
        'manage_deals', 'approve_lead', 'approve_deal', 'approve_crm_task',
        'show_crm_dashboard',
      ],
      menu_admin: ['manage_roles', 'view_staff', 'create_staff', 'edit_staff', 'delete_staff', 'reset_staff_password'],
    };

    if (on) {
      Object.entries(MODULE_MENUS).forEach(([menuKey, featureIds]) => {
        if (allIds.includes(menuKey) && featureIds.some((fid) => next.has(fid))) {
          next.add(menuKey);
        }
      });
    }

    // Keep catalogue order so the saved list reads like the screen.
    onChange(allIds.filter((id) => next.has(id)).concat([...next].filter((id) => !allIds.includes(id))));
  };

  const toggleOne = (id) => setMany([id], !selectedSet.has(id));

  const countIn = (ids) => ids.filter((id) => selectedSet.has(id)).length;

  const scopeIds = useMemo(() => {
    if (q) return visibleIds;
    if (activeModule === 'ALL' || !activeModule) return allIds;
    const currentMod = modules.find((m) => m.module === activeModule);
    return idsOf(currentMod?.groups || []);
  }, [q, activeModule, visibleIds, allIds, modules]);

  const scopeLabel = useMemo(() => {
    if (q) return 'matches';
    if (activeModule === 'ALL' || !activeModule) return 'all';
    return activeModule;
  }, [q, activeModule]);

  const areAllCollapsed = useMemo(() => {
    if (!visibleGroups.length) return false;
    return visibleGroups.every((g) => collapsed[`${g.module}::${g.group}`]);
  }, [visibleGroups, collapsed]);

  const toggleCollapseAll = () => {
    const next = {};
    if (!areAllCollapsed) {
      visibleGroups.forEach((g) => {
        next[`${g.module}::${g.group}`] = true;
      });
    }
    setCollapsed(next);
  };

  if (!modules.length) {
    return (
      <div className="text-center py-10 text-xs text-slate-400">
        The permission catalogue could not be loaded.
      </div>
    );
  }

  const allSelectedCount = selected.filter((id) => allIds.includes(id)).length;

  return (
    <div className="space-y-4">
      {/* Module tabs row with visible scrollbar & scroll arrows */}
      <div className="flex flex-col items-stretch border-b border-slate-200 gap-2 pb-1">
        <div className="relative flex items-center min-w-0 w-full order-2">
          {/* Scroll Left Button */}
          {canScrollLeft && (
            <button
              type="button"
              onClick={() => scrollTabs('left')}
              className="absolute left-0 z-20 w-7 h-7 flex items-center justify-center bg-white/95 hover:bg-slate-100 border border-slate-200 rounded-full shadow-md text-slate-600 transition-all cursor-pointer -translate-x-1"
              title="Scroll left"
              aria-label="Scroll permission categories left"
            >
              <ChevronLeft size={16} />
            </button>
          )}

          {/* Wrapped Module Tabs List (no horizontal clipping) */}
          <div
            ref={tabsContainerRef}
            className="flex flex-wrap items-center gap-1.5 py-1.5 min-w-0 flex-1"
          >
            {/* "All Permissions" Tab */}
            <button
              type="button"
              onClick={() => {
                setActiveModule('ALL');
                setQuery('');
              }}
              className={`shrink-0 flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-all whitespace-nowrap cursor-pointer ${
                !q && activeModule === 'ALL'
                  ? 'text-primary border-b-2 border-primary rounded-b-none bg-primary/5 shadow-2xs font-bold'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/70'
              }`}
            >
              <Sparkles size={14} className={!q && activeModule === 'ALL' ? 'text-primary' : 'text-slate-400'} />
              <span>All Permissions</span>
              <span
                className={`ml-1 text-[11px] font-bold px-1.5 py-0.5 rounded-full ${
                  !q && activeModule === 'ALL' ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-500'
                }`}
              >
                {allSelectedCount}/{allIds.length}
              </span>
            </button>

            {/* Individual Module Tabs */}
            {modules.map((m) => {
              const ids = idsOf(m.groups);
              const isActive = !q && activeModule === m.module;
              const Icon = MODULE_ICONS[m.module] || Sparkles;
              const count = countIn(ids);
              return (
                <button
                  key={m.module}
                  type="button"
                  onClick={() => {
                    setActiveModule(m.module);
                    setQuery('');
                  }}
                  className={`shrink-0 flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-all whitespace-nowrap cursor-pointer ${
                    isActive
                      ? 'text-primary border-b-2 border-primary rounded-b-none bg-primary/5 shadow-2xs font-bold'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/70'
                  }`}
                >
                  <Icon size={13} className={isActive ? 'text-primary' : 'text-slate-400'} />
                  <span>{m.module}</span>
                  <span
                    className={`ml-1 text-[11px] font-bold px-1.5 py-0.5 rounded-full ${
                      isActive ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    {count}/{ids.length}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Scroll Right Button */}
          {canScrollRight && (
            <button
              type="button"
              onClick={() => scrollTabs('right')}
              className="absolute right-0 z-20 w-7 h-7 flex items-center justify-center bg-white/95 hover:bg-slate-100 border border-slate-200 rounded-full shadow-md text-slate-600 transition-all cursor-pointer translate-x-1"
              title="Scroll right"
              aria-label="Scroll permission categories right"
            >
              <ChevronRight size={16} />
            </button>
          )}
        </div>

        {/* Search — its own row above the tabs so the scrolling tab strip
            can never slide underneath it. */}
        <div className="relative w-full sm:max-w-xs order-1">
          <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            placeholder="Search all permissions..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-700 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
      </div>

      {/* Selected stats and bulk controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-3 font-semibold text-slate-600">
          <span>
            {allSelectedCount} of {allIds.length} permissions selected
            {q && <span className="font-normal text-slate-400"> · {visibleIds.length} matching “{query.trim()}”</span>}
          </span>
          {visibleGroups.length > 1 && (
            <button
              type="button"
              onClick={toggleCollapseAll}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-blue-600 transition-colors cursor-pointer"
            >
              <ChevronsUpDown size={13} />
              <span>{areAllCollapsed ? 'Expand all' : 'Collapse all'}</span>
            </button>
          )}
        </div>

        {!readOnly && (
          <div className="flex flex-wrap items-center gap-1.5">
            {/* With no module or search narrowing the list the scope is
                everything, and these would repeat "Select all / Clear all"
                (BUG-056). */}
            {scopeLabel !== 'all' && (
              <>
                <button
                  type="button"
                  onClick={() => setMany(scopeIds, true)}
                  disabled={!scopeIds.length}
                  className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
                >
                  Select {scopeLabel}
                </button>
                <button
                  type="button"
                  onClick={() => setMany(scopeIds, false)}
                  disabled={!countIn(scopeIds)}
                  className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
                >
                  Clear {scopeLabel}
                </button>
                <span className="w-px h-4 bg-slate-200 mx-0.5" />
              </>
            )}
            <button
              type="button"
              onClick={() => setMany(allIds, true)}
              className="px-2.5 py-1 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 font-semibold text-blue-700 cursor-pointer"
            >
              Select all
            </button>
            <button
              type="button"
              onClick={() => setMany(allIds, false)}
              disabled={!selected.length}
              className="px-2.5 py-1 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 font-semibold text-rose-600 disabled:opacity-40 cursor-pointer"
            >
              Clear all
            </button>
          </div>
        )}
      </div>

      {/* Group cards list */}
      <div className="space-y-3.5">
        {visibleGroups.length === 0 ? (
          <div className="text-center py-10 text-xs text-slate-400 bg-slate-50/50 rounded-2xl border border-dashed border-slate-200">
            No matching permissions found.
          </div>
        ) : (
          visibleGroups.map((group, index) => {
            const key = `${group.module}::${group.group}`;
            const Icon = MODULE_ICONS[group.module] || Sparkles;
            const ids = group.permissions.map((p) => p.id);
            const selectedCount = countIn(ids);
            const allOn = ids.length > 0 && selectedCount === ids.length;
            const isCollapsed = Boolean(collapsed[key]) && !q;

            return (
              <div key={key} className="border border-slate-200 rounded-2xl bg-white overflow-hidden shadow-2xs transition-all hover:border-slate-300">
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 p-3.5 bg-slate-50/60 border-b border-slate-100">
                  <div className="flex items-center gap-3 min-w-0 flex-1 basis-[220px]">
                    <div
                      className={`w-9 h-9 shrink-0 rounded-xl flex items-center justify-center ${
                        GROUP_TONES[index % GROUP_TONES.length]
                      }`}
                    >
                      <Icon size={18} />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h4 className="text-xs md:text-sm font-bold text-slate-800 leading-tight truncate">
                          {group.group}
                        </h4>
                        <span className="shrink-0 px-2 py-0.5 rounded-md text-[11px] font-bold bg-slate-200/70 text-slate-700">
                          {group.module}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        {group.permissions.length} {group.permissions.length === 1 ? 'permission' : 'permissions'} in this group
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                    {!readOnly && (
                      <label className="flex items-center gap-1.5 font-medium text-slate-600 cursor-pointer select-none hover:text-slate-900">
                        <input
                          type="checkbox"
                          checked={allOn}
                          onChange={() => setMany(ids, !allOn)}
                          className="w-3.5 h-3.5 rounded text-blue-600 focus:ring-blue-500 border-slate-300 cursor-pointer"
                        />
                        <span>Select All</span>
                      </label>
                    )}
                    <span className="text-[11px] font-semibold text-slate-500 whitespace-nowrap bg-slate-100 px-2 py-0.5 rounded-full">
                      {selectedCount} of {ids.length} selected
                    </span>
                    <button
                      type="button"
                      onClick={() => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }))}
                      className="text-slate-400 hover:text-slate-700 p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer"
                      title={isCollapsed ? 'Expand group' : 'Collapse group'}
                      aria-label={`${isCollapsed ? 'Expand' : 'Collapse'} ${group.group}`}
                      aria-expanded={!isCollapsed}
                    >
                      {isCollapsed ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
                    </button>
                  </div>
                </div>

                {!isCollapsed && (
                  <div className="p-3.5 grid grid-cols-[repeat(auto-fill,minmax(min(100%,220px),1fr))] gap-2.5">
                    {group.permissions.map((perm) => {
                      const isChecked = selectedSet.has(perm.id);
                      const fromRole = inherited?.has(perm.id);
                      return (
                        <label
                          key={perm.id}
                          title={perm.description || perm.id}
                          className={`flex items-center gap-2.5 p-2.5 rounded-xl border transition-all select-none ${
                            readOnly ? 'cursor-default' : 'cursor-pointer'
                          } ${
                            isChecked
                              ? 'bg-[var(--primary)] border-[var(--primary)] text-white shadow-2xs font-medium'
                              : 'bg-slate-50/50 border-slate-200/80 text-slate-700 hover:bg-slate-100 hover:border-slate-300'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            disabled={readOnly}
                            onChange={() => toggleOne(perm.id)}
                            className={`w-4 h-4 rounded border-slate-300 focus:ring-0 cursor-pointer ${
                              isChecked ? 'accent-white text-blue-600' : 'text-blue-600'
                            }`}
                          />
                          <span className="text-xs truncate flex-1">{perm.label}</span>
                          {fromRole && (
                            <span
                              className={`text-[11px] font-bold uppercase tracking-wide px-1 rounded ${
                                isChecked ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-600'
                              }`}
                            >
                              role
                            </span>
                          )}
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

/** id -> label, for showing permission chips outside the picker. */
export function permissionLabels(modules) {
  const map = {};
  (modules || []).forEach((m) =>
    (m.groups || []).forEach((g) =>
      (g.permissions || []).forEach((p) => {
        map[p.id] = p.label;
      })
    )
  );
  return map;
}

export default PermissionPicker;
