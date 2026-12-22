import { useEffect, useState } from 'react';
import { adminSync } from '../../../services/adminSync';
import { useAppStore } from '../../../stores/appStore';
import { isFeatureEnabled } from '../../../utils/navAccess';
import { CRM_ROLES } from './crmRoles';

// One read of /admin/roles/ shared by every dropdown on the page load.
let cached = null;
let inflight = null;

function canReadAdminRoles() {
  const { currentUser, permissions = [], planFeatures } = useAppStore.getState();
  if (currentUser?.isSuperuser) return true;
  if (!isFeatureEnabled('/administration/roles', planFeatures)) return false;
  return permissions.includes('view_roles') || permissions.includes('manage_roles') || permissions.includes('menu_admin');
}

function loadRoleNames() {
  if (!canReadAdminRoles()) return Promise.resolve([]);
  if (cached) return Promise.resolve(cached);
  if (!inflight) {
    inflight = adminSync
      .pull('roles')
      .then((rows) => {
        const names = [...new Set(
          (rows || [])
            .filter((r) => r.isActive !== false && r.name)
            .map((r) => r.name)
        )];
        if (names.length) cached = names;
        return names;
      })
      .catch(() => [])
      .finally(() => { inflight = null; });
  }
  return inflight;
}

/**
 * Active role names from Administration -> Roles, for the "Performed By
 * (Role)" dropdowns. Falls back to the four legacy CRM roles until the list
 * loads (or when it cannot be read) so a dropdown is never empty.
 */
export function useAdminRoleNames() {
  const [names, setNames] = useState(() => cached || CRM_ROLES);
  useEffect(() => {
    let cancelled = false;
    loadRoleNames().then((loaded) => {
      if (!cancelled && loaded.length) setNames(loaded);
    });
    return () => { cancelled = true; };
  }, []);
  return names;
}

/**
 * The option list for one dropdown: every role name, plus `current` when it is
 * not one of them (a legacy CRM role saved on the task), so editing never
 * silently blanks it.
 */
export function roleOptionNames(names, current) {
  const unique = [...new Set(names || [])];
  return current && !unique.includes(current) ? [...unique, current] : unique;
}
