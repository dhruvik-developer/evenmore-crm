import { api } from './api';

/**
 * CRM Calendar & Meetings API client (`/crm/calendar/`, `/crm/meetings/`).
 */

export async function fetchCalendarFeed({ start, end, types = ['meeting', 'task'], assigneeId } = {}) {
  const query = {};
  if (start) query.start = start;
  if (end) query.end = end;
  if (Array.isArray(types) && types.length > 0) {
    query.types = types.join(',');
  }
  if (assigneeId) query.assigneeId = assigneeId;
  const body = await api.get('/crm/calendar/', { query });
  return Array.isArray(body?.events) ? body.events : [];
}

export async function fetchMeetings({ start, end, status, mine } = {}) {
  const query = { page_size: 200 };
  if (start) query.start = start;
  if (end) query.end = end;
  if (status) query.status = status;
  if (mine) query.mine = 'true';
  const body = await api.get('/crm/meetings/', { query });
  return Array.isArray(body?.results) ? body.results : Array.isArray(body) ? body : [];
}

export function createMeeting(payload) {
  return api.post('/crm/meetings/', payload);
}

export function updateMeeting(id, payload) {
  return api.patch(`/crm/meetings/${encodeURIComponent(id)}/`, payload);
}

export function deleteMeeting(id) {
  return api.delete(`/crm/meetings/${encodeURIComponent(id)}/`);
}
