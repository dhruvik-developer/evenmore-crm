import React from 'react';
import {
  Bell,
  Search,
  X,
  SlidersHorizontal,
  User,
  Package,
  ShoppingCart,
  FolderKanban,
  Target,
  CheckCheck,
  CheckCircle2,
  ArrowLeft,
} from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useNotifications } from './useNotifications';
import { NotificationCard } from './NotificationCard';
import NotificationHistoryPanel from './NotificationHistoryPanel';
import NotificationPreferencesPanel from './NotificationPreferencesPanel';

const PAGE_TABS = [
  { id: 'inbox', label: 'Inbox' },
  { id: 'history', label: 'History' },
  { id: 'preferences', label: 'Preferences' },
];

export default function NotificationsPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const pageTab = PAGE_TABS.some((t) => t.id === searchParams.get('tab')) ? searchParams.get('tab') : 'inbox';
  const setPageTab = (id) => {
    const next = new URLSearchParams(searchParams);
    if (id === 'inbox') next.delete('tab'); else next.set('tab', id);
    setSearchParams(next, { replace: true });
  };
  const notificationsState = useNotifications();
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

  const typeTabs = [
    { id: 'all', label: 'All', count: counts.all },
    { id: 'unread', label: 'Unread', count: counts.unread },
    { id: 'alerts', label: 'Alerts', count: counts.alerts },
    { id: 'tasks', label: 'Tasks', count: counts.tasks },
  ];

  const moduleDefs = [
    { id: 'all', label: 'All Modules', icon: SlidersHorizontal },
    { id: 'crm', label: 'CRM', icon: Target },
    { id: 'system', label: 'System', icon: Bell },
  ];

  const visibleModules = moduleDefs.filter((m) => {
    if (m.id === 'all') return true;
    return (moduleCounts[m.id] || 0) > 0;
  });

  return (
    <div className="p-4 sm:p-6 max-w-4xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b border-border">
        <div>
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="inline-flex items-center gap-1.5 text-xs text-muted hover:text-text font-medium mb-1 cursor-pointer"
          >
            <ArrowLeft size={14} />
            <span>Back</span>
          </button>
          <h1 className="text-xl sm:text-2xl font-extrabold text-text flex items-center gap-2.5">
            <Bell size={22} className="text-primary" />
            <span>Notifications & Alerts</span>
          </h1>
          <p className="text-xs text-muted mt-0.5">
            System notices, approval requests, live stock alerts, and organizational updates.
          </p>
        </div>

        {pageTab === 'inbox' && counts.unread > 0 && (
          <button
            type="button"
            onClick={markAllRead}
            className="self-start sm:self-auto inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl border border-primary/20 bg-primary/10 text-primary hover:bg-primary/20 text-xs font-bold transition cursor-pointer"
          >
            <CheckCheck size={14} />
            <span>Mark all as read</span>
          </button>
        )}
      </div>

      <div className="flex items-center gap-1 border-b border-border" role="tablist" aria-label="Notification views">
        {PAGE_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={pageTab === t.id}
            onClick={() => setPageTab(t.id)}
            className={`px-3.5 py-2 -mb-px border-b-2 text-xs font-semibold transition cursor-pointer ${
              pageTab === t.id ? 'border-[var(--primary)] text-primary' : 'border-transparent text-muted hover:text-text'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {pageTab === 'history' && <NotificationHistoryPanel />}
      {pageTab === 'preferences' && <NotificationPreferencesPanel />}

      {pageTab === 'inbox' && (<>
      {/* Control Bar: Search + Filter Tabs */}
      <div className="bg-card border border-border rounded-2xl p-4 space-y-3.5 shadow-2xs">
        {/* Search Input */}
        <div className="relative">
          <Search
            size={16}
            className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted pointer-events-none"
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search title, text, person or module"
            className="w-full pl-9 pr-9 py-2.5 rounded-xl bg-page border border-border text-xs sm:text-sm text-text placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted hover:text-text cursor-pointer"
            >
              <X size={14} />
            </button>
          )}
        </div>

        {/* Row 1: Segmented Type Filter Tabs */}
        <div className="p-1 rounded-xl bg-soft flex items-center justify-between text-xs gap-1 sm:max-w-md overflow-x-auto scrollbar-none" role="tablist" aria-label="Notification type">
          {typeTabs.map((tab) => {
            const isActive = typeFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => setTypeFilter(tab.id)}
                className={`flex-1 shrink-0 whitespace-nowrap flex items-center justify-center gap-1.5 py-1.5 px-2.5 sm:px-3 rounded-lg text-xs font-semibold transition cursor-pointer ${
                  isActive
                    ? 'bg-card text-text shadow-2xs font-bold'
                    : 'text-muted hover:text-text font-medium'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`min-w-4.5 h-4.5 px-1.5 rounded-full text-[11px] font-bold flex items-center justify-center ${
                    isActive
                      ? 'bg-primary text-white'
                      : 'bg-soft text-muted border border-border'
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Row 2: Module Chips Bar */}
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pt-1">
          {visibleModules.map((mod) => {
            const isActive = moduleFilter === mod.id;
            const Icon = mod.icon;
            const count = mod.id === 'all' ? counts.all : (moduleCounts[mod.id] || 0);

            return (
              <button
                key={mod.id}
                type="button"
                aria-pressed={isActive}
                onClick={() => setModuleFilter(mod.id)}
                className={`shrink-0 flex items-center gap-1.5 h-8 px-3 rounded-full text-xs border transition cursor-pointer ${
                  isActive
                    ? 'bg-[var(--primary)] border-[var(--primary)] text-white font-bold shadow-2xs'
                    : 'bg-card border border-border text-muted hover:text-text hover:bg-soft font-medium'
                }`}
              >
                <Icon size={13} className={isActive ? 'text-white' : 'text-muted'} />
                <span>{mod.label}</span>
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[11px] font-bold ${
                    isActive
                      ? 'bg-white/20 text-white'
                      : 'bg-soft text-muted border border-border'
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Notifications Groups */}
      <div className="space-y-6">
        {groupedSections.length > 0 ? (
          groupedSections.map((group) => (
            <div key={group.id} className="space-y-3">
              <div className="flex items-center gap-2 py-1">
                <span className="text-xs font-bold uppercase tracking-wider text-muted">
                  {group.label}
                </span>
                <span className="w-5 h-5 rounded-full bg-soft border border-border text-[11px] font-bold text-muted flex items-center justify-center">
                  {group.items.length}
                </span>
                <div className="h-px bg-border flex-1 ml-1" />
              </div>

              <div className="grid grid-cols-1 gap-2.5">
                {group.items.map((item) => (
                  <NotificationCard
                    key={item.id}
                    notification={item}
                    onOpen={openNotification}
                    onMarkRead={markAsRead}
                  />
                ))}
              </div>
            </div>
          ))
        ) : (
          <div className="bg-card border border-border rounded-2xl py-14 px-4 text-center flex flex-col items-center justify-center gap-2.5">
            <CheckCircle2 size={36} className="text-muted/50" />
            <h3 className="text-sm font-bold text-text">No notifications found</h3>
            <p className="text-xs text-muted max-w-sm">
              {searchQuery
                ? `No notifications matched "${searchQuery}". Try broadening your search or resetting filters.`
                : 'You are all caught up! No active notifications or alerts in this view.'}
            </p>
            {(searchQuery || typeFilter !== 'all' || moduleFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setTypeFilter('all');
                  setModuleFilter('all');
                }}
                className="mt-2 text-xs font-semibold text-primary hover:underline cursor-pointer"
              >
                Reset all filters
              </button>
            )}
          </div>
        )}
      </div>
      </>)}
    </div>
  );
}
