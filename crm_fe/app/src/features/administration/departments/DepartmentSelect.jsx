import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, X } from 'lucide-react';
import { useAppStore } from '../../../stores/appStore';
import { useCrmStore } from '../../../stores/crmStore';
import {
  activeDepartmentNames,
  mergeDepartmentNames,
  useDepartmentStore,
} from '../../../stores/departmentStore';
import { describeError } from '../../../services/resourceSync';

const ADD_NEW = '__add_new_department__';
const WRITE_PERMISSIONS = ['manage_roles', 'create_staff', 'edit_staff', 'manage_pipeline'];

/** Whether the signed-in user may add / rename departments (mirrors the API). */
export function useCanManageDepartments() {
  const permissions = useAppStore((s) => s.permissions) || [];
  const currentUser = useAppStore((s) => s.currentUser);
  if (currentUser?.isSuperuser) return true;
  return WRITE_PERMISSIONS.some((p) => permissions.includes(p));
}

/**
 * Department names for a picker: the managed list (active only) merged with
 * the roster's departments and any `extra` names, de-duplicated. Starts the
 * first load of the managed list.
 */
export function useDepartmentNames({ includeRoster = true, extra = [] } = {}) {
  const departments = useDepartmentStore((s) => s.departments);
  const load = useDepartmentStore((s) => s.load);
  const teamMembers = useCrmStore((s) => s.teamMembers);
  useEffect(() => { load(); }, [load]);
  const extraKey = (extra || []).join('\u0001');
  return useMemo(
    () => mergeDepartmentNames(
      activeDepartmentNames(departments),
      includeRoster ? (teamMembers || []).map((m) => m?.department) : [],
      extraKey ? extraKey.split('\u0001') : [],
    ),
    [departments, teamMembers, includeRoster, extraKey],
  );
}

/**
 * A department `<select>` fed by Administration -> Departments, with an inline
 * "+ Add New Department" option that creates one on the spot and selects it.
 *
 * `value` / `onChange(name)` work on the department *name* (the text the user
 * and task records store). `anyOption` adds a leading wildcard option
 * (e.g. `{ value: 'Any', label: 'Any' }`); `placeholder` adds an empty one;
 * `extraOptions` merges in more names (e.g. departments already on users).
 */
export default function DepartmentSelect({
  value,
  onChange,
  className = '',
  anyOption = null,
  placeholder = '',
  disabled = false,
  allowCreate = true,
  extraOptions = [],
  id,
  name,
  'aria-label': ariaLabel,
}) {
  const names = useDepartmentNames({ extra: extraOptions });
  const canManage = useCanManageDepartments();
  const createDepartment = useDepartmentStore((s) => s.createDepartment);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef(null);

  useEffect(() => {
    if (adding) inputRef.current?.focus();
  }, [adding]);

  const current = String(value || '');
  const isAny = anyOption && current === anyOption.value;
  const options = current && !isAny && !names.some((n) => n.toLowerCase() === current.toLowerCase())
    ? [...names, current]
    : names;
  const canCreate = allowCreate && canManage && !disabled;

  function handleSelect(e) {
    const next = e.target.value;
    if (next === ADD_NEW) {
      setDraft('');
      setError('');
      setAdding(true);
      return;
    }
    onChange?.(next);
  }

  async function submitNew() {
    const clean = draft.trim();
    if (!clean) { setError('Enter a department name.'); return; }
    const existing = names.find((n) => n.toLowerCase() === clean.toLowerCase());
    if (existing) {
      onChange?.(existing);
      setAdding(false);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const saved = await createDepartment({ name: clean });
      onChange?.(saved.name);
      setAdding(false);
      setDraft('');
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  function cancelNew() {
    setAdding(false);
    setDraft('');
    setError('');
  }

  if (adding) {
    return (
      <div>
        <div className="flex items-center gap-1.5">
          <input
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); submitNew(); }
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelNew(); }
            }}
            placeholder="New department name"
            maxLength={80}
            disabled={busy}
            aria-label="New department name"
            className={`${className} min-w-0 flex-1`}
          />
          <button
            type="button"
            onClick={submitNew}
            disabled={busy}
            title="Add department"
            aria-label="Add department"
            className="shrink-0 h-9 w-9 inline-flex items-center justify-center rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60"
          >
            <Check size={15} />
          </button>
          <button
            type="button"
            onClick={cancelNew}
            disabled={busy}
            title="Cancel"
            aria-label="Cancel adding department"
            className="shrink-0 h-9 w-9 inline-flex items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50 disabled:opacity-60"
          >
            <X size={15} />
          </button>
        </div>
        {error && <p className="mt-1 text-[11px] font-semibold text-rose-600" role="alert">{error}</p>}
      </div>
    );
  }

  return (
    <select
      id={id}
      name={name}
      aria-label={ariaLabel}
      value={current}
      onChange={handleSelect}
      disabled={disabled}
      className={className}
    >
      {placeholder !== '' && <option value="">{placeholder}</option>}
      {anyOption && <option value={anyOption.value}>{anyOption.label || anyOption.value}</option>}
      {options.map((d) => <option key={d} value={d}>{d}</option>)}
      {canCreate && (
        <option value={ADD_NEW}>+ Add New Department</option>
      )}
    </select>
  );
}
