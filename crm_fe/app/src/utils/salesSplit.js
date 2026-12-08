// ── Sales invoice / cash allocation split ───────────────────────────────────
//
// Same basis as the sales order: Total Sales Value = Invoice Base + Cash, all
// before GST. GST is charged on the invoice base only -- the cash portion is
// never taxed -- so the tax invoice total is base + GST on the base.

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** The pre-GST amount the tax invoice is raised on. */
export function invoiceBaseOf(inv) {
  return round2(inv?.formalBaseAmount ?? inv?.taxableAmount ?? inv?.taxableValue ?? inv?.subtotal ?? 0);
}

/**
 * Total Sales Value on the pre-GST basis. Invoices saved by the older create
 * form stored it GST-inclusive (tax invoice total + cash); those are read back
 * as base + cash so the invoice GST does not show up as "unallocated".
 */
export function splitTotalOf(inv) {
  const base = invoiceBaseOf(inv);
  const cash = round2(inv?.cashAmount);
  const stored = round2(inv?.totalSalesValue);
  if (!(stored > 0)) return round2(base + cash);
  const invoiceTotal = round2(inv?.total ?? inv?.grandTotal);
  const storedInclusive = invoiceTotal > base + 0.01 && Math.abs(stored - (invoiceTotal + cash)) < 0.01;
  return storedInclusive ? round2(base + cash) : stored;
}
