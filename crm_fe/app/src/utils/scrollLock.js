/**
 * Global Scroll Lock Utility
 * Locks background document and window scrolling when any modal, drawer, or popup form is open.
 * Keeps the background layout and scrollbar gutter perfectly constant without layout shifts.
 */

let activeModals = new Set();
let originalHtmlOverflow = '';
let originalBodyOverflow = '';
let originalPaddingRight = '';

export function lockBodyScroll(modalId = 'default') {
  if (typeof document === 'undefined') return;

  if (activeModals.size === 0) {
    originalHtmlOverflow = document.documentElement.style.overflow || '';
    originalBodyOverflow = document.body.style.overflow || '';
    originalPaddingRight = document.body.style.paddingRight || '';

    // Calculate vertical scrollbar width before locking
    const scrollBarWidth = window.innerWidth - document.documentElement.clientWidth;

    document.documentElement.classList.add('modal-open');
    document.body.classList.add('modal-open');

    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';

    // If scrollbar-gutter: stable is not active or supported and scrollbar caused a width diff,
    // compensate paddingRight so background content does not shift horizontally
    const supportsScrollbarGutter = typeof window !== 'undefined' && window.CSS && CSS.supports && CSS.supports('scrollbar-gutter', 'stable');
    if (!supportsScrollbarGutter && scrollBarWidth > 0) {
      document.body.style.paddingRight = `${scrollBarWidth}px`;
    }
  }

  activeModals.add(modalId);
}

export function unlockBodyScroll(modalId = 'default') {
  if (typeof document === 'undefined') return;

  activeModals.delete(modalId);

  if (activeModals.size === 0) {
    document.documentElement.classList.remove('modal-open');
    document.body.classList.remove('modal-open');
    document.documentElement.style.overflow = originalHtmlOverflow;
    document.body.style.overflow = originalBodyOverflow;
    document.body.style.paddingRight = originalPaddingRight;
  }
}

export function clearAllScrollLocks() {
  if (typeof document === 'undefined') return;
  activeModals.clear();
  document.documentElement.classList.remove('modal-open');
  document.body.classList.remove('modal-open');
  document.documentElement.style.overflow = originalHtmlOverflow;
  document.body.style.overflow = originalBodyOverflow;
  document.body.style.paddingRight = originalPaddingRight;
}

const GLOBAL_WATCHER_ID = 'global-modal-watcher';
const OVERLAY_SELECTOR = [
  '.modal-backdrop',
  '.modal-overlay',
  '.drawer-backdrop',
  '.lead-task-form-modal-overlay',
  '.builder-properties-overlay',
  '[role="dialog"]',
  '[role="alertdialog"]',
  'dialog[open]',
  '.fixed.inset-0',
  '[class*="fixed"][class*="inset-0"]',
].join(', ');

function hasActiveOverlay() {
  if (typeof document === 'undefined') return false;
  const candidateNodes = document.querySelectorAll(OVERLAY_SELECTOR);

  for (const el of candidateNodes) {
    if (el.classList.contains('sidebar-backdrop')) continue;
    if (el.tagName === 'DIALOG' && !el.hasAttribute('open')) continue;
    if (el.getAttribute('aria-hidden') === 'true' && !el.classList.contains('modal-backdrop')) continue;

    const style = window.getComputedStyle(el);
    if (el.offsetParent === null && style.position !== 'fixed') continue;

    if (
      style.position === 'fixed' &&
      style.display !== 'none' &&
      style.visibility !== 'hidden' &&
      style.opacity !== '0'
    ) {
      return true;
    }
  }
  return false;
}

export function syncGlobalScrollLock() {
  if (typeof document === 'undefined') return;
  const foundActive = hasActiveOverlay();
  const isLocked = activeModals.has(GLOBAL_WATCHER_ID);

  if (foundActive && !isLocked) {
    lockBodyScroll(GLOBAL_WATCHER_ID);
  } else if (!foundActive && isLocked) {
    unlockBodyScroll(GLOBAL_WATCHER_ID);
  }
}

export function initGlobalScrollLockObserver() {
  if (typeof document === 'undefined') return () => {};

  let rafId = null;
  const scheduleCheck = () => {
    if (rafId !== null) return;
    rafId = window.requestAnimationFrame(() => {
      rafId = null;
      syncGlobalScrollLock();
    });
  };

  // Observe child additions/removals and visibility/open attribute changes
  // (excluding document.body itself for attributes to avoid re-entrant loops).
  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.type === 'attributes' && (m.target === document.body || m.target === document.documentElement)) {
        continue;
      }
      scheduleCheck();
      return;
    }
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['open', 'class', 'style', 'aria-hidden', 'hidden'],
  });

  syncGlobalScrollLock();

  return () => {
    if (rafId !== null) window.cancelAnimationFrame(rafId);
    observer.disconnect();
    unlockBodyScroll(GLOBAL_WATCHER_ID);
  };
}
