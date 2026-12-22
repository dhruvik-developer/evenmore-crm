/**
 * authService — the only place the app talks to `/auth/*`.
 *
 * The session is the server's, not the browser's: a token in `localStorage` is
 * a claim, and `fetchMe()` is what turns it back into a user. Nothing here has
 * a local fallback — if the server does not answer, there is no session, and
 * the app says so instead of pretending to be signed in.
 */
import { api } from './api';
import { clearNotificationFeed } from './crmEventNotifications';
import { useAppStore } from '../stores/appStore';
import {
  saveStoredAuth,
  clearStoredAuth,
  getStoredToken,
  getStoredUserId,
  setStoredUser,
  REFRESH_TOKEN_KEY,
} from '../utils/authUtils';

/** `{id, name, role: {name}, …}` from the API → what the header/sidebar read. */
export function normalizeUser(row) {
  if (!row) return null;
  const name = row.name || row.fullName || row.email || '';
  const roleName = row.role?.name || row.role || '';
  const roleCode = row.role?.code || row.roleCode || '';
  const isSuperuser = Boolean(row.isSuperuser || row.is_superuser);
  const isAdmin = Boolean(
    isSuperuser ||
    row.isAdmin ||
    row.is_admin ||
    roleCode === 'AD' ||
    roleCode === 'FC' ||
    roleName.toLowerCase() === 'admin' ||
    roleName.toLowerCase() === 'administrator' ||
    roleName.toLowerCase().includes('founder') ||
    roleName.toLowerCase().includes('chairman')
  );
  const isCustomer = Boolean(
    row.isCustomer ||
    row.is_customer ||
    roleCode === 'CU' ||
    roleName.toLowerCase() === 'customer'
  );

  return {
    id: row.id,
    name,
    email: row.email || '',
    phone: row.phone || '',
    // `role` is an object on the wire and a label on screen.
    role: roleName,
    roleId: row.role?.id || row.roleId || null,
    roleCode,
    isAdmin,
    isSuperuser,
    isCustomer,
    // The customer account a portal login is linked to (owner decision 6:
    // it sees that account only; null = not linked, sees nothing).
    partyId: row.partyId || row.party_id || null,
    partyName: row.partyName || null,
    department: row.department || '',
    location: row.location || '',
    employeeId: row.employeeId || null,
    // The linked HRMS employee's primary key, for `?employeeId=` filters
    // (`employeeId` above is the display code).
    employeeRecordId: row.employeeRecordId || null,
    // Someone reports to this user, so they may read their team's leave.
    managesTeam: Boolean(row.managesTeam),
    reportingManager: row.reportingManager || null,
    status: row.status || 'Active',
    avatar: row.avatar || null,
    initials: name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0])
      .join('')
      .toUpperCase() || (row.email || '?').slice(0, 2).toUpperCase(),
  };
}

/**
 * Sign in. Throws `ApiError` on bad credentials — there is no demo persona to
 * fall back to, so the form shows the server's own message.
 */
export async function login({ email, password, tenant, remember = true }) {
  const response = await api.post('/auth/login/', {
    email: String(email || '').trim().toLowerCase(),
    password,
    tenant: String(tenant || '').trim() || undefined,
  });

  const token = response?.access || response?.token;
  if (!token) {
    throw new Error('The server did not return a session token.');
  }

  const user = normalizeUser(response.user);
  const permissions = response.permissions || [];
  const resolvedTenant = response.tenant || null;
  const appStore = useAppStore.getState();
  appStore.setCurrentUser(user);
  appStore.setPermissions(permissions);
  appStore.setPlanFeatures(resolvedTenant?.features || null);
  appStore.setTenantSubscription(resolvedTenant?.subscription || null);
  appStore.setAllowedIntegrations(resolvedTenant?.allowedIntegrations ?? null);
  saveStoredAuth(token, { refreshToken: response.refresh, remember, user });

  return {
    user,
    permissions,
    tenant: resolvedTenant,
  };
}

/**
 * Rehydrate the session after a reload. Returns `null` when the token is gone
 * or the server rejects it, and clears the token in that case so the guard
 * sends the user back to the sign-in page rather than into an empty shell.
 */
