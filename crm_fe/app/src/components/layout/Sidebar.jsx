import { useEffect, useRef, useState, useMemo } from 'react';
import { NavLink, Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Home,
  Target,
  Users,
  ShoppingCart,
  Truck,
  Package,
  Layers,
  Factory,
  Puzzle,
  Landmark,
  Wallet,
  UserCheck,
  BarChart3,
  Settings,
  ChevronDown,
  ChevronRight,
  Infinity as InfinityIcon,
  Building2,
  Network,
  Award,
  FileText,
  FileSpreadsheet,
  ReceiptIndianRupee as Receipt,
  ArrowDownLeft,
  RotateCcw,
  Boxes,
  MapPin,
  ArrowLeftRight,
  Link2,
  Wrench,
  AlertTriangle,
  PieChart,
  CalendarCheck,
  ListChecks,
  ClipboardList,
  UserPlus,
  GraduationCap,
  TrendingUp,
  Shield,
  MessagesSquare,
  Send,
  User,
  ShieldCheck,
  PackageCheck, // [PHASE-2B] Goods ReceiptIndianRupee as Receipt (GRN) nav icon
  Calendar,
  Sliders,
  Search,
  X,
  BookOpen,
  Check,
  LogOut,
  Lock,
  KeyRound,
  ExternalLink,
  Clock,
  MessageCircle,
  Percent,
  Cpu,
  Tag,
  Gift,
  RefreshCw,
  Sun,
  Moon,
} from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { useERP } from '../../context/ERPContext';
import { CompanyAvatar, useCompanyBrand } from '../common/CompanyBrand';
import { useModuleWhenIdle } from '../../hooks/useIdleReady';
import { UserGuideModal } from '../common/UserGuideModal';
import ChangePasswordModal from '../../features/auth/ChangePasswordModal';
import RenewPlanModal from '../common/RenewPlanModal';
import { logout } from '../../services/authService';
import { filterNavByPermission, canOpenPath, canUseDashboard, isTenantAdmin } from '../../utils/navAccess';

const EMPTY_LIST = [];

// ── Navigation Structure ──────────────────────────────────────
const NAV = [
  { label: 'CRM Dashboard', icon: Home, to: '/crm/dashboard' },
  { label: 'CRM Reports', icon: PieChart, to: '/crm/reports' },
  {
    label: 'Leads',
    icon: Target,
    children: [
      { label: 'Leads', to: '/crm/leads', dot: true },
      { label: 'Lead Create Form', to: '/crm/leads/forms' },
      { label: 'Lead Tasks Master', to: '/crm/leads/tasks-master' },
      { label: 'Lead Stage Tasks', to: '/crm/leads/stage-tasks' },
    ],
  },
  {
    label: 'Tasks',
    icon: ListChecks,
    children: [
      { label: 'Tasks List', to: '/crm/tasks' },
      { label: 'Task Allocation', to: '/crm/tasks/allocation' },
      { label: 'Calling Pools', to: '/crm/tasks/calling-pools' },
      { label: 'Calling Report', to: '/crm/tasks/calling-report' },
    ],
  },
  { label: 'Calendar', icon: Calendar, to: '/crm/calendar' },
  { label: 'Live Chat', icon: MessagesSquare, to: '/crm/chat' },
  { label: 'User Tracking', icon: Users, to: '/crm/user-allocation' },
  { label: 'Deals', icon: TrendingUp, to: '/crm/deals' },
  { label: 'Contracts', icon: FileText, to: '/crm/contracts' },
  { label: 'Greeting Templates', icon: Gift, to: '/crm/greetings' },
  { label: 'Integrations', icon: Link2, to: '/crm/integrations' },

  {
    label: 'Parties',
    icon: Building2,
    to: '/parties',
  },

  {
    label: 'Product Inventory',
    icon: Boxes,
    to: '/products',
  },

  {
    label: 'Administration',
    menu: 'menu_admin',
    icon: Shield,
    children: [
      { label: 'Users', to: '/administration/users' },
      { label: 'Roles', to: '/administration/roles' },
      { label: 'Departments', to: '/administration/departments' },
      { label: 'Custom Fields', to: '/administration/custom-fields' },
      { label: 'Support Tickets', to: '/administration/support-tickets' },
      { label: 'Webhooks', to: '/settings/webhooks' },
      { label: 'System Settings', to: '/administration/settings' },
    ],
  },
  {
    label: 'HR',
    icon: UserCheck,
    children: [
      { label: 'Staff', to: '/staff' },
      { label: 'Daily Attendance', to: '/hrms/attendance/daily' },
      { label: 'Attendance Report', to: '/hrms/attendance/report' },
      { label: 'Leave', to: '/hrms/leave' },
    ],
  },
];

