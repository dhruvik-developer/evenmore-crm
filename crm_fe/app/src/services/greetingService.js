import { api } from './api';

/**
 * Greeting Templates, Celebrations & Delivery Logs API client (`/crm/greeting-templates/`, etc.).
 */

export async function fetchGreetingTemplates({ audience, greetingType } = {}) {
  const query = { page_size: 100 };
  if (audience && audience !== 'all') query.audience = audience;
  if (greetingType && greetingType !== 'all') query.greetingType = greetingType;
  const body = await api.get('/crm/greeting-templates/', { query });
  return Array.isArray(body?.results) ? body.results : Array.isArray(body) ? body : [];
}

export function createGreetingTemplate(payload) {
  return api.post('/crm/greeting-templates/', payload);
}

export function updateGreetingTemplate(id, payload) {
  return api.patch(`/crm/greeting-templates/${encodeURIComponent(id)}/`, payload);
}

export function deleteGreetingTemplate(id) {
  return api.delete(`/crm/greeting-templates/${encodeURIComponent(id)}/`);
}

export function seedDefaultGreetingTemplates() {
  return api.post('/crm/greeting-templates/seed-defaults/', {});
}

export async function fetchGreetingVariables() {
  const body = await api.get('/crm/greeting-templates/variables/');
  return Array.isArray(body?.variables) ? body.variables : [];
}

export function previewGreetingTemplate(id, sample = {}) {
  return api.post(`/crm/greeting-templates/${encodeURIComponent(id)}/preview/`, sample);
}

export function sendTestGreeting(id, email) {
  return api.post(`/crm/greeting-templates/${encodeURIComponent(id)}/send-test/`, { email });
}

export function sendGreetingNow(id, payload) {
  return api.post(`/crm/greeting-templates/${encodeURIComponent(id)}/send-now/`, payload);
}

export async function fetchGreetingLogs() {
  const body = await api.get('/crm/greeting-logs/', { query: { page_size: 100 } });
  return Array.isArray(body?.results) ? body.results : Array.isArray(body) ? body : [];
}

export async function fetchUpcomingCelebrations(days = 14) {
  const body = await api.get('/crm/greetings/upcoming/', { query: { days } });
  return Array.isArray(body?.results) ? body.results : [];
}
