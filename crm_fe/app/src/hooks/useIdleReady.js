import { useEffect, useState } from 'react';
import { ensureModule } from '../services/lazyModules';
import { whenApiQuiet } from '../services/api';

/**
 * Shared across every caller: the shell's background reads all start at the
 * same moment, once per page load, instead of each widget timing its own.
 */
let shellReady = false;
let shellWait = null;
const shellWaiters = new Set();

function startShellWait(timeout) {
  if (shellWait || shellReady) return;
  const release = () => {
    shellReady = true;
    shellWait = null;
    shellWaiters.forEach((fn) => fn());
    shellWaiters.clear();
  };
  // Idle first (the first paint is done), then wait for the page's own
  // requests to settle: the browser only keeps a handful of connections per
  // host open, so shell reads fired earlier queue the page's data behind them.
  const afterIdle = () => {
    shellWait = { cancel: whenApiQuiet(release, { quietMs: 500, maxWaitMs: 10000 }) };
  };
  if (window.requestIdleCallback) {
    const handle = window.requestIdleCallback(afterIdle, { timeout });
    shellWait = { cancel: () => window.cancelIdleCallback(handle) };
  } else {
    const handle = setTimeout(afterIdle, 1200);
    shellWait = { cancel: () => clearTimeout(handle) };
  }
}

/**
 * False until the browser has gone idle after the first paint and the page's
 * own API requests have finished.
 *
 * The shell's own data — the sidebar badges, the topbar's alert list — belongs
 * to no page in particular, and reading a collection is what pulls it
 * (`ERPContext`). Gating those reads on this flag keeps the first paint's
 * requests to the ones the page being opened actually needs; a moment later the
 * badges fill in.
 */
export function useIdleReady(timeout = 3000) {
  const [ready, setReady] = useState(shellReady);

  useEffect(() => {
    if (typeof window === 'undefined' || ready) return undefined;
    if (shellReady) {
      setReady(true);
      return undefined;
    }
    const onReady = () => setReady(true);
    shellWaiters.add(onReady);
    startShellWait(timeout);
    return () => {
      shellWaiters.delete(onReady);
    };
  }, [timeout, ready]);

  return ready;
}

/**
 * Load a module store once the browser is idle, without making the reading
 * component wait for it. For data the shell shows on every screen — a nav
 * badge — where the page the user asked for should have the network first.
 */
export function useModuleWhenIdle(name) {
  const ready = useIdleReady();
  useEffect(() => {
    if (ready && name) ensureModule(name);
  }, [ready, name]);
  return ready;
}

export default useIdleReady;
