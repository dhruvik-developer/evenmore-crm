import React, { useState, useRef, useEffect } from 'react';
import { NavLink, Link, Outlet, useLocation, useNavigate, Navigate } from 'react-router-dom';
import {
  LayoutGrid,
  Users,
  FileSpreadsheet,
  Tag,
  KeyRound,
  Shield,
  Mail,
  Link2,
  History,
  ChevronDown,
  LogOut,
  ExternalLink,
  Menu,
  X,
  Sun,
  Moon,
} from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { logout } from '../../services/authService';

const NAV_ITEMS = [
  { to: '/superadmin/dashboard', label: 'Dashboard', icon: LayoutGrid },
  { to: '/superadmin/tenants', label: 'Tenants', icon: Users },
  { to: '/superadmin/plans', label: 'Subscription Plans', icon: FileSpreadsheet },
  { to: '/superadmin/subscription-history', label: 'Subscription History', icon: History },
  { to: '/superadmin/pricing-catalogue', label: 'Pricing Catalogue', icon: Tag },
  { to: '/superadmin/integrations', label: 'Integrations', icon: Link2 },
  { to: '/superadmin/access-control', label: 'Access Control', icon: KeyRound },
  { to: '/superadmin/users', label: 'User Models', icon: Shield },
  { to: '/superadmin/leads', label: 'Leads', icon: Mail },
];

