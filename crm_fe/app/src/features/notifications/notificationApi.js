import { api } from '../../services/api';
import { refreshNotifications } from '../../services/crmEventNotifications';

/** `GET /notifications/` -- one page of the caller's history (server-side filters). */
export function fetchNotificationHistory({ page = 1, pageSize = 25, module, unread, search, dateFrom, dateTo } = {}) {
  const query = { page, page_size: pageSize };
  if (module && module !== 'all') query.module = module;
  if (unread === 'unread') query.unread = 'true';
  if (unread === 'read') query.unread = 'false';
  if (search) query.search = search;
  if (dateFrom) query.date_from = dateFrom;
  if (dateTo) query.date_to = `${dateTo}T23:59:59`;
  return api.get('/notifications/', { query });
}

export async function markNotificationRead(id) {
  await api.post(`/notifications/${id}/read/`, {});
  refreshNotifications();
}

export async function markNotificationUnread(id) {
  await api.post(`/notifications/${id}/unread/`, {});
  refreshNotifications();
}

export async function markAllRead(module) {
  const body = module && module !== 'all' ? { module } : {};
  const result = await api.post('/notifications/read-all/', body);
  refreshNotifications();
  return result;
}

export function fetchPreferences() {
  return api.get('/notifications/preferences/');
}

export function savePreferences(preferences) {
  return api.put('/notifications/preferences/', { preferences });
}
