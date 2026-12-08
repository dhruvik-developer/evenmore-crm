/**
 * Authentication Utilities for Evenmore ERP.
 * Handles token storage, JWT expiration checks, and session validation.
 */

export const AUTH_TOKEN_KEY = 'auth_token';
export const EVENMORE_AUTH_TOKEN_KEY = 'evenmore_auth_token';
export const REFRESH_TOKEN_KEY = 'evenmore_refresh_token';
export const TOKEN_EXPIRES_KEY = 'evenmore_token_expires_at';
export const SAVED_USER_KEY = 'evenmore_saved_user';

/**
 * Decodes a JWT's payload, or `null` for an opaque/malformed token.
 */
export function decodeJwtPayload(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = decodeURIComponent(
      atob(base64)
        .split('')
        .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join('')
    );
    return JSON.parse(json);
  } catch {
    return null;
  }
}

/** The user a JWT was minted for (`user_id`, SIMPLE_JWT's claim), or null. */
export function getTokenUserId(token) {
  const payload = decodeJwtPayload(token);
  const id = payload?.user_id ?? payload?.sub;
  return id == null ? null : String(id);
}

/** Id of the user the stored tokens belong to (written at sign-in), or null. */
export function getStoredUserId() {
  try {
    const raw = localStorage.getItem(SAVED_USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed?.id == null ? null : String(parsed.id);
  } catch {
    return null;
  }
}

/** Records which user the stored tokens belong to. */
export function setStoredUser(user) {
  try {
    if (user?.id == null) return;
    localStorage.setItem(SAVED_USER_KEY, JSON.stringify({ id: user.id, email: user.email || '' }));
  } catch {}
}

/**
 * Validates whether a token exists and is unexpired.
 * Supports standard JWTs (reads exp claim) and fallback session timestamps.
 */
export function isTokenValid(token, bufferMs = 5000) {
  if (!token || typeof token !== 'string') return false;

  // 1. JWT: read the exp claim
  if (token.split('.').length === 3) {
    const payload = decodeJwtPayload(token);
    if (!payload) return false;
    if (typeof payload.exp === 'number') {
      // payload.exp is in seconds; check against current timestamp with buffer
      return payload.exp * 1000 > Date.now() + bufferMs;
    }
    return true;
  }

  // 2. Opaque (non-JWT) token: verify stored expiration timestamp if set
  try {
    const exp = localStorage.getItem(TOKEN_EXPIRES_KEY);
    if (exp) {
      const expNum = Number(exp);
      if (!Number.isNaN(expNum) && expNum <= Date.now() + bufferMs) {
        return false;
      }
    }
  } catch {}

  return true;
}

/**
 * Retrieves the stored token if valid.
 * If the access token has expired but a valid refresh token exists, returns the
 * current token so route guards and active screens stay alive while the API
 * client performs silent background refresh.
 * Automatically clears stale credentials only when both access and refresh tokens expire.
 */
export function getStoredToken() {
  try {
    const token = localStorage.getItem(EVENMORE_AUTH_TOKEN_KEY);
    if (!token) return null;

    if (isTokenValid(token, 0)) {
      return token;
    }

    // Access token expired; check if refresh token is still viable
    const refreshToken = localStorage.getItem(REFRESH_TOKEN_KEY);
    if (refreshToken && isTokenValid(refreshToken, 0)) {
      return token;
    }

    clearStoredAuth();
    return null;
  } catch {
    return null;
  }
}

/**
 * Persists auth credentials with expiration.
 */
export function saveStoredAuth(token, { refreshToken = null, expiresInMs = null, remember = true, user = null } = {}) {
  try {
    if (!token) return;
    // A sign-in replaces the previous session wholesale: a refresh token (or
    // saved user) left over from whoever signed in before must never be able
    // to mint a session for them again.
    removeAuthKeys();
    localStorage.setItem(EVENMORE_AUTH_TOKEN_KEY, token);

    if (refreshToken) {
      localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
    }
    setStoredUser(user);

    // Default duration: 30 days for remember-me, 24 hours otherwise
    const duration = expiresInMs || (remember ? 30 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000);
    localStorage.setItem(TOKEN_EXPIRES_KEY, String(Date.now() + duration));

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('evenmore:authorized', { detail: { token } }));
    }
  } catch {}
}

/**
 * Completely clears stored authentication data.
 */
function removeAuthKeys() {
  try {
    localStorage.removeItem(AUTH_TOKEN_KEY);
    localStorage.removeItem(EVENMORE_AUTH_TOKEN_KEY);
    localStorage.removeItem(REFRESH_TOKEN_KEY);
    localStorage.removeItem(TOKEN_EXPIRES_KEY);
    localStorage.removeItem(SAVED_USER_KEY);
  } catch {}
}

export function clearStoredAuth() {
  try {
    removeAuthKeys();

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('evenmore:unauthorized'));
    }
  } catch {}
}

/**
 * A random secure temporary password from CSPRNG.
 */
export function generateTempPassword(length = 16) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789@#$%&*!';
  const bytes = new Uint32Array(length);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (n) => alphabet[n % alphabet.length]).join('');
  }
  let res = '';
  for (let i = 0; i < length; i++) {
    res += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
  }
  return res;
}
