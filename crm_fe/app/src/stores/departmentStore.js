/**
 * Departments — the tenant's managed department list (`/admin/departments/`).
 *
 * `User.department` and the CRM task `department` fields stay plain text; this
 * store is the list every department picker offers (Users, Tasks Master,
 * stage tasks, task allocation), so a department can exist — and be picked —
 * before anyone is assigned to it. Without a backend session it keeps a local
 * list so the pickers still work in the offline demo.
 */
import { create } from 'zustand';
import { api } from '../services/api';
import { describeError, getAllPages, isBackendEnabled, isServerId } from '../services/resourceSync';

const PATH = '/admin/departments/';

export function normalizeDepartment(row = {}) {
  const isActive = row.isActive !== undefined
    ? Boolean(row.isActive)
    : (row.is_active !== undefined ? Boolean(row.is_active) : String(row.status || 'Active') !== 'Inactive');
  return {
    id: row.id,
    name: String(row.name || '').trim(),
    description: row.description || '',
    isActive,
    status: isActive ? 'Active' : 'Inactive',
    userCount: Number(row.userCount ?? row.user_count) || 0,
    createdAt: row.createdAt || row.created_at || null,
    updatedAt: row.updatedAt || row.updated_at || null,
  };
}

const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const localId = () => `dept-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

/**
 * De-duplicated (case-insensitive), sorted department names from any number
 * of lists. "Any" is a task wildcard, never a department.
 */
export function mergeDepartmentNames(...lists) {
  const seen = new Map();
  lists.flat().forEach((raw) => {
    const name = String(raw || '').trim();
    if (!name || name.toLowerCase() === 'any') return;
    const key = name.toLowerCase();
    if (!seen.has(key)) seen.set(key, name);
  });
  return [...seen.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

let inflight = null;

export const useDepartmentStore = create((set, get) => ({
  departments: [],
  status: 'idle', // idle | loading | ready | error
  error: '',

  /** Read the list once per session (or again with `force`). */
  async load({ force = false } = {}) {
    if (!isBackendEnabled()) {
      if (get().status === 'idle') set({ status: 'ready' });
      return get().departments;
    }
    if (!force && get().status === 'ready') return get().departments;
    if (inflight) return inflight;
    set({ status: 'loading', error: '' });
    inflight = getAllPages(PATH)
      .then((rows) => {
        const departments = (rows || []).map(normalizeDepartment).filter((d) => d.name).sort(byName);
        set({ departments, status: 'ready', error: '' });
        return departments;
      })
      .catch((err) => {
        set({ status: 'error', error: describeError(err) });
        return get().departments;
      })
      .finally(() => { inflight = null; });
    return inflight;
  },

  /** Create one; resolves with the saved department, throws on refusal. */
  async createDepartment({ name, description = '', isActive = true }) {
    const clean = String(name || '').trim();
    if (!clean) throw new Error('Department name is required.');
    if (clean.toLowerCase() === 'any') throw new Error("'Any' is reserved and cannot be a department name.");
    const existing = get().departments.find((d) => sameName(d.name, clean));
    if (existing) throw new Error(`Department "${existing.name}" already exists.`);

    let saved;
    if (isBackendEnabled()) {
      saved = normalizeDepartment(await api.post(PATH, { name: clean, description, isActive }));
    } else {
      saved = normalizeDepartment({ id: localId(), name: clean, description, isActive });
    }
    set((s) => ({ departments: [...s.departments.filter((d) => d.id !== saved.id), saved].sort(byName) }));
    return saved;
  },

  /** Rename / describe / activate / deactivate. */
  async updateDepartment(id, patch) {
    const current = get().departments.find((d) => d.id === id);
    if (!current) throw new Error('Department not found.');
    if (patch.name !== undefined) {
      const clean = String(patch.name || '').trim();
      if (!clean) throw new Error('Department name is required.');
      if (clean.toLowerCase() === 'any') throw new Error("'Any' is reserved and cannot be a department name.");
      if (get().departments.some((d) => d.id !== id && sameName(d.name, clean))) {
        throw new Error(`Department "${clean}" already exists.`);
      }
      patch = { ...patch, name: clean };
    }
    let saved;
    if (isBackendEnabled() && isServerId(id)) {
      saved = normalizeDepartment(await api.patch(`${PATH}${id}/`, patch));
    } else {
      saved = normalizeDepartment({ ...current, ...patch });
    }
    set((s) => ({ departments: s.departments.map((d) => (d.id === id ? saved : d)).sort(byName) }));
    return saved;
  },

  async deleteDepartment(id) {
    if (isBackendEnabled() && isServerId(id)) {
      await api.delete(`${PATH}${id}/`);
    }
    set((s) => ({ departments: s.departments.filter((d) => d.id !== id) }));
  },

  clear() {
    set({ departments: [], status: 'idle', error: null });
  },
}));

/** Names of the active departments in the store. */
export function activeDepartmentNames(departments) {
  return (departments || []).filter((d) => d.isActive !== false).map((d) => d.name);
}
