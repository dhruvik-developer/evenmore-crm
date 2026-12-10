import { useEffect, useId, useRef } from 'react';
import { lockBodyScroll, unlockBodyScroll } from '../utils/scrollLock';

// Open dialogs, innermost last: Escape closes only the top one.
const openDialogs = [];

/**
 * Accessibility wiring for a hand-built modal (BUG-081).
 *
 *   const dlg = useDialogA11y(isOpen, close);
 *   <div className="fixed inset-0 …">
 *     <div {...dlg.dialogProps} className="bg-white …">
 *       <h3 id={dlg.titleId}>Title</h3>
 *
 * Gives the panel `role="dialog"`, `aria-modal` and `aria-labelledby` (its
 * title), and closes it on Escape. With several dialogs open, Escape closes
 * the most recently opened one only.
 */
export function useDialogA11y(isOpen, onClose) {
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (!isOpen) return undefined;
    const lockId = `dialog-a11y-${titleId}`;
    lockBodyScroll(lockId);
    const token = {};
    openDialogs.push(token);
    const handleKey = (e) => {
      if (e.key !== 'Escape' || openDialogs[openDialogs.length - 1] !== token) return;
      e.stopPropagation();
      onCloseRef.current?.();
    };
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('keydown', handleKey);
      const index = openDialogs.indexOf(token);
      if (index !== -1) openDialogs.splice(index, 1);
      unlockBodyScroll(lockId);
    };
  }, [isOpen, titleId]);

  return {
    titleId,
    dialogProps: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
  };
}

export default useDialogA11y;