// Flatten all defined navigation paths to compute accurate specificity
function collectNavPaths(items) {
  const paths = [];
  function walk(list) {
    for (const item of list) {
      if (item.to) paths.push(item.to);
      if (item.children) walk(item.children);
    }
  }
  walk(items);
  return paths;
}

const ALL_NAV_PATHS = collectNavPaths(NAV);

function isRouteActive(targetPath, currentPath) {
  if (!targetPath) return false;
  // 1. Exact match
  if (currentPath === targetPath) return true;

  // 2. Prefix match only if no other nav item matches currentPath more specifically
  if (currentPath.startsWith(targetPath + '/')) {
    // If an exact match exists in the navigation tree for currentPath, then prefix match is false
    const exactMatchExists = ALL_NAV_PATHS.some((p) => p === currentPath);
    if (exactMatchExists) return false;

    // Otherwise, check if this is the longest matching prefix
    const matchingPrefixes = ALL_NAV_PATHS.filter(
      (p) => currentPath === p || currentPath.startsWith(p + '/')
    );
    // Sort descending by path length
    matchingPrefixes.sort((a, b) => (b?.length ?? 0) - (a?.length ?? 0));
    return matchingPrefixes[0] === targetPath;
  }

  return false;
}

// ── Filter navigation tree recursively by search query ──────
function filterNavTree(items, query) {
  if (!query || !query.trim()) return items;
  const q = query.toLowerCase().trim();

  function filterItem(item) {
    const labelMatch = String(item.label ?? '').toLowerCase().includes(q);

    if (item.children) {
      const filteredChildren = item.children
        .map(filterItem)
        .filter(Boolean);

      if (labelMatch || filteredChildren.length > 0) {
        return {
          ...item,
          children: filteredChildren.length > 0 ? filteredChildren : item.children,
          forceOpen: true,
        };
      }
      return null;
    }

    return labelMatch ? item : null;
  }

  return items.map(filterItem).filter(Boolean);
}

const SIDEBAR_SCROLL_KEY = 'evenmore_sidebar_scroll';

// ── Sub-item (leaf node) ────────────────────────────────────
// ── Nav count badge ─────────────────────────────────────────
// Defaults to the original blue pill; `color` (hex) opts a row into its own
// tone, e.g. the red used by the PMS Delay Center.
function NavBadge({ count, color }) {
  if (!count) return null;

  if (!color) {
    return (
      <span className="ml-auto px-1.5 py-0.2 text-[11px] font-bold rounded-full bg-blue-500/20 text-blue-300 border border-blue-400/30">
        {count}
      </span>
    );
  }

  return (
    <span
      className="ml-auto px-1.5 py-0.2 text-[11px] font-bold rounded-full border"
      style={{ background: `${color}33`, color, borderColor: `${color}4d` }}
    >
      {count}
    </span>
  );
}

function SubItem({ item, depth = 1, badges = {} }) {
  const location = useLocation();
  const currentPath = location.pathname;
  const isExact = currentPath === item.to;
  const isFormBuilderAlias =
    item.label === 'Lead Create Form' &&
    (currentPath === '/crm/leads/forms' || currentPath === '/crm/leads/form-builder' || currentPath === '/crm/leads/create-form');
  const isPrefix = Boolean(item.to && currentPath.startsWith(item.to + '/'));
  const hasBetterMatch =
    isPrefix &&
    (isFormBuilderAlias ||
      ALL_NAV_PATHS.some(
        (p) =>
          p &&
          p !== item.to &&
          (currentPath === p || (currentPath.startsWith(p + '/') && p.length > (item.to?.length ?? 0)))
      ) ||
      (item.to === '/crm/leads' &&
        (currentPath === '/crm/leads/forms' ||
          currentPath === '/crm/leads/form-builder' ||
          currentPath === '/crm/leads/create-form')));
  const isActive = isFormBuilderAlias || isExact || (isPrefix && !hasBetterMatch);
  const count = item.badgeKey ? (badges?.[item.badgeKey] ?? 0) : 0;
  const Icon = item.icon;

  // Icon leaves (e.g. CRM > Dashboard, Sales > Proforma Invoices, etc.) render like nav row with icon
  if (Icon && item.to) {
    return (
      <NavLink
        to={item.to}
        end
        title={item.label}
        className={({ isActive: navActive }) =>
          `sub-group-row${isActive || navActive ? ' active section-active' : ''}`
        }
      >
        <Icon size={16} strokeWidth={2} className="nav-ico" />
        <span className="nav-txt">{item.label}</span>
        <NavBadge count={count} color={item.badgeColor} />
      </NavLink>
    );
  }

  return (
    <NavLink
      to={item.to || '#'}
      end
      title={item.label}
      className={({ isActive: navActive }) =>
        `sub-item${isActive || navActive ? ' active section-active' : ''}`
      }
    >
      <span className="sub-dot" />
      <span className="sub-label">{item.label}</span>
      <NavBadge count={count} color={item.badgeColor} />
    </NavLink>
  );
}

