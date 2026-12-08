// Owner decision 2 (2026-12-01): a cancelled / void payment disbursed nothing.
// Every client-side total over payments skips it; the server already does.

/** True for a payment voucher that was cancelled or voided. */
export function isVoidPayment(p) {
  return /^(cancel|void)/i.test(String(p?.status || '').trim());
}

/** True when the record carries a number the server computed. */
export function hasServerNumber(value) {
  return value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value));
}

/**
 * The still-unapplied (advance) part of a live payment: the server's
 * `unallocatedAmount` when it sent one, else the whole amount of a payment
 * marked as an advance. 0 for cancelled payments and advance applications.
 */
export function openAdvanceOf(p) {
  if (!p || isVoidPayment(p) || p.advanceApplied || p.mode === 'Advance Adjustment') return 0;
  if (hasServerNumber(p.unallocatedAmount)) return Math.max(0, Number(p.unallocatedAmount));
  return p.paymentType === 'Advance' ? Math.max(0, Number(p.amount) || 0) : 0;
}
