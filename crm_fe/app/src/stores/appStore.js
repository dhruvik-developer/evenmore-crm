import { create } from "zustand";
import { lazyStoreForKeys } from "../services/lazyModules";
import { hrmsSync } from "../services/hrmsSync";
import * as hrmsApi from "../services/hrmsSync";
import { hasPlanFeature } from "../utils/navAccess";

/** Local placeholder id for an optimistic row, replaced by the server's. */
function tempId(prefix) {
  return `${prefix}-local-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
}
const THEME_KEY = "evenmore_theme";
const VALID_THEMES = new Set(["light", "dark", "midnight", "emerald"]);

function applyThemeAttributes(theme) {
  const safeTheme = VALID_THEMES.has(theme) ? theme : "light";
  document.documentElement.setAttribute("data-theme", safeTheme);
  if (safeTheme !== "light") {
    document.documentElement.classList.add("dark");
  } else {
    document.documentElement.classList.remove("dark");
  }
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute("content", safeTheme === "light" ? "#10284d" : "#0f172a");
  }
}

function loadTheme() {
  let theme = "light";
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved && VALID_THEMES.has(saved)) {
      theme = saved;
    } else {
      localStorage.setItem(THEME_KEY, "light");
    }
  } catch {}
  applyThemeAttributes(theme);
  return theme;
}

/**
 * Per-collection pull generation. A list read that was already in flight when
 * a create/delete landed answers with the rows from *before* the write; on a
 * slow server it arrived after the write and wiped the new employee from the
 * directory. Only the newest pull may replace the rows, and every write
 * retires the pulls issued before it.
 */
const pullGeneration = {};
const nextPull = (key) => (pullGeneration[key] = (pullGeneration[key] || 0) + 1);

const useAppStoreBase = create((set) => ({
  // Theme state
  theme: loadTheme(),
  setTheme: (theme) => {
    const safeTheme = VALID_THEMES.has(theme) ? theme : "light";
    try {
      localStorage.setItem(THEME_KEY, safeTheme);
      applyThemeAttributes(safeTheme);
      if (typeof BroadcastChannel !== 'undefined') {
        new BroadcastChannel('evenmore_theme').postMessage({ theme: safeTheme });
      }
    } catch {}
    set({ theme: safeTheme });
  },
  toggleTheme: () => {
    set((s) => {
      const next = s.theme === "light" ? "dark" : "light";
      try {
        localStorage.setItem(THEME_KEY, next);
        applyThemeAttributes(next);
        if (typeof BroadcastChannel !== 'undefined') {
          new BroadcastChannel('evenmore_theme').postMessage({ theme: next });
        }
      } catch {}
      return { theme: next };
    });
  },

  // Layout & Global App State
  // Filled by SessionGate from /auth/me/ — null until the server answers, so
  // nothing on screen can claim to be a user who is not signed in.
  currentUser: null,
  setCurrentUser: (currentUser) => set({ currentUser }),

  // The permission codes the token carries (api.md §2). Screens gate on these
  // rather than on a role label.
  permissions: [],
  setPermissions: (permissions) => set({ permissions: permissions || [] }),
  // Active tenant subscription plan features ({ [featureKey]: boolean }).
  planFeatures: null,
  setPlanFeatures: (planFeatures) => set({ planFeatures: planFeatures || null }),
  // Active tenant subscription status, remaining days, extra time, and pending renewal.
  tenantSubscription: null,
  setTenantSubscription: (tenantSubscription) => set({ tenantSubscription: tenantSubscription || null }),
  // Integration provider keys subscribed for the active tenant (["*"] for all, or []).
  allowedIntegrations: null,
  setAllowedIntegrations: (allowedIntegrations) =>
    set({ allowedIntegrations: allowedIntegrations ?? null }),
  hasPermission: (code) => {
    if (!code) return true;
    const state = useAppStore.getState();
    const user = state.currentUser;
    if (user?.isSuperuser) return true;
    const isPlanExpired = Boolean(state.tenantSubscription?.isExpired);
    if (isPlanExpired && !/^(view_|read_|export_|download_|print_)/.test(String(code))) {
      return false;
    }
    if (user?.isAdmin) return true;
    const granted = state.permissions || [];
    return granted.includes(code);
  },
  globalSearch: "",
  setGlobalSearch: (globalSearch) => set({ globalSearch }),
  commandPaletteOpen: false,
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
  sidebarWidth: 280,
  setSidebarWidth: (sidebarWidth) => set({ sidebarWidth }),
  // Off-canvas navigation drawer below the `lg` breakpoint.
  mobileSidebarOpen: false,
  setMobileSidebarOpen: (mobileSidebarOpen) => set({ mobileSidebarOpen }),
  toggleMobileSidebar: () => set((s) => ({ mobileSidebarOpen: !s.mobileSidebarOpen })),

  // ── HRMS data ─────────────────────────────────────────────────────────────
  //
  // Filled by `hydrateHrms()` from the API. Every mutator writes through to the
  // server and keeps its optimistic row only until the answer comes back; a
  // rejection rolls it back, so nothing on screen is a change that was refused.
  employees: [],
  leaves: [],
  attendance: [],
  candidates: [],
  encashments: [],
  compOffCredits: [],
  sandwichRuleEnabled: true,
  maxCarryForwardDays: 12,
  carriedForwardLeaves: {},
  hrmsStatus: { loading: false, loaded: false, error: null },

  toast: null,
  showBanner: true,
  setBanner: (showBanner) => set({ showBanner }),

  /** Load the HRMS collections the shared screens read. */
  hydrateHrms: async ({ force = false } = {}) => {
    const state = useAppStore.getState();
    if (!hrmsApi.isBackendEnabled()) {
      set({
        employees: [], leaves: [], attendance: [], candidates: [],
        encashments: [], compOffCredits: [], carriedForwardLeaves: {},
        hrmsStatus: { loading: false, loaded: false, error: null },
      });
      return null;
    }
    if (state.hrmsStatus.loading) return null;
    if (state.hrmsStatus.loaded && !force) return null;

    set((s) => ({ hrmsStatus: { ...s.hrmsStatus, loading: true, error: null } }));
    try {
      // Only what this user may read (the server's permission_map): anything
      // else comes back 403. Leave rows are scoped to the caller on the server,
      // so a self-service employee still gets their own.
      const granted = state.permissions || [];
      const planFeatures = state.planFeatures;
      const holds = (codes) => codes.some((code) => granted.includes(code));
      const staff = holds(["view_staff"]);
      const attendanceEnabled = hasPlanFeature("hrms_attendance", planFeatures);
      const leaveEnabled = hasPlanFeature("hrms_leave", planFeatures);
      const leave = leaveEnabled && holds(["apply_leave", "approve_leave"]);
      const keys = [
        staff && "employees",
        staff && "candidates",
        attendanceEnabled && holds(["view_team_attendance"]) && "attendance",
        leave && "leaves",
        leave && "leaveEncashments",
        leave && "compOffs",
      ].filter(Boolean);
      const employeesPull = nextPull("employees");
      const [core, balances, settings] = await Promise.all([
        keys.length ? hrmsSync.pullMany(keys) : {},
        leave ? hrmsApi.pullLeaveBalances() : null,
        staff ? hrmsApi.pullHrmsSettings() : null,
      ]);
      set((s) => ({
        employees: (employeesPull === pullGeneration.employees ? core.employees : null) ?? s.employees,
        leaves: core.leaves ?? s.leaves,
        attendance: core.attendance ?? s.attendance,
        candidates: core.candidates ?? s.candidates,
        encashments: core.leaveEncashments ?? s.encashments,
        compOffCredits: core.compOffs ?? s.compOffCredits,
        carriedForwardLeaves: balances?.carriedForward || s.carriedForwardLeaves,
        sandwichRuleEnabled: settings?.sandwichRuleEnabled ?? s.sandwichRuleEnabled,
        maxCarryForwardDays: settings?.maxCarryForwardDays ?? s.maxCarryForwardDays,
        hrmsStatus: { loading: false, loaded: true, error: null },
      }));
      return true;
    } catch (err) {
      set((s) => ({
        hrmsStatus: { ...s.hrmsStatus, loading: false, error: hrmsApi.describeError(err) },
      }));
      return null;
    }
  },

  clearHrms: () => set({
    employees: [], leaves: [], attendance: [], candidates: [],
    encashments: [], compOffCredits: [], carriedForwardLeaves: {},
    hrmsStatus: { loading: false, loaded: false, error: null },
  }),

  refreshHrms: async (key, stateKey) => {
    const generation = nextPull(key);
    const rows = await hrmsSync.pull(key);
    if (rows && generation === pullGeneration[key]) set({ [stateKey || key]: rows });
    return rows;
  },

  // ── employees ─────────────────────────────────────────────────────────────

  addEmployee: (employee) => {
    nextPull("employees");
    const optimistic = { ...employee, id: employee.id || tempId("emp"), _pending: true };
    set((s) => ({ employees: [optimistic, ...s.employees] }));
    return hrmsSync.create("employees", employee)
      .then((saved) => {
        set((s) => ({
          employees: saved
            ? s.employees.map((e) => (e.id === optimistic.id ? saved : e))
            : s.employees.filter((e) => e.id !== optimistic.id),
        }));
        return saved;
      })
      .catch((err) => {
        set((s) => ({ employees: s.employees.filter((e) => e.id !== optimistic.id) }));
        useAppStore.getState().showToast(`Employee not saved — ${hrmsApi.describeError(err)}`);
        throw err;
      });
  },

  deleteEmployee: (id) => {
    nextPull("employees");
    const previous = useAppStore.getState().employees;
    set({ employees: previous.filter((x) => x.id !== id) });
    return hrmsSync.remove("employees", id).then(() => true).catch((err) => {
      set({ employees: previous });
      useAppStore.getState().showToast(`Employee not deleted — ${hrmsApi.describeError(err)}`);
      return false;
    });
  },

  updateEmployee: (id, updates) => {
    const previous = useAppStore.getState().employees;
    set({ employees: previous.map((x) => (x.id === id || x.name === id ? { ...x, ...updates } : x)) });
    const target = previous.find((x) => x.id === id || x.name === id);
    if (!target?.id) return Promise.resolve(null);
    return hrmsSync.update("employees", target.id, updates)
      .then((saved) => {
        if (saved) set((s) => ({ employees: s.employees.map((x) => (x.id === saved.id ? saved : x)) }));
        return saved;
      })
      .catch((err) => {
        set({ employees: previous });
        useAppStore.getState().showToast(`Change not saved — ${hrmsApi.describeError(err)}`);
      });
  },

  updateEmployeeStatus: (idOrName, status) =>
    useAppStore.getState().updateEmployee(idOrName, { status }),

  // ── leave ─────────────────────────────────────────────────────────────────

  addLeave: (leave) => {
    const optimistic = { ...leave, id: leave.id || tempId("lv"), _pending: true };
    set((s) => ({ leaves: [optimistic, ...s.leaves] }));
    return hrmsSync.create("leaves", leave)
      .then((saved) => {
        set((s) => ({
          leaves: saved
            ? s.leaves.map((l) => (l.id === optimistic.id ? saved : l))
            : s.leaves.filter((l) => l.id !== optimistic.id),
        }));
        return saved;
      })
      .catch((err) => {
        set((s) => ({ leaves: s.leaves.filter((l) => l.id !== optimistic.id) }));
        useAppStore.getState().showToast(`Leave not submitted — ${hrmsApi.describeError(err)}`);
        throw err;
      });
  },

  updateLeaveStatus: (id, status, extra = {}) => {
    const previous = useAppStore.getState().leaves;
    set({ leaves: previous.map((x) => (x.id === id ? { ...x, status, ...extra } : x)) });

    // Use dedicated approval/rejection endpoints if applicable to trigger multi-tier workflow & balance deduction
    let promise;
    if (status === "Approved") {
      promise = hrmsSync.act("leaves", id, "approve", { remark: extra.remark || extra.delegate || "" })
        .catch((err) => {
          if (err?.status === 404 || err?.status === 405) {
            return hrmsSync.update("leaves", id, { status, ...extra });
          }
          throw err;
        });
    } else if (status === "Rejected") {
      promise = hrmsSync.act("leaves", id, "reject", { remark: extra.remark || extra.rejectReason || "" })
        .catch((err) => {
          if (err?.status === 404 || err?.status === 405) {
            return hrmsSync.update("leaves", id, { status, ...extra });
          }
          throw err;
        });
    } else {
      promise = hrmsSync.update("leaves", id, { status, ...extra });
    }

    return promise
      .then((saved) => {
        const finalStatus = saved?.status || status;
        if (saved) set((s) => ({ leaves: s.leaves.map((l) => (l.id === id ? { ...l, ...saved, status: finalStatus } : l)) }));
        return saved;
      })
      .catch((err) => {
        const errMsg = hrmsApi.describeError(err);
        if (errMsg && (errMsg.toLowerCase().includes("already approved") || errMsg.toLowerCase().includes("already done"))) {
          // If already approved on the backend, update status to Approved and re-sync leaves
          set((s) => ({
            leaves: s.leaves.map((l) => (l.id === id ? { ...l, status: "Approved" } : l)),
          }));
          hrmsSync.pull("leaves").then((fresh) => {
            if (fresh) set({ leaves: fresh });
          }).catch(() => {});
          useAppStore.getState().showToast("Leave is already approved.");
          return;
        }
        set({ leaves: previous });
        useAppStore.getState().showToast(errMsg || "Leave could not be updated.");
        throw err;
      });
  },

  approveLeave: (id, delegate) => {
    const employees = useAppStore.getState().employees || [];
    let delegateId = undefined;
    let delegateName = delegate;
    if (typeof delegate === "string") {
      const emp = employees.find(
        (e) => String(e.id) === delegate || String(e.name).toLowerCase() === delegate.toLowerCase()
      );
      if (emp) {
        delegateId = emp.id;
        delegateName = emp.name;
      }
    } else if (delegate && typeof delegate === "object") {
      delegateId = delegate.id;
      delegateName = delegate.name;
    }
    return useAppStore.getState().updateLeaveStatus(id, "Approved", {
      delegate: delegateName,
      delegateId,
      approved: true,
    });
  },

  rejectLeave: (id, reason = "") =>
    useAppStore.getState().updateLeaveStatus(id, "Rejected", {
      rejectReason: reason,
      remark: reason,
      approved: false,
    }),

  // ── attendance ────────────────────────────────────────────────────────────

  addAttendance: (record) => {
    const optimistic = { ...record, id: record.id || tempId("att"), _pending: true };
    set((s) => ({ attendance: [optimistic, ...s.attendance] }));
    return hrmsSync.create("attendance", record)
      .then((saved) => {
        set((s) => ({
          attendance: saved
            ? s.attendance.map((a) => (a.id === optimistic.id ? saved : a))
            : s.attendance.filter((a) => a.id !== optimistic.id),
        }));
        return saved;
      })
      .catch((err) => {
        set((s) => ({ attendance: s.attendance.filter((a) => a.id !== optimistic.id) }));
        useAppStore.getState().showToast(`Attendance not saved — ${hrmsApi.describeError(err)}`);
      });
  },

  // ── recruitment ───────────────────────────────────────────────────────────

  moveCandidate: (id, stage) => {
    const previous = useAppStore.getState().candidates;
    set({ candidates: previous.map((c) => (c.id === id ? { ...c, stage } : c)) });
    return hrmsSync.update("candidates", id, { stage }).catch((err) => {
      set({ candidates: previous });
      useAppStore.getState().showToast(`Candidate not moved — ${hrmsApi.describeError(err)}`);
    });
  },

  // ── leave encashment ──────────────────────────────────────────────────────

  requestEncashment: (request) => {
    const optimistic = { ...request, id: tempId("enc"), status: "Pending", _pending: true };
    set((s) => ({ encashments: [optimistic, ...s.encashments] }));
    return hrmsSync.create("leaveEncashments", request)
      .then((saved) => {
        set((s) => ({
          encashments: saved
            ? s.encashments.map((e) => (e.id === optimistic.id ? saved : e))
            : s.encashments.filter((e) => e.id !== optimistic.id),
        }));
        return saved;
      })
      .catch((err) => {
        set((s) => ({ encashments: s.encashments.filter((e) => e.id !== optimistic.id) }));
        useAppStore.getState().showToast(`Request not sent — ${hrmsApi.describeError(err)}`);
      });
  },

  setEncashmentStatus: (id, status, extra = {}) => {
    const previous = useAppStore.getState().encashments;
    set({ encashments: previous.map((e) => (e.id === id ? { ...e, status, ...extra } : e)) });
    return hrmsSync.update("leaveEncashments", id, { status, ...extra }).catch((err) => {
      set({ encashments: previous });
      useAppStore.getState().showToast(`Not updated — ${hrmsApi.describeError(err)}`);
    });
  },

  approveEncashment: (id) => useAppStore.getState().setEncashmentStatus(id, "Approved"),
  rejectEncashment: (id, reason = "") =>
    useAppStore.getState().setEncashmentStatus(id, "Rejected", { rejectReason: reason }),

  // ── comp-off ──────────────────────────────────────────────────────────────

  requestCompOff: (claim) => {
    const optimistic = { ...claim, id: tempId("cmp"), status: "Pending", used: false, _pending: true };
    set((s) => ({ compOffCredits: [optimistic, ...s.compOffCredits] }));
    return hrmsSync.create("compOffs", claim)
      .then((saved) => {
        set((s) => ({
          compOffCredits: saved
            ? s.compOffCredits.map((c) => (c.id === optimistic.id ? saved : c))
            : s.compOffCredits.filter((c) => c.id !== optimistic.id),
        }));
        return saved;
      })
      .catch((err) => {
        set((s) => ({ compOffCredits: s.compOffCredits.filter((c) => c.id !== optimistic.id) }));
        useAppStore.getState().showToast(`Claim not sent — ${hrmsApi.describeError(err)}`);
      });
  },

  setCompOffStatus: (id, status, extra = {}) => {
    const previous = useAppStore.getState().compOffCredits;
    set({ compOffCredits: previous.map((c) => (c.id === id ? { ...c, status, ...extra } : c)) });
    return hrmsSync.update("compOffs", id, { status, ...extra }).catch((err) => {
      set({ compOffCredits: previous });
      useAppStore.getState().showToast(`Not updated — ${hrmsApi.describeError(err)}`);
    });
  },

  approveCompOff: (id) => useAppStore.getState().setCompOffStatus(id, "Approved"),
  rejectCompOff: (id, reason = "") =>
    useAppStore.getState().setCompOffStatus(id, "Rejected", { rejectReason: reason }),

  // ── leave policy ──────────────────────────────────────────────────────────
  //
  // Tenant settings, so they live in `/hrms/settings/`; the carry-forward run
  // itself is the server's, because it rewrites every employee's balance.

  toggleSandwichRule: (val) => {
    const previous = useAppStore.getState().sandwichRuleEnabled;
    const sandwichRuleEnabled = typeof val === "boolean" ? val : !previous;
    set({ sandwichRuleEnabled });
    hrmsApi.pushHrmsSettings({
      sandwichRuleEnabled,
      maxCarryForwardDays: useAppStore.getState().maxCarryForwardDays,
    }).catch((err) => {
      set({ sandwichRuleEnabled: previous });
      useAppStore.getState().showToast(`Setting not saved — ${hrmsApi.describeError(err)}`);
    });
  },

  setMaxCarryForwardDays: (days) => {
    const previous = useAppStore.getState().maxCarryForwardDays;
    const maxCarryForwardDays = Number(days) || previous;
    set({ maxCarryForwardDays });
    hrmsApi.pushHrmsSettings({
      sandwichRuleEnabled: useAppStore.getState().sandwichRuleEnabled,
      maxCarryForwardDays,
    }).catch((err) => {
      set({ maxCarryForwardDays: previous });
      useAppStore.getState().showToast(`Setting not saved — ${hrmsApi.describeError(err)}`);
    });
  },

  executeCarryForwardRollover: async () => {
    const balances = await hrmsApi.pullLeaveBalances({ recalculate: true });
    if (balances?.carriedForward) set({ carriedForwardLeaves: balances.carriedForward });
    return balances;
  },

  // `type` ('error' | 'success' | 'info' | 'warning') is optional; without it
  // the toast reads its tone from the message (see components/ui/Toast).
  showToast: (msg, opts = {}) => {
    const text = typeof msg === 'object' && msg !== null ? (msg.msg || msg.message || '') : String(msg ?? '');
    const type = opts?.type || (typeof msg === 'object' && msg !== null ? msg.type : null) || null;
    set({ toast: { id: Date.now().toString(), msg: text, type } });
  },
  setToast: (msg, opts = {}) => {
    const text = typeof msg === 'object' && msg !== null ? (msg.msg || msg.message || '') : String(msg ?? '');
    const type = opts?.type || (typeof msg === 'object' && msg !== null ? msg.type : null) || null;
    set({ toast: { id: Date.now().toString(), msg: text, type } });
  },
  clearToast: () => set({ toast: null }),
}));

/**
 * The HRMS slice of this store — everything `hydrateHrms()` fills, plus the
 * actions that write to it.
 *
 * `appStore` is read by every screen for the theme, the toast and the sidebar,
 * so it cannot pull the HRMS collections just because it was touched. These
 * keys are what marks a read as an HRMS read; see `services/lazyModules`.
 */
const HRMS_KEYS = [
  "employees", "leaves", "attendance", "candidates", "encashments",
  "compOffCredits", "carriedForwardLeaves", "sandwichRuleEnabled",
  "maxCarryForwardDays", "hrmsStatus",
  "hydrateHrms", "refreshHrms", "addEmployee", "deleteEmployee", "updateEmployee",
  "updateEmployeeStatus", "addLeave", "updateLeaveStatus", "approveLeave",
  "rejectLeave", "addAttendance", "moveCandidate", "requestEncashment",
  "setEncashmentStatus", "approveEncashment", "rejectEncashment",
  "requestCompOff", "setCompOffStatus", "approveCompOff", "rejectCompOff",
  "toggleSandwichRule", "setMaxCarryForwardDays", "executeCarryForwardRollover",
];

// Reading any of those is what loads HRMS; reading the theme is not.
export const useAppStore = lazyStoreForKeys(
  useAppStoreBase,
  "hrms",
  HRMS_KEYS,
  () => useAppStoreBase.getState().hydrateHrms?.(),
);

hrmsApi.registerEntityGetters({
  getEmployees: () => useAppStoreBase.getState().employees,
});

// ── Cross-tab theme sync (P3) ──
// When another tab changes the theme, this tab applies it too so all open
// windows stay in sync without a reload.
if (typeof BroadcastChannel !== 'undefined') {
  try {
    const themeChannel = new BroadcastChannel('evenmore_theme');
    themeChannel.onmessage = (event) => {
      const { theme } = event.data || {};
      if (theme && VALID_THEMES.has(theme) && theme !== useAppStoreBase.getState().theme) {
        applyThemeAttributes(theme);
        useAppStoreBase.setState({ theme });
      }
    };
  } catch {}
}
