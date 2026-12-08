import React from 'react';
import { UserCheck } from 'lucide-react';

const SELECT_CLASS =
  'w-full p-2.5 bg-soft border border-border rounded-xl text-xs font-semibold text-text focus:bg-card focus:border-primary focus:ring-2 focus:ring-primary/20 transition outline-none disabled:opacity-70 disabled:cursor-not-allowed';

/**
 * Sales person picker for a customer (Party.owner).
 *
 * `options` is `usePartyOwnerOptions()`. A user who can assign (manager,
 * admin, accounts) picks anyone or Unassigned. A sales-scoped user only sees
 * themselves and Unassigned, and only while the customer is unassigned or
 * already theirs -- a new customer they create is theirs automatically.
 */
export function PartyOwnerSelect({ value, ownerName, onChange, options, isNew = false, className = '' }) {
  const { owners = [], me = null, canAssign = false } = options || {};
  const current = value ? String(value) : '';
  // A sales-scoped user can only claim an unassigned customer, never hand
  // one on or release it.
  const locked = !canAssign && (isNew || Boolean(current));

  let choices = owners;
  if (!canAssign) {
    choices = owners.filter((u) => String(u.id) === me);
  }
  // Keep the current owner selectable even if they are no longer active.
  if (current && !choices.some((u) => String(u.id) === current)) {
    choices = [{ id: current, name: ownerName || 'Current owner' }, ...choices];
  }

  const hint = canAssign
    ? 'Sales person whose account this customer belongs to.'
    : isNew
    ? 'Customers you create are added to your account.'
    : locked
    ? 'Only a sales manager can reassign this customer.'
    : 'You can take an unassigned customer into your account.';

  return (
    <div className={className}>
      <label className="block font-bold text-text mb-1.5">Sales Owner</label>
      <div className="relative">
        <select
          value={current}
          onChange={(e) => onChange(e.target.value || null, choices.find((u) => String(u.id) === e.target.value)?.name || '')}
          disabled={locked}
          className={SELECT_CLASS}
          aria-label="Sales owner"
        >
          <option value="">{!canAssign && isNew ? 'Me (assigned on save)' : 'Unassigned'}</option>
          {choices.map((u) => (
            <option key={u.id} value={String(u.id)}>
              {String(u.id) === me ? `${u.name} (me)` : u.name}
            </option>
          ))}
        </select>
      </div>
      <p className="text-[11px] text-muted mt-1">{hint}</p>
    </div>
  );
}

/** All / Mine / Unassigned / one sales person -- filters customer rows by owner. */
export function OwnerFilterSelect({ value, onChange, options, className = '' }) {
  const { owners = [], me = null, canAssign = false } = options || {};
  return (
    <label className={`inline-flex items-center gap-1.5 text-xs ${className}`}>
      <UserCheck className="w-3.5 h-3.5 text-muted" aria-hidden="true" />
      <span className="text-muted font-bold text-[11px] uppercase tracking-wider">Owner:</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-8 px-2 rounded-lg border border-border bg-card text-xs font-semibold text-text outline-none focus:border-primary"
        aria-label="Filter by sales owner"
      >
        <option value="all">All</option>
        {me && <option value="mine">Mine</option>}
        <option value="none">Unassigned</option>
        {canAssign && owners.length > 0 && (
          <optgroup label="Sales person">
            {owners.map((u) => (
              <option key={u.id} value={String(u.id)}>{u.name}</option>
            ))}
          </optgroup>
        )}
      </select>
    </label>
  );
}

/** Owner cell: the sales person's name, or a muted "Unassigned". */
export function OwnerCell({ party }) {
  if (party?.type === 'Vendor') return <span className="text-muted text-xs">—</span>;
  return party?.ownerName ? (
    <span className="text-xs font-medium text-text-secondary whitespace-nowrap">{party.ownerName}</span>
  ) : (
    <span className="text-[11px] text-muted italic whitespace-nowrap">Unassigned</span>
  );
}
