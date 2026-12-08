/**
 * Where a server notification opens (spec §8.2 click-through).
 *
 * The server sends `link` (or `payload.path`) for new notifications; older
 * rows only carry `entityType` + `entityId`, so those map to the record's page
 * here. Returns null when nothing more specific than the module is known.
 */

const ENTITY_ROUTES = {
  // The task's own page (status, reassign, history); the list has no deep link.
  CrmTask: (id) => `/crm/tasks/allocation/lead-task-${id}`,
  CrmTaskAllocation: (id) => `/crm/tasks/allocation/${id}`,
  CrmLead: (id) => `/crm/leads/${id}`,
  Lead: (id) => `/crm/leads/${id}`,
  CrmContract: (id) => `/crm/contracts/${id}`,
  CrmProject: (id) => `/crm/projects/${id}`,
};

/** A customer-portal order update (`pms.customer_task_update` etc.). */
export function isCustomerOrderNotification(entry) {
  if (!entry) return false;
  return entry.payload?.audience === 'customer' || /^pms\.customer_/.test(String(entry.type || ''));
}

export function routeForNotification(entry) {
  if (!entry) return null;
  // Order updates open the customer's own tracking page for that project.
  if (isCustomerOrderNotification(entry) && !entry.link && entry.payload?.projectId) {
    return `/customer/projects/${encodeURIComponent(entry.payload.projectId)}`;
  }
  // Older rows linked a task without a lead to the task list, which has no
  // deep link: open that task's own page instead.
  const legacyTask = /^\/crm\/tasks\?task=([^&#]+)/.exec(entry.link || '');
  if (legacyTask) return ENTITY_ROUTES.CrmTask(legacyTask[1]);
  if (entry.link) return entry.link;
  if (entry.payload?.path) return entry.payload.path;
  const make = ENTITY_ROUTES[entry.entityType || entry.entity_type];
  const id = entry.entityId || entry.entity_id;
  if (make && id) return make(encodeURIComponent(id));
  return null;
}

/** The path without its query string -- what the route-permission check reads. */
export function pathOnly(path) {
  return String(path || '').split('?')[0].split('#')[0];
}

export const NOTIFICATION_MODULES = [
  { id: 'crm', label: 'CRM' },
  { id: 'system', label: 'System' },
];

/** Reminder / overdue types render as alerts; task events count as tasks. */
export function notificationTone(type) {
  const t = String(type || '');
  if (t.endsWith('.task_overdue') || t.endsWith('_overdue')) return 'overdue';
  if (t.endsWith('.task_due_soon')) return 'warning';
  return 'info';
}

export function isTaskNotification(type) {
  return /\.task_|\.stage_assigned|delegat/.test(String(type || ''));
}
