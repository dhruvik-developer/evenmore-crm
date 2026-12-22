import { createContext, createElement, useContext, useState, useMemo, useCallback, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useERP } from '../../context/ERPContext';
import { useAppStore } from '../../stores/appStore';
import { useCrmNotificationDigest } from '../../hooks/useCrmNotificationDigest';
import { useIdleReady, useModuleWhenIdle } from '../../hooks/useIdleReady';
import { canOpenPath } from '../../utils/navAccess';
import { pathOnly } from './notificationRoutes';
import {
  markEventNotificationRead,
  markAllNotificationsRead,
} from '../../services/crmEventNotifications';

const READ_NOTIFS_KEY_PREFIX = 'sweven_read_notif_ids';

function activeJwtClientId() {
  try {
    const token =
      localStorage.getItem('evenmore_auth_token') ||
      sessionStorage.getItem('evenmore_auth_token') ||
      '';
    const part = token.split('.')[1];
    if (!part) return null;
    const json = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')));
    return json?.client_id || null;
  } catch {
    return null;
  }
}

function getReadNotifsKey() {
  try {
    const state = useAppStore.getState();
    const user = state?.currentUser;
    if (!user?.id) return null;
    const tenant = state?.tenant?.id || activeJwtClientId() || user.clientId || user.clientSlug || 'default';
    return `${READ_NOTIFS_KEY_PREFIX}:${tenant}:${user.id}`;
  } catch {
    return null;
  }
}

const FAKE_NOTIF_IDS = new Set([
  'notif-live-low-stock',
  'notif-po-approval-2026-0001',
  'notif-po-approval-fjpo-0001',
  'notif-hr-leave-req',
  'notif-hr-offer-letter',
  'notif-sys-backup',
]);

export function loadReadNotifIds() {
  try {
    if (typeof window === 'undefined') return new Set();
    const key = getReadNotifsKey();
    if (!key) return new Set();
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    const cleaned = (parsed || []).filter((id) => !FAKE_NOTIF_IDS.has(String(id)));
    return new Set(cleaned);
  } catch {
    return new Set();
  }
}

export function saveReadNotifIds(set) {
  try {
    if (typeof window !== 'undefined') {
      const key = getReadNotifsKey();
      if (!key) return;
      const arr = Array.from(set).filter((id) => !FAKE_NOTIF_IDS.has(String(id)));
      localStorage.setItem(key, JSON.stringify(arr.slice(-500)));
    }
  } catch {}
}

