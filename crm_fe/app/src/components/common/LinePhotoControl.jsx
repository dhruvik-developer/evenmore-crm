import React, { useRef, useState } from 'react';
import { ImagePlus, RefreshCw, Trash2, Loader2 } from 'lucide-react';
import ImagePreviewModal from './ImagePreviewModal';
import { resolveFileUrl } from '../../services/api';

// "Add photo while customised": a quotation line may carry a picture of how
// the customised product will look. The server accepts these types up to
// 5 MB (apps/sales/serializers.py LINE_IMAGE_*); checked here first so the
// user is told before anything uploads.
export const LINE_PHOTO_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
export const LINE_PHOTO_MAX_BYTES = 5 * 1024 * 1024;

/**
 * The photo a line shows: the server's signed link, else the local preview of
 * a photo uploaded but not yet saved (a new photo clears `imageUrl`).
 */
export const linePhotoSrc = (line) => resolveFileUrl(line?.imageUrl || line?.imagePreview || '');

export function validateLinePhoto(file) {
  if (!file) return 'Choose a photo.';
  if (!LINE_PHOTO_TYPES.includes(file.type)) return 'The photo must be a PNG, JPEG, WEBP or GIF image.';
  if (file.size > LINE_PHOTO_MAX_BYTES) return 'The photo must be 5 MB or smaller.';
  return '';
}

/**
 * Per-line photo: thumbnail (click to enlarge), Add / Replace / Remove.
 * `onSelect(file)` uploads and attaches; `onRemove()` detaches. Read-only
 * shows the thumbnail alone, and nothing when the line has no photo.
 */
export function LinePhotoControl({ line, readOnly = false, uploading = false, onSelect, onRemove }) {
  const inputRef = useRef(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const src = linePhotoSrc(line);
  const label = line?.name || line?.description || 'Line photo';

  if (readOnly && !src) return null;

  const pick = () => inputRef.current?.click();
  const handleChange = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) onSelect?.(file);
  };

  return (
    <div className="flex items-center gap-2 mt-1.5">
      {src ? (
        <button
          type="button"
          onClick={() => setPreviewOpen(true)}
          className="shrink-0 w-12 h-12 rounded-md border border-border overflow-hidden bg-soft cursor-zoom-in"
          title="View photo"
          aria-label={`View photo for ${label}`}
        >
          <img src={src} alt="" className="w-full h-full object-cover" />
        </button>
      ) : null}
      {!readOnly && (
        <div className="flex items-center gap-1.5">
          <input
            ref={inputRef}
            type="file"
            accept={LINE_PHOTO_TYPES.join(',')}
            className="sr-only"
            tabIndex={-1}
            onChange={handleChange}
            aria-label={`Photo for ${label}`}
          />
          <button
            type="button"
            onClick={pick}
            disabled={uploading}
            className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold text-primary border border-border rounded-md hover:bg-primary-subtle transition cursor-pointer disabled:opacity-60 disabled:cursor-wait"
            title={src ? 'Replace the photo' : 'Add a photo showing the customer how it will look'}
          >
            {uploading ? <Loader2 size={11} className="animate-spin" /> : src ? <RefreshCw size={11} /> : <ImagePlus size={11} />}
            <span>{uploading ? 'Uploading…' : src ? 'Replace photo' : 'Add photo'}</span>
          </button>
          {src && !uploading && (
            <button
              type="button"
              onClick={() => onRemove?.()}
              className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold text-rose-600 dark:text-rose-400 border border-border rounded-md hover:bg-rose-50 dark:hover:bg-rose-950/30 transition cursor-pointer"
              title="Remove the photo"
            >
              <Trash2 size={11} />
              <span>Remove</span>
            </button>
          )}
        </div>
      )}
      <ImagePreviewModal
        isOpen={previewOpen}
        onClose={() => setPreviewOpen(false)}
        src={src}
        alt={label}
        title={label}
        subtitle="How the customised product will look"
      />
    </div>
  );
}

export default LinePhotoControl;
