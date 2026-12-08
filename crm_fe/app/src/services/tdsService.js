/**
 * TDS (we deduct as buyer) -- TDS_DYNAMIC_FLOW_SPEC Phase 1.
 *
 * Thin wrappers over /api/v1/tds/. The server owns every TDS figure: the
 * engine (TdsCalculationService) computes, snapshots and posts; these calls
 * only read and preview.
 */
import { api, ApiError, getApiBaseUrl, getAuthToken } from './api';

export const CONSTITUTIONS = ['Proprietorship', 'Individual', 'HUF', 'Partnership', 'LLP', 'Company', 'Other'];
export const FIRM_CONSTITUTIONS = ['Proprietorship', 'Partnership', 'LLP', 'Company', 'Other'];
export const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

export const TDS_MODES = [
  { value: 'firm_default', label: 'Firm default (section master)' },
  { value: 'custom', label: 'Custom rate' },
  { value: 'exempt', label: 'Exempt' },
];

export const RATE_BASIS_LABEL = {
  individual_huf: 'Individual / HUF rate',
  other: 'Others rate',
  party_custom: 'Party custom rate',
  override: 'Transaction override',
  no_pan_206aa: 'No PAN (Sec 206AA)',
  sec197: 'Sec 197 certificate',
  locked_snapshot: 'Rate frozen at first post',
  multi_section: 'Several sections (per line)',
};

export const SEVERITY_CLASS = {
  error: 'border-rose-300 bg-rose-50 text-rose-800 dark:bg-rose-500/10 dark:text-rose-300 dark:border-rose-500/30',
  warning: 'border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-500/10 dark:text-amber-300 dark:border-amber-500/30',
  info: 'border-sky-200 bg-sky-50 text-sky-800 dark:bg-sky-500/10 dark:text-sky-300 dark:border-sky-500/30',
};

const rows = (res) => (Array.isArray(res) ? res : res?.results || []);

export const tdsApi = {
  getConfig: () => api.get('/tds/config/'),
  saveConfig: (data) => api.put('/tds/config/', data),
  listSections: (query = {}) => api.get('/tds/sections/', { query: { page_size: 200, ...query } }).then(rows),
  updateSection: (id, data) => api.patch(`/tds/sections/${id}/`, data),
  createSection: (data) => api.post('/tds/sections/', data),
  mapping: () => api.get('/tds/sections/mapping/').then(rows),
  listYears: () => api.get('/tds/financial-years/').then(rows),
  closeYear: (id, reason) => api.post(`/tds/financial-years/${id}/close/`, { reason }),
  reopenYear: (id, reason) => api.post(`/tds/financial-years/${id}/reopen/`, { reason }),
  listCertificates: (partyId) => api.get('/tds/certificates/', { query: { partyId, page_size: 100 } }).then(rows),
  createCertificate: (data) => api.post('/tds/certificates/', data),
  updateCertificate: (id, data) => api.patch(`/tds/certificates/${id}/`, data),
  deactivateCertificate: (id, reason) => api.delete(`/tds/certificates/${id}/`, { query: { reason } }),
  panCheck: (data) => api.post('/tds/pan-check/', data),
  preview: (data) => api.post('/tds/preview/', data),
  billDetail: (billId) => api.get(`/tds/bills/${billId}/`),
  vendorLedger: (vendorId, query = {}) => api.get(`/tds/vendors/${vendorId}/ledger/`, { query }),
  ledger: (query = {}) => api.get('/tds/ledger/', { query }),
  // -- Phase 2: challans, reconciliation, dashboard, opening balances, warnings
  dashboard: (query = {}) => api.get('/tds/dashboard/', { query }),
  listChallans: (query = {}) => api.get('/tds/challans/', { query }).then(rows),
  getChallan: (id) => api.get(`/tds/challans/${id}/`),
  createChallan: (data) => api.post('/tds/challans/', data),
  cancelChallan: (id, reason) => api.post(`/tds/challans/${id}/cancel/`, { reason }),
  allocateChallan: (id, allocations) => api.post(`/tds/challans/${id}/allocate/`, { allocations }),
  autoMatchChallan: (id) => api.post(`/tds/challans/${id}/auto-match/`, {}),
  removeAllocation: (id, allocId, reason) => api.post(`/tds/challans/${id}/allocations/${allocId}/remove/`, { reason }),
  refundCredit: (id, data) => api.post(`/tds/excess-credits/${id}/refund/`, data),
  reconciliation: (query = {}) => api.get('/tds/reconciliation/', { query }),
  deductions: (query = {}) => api.get('/tds/deductions/', { query }).then(rows),
  dueDateRules: () => api.get('/tds/due-date-rules/', { query: { page_size: 200 } }).then(rows),
  updateDueDateRule: (id, data) => api.patch(`/tds/due-date-rules/${id}/`, data),
  warnings: (query = {}) => api.get('/tds/warnings/', { query }),
  importOpening: async (file, dryRun = true) => {
    // Multipart upload: apiClient always sends JSON, so this one uses fetch.
    const form = new FormData();
    form.append('file', file);
    form.append('dryRun', dryRun ? 'true' : 'false');
    const res = await fetch(`${getApiBaseUrl()}/tds/opening-balances/import/`, {
      method: 'POST', body: form, headers: { Authorization: `Bearer ${getAuthToken()}` },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(body?.message || `Import failed (${res.status})`, { status: res.status, payload: body, endpoint: '/tds/opening-balances/import/' });
    return body;
  },
  openingImports: () => api.get('/tds/opening-balances/imports/').then(rows),
  // -- Phase 3: returns, Form 16A, maker-checker
  returns: (query = {}) => api.get('/tds/returns/', { query }),
  register: (query = {}) => api.get('/tds/returns/register/', { query }),
  prepareReturn: (data) => api.post('/tds/returns/prepare/', data),
  fileReturn: (id, data) => api.post(`/tds/returns/${id}/file/`, data),
  form16a: (query = {}) => api.get('/tds/form16a/', { query }),
  saveForm16a: (data) => api.post('/tds/form16a/', data),
  approvals: (query = {}) => api.get('/tds/approvals/', { query }).then(rows),
  approve: (id, note) => api.post(`/tds/approvals/${id}/approve/`, { note }),
  reject: (id, note) => api.post(`/tds/approvals/${id}/reject/`, { note }),
  withdraw: (id) => api.post(`/tds/approvals/${id}/withdraw/`, {}),
};

/** Downloads a TDS export (xlsx / csv / template) with the session token. */
export async function downloadTdsFile(path, params, filename) {
  const search = new URLSearchParams();
  Object.entries(params || {}).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '') search.append(k, v); });
  const qs = search.toString();
  const res = await fetch(`${getApiBaseUrl()}${path}${qs ? `?${qs}` : ''}`, {
    headers: { Authorization: `Bearer ${getAuthToken()}` },
  });
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const DEDUCTOR_CATEGORIES = [
  { value: 'non_government', label: 'Non-government deductor' },
  { value: 'government_challan', label: 'Government office (pays by challan)' },
  { value: 'government_book_entry', label: 'Government office (book entry, no challan)' },
];

