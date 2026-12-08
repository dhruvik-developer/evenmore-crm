import React from 'react';
import './tableFitScope.css';

/**
 * Opt-in wrapper for wide registers (BUG-068..071).
 *
 * At laptop widths (1015-1204px) the right-hand columns of a wide register --
 * usually Balance / Status / Actions -- sat beyond a faint horizontal scrollbar
 * at the bottom of a 70vh box, so they read as clipped. Inside this scope:
 * header labels wrap below 1015px and stay on one line from there up, the scrollbar is
 * a visible size, and the last column (the row actions) stays pinned to the
 * card's right edge while the middle columns scroll underneath it.
 *
 * Page-level on purpose: it leaves the shared DataTable untouched.
 */
export function TableFitScope({ children, className = '' }) {
  return <div className={`table-fit-scope min-w-0 ${className}`}>{children}</div>;
}

export default TableFitScope;
