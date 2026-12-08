import { toISODate, getCurrentISODate } from '../../../utils/dateUtils';

/**
 * One CRM task-status vocabulary (BUG-033).
 *
 * Stored statuses are the server's (apps/crm/models.py TASK_STATUSES):
 * Open · In Progress · Waiting · Completed · Cancelled. Task Allocation's
 * "Pending" means the same as "Open" and is shown as "Open".
 *
 * "Overdue" is never stored — it is derived: an open task whose due date is
 * before today (local calendar day). Every screen (Dashboard, Reports, Leads,
 * Tasks, Task Allocation) asks these helpers instead of comparing dates itself.
 */

export const CLOSED_TASK_STATUSES = ['Completed', 'Cancelled'];

/** Stored-status synonyms folded onto the shared vocabulary. */
const SYNONYMS = { Pending: 'Open', Due: 'Open', 'Not Started': 'Open' };

export function normaliseTaskStatus(status) {
  const s = String(status || '').trim();
  if (!s) return 'Open';
  return SYNONYMS[s] || s;
}

export function isTaskOpen(task) {
  return !CLOSED_TASK_STATUSES.includes(normaliseTaskStatus(task?.status));
}

/** The task's due day as YYYY-MM-DD ('' when it has none). */
export function taskDueISO(task) {
  return toISODate(task?.dueDate || task?.dueAt || task?.deadline || '');
}

export function isTaskOverdue(task, todayISO = getCurrentISODate()) {
  if (!isTaskOpen(task)) return false;
  const due = taskDueISO(task);
  return Boolean(due) && due < todayISO;
}

/** What a status badge shows: the stored status, or "Overdue" when derived. */
export function taskDisplayStatus(task, todayISO = getCurrentISODate()) {
  if (isTaskOverdue(task, todayISO)) return 'Overdue';
  return normaliseTaskStatus(task?.status);
}
