import { useEffect, useMemo, useState } from 'react';
import { useModuleWhenIdle } from './useIdleReady';
import { loadEventNotifications, NOTIFICATION_EVENT } from '../services/crmEventNotifications';
import { useCrmStore } from '../stores/crmStore';
import { useAppStore } from '../stores/appStore';
import { canOpenPath } from '../utils/navAccess';
import { routeForNotification, notificationTone, isTaskNotification, isCustomerOrderNotification } from '../features/notifications/notificationRoutes';

const CRM_EVENT = 'crm:data-updated';
const EMPTY_ROWS = [];

const EVENT_ENTITY_LABELS = {
  lead: 'Lead',
  task: 'Task',
  'lead-task': 'Task',
  quotation: 'Quotation',
  contract: 'Contract',
  ANNOUNCEMENT: 'Announcement',
  announcement: 'Announcement',
  EmployeeTransfer: 'Transfer',
  EmployeePromotion: 'Promotion',
  EmployeeWarning: 'Disciplinary',
  EmployeeAward: 'Award',
  SalesOrder: 'Sales Order',
  PaymentIn: 'Payment',
  Estimate: 'Estimate',
  Quotation: 'Quotation',
  ProformaInvoice: 'Proforma',
  SalesInvoice: 'Invoice',
  SalesReturn: 'Credit Note',
  SalesDocument: 'Sales Document',
};

/** The CRM task list, grouped by lead in the `{ [leadId]: { tasks } }` shape the reminders read. */
function groupTasksByLead(tasks) {
  const byLead = {};
  (tasks || []).forEach((task) => {
    if (!task || task.leadId == null) return;
    const key = String(task.leadId);
    if (!byLead[key]) byLead[key] = { tasks: [] };
    byLead[key].tasks.push({
      ...task,
      dueAt: task.dueAt || task.dueDate,
      assignee: task.assignee || (task.owner !== 'Unassigned' ? task.owner : ''),
    });
  });
  return byLead;
}

