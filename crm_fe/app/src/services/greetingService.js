import { api } from './api';
import { getAllPages } from './resourceSync';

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

/**
 * Greeting delivery logs.
 *  - `fetchGreetingLogs()` reads every page (the server caps a page at 200
 *    rows), so the list and the "Delivery Logs (n)" count are never silently
 *    truncated at the first page.
 *  - `fetchGreetingLogs({ page, pageSize })` reads one server page and returns
 *    `{ results, count }` for server-side paging.
 */
export async function fetchGreetingLogs({ page, pageSize } = {}) {
  if (page) {
    const body = await api.get('/crm/greeting-logs/', { query: { page, page_size: pageSize || 20 } });
    if (Array.isArray(body)) return { results: body, count: body.length };
    const results = Array.isArray(body?.results) ? body.results : [];
    return { results, count: Number(body?.count ?? results.length) };
  }
  return getAllPages('/crm/greeting-logs/');
}

export async function fetchUpcomingCelebrations(days = 14) {
  const body = await api.get('/crm/greetings/upcoming/', { query: { days } });
  return Array.isArray(body?.results) ? body.results : [];
}

export async function fetchGreetingRecipients() {
  const body = await api.get('/crm/greeting-templates/recipients/');
  return {
    employees: Array.isArray(body?.employees) ? body.employees : [],
    customers: Array.isArray(body?.customers) ? body.customers : [],
    members: Array.isArray(body?.members) ? body.members : [],
  };
}
