import { createPortal } from 'react-dom';
import { motion } from 'motion/react';
import { toastVariants } from './motionPresets';

/*
 * Most toasts are raised as a bare message (`showToast('X not saved — …')`),
 * so the tone is read from the wording unless the caller passes a `type`.
 * Errors and validation messages get a red indicator, never the green one.
 */
const ERROR_PATTERN = new RegExp(
  [
    '\\bfail(ed|ure|s)?\\b',
    '\\berrors?\\b',
    '\\bcould ?n[o\u2019\']t\\b',
    '\\bcannot\\b',
    '\\bcan[\u2019\']t\\b',
    '\\bunable\\b',
    '\\bnot (saved|deleted|created|updated|allowed|found|permitted|sent|submitted|cancell?ed|moved|loaded|added|removed|issued|approved|posted|uploaded|available|authori[sz]ed)\\b',
    '\\bdenied\\b',
    '\\bforbidden\\b',
    '\\binvalid\\b',
    '\\brejected\\b',
    '\\bexpired\\b',
    '\\brequired\\b',
    '\\bmissing\\b',
    '\\bplease (enter|select|pick|add|fill|choose|provide|specify|set)\\b',
    '\\badd at least\\b',
    '^(pick|enter|select|choose) ',
    '\\bmust\\b',
    '\\bexceeds?\\b',
    '\\binsufficient\\b',
    '\\bno permission\\b',
    "\\bdon[\u2019']t have\\b",
    '\\bblocked\\b',
  ].join('|'),
  'i',
);

export function toastTone(message, type) {
  if (type === 'error' || type === 'success' || type === 'info' || type === 'warning') return type;
  return ERROR_PATTERN.test(String(message || '')) ? 'error' : 'success';
}

const DOT_COLOR = {
  error: '#ef4444',
  warning: '#f59e0b',
  info: '#3b82f6',
  success: '#10b981',
};

/**
 * The app-wide toast. Portaled to <body> so it always sits above modal
 * backdrops (which are portaled there too), whatever the caller's position
 * in the tree.
 */
export function ToastBanner({ message, type }) {
  const text = typeof message === 'string'
    ? message
    : (message?.msg || message?.message || String(message ?? ''));
  if (!text) return null;
  const tone = toastTone(text, type);
  const node = (
    <motion.div
      className={`toast toast-${tone}`}
      role={tone === 'error' ? 'alert' : 'status'}
      aria-live={tone === 'error' ? 'assertive' : 'polite'}
      variants={toastVariants}
      initial="hidden"
      animate="visible"
      exit="exit"
      style={{ display: 'flex', alignItems: 'center', gap: 10, animation: 'none' }}
    >
      <span
        aria-hidden="true"
        style={{ width: 8, height: 8, borderRadius: '50%', background: DOT_COLOR[tone], display: 'inline-block', flexShrink: 0 }}
      />
      <span>{text}</span>
    </motion.div>
  );
  return typeof document !== 'undefined' ? createPortal(node, document.body) : node;
}

export default ToastBanner;