function formatNotificationDate(timestamp) {
  if (!timestamp) return 'Today';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return 'Today';

  const now = new Date();
  const isToday =
    date.getDate() === now.getDate() &&
    date.getMonth() === now.getMonth() &&
    date.getFullYear() === now.getFullYear();
  if (isToday) return 'Today';

  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const isYesterday =
    date.getDate() === yesterday.getDate() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getFullYear() === yesterday.getFullYear();
  if (isYesterday) return 'Yesterday';

  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/**
 * Map a client alert's module to the History panel's module filter ids
 * (`NOTIFICATION_MODULES`: crm / system).
 */
function historyModuleOf(n) {
  const m = String(n?.module || 'system').toLowerCase();
  return m === 'crm' ? 'crm' : 'system';
}

const EMPTY_LEAVES = [];

/**
 * The one notification feed for the whole shell: server rows plus the alerts
 * the browser computes (low stock, overdue invoices, delayed projects, ...).
 *
 * It lives in `NotificationsProvider` (mounted once in MainLayout) so the bell,
 * the inbox page and the History tab all read the same list and the same
 * read/dismissed set. It used to be computed by every caller, so the bell and
 * the page disagreed after a "Mark all as read" until a reload, and the count
 * moved with whichever page had loaded which module.
 */
function useNotificationFeedState() {
  const navigate = useNavigate();
  const erp = useERP();
  const crmDigest = useCrmNotificationDigest();
  const alertsReady = useIdleReady();
  const grantedPermissions = useAppStore((s) => s.permissions) || [];
  const currentUser = useAppStore((s) => s.currentUser);
  const activeTenantId = useAppStore((s) => s.tenant?.id);
  const isCustomer = Boolean(
    currentUser?.isCustomer ||
    currentUser?.role?.code === 'CU' ||
    String(currentUser?.role?.name || currentUser?.role || '').toLowerCase() === 'customer'
  );

  const [readIds, setReadIds] = useState(loadReadNotifIds);

  useEffect(() => {
    setReadIds(loadReadNotifIds());
  }, [currentUser?.id, currentUser?.clientId, activeTenantId]);

  // Aggregate ONLY real, live CRM & system operational notifications
  const allNotifications = useMemo(() => {
    const list = [];
    const now = Date.now();

    // Real Server & CRM Event notifications
    (crmDigest.notifications || []).forEach((n) => {
      if (n.audience === 'customer') return;
      const cat = String(n.category || 'crm').toLowerCase();
      if (cat !== 'crm' && cat !== 'system') return;
      const nTime = n.createdAt ? new Date(n.createdAt).getTime() : now;
      list.push({
        id: n.id,
        eventId: n.eventId,
        type: n.tone === 'overdue' ? 'alert' : 'event',
        isAlert: n.tone === 'overdue' || n.tone === 'warning',
        isTask: n.bucket === 'crm-task',
        title: n.title,
        desc: n.desc,
        module: cat,
        moduleLabel: cat === 'crm' ? 'CRM' : 'System',
        tags: [cat === 'crm' ? 'CRM' : 'System'],
        section: 'TODAY',
        dateDisplay: n.time || formatNotificationDate(nTime),
        unread: n.unread,
        path: n.path,
        iconType: 'bell',
        timestamp: nTime,
      });
    });

    // 8. Urgent CRM Task & Allocation Reminders (overdue or due today)
    (crmDigest.reminders || []).forEach((r) => {
      if (r.tone !== 'overdue' && r.tone !== 'today') return;
      const dueTime = r.dueDate instanceof Date ? r.dueDate.getTime() : now;
      list.push({
        id: r.id,
        type: r.tone === 'overdue' ? 'alert' : 'task',
        isAlert: r.tone === 'overdue',
        isTask: true,
        title: r.title,
        desc: `${r.subtitle ? `${r.subtitle} • ` : ''}${r.desc || ''}`.trim(),
        module: 'crm',
        moduleLabel: 'CRM',
        tags: ['CRM', r.tone === 'overdue' ? 'Overdue' : 'Due Today'],
        section: 'TODAY',
        dateDisplay: r.time || formatNotificationDate(dueTime),
        unread: r.unread !== false,
        path: r.path,
        iconType: r.tone === 'overdue' ? 'warning' : 'bell',
        actionText: 'Open',
        timestamp: dueTime,
      });
    });

    // Filter permissions: only show notifications for modules current user can access
    const accessibleItems = list.filter((n) => {
      if (!n.path) return true;
      // Deep links carry `?task=<id>`; the route check reads the path alone.
      return canOpenPath(pathOnly(n.path), grantedPermissions, currentUser);
    });

    // Deduplicate by id or (path + title)
    const seenKeys = new Set();
    const finalItems = [];
    for (const item of accessibleItems) {
      const key = String(item.id || `${item.path}-${item.title}`);
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        finalItems.push(item);
      }
    }

    // Sort: newest timestamp first
    finalItems.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

    // Map unread state
    return finalItems.map((n) => {
      const isRead = readIds.has(String(n.id)) || (n.eventId && readIds.has(String(n.eventId))) || !n.unread;
      return {
        ...n,
        unread: !isRead,
      };
    });
  }, [crmDigest, readIds, grantedPermissions, currentUser, isCustomer]);

  // Read status handlers
  const markAsRead = useCallback((n) => {
    if (!n) return;
    setReadIds((prev) => {
      const next = new Set(prev);
      if (n.id) next.add(String(n.id));
      if (n.eventId) {
        next.add(String(n.eventId));
        markEventNotificationRead(n.eventId);
      }
      saveReadNotifIds(next);
      return next;
    });
  }, []);

  const markAllRead = useCallback(() => {
    setReadIds((prev) => {
      const next = new Set(prev);
      allNotifications.forEach((n) => {
        if (n.id) next.add(String(n.id));
        if (n.eventId) next.add(String(n.eventId));
      });
      saveReadNotifIds(next);
      return next;
    });
    markAllNotificationsRead();
  }, [allNotifications]);

  /**
   * Dismiss the alerts computed in the browser (no server row behind them), so
   * the History tab's "Mark all as read" -- which only reaches server rows --
   * clears the bell too. `module` is a History filter id; 'all' or none
   * dismisses every client alert. Persisted with the read ids (localStorage).
   */
  const dismissClientAlerts = useCallback((module) => {
    setReadIds((prev) => {
      const next = new Set(prev);
      allNotifications.forEach((n) => {
        if (!n.id || n.eventId) return;
        if (module && module !== 'all' && historyModuleOf(n) !== module) return;
        next.add(String(n.id));
      });
      saveReadNotifIds(next);
      return next;
    });
  }, [allNotifications]);

  const clientUnreadCount = useCallback((module) => allNotifications.filter((n) => (
    n.unread && !n.eventId && (!module || module === 'all' || historyModuleOf(n) === module)
  )).length, [allNotifications]);

  const openNotification = useCallback((n) => {
    markAsRead(n);
    if (n.path) {
      navigate(n.path);
    }
  }, [markAsRead, navigate]);

  return useMemo(() => ({
    allNotifications,
    markAsRead,
    markAllRead,
    dismissClientAlerts,
    clientUnreadCount,
    openNotification,
  }), [allNotifications, markAsRead, markAllRead, dismissClientAlerts, clientUnreadCount, openNotification]);
}

