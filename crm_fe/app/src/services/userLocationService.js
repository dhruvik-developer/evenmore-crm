import { api } from './api';

/**
 * Field-staff GPS location tracking service (`/api/crm/user-locations/`).
 */
export async function listUserLocations({ date, userId, pageSize = 500 } = {}) {
  const query = { page_size: pageSize };
  if (date) query.date = date;
  if (userId) query.userId = userId;
  const body = await api.get('/crm/user-locations/', { query });
  return Array.isArray(body) ? body : body?.results || [];
}

export function postUserLocation({ userId, lat, lng, accuracy, recordedAt } = {}) {
  const payload = { lat, lng };
  if (userId) payload.userId = userId;
  if (accuracy != null) payload.accuracy = accuracy;
  if (recordedAt) payload.recordedAt = recordedAt;
  return api.post('/crm/user-locations/', payload);
}
