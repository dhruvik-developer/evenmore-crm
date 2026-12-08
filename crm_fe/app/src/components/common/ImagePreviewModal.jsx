import { Modal } from '../ui/Modal';

/**
 * ImagePreviewModal — Lightweight lightbox modal for viewing a product image.
 * Props: isOpen, onClose, src, alt, title, subtitle
 */
export default function ImagePreviewModal({ isOpen, onClose, src, alt = 'Product image', title, subtitle }) {
  if (!isOpen || !src) return null;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={title || alt}
      subtitle={subtitle}
      size="lg"
      closeOnBackdrop
    >
      <div className="flex items-center justify-center rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 p-3 min-h-[240px]">
        <img
          src={src}
          alt={alt || title || 'Product image'}
          className="max-h-[70vh] w-auto max-w-full rounded-lg object-contain"
        />
      </div>
    </Modal>
  );
}