function formatEventTime(value, now) {
  const parsed = parseCrmDate(value);
  if (!parsed) return 'Recent';
  const diffMs = now.getTime() - parsed.getTime();
  if (diffMs < 0) return 'Recent';
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/** Where a server notification without its own link should open, by module. */
function defaultEventPath(entry) {
  const type = String(entry.type || '').toLowerCase();
  const cat = String(entry.category || '').toLowerCase();

  if (type.startsWith('inventory.')) return '/products';
  return { inventory: '/products', crm: '/crm' }[cat] || '/crm';
}

function buildEventNotifications({ eventItems, now }) {
  return (eventItems || [])
    .filter((entry) => entry && entry.title)
    .map((entry) => {
      const rawCat = String(entry.category || '').toLowerCase();
      const type = String(entry.type || '').toLowerCase();
      const title = String(entry.title || '').toLowerCase();
      let category = rawCat;
      if (!category || category === 'crm') {
        if (type.startsWith('hrms') || title.includes('leave') || title.includes('offer letter') || title.includes('resignation') || title.includes('termination')) {
          category = 'hrms';
        } else if (type.startsWith('sales')) {
          category = 'sales';
        } else if (type.startsWith('pms')) {
          category = 'pms';
        } else {
          category = category || 'crm';
        }
      }
      return {
        id: `crm-event-${entry.id}`,
        eventId: entry.id,
        title: entry.title,
        subtitle: isCustomerOrderNotification(entry)
          ? 'Order update'
          : (EVENT_ENTITY_LABELS[entry.entityType] || category.toUpperCase()),
        // The module that raised it (crm / hrms / pms / erp / system), for the bell's grouping.
        category,
        desc: entry.message || entry.body || entry.title,
        time: formatEventTime(entry.createdAt, now),
        createdAt: entry.createdAt,
        tone: notificationTone(entry.type),
        // Server rows carry `read` and the deep link in `link` / `payload.path`.
        unread: entry.status !== 'read' && entry.read !== true,
        path: entry.path || routeForNotification(entry) || defaultEventPath({ ...entry, category }),
        bucket: isTaskNotification(entry.type) ? 'crm-task' : 'crm-event',
        type: entry.type,
        // `customer` for the portal's order-progress updates (pms.customer_*).
        audience: entry.payload?.audience || null,
      };
    });
}

function parseCrmDate(value) {
  if (!value) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;

  const text = String(value).trim();
  if (!text) return null;

  // Match DD/MM/YYYY or DD-MM-YYYY (with optional time) before `new Date(text)`,
  // because JS interprets "09-12-2026" as MM-DD-YYYY (Sep 12 instead of Dec 9).
  const match = text.match(/^(\d{2})[\/-](\d{2})[\/-](\d{4})(?:(?:,\s*|\s+)(\d{1,2}):(\d{2})(?:\s*([AP]M))?)?$/i);
  if (match) {
    const day = Number(match[1]);
    const month = Number(match[2]);
    const year = Number(match[3]);
    const hasTime = match[4] !== undefined;
    let hour = hasTime ? Number(match[4]) : 23;
    const minute = hasTime ? Number(match[5]) : 59;
    const meridiem = String(match[6] || '').toUpperCase();

    if (meridiem === 'PM' && hour < 12) hour += 12;
    if (meridiem === 'AM' && hour === 12) hour = 0;

    const parsed = new Date(year, month - 1, day, hour, minute);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  const direct = new Date(text);
  return Number.isNaN(direct.getTime()) ? null : direct;
}

function sameDay(left, right) {
  return left.getFullYear() === right.getFullYear()
    && left.getMonth() === right.getMonth()
    && left.getDate() === right.getDate();
}

function formatWhen(date, now) {
  const diffMs = date.getTime() - now.getTime();
  const absMinutes = Math.round(Math.abs(diffMs) / 60000);

  if (absMinutes < 60) {
    return diffMs < 0 ? `${absMinutes}m overdue` : `${absMinutes}m left`;
  }

  const absHours = Math.round(absMinutes / 60);
  if (absHours < 24) {
    return diffMs < 0 ? `${absHours}h overdue` : `${absHours}h left`;
  }

  const absDays = Math.round(absHours / 24);
  if (sameDay(date, now)) return 'Today';
  return diffMs < 0 ? `${absDays}d overdue` : `${absDays}d left`;
}

function toneForDue(date, now) {
  if (date.getTime() < now.getTime()) return 'overdue';
  if (sameDay(date, now)) return 'today';
  return 'upcoming';
}

function buildLeadTaskReminders({ leadRows, leadDetails, now }) {
  const reminders = [];
  const leadMap = new Map((leadRows || []).map((lead) => [String(lead.id), lead]));

  Object.entries(leadDetails || {}).forEach(([leadId, detail]) => {
    const lead = leadMap.get(String(leadId));
    const leadName = lead?.name || lead?.company || `Lead #${leadId}`;

    (detail?.tasks || []).forEach((task) => {
      if (!task || task.status === 'Completed') return;
      const dueDate = parseCrmDate(task.dueAt);
      if (!dueDate) return;
      const tone = toneForDue(dueDate, now);

      reminders.push({
        id: `lead-task-${leadId}-${task.id}`,
        title: task.title || 'Lead task',
        subtitle: leadName,
        desc: `${task.stage || 'Lead stage'}${task.assignee ? ` • ${task.assignee}` : ''}`,
        time: formatWhen(dueDate, now),
        dueDate,
        tone,
        unread: tone !== 'upcoming',
        path: `/crm/leads/${leadId}`,
        bucket: 'lead-task',
      });
    });
  });

  return reminders;
}

function buildAllocationReminders({ allocationTasks, now }) {
  return (allocationTasks || [])
    .filter((task) => task && task.status !== 'Completed' && task.deadline)
    .map((task) => {
      const dueDate = parseCrmDate(task.deadline);
      if (!dueDate) return null;
      const tone = toneForDue(dueDate, now);

      return {
        id: `allocation-${task.id}`,
        title: task.title || 'Allocated task',
        subtitle: task.assignee || 'Unassigned',
        desc: `${task.department || 'CRM'} • ${task.priority || 'Medium'} priority`,
        time: formatWhen(dueDate, now),
        dueDate,
        tone,
        unread: tone !== 'upcoming',
        path: `/crm/tasks/allocation/${task.id}`,
        bucket: 'allocation-task',
      };
    })
    .filter(Boolean);
}

function buildWorkflowNotifications({ leadRows, crmTasks }) {
  const notifications = [];
  const unmappedLeads = (leadRows || []).filter((lead) => !String(lead.owner || '').trim());

  if (unmappedLeads.length > 0) {
    notifications.push({
      id: 'lead-owner-gaps',
      title: `${unmappedLeads.length} lead${unmappedLeads.length > 1 ? 's' : ''} ${unmappedLeads.length === 1 ? 'needs' : 'need'} owner assignment`,
      desc: 'Assign lead owners so follow-up reminders can route to the right team member.',
      time: 'Needs action',
      tone: 'warning',
      unread: true,
      path: '/crm/leads',
      bucket: 'lead-owner',
    });
  }

  const quietLeads = (leadRows || []).filter((lead) => {
    const status = String(lead.status || '').toLowerCase();
    if (['lost', 'lost lead', 'won', 'customer'].includes(status)) return false;
    const created = parseCrmDate(lead.createdOn);
    if (!created) return false;
    const ageMs = Date.now() - created.getTime();
    return ageMs > 5 * 24 * 60 * 60 * 1000 && Number(lead.openTasksCount || 0) === 0;
  });

  if (quietLeads.length > 0) {
    notifications.push({
      id: 'quiet-leads',
      title: `${quietLeads.length} lead${quietLeads.length > 1 ? 's' : ''} have no open follow-up`,
      desc: `${quietLeads[0]?.name || quietLeads[0]?.company || 'A lead'} has gone quiet without an active CRM task.`,
      time: 'Reminder',
      tone: 'warning',
      unread: true,
      path: '/crm/leads',
      bucket: 'lead-follow-up',
    });
  }

  // Unassigned automation tasks — warn admin to assign an employee
  const unassignedAutoTasks = (crmTasks || []).filter(
    (t) =>
      t &&
      t.source === 'Created by Lead Stage Automation' &&
      (t.owner === 'Unassigned' || !t.owner) &&
      t.status !== 'Completed'
  );
  if (unassignedAutoTasks.length > 0) {
    notifications.push({
      id: 'unassigned-auto-tasks',
      title: `${unassignedAutoTasks.length} automated task${unassignedAutoTasks.length > 1 ? 's need' : ' needs'} employee assignment`,
      desc: `"${unassignedAutoTasks[0]?.title || 'Task'}" for ${unassignedAutoTasks[0]?.lead || 'a lead'} is unassigned.`,
      time: 'Action needed',
      tone: 'warning',
      unread: true,
      path: '/crm/tasks',
      bucket: 'auto-task-unassigned',
    });
  }

  return notifications;
}

function sortItems(items, now) {
  return [...items].sort((left, right) => {
    const toneWeight = { overdue: 0, today: 1, upcoming: 2, warning: 3, info: 4, success: 5 };
    const leftWeight = toneWeight[left.tone] ?? 9;
    const rightWeight = toneWeight[right.tone] ?? 9;
    if (leftWeight !== rightWeight) return leftWeight - rightWeight;

    const leftDate = left.dueDate?.getTime?.() ?? now.getTime();
    const rightDate = right.dueDate?.getTime?.() ?? now.getTime();
    return leftDate - rightDate;
  });
}

function buildCrmNotificationDigest({ leadRows, leadDetails, crmTasks, allocationTasks, eventItems, now }) {
  const reminders = sortItems([
    ...buildLeadTaskReminders({ leadRows, leadDetails, now }),
    ...buildAllocationReminders({ allocationTasks, now }),
  ], now);
  const notifications = [
    ...buildEventNotifications({ eventItems, now }),
    ...buildWorkflowNotifications({ leadRows, crmTasks }),
  ];
  const urgentReminders = reminders.filter((item) => item.tone === 'overdue' || item.tone === 'today');
  const todayReminders = reminders.filter((item) => item.tone === 'today');
  const overdueReminders = reminders.filter((item) => item.tone === 'overdue');
  const unreadCount = reminders.filter((item) => item.unread).length + notifications.filter((item) => item.unread).length;

  return {
    reminders,
    notifications,
    spotlight: reminders.slice(0, 3),
    counts: {
      unread: unreadCount,
      urgent: urgentReminders.length,
      overdue: overdueReminders.length,
      today: todayReminders.length,
      total: reminders.length + notifications.length,
    },
  };
}

export function useCrmNotificationDigest() {
  const currentUser = useAppStore((s) => s.currentUser);
  const isCustomer = Boolean(
    currentUser?.isCustomer ||
    currentUser?.role?.code === 'CU' ||
    String(currentUser?.role?.name || currentUser?.role || '').toLowerCase() === 'customer'
  );

  const permissions = useAppStore((s) => s.permissions) || [];
  const planFeatures = useAppStore((s) => s.planFeatures);
  const hasCrm =
    !isCustomer &&
    (canOpenPath('/crm', permissions, currentUser, planFeatures) ||
      canOpenPath('/crm/tasks', permissions, currentUser, planFeatures));

  // The lead / task reminders read the CRM store. Load it once the browser is
  // idle so the bell is the same on every page, not only after a CRM screen has filled the store.
  useModuleWhenIdle(hasCrm ? 'crm' : null);
  const crmStoreHook = useCrmStore.raw || useCrmStore;
  const leadRows = (hasCrm ? crmStoreHook((s) => s.leads) : EMPTY_ROWS) || EMPTY_ROWS;
  const crmTasks = (hasCrm ? crmStoreHook((s) => s.tasks) : EMPTY_ROWS) || EMPTY_ROWS;
  const allAllocations = (hasCrm ? crmStoreHook((s) => s.taskAllocations) : EMPTY_ROWS) || EMPTY_ROWS;

  const currentUserId = currentUser?.id;
  const allocationTasks = useMemo(
    () => (hasCrm ? allAllocations.filter((task) => currentUserId && String(task.assigneeId) === String(currentUserId)) : EMPTY_ROWS),
    [allAllocations, currentUserId, hasCrm],
  );
  // The server feed carries every module's notifications (leave, PMS tasks,
  // customer portal updates...), so every signed-in user reads it.
  const [eventItems, setEventItems] = useState(() => loadEventNotifications());

  useEffect(() => {
    const sync = () => setEventItems(loadEventNotifications());
    sync();

    window.addEventListener(CRM_EVENT, sync);
    window.addEventListener(NOTIFICATION_EVENT, sync);
    window.addEventListener('focus', sync);
    const timer = window.setInterval(sync, 15000);

    return () => {
      window.removeEventListener(CRM_EVENT, sync);
      window.removeEventListener(NOTIFICATION_EVENT, sync);
      window.removeEventListener('focus', sync);
      window.clearInterval(timer);
    };
  }, []);

  return useMemo(
    () => {
      if (isCustomer) {
        const notifications = buildEventNotifications({ eventItems, now: new Date() });
        const unread = notifications.filter((item) => item.unread).length;
        return {
          reminders: [],
          notifications,
          spotlight: [],
          counts: { unread, urgent: 0, overdue: 0, today: 0, total: notifications.length },
        };
      }
      return buildCrmNotificationDigest({
        leadRows,
        leadDetails: groupTasksByLead(crmTasks),
        crmTasks,
        allocationTasks,
        eventItems,
        now: new Date(),
      });
    },
    [isCustomer, leadRows, crmTasks, allocationTasks, eventItems]
  );
}
