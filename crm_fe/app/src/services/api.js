/**
 * Base API Client — Bridges frontend state with Django REST APIs.
 * Supports timeout, retry, query builder, JWT authentication, idempotency keys,
 * structured ApiError, safe JSON parsing, and unauthorized session handling.
 */

import { isTokenValid, getTokenUserId, getStoredUserId } from '../utils/authUtils';

const API_BASE_URL = (import.meta.env.VITE_API_URL || import.meta.env.VITE_API_BASE_URL || '/api/v1').replace(/\/+$/, '');
const DEFAULT_TIMEOUT_MS = Number(import.meta.env.VITE_API_TIMEOUT_MS) || 15000;

/**
 * A signed file URL (`…/api/v1/files/{id}/download/?token=…`) as this app
 * should load it. The server builds it absolute from its own host — behind the
 * Vite proxy that is 127.0.0.1:8000, a different origin from the page, so a
 * fetch of it is a CORS request and an <iframe> of it is refused. Re-basing it
 * on the app's API base sends it the way every other API call goes: through
 * the proxy in dev, to the configured API origin in production.
 */
export function resolveFileUrl(url) {
  if (!url || typeof url !== 'string' || url.startsWith('data:') || url.startsWith('blob:')) return url;
  const match = url.match(/^(?:https?:\/\/[^/]+)?\/api\/v\d+(\/files\/.+)$/);
  return match ? `${API_BASE_URL}${match[1]}` : url;
}

/** The API base path (`/api/v1` or the configured origin) for non-JSON calls. */
export function getApiBaseUrl() {
  return API_BASE_URL;
}

export class ApiError extends Error {
  constructor(message, { status = 0, endpoint = '', payload = null, retryAfter = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.endpoint = endpoint;
    this.payload = payload;
    this.retryAfter = retryAfter;
  }
}

export function buildQuery(params = {}) {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return;
    if (Array.isArray(value)) {
      value.forEach((v) => search.append(key, String(v)));
    } else {
      search.append(key, String(value));
    }
  });
  const qs = search.toString();
  return qs ? `?${qs}` : '';
}

export function getAuthToken(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    return storage?.getItem('evenmore_auth_token') || '';
  } catch {
    return '';
  }
}

export function getRefreshToken(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    return storage?.getItem('evenmore_refresh_token') || '';
  } catch {
    return '';
  }
}

// In-flight GETs shared between identical callers (see apiClient below).
const inFlightGets = new Map();

export function clearAuthTokens(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  inFlightGets.clear();
  try {
    storage?.removeItem('evenmore_auth_token');
    storage?.removeItem('auth_token');
    storage?.removeItem('evenmore_refresh_token');
    storage?.removeItem('evenmore_token_expires_at');
    storage?.removeItem('evenmore_saved_user');
  } catch {}
}

