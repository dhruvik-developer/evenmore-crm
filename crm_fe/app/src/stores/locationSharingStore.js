import { create } from 'zustand';
import { postUserLocation } from '../services/userLocationService';

const PING_INTERVAL_MS = 15000;

let watchId = null;
let lastSentAt = 0;
let sessionGeneration = 0;

function clearGeoWatch() {
  if (watchId != null && typeof navigator !== 'undefined' && navigator.geolocation) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
  }
}

export const useLocationSharingStore = create((set, get) => ({
  isSharing: false,
  isLocating: false,
  sharingUserId: null,

  async start({ userId, onPingSaved, onError } = {}) {
    if (get().isSharing || get().isLocating) return;

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      onError?.('Geolocation is not supported by this browser.');
      return;
    }
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      onError?.('Location sharing requires HTTPS (or localhost).');
      return;
    }

    const myGen = ++sessionGeneration;
    set({ isLocating: true });

    const submitPosition = async (pos, { silent = false } = {}) => {
      try {
        lastSentAt = Date.now();
        await postUserLocation({
          userId,
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
        });
        await onPingSaved?.();
        return true;
      } catch (err) {
        if (!silent) {
          const msg = err?.message || err?.data?.detail || 'Failed to save your location ping.';
          onError?.(msg);
        }
        return false;
      }
    };

    const startWatch = (highAccuracy) => {
      clearGeoWatch();
      set({ isSharing: true, sharingUserId: userId ?? null });
      watchId = navigator.geolocation.watchPosition(
        (pos) => {
          if (Date.now() - lastSentAt < PING_INTERVAL_MS) return;
          submitPosition(pos, { silent: true });
        },
        () => {
          // Background watch errors should not spam toasts.
        },
        {
          enableHighAccuracy: highAccuracy,
          timeout: highAccuracy ? 10000 : 15000,
          maximumAge: highAccuracy ? 5000 : 30000,
        }
      );
    };

    const onInitialSuccess = async (pos, highAccuracy) => {
      if (myGen !== sessionGeneration) return;
      const ok = await submitPosition(pos, { silent: false });
      if (myGen !== sessionGeneration) return;
      set({ isLocating: false });
      if (ok) {
        startWatch(highAccuracy);
      }
    };

    navigator.geolocation.getCurrentPosition(
      (pos) => onInitialSuccess(pos, true),
      (err) => {
        if (myGen !== sessionGeneration) return;
        if (err && (err.code === err.TIMEOUT || err.code === err.POSITION_UNAVAILABLE)) {
          navigator.geolocation.getCurrentPosition(
            (pos) => onInitialSuccess(pos, false),
            (fallbackErr) => {
              if (myGen !== sessionGeneration) return;
              set({ isLocating: false });
              onError?.(fallbackErr?.message || 'Unable to access browser location.');
            },
            { enableHighAccuracy: false, timeout: 15000, maximumAge: 60000 }
          );
          return;
        }
        set({ isLocating: false });
        onError?.(err?.message || 'Unable to access browser location.');
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  },

  async stop({ onPingSaved, skipFinalPing = false } = {}) {
    sessionGeneration += 1;
    const uid = get().sharingUserId;
    clearGeoWatch();
    set({ isSharing: false, isLocating: false, sharingUserId: null });

    // Record a final end-location ping when stopping if geolocation is available.
    if (!skipFinalPing && uid && typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        async (pos) => {
          try {
            await postUserLocation({
              userId: uid,
              lat: pos.coords.latitude,
              lng: pos.coords.longitude,
              accuracy: pos.coords.accuracy,
            });
            await onPingSaved?.();
          } catch {
            // Best-effort final ping.
          }
        },
        () => {},
        { enableHighAccuracy: false, timeout: 5000, maximumAge: 30000 }
      );
    }
  },
}));
