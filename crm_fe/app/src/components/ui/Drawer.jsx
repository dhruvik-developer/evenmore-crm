import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { lockBodyScroll, unlockBodyScroll } from '../../utils/scrollLock';
import { backdropVariants, drawerVariants } from './motionPresets';

/**
 * Drawer — CRM-styled sliding slide-over panel.
 * Props: isOpen, onClose, title, subtitle, children, footer, width ('md'|'lg'|'xl'|number)
 */
export function Drawer({ isOpen, onClose, title, subtitle, children, footer, width = 540, closeOnBackdrop = false }) {
  const drawerId = useId();
  const backdropRef = useRef(null);

  // Global background scroll lock
  useEffect(() => {
    if (!isOpen) return;
    lockBodyScroll(drawerId);
    return () => unlockBodyScroll(drawerId);
  }, [isOpen, drawerId]);

  useEffect(() => {
    if (!isOpen) return;
    function handleKey(e) {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      // Only the top-most open dialog closes, so Escape in a confirm (or a
      // nested modal) never also dismisses the form underneath it.
      const open = document.querySelectorAll('.modal-backdrop');
      if (open.length && open[open.length - 1] !== backdropRef.current) return;
      e.preventDefault();
      onClose?.();
    }
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  const drawerNode = (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key="drawer-backdrop"
          ref={backdropRef}
          className="modal-backdrop drawer-backdrop"
          variants={backdropVariants}
          initial="hidden"
          animate="visible"
          exit="exit"
          onWheel={(e) => {
            if (e.target === e.currentTarget) {
              e.preventDefault();
            }
          }}
          style={{ zIndex: 1100, display: 'flex', justifyContent: 'flex-end' }}
          onClick={(e) => {
            if (closeOnBackdrop && e.target === e.currentTarget) onClose?.();
          }}
        >
          <motion.div
            className="drawer-panel"
            variants={drawerVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            style={{
              width: typeof width === 'number' ? `${width}px` : width === 'lg' ? '680px' : width === 'xl' ? '820px' : '520px',
              maxWidth: '100%',
              height: '100dvh',
              background: 'var(--card)',
              color: 'var(--text)',
              boxShadow: '-8px 0 32px rgba(15, 23, 42, 0.16)',
              display: 'flex',
              flexDirection: 'column',
              zIndex: 1101,
            }}
            role="dialog"
            aria-modal="true"
            aria-label={typeof title === 'string' ? title : undefined}
          >
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div style={{ minWidth: 0 }}>
            <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: 'var(--text)' }}>{title}</h2>
            {subtitle && <p style={{ margin: '3px 0 0', fontSize: 13, color: 'var(--muted)' }}>{subtitle}</p>}
          </div>
          <button
            type="button"
            className="modal-close"
            onClick={onClose}
            aria-label="Close drawer"
            style={{
              width: 32,
              height: 32,
              borderRadius: 8,
              flexShrink: 0,
              border: '1px solid var(--border)',
              background: 'var(--soft)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              color: 'var(--text-secondary)',
            }}
          >
            <X size={16} />
          </button>
        </div>

        <div className="drawer-body" style={{ flex: 1, overflowY: 'auto', overscrollBehavior: 'contain', padding: '20px' }}>
          {children}
        </div>

        {footer && (
          <div
            style={{
              padding: '14px 20px',
              borderTop: '1px solid var(--border)',
              background: 'var(--card-alt)',
              flexWrap: 'wrap',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: 10,
            }}
          >
            {footer}
          </div>
        )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  return typeof document !== 'undefined' ? createPortal(drawerNode, document.body) : drawerNode;
}

export default Drawer;