export async function fetchMe() {
  if (!getStoredToken()) return null;
  try {
    const row = await api.get('/auth/me/');
    if (!row) return null;
    // `/auth/me/` returns the user; permissions ride alongside when present.
    const user = normalizeUser(row.user || row);
    // The stored tokens must still belong to the user who signed in here. If
    // they now resolve to someone else, the session was crossed (a stale
    // refresh, a leftover token) -- end it rather than silently becoming them.
    const storedUserId = getStoredUserId();
    if (storedUserId && user?.id != null && storedUserId !== String(user.id)) {
      clearStoredAuth();
  clearNotificationFeed();
  try {
    const { useLocationSharingStore } = await import('../stores/locationSharingStore');
    useLocationSharingStore.getState().stop({ skipFinalPing: true });
  } catch {}
  try {
    Object.keys(localStorage)
      .filter((k) => k.startsWith('evenmore_') && k !== 'evenmore_theme' && k !== 'evenmore_it_helpdesk')
      .forEach((k) => localStorage.removeItem(k));
  } catch {}
      return null;
    }
    if (!storedUserId) setStoredUser(user);
    return {
      user,
      permissions: row.permissions || [],
      tenant: row.tenant || null,
    };
  } catch (err) {
    if (err?.status === 401 || err?.status === 403) {
      clearStoredAuth();
  clearNotificationFeed();
  try {
    const { useLocationSharingStore } = await import('../stores/locationSharingStore');
    useLocationSharingStore.getState().stop({ skipFinalPing: true });
  } catch {}
  try {
    Object.keys(localStorage)
      .filter((k) => k.startsWith('evenmore_') && k !== 'evenmore_theme' && k !== 'evenmore_it_helpdesk')
      .forEach((k) => localStorage.removeItem(k));
  } catch {}
    }
    return null;
  }
}

/**
 * Forget locally first, then tell the server. Clearing before the request
 * means a reload (or another tab) during the call can never pick the old
 * user's tokens back up.
 */
export async function logout() {
  let token = null;
  let refresh = null;
  try {
    token = getStoredToken();
    refresh = localStorage.getItem(REFRESH_TOKEN_KEY);
  } catch {
    // storage unavailable -- nothing to revoke
  }
  clearStoredAuth();
  clearNotificationFeed();
  try {
    const { useLocationSharingStore } = await import('../stores/locationSharingStore');
    useLocationSharingStore.getState().stop({ skipFinalPing: true });
  } catch {}
  try {
    Object.keys(localStorage)
      .filter((k) => k.startsWith('evenmore_') && k !== 'evenmore_theme' && k !== 'evenmore_it_helpdesk')
      .forEach((k) => localStorage.removeItem(k));
  } catch {}
  if (!token) return;
  try {
    // The server revokes the session, so a copied access token stops working
    // at once instead of living until it expires.
    await api.post('/auth/logout/', refresh ? { refresh } : {}, {
      headers: { Authorization: `Bearer ${token}` },
      clearAuthOnUnauthorized: false,
    });
  } catch {
    // A failed logout has already ended the local session.
  }
}

export async function changePassword({ currentPassword, newPassword }) {
  return api.post('/auth/change-password/', {
    currentPassword,
    newPassword,
  });
}

export async function forgotPassword(email) {
  return api.post('/auth/forgot-password/', {
    email: String(email || '').trim().toLowerCase(),
  });
}

export async function verifyOtp({ email, otp }) {
  return api.post('/auth/verify-otp/', {
    email: String(email || '').trim().toLowerCase(),
    otp: String(otp || '').trim(),
  });
}

export async function resetPassword({ email, otp, resetToken, token, newPassword }) {
  return api.post('/auth/reset-password/', {
    email: email ? String(email).trim().toLowerCase() : undefined,
    otp: otp ? String(otp).trim() : undefined,
    resetToken: resetToken || token || undefined,
    newPassword,
  });
}


export async function updateProfile(updates) {
  const row = await api.patch('/auth/me/', updates);
  return normalizeUser(row?.user || row);
}

export async function getSubscriptionRenewalInfo() {
  return api.get('/auth/subscription/renew-request/');
}

export async function submitPlanRenewalRequest(payload = {}) {
  const res = await api.post('/auth/subscription/renew-request/', payload);
  if (res?.subscription) {
    useAppStore.getState().setTenantSubscription(res.subscription);
  }
  return res;
}
