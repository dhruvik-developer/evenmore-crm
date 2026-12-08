/**
 * Customer ownership (Party.owner): who a customer can be assigned to.
 *
 * `GET /parties/owner-options/` returns the active staff list, the caller's
 * own id (`me`) and `canAssign` -- false for a sales-scoped user (Sales
 * Person / Telecaller), who may only keep or claim customers for themselves.
 * The server enforces the same rule; this only shapes the picker.
 */
import { useEffect, useState } from 'react';
import { api } from './api';
import { isBackendEnabled } from './resourceSync';

const EMPTY = { owners: [], me: null, canAssign: false, loaded: false };

let cached = null;

if (typeof window !== 'undefined') {
  // A different login must not reuse the previous user's list / rights.
  window.addEventListener('evenmore:authorized', () => { cached = null; });
  window.addEventListener('evenmore:unauthorized', () => { cached = null; });
}

export function loadPartyOwnerOptions({ force = false } = {}) {
  if (!isBackendEnabled()) return Promise.resolve({ ...EMPTY, loaded: true });
  if (!cached || force) {
    cached = api.get('/parties/owner-options/')
      .then((body) => ({
        owners: Array.isArray(body?.results) ? body.results : [],
        me: body?.me ? String(body.me) : null,
        canAssign: Boolean(body?.canAssign),
        loaded: true,
      }))
      .catch((err) => {
        console.warn('[partyOwners] owner options failed:', err?.message || err);
        cached = null;
        return { ...EMPTY, loaded: true };
      });
  }
  return cached;
}

/** `{ owners, me, canAssign, loaded }` for the owner picker and filters. */
export function usePartyOwnerOptions() {
  const [state, setState] = useState(EMPTY);
  useEffect(() => {
    let alive = true;
    loadPartyOwnerOptions().then((next) => { if (alive) setState(next); });
    return () => { alive = false; };
  }, []);
  return state;
}

/** Owner filter values: 'all' | 'mine' | 'none' | <user id>. */
export function matchesOwnerFilter(party, filter, me) {
  if (!filter || filter === 'all') return true;
  const ownerId = party?.ownerId ? String(party.ownerId) : null;
  if (filter === 'none') return !ownerId;
  if (filter === 'mine') return Boolean(me) && ownerId === me;
  return ownerId === String(filter);
}
