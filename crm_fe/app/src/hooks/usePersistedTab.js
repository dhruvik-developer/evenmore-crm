import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';

/**
 * usePersistedTab
 *
 * Persists tab selection in both URL query parameters (?tab=...) and sessionStorage.
 * This guarantees that:
 * 1. Refreshing the browser stays on the current active tab / subpage.
 * 2. Bookmarking or sharing the URL preserves the tab.
 * 3. Browser Back/Forward buttons smoothly transition between tabs.
 * 4. Navigating back within the session retains the user's last selected tab.
 *
 * @param {Object} options
 * @param {string} [options.paramName='tab'] - Query parameter name in the URL
 * @param {string[]} [options.aliasParams=[]] - Additional query params to check (e.g. ['type'])
 * @param {string} options.defaultTab - Default tab if no param or stored value exists
 * @param {string} [options.storageKey] - Key for sessionStorage
 * @param {string[]} [options.allowedTabs] - Whitelist of valid tab values
 * @param {Function} [options.normalize] - Custom normalizer function (val => normalizedVal)
 * @returns {[string, (tab: string) => void]}
 */
export function usePersistedTab({
  paramName = 'tab',
  aliasParams = [],
  defaultTab,
  storageKey,
  allowedTabs,
  normalize,
} = {}) {
  const [searchParams, setSearchParams] = useSearchParams();

  const normalizeRef = useRef(normalize);
  normalizeRef.current = normalize;
  const allowedTabsRef = useRef(allowedTabs);
  allowedTabsRef.current = allowedTabs;
  const defaultTabRef = useRef(defaultTab);
  defaultTabRef.current = defaultTab;

  const normalizeTab = useCallback((raw) => {
    if (!raw || typeof raw !== 'string') return null;
    if (normalizeRef.current) {
      const custom = normalizeRef.current(raw);
      if (custom) return custom;
    }
    if (Array.isArray(allowedTabsRef.current) && allowedTabsRef.current.length > 0) {
      const found = allowedTabsRef.current.find(
        (t) => String(t).toLowerCase() === raw.toLowerCase()
      );
      return found || null;
    }
    return raw;
  }, []);

  // Compute resolved tab from URL params
  const tabFromUrl = useMemo(() => {
    let target = normalizeTab(searchParams.get(paramName));
    if (!target) {
      for (const alias of aliasParams) {
        target = normalizeTab(searchParams.get(alias));
        if (target) break;
      }
    }
    return target;
  }, [searchParams, paramName, aliasParams, normalizeTab]);

  // Read sessionStorage fallback on initial load only
  const initialStorageTab = useMemo(() => {
    if (storageKey) {
      try {
        const saved = sessionStorage.getItem(storageKey);
        const fromStorage = normalizeTab(saved);
        if (fromStorage) return fromStorage;
      } catch {}
    }
    return null;
  }, [storageKey, normalizeTab]);

  const [activeTab, setActiveTabState] = useState(
    () => tabFromUrl || initialStorageTab || defaultTab
  );
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  // Sync state if URL param changes externally (e.g. back/forward navigation)
  useEffect(() => {
    if (tabFromUrl && tabFromUrl !== activeTabRef.current) {
      setActiveTabState(tabFromUrl);
      activeTabRef.current = tabFromUrl;
      if (storageKey) {
        try {
          sessionStorage.setItem(storageKey, String(tabFromUrl));
        } catch {}
      }
    }
  }, [tabFromUrl, storageKey]);

  const setTab = useCallback(
    (newTab) => {
      const normalized = normalizeTab(newTab) || newTab;
      if (normalized === activeTabRef.current) return;

      activeTabRef.current = normalized;
      setActiveTabState(normalized);

      if (storageKey) {
        try {
          sessionStorage.setItem(storageKey, String(normalized));
        } catch {}
      }

      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          const currentVal = next.get(paramName);
          if (currentVal && normalizeTab(currentVal) === normalized) {
            return prev;
          }
          next.set(paramName, String(normalized).toLowerCase());
          for (const alias of aliasParams) {
            next.delete(alias);
          }
          return next;
        },
        { replace: true }
      );
    },
    [normalizeTab, storageKey, paramName, aliasParams, setSearchParams]
  );

  return [activeTab, setTab];
}
