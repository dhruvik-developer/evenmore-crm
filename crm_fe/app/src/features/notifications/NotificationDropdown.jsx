import React, { useMemo, useState } from 'react';
import {
  Search,
  X,
  ArrowRight,
  Settings2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'motion/react';
import { dropdownVariants } from '../../components/ui/motionPresets';
import { NotificationCard } from './NotificationCard';

export function NotificationDropdown({
  notificationsState,
  onClose,
  onViewAll,
}) {
  const {
    filteredNotifications,
    searchQuery,
    setSearchQuery,
    typeFilter,
    setTypeFilter,
    moduleFilter,
    setModuleFilter,
    markAsRead,
    markAllRead,
    openNotification,
    allNotifications,
  } = notificationsState;

  const [showMore, setShowMore] = useState(false);

  const startOfToday = useMemo(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  }, []);

  const isTodayItem = (item) => {
    const itemTime = item.timestamp ? new Date(item.timestamp).getTime() : 0;
    return item.dateDisplay === 'Today' || item.isLive || itemTime >= startOfToday;
  };

  // Topbar primary feed: only today's notifications and unread notifications.
  const primaryPool = useMemo(
    () => (allNotifications || []).filter((item) => isTodayItem(item) || item.unread),
    [allNotifications, startOfToday]
  );

  const counts = useMemo(() => ({
    all: primaryPool.length,
    unread: primaryPool.filter((n) => n.unread).length,
    alerts: primaryPool.filter((n) => n.isAlert || n.type === 'alert').length,
    tasks: primaryPool.filter((n) => n.isTask || n.type === 'task').length,
  }), [primaryPool]);

  // Split currently filtered items into primary (today/unread) and "more" (older read).
  const { primaryGroups, otherItems } = useMemo(() => {
    const todayItems = [];
    const earlierUnreadItems = [];
    const moreItems = [];

    (filteredNotifications || []).forEach((item) => {
      if (isTodayItem(item)) {
        todayItems.push({ ...item, section: 'TODAY' });
      } else if (item.unread) {
        earlierUnreadItems.push({ ...item, section: 'UNREAD EARLIER' });
      } else {
        moreItems.push({ ...item, section: 'MORE' });
      }
    });

    const groups = [];
    if (todayItems.length > 0) {
      groups.push({ id: 'today', label: 'TODAY', items: todayItems });
    }
    if (earlierUnreadItems.length > 0) {
      groups.push({ id: 'earlier-unread', label: 'UNREAD EARLIER', items: earlierUnreadItems });
    }

    return { primaryGroups: groups, otherItems: moreItems };
  }, [filteredNotifications, startOfToday]);

  // Tabs for the primary filter bar
  const typeTabs = [
    { id: 'all', label: 'All', count: counts.all },
    { id: 'unread', label: 'Unread', count: counts.unread },
    { id: 'alerts', label: 'Alerts', count: counts.alerts },
    { id: 'tasks', label: 'Tasks', count: counts.tasks },
  ];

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
    <motion.div
      variants={dropdownVariants}
      initial="hidden"
      animate="visible"
      exit="exit"
      className="top-dropdown-menu w-[385px] sm:w-[420px] p-4 bg-white dark:bg-card border border-blue-100 dark:border-border rounded-3xl shadow-2xl text-slate-800 dark:text-slate-100 select-none z-50 flex flex-col max-h-[calc(100vh-80px)] sm:max-h-[640px]"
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

      {/* 3. Mark All Read Action if Unread items exist */}
      {counts.unread > 0 && (
        <div className="flex items-center justify-end pb-1 mb-2 shrink-0">
          <button
            type="button"
            onClick={markAllRead}
            className="shrink-0 text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer px-1.5 py-0.5 whitespace-nowrap"
            title="Mark all notifications as read"
          >
            Mark all read
          </button>
        </div>
      )}

      {/* 4. Scrollable Notifications List */}
      <div className="flex-1 overflow-y-auto space-y-3 pr-1 -mr-1 min-h-[160px] max-h-[380px] sm:max-h-[420px]">
        {primaryGroups.length > 0 || (showMore && otherItems.length > 0) ? (
          <>
            {primaryGroups.map((group) => (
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
            ))}

            {otherItems.length > 0 && (
              <div className="space-y-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowMore((prev) => !prev)}
                  className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl border border-slate-200/80 dark:border-border bg-slate-50/80 dark:bg-soft/60 hover:bg-slate-100/90 dark:hover:bg-soft text-xs font-semibold text-slate-600 dark:text-slate-300 transition cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <span className="uppercase tracking-wider text-[11px] font-bold">More</span>
                    <span className="min-w-5 h-5 px-1.5 rounded-full bg-slate-200/80 dark:bg-slate-700 text-[11px] font-bold text-slate-600 dark:text-slate-300 flex items-center justify-center">
                      {otherItems.length}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                    {showMore ? 'Hide' : 'Show earlier'}
                    {showMore ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                  </span>
                </button>

                {showMore && (
                  <div className="space-y-2">
                    {otherItems.map((item) => (
                      <NotificationCard
                        key={item.id}
                        notification={item}
                        onOpen={handleOpenItem}
                        onMarkRead={markAsRead}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        ) : (
          <div className="py-10 text-center flex flex-col items-center justify-center gap-2 text-slate-400">
            <CheckCircle2 size={28} className="text-slate-300 dark:text-slate-600" />
            <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
              No notifications found
            </p>
            <p className="text-[11px] text-slate-400">
              {searchQuery
                ? `No results matching "${searchQuery}"`
                : 'All caught up! No notifications for today or unread.'}
            </p>
            {otherItems.length > 0 && (
              <button
                type="button"
                onClick={() => setShowMore(true)}
                className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:underline cursor-pointer"
              >
                <span>Show {otherItems.length} in More</span>
                <ChevronDown size={13} />
              </button>
            )}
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
    </motion.div>
  );
}
