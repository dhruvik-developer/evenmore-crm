import React from 'react';
import {
  Search,
  X,
  SlidersHorizontal,
  Bell,
  User,
  Package,
  Layers,
  ShoppingCart,
  FolderKanban,
  Target,
  ArrowRight,
  CheckCheck,
  Settings2,
  CheckCircle2,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { NotificationCard } from './NotificationCard';

export function NotificationDropdown({
  notificationsState,
  onClose,
  onViewAll,
}) {
  const {
    filteredNotifications,
    groupedSections,
    counts,
    moduleCounts,
    searchQuery,
    setSearchQuery,
    typeFilter,
    setTypeFilter,
    moduleFilter,
    setModuleFilter,
    markAsRead,
    markAllRead,
    openNotification,
  } = notificationsState;

  // Tabs for the primary filter bar
  const typeTabs = [
    { id: 'all', label: 'All', count: counts.all },
    { id: 'unread', label: 'Unread', count: counts.unread },
    { id: 'alerts', label: 'Alerts', count: counts.alerts },
    { id: 'tasks', label: 'Tasks', count: counts.tasks },
  ];

  // Module chip definitions (only current project modules)
  const moduleDefs = [
    { id: 'all', label: 'All', icon: SlidersHorizontal },
    { id: 'crm', label: 'CRM', icon: Target },
    { id: 'system', label: 'System', icon: Bell },
  ];

  // Only display modules that actually have items > 0, plus All
  const visibleModules = moduleDefs.filter((m) => {
    if (m.id === 'all') return true;
    return (moduleCounts[m.id] || 0) > 0;
  });

  const handleOpenItem = (n) => {
    openNotification(n);
    if (onClose) onClose();
  };

  const navigate = useNavigate();
  const openPreferences = () => {
    navigate('/notifications?tab=preferences');
    if (onClose) onClose();
  };

  const handleViewAllClick = () => {
    if (onViewAll) {
      onViewAll();
    }
    if (onClose) onClose();
  };

  return (
    <div
      className="top-dropdown-menu w-[385px] sm:w-[420px] p-4 bg-white dark:bg-card border border-blue-100 dark:border-border rounded-3xl shadow-2xl animate-in fade-in zoom-in-95 duration-150 text-slate-800 dark:text-slate-100 select-none z-50 flex flex-col max-h-[calc(100vh-80px)] sm:max-h-[640px]"
      role="dialog"
      aria-label="Notification Center"
    >
      {/* 1. Top Search Bar */}
      <div className="relative mb-3 shrink-0">
        <Search
          size={15}
          className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
        />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search title, text, person or module"
          className="w-full pl-9 pr-8 py-2 rounded-2xl bg-white dark:bg-card border border-blue-100/90 dark:border-border text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition shadow-2xs"
        />
        {searchQuery ? (
          <button
            type="button"
            onClick={() => setSearchQuery('')}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer p-0.5"
            title="Clear search"
          >
            <X size={13} />
          </button>
        ) : null}
      </div>

      {/* 2. Top Segmented Filter Tabs: All | Unread | Alerts | Tasks */}
      <div className="p-1 rounded-2xl bg-slate-100/80 dark:bg-soft/70 flex items-center justify-between text-xs gap-1 mb-2.5 shrink-0">
        {typeTabs.map((tab) => {
          const isActive = typeFilter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setTypeFilter(tab.id)}
              className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-xl text-xs font-semibold transition cursor-pointer ${
                isActive
                  ? 'bg-white dark:bg-card text-slate-800 dark:text-slate-100 shadow-2xs font-bold'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 font-medium'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`min-w-4.5 h-4.5 px-1 rounded-full text-[11px] font-bold flex items-center justify-center transition-colors ${
                  isActive
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-200/80 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* 3. Module Filter Chips Bar */}
      {/* Chips wrap onto a second line instead of scrolling out of view behind
          a hidden scrollbar, which cut off "Projects 14" and "Mark all read"
          (BUG-079). */}
      <div className="flex flex-wrap items-center gap-1.5 pb-1 mb-2.5 shrink-0">
        {visibleModules.map((mod) => {
          const isActive = moduleFilter === mod.id;
          const Icon = mod.icon;
          const count = mod.id === 'all' ? counts.all : (moduleCounts[mod.id] || 0);

          return (
            <button
              key={mod.id}
              type="button"
              onClick={() => setModuleFilter(mod.id)}
              className={`shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs transition cursor-pointer ${
                isActive
                  ? 'bg-blue-600 text-white font-bold shadow-xs'
                  : 'bg-white dark:bg-card border border-slate-200/90 dark:border-border text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-soft font-medium shadow-2xs'
              }`}
            >
              <Icon size={12} strokeWidth={isActive ? 2.5 : 2} className={isActive ? 'text-white' : 'text-slate-500 dark:text-slate-400'} />
              <span>{mod.label}</span>
              <span
                className={`px-1.5 py-0.2 rounded-full text-[11px] font-bold ${
                  isActive
                    ? 'bg-blue-700/90 text-white'
                    : 'bg-slate-100 dark:bg-soft text-slate-500 dark:text-slate-400 border border-slate-200/60 dark:border-border'
                }`}
              >
                {count}
              </span>
            </button>
          );
        })}

        {/* Mark All Read Action if Unread items exist */}
        {counts.unread > 0 && (
          <button
            type="button"
            onClick={markAllRead}
            className="ml-auto shrink-0 text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer px-1.5 py-1 whitespace-nowrap"
            title="Mark all notifications as read"
          >
            Mark all read
          </button>
        )}
      </div>

      {/* 4. Scrollable Notifications List */}
      <div className="flex-1 overflow-y-auto space-y-3 pr-1 -mr-1 min-h-[160px] max-h-[380px] sm:max-h-[420px]">
        {groupedSections.length > 0 ? (
          groupedSections.map((group) => (
            <div key={group.id} className="space-y-1.5">
              {/* Section Header: e.g. TODAY 1 ──────── */}
              <div className="flex items-center gap-2 py-1">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  {group.label}
                </span>
                <span className="w-5 h-5 rounded-full bg-slate-100 dark:bg-soft border border-slate-200/60 dark:border-border text-[11px] font-bold text-slate-500 dark:text-slate-400 flex items-center justify-center">
                  {group.items.length}
                </span>
                <div className="h-px bg-slate-200/70 dark:bg-border/60 flex-1 ml-1" />
              </div>

              {/* Items in this section */}
              <div className="space-y-2">
                {group.items.map((item) => (
                  <NotificationCard
                    key={item.id}
                    notification={item}
                    onOpen={handleOpenItem}
                    onMarkRead={markAsRead}
                  />
                ))}
              </div>
            </div>
          ))
        ) : (
          <div className="py-10 text-center flex flex-col items-center justify-center gap-2 text-slate-400">
            <CheckCircle2 size={28} className="text-slate-300 dark:text-slate-600" />
            <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
              No notifications found
            </p>
            <p className="text-[11px] text-slate-400">
              {searchQuery
                ? `No results matching "${searchQuery}"`
                : 'All caught up! No notifications in this category.'}
            </p>
            {(searchQuery || typeFilter !== 'all' || moduleFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setTypeFilter('all');
                  setModuleFilter('all');
                }}
                className="mt-1 text-xs font-semibold text-blue-600 hover:underline cursor-pointer"
              >
                Reset filters
              </button>
            )}
          </div>
        )}
      </div>

      {/* 5. Footer Bar */}
      <div className="flex items-center justify-between pt-3 border-t border-slate-100 dark:border-border/60 text-xs text-slate-400 dark:text-slate-500 mt-2 shrink-0">
        <button
          type="button"
          onClick={openPreferences}
          className="inline-flex items-center gap-1 text-[12px] font-semibold text-slate-500 dark:text-slate-400 hover:text-blue-600 cursor-pointer"
          title="Notification preferences"
        >
          <Settings2 size={12} />
          <span>Preferences</span>
        </button>
        <button
          type="button"
          onClick={handleViewAllClick}
          className="flex items-center gap-1.5 px-3.5 py-1 rounded-full border border-slate-200 dark:border-border bg-white dark:bg-card hover:bg-slate-50 dark:hover:bg-soft text-slate-700 dark:text-slate-200 font-semibold text-xs shadow-2xs transition cursor-pointer"
        >
          <span>View all</span>
          <ArrowRight size={12} />
        </button>
      </div>
    </div>
  );
}
