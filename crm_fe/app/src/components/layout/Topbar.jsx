import React, { useState, useRef, useEffect, useMemo } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import {
  Search,
  Plus,
  Bell,
  CalendarDays,
  Settings,
  ChevronDown,
  Command,
  CheckCircle2,
  AlertTriangle,
  Building,
  FilePlus,
  ShoppingCart,
  ReceiptIndianRupee as Receipt,
  UserPlus,
  Layers,
  Inbox,
  Menu,
  Clock,
  Coffee,
  LogOut,
  ArrowRight,
  Loader2,
  Target,
  Package,
  FolderKanban,
  Users,
  Landmark,
  MessagesSquare,
  Sun,
  Moon,
} from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { canOpenPath, canUse } from '../../utils/navAccess';
import { useERP } from '../../context/ERPContext';
import { CompanyAvatar, useCompanyBrand } from '../common/CompanyBrand';
import { useNotifications } from '../../features/notifications/useNotifications';
import { NotificationDropdown } from '../../features/notifications/NotificationDropdown';
import { IS_MAC, SEARCH_SHORTCUT } from '../../utils/platform';
import { chatService } from '../../services/chatService';
import { onRealtime } from '../../services/realtime';
import TopbarPunchWidget from './TopbarPunchWidget';

// The bell groups notifications by the module they come from, in this order.
const NOTIF_MODULES = [
  { id: 'crm', label: 'CRM', icon: Target, link: '/crm/tasks', chip: 'bg-violet-500/10 text-violet-600 border-violet-500/20 dark:text-violet-300' },
  { id: 'inventory', label: 'Inventory', icon: Package, chip: 'bg-orange-500/10 text-orange-600 border-orange-500/20 dark:text-orange-300' },
  { id: 'system', label: 'System', icon: Bell, chip: 'bg-slate-500/10 text-slate-600 border-slate-500/20 dark:text-slate-300' },
];
const NOTIF_MODULE_PATHS = [
  ['/crm', 'crm'], ['/products', 'inventory'],
];

/** The module a notification belongs to: its link first, then the server's category. */
function notificationModule(n) {
  const cat = String(n.category || '').toLowerCase();
  if (NOTIF_MODULES.some((m) => m.id === cat)) return cat;
  const path = String(n.path || '');
  const hit = NOTIF_MODULE_PATHS.find(([prefix]) => path === prefix || path.startsWith(`${prefix}/`));
  if (hit) return hit[1];
  return 'system';
}

const QUICK_ACTIONS = [
  // `permission` is the create right the target form needs; the page itself
  // must also be open to the role (navAccess.canOpenPath).
  { label: 'Create New Lead', path: '/crm/leads', permission: 'create_lead', icon: UserPlus, color: 'text-blue-600 bg-blue-100 dark:text-blue-400 dark:bg-blue-900/30' },
  { label: 'Add Product', path: '/products', permission: ['view_inventory', 'manage_items', 'view_crm', 'manage_leads'], icon: Layers, color: 'text-rose-600 bg-rose-100 dark:text-rose-400 dark:bg-rose-900/30' },
];

