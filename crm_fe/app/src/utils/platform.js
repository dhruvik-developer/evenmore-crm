/**
 * Keyboard-shortcut labels for the viewer's platform. The command palette
 * opens on Cmd+K on a Mac and Ctrl+K elsewhere (MainLayout); hints show only
 * the one that applies (BUG-096).
 */
export const IS_MAC = typeof navigator !== 'undefined'
  && /Mac|iPhone|iPad|iPod/i.test(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '');

export const SEARCH_SHORTCUT = IS_MAC ? '⌘K' : 'Ctrl+K';
