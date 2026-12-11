import { X } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { lockBodyScroll, unlockBodyScroll } from '../../utils/scrollLock';
import { backdropVariants, modalVariants } from './motionPresets';

/**
 * Modal — CRM-styled modal dialog.
 * Props: isOpen, onClose, title, subtitle, children, footer, size ('md'|'lg'|'xl')
 */
export function Modal({ isOpen, onClose, title, subtitle, children, footer, size = 'md', className = '', style, closeOnBackdrop = false }) {
  const modalId = useId();
  const backdropRef = useRef(null);
  const titleId = `${modalId}-title`;

  // Global background scroll lock
  useEffect(() => {
    if (!isOpen) return;
    lockBodyScroll(modalId);
    return () => unlockBodyScroll(modalId);
  }, [isOpen, modalId]);

  // Close on Escape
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

  const sizeClass = size === 'lg' ? 'modal-lg' : size === 'xl' ? 'modal-xl' : '';

  const modalNode = (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key="modal-backdrop"
          ref={backdropRef}
          className="modal-backdrop"
          variants={backdropVariants}
          initial="hidden"
          animate="visible"
          exit="exit"
          onWheel={(e) => {
            if (e.target === e.currentTarget) {
              e.preventDefault();
            }
          }}
          onClick={(e) => { if (closeOnBackdrop && e.target === e.currentTarget) onClose?.(); }}
        >
          <motion.div
            className={`modal-card ${sizeClass} ${className}`.trim()}
            style={style}
            variants={modalVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            role="dialog"
            aria-modal="true"
            aria-labelledby={title ? titleId : undefined}
          >
            {title && (
              <div className="modal-header">
                <div>
                  <h2 id={titleId}>{title}</h2>
                  {subtitle && <p className="text-xs text-muted mt-0.5">{subtitle}</p>}
                </div>
                <button
                  type="button"
                  className="modal-close"
                  onClick={onClose}
                  aria-label="Close modal"
                  style={{
                    width: 32,
                    height: 32,
                    minWidth: 32,
                    minHeight: 32,
                    padding: 0,
                    margin: 0,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    boxSizing: 'border-box',
                  }}
                >
                  <X size={18} />
                </button>
              </div>
            )}
            <div className="modal-body">{children}</div>
            {footer && <div className="modal-footer">{footer}</div>}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  return typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode;
}

export default Modal;
