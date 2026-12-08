/**
 * pmsQualitySync — PMS stage-wise QC checklists (upgrade §6) and in-house
 * machinery & utility requests (upgrade §7).
 *
 * Both live on the server: the QC gate is enforced by every stage-completion
 * endpoint, and machinery availability only moves inside a locked
 * transaction, so the screens call these verbs and render what comes back.
 */
import api, { getAuthToken } from './api';
import { rowsOf } from './resourceSync';

const API_BASE_URL = (import.meta.env.VITE_API_URL || import.meta.env.VITE_API_BASE_URL || '/api/v1').replace(/\/+$/, '');

// ── QC templates (on a stage template) ──────────────────────────────────────
export async function listQcTemplates(stageConfigId) {
  return rowsOf(await api.get('/pms/qc-templates/', { params: { stageConfigId, page_size: 200 } }));
}
export const createQcTemplate = (payload) => api.post('/pms/qc-templates/', payload);
export const updateQcTemplate = (id, payload) => api.patch(`/pms/qc-templates/${id}/`, payload);
export const deleteQcTemplate = (id) => api.delete(`/pms/qc-templates/${id}/`);
export async function reorderQcTemplates(stageConfigId, order) {
  return rowsOf(await api.post('/pms/qc-templates/reorder/', { stageConfigId, order }));
}

// ── Project QC checks ───────────────────────────────────────────────────────
export async function listQcItems(params) {
  const body = await api.get('/pms/qc-items/', { params: { page_size: 200, ...params } });
  return { items: rowsOf(body), byStage: body?.aggregates?.byStage || {} };
}
export const createQcItem = (payload) => api.post('/pms/qc-items/', payload);
export const updateQcItem = (id, payload) => api.patch(`/pms/qc-items/${id}/`, payload);
export const removeQcItem = (id, reason) => api.delete(`/pms/qc-items/${id}/`, { params: reason ? { reason } : null });
export const recordQcResult = (id, payload) => api.post(`/pms/qc-items/${id}/record/`, payload);
export const reopenQcItem = (id, reason) => api.post(`/pms/qc-items/${id}/reopen/`, { reason });
/** QC manager / reporting manager sign-off of a recorded result. */
export const approveQcItem = (id, remarks) => api.post(`/pms/qc-items/${id}/approve/`, { remarks: remarks || null });
/** Send a recorded result back for re-check (remark required). */
export const rejectQcItem = (id, remarks) => api.post(`/pms/qc-items/${id}/reject/`, { remarks });
export async function qcItemHistory(id) {
  return rowsOf(await api.get(`/pms/qc-items/${id}/history/`));
}
export const fetchQcReport = (params) => api.get('/pms/qc-reports/', { params });

// ── Machinery register and requests ─────────────────────────────────────────
export async function listMachineryAssets(params = {}) {
  return rowsOf(await api.get('/pms/machinery-assets/', { params: { page_size: 200, ...params } }));
}
export const createMachineryAsset = (payload) => api.post('/pms/machinery-assets/', payload);
export const updateMachineryAsset = (id, payload) => api.patch(`/pms/machinery-assets/${id}/`, payload);
/** A copy of the item as a new register row (fresh code, all units available, Active). */
export const cloneMachineryAsset = (id) => api.post(`/pms/machinery-assets/${id}/clone/`, {});

export async function listMachineryRequests(params = {}) {
  const body = await api.get('/pms/machinery-requests/', { params: { page_size: 200, ...params } });
  return { rows: rowsOf(body), aggregates: body?.aggregates || {} };
}
export const getMachineryRequest = (id) => api.get(`/pms/machinery-requests/${id}/`);
export const createMachineryRequest = (payload) => api.post('/pms/machinery-requests/', payload);
export const updateMachineryRequest = (id, payload) => api.patch(`/pms/machinery-requests/${id}/`, payload);
export const machineryAction = (id, verb, payload = {}) =>
  api.post(`/pms/machinery-requests/${id}/${verb}/`, payload);
/** Damaged / Needs Repair units back into stock (machinery admin). */
export const markMachineryRepaired = (requestId, returnId, payload = {}) =>
  api.post(`/pms/machinery-requests/${requestId}/returns/${returnId}/mark-repaired/`, payload);
export async function machineryHistory(id) {
  return rowsOf(await api.get(`/pms/machinery-requests/${id}/history/`));
}
export const fetchMachineryReport = (params) => api.get('/pms/machinery-reports/', { params });

/** Downloads one of the report endpoints as .xlsx (`?export=xlsx`). */
export async function downloadXlsx(path, params, filename) {
  const search = new URLSearchParams({ ...(params || {}), export: 'xlsx' });
  [...search.keys()].forEach((k) => { if (!search.get(k)) search.delete(k); });
  const res = await fetch(`${API_BASE_URL}${path}?${search}`, {
    headers: { Authorization: `Bearer ${getAuthToken()}` },
  });
  if (!res.ok) throw new Error(`Export failed (${res.status})`);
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
