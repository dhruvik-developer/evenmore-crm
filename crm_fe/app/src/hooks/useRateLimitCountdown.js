import { useState, useEffect, useCallback } from 'react';

/**
 * Formats a retry duration in seconds into human-readable minutes and seconds.
 * Examples:
 * - 18 -> "18 seconds"
 * - 60 -> "1 minute"
 * - 125 -> "2 minutes 5 seconds"
 */
export function formatRetryDuration(totalSeconds) {
  const secs = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const minutes = Math.floor(secs / 60);
  const remSeconds = secs % 60;

  if (minutes === 0) {
    return `${remSeconds} second${remSeconds === 1 ? '' : 's'}`;
  }

  const minPart = `${minutes} minute${minutes === 1 ? '' : 's'}`;
  if (remSeconds === 0) {
    return minPart;
  }

  const secPart = `${remSeconds} second${remSeconds === 1 ? '' : 's'}`;
  return `${minPart} ${secPart}`;
}

/**
 * Tracks a live, wall-clock-accurate countdown for HTTP 429 rate-limit responses.
 */
export function useRateLimitCountdown() {
  const [retryUntilMs, setRetryUntilMs] = useState(null);
  const [remainingSeconds, setRemainingSeconds] = useState(0);

  const clearCountdown = useCallback(() => {
    setRetryUntilMs(null);
    setRemainingSeconds(0);
  }, []);

  const startCountdown = useCallback((seconds) => {
    const parsed = Math.ceil(Number(seconds) || 0);
    if (parsed <= 0) {
      clearCountdown();
      return;
    }
    setRetryUntilMs(Date.now() + parsed * 1000);
    setRemainingSeconds(parsed);
  }, [clearCountdown]);

  useEffect(() => {
    if (!retryUntilMs) return undefined;

    const updateRemaining = () => {
      const next = Math.max(0, Math.ceil((retryUntilMs - Date.now()) / 1000));
      setRemainingSeconds((prev) => (prev === next ? prev : next));
      if (next <= 0) {
        setRetryUntilMs(null);
      }
    };

    updateRemaining();
    const timer = setInterval(updateRemaining, 250);
    return () => clearInterval(timer);
  }, [retryUntilMs]);

  const rateLimitMessage =
    remainingSeconds > 0
      ? `Too many requests. Please try again in ${formatRetryDuration(remainingSeconds)}.`
      : '';

  return {
    remainingSeconds,
    rateLimitMessage,
    startCountdown,
    clearCountdown,
  };
}
