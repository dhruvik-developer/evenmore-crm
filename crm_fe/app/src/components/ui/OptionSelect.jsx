import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search } from 'lucide-react';

const PANEL_MAX_HEIGHT = 248; // search box + max-h-48 list
const GAP = 6;
// Above the modal backdrop (z-index 9999) so it works inside dialogs.
const PANEL_Z_INDEX = 10050;

/**
 * OptionSelect — a pick-only dropdown for `{ value, label }` options.
 *
 * Unlike SearchableSelect (a free-text combobox), the value is always one of
 * the options or the empty value. The menu is portalled to <body> and
 * positioned against the viewport, opening upward when there is no room
 * below, so long lists never spill out of a modal or off-screen.
 */
export function OptionSelect({
  value = '',
  onChange,
  options = [],
  emptyLabel = '-- None --',
  placeholder = 'Select...',
  searchPlaceholder = 'Search...',
  disabled = false,
  id,
  className = '',
  'aria-label': ariaLabel,
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(0);
  const [position, setPosition] = useState(null);
  const triggerRef = useRef(null);
  const panelRef = useRef(null);
  const searchRef = useRef(null);
  const listRef = useRef(null);

  const normalized = useMemo(
    () => options
      .filter(Boolean)
      .map((opt) => ({ value: String(opt.value ?? ''), label: String(opt.label ?? opt.value ?? '') }))
      .filter((opt) => opt.value !== ''),
    [options],
  );

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matches = q ? normalized.filter((o) => o.label.toLowerCase().includes(q)) : normalized;
    // The empty choice stays reachable unless the user is searching.
    return emptyLabel && !q ? [{ value: '', label: emptyLabel }, ...matches] : matches;
  }, [normalized, query, emptyLabel]);

  const selected = normalized.find((o) => o.value === String(value ?? ''));
  const displayLabel = selected ? selected.label : (value ? placeholder : (emptyLabel || placeholder));

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom - GAP;
    const spaceAbove = rect.top - GAP;
    const openUp = spaceBelow < PANEL_MAX_HEIGHT && spaceAbove > spaceBelow;
    const maxHeight = Math.max(120, Math.min(PANEL_MAX_HEIGHT, (openUp ? spaceAbove : spaceBelow) - 8));
    setPosition({
      left: rect.left,
      width: rect.width,
      maxHeight,
      ...(openUp ? { bottom: window.innerHeight - rect.top + GAP } : { top: rect.bottom + GAP }),
    });
  }, []);

  const close = useCallback(() => {
    setIsOpen(false);
    setQuery('');
  }, []);

  const open = () => {
    if (disabled) return;
    const idx = items.findIndex((o) => o.value === String(value ?? ''));
    setHighlight(idx >= 0 ? idx : 0);
    updatePosition();
    setIsOpen(true);
  };

  const choose = (val) => {
    onChange?.(val);
    close();
    triggerRef.current?.focus();
  };

  useLayoutEffect(() => {
    if (!isOpen) return undefined;
    updatePosition();
    searchRef.current?.focus();
    const onReflow = () => updatePosition();
    window.addEventListener('resize', onReflow);
    // Capture phase: also follow scrolling inside the modal body.
    window.addEventListener('scroll', onReflow, true);
    return () => {
      window.removeEventListener('resize', onReflow);
      window.removeEventListener('scroll', onReflow, true);
    };
  }, [isOpen, updatePosition]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const onPointerDown = (e) => {
      if (triggerRef.current?.contains(e.target) || panelRef.current?.contains(e.target)) return;
      close();
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [isOpen, close]);

  // Keep the highlighted row in view while moving with the arrow keys.
  useEffect(() => {
    if (!isOpen) return;
    listRef.current?.querySelector(`[data-index="${highlight}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [highlight, isOpen]);

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      // Close only the menu, not the surrounding modal.
      e.preventDefault();
      e.stopPropagation();
      close();
      triggerRef.current?.focus();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlight((h) => Math.min(items.length - 1, h + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight((h) => Math.max(0, h - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const item = items[highlight];
      if (item) choose(item.value);
    } else if (e.key === 'Tab') {
      close();
    }
  };

  const panel = isOpen && position && (
    <div
      ref={panelRef}
      className="fixed rounded-lg border border-border bg-card shadow-lg overflow-hidden flex flex-col"
      style={{
        left: position.left,
        width: position.width,
        top: position.top,
        bottom: position.bottom,
        maxHeight: position.maxHeight,
        zIndex: PANEL_Z_INDEX,
      }}
      onKeyDown={onKeyDown}
    >
      <div className="relative border-b border-border p-1.5 shrink-0">
        <Search size={13} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
        <input
          ref={searchRef}
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setHighlight(0);
          }}
          placeholder={searchPlaceholder}
          autoComplete="off"
          className="w-full h-8 pl-7 pr-2 rounded-md bg-soft text-[13px] text-text placeholder:text-muted outline-none"
        />
      </div>
      <ul ref={listRef} role="listbox" className="max-h-48 overflow-y-auto py-1 text-[13px] min-h-0">
        {items.length === 0 ? (
          <li className="px-3 py-2.5 text-center text-xs text-muted">No matches</li>
        ) : (
          items.map((opt, i) => {
            const isSelected = opt.value === String(value ?? '');
            return (
              <li
                key={opt.value || '__empty__'}
                data-index={i}
                role="option"
                aria-selected={isSelected}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(opt.value);
                }}
                onMouseEnter={() => setHighlight(i)}
                className={`px-3 py-2 flex items-center justify-between gap-2 cursor-pointer ${
                  isSelected ? 'text-primary font-semibold' : 'text-text-secondary'
                } ${i === highlight ? 'bg-card-hover' : ''} ${opt.value === '' ? 'italic' : ''}`}
              >
                <span className="truncate">{opt.label}</span>
                {isSelected && <Check size={14} className="text-primary shrink-0" />}
              </li>
            );
          })
        )}
      </ul>
    </div>
  );

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-label={ariaLabel}
        onClick={() => (isOpen ? close() : open())}
        onKeyDown={(e) => {
          if (!isOpen && (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            open();
          }
        }}
        className={`w-full flex items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2 text-left text-sm outline-none transition ${
          isOpen ? 'border-primary' : 'border-border'
        } ${disabled ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer hover:bg-card-hover'} ${className}`}
      >
        <span className={`truncate ${selected ? 'text-text' : 'text-muted'}`}>{displayLabel}</span>
        <ChevronDown size={15} className={`shrink-0 text-muted transition-transform ${isOpen ? 'rotate-180 text-primary' : ''}`} />
      </button>
      {panel && typeof document !== 'undefined' ? createPortal(panel, document.body) : null}
    </>
  );
}

export default OptionSelect;
