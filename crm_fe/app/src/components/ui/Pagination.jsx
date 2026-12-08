import { useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';

/**
 * Pagination — CRM-styled pagination bar.
 * Props: total, page, pageSize, onChange
 * Opt-in (screenshot format): showTotalRecords, pageSizeOptions, onPageSizeChange
 */
export function Pagination({
  total = 0,
  page = 1,
  pageSize = 10,
  onChange,
  showTotalRecords = false,
  pageSizeOptions = [10, 20, 50, 100],
  onPageSizeChange,
  className = '',
  compact = false,
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const start = Math.min((page - 1) * pageSize + 1, total);
  const end = Math.min(page * pageSize, total);

  function goTo(p) {
    const next = Math.max(1, Math.min(totalPages, p));
    onChange?.(next);
  }

  // Generate page numbers around current
  const pages = [];
  for (let i = Math.max(1, page - 2); i <= Math.min(totalPages, page + 2); i++) {
    pages.push(i);
  }

  return (
    <div
      className={`pagination flex flex-wrap items-center justify-between gap-y-2 gap-x-2 w-full box-border ${
        compact ? 'flex-col items-stretch' : ''
      } ${className}`}
    >
      <div
        className={`flex items-center gap-2 flex-wrap min-w-0 text-xs ${
          compact ? 'w-full justify-between' : ''
        }`}
      >
        {showTotalRecords ? (
          <span className="pagination-total whitespace-nowrap">
            Total Records <strong>{total}</strong>
          </span>
        ) : (
          <span className="whitespace-nowrap text-muted font-medium text-xs tabular-nums">
            {total > 0 ? `${start}–${end} of ${total} records` : 'No records'}
          </span>
        )}

        {pageSizeOptions && onPageSizeChange && (
          <div className="flex items-center gap-1.5 text-xs text-muted">
            <span className="whitespace-nowrap text-xs">Per page:</span>
            {/* appearance-none + own chevron: the native menulist ignores line-height
                in some engines and draws the number top-aligned in a fixed-height box. */}
            <div className="relative">
              <select
                value={pageSize}
                onChange={(e) => onPageSizeChange(Number(e.target.value))}
                aria-label="Rows per page"
                className="appearance-none h-8 py-0 leading-[30px] border border-border rounded-lg pl-2.5 pr-7 text-xs bg-card text-text focus:outline-none focus:border-primary cursor-pointer"
              >
                {pageSizeOptions.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
              <ChevronDown size={13} className="absolute right-2 top-1/2 -translate-y-1/2 text-muted pointer-events-none" aria-hidden="true" />
            </div>
          </div>
        )}
      </div>

      <div
        className={`pagination-pages flex items-center gap-1 flex-wrap ${
          compact ? 'w-full justify-center pt-1' : ''
        }`}
      >
        <button
          type="button"
          className="pager-btn pager-btn-nav"
          disabled={page <= 1}
          onClick={() => goTo(page - 1)}
          aria-label="Previous page"
        >
          Prev
        </button>

        {pages[0] > 1 && (
          <>
            <button type="button" className="pager-btn" onClick={() => goTo(1)}>1</button>
            {pages[0] > 2 && <span className="px-1 text-muted" aria-hidden="true">…</span>}
          </>
        )}

        {pages.map((p) => (
          <button
            key={p}
            type="button"
            className={`pager-btn${p === page ? ' active' : ''}`}
            onClick={() => goTo(p)}
            aria-label={`Page ${p}`}
            aria-current={p === page ? 'page' : undefined}
          >
            {p}
          </button>
        ))}

        {pages[pages.length - 1] < totalPages && (
          <>
            {pages[pages.length - 1] < totalPages - 1 && (
              <span className="px-1 text-muted" aria-hidden="true">…</span>
            )}
            <button type="button" className="pager-btn" onClick={() => goTo(totalPages)}>
              {totalPages}
            </button>
          </>
        )}

        <button
          type="button"
          className="pager-btn pager-btn-nav"
          disabled={page >= totalPages}
          onClick={() => goTo(page + 1)}
          aria-label="Next page"
        >
          Next
        </button>
      </div>
    </div>
  );
}

export default Pagination;