export default function Topbar() {
  const navigate = useNavigate();
  const globalSearch = useAppStore((s) => s.globalSearch);
  const setGlobalSearch = useAppStore((s) => s.setGlobalSearch);
  const setCommandPaletteOpen = useAppStore((s) => s.setCommandPaletteOpen);
  const mobileSidebarOpen = useAppStore((s) => s.mobileSidebarOpen);
  const toggleMobileSidebar = useAppStore((s) => s.toggleMobileSidebar);
  const theme = useAppStore((s) => s.theme) || 'light';
  const toggleTheme = useAppStore((s) => s.toggleTheme);

  const [isQuickAddOpen, setIsQuickAddOpen] = useState(false);
  const [isNotifOpen, setIsNotifOpen] = useState(false);
  const [isPunchOpen, setIsPunchOpen] = useState(false);
  const [chatUnreadCount, setChatUnreadCount] = useState(0);

  const quickAddRef = useRef(null);
  const notifRef = useRef(null);

  const currentUser = useAppStore((s) => s.currentUser);
  const isCustomer = Boolean(
    currentUser?.isCustomer ||
    currentUser?.role?.code === 'CU' ||
    String(currentUser?.role?.name || currentUser?.role || '').toLowerCase() === 'customer'
  );
  const grantedPermissions = useAppStore((s) => s.permissions);
  const planFeatures = useAppStore((s) => s.planFeatures);
  const quickActions = useMemo(() => {
    if (isCustomer) return [];
    const granted = grantedPermissions || [];
    return QUICK_ACTIONS.filter(
      (a) => canUse(a.permission, granted) && canOpenPath(a.path, granted, currentUser, planFeatures)
    );
  }, [grantedPermissions, isCustomer, currentUser, planFeatures]);

  const erp = useERP();
  const brand = useCompanyBrand();

  // Unified notifications: the alert list is computed once, in
  // NotificationsProvider (MainLayout), so the bell matches every page.
  const notificationsState = useNotifications();
  const totalUnreadCount = notificationsState.counts.unread;

  const canUseChat = !isCustomer && Boolean(currentUser?.id) && canOpenPath('/crm/chat', grantedPermissions, currentUser, planFeatures);
  const canUsePunch = !isCustomer && Boolean(currentUser?.id) && canOpenPath('/hrms/attendance/daily', grantedPermissions, currentUser, planFeatures);

  useEffect(() => {
    if (!canUseChat) {
      setChatUnreadCount(0);
      return undefined;
    }
    let active = true;
    const refreshChatUnread = async () => {
      try {
        const res = await chatService.listRooms();
        if (!active) return;
        const count = (res?.rooms || []).reduce(
          (sum, r) => sum + (Number(r.unreadCount) || 0),
          0
        );
        setChatUnreadCount(count);
      } catch {
        // ignore
      }
    };
    refreshChatUnread();
    const offActivity = onRealtime('chat:activity', refreshChatUnread);
    const offRead = onRealtime('chat:read', refreshChatUnread);
    const offRoom = onRealtime('chat:room_changed', refreshChatUnread);
    return () => {
      active = false;
      offActivity();
      offRead();
      offRoom();
    };
  }, [canUseChat]);

  const storeShowToast = useAppStore((s) => s.showToast || s.setToast);
  const showToast = erp?.showToast || storeShowToast;

  // Close popovers on click outside or Escape
  useEffect(() => {
    function handleClickOutside(event) {
      if (quickAddRef.current && !quickAddRef.current.contains(event.target)) setIsQuickAddOpen(false);
      if (notifRef.current && !notifRef.current.contains(event.target)) {
        setIsNotifOpen(false);
      }
    }
    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        setIsQuickAddOpen(false);
        setIsNotifOpen(false);
        setIsPunchOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);



  return (
    <header className="topbar">
      {/* Mobile / tablet navigation toggle (below lg only) */}
      <button
        type="button"
        onClick={toggleMobileSidebar}
        className="topbar-hamburger"
        aria-label={mobileSidebarOpen ? 'Close navigation' : 'Open navigation'}
        aria-expanded={mobileSidebarOpen}
        title="Menu"
      >
        <Menu size={18} />
      </button>

      {/* Compact search trigger (phones only) — opens the Command Palette */}
      <button
        type="button"
        onClick={() => setCommandPaletteOpen(true)}
        className="top-search-compact"
        aria-label={`Search (${SEARCH_SHORTCUT})`}
        title="Search"
      >
        <Search size={16} />
      </button>

      {/* Client company chip (wide screens; the sidebar shows it below lg) */}
      {brand.name && (
        <div
          className="hidden xl:flex items-center gap-2 h-9 pl-1 pr-3 rounded-xl border border-border bg-card shrink-0 max-w-[220px]"
          title={brand.legalName && brand.legalName !== brand.name ? `${brand.name} — ${brand.legalName}` : brand.name}
        >
          <CompanyAvatar name={brand.name} logo={brand.logo} size={28} rounded="rounded-lg" />
          <span className="text-[13px] font-semibold text-text truncate">{brand.name}</span>
        </div>
      )}

      {/* Search Input Bar */}
      <label className="top-search cursor-pointer" onClick={() => setCommandPaletteOpen(true)}>
        <Search size={15} className="top-search-ico shrink-0 text-muted" />
        <input
          type="text"
          placeholder="Search records, deals..."
          aria-label={`Search records, contacts, deals (${SEARCH_SHORTCUT})`}
          value={globalSearch}
          onChange={(e) => {
            setGlobalSearch(e.target.value);
            setCommandPaletteOpen(true);
          }}
          onClick={() => setCommandPaletteOpen(true)}
          className="w-full min-w-0 bg-transparent text-xs focus:outline-none cursor-pointer text-text"
        />
        <kbd className="hidden sm:inline-flex items-center gap-0.5 whitespace-nowrap shrink-0 px-1.5 py-0.5 text-[11px] font-mono rounded" style={{ background: 'var(--card)', border: '1px solid var(--border)', color: 'var(--muted)' }}>
          {IS_MAC ? <><Command size={10} />K</> : 'Ctrl K'}
        </kbd>
      </label>

      {/* Right Actions Cluster */}
      <div className="top-actions flex items-center gap-2 shrink-0">

        {/* Quick Add Menu — only the create actions this role can use */}
        {quickActions.length > 0 && (
        <div className="relative" ref={quickAddRef}>
          <button
            type="button"
            onClick={() => {
              setIsQuickAddOpen(!isQuickAddOpen);
              setIsNotifOpen(false);
              setIsPunchOpen(false);
            }}
            className="h-9 px-3 rounded-xl bg-primary hover:bg-primary-hover text-white flex items-center gap-1.5 text-xs font-bold shadow-xs transition cursor-pointer"
            aria-label="Quick Create Record"
            title="Create New Record"
          >
            <Plus size={15} strokeWidth={2.5} />
            <span className="hidden sm:inline">New</span>
          </button>

          {isQuickAddOpen && (
            <div className="top-dropdown-menu w-56 p-2 animate-in fade-in zoom-in-95 duration-150 shadow-xl">
              <div className="px-2 py-1.5 text-[11px] font-bold uppercase tracking-wider text-muted">
                Quick Actions
              </div>
              <div className="space-y-0.5">
                {quickActions.map((action, idx) => {
                  const Icon = action.icon;
                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        navigate(action.path);
                        setIsQuickAddOpen(false);
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs font-medium transition cursor-pointer text-text hover:bg-soft"
                    >
                      <div className={`w-6 h-6 rounded-lg flex items-center justify-center ${action.color}`}>
                        <Icon size={13} />
                      </div>
                      <span>{action.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
        )}

        {/* Harmonized Icon Buttons Cluster */}
        <div className="flex items-center gap-1.5 pl-1">
          {/* Dark / Light Theme Toggle */}
          <button
            type="button"
            onClick={toggleTheme}
            className="w-9 h-9 rounded-xl border border-border bg-card hover:bg-soft text-text flex items-center justify-center transition cursor-pointer shadow-2xs"
            aria-label={theme === 'light' ? 'Switch to Dark Mode' : 'Switch to Light Mode'}
            title={theme === 'light' ? 'Switch to Dark Mode' : 'Switch to Light Mode'}
          >
            {theme === 'light' ? <Moon size={16} /> : <Sun size={16} className="text-amber-400" />}
          </button>

          {/* Unified Notifications Button & Dropdown */}
          <div className="relative" ref={notifRef}>
            <button
              type="button"
              onClick={() => {
                setIsNotifOpen(!isNotifOpen);
                setIsQuickAddOpen(false);
                setIsPunchOpen(false);
              }}
              className="w-9 h-9 rounded-xl border border-border bg-card hover:bg-soft text-text flex items-center justify-center transition cursor-pointer relative shadow-2xs"
              aria-label={totalUnreadCount > 0 ? `Notifications & Reminders (${totalUnreadCount} unread)` : 'Notifications & Reminders'}
              title="Notifications & Reminders"
            >
              <Bell size={16} />
              {totalUnreadCount > 0 && (
                <span className="topbar-count-badge" aria-hidden="true">
                  {totalUnreadCount > 99 ? '99+' : totalUnreadCount}
                </span>
              )}
            </button>

            {isNotifOpen && (
              <NotificationDropdown
                notificationsState={notificationsState}
                onClose={() => setIsNotifOpen(false)}
                onViewAll={() => {
                  setIsNotifOpen(false);
                  navigate('/notifications');
                }}
              />
            )}
          </div>

          {canUsePunch && (
            <TopbarPunchWidget
              currentUser={currentUser}
              showToast={showToast}
              isOpen={isPunchOpen}
              onToggle={() => {
                setIsPunchOpen(!isPunchOpen);
                setIsNotifOpen(false);
                setIsQuickAddOpen(false);
              }}
              onClose={() => setIsPunchOpen(false)}
            />
          )}

          {!isCustomer && (
            <>
              {/* Live Chat Shortcut */}
              {canUseChat && (
                <Link
                  to="/crm/chat"
                  className="w-9 h-9 rounded-xl border border-border bg-card hover:bg-soft text-text flex items-center justify-center transition relative shadow-2xs"
                  aria-label={chatUnreadCount > 0 ? `Live Chat (${chatUnreadCount} unread)` : 'Live Chat'}
                  title="Live Chat"
                >
                  <MessagesSquare size={16} />
                  {chatUnreadCount > 0 && (
                    <span className="topbar-count-badge" aria-hidden="true">
                      {chatUnreadCount > 99 ? '99+' : chatUnreadCount}
                    </span>
                  )}
                </Link>
              )}

              {/* Messages & Tasks Shortcut */}
              {canOpenPath('/crm/tasks', grantedPermissions, currentUser, planFeatures) && (
                <Link
                  to="/crm/tasks"
                  className="w-9 h-9 rounded-xl border border-border bg-card hover:bg-soft text-text hidden sm:flex items-center justify-center transition shadow-2xs"
                  aria-label="Tasks & Activities"
                  title="Tasks & Activities"
                >
                  <Inbox size={16} />
                </Link>
              )}

              {/* Settings Shortcut */}
              {canOpenPath('/administration/settings', grantedPermissions, currentUser, planFeatures) && (
                <Link
                  to="/administration/settings"
                  className="w-9 h-9 rounded-xl border border-border bg-card hover:bg-soft text-text hidden sm:flex items-center justify-center transition shadow-2xs"
                  aria-label="System Settings"
                  title="System Settings"
                >
                  <Settings size={16} />
                </Link>
              )}
            </>
          )}
        </div>
      </div>
    </header>
  );
}
