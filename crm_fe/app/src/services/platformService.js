/**
 * platformService — cross-module reads (upgrade section 12): the dashboard
 * KPI payload and the server-side global search. Both are scoped on the
 * server (tenant, permissions, CRM access), so the screens render what comes
 * back without filtering it again.
 */
import api from './api';
import { rowsOf } from './resourceSync';

/** `GET /dashboard/kpis/` — only the blocks this role may see are present. */
export const fetchDashboardKpis = () => api.get('/dashboard/kpis/');

/** Types the command palette asks the server for (the rest it searches locally). */
export const SERVER_SEARCH_TYPES = ['purchaseOrder', 'grn', 'purchaseBill', 'customer', 'vendor', 'lead', 'task'];

/** `GET /search/?q=` — `{ type, id, label, sublabel, url }` rows. */
export async function globalSearch(q, { types = SERVER_SEARCH_TYPES, limit = 6, signal } = {}) {
  const body = await api.get('/search/', { params: { q, types: types.join(','), limit }, signal });
  return rowsOf(body);
}