export const MINOR_HEADS = [
  { value: '200', label: '200 · TDS payable by taxpayer' },
  { value: '400', label: '400 · Regular assessment (demand)' },
];

/** Base and totals the preview needs, from bill-form line items (server re-computes on post). */
export function billFormAmounts(lines = []) {
  let taxable = 0;
  let gst = 0;
  let exempt = 0;
  const sections = {};
  (lines || []).forEach((it) => {
    // The editor's `amount` already includes GST, so the base is built from
    // qty x rate less the line discount (the server recomputes on post).
    const qty = Number(it.qty ?? it.quantity ?? 0) || 0;
    const rate = Number(it.rate ?? it.price ?? 0) || 0;
    const gross = qty * rate;
    const discPct = Number(it.discount ?? it.discountPercent ?? 0) || 0;
    const value = gross - (gross * discPct) / 100;
    const rawTax = it.tax !== undefined && it.tax !== '' ? Number(it.tax) : (it.taxRate !== undefined ? Number(it.taxRate) : 18);
    const taxPct = Number.isFinite(rawTax) ? rawTax : 18;
    taxable += value;
    gst += (value * taxPct) / 100;
    if (it.tdsExempt) exempt += value;
    else if (it.tdsSectionCode) sections[it.tdsSectionCode] = (sections[it.tdsSectionCode] || 0) + value;
  });
  const round = (n) => Math.round(n * 100) / 100;
  // Phase 3: per-line sections -> [{sectionCode, amount}]; '' = the default section.
  const named = Object.values(sections).reduce((a, b) => a + b, 0);
  const sectionParts = Object.keys(sections).length
    ? [{ sectionCode: '', amount: round(taxable - exempt - named) }, ...Object.entries(sections).map(([sectionCode, amount]) => ({ sectionCode, amount: round(amount) }))]
    : undefined;
  return { taxable: round(taxable), gst: round(gst), exempt: round(exempt), total: round(taxable + gst), sectionParts };
}

export function warningCodes(result) {
  return new Set((result?.warnings || []).map((w) => w.code));
}
