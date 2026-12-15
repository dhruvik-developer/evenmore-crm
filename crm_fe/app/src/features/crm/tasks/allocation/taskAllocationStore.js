import { useCrmStore } from '../../../../stores/crmStore';
import { useAppStore } from '../../../../stores/appStore';
import {
  activeDepartmentNames,
  mergeDepartmentNames,
  useDepartmentStore,
} from '../../../../stores/departmentStore';
import { useDepartmentNames } from '../../../administration/departments/DepartmentSelect';
import { parseDateTime, toISODate } from '../../../../utils/dateUtils';

/**
 * Who can be allocated work, and the departments they sit in — from the roster.
 * The roster lists a person once per CRM role, so it is de-duplicated by id.
 */
export function loadEmployees() {
  const seen = new Set();
  return (useCrmStore.getState().teamMembers || []).filter((member) => {
    if (!member?.id || seen.has(member.id)) return false;
    seen.add(member.id);
    return true;
  });
}

/**
 * Every department: the managed list from Administration -> Departments merged
 * with the ones on the roster, so a department created a moment ago shows up
 * even before anyone is assigned to it. Reading it also starts the first load
 * of the managed list.
 */
export function loadDepartments() {
  const store = useDepartmentStore.getState();
  if (store.status === 'idle') store.load();
  return mergeDepartmentNames(
    activeDepartmentNames(store.departments),
    loadEmployees().map((m) => m.department),
  );
}

/** Reactive `loadDepartments()` for components: re-renders when either list changes. */
export function useDepartmentOptions() {
  return useDepartmentNames();
}

/**
 * Kept as named exports because the allocation screens read them directly.
 * Both are live reads of the roster rather than a fixed list of colleagues.
 */
export const EMPLOYEES = new Proxy([], {
  get(_t, prop) {
    const rows = loadEmployees();
    const value = rows[prop];
    return typeof value === 'function' ? value.bind(rows) : value;
  },
  ownKeys: () => Reflect.ownKeys(loadEmployees()),
  getOwnPropertyDescriptor: (_t, prop) =>
    Reflect.getOwnPropertyDescriptor(loadEmployees(), prop),
});

export const DEPARTMENTS = new Proxy([], {
  get(_t, prop) {
    const rows = loadDepartments();
    const value = rows[prop];
    return typeof value === 'function' ? value.bind(rows) : value;
  },
  ownKeys: () => Reflect.ownKeys(loadDepartments()),
  getOwnPropertyDescriptor: (_t, prop) =>
    Reflect.getOwnPropertyDescriptor(loadDepartments(), prop),
});
export const PRIORITIES = ['Low', 'Medium', 'High'];
export const STATUSES = ['Pending', 'In Progress', 'Completed'];

/** The allocations the CRM store is holding, from `/crm/task-allocations/`. */
export function useAllocationTasks() {
  return useCrmStore((s) => s.taskAllocations);
}

/** Whether the store has finished its first load (so "not found" means it). */
export function useAllocationsLoaded() {
  return useCrmStore((s) => s.status.loaded);
}

/**
 * Managers allocate, edit, reassign and delete; everyone else sees the work
 * allocated to them and moves its status along. Mirrors the API's rule.
 */
export function useCanManageAllocations() {
  const permissions = useAppStore((s) => s.permissions) || [];
  return ['manage_task_allocation', 'assign_task', '*'].some((code) => permissions.includes(code));
}

/** `view_all_crm_tasks` shows the whole team's tasks; with only
 *  `view_own_crm_tasks` the API returns just the user's own, so the
 *  "all members" scope UI is hidden. */
export function useCanViewAllCrmTasks() {
  const permissions = useAppStore((s) => s.permissions) || [];
  return ['view_all_crm_tasks', '*'].some((code) => permissions.includes(code));
}

export function createAllocation(allocation) {
  return useCrmStore.getState().createRecord('taskAllocations', allocation);
}

/** A partial update: send only what changed, plus an optional audit `note`. */
export function updateAllocation(id, updates) {
  return useCrmStore.getState().updateRecord('taskAllocations', id, updates);
}

export function deleteAllocation(id) {
  return useCrmStore.getState().deleteRecord('taskAllocations', id);
}

export function formatDeadline(input) {
  if (!input) return '';
  // A bare DD/MM/YYYY is a date without a time, like YYYY-MM-DD below.
  const value = /^\d{1,2}[/.-]\d{1,2}[/.-]\d{4}$/.test(String(input).trim()) ? toISODate(input) : input;
  // A lead task's due date has no time: `new Date('2026-12-04')` is UTC
  // midnight and read back as "05:30" in IST. Show the date alone.
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
  if (dateOnly) {
    const local = new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]));
    return `${dateOnly[3]} ${local.toLocaleString('en-GB', { month: 'short' })} ${dateOnly[1]}`;
  }
  // parseDateTime reads DD/MM/YYYY (the task form's `dueAt`) day-first.
  const d = parseDateTime(value);
  if (!d) return '';
  const day = String(d.getDate()).padStart(2, '0');
  const month = d.toLocaleString('en-GB', { month: 'short' });
  const year = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${day} ${month} ${year}, ${hh}:${mm}`;
}

export function formatAuditDate(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const day = String(d.getDate()).padStart(2, '0');
  const month = d.toLocaleString('en-GB', { month: 'short' });
  const year = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${day} ${month} ${year}, ${hh}:${mm}`;
}