// ── Sub-list (group of sub-items) ───────────────────────────
function SubList({ items, depth = 1, badges }) {
  const isDeep = depth >= 2;
  return (
    <div className={isDeep ? 'sub-list-deep' : 'sub-list'}>
      {(items || []).map((item) => {
        if (item.children) {
          return (
            <ExpandableRow key={item.label} item={item} depth={depth} badges={badges} />
          );
        }
        return <SubItem key={item.label} item={item} depth={depth} badges={badges} />;
      })}
    </div>
  );
}

// ── Expandable group row ────────────────────────────────────
function ExpandableRow({ item, depth = 0, badges = {} }) {
  const location = useLocation();
  const [open, setOpen] = useState(Boolean(item.defaultOpen));
  const Icon = item.icon;

  // Auto-open if a child route is active
  const isChildActive = item.children?.some(
    (c) => (c.to && (location.pathname === c.to || location.pathname.startsWith(c.to + '/'))) ||
      (c.children?.some((sub) => sub.to && (location.pathname === sub.to || location.pathname.startsWith(sub.to + '/'))))
  );

  useEffect(() => {
    if (isChildActive) {
      setOpen(true);
    }
  }, [isChildActive]);

  const isActive = item.to && (location.pathname === item.to || location.pathname.startsWith(item.to + '/'));

  if (item.to && !item.children) {
    // Simple root nav row (direct link like Parties, Reports)
    return (
      <NavLink
        to={item.to}
        end
        title={item.label}
        className={({ isActive: directActive }) =>
          `nav-row${directActive || isActive ? ' section-active' : ''}`
        }
      >
        {Icon && <Icon size={18} strokeWidth={1.9} className="nav-ico" />}
        <span className="nav-txt">{item.label}</span>
      </NavLink>
    );
  }

  const isRoot = depth === 0;
  const groupCount = item.badgeKey ? (badges?.[item.badgeKey] ?? 0) : 0;

  return (
    <div className="nav-group">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={item.label}
        className={
          isRoot
            ? `nav-row${isChildActive ? ' parent-active' : isActive ? ' section-active' : ''}`
            : `sub-group-row${isChildActive ? ' parent-active' : ''}`
        }
      >
        {Icon && <Icon size={isRoot ? 18 : 16} strokeWidth={1.9} className="nav-ico" />}
        <span className="nav-txt">{item.label}</span>
        <NavBadge count={groupCount} color={item.badgeColor} />
        {item.children && (
          <span className="nav-chev">
            {open ? <ChevronDown size={isRoot ? 14 : 12} /> : <ChevronRight size={isRoot ? 14 : 12} />}
          </span>
        )}
      </button>
      {open && item.children && (
        <SubList items={item.children} depth={depth + 1} badges={badges} />
      )}
    </div>
  );
}

