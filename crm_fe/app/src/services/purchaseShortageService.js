import { api } from './api';

/**
 * V2 phase 4 / 5 purchase helpers: the sales-side shortage check, PO
 * generation for the missing parts, GRN cost adjustment and the expense
 * (non-inventory) bills list.
 */

/** Fired after anything that changes stock (a GRN). Shortage panels refetch on it. */
export const STOCK_CHANGED_EVENT = 'sweven:stock-changed';

export function notifyStockChanged(detail = {}) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(STOCK_CHANGED_EVENT, { detail }));
  }
}

/** Shortage of a saved Sales Order / Quotation. */
export function fetchSourceShortage(sourceType, sourceId) {
  return api.get('/purchase/shortage/', { query: { sourceType, sourceId } });
}

/** Shortage of lines still being edited (`[{ itemId, qty }]`). */
export function checkLinesShortage(lines, { sourceType, sourceId } = {}) {
  return api.post('/purchase/shortage/', {
    lines,
    ...(sourceType && sourceId ? { sourceType, sourceId } : {}),
  });
}

/** One PO per vendor for `[{ itemId, vendorId, qty, rate }]`, linked to the source. */
export function generateShortagePOs({ sourceType, sourceId, sourceNumber, requirements, status, expectedDate, notes, lines }) {
  return api.post('/purchase/orders/generate-from-shortage/', {
    sourceType, sourceId, sourceNumber, requirements, status, expectedDate, notes, lines,
  });
}

/** Expense / non-inventory purchase bills for Accounts -> Expenses. */
export function fetchNonInventoryBills() {
  return api.get('/purchase/expenses/non-inventory-bills/');
}

/** Billed UOM / qty / rate / amount and landed charges of a draft GRN. */
export function saveGrnCost(receiptId, { landedCharges, lines }) {
  return api.post(`/purchase/receipts/${receiptId}/cost/`, { landedCharges, lines });
}

export const PO_TYPE_INVENTORY = 'Inventory';
export const PO_TYPE_EXPENSE = 'Expense / Non-Inventory';
export const PO_TYPES = [PO_TYPE_INVENTORY, PO_TYPE_EXPENSE];
export const PURCHASE_SUB_TYPES = ['Stationery', 'Maintenance', 'Admin Supplies', 'Housekeeping', 'IT & Software', 'Services', 'Other'];

/** Stock cost per stock unit for a GRN line: (bill amount + landed share) / stock qty. */
export function grnUnitCost({ stockQty, billAmount, landedShare = 0 }) {
  const qty = Number(stockQty) || 0;
  if (qty <= 0) return 0;
  return Math.round(((Number(billAmount) || 0) + (Number(landedShare) || 0)) / qty * 10000) / 10000;
}

// ── Owner decision 3 (2026-12-01): GST-exclusive / GST-inclusive billed amount ──
export const BILLED_TAX_MODES = [
  { value: 'exclusive', label: 'GST extra (exclusive)' },
  { value: 'inclusive', label: 'GST included (inclusive)' },
];

const round2 = (v) => Math.round((Number(v) || 0) * 100 + Number.EPSILON * 100) / 100;

/**
 * The bill line a GRN billed amount produces, mirroring the server:
 * exclusive -> taxable = amount, GST on top; inclusive -> taxable =
 * amount / (1 + tax%), GST = the remainder, total = the amount billed.
 */
export function billedAmountSplit({ amount, taxPct, mode }) {
  const gross = round2(amount);
  const pct = taxPct === undefined || taxPct === null || taxPct === '' ? 18 : Number(taxPct) || 0;
  if (mode === 'inclusive') {
    const taxable = round2(gross / (1 + pct / 100));
    return { taxable, gst: round2(gross - taxable), total: gross, pct };
  }
  const gst = round2(gross * pct / 100);
  return { taxable: gross, gst, total: round2(gross + gst), pct };
}

/** The firm's default billed-amount mode: `{ billedAmountTaxMode }`. */
export function fetchGrnBillingSettings() {
  return api.get('/purchase/receipts/settings/');
}

export function saveGrnBillingSettings(billedAmountTaxMode) {
  return api.put('/purchase/receipts/settings/', { billedAmountTaxMode });
}
