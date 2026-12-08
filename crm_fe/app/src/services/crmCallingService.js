import { api } from './api';

/**
 * CRM round-robin calling pools, manual reassignment, assignment history,
 * the calling report and Mark as Won (upgrade spec sections 3 and 11).
 */

export function listCallingPools() {
  return api.get('/crm/calling-pools/', { query: { page_size: 200 } });
}

export function getCallingPoolTaskTypes() {
  return api.get('/crm/calling-pools/task-types/');
}

export function saveCallingPool(pool) {
  const { id, ...body } = pool;
  return id
    ? api.patch(`/crm/calling-pools/${encodeURIComponent(id)}/`, body)
    : api.post('/crm/calling-pools/', body);
}

export function deleteCallingPool(id) {
  return api.delete(`/crm/calling-pools/${encodeURIComponent(id)}/`);
}

/** `type` is `manual` (reassign) or `forward`; the remark is required. */
export function reassignCrmTask(taskId, { assigneeId, remark, type = 'manual' }) {
  return api.post(`/crm/tasks/${encodeURIComponent(taskId)}/reassign/`, { assigneeId, remark, type });
}

export function reassignLead(leadId, { ownerId, remark, transferOpenTasks = false }) {
  return api.post(`/crm/leads/${encodeURIComponent(leadId)}/reassign/`, { ownerId, remark, transferOpenTasks });
}

export async function fetchTaskAssignmentHistory(taskId) {
  const body = await api.get(`/crm/tasks/${encodeURIComponent(taskId)}/assignment-history/`);
  return body?.results || [];
}

export async function fetchLeadAssignmentHistory(leadId) {
  const body = await api.get(`/crm/leads/${encodeURIComponent(leadId)}/assignment-history/`);
  return body?.results || [];
}

export function fetchCallingReport(filters = {}) {
  const query = Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== '' && v != null));
  return api.get('/crm/calling-report/', { query });
}

export function markLeadWon(leadId) {
  return api.post(`/crm/leads/${encodeURIComponent(leadId)}/mark-won/`, {});
}

/** The leads a customer was won from (the customer page's "Source lead"). */
export async function fetchLeadsForCustomer(partyId) {
  const body = await api.get('/crm/leads/', { query: { partyId, page_size: 5 } });
  return body?.results || [];
}

export const ASSIGNMENT_TYPE_STYLES = {
  auto: 'bg-blue-50 text-blue-700 border-blue-200',
  manual: 'bg-slate-100 text-slate-700 border-slate-200',
  forward: 'bg-violet-50 text-violet-700 border-violet-200',
  fallback: 'bg-amber-50 text-amber-700 border-amber-200',
  escalated: 'bg-rose-50 text-rose-700 border-rose-200',
};
