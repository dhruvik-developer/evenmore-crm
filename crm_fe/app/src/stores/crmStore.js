/**
 * crmStore — every CRM screen's single source of truth, filled from the API.
 *
 * Before this existed each page imported a seed array and kept its own copy in
 * `useState`, so two screens could disagree and nothing ever reached the
 * server. Now `hydrate()` runs once per session and every mutation is a request
 * whose answer replaces the optimistic row (the server owns ids, lead numbers
 * and stage transitions — api.md §9).
 *
 * Writes are optimistic so the table does not flicker, and a rejection rolls
 * the row back rather than leaving a record that only exists in this tab.
 */
import { create } from 'zustand';
import { lazyStore, sessionCan } from '../services/lazyModules';
import { useAppStore } from './appStore';
import { canOpenPath, isFeatureEnabled } from '../utils/navAccess';
import {
  crmSync,
  CRM_PULL_ORDER,
  pullTeamRoster,
  pullLeadStats,
  convertLead as convertLeadRequest,
  markLeadsLost as markLeadsLostRequest,
  reopenLead as reopenLeadRequest,
  setLeadPinned,
  completeTask as completeTaskRequest,
  bulkDeleteLeads,
  describeError,
  isBackendEnabled,
} from '../services/crmSync';

// `null` = every employee pulls it. Leads, deals, projects, contracts, tasks
// and allocations come back scoped to what the user is assigned to (managers
// get the team's); the lookups are what those records render with.
const CRM_KEY_PERMISSIONS = {
  stages: null,
  dealStages: null,
  sources: null,
  industries: null,
  lostReasons: null,
  leads: null,
  deals: null,
  tasks: null,
  masterTasks: '/crm/leads/tasks-master',
  stageTasks: '/crm/leads/stage-tasks',
  taskAllocations: '/crm/tasks/allocation',
  userAllocations: '/crm/user-allocation',
  forms: '/crm/leads/forms',
  projects: '/crm/projects',
  contracts: '/crm/contracts',
  contractTemplates: '/crm/contracts',
};

const CRM_KEY_FEATURES = {
  leads: '/crm/leads',
  deals: '/crm/deals',
  tasks: '/crm/tasks',
};

const EMPTY = {
  leads: [],
  deals: [],
  tasks: [],
  stages: [],
  dealStages: [],
  sources: [],
  industries: [],
  lostReasons: [],
  masterTasks: [],
  stageTasks: [],
  taskAllocations: [],
  userAllocations: [],
  forms: [],
  projects: [],
  contracts: [],
  contractTemplates: [],
};

function canSeeAllCrmTasks() {
  const { currentUser: user, permissions } = useAppStore.getState();
  if (user?.isSuperuser || user?.is_superuser) return true;
  const perms = permissions || [];
  return perms.includes('*') || perms.includes('view_all_crm_tasks');
}

