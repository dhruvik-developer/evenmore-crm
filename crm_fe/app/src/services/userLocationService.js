import { api } from './api';

/**
 * Field-staff GPS location tracking service (`/api/crm/user-locations/`).
 */
export async function listUserLocations({ date, userId, pageSize = 500 } = {}) {
  const baseQuery = { page_size: pageSize };
  if (date) {
    baseQuery.date = date;
    baseQuery.tzOffset = new Date().getTimezoneOffset();
  }
  if (userId) baseQuery.userId = userId;

  const all = [];
  let page = 1;
  const maxPages = 10;
  while (page <= maxPages) {
    const body = await api.get('/crm/user-locations/', {
      query: page === 1 ? baseQuery : { ...baseQuery, page },
    });
    if (Array.isArray(body)) {
      return body;
    }
    const results = body?.results || [];
    all.push(...results);
    if (!body?.next || results.length < pageSize) break;
    page += 1;
  }
  return all;
}

export function postUserLocation({ userId, lat, lng, accuracy, recordedAt } = {}) {
  const payload = { lat, lng };
  if (userId) payload.userId = userId;
  if (accuracy != null) payload.accuracy = accuracy;
  if (recordedAt) payload.recordedAt = recordedAt;
  return api.post('/crm/user-locations/', payload);
}

export function deleteUserLocation(id) {
  return api.delete(`/crm/user-locations/${id}/`);
}
