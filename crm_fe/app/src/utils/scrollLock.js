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
