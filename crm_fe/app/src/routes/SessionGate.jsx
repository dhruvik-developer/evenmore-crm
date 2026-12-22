import React, { useEffect, useState, useRef } from 'react';
import { fetchMe } from '../services/authService';
import {
  getStoredToken,
  isTokenValid,
  EVENMORE_AUTH_TOKEN_KEY,
  REFRESH_TOKEN_KEY,
} from '../utils/authUtils';
import { attemptTokenRefresh } from '../services/api';
import { useAppStore } from '../stores/appStore';
import AppSplash from '../components/common/AppSplash';

/**
 * SessionGate — turns the stored token back into a real user before the app
 * renders.
 *
 * A reload used to drop the signed-in user and leave a hardcoded name in the
 * sidebar, because nothing asked the server who the token belonged to. Now the
 * first thing the app does with a token is `GET /auth/me/`; if that fails the
 * token is cleared and `RequireAuth` sends the user to sign in.
 *
 * With no token there is nothing to resolve, so the login route renders
 * immediately.
 */
export default function SessionGate({ children }) {
  const setCurrentUser = useAppStore((s) => s.setCurrentUser);
  const setPermissions = useAppStore((s) => s.setPermissions);
  const setPlanFeatures = useAppStore((s) => s.setPlanFeatures);
  const setTenantSubscription = useAppStore((s) => s.setTenantSubscription);
  const setAllowedIntegrations = useAppStore((s) => s.setAllowedIntegrations);
  const [resolving, setResolving] = useState(() => Boolean(getStoredToken()));
  // The first `/auth/me/` failed without a verdict (network error, timeout or
  // 5xx) while the token is still stored: say so instead of opening the shell
  // with no user, which read as "Signed out" plus a "no access" page.
  const [unreachable, setUnreachable] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const isInitialRef = useRef(true);
  // Who this tab last resolved to. Cleared only by a sign-out in this tab
  // (which also empties the tab's data), never by another tab's storage writes.
  const lastUserIdRef = useRef(null);

  useEffect(() => {
    let cancelled = false;

    const resolve = async () => {
      if (!getStoredToken()) {
        setCurrentUser(null);
        setPermissions([]);
        setPlanFeatures(null);
        setTenantSubscription(null);
        setAllowedIntegrations(null);
        setResolving(false);
        isInitialRef.current = false;
        return;
      }

      if (isInitialRef.current) {
        setResolving(true);
      }

      const session = await fetchMe();
      if (cancelled) return;

      if (session) {
        // This tab was already signed in as someone else (another tab signed
        // in a different user over the shared storage). Its in-memory data
        // belongs to the previous user, so start over cleanly as the new one
        // instead of mixing the two.
        const previousId = lastUserIdRef.current;
        const nextId = session.user?.id == null ? null : String(session.user.id);
        if (previousId && nextId && previousId !== nextId) {
          window.location.reload();
          return;
        }
        lastUserIdRef.current = nextId;
        setCurrentUser(session?.user || null);
        setPermissions(session?.permissions || []);
        setPlanFeatures(session?.tenant?.features || null);
        setTenantSubscription(session?.tenant?.subscription || null);
        setAllowedIntegrations(session?.tenant?.allowedIntegrations ?? null);
        setUnreachable(false);
      } else if (isInitialRef.current && getStoredToken()) {
        setUnreachable(true);
        setResolving(false);
        return;
      }
      isInitialRef.current = false;
      setResolving(false);
    };

    resolve();

    // Signing out forgets the in-memory user too, so the next sign-in in
    // this tab is a fresh session rather than a "switch".
    const onSignedOut = () => {
      lastUserIdRef.current = null;
      if (!getStoredToken()) {
        setCurrentUser(null);
        setPermissions([]);
        setPlanFeatures(null);
        setTenantSubscription(null);
        setAllowedIntegrations(null);
      }
    };
    window.addEventListener('evenmore:unauthorized', onSignedOut);

    // A sign-in or permission update elsewhere in the app (or in another tab) re-resolves the user.
    window.addEventListener('evenmore:authorized', resolve);
    window.addEventListener('evenmore:permissions-updated', resolve);
    window.addEventListener('evenmore:subscription-updated', resolve);
    window.addEventListener('evenmore:subscription-expired', resolve);
    window.addEventListener('storage', resolve);
    window.addEventListener('focus', resolve);

    // Proactive background refresh: inspect token every 60s; if expiring within 2 minutes, renew silently
    const refreshInterval = setInterval(() => {
      try {
        const token = localStorage.getItem(EVENMORE_AUTH_TOKEN_KEY);
        const refresh = localStorage.getItem(REFRESH_TOKEN_KEY);
        if (token && refresh && !isTokenValid(token, 120000)) {
          attemptTokenRefresh().catch(() => {});
        }
      } catch {}
    }, 60000);

    return () => {
      cancelled = true;
      clearInterval(refreshInterval);
      window.removeEventListener('evenmore:unauthorized', onSignedOut);
      window.removeEventListener('evenmore:authorized', resolve);
      window.removeEventListener('evenmore:permissions-updated', resolve);
      window.removeEventListener('evenmore:subscription-updated', resolve);
      window.removeEventListener('evenmore:subscription-expired', resolve);
      window.removeEventListener('storage', resolve);
      window.removeEventListener('focus', resolve);
    };
  }, [setCurrentUser, setPermissions, setPlanFeatures, setTenantSubscription, setAllowedIntegrations, attempt]);

  if (resolving) {
    return <AppSplash message="Restoring your session…" />;
  }

  if (unreachable) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--page)] p-4" role="alert">
        <div className="max-w-sm w-full text-center">
          <p className="text-sm font-semibold text-[var(--text)]">Couldn't reach the server</p>
          <p className="text-xs text-[var(--muted)] mt-1">Your session is still saved. Check the connection and try again.</p>
          <button
            type="button"
            className="btn-primary h-9 px-4 rounded-xl text-xs font-semibold mt-4 cursor-pointer"
            onClick={() => { setUnreachable(false); setResolving(true); setAttempt((n) => n + 1); }}
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  return children;
}