const NotificationFeedContext = createContext(null);

const EMPTY_FEED = {
  allNotifications: [],
  markAsRead: () => {},
  markAllRead: () => {},
  dismissClientAlerts: () => {},
  clientUnreadCount: () => 0,
  openNotification: () => {},
};

/** Computes the feed once for everything under it (MainLayout). */
export function NotificationsProvider({ children }) {
  const feed = useNotificationFeedState();
  return createElement(NotificationFeedContext.Provider, { value: feed }, children);
}

/** The shared feed (read state + client alerts) without the list filters. */
export function useNotificationFeed() {
  return useContext(NotificationFeedContext) || EMPTY_FEED;
}

/** The shared feed plus this caller's own search / type / module filters. */
export function useNotifications() {
  const {
    allNotifications: rawNotifications,
    markAsRead,
    markAllRead,
    openNotification,
  } = useNotificationFeed();
  const allNotifications = Array.isArray(rawNotifications) ? rawNotifications : [];
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('all'); // 'all' | 'unread' | 'alerts' | 'tasks'
  const [moduleFilter, setModuleFilter] = useState('all'); // 'all' | 'system' | 'hr' | 'inventory' | ...

  // Overall counts for tabs
  const counts = useMemo(() => {
    const unread = allNotifications.filter((n) => n.unread).length;
    const alerts = allNotifications.filter((n) => n.isAlert || n.type === 'alert').length;
    const tasks = allNotifications.filter((n) => n.isTask || n.type === 'task').length;
    return {
      all: allNotifications.length,
      unread,
      alerts,
      tasks,
    };
  }, [allNotifications]);

  // Module counts for module chips
  const moduleCounts = useMemo(() => {
    const countsMap = { all: allNotifications.length };
    allNotifications.forEach((n) => {
      const m = (n.module || 'system').toLowerCase();
      const normMod = (m === 'hrms') ? 'hr' : m;
      countsMap[normMod] = (countsMap[normMod] || 0) + 1;
    });
    return countsMap;
  }, [allNotifications]);

  // Filtered notifications
  const filteredNotifications = useMemo(() => {
    return allNotifications.filter((n) => {
      // 1. Search Query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matchesTitle = (n.title || '').toLowerCase().includes(q);
        const matchesDesc = (n.desc || '').toLowerCase().includes(q);
        const matchesModule = (n.moduleLabel || n.module || '').toLowerCase().includes(q);
        const matchesTags = (n.tags || []).some((t) => t.toLowerCase().includes(q));
        if (!matchesTitle && !matchesDesc && !matchesModule && !matchesTags) {
          return false;
        }
      }

      // 2. Type Filter (All, Unread, Alerts, Tasks)
      if (typeFilter === 'unread' && !n.unread) return false;
      if (typeFilter === 'alerts' && !(n.isAlert || n.type === 'alert')) return false;
      if (typeFilter === 'tasks' && !(n.isTask || n.type === 'task')) return false;

      // 3. Module Filter (All, System, HR, Inventory, Sales, Purchase, PMS, CRM)
      if (moduleFilter !== 'all') {
        const mod = (n.module || '').toLowerCase();
        const target = moduleFilter.toLowerCase();
        if (target === 'hr' && (mod === 'hr' || mod === 'hrms')) {
          // match
        } else if (target === 'pms' && (mod === 'pms' || mod === 'projects')) {
          // match
        } else if (mod !== target) {
          return false;
        }
      }

      return true;
    });
  }, [allNotifications, searchQuery, typeFilter, moduleFilter]);

  // Grouped by section: TODAY vs EARLIER
  const groupedSections = useMemo(() => {
    const todayItems = [];
    const earlierItems = [];
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

    filteredNotifications.forEach((item) => {
      const itemTime = item.timestamp ? new Date(item.timestamp).getTime() : 0;
      const isToday = item.dateDisplay === 'Today' || item.isLive || itemTime >= startOfToday;
      if (isToday) {
        todayItems.push({ ...item, section: 'TODAY' });
      } else {
        earlierItems.push({ ...item, section: 'EARLIER' });
      }
    });

    const groups = [];
    if (todayItems.length > 0) {
      groups.push({
        id: 'today',
        label: 'TODAY',
        items: todayItems,
      });
    }
    if (earlierItems.length > 0) {
      groups.push({
        id: 'earlier',
        label: 'EARLIER',
        items: earlierItems,
      });
    }
    return groups;
  }, [filteredNotifications]);

  return {
    allNotifications,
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
  };
}