/** Local placeholder id for an optimistic row, replaced by the server's. */
function tempId(prefix) {
  return `${prefix}-local-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
}

/** Group a collection into `{label, count}` rows for the filter panel. */
function countBy(rows, pick) {
  const counts = new Map();
  rows.forEach((row) => {
    const label = pick(row);
    if (!label) return;
    counts.set(label, (counts.get(label) || 0) + 1);
  });
  return [...counts.entries()].map(([label, count]) => ({ label, count }));
}

const useCrmStoreBase = create((set, get) => ({
  ...EMPTY,

  roster: {},
  teamMembers: [],
  leadStats: null,

  status: { loading: false, loaded: false, error: null, lastSyncAt: null },

  /**
   * Load everything the CRM shell reads. Collections whose request failed keep
   * whatever is already in the store instead of blanking the screen.
   */
  hydrate: async ({ force = false } = {}) => {
    if (!isBackendEnabled()) {
      set({ ...EMPTY, status: { loading: false, loaded: false, error: null, lastSyncAt: null } });
      return null;
    }
    if (get().status.loading) return null;
    if (get().status.loaded && !force) return null;

    set((s) => ({ status: { ...s.status, loading: true, error: null } }));
    try {
      const { permissions = [], currentUser = null, planFeatures = null } = useAppStore.getState();
      const keysToPull = CRM_PULL_ORDER.filter((key) => {
        const path = CRM_KEY_PERMISSIONS[key];
        if (path) return canOpenPath(path, permissions, currentUser, planFeatures);
        const featurePath = CRM_KEY_FEATURES[key];
        return !featurePath || isFeatureEnabled(featurePath, planFeatures);
      });
      const canSeeLeads = canOpenPath('/crm/leads', permissions, currentUser, planFeatures);
      const canSeeRoster = sessionCan([
        'view_lead',
        'create_lead',
        'manage_deals',
        'view_task',
        'view_pms',
        'view_user_locations',
        'edit_user_locations',
        'view_staff',
      ]);

      const [collections, roster, stats] = await Promise.all([
        keysToPull.length ? crmSync.pullMany(keysToPull) : Promise.resolve({}),
        canSeeRoster ? pullTeamRoster() : Promise.resolve(null),
        canSeeLeads ? pullLeadStats() : Promise.resolve(null),
      ]);
      set({
        ...collections,
        roster: roster?.roster || {},
        teamMembers: roster?.members || [],
        leadStats: stats || null,
        status: {
          loading: false,
          loaded: true,
          error: null,
          lastSyncAt: new Date().toISOString(),
        },
      });
      return collections;
    } catch (err) {
      set((s) => ({ status: { ...s.status, loading: false, error: describeError(err) } }));
      return null;
    }
  },

  /** Re-read one collection — after a convert, an import, a bulk action. */
  refresh: async (key) => {
    const rows = await crmSync.pull(key);
    if (rows) set({ [key]: rows });
    return rows;
  },

  /** Re-read the CRM team roster so employee detail edits appear immediately. */
  refreshTeamRoster: async () => {
    if (!isBackendEnabled()) return null;
    try {
      const roster = await pullTeamRoster();
      if (roster) {
        set({
          roster: roster.roster || {},
          teamMembers: roster.members || [],
        });
      }
      return roster;
    } catch {
      return null;
    }
  },

  /**
   * Generic create/update/delete. Every entity in `CRM_RESOURCES` gets the same
   * three verbs, so the pages below call `createRecord('leads', …)` rather than
   * each growing its own copy of this dance.
   */
  createRecord: async (key, record) => {
    const optimistic = { ...record, id: record.id || tempId(key), _pending: true };
    set((s) => ({ [key]: [optimistic, ...(s[key] || [])] }));
    try {
      const saved = await crmSync.create(key, record);
      if (!saved) {
        set((s) => ({ [key]: (s[key] || []).filter((r) => r.id !== optimistic.id) }));
        return null;
      }
      set((s) => ({
        [key]: (s[key] || []).map((r) => (r.id === optimistic.id ? saved : r)),
      }));
      return saved;
    } catch (err) {
      set((s) => ({ [key]: (s[key] || []).filter((r) => r.id !== optimistic.id) }));
      throw err;
    }
  },

  updateRecord: async (key, id, updates) => {
    const stringId = String(id);
    const previous = (get()[key] || []).find((r) => String(r.id) === stringId);
    set((s) => ({
      [key]: (s[key] || []).map((r) => (String(r.id) === stringId ? { ...r, ...updates, _pending: true } : r)),
    }));
    try {
      const saved = await crmSync.update(key, id, updates);
      set((s) => ({
        [key]: (s[key] || []).map((r) => {
          if (String(r.id) !== stringId) return r;
          return saved || { ...r, ...updates, _pending: false };
        }),
      }));
      return saved;
    } catch (err) {
      // Roll back only the fields touched by this failed update so concurrent
      // edits to other fields on the same record are preserved.
      set((s) => ({
        [key]: (s[key] || []).map((r) => {
          if (String(r.id) !== stringId) return r;
          if (!previous) return r;
          const reverted = { ...r, _pending: false };
          for (const field of Object.keys(updates)) {
            if (field in previous) reverted[field] = previous[field];
            else delete reverted[field];
          }
          return reverted;
        }),
      }));
      throw err;
    }
  },

  deleteRecord: async (key, id) => {
    const stringId = String(id);
    const collection = get()[key] || [];
    const removed = collection.find((r) => String(r.id) === stringId);
    set((s) => ({
      [key]: (s[key] || []).filter((r) => String(r.id) !== stringId),
    }));
    try {
      await crmSync.remove(key, id);
      return true;
    } catch (err) {
      // Restore only the deleted row, not the entire previous collection, so
      // concurrent changes made in the meantime are not overwritten.
      if (removed) set((s) => ({ [key]: [...(s[key] || []), removed] }));
      throw err;
    }
  },

  // ── leads ─────────────────────────────────────────────────────────────────

  createLead: async (lead) => {
    const saved = await get().createRecord('leads', lead);
    if (saved) {
      // The server auto-created the first stage's tasks (and a deal, and may
      // have round-robined an owner): re-read them so the lead detail KPIs,
      // Tasks tab and /crm/tasks list match without a page reload.
      const [tasks, deals, stats] = await Promise.all([
        crmSync.pull('tasks'),
        crmSync.pull('deals'),
        isBackendEnabled() ? pullLeadStats() : Promise.resolve(null),
      ]);
      set((s) => ({
        ...(tasks ? { tasks } : {}),
        ...(deals ? { deals } : {}),
        ...(stats ? { leadStats: stats } : {}),
        leads: (s.leads || []).map((l) => (l.id === saved.id ? { ...l, ...saved } : l)),
      }));
      window.dispatchEvent(new Event('crm:data-updated'));
    }
    return saved;
  },
  updateLead: (id, updates) => get().updateRecord('leads', id, updates),
  deleteLead: (id) => get().deleteRecord('leads', id),

  deleteLeads: async (ids) => {
    const previous = get().leads;
    set({ leads: previous.filter((l) => !ids.includes(l.id)) });
    try {
      await bulkDeleteLeads(ids);
      return true;
    } catch (err) {
      set({ leads: previous });
      throw err;
    }
  },

  toggleLeadPin: async (id) => {
    const stringId = String(id);
    const lead = get().leads.find((l) => String(l.id) === stringId);
    if (!lead) return null;
    const previousPinned = lead.isPinned;
    const pinned = !previousPinned;
    set((s) => ({ leads: s.leads.map((l) => (String(l.id) === stringId ? { ...l, isPinned: pinned } : l)) }));
    try {
      await setLeadPinned(id, pinned);
      return pinned;
    } catch (err) {
      // Restore the exact previous pinned value rather than toggling the
      // current one, so concurrent pin changes cannot produce incorrect state.
      set((s) => ({ leads: s.leads.map((l) => (String(l.id) === stringId ? { ...l, isPinned: previousPinned } : l)) }));
      throw err;
    }
  },

  /** Leads to Lost (not deleted); the server moves or opens their deals, so both re-read. */
  markLeadsLost: async (ids, lostReasonId) => {
    // Optimistically update local leads
    set((s) => ({
      leads: (s.leads || []).map((lead) => {
        if (ids.includes(lead.id)) {
          return { ...lead, status: 'Lost', lostReasonId: lostReasonId || lead.lostReasonId };
        }
        return lead;
      }),
    }));
    try {
      const result = await markLeadsLostRequest(ids, lostReasonId);
      await Promise.all([get().refresh('leads'), get().refresh('deals')]);
      window.dispatchEvent(new Event('crm:data-updated'));
      return result;
    } catch (err) {
      await get().refresh('leads');
      throw err;
    }
  },

  /** Reopen a lost lead back to In Progress; its deals follow, so both re-read. */
  reopenLead: async (id) => {
    const result = await reopenLeadRequest(id);
    await Promise.all([get().refresh('leads'), get().refresh('deals')]);
    window.dispatchEvent(new Event('crm:data-updated'));
    return result;
  },

  /** The server creates the party and/or deal, so both collections re-read. */
  convertLead: async (id, payload) => {
    const result = await convertLeadRequest(id, payload);
    await Promise.all([get().refresh('leads'), get().refresh('deals')]);
    return result;
  },

  // ── tasks ─────────────────────────────────────────────────────────────────

  createTask: async (task) => {
    const saved = await get().createRecord('tasks', task);
    if (saved?.id && !canSeeAllCrmTasks()) {
      const uid = useAppStore.getState().currentUser?.id;
      if (!uid || String(saved.assigneeId) !== String(uid)) {
        set((s) => ({ tasks: (s.tasks || []).filter((t) => t.id !== saved.id) }));
      }
    }
    return saved;
  },
  updateTask: async (id, updates) => {
    const saved = await get().updateRecord('tasks', id, updates);
    if (saved?.id && !canSeeAllCrmTasks()) {
      const uid = useAppStore.getState().currentUser?.id;
      if (!uid || String(saved.assigneeId) !== String(uid)) {
        set((s) => ({ tasks: (s.tasks || []).filter((t) => String(t.id) !== String(id)) }));
      }
    }
    return saved;
  },
  deleteTask: (id) => get().deleteRecord('tasks', id),

  completeTask: async (id, payload = {}) => {
    const saved = await completeTaskRequest(id, payload);
    if (saved?.id) {
      set((s) => ({ tasks: s.tasks.map((t) => (t.id === id ? saved : t)) }));
    } else {
      await get().refresh('tasks');
    }
    return saved;
  },

  // ── deals ─────────────────────────────────────────────────────────────────

  createDeal: (deal) => get().createRecord('deals', deal),
  updateDeal: (id, updates) => get().updateRecord('deals', id, updates),
  deleteDeal: (id) => get().deleteRecord('deals', id),

  /** Reset on sign-out so the next user never sees the previous one's rows. */
  clear: () => set({
    ...EMPTY,
    roster: {},
    teamMembers: [],
    leadStats: null,
    status: { loading: false, loaded: false, error: null, lastSyncAt: null },
  }),
}));

// ── derived views the pages used to import as fixed arrays ──────────────────
//
// These are plain functions over a snapshot, called inside `useMemo`. As store
// selectors they would allocate a new array on every render and React would
// never see the state settle.

/** Tabs above the lead list: every active stage, with its live count. */
export function leadTabsFrom(leads = [], stages = []) {
  const active = stages.filter((stage) => stage.isActive !== false && stage.status !== 'Inactive');
  return [
    { key: 'All Leads', label: 'All Leads', count: leads.length },
    ...active.map((stage) => ({
      key: stage.name,
      label: stage.name,
      count: leads.filter((l) => l.stageId === stage.id || l.status === stage.name).length,
    })),
  ];
}

export function statusFacetsFrom(leads = []) {
  return countBy(leads, (l) => l.status);
}

export function sourceFacetsFrom(leads = [], sources = []) {
  const byId = new Map(sources.map((s) => [s.id, s.name]));
  const facets = countBy(leads, (l) => l.source || byId.get(l.sourceId));
  const seen = new Set(facets.map((f) => String(f.value ?? f.label ?? '').trim().toLowerCase()));
  for (const s of sources) {
    const name = String(s?.name || '').trim();
    if (name && !seen.has(name.toLowerCase())) {
      seen.add(name.toLowerCase());
      facets.push({ label: name, count: 0 });
    }
  }
  return facets;
}

// Hydrated the first time a screen reads it, not at boot — services/lazyModules.
export const useCrmStore = lazyStore(useCrmStoreBase, "crm");
export default useCrmStore;