// ── Sidebar ─────────────────────────────────────────────────
export default function Sidebar() {
  const navigate = useNavigate();
  const setMobileSidebarOpen = useAppStore((s) => s.setMobileSidebarOpen);
  const currentUser = useAppStore((s) => s.currentUser);
  const theme = useAppStore((s) => s.theme) || 'light';
  const setTheme = useAppStore((s) => s.setTheme);
  const [isGuideOpen, setIsGuideOpen] = useState(false);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [isChangePasswordOpen, setIsChangePasswordOpen] = useState(false);
  const [isRenewOpen, setIsRenewOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const profileRef = useRef(null);
  const navScrollRef = useRef(null);
  const { pathname } = useLocation();

  // Hide what the server would refuse (UX only -- the API is the real gate).
  const permissions = useAppStore((s) => s.permissions);
  const planFeatures = useAppStore((s) => s.planFeatures);
  const tenantSubscription = useAppStore((s) => s.tenantSubscription);
  const allowedIntegrations = useAppStore((s) => s.allowedIntegrations);
  const isCustomer = Boolean(
    currentUser?.isCustomer ||
    currentUser?.role?.code === 'CU' ||
    String(currentUser?.role?.name || currentUser?.role || '').toLowerCase() === 'customer'
  );

  const permittedNav = useMemo(() => {
    let list = filterNavByPermission(NAV, permissions || [], currentUser, planFeatures, allowedIntegrations);
    const userCanUseDashboard = canUseDashboard(currentUser, permissions || []);
    if (!userCanUseDashboard) {
      list = list.filter((item) => item.to !== '/dashboard');
    }
    if (isCustomer) {
      // Customer role should only see customer-facing navigation (Track Orders & Estimates)
      list = list.filter((item) => item.to === '/customer/projects' || item.to === '/customer/estimates');
    } else {
      // Internal staff (Admin, PM, Employee) already have Customer Tracking under PMS (Projects).
      // Hide the customer portal shortcuts to avoid duplicate highlighted menu items.
      list = list.filter((item) => item.to !== '/customer/projects' && item.to !== '/customer/estimates');
    }
    return list;
  }, [permissions, isCustomer, currentUser, planFeatures, allowedIntegrations]);
  const filteredNav = useMemo(
    () => filterNavTree(permittedNav, searchQuery),
    [permittedNav, searchQuery],
  );

  useEffect(() => {
    function handleClickOutside(e) {
      if (profileRef.current && !profileRef.current.contains(e.target)) {
        setIsProfileOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Client (tenant) identity for the workspace card.
  const brand = useCompanyBrand();
  const badges = { zone: 0, faulty: 0 };

  // Keep the nav scroll position across reloads (the sidebar itself stays
  // mounted across in-app navigation, so it keeps it there on its own).
  useEffect(() => {
    const el = navScrollRef.current;
    if (!el) return undefined;
    try {
      const saved = Number(sessionStorage.getItem(SIDEBAR_SCROLL_KEY));
      if (saved > 0) el.scrollTop = saved;
    } catch { /* storage unavailable */ }
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        try { sessionStorage.setItem(SIDEBAR_SCROLL_KEY, String(Math.round(el.scrollTop))); } catch { /* ignore */ }
      });
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('scroll', onScroll);
    };
  }, []);

  // Bring the active item into view on load and on every route change -- but
  // only when it is outside the visible part of the list, so a click on a
  // visible item never makes the list jump. Two frames: the parent groups
  // auto-open in an effect, so the active row renders one commit later.
  useEffect(() => {
    if (searchQuery) return undefined;
    let f2 = 0;
    const f1 = requestAnimationFrame(() => {
      f2 = requestAnimationFrame(() => {
        const box = navScrollRef.current;
        if (!box) return;
        const active =
          box.querySelector('.sub-item.active, .sub-group-row.active') ||
          box.querySelector('.nav-row.section-active') ||
          box.querySelector('.nav-row.parent-active');
        if (!active) return;
        const b = box.getBoundingClientRect();
        const r = active.getBoundingClientRect();
        const pad = 12;
        if (r.top < b.top + pad) {
          box.scrollTop -= b.top + pad - r.top;
        } else if (r.bottom > b.bottom - pad) {
          box.scrollTop += r.bottom - (b.bottom - pad);
        }
      });
    });
    return () => {
      cancelAnimationFrame(f1);
      cancelAnimationFrame(f2);
    };
  }, [pathname, searchQuery, filteredNav]);

  // Mobile drawer: any link inside the sidebar dismisses it (including a
  // re-click on the current route, which does not change the pathname).
  function handleNavClick(e) {
    if (e.target.closest?.('a[href]')) setMobileSidebarOpen(false);
  }

  return (
    <>
    <aside className="sidebar" onClick={handleNavClick}>
      <div className="side-top" ref={navScrollRef}>
        {/* Brand Header */}
        <div className="brand-block">
          <Link to="/crm/dashboard" className="brand-left">
            <img
              src="/evenmore-logo-horizontal-white.png"
              alt="Evenmore Infotech"
              className="h-8 w-auto max-w-full object-contain object-left hover:opacity-90 transition-opacity"
            />
          </Link>
          {/* Mobile drawer close (below lg only) */}
          <button
            type="button"
            className="brand-menu sidebar-mobile-close"
            onClick={() => setMobileSidebarOpen(false)}
            aria-label="Close navigation"
            title="Close navigation"
          >
            <X size={18} />
          </button>
        </div>

        {/* Client workspace — the company this user works for (Evenmore,
            the app's author, keeps the logo above). */}
        {brand.name && (
          <div
            className="mx-1 mb-2.5 flex items-center gap-2.5 rounded-xl border border-white/10 bg-white/[0.06] px-2.5 py-2"
            title={brand.legalName && brand.legalName !== brand.name ? `${brand.name} — ${brand.legalName}` : brand.name}
          >
            <CompanyAvatar name={brand.name} logo={brand.logo} size={32} />
            <div className="min-w-0">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-400 leading-tight">Workspace</p>
              <p className="text-[13px] font-semibold text-white leading-snug truncate">{brand.name}</p>
            </div>
          </div>
        )}

        {/* Search Bar Above Navigation */}
        <div className="px-1 pb-2.5 pt-0.5">
          <div className="relative flex items-center bg-white/[0.12] border border-white/20 rounded-xl focus-within:border-blue-400/90 focus-within:bg-white/[0.22] focus-within:ring-1 focus-within:ring-blue-500/35 transition-all">
            <Search size={14} className="ml-2.5 text-slate-300 shrink-0 pointer-events-none" />
            <input
              type="text"
              placeholder="Search tabs & menus..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-transparent text-xs text-white placeholder:text-slate-500 py-2 pl-2 pr-7 focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 text-slate-300 hover:text-white p-0.5 rounded transition cursor-pointer"
                title="Clear search"
              >
                <X size={13} />
              </button>
            )}
          </div>
        </div>

        {/* Navigation */}
        <nav className="side-nav pb-4" aria-label="Primary navigation">
          {filteredNav.length > 0 ? (
            filteredNav.map((item) => (
              <ExpandableRow key={item.label} item={item} depth={0} badges={badges} />
            ))
          ) : (
            <div className="px-3 py-6 text-center text-xs text-slate-400">
              {searchQuery.trim() ? (
                <>
                  <p>No tabs match &ldquo;{searchQuery}&rdquo;</p>
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="mt-2 text-blue-400 hover:underline text-[11px] cursor-pointer"
                  >
                    Clear filter
                  </button>
                </>
              ) : (
                <p>No modules available for your role.</p>
              )}
            </div>
          )}
        </nav>
      </div>

      {/* Tenant Plan Remaining Days & Renew Option (admins only) */}
      {!isCustomer && isTenantAdmin(currentUser) && tenantSubscription && (
        <div className="mx-1 mb-2 px-2.5 py-2 rounded-xl bg-white/[0.06] border border-white/10 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 truncate">
              {tenantSubscription.planName || 'Plan'}
            </p>
            {tenantSubscription.isExpired ? (
              <p className="text-[11px] font-bold text-rose-400 truncate">
                Expired (0 days left)
              </p>
            ) : tenantSubscription.isInExtraTime ? (
              <p className="text-[11px] font-bold text-amber-300 truncate">
                Extra Time: {tenantSubscription.remainingDays}d left
              </p>
            ) : tenantSubscription.remainingDays != null ? (
              <p
                className={`text-[11px] font-bold truncate ${
                  tenantSubscription.remainingDays <= 7
                    ? 'text-amber-300'
                    : 'text-emerald-300'
                }`}
              >
                {tenantSubscription.remainingDays}{' '}
                {tenantSubscription.remainingDays === 1 ? 'day' : 'days'} left
              </p>
            ) : (
              <p className="text-[11px] font-bold text-emerald-300 truncate">
                Active Plan
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => setIsRenewOpen(true)}
            className={`shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer transition ${
              tenantSubscription.pendingRenewalRequest
                ? 'bg-amber-500/20 text-amber-200 border border-amber-400/30 hover:bg-amber-500/30'
                : 'bg-blue-500/25 text-blue-200 border border-blue-400/30 hover:bg-blue-500/40'
            }`}
            title={
              tenantSubscription.pendingRenewalRequest
                ? 'Renewal request pending SuperAdmin confirmation'
                : 'Send plan renewal request to SuperAdmin'
            }
          >
            <RefreshCw size={11} />
            {tenantSubscription.pendingRenewalRequest ? 'Pending' : 'Renew'}
          </button>
        </div>
      )}

      {/* Sticky Bottom User Profile Widget */}
      <div className="pt-2 px-1 pb-1 mt-auto border-t border-white/10 relative" ref={profileRef}>
        <button
          type="button"
          onClick={() => setIsProfileOpen(!isProfileOpen)}
          className="w-full flex items-center justify-between p-2 rounded-xl hover:bg-white/10 transition cursor-pointer text-left group"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-blue-600 to-indigo-500 text-white font-bold text-xs flex items-center justify-center shrink-0 shadow-xs ring-1 ring-white/20">
              {currentUser?.initials || '—'}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-bold text-white truncate leading-tight">
                {currentUser?.name || 'Signed out'}
              </p>
              <p className="text-[11px] text-slate-400 truncate leading-tight mt-0.5">
                {currentUser?.role || ''}
              </p>
            </div>
          </div>
          <ChevronDown
            size={14}
            className={`text-slate-400 group-hover:text-white transition-transform duration-150 ${isProfileOpen ? 'rotate-180' : ''}`}
          />
        </button>

        {/* Rich Theme-Adaptive Profile Popup Menu */}
        {isProfileOpen && (
          <div className="absolute bottom-full left-1 right-1 mb-2 p-3 rounded-2xl bg-[#0f172a]/95 border border-white/20 text-white shadow-2xl z-50 animate-in fade-in slide-in-from-bottom-2 duration-150 backdrop-blur-xl ring-1 ring-black/40">
            {/* User Profile Header */}
            <div className="flex items-center gap-3 pb-3 border-b border-white/10 mb-2.5">
              <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-blue-600 to-indigo-500 text-white font-black text-sm flex items-center justify-center shrink-0 shadow-md ring-2 ring-white/20">
                {currentUser?.initials || '—'}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-1">
                  <p className="text-xs font-bold truncate text-white">{currentUser?.name || 'Signed out'}</p>
                  <span className="flex items-center gap-1 text-[11px] font-semibold text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded-full border border-emerald-500/20 shrink-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    Online
                  </span>
                </div>
                <p className="text-[11px] text-slate-300 truncate">{currentUser?.email || ''}</p>
                <div className="mt-1">
                  <span className="text-[11px] font-bold px-1.5 py-0.2 rounded bg-white/10 text-blue-300 border border-white/10">
                    {currentUser?.role || ''}
                  </span>
                </div>
              </div>
            </div>


            {/* Theme Mode Switcher (Light / Dark) */}
            <div className="flex items-center justify-between gap-2 px-2.5 py-2 mb-2 rounded-xl bg-white/5 border border-white/10">
              <span className="text-[11px] font-medium text-slate-300">Appearance</span>
              <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-black/30 border border-white/10">
                <button
                  type="button"
                  onClick={() => setTheme('light')}
                  className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold transition cursor-pointer ${
                    theme === 'light'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-300 hover:text-white'
                  }`}
                  aria-pressed={theme === 'light'}
                >
                  <Sun size={11} />
                  <span>Light</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTheme('dark')}
                  className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold transition cursor-pointer ${
                    theme !== 'light'
                      ? 'bg-blue-500 text-white shadow-xs'
                      : 'text-slate-300 hover:text-white'
                  }`}
                  aria-pressed={theme !== 'light'}
                >
                  <Moon size={11} />
                  <span>Dark</span>
                </button>
              </div>
            </div>

            {/* Quick Navigation Links */}
            <div className="space-y-0.5 text-xs">
              {!isCustomer && (
                <>
                  {canOpenPath('/administration/users', permissions, currentUser, planFeatures) ? (
                    <Link
                      to="/administration/users"
                      onClick={() => setIsProfileOpen(false)}
                      className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl hover:bg-white/10 text-slate-200 hover:text-white transition group"
                    >
                      <ShieldCheck size={13} className="text-emerald-400 group-hover:scale-110 transition-transform" />
                      <span className="text-[11px] font-medium">Administration & Roles</span>
                    </Link>
                  ) : canOpenPath('/staff', permissions, currentUser, planFeatures) ? (
                    <Link
                      to="/staff"
                      onClick={() => setIsProfileOpen(false)}
                      className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl hover:bg-white/10 text-slate-200 hover:text-white transition group"
                    >
                      <Users size={13} className="text-emerald-400 group-hover:scale-110 transition-transform" />
                      <span className="text-[11px] font-medium">Staff Details</span>
                    </Link>
                  ) : null}
                </>
              )}
              {!isCustomer && (
                <button
                  type="button"
                  onClick={() => {
                    setIsProfileOpen(false);
                    setIsGuideOpen(true);
                  }}
                  className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl hover:bg-white/10 text-slate-200 hover:text-white transition text-left cursor-pointer group"
                >
                  <BookOpen size={13} className="text-amber-400 group-hover:scale-110 transition-transform" />
                  <span className="text-[11px] font-medium">Interactive User Guides</span>
                </button>
              )}

              {/* Return to SuperAdmin Portal (superusers only) */}
              {currentUser?.isSuperuser && (
                <button
                  type="button"
                  onClick={() => {
                    setIsProfileOpen(false);
                    navigate('/superadmin/dashboard');
                  }}
                  className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-slate-200 hover:text-white hover:bg-white/10 transition-all text-left cursor-pointer group"
                >
                  <div className="flex items-center gap-2.5">
                    <Shield size={13} className="text-blue-400 group-hover:scale-110 transition-transform" />
                    <span className="text-[11px] font-medium">SuperAdmin Portal</span>
                  </div>
                  <span className="text-[11px] px-1.5 py-0.2 rounded bg-blue-500/20 text-blue-300 font-medium">
                    Admin
                  </span>
                </button>
              )}

              {/* Change / Reset Password Button (disabled for customer portal logins) */}
              {!isCustomer && (
                <button
                  type="button"
                  onClick={() => {
                    setIsProfileOpen(false);
                    setIsChangePasswordOpen(true);
                  }}
                  className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-xl hover:bg-white/10 text-slate-200 hover:text-white transition text-left cursor-pointer group"
                >
                  <div className="flex items-center gap-2.5">
                    <KeyRound size={13} className="text-cyan-400 group-hover:scale-110 transition-transform" />
                    <span className="text-[11px] font-medium">Change / Reset Password</span>
                  </div>
                  <span className="text-[11px] px-1.5 py-0.2 rounded bg-cyan-500/20 text-cyan-300 font-medium">
                    Reset
                  </span>
                </button>
              )}

              {/* Sign Out / Switch User Button in Person Profile */}
              <button
                type="button"
                onClick={async () => {
                  setIsProfileOpen(false);
                  await logout();
                  navigate('/login');
                }}
                className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-xl hover:bg-rose-500/15 text-rose-300 hover:text-rose-200 transition text-left cursor-pointer group mt-1"
              >
                <div className="flex items-center gap-2.5">
                  <LogOut size={13} className="text-rose-400 group-hover:scale-110 transition-transform" />
                  <span className="text-[11px] font-medium">Sign Out</span>
                </div>
                <span className="text-[11px] px-1.5 py-0.2 rounded bg-rose-500/20 text-rose-300 font-medium">
                  Login
                </span>
              </button>
            </div>

            {/* Footer / Session */}
            <div className="pt-2 mt-2 border-t border-white/10 flex items-center justify-between text-[11px] text-slate-400">
              <span className="text-[11px] text-slate-400">Evenmore Cloud v2.6</span>
              <button
                type="button"
                onClick={async () => {
                  setIsProfileOpen(false);
                  await logout();
                  navigate('/login');
                }}
                className="hover:text-rose-400 flex items-center gap-1 cursor-pointer transition text-slate-300"
                title="Lock Session & Return to Login"
              >
                <Lock size={10} />
                <span>Lock</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </aside>

    {/* Interactive Global User Guide Modal — rendered outside the aside so the
        mobile drawer's transform never becomes its containing block. */}
    {!isCustomer && (
      <UserGuideModal
        isOpen={isGuideOpen}
        onClose={() => setIsGuideOpen(false)}
      />
    )}

    {/* Change / Reset Password Modal */}
    {!isCustomer && (
      <ChangePasswordModal
        isOpen={isChangePasswordOpen}
        onClose={() => setIsChangePasswordOpen(false)}
        userEmail={currentUser?.email}
      />
    )}

    {/* Tenant Plan Renewal Modal */}
    {!isCustomer && isTenantAdmin(currentUser) && (
      <RenewPlanModal
        isOpen={isRenewOpen}
        onClose={() => setIsRenewOpen(false)}
      />
    )}
    </>
  );
}
