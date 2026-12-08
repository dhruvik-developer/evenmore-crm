import { Suspense, useEffect } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import Sidebar from './Sidebar';
import Topbar from './Topbar';
import RouteAccessGuard from './RouteAccessGuard';
import { RouteBreadcrumbs } from '../ui/Breadcrumbs';
import { CommandPalette } from '../common/CommandPalette';
import { AppDialogHost } from '../ui/useAsyncConfirm';
import { ToastBanner } from '../ui/Toast';
import { FloatingSupportModal } from '../common/FloatingSupportModal';
import { useAppStore } from '../../stores/appStore';
import { useModuleHydration } from '../../hooks/useModuleHydration';
import { useRealtimeBridge } from '../../hooks/useRealtimeBridge';
import { useCompanyBrand } from '../common/CompanyBrand';
import { lockBodyScroll, unlockBodyScroll } from '../../utils/scrollLock';
import { NotificationsProvider } from '../../features/notifications/useNotifications';

// ERP-only UI scope: graph.json global-shell guidance applied purely as a
// CSS class. CRM/HRMS routes never receive `erp-scope`, so their UI is
// untouched. No routing, data, or API logic changes here.
const ERP_PREFIXES = ['/parties'];

export default function MainLayout() {
  const toast = useAppStore((s) => s.toast);
  const clearToast = useAppStore((s) => s.clearToast);
  const commandPaletteOpen = useAppStore((s) => s.commandPaletteOpen);
  const setCommandPaletteOpen = useAppStore((s) => s.setCommandPaletteOpen);
  const mobileSidebarOpen = useAppStore((s) => s.mobileSidebarOpen);
  const setMobileSidebarOpen = useAppStore((s) => s.setMobileSidebarOpen);
  const { pathname } = useLocation();
  const isErpRoute = ERP_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));

  // Fill the module stores from the API for this session.
  useModuleHydration();

  // Browser tab: "<Page> · <Client company> | Evenmore ERP" so the tab names
  // both the client's workspace and the app (author) brand.
  const brand = useCompanyBrand();
  useEffect(() => {
    let tries = 0;
    let timer;
    const apply = () => {
      // Page headings are h1 on some screens and h2 (PageHeader) on others.
      const heading = document.querySelector('.content h1') || document.querySelector('.content h2');
      const page = (heading?.textContent || '').trim().slice(0, 60);
      document.title = [page, brand.name].filter(Boolean).join(' · ') + (page || brand.name ? ' | ' : '') + 'Evenmore ERP';
      // Pages render lazily; look again briefly until the heading appears.
      if (!page && tries++ < 20) timer = setTimeout(apply, 250);
    };
    timer = setTimeout(apply, 50);
    return () => clearTimeout(timer);
  }, [pathname, brand.name]);

  // Socket.IO: live bell, live PMS projects (see services/realtime.js).
  useRealtimeBridge();

  // Global modal scroll lock observer:
  // Detects any modal, drawer, or popup backdrop across all modules (including custom ones)
  // and locks background page scrolling while preserving constant layout and scrollbar gutter.
  useEffect(() => {
    let isCurrentlyLocked = false;

    const checkActiveModals = () => {
      if (typeof document === 'undefined') return;

      const candidateNodes = document.querySelectorAll(
        '.modal-backdrop, .modal-overlay, .drawer-backdrop, [role="dialog"], .fixed.inset-0, [class*="fixed"][class*="inset-0"]'
      );

      let foundActive = false;
      for (const el of candidateNodes) {
        if (el.classList.contains('sidebar-backdrop')) continue;
        if (el.getAttribute('aria-hidden') === 'true' && !el.classList.contains('modal-backdrop')) continue;

        // Skip non-visible/unrendered elements
        if (el.offsetParent === null && window.getComputedStyle(el).position !== 'fixed') continue;

        const style = window.getComputedStyle(el);
        if (
          style.position === 'fixed' &&
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          style.opacity !== '0'
        ) {
          foundActive = true;
          break;
        }
      }

      // Transition guard: only execute lock/unlock if lock status actually changes
      if (foundActive && !isCurrentlyLocked) {
        isCurrentlyLocked = true;
        lockBodyScroll('global-modal-watcher');
      } else if (!foundActive && isCurrentlyLocked) {
        isCurrentlyLocked = false;
        unlockBodyScroll('global-modal-watcher');
      }
    };

    // Observe child additions/removals only — NEVER attributes on document.body to prevent re-entrant loops
    const observer = new MutationObserver(() => {
      checkActiveModals();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });

    checkActiveModals();

    return () => {
      observer.disconnect();
      if (isCurrentlyLocked) {
        unlockBodyScroll('global-modal-watcher');
      }
    };
  }, []);

  // Unlock on route transition
  useEffect(() => {
    unlockBodyScroll('global-modal-watcher');
  }, [pathname]);

  // Global keydown for Ctrl+K / Cmd+K
  useEffect(() => {
    const handleKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && String(e.key ?? '').toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen(!commandPaletteOpen);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [commandPaletteOpen, setCommandPaletteOpen]);

  // Auto-close the mobile navigation drawer on route navigation.
  useEffect(() => {
    setMobileSidebarOpen(false);
  }, [pathname, setMobileSidebarOpen]);

  // Escape closes the mobile navigation drawer.
  useEffect(() => {
    if (!mobileSidebarOpen) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setMobileSidebarOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileSidebarOpen, setMobileSidebarOpen]);

  // Leaving the drawer breakpoint (e.g. rotating a tablet) drops any open drawer.
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 1024px)');
    const handleChange = (e) => {
      if (e.matches) setMobileSidebarOpen(false);
    };
    desktop.addEventListener('change', handleChange);
    return () => desktop.removeEventListener('change', handleChange);
  }, [setMobileSidebarOpen]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(() => clearToast?.(), 3000);
    return () => window.clearTimeout(timer);
  }, [clearToast, toast]);

  return (
    <div
      className={`app-shell${mobileSidebarOpen ? ' mobile-nav-open' : ''}`}
    >
      {/* Mobile navigation backdrop (below lg only) */}
      {mobileSidebarOpen && (
        <div
          className="sidebar-backdrop"
          onClick={() => setMobileSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      <Sidebar />

      {/* One notification feed for the bell and the notification pages. */}
      <NotificationsProvider>
        <div className="main-col">
          <Topbar />
          <main className={`content pb-20${isErpRoute ? ' erp-scope' : ''}`}>
            <RouteBreadcrumbs />
            <RouteAccessGuard>
              <Suspense
                fallback={
                  <div className="flex items-center justify-center min-h-[40vh] text-xs text-muted">
                    Loading…
                  </div>
                }
              >
                <Outlet />
              </Suspense>
            </RouteAccessGuard>
          </main>
        </div>
      </NotificationsProvider>

      {/* Global Command Palette */}
      <CommandPalette
        isOpen={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
      />

      {/* App-wide confirm / notice dialogs (appConfirm / appAlert) */}
      <AppDialogHost />

      {/* Global Floating Need Help / Support Button */}
      <FloatingSupportModal />

      {/* Global Toast */}
      {toast && <ToastBanner key={toast.id} message={toast.msg} type={toast.type} />}
    </div>
  );
}
