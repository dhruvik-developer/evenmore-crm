// Owner decision 3 (2026-12-01): show whether a bill line's GRN billed amount
// was entered GST-exclusive (GST added on top) or GST-inclusive.

const num = (v) => Number(v) || 0;

/** Lines whose amount came from what the vendor billed at the GRN. */
export function grnBilledLines(bill) {
  const lines = bill?.items || bill?.lineItems || [];
  return lines.filter((it) =>
    num(it.inclusiveGross) > 0
    || (it.orderedRate !== null && it.orderedRate !== undefined)
    || it.billedUom || num(it.billedQty) > 0);
}

export function isInclusiveLine(it) {
  return it?.billedAmountTaxMode === 'inclusive' && num(it.inclusiveGross) > 0;
}

/** One-line description of a line's billed-amount mode, for the view and print. */
export function billedModeText(it, formatMoney) {
  const fmt = formatMoney || ((v) => num(v).toFixed(2));
  if (isInclusiveLine(it)) {
    const gst = Math.round((num(it.inclusiveGross) - num(it.inclusiveTaxable)) * 100) / 100;
    return `GRN billed ${fmt(it.inclusiveGross)} incl. GST (inclusive): taxable ${fmt(it.inclusiveTaxable)} + GST ${it.tax ?? 18}% ${fmt(gst)}`;
  }
  return 'GRN billed amount GST-exclusive: GST added on top';
}