export default function SuperAdminLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const currentUser = useAppStore((s) => s.currentUser);
  const theme = useAppStore((s) => s.theme) || 'light';
  const setTheme = useAppStore((s) => s.setTheme);
  const mobileSidebarOpen = useAppStore((s) => s.mobileSidebarOpen);
  const setMobileSidebarOpen = useAppStore((s) => s.setMobileSidebarOpen);
  const toggleMobileSidebar = useAppStore((s) => s.toggleMobileSidebar);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handleClickOutside = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!mobileSidebarOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setMobileSidebarOpen(false);
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [mobileSidebarOpen, setMobileSidebarOpen]);

  const activeItem =
    NAV_ITEMS.find((item) => location.pathname.startsWith(item.to)) || NAV_ITEMS[0];

  useEffect(() => {
    document.title = `${activeItem.label} · SuperAdmin · Evenmore CRM`;
  }, [activeItem.label]);

  // After every hook: an early return above a hook changes the hook order
  // between renders and React throws.

  if (!currentUser) {
    return <Navigate to="/login" replace />;
  }

  if (!currentUser.isSuperuser) {
    return <Navigate to="/crm/dashboard" replace />;
  }

  const initials = (currentUser?.name || 'Admin')
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const handleLogout = async () => {
    try {
      await logout();
    } catch {
      // Ignore logout network errors
    }
    navigate('/login', { replace: true });
  };

  return (
    <div className={`app-shell${mobileSidebarOpen ? ' mobile-nav-open' : ''}`}>
      {mobileSidebarOpen && (
        <div
          className="sidebar-backdrop"
          onClick={() => setMobileSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Navy Project Sidebar */}
      <aside className="sidebar">
        <div className="side-top">
          <div className="brand-block">
            <Link to="/superadmin/dashboard" className="brand-left">
              <img
                src="/evenmore-logo-horizontal-white.png"
                alt="Evenmore"
                className="h-8 w-auto max-w-full object-contain object-left hover:opacity-90 transition-opacity"
              />
            </Link>
            <button
              type="button"
              className="brand-menu sidebar-mobile-close"
              onClick={() => setMobileSidebarOpen(false)}
              aria-label="Close navigation"
            >
              <X size={18} />
            </button>
          </div>

          <div className="mx-1 mb-3 flex items-center gap-2.5 rounded-xl border border-white/10 bg-white/[0.06] px-2.5 py-2">
            <div className="w-8 h-8 rounded-lg bg-blue-500/25 border border-blue-400/30 text-blue-200 font-bold text-xs flex items-center justify-center shrink-0">
              SA
            </div>
            <div className="min-w-0">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-400 leading-tight">
                Platform Control
              </p>
              <p className="text-[13px] font-semibold text-white leading-snug truncate">
                SuperAdmin Portal
              </p>
            </div>
          </div>

          <nav className="side-nav" aria-label="SuperAdmin navigation">
            {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
              <NavLink
                key={to}
                to={to}
                onClick={() => setMobileSidebarOpen(false)}
                className={({ isActive }) =>
                  `nav-row${isActive ? ' active' : ''}`
                }
              >
                <span className="nav-icon">
                  <Icon size={17} strokeWidth={1.9} />
                </span>
                <span className="nav-label">{label}</span>
              </NavLink>
            ))}
          </nav>
        </div>

        <div className="p-3 border-t border-white/10">
          <button
            type="button"
            onClick={() => {
              const activeTenant = useAppStore.getState().tenant;
              if (activeTenant?.status === 'Suspended' || activeTenant?.status === 'Cancelled') {
                useAppStore.getState().showToast?.(`Active workspace "${activeTenant.name}" is ${activeTenant.status}. Activate it or switch to an active tenant first.`, 'error');
                return;
              }
              navigate('/crm/dashboard');
            }}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold text-blue-100 bg-white/10 hover:bg-white/15 transition-colors cursor-pointer"
          >
            <ExternalLink size={14} className="shrink-0" />
            <span className="truncate">
              {useAppStore.getState().tenant?.name
                ? `Open ${useAppStore.getState().tenant.name}`
                : 'Switch to CRM Workspace'}
            </span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="main-col">
        <header className="topbar flex items-center justify-between px-3 sm:px-5">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={toggleMobileSidebar}
              className="lg:hidden p-2 rounded-lg text-muted hover:text-text hover:bg-soft cursor-pointer"
              aria-label="Open navigation"
            >
              <Menu size={18} />
            </button>
            <div className="flex items-center gap-2 text-sm">
              <span className="text-muted font-medium">SuperAdmin</span>
              <span className="text-muted">/</span>
              <span className="font-semibold text-text">{activeItem.label}</span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
              className="p-2 rounded-lg text-muted hover:text-text hover:bg-soft transition-colors cursor-pointer"
              aria-label={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            >
              {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
            </button>
          <div className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => setMenuOpen((o) => !o)}
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              className="flex items-center gap-2 rounded-full border border-border bg-card hover:bg-card-hover pl-1.5 pr-2.5 py-1 cursor-pointer transition-colors"
            >
              <span className="w-7 h-7 rounded-full bg-primary text-white font-bold text-xs flex items-center justify-center">
                {initials}
              </span>
              <span className="hidden sm:inline text-xs font-semibold text-text">
                {currentUser?.name || 'Admin'}
              </span>
              <ChevronDown size={14} className="text-muted" />
            </button>

            {menuOpen && (
              <div className="absolute right-0 mt-2 w-56 bg-card rounded-xl shadow-popover border border-border py-2 z-40 text-text">
                  <div className="px-4 py-2 border-b border-border-subtle">
                    <div className="text-xs font-bold text-text truncate">
                      {currentUser?.name || 'Super Admin'}
                    </div>
                    <div className="text-[11px] text-muted truncate">
                      {currentUser?.email || ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      navigate('/crm/dashboard');
                    }}
                    className="w-full px-4 py-2 text-left text-xs font-medium hover:bg-soft flex items-center gap-2 cursor-pointer"
                  >
                    <ExternalLink size={14} className="text-primary" />
                    Open CRM Workspace
                  </button>
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="w-full px-4 py-2 text-left text-xs font-medium text-danger-text hover:bg-rose-50 dark:hover:bg-rose-950/30 flex items-center gap-2 cursor-pointer"
                  >
                    <LogOut size={14} />
                    Sign Out
                  </button>
                </div>
            )}
          </div>
          </div>
        </header>

        <main className="content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