async function fetchWithTimeout(url, config, timeoutMs, externalSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  if (externalSignal) {
    externalSignal.addEventListener('abort', () => controller.abort());
  }

  try {
    return await fetch(url, { ...config, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

let refreshPromise = null;

export async function attemptTokenRefresh() {
  if (refreshPromise) return refreshPromise;
  const refresh = getRefreshToken();
  if (!refresh) {
    const err = new Error('No refresh token available');
    err.status = 401;
    return Promise.reject(err);
  }

  const accessAtStart = getAuthToken();

  refreshPromise = (async () => {
    const res = await fetch(`${API_BASE_URL}/auth/refresh/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh }),
    });
    const body = await parseBodySafe(res);
    if (!res.ok || !body?.access) {
      const err = new Error((body && (body.detail || body.message || body.error)) || 'Token refresh failed');
      // A server verdict (4xx) ends the session; a network blip / 5xx does not.
      err.status = res.status;
      throw err;
    }

    // The session changed while this refresh was in flight (sign-out, or a
    // different user signed in here or in another tab). Never write the old
    // user's token over it -- hand back whatever session is current now.
    if (getRefreshToken() !== refresh) {
      const current = getAuthToken();
      if (current) return current;
      const err = new Error('Signed out during token refresh');
      err.status = 401;
      throw err;
    }

    // A refresh must never resurrect a different user than the one signed in.
    const expectedUserId = getStoredUserId() || getTokenUserId(accessAtStart);
    const refreshedUserId = getTokenUserId(body.access);
    if (expectedUserId && refreshedUserId && expectedUserId !== refreshedUserId) {
      clearAuthTokens();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('evenmore:unauthorized'));
      }
      const err = new Error('Session belongs to a different user');
      err.status = 401;
      throw err;
    }

    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('evenmore_auth_token', body.access);
        if (body.refresh) localStorage.setItem('evenmore_refresh_token', body.refresh);
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('evenmore:token_refreshed', { detail: { token: body.access } }));
      }
    } catch {}
    return body.access;
  })();

  try {
    return await refreshPromise;
  } finally {
    refreshPromise = null;
  }
}

async function parseBodySafe(response) {
  try {
    const text = await response.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return { message: text };
    }
  } catch {
    return null;
  }
}

function normalizeEndpoint(endpoint) {
  if (!endpoint) return '/';
  let ep = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  // Ensure trailing slash for DRF unless it has a query or extension
  if (!ep.endsWith('/') && !ep.includes('?') && !ep.includes('.')) {
    ep = `${ep}/`;
  }
  return ep;
}

// ── Request bookkeeping ─────────────────────────────────────────────────────
//
// Two things every screen benefits from, kept here so no caller has to opt in:
//
// * Identical GETs that are already on the wire are shared. A component that
//   mounts twice (StrictMode in dev, a remount on navigation) or two widgets
//   that read the same endpoint at once cost one request, not two. Only the
//   in-flight request is shared — nothing is cached once it settles — and any
//   write drops the shared set, so a re-read after a save always goes out.
// * A count of requests in flight, so the shell can hold its own background
//   reads (badges, the alert feed) until the page the user opened has its data.

let pendingRequests = 0;
const quietListeners = new Set();

function notifyQuietListeners() {
  quietListeners.forEach((fn) => {
    try { fn(pendingRequests); } catch {}
  });
}

// Options that only shape how this client sends a plain GET. Anything else —
// custom headers, a signal, credentials/mode or other fetch config, a body, an
// idempotency key — means the caller wants its own request, so it is not shared.
const SHAREABLE_OPTIONS = new Set([
  'method', 'query', 'params', 'timeoutMs', 'retries', 'clearAuthOnUnauthorized',
]);

function shareKey(endpoint, options) {
  const method = String(options.method || 'GET').toUpperCase();
  if (method !== 'GET') return null;
  for (const [name, value] of Object.entries(options)) {
    if (value === undefined || value === null) continue;
    if (name === 'headers' && typeof value === 'object' && Object.keys(value).length === 0) continue;
    if (!SHAREABLE_OPTIONS.has(name)) return null;
  }
  const q = options.query || options.params;
  return `${getAuthToken()}|${normalizeEndpoint(endpoint)}${q ? buildQuery(q) : ''}`;
}

/**
 * Forget every shared in-flight read. Called on any write, and whenever the
 * session changes (sign-in, sign-out, tenant switch) so no request started for
 * one session can be handed to another.
 */
export function clearSharedRequests() {
  inFlightGets.clear();
}

if (typeof window !== 'undefined') {
  window.addEventListener('evenmore:authorized', clearSharedRequests);
  window.addEventListener('evenmore:unauthorized', clearSharedRequests);
  // Another tab signing in/out or switching tenant rewrites the stored token.
  window.addEventListener('storage', (e) => {
    if (!e.key || e.key.startsWith('evenmore_')) clearSharedRequests();
  });
}

function cloneResult(result) {
  if (result === null || typeof result !== 'object') return result;
  try {
    return structuredClone(result);
  } catch {
    return result;
  }
}

/** Number of API requests currently on the wire. */
export function pendingApiRequests() {
  return pendingRequests;
}

/**
 * Call `fn` once no API request has been in flight for `quietMs`, or after
 * `maxWaitMs` regardless. Returns a cancel function.
 */
export function whenApiQuiet(fn, { quietMs = 400, maxWaitMs = 8000 } = {}) {
  let done = false;
  let quietTimer = null;
  const finish = () => {
    if (done) return;
    done = true;
    clearTimeout(quietTimer);
    clearTimeout(capTimer);
    quietListeners.delete(onChange);
    fn();
  };
  const onChange = (count) => {
    clearTimeout(quietTimer);
    if (count === 0) quietTimer = setTimeout(finish, quietMs);
  };
  const capTimer = setTimeout(finish, maxWaitMs);
  quietListeners.add(onChange);
  onChange(pendingRequests);
  return () => {
    done = true;
    clearTimeout(quietTimer);
    clearTimeout(capTimer);
    quietListeners.delete(onChange);
  };
}

export function apiClient(endpoint, options = {}) {
  const key = shareKey(endpoint, options);
  if (key) {
    const shared = inFlightGets.get(key);
    // Each joiner gets its own copy, so no caller can mutate another's rows.
    if (shared) return shared.then(cloneResult);
  } else if (String(options.method || 'GET').toUpperCase() !== 'GET') {
    // A write may change what an in-flight read would return.
    clearSharedRequests();
  }

  pendingRequests += 1;
  notifyQuietListeners();
  let pristine = null;
  const request = performRequest(endpoint, options).finally(() => {
    if (key && inFlightGets.get(key) === pristine) inFlightGets.delete(key);
    pendingRequests = Math.max(0, pendingRequests - 1);
    notifyQuietListeners();
  });
  if (key) {
    // Copied before the first caller's continuation runs (callbacks on one
    // promise run in registration order), so joiners see the body as received.
    pristine = request.then(cloneResult);
    pristine.catch(() => {});
    inFlightGets.set(key, pristine);
  }
  return request;
}

async function performRequest(
  endpoint,
  {
    data,
    method = 'GET',
    headers = {},
    timeoutMs = DEFAULT_TIMEOUT_MS,
    retries = 0,
    query = null,
    params = null,
    clearAuthOnUnauthorized = true,
    idempotencyKey = null,
    signal = null,
    _retried = false,
    ...customConfig
  } = {},
) {
  let token = getAuthToken();
  const normalizedEp = normalizeEndpoint(endpoint);
  const isRefreshEndpoint = normalizedEp === '/auth/refresh/';
  const isLoginEndpoint = normalizedEp.includes('/auth/login') || normalizedEp.includes('/auth/verify-otp');

  let attempt = 0;
  let refreshed = _retried;

  // Proactive silent refresh: if access token is already expired or expiring within 10s,
  // renew it before firing the request to avoid an unnecessary 401 roundtrip.
  if (token && !isRefreshEndpoint && !isLoginEndpoint && !isTokenValid(token, 10000) && getRefreshToken()) {
    try {
      token = await attemptTokenRefresh();
      refreshed = true;
    } catch {}
  }

  // The token this request actually goes out with (an explicit
  // Authorization header wins), to tell its 401 from the current session's.
  let sentToken = token;
  if (headers && typeof headers.Authorization === 'string') {
    sentToken = headers.Authorization.replace(/^Bearer\s+/i, '');
  }

  const finalQuery = query || params;
  const url = `${API_BASE_URL}${normalizedEp}${finalQuery ? buildQuery(finalQuery) : ''}`;

  const requestHeaders = {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    ...headers,
  };

  const config = {
    method,
    headers: requestHeaders,
    ...customConfig,
  };

  if (data !== undefined) {
    config.body = JSON.stringify(data);
  }

  for (;;) {
    try {
      const response = await fetchWithTimeout(url, config, timeoutMs, signal);
      const result = await parseBodySafe(response);

      const authCodes = new Set([
        'TOKEN_INVALID', 'TOKEN_REVOKED', 'ACCOUNT_INACTIVE', 'TENANT_INACTIVE', 'TOKEN_EXPIRED',
        'NOT_AUTHENTICATED', 'token_not_valid',
      ]);
      const backendCode = (result && (result.code || result.errorCode || result.error_code)) || '';
      const isAuthSessionFailure = !backendCode || authCodes.has(backendCode);
      const isLoginEndpoint = normalizedEp.includes('/auth/login') || normalizedEp.includes('/auth/verify-otp');

      // A 401 for a token that is no longer the stored one (another request
      // already refreshed it, or a new sign-in replaced it) says nothing about
      // the current session: retry once with the current token instead of
      // refreshing again or signing the user out.
      const currentToken = getAuthToken();
      if (
        response.status === 401 &&
        clearAuthOnUnauthorized &&
        !isRefreshEndpoint &&
        !isLoginEndpoint &&
        !refreshed &&
        currentToken &&
        currentToken !== sentToken
      ) {
        refreshed = true;
        sentToken = currentToken;
        config.headers = { ...config.headers, Authorization: `Bearer ${currentToken}` };
        continue;
      }

      if (
        response.status === 401 &&
        clearAuthOnUnauthorized &&
        !isRefreshEndpoint &&
        !isLoginEndpoint &&
        !refreshed &&
        isAuthSessionFailure &&
        (token || getRefreshToken())
      ) {
        try {
          const newAccess = await attemptTokenRefresh();
          refreshed = true;
          sentToken = newAccess;
          config.headers = {
            ...config.headers,
            Authorization: `Bearer ${newAccess}`,
          };
          continue;
        } catch (refreshErr) {
          // No server verdict (offline, timeout, 5xx): keep the session and
          // report the failure instead of bouncing a valid user to /login.
          if (!refreshErr?.status || refreshErr.status >= 500) {
            throw new ApiError('Could not reach the server. Please try again.', {
              status: 401,
              endpoint: normalizedEp,
              payload: result,
            });
          }
          // A newer session was stored meanwhile: it is not this one to end.
          const stored = getAuthToken();
          if (stored && stored !== sentToken) {
            throw new ApiError('Your session changed. Please retry.', {
              status: 401,
              endpoint: normalizedEp,
              payload: result,
            });
          }
          clearAuthTokens();
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('evenmore:unauthorized'));
          }
          throw new ApiError('Your session has expired. Please sign in again.', {
            status: 401,
            endpoint: normalizedEp,
            payload: result,
          });
        }
      }

      if (
        response.status === 401 &&
        clearAuthOnUnauthorized &&
        !isRefreshEndpoint &&
        !isLoginEndpoint &&
        isAuthSessionFailure &&
        !refreshed &&
        getAuthToken() === sentToken
      ) {
        // No recoverable refresh available for a genuine auth/session failure.
        clearAuthTokens();
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('evenmore:unauthorized'));
        }
      }
      if (response.status === 403 && backendCode === 'SUBSCRIPTION_EXPIRED') {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('evenmore:subscription-expired'));
        }
      }
      if (response.ok) {
        return result;
      }

      if (response.status === 429) {
        const retryAfterHeader = response.headers.get('Retry-After');
        const retryAfter = retryAfterHeader ? parseInt(retryAfterHeader, 10) : null;
        const msg =
          (result && (result.detail || result.message || result.error)) ||
          'Too many requests. Please try again later.';

        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('evenmore:throttled', { detail: { retryAfter, message: msg } })
          );
        }

        throw new ApiError(msg, {
          status: 429,
          endpoint: normalizedEp,
          payload: result,
          retryAfter,
        });
      }

      const message =
        (result && (result.message || result.detail || result.error)) ||
        (result && typeof result === 'object' && Object.values(result)[0]?.[0]) ||
        `Request failed with status ${response.status}`;

      throw new ApiError(message, { status: response.status, endpoint: normalizedEp, payload: result });
    } catch (err) {
      const retryable =
        err?.name === 'AbortError' ||
        (err instanceof ApiError && err.status >= 500 && err.status !== 429) ||
        err instanceof TypeError;

      if (retryable && attempt < retries) {
        attempt += 1;
        await new Promise((r) => setTimeout(r, 300 * attempt));
        continue;
      }
      if (err instanceof ApiError) throw err;
      // An aborted fetch surfaces as "signal is aborted without reason": say
      // what happened instead (a timeout, or the screen cancelled the request).
      if (err?.name === 'AbortError') {
        const cancelled = Boolean(signal?.aborted);
        throw new ApiError(
          cancelled ? 'The request was cancelled.' : 'The server took too long to respond. Please try again.',
          { endpoint: normalizedEp, payload: { aborted: true, cancelled } },
        );
      }
      throw new ApiError(err?.message || 'Network error occurred', { endpoint: normalizedEp });
    }
  }
}

export const api = {
  get: (url, config) => apiClient(url, { ...config, method: 'GET' }),
  post: (url, data, config) => apiClient(url, { ...config, data, method: 'POST' }),
  put: (url, data, config) => apiClient(url, { ...config, data, method: 'PUT' }),
  patch: (url, data, config) => apiClient(url, { ...config, data, method: 'PATCH' }),
  delete: (url, config) => apiClient(url, { ...config, method: 'DELETE' }),
};

export default api;
