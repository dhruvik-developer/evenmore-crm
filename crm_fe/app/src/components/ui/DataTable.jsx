import React, { useState, useMemo, useEffect } from 'react';
import { ArrowUpDown, MoreVertical, Search, Download } from 'lucide-react';
import Pagination from './Pagination';
import { useCollectionsHydrating } from '../../context/ERPContext';

/**
 * DataTable — Unified CRM/ERP/HRMS Data Table.
 * Supports both ERP props (header, accessor, title, subtitle, searchFilter, keyExtractor)
 * and CRM/HRMS props (label, key, searchable, selectable, emptyTitle, emptyDesc, etc.)
 *
 * Column options beyond key/header/render:
 *   align: 'right' | 'center'   right-aligned cells use tabular figures
 *   nowrap: true                keep the cell on one line
 *   pin: 'right' | false        force / stop pinning (a trailing "Actions" column pins by default)
 *   exportOnly: true            not drawn; only included in the CSV export (and the search)
 *   export: false               drawn, but left out of the CSV export
 *   exportLabel: 'Code'         CSV header instead of header/label
 *   exportValue: (row) => any   CSV value instead of row[key]
 * Table props: loading (placeholder rows), compact (denser rows).
 */
// A trailing column whose job is row actions stays pinned to the card's right
// edge while the other columns scroll underneath it (folded in from
// TableFitScope, BUG-068..071).
function isActionsColumn(col) {
  if (!col) return false;
  if (col.pin === 'right') return true;
  if (col.pin === false) return false;
  const key = String(col.key || col.accessor || col.id || '').toLowerCase();
  const title = typeof (col.header || col.label || col.title) === 'string'
    ? String(col.header || col.label || col.title).trim().toLowerCase()
    : '';
  return key === 'actions' || key === 'action' || /^actions?\b/.test(title);
}

// `col.nowrap` keeps a cell on one line (dates, amounts, codes).
function alignClass(col) {
  const nowrap = col.nowrap ? ' whitespace-nowrap' : '';
  if (col.align === 'right') return `text-right tabular-nums${nowrap}`;
  if (col.align === 'center') return `text-center${nowrap}`;
  return `text-left${nowrap}`;
}

