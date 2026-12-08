import { useEffect } from 'react';
import { useAppStore } from '../stores/appStore';
import { connectRealtime, disconnectRealtime, onRealtime } from '../services/realtime';
import { refreshNotifications } from '../services/crmEventNotifications';

/**
 * useRealtimeBridge — the session's Socket.IO connection and its app-wide
 * listeners. Mounted once, in MainLayout.
 *
 * - `notification:new` / `notification:count` re-read the bell's feed, so
 *   the unread count is live across tabs.
 */

const BELL_DEBOUNCE_MS = 300;

export function useRealtimeBridge() {
  const userId = useAppStore((s) => s.currentUser?.id);

  useEffect(() => {
    if (!userId) return undefined;
    connectRealtime();

    let bellTimer = null;
    const offBell = onRealtime('notification:new', () => {
      clearTimeout(bellTimer);
      bellTimer = setTimeout(refreshNotifications, BELL_DEBOUNCE_MS);
    });
    // Read / read-all in another tab or device: the server pushes the new
    // unread total; re-read so this tab's bell matches.
    const offCount = onRealtime('notification:count', () => {
      clearTimeout(bellTimer);
      bellTimer = setTimeout(refreshNotifications, BELL_DEBOUNCE_MS);
    });

    // A 401 anywhere clears the token; the socket goes with it.
    const onUnauthorized = () => disconnectRealtime();
    window.addEventListener('evenmore:unauthorized', onUnauthorized);

    return () => {
      offBell();
      offCount();
      clearTimeout(bellTimer);
      window.removeEventListener('evenmore:unauthorized', onUnauthorized);
      disconnectRealtime();
    };
  }, [userId]);
}

export default useRealtimeBridge;