export function DataTable({
  title,
  subtitle,
  columns = [],
  data = [],
  rowKey = 'id',
  keyExtractor,
  selectable = false,
  selected = [],
  onSelectChange,
  onRowClick,
  actions,
  searchable,
  searchPlaceholder = 'Search…',
  searchFilter,
  emptyMessage,
  emptyTitle = 'No records found',
  emptyDesc = 'There are no records matching your current filter criteria.',
  emptyAction,
  pageSize: initialPageSize = 10,
  pageSizeOptions = [10, 20, 50, 100],
  paginated: showPagination = true,
  action,
  exportable = true,
  rowClassName,
  getRowClassName,
  loading,
  compact = false,
  embedded = false,
}) {
  // While the rows are still loading, show placeholder rows instead of the
  // "no records" message. Left unset, an empty table follows the ERP
  // collections this screen is still loading (as KpiCard does).
  const hydrating = useCollectionsHydrating();
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState('');
  const [sortDir, setSortDir] = useState('asc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(initialPageSize);

  // `exportOnly` columns are not drawn; they only feed the CSV export, so
  // fields merged into another column's sub-line still reach the file.
  const visibleColumns = useMemo(() => columns.filter((col) => col && !col.exportOnly), [columns]);
  const lastCol = visibleColumns[visibleColumns.length - 1];
  const pinLastColumn = !actions && isActionsColumn(lastCol);

  const isSearchEnabled = searchable === false
    ? false
    : (Boolean(searchable) || !!searchFilter || searchPlaceholder !== 'Search…' || !!title);

  const safeData = useMemo(() => (Array.isArray(data) ? data : []), [data]);
  const isLoading = Boolean(loading ?? (hydrating && safeData.length === 0));

  // Filter
  const filtered = useMemo(() => {
    if (!isSearchEnabled || !search.trim()) return safeData;
    const q = search.toLowerCase().trim();

    if (typeof searchFilter === 'function') {
      try {
        return safeData.filter((row) => searchFilter(row, q));
      } catch (err) {
        console.warn('Error in searchFilter:', err);
      }
    }

    return safeData.filter((row) => {
      if (!row) return false;
      return columns.some((col) => {
        const k = col.key || col.accessor || col.id;
        if (!k) return false;
        const val = row[k];
        return val != null && String(val).toLowerCase().includes(q);
      });
    });
  }, [safeData, search, isSearchEnabled, searchFilter, columns]);

  // Sort
  const sorted = useMemo(() => {
    if (!sortKey) return filtered;
    return [...filtered].sort((a, b) => {
      const av = a?.[sortKey] ?? '';
      const bv = b?.[sortKey] ?? '';
      const cmp = String(av).toLowerCase().localeCompare(String(bv).toLowerCase(), undefined, { numeric: true });
      return sortDir === 'asc' ? cmp : -cmp;
    });
  }, [filtered, sortKey, sortDir]);

  // Paginate
  const paginated = useMemo(() => {
    const start = (page - 1) * pageSize;
    return sorted.slice(start, start + pageSize);
  }, [sorted, page, pageSize]);

  useEffect(() => {
    const maxPage = Math.max(1, Math.ceil(sorted.length / pageSize));
    if (page > maxPage) {
      setPage(1);
    }
  }, [sorted.length, page, pageSize]);

  function getRowKey(row, index) {
    if (typeof keyExtractor === 'function') {
      try {
        const k = keyExtractor(row);
        if (k != null) return k;
      } catch {
        // fallback
      }
    }
    if (rowKey && row && row[rowKey] != null) return row[rowKey];
    if (row && row.id != null) return row.id;
    if (row && row.code != null) return row.code;
    return `row-${index}`;
  }

  function toggleSort(key) {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir('asc');
    }
  }

  const allChecked = paginated.length > 0 && paginated.every((r, idx) => selected.includes(getRowKey(r, idx)));

  function toggleAll() {
    if (!onSelectChange) return;
    const pageKeys = paginated.map((r, idx) => getRowKey(r, idx));
    if (allChecked) {
      onSelectChange(selected.filter((k) => !pageKeys.includes(k)));
    } else {
      onSelectChange([...new Set([...selected, ...pageKeys])]);
    }
  }

  function toggleRow(key) {
    if (!onSelectChange) return;
    onSelectChange(selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key]);
  }

  const handleExportCSV = () => {
    try {
      if (!safeData || safeData.length === 0) return;
      
      // Every column except row actions and `export: false` ones, including
      // `exportOnly` columns. `exportLabel` / `exportValue(row)` override the
      // CSV header / value of a column.
      const exportCols = columns.filter(
        (col) => col && col.key !== 'actions' && col.id !== 'actions' && col.export !== false
      );
      const headers = exportCols.map((c) => {
        const raw = c.exportLabel ?? c.header ?? c.label ?? c.title ?? c.key ?? '';
        const label = typeof raw === 'string' || typeof raw === 'number' ? String(raw) : String(c.key || c.accessor || c.id || '');
        return `"${label.replace(/"/g, '""')}"`;
      });
      
      const rows = filtered.map((row) => {
        return exportCols.map((col) => {
          const k = col.key || col.accessor || col.id;
          let cellVal;
          if (typeof col.exportValue === 'function') {
            try {
              cellVal = col.exportValue(row);
            } catch {
              cellVal = '';
            }
          } else {
            cellVal = k != null && row ? row[k] : '';
          }
          if (typeof cellVal === 'object' && cellVal !== null) {
            cellVal = JSON.stringify(cellVal);
          }
          let text = String(cellVal ?? '');
          // Spreadsheet formula injection: a cell starting with = + @ (or a
          // non-numeric "-") would run as a formula when the CSV is opened.
          if (/^[=+@\t\r]/.test(text) || (/^-/.test(text) && Number.isNaN(Number(text)))) {
            text = `'${text}`;
          }
          return `"${text.replace(/"/g, '""')}"`;
        }).join(',');
      });

      const csvContent = [headers.join(','), ...rows].join('\r\n');
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const cleanTitle = (title || 'export').toLowerCase().replace(/[^a-z0-9]/g, '-');
      link.setAttribute('href', url);
      link.setAttribute('download', `${cleanTitle}-${new Date().toISOString().split('T')[0]}.csv`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Failed to export table CSV:', err);
    }
  };

  function renderCell(col, row) {
    const key = col.key || col.accessor || col.id;
    const val = key != null && row ? row[key] : undefined;

    if (typeof col.render === 'function') {
      try {
        // If render explicitly expects 2 args
        if (col.render.length >= 2) {
          return col.render(val, row);
        }
        // If label is defined (HRMS style single-arg value function)
        if (col.label !== undefined && key !== undefined && val !== undefined) {
          return col.render(val, row);
        }
        // ERP and general row-based render
        return col.render(row, row);
      } catch (err) {
        console.warn('Error in DataTable renderCell:', err);
        return val != null ? String(val) : '—';
      }
    }

    return val != null ? String(val) : '—';
  }

  return (
    <div className={embedded ? 'w-full overflow-hidden' : 'table-card bg-card rounded-xl border border-border shadow-xs overflow-hidden'}>
      {/* Optional Card Header with Title, Subtitle, and Search / Action */}
      {(title || isSearchEnabled || action) && (
        <div className="data-table-toolbar px-4 py-3 border-b border-border flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-card-alt">
          <div className="min-w-0 lg:min-w-auto">
            {title && <h3 className="font-semibold text-text text-sm tracking-tight">{title}</h3>}
            {subtitle && <p className="text-xs text-muted mt-0.5">{subtitle}</p>}
          </div>

          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 w-full sm:w-auto">
            {isSearchEnabled && (
              <div className="relative flex items-center flex-1 min-w-0 lg:min-w-auto sm:flex-none sm:w-64">
                <Search size={14} className="absolute left-3 text-muted pointer-events-none" />
                <input
                  type="text"
                  placeholder={searchPlaceholder}
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                  aria-label={searchPlaceholder}
                  className="w-full h-9 pl-8.5 pr-3 bg-card border border-border rounded-[10px] text-[13px] text-text placeholder:text-muted focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition shadow-2xs"
                />
              </div>
            )}
            {exportable && safeData.length > 0 && (
              <button
                type="button"
                onClick={handleExportCSV}
                title="Export table to CSV"
                aria-label="Export table to CSV"
                className="btn-icon btn-icon-bordered shrink-0"
              >
                <Download size={15} />
              </button>
            )}
            {action && <div>{action}</div>}
          </div>
        </div>
      )}

      {/* Table Content */}
      <div className="table-scroll overflow-auto max-h-[70dvh]">
        {/* Wide tables keep legible column widths and scroll inside this box
            on narrow screens instead of crushing cells. */}
        <table className={`data-table w-full text-left${visibleColumns.length > 4 ? ' min-w-[640px] lg:min-w-0' : ''}${actions || pinLastColumn ? ' has-pinned-actions' : ''}${compact ? ' is-compact' : ''}`}>
          <thead className="sticky top-0 z-10">
            <tr>
              {selectable && (
                <th className="col-check w-10 text-center">
                  <input
                    type="checkbox"
                    className="row-check rounded border-border text-primary focus:ring-primary cursor-pointer"
                    checked={allChecked}
                    onChange={toggleAll}
                    aria-label="Select all"
                  />
                </th>
              )}
              {visibleColumns.map((col, idx) => {
                const colTitle = col.header || col.label || col.title || '';
                const colKey = col.key || col.accessor || col.id || `col-${idx}`;
                const alignCls = alignClass(col);
                const pinCls = pinLastColumn && idx === visibleColumns.length - 1 ? ' col-pin-right' : '';

                return (
                  <th
                    key={colKey}
                    style={col.width ? { width: col.width } : {}}
                    className={`${alignCls}${pinCls}`}
                    aria-sort={col.sortable && sortKey === colKey ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}
                  >
                    {col.sortable ? (
                      <button
                        type="button"
                        className={`inline-flex items-center gap-1 font-semibold uppercase text-inherit hover:text-primary transition cursor-pointer ${
                          col.align === 'right' ? 'ml-auto justify-end' : col.align === 'center' ? 'mx-auto justify-center' : 'justify-start'
                        }`}
                        onClick={() => toggleSort(colKey)}
                      >
                        <span>{colTitle}</span>
                        <ArrowUpDown
                          size={12}
                          className={sortKey === colKey ? 'text-primary' : 'text-muted/60'}
                        />
                      </button>
                    ) : (
                      <div className={`w-full ${col.align === 'right' ? 'text-right' : col.align === 'center' ? 'text-center' : 'text-left'}`}>
                        <span>{colTitle}</span>
                      </div>
                    )}
                  </th>
                );
              })}
              {actions && (
                <th className="col-more col-pin-right text-center w-12">
                  <MoreVertical size={14} className="mx-auto text-muted" aria-hidden="true" />
                  <span className="sr-only">Actions</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {paginated.map((row, index) => {
              const rowId = getRowKey(row, index);
              const isRowSelected = selected.includes(rowId);
              const customRowClass = typeof getRowClassName === 'function'
                ? getRowClassName(row, index)
                : typeof rowClassName === 'function'
                ? rowClassName(row, index)
                : (rowClassName || '');

              return (
                <tr
                  key={rowId}
                  className={`transition-colors ${customRowClass || 'hover:bg-card-hover'} ${isRowSelected ? 'bg-primary-subtle' : ''} ${
                    onRowClick ? 'cursor-pointer' : ''
                  }`}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                >
                  {selectable && (
                    <td className="col-check text-center" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        className="row-check rounded border-border text-primary focus:ring-primary cursor-pointer"
                        checked={isRowSelected}
                        onChange={() => toggleRow(rowId)}
                        aria-label="Select row"
                      />
                    </td>
                  )}
                  {visibleColumns.map((col, idx) => {
                    const colKey = col.key || col.accessor || col.id || `col-${idx}`;
                    const alignCls = alignClass(col);
                    const pinCls = pinLastColumn && idx === visibleColumns.length - 1 ? ' col-pin-right' : '';

                    return (
                      <td
                        key={colKey}
                        style={col.width ? { width: col.width } : {}}
                        className={`${alignCls}${pinCls}`}
                      >
                        {renderCell(col, row)}
                      </td>
                    );
                  })}
                  {actions && (
                    <td className="col-pin-right text-center" onClick={(e) => e.stopPropagation()}>
                      {actions(row)}
                    </td>
                  )}
                </tr>
              );
            })}
            {isLoading && paginated.length === 0 && Array.from({ length: 5 }).map((_, r) => (
              <tr key={`loading-${r}`} aria-hidden="true">
                {selectable && <td className="col-check" />}
                {visibleColumns.map((col, idx) => (
                  <td key={col.key || col.accessor || col.id || `col-${idx}`}>
                    <span className="block h-3.5 rounded bg-border/80 animate-pulse" style={{ width: `${50 + ((r * 7 + idx * 13) % 40)}%` }} />
                  </td>
                ))}
                {actions && <td className="col-pin-right" />}
              </tr>
            ))}
            {isLoading && paginated.length === 0 && (
              <tr className="sr-only">
                <td colSpan={visibleColumns.length + (selectable ? 1 : 0) + (actions ? 1 : 0)} aria-live="polite">Loading records…</td>
              </tr>
            )}
            {!isLoading && paginated.length === 0 && (
              <tr>
                <td
                  colSpan={visibleColumns.length + (selectable ? 1 : 0) + (actions ? 1 : 0)}
                  className="empty-row py-12 px-4 text-center"
                >
                  {/* Pinned to the visible part of the scroll box, so on a phone
                      the message is not cut off by a table wider than the screen. */}
                  <div className="sticky left-4 flex flex-col items-center justify-center space-y-2 w-[min(calc(100vw-72px),100%)] lg:w-auto lg:mx-auto">
                    <p className="font-semibold text-text text-sm">{emptyMessage || emptyTitle}</p>
                    <p className="text-xs text-muted max-w-sm">{emptyDesc}</p>
                    {emptyAction && <div className="pt-2">{emptyAction}</div>}
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination Footer */}
      {showPagination && sorted.length > 0 && (
        <div className="data-table-footer border-t border-border-subtle bg-card">
          <Pagination
            total={sorted.length}
            page={page}
            pageSize={pageSize}
            pageSizeOptions={pageSizeOptions}
            onPageSizeChange={(newSize) => {
              setPageSize(newSize);
              setPage(1);
            }}
            onChange={setPage}
          />
        </div>
      )}
    </div>
  );
}

export default DataTable;
