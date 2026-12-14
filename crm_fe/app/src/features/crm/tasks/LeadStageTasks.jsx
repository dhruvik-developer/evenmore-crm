import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSearchParams } from "react-router-dom";
import {
  ChevronDown,
  ChevronRight,
  Plus,
  CheckCircle2,
  ListChecks,
  Layers,
} from "lucide-react";
import InfoBanner from "../common/InfoBanner";
import PageHeader from "../../../components/ui/PageHeader";
import StageTasksGuideModal from "./StageTasksGuideModal";
import AddStageTaskModal from "./AddStageTaskModal";
import LeadStagesManager from "../setup/LeadStagesManager";
import { useAppStore } from "../../../stores/appStore";
import { canOpenPath } from "../../../utils/navAccess";
import { useCrmStore } from "../../../stores/crmStore";
import { syncCollection } from "../../../services/crmCollections";
import { useAdminRoleNames, roleOptionNames } from "../common/useAdminRoles";

const STAGE_THEMES = [
  {
    headerBg: "bg-[#eff6ff] border-[#dbeafe] dark:bg-blue-900/20 dark:border-blue-500/30",
    badgeBg: "bg-blue-600 text-white dark:bg-blue-500",
    ribbonBg: "bg-[#2563eb] text-white shadow-xs dark:bg-blue-600",
    badgeNumber: 1,
  },
  {
    headerBg: "bg-[#f0fdf4] border-[#bbf7d0] dark:emerald-900/20 dark:border-emerald-500/30",
    badgeBg: "bg-emerald-600 text-white dark:bg-emerald-500",
    ribbonBg: "bg-[#ccfbf1] text-[#0f766e] dark:bg-emerald-600 dark:text-white",
    badgeNumber: 2,
  },
  {
    headerBg: "bg-[#fefce8] border-[#fef08a] dark:bg-amber-900/20 dark:border-amber-500/30",
    badgeBg: "bg-amber-500 text-white dark:bg-amber-500",
    ribbonBg: "bg-[#fef9c3] text-[#a16207] dark:bg-amber-600 dark:text-white",
    badgeNumber: 3,
  },
  {
    headerBg: "bg-[#faf5ff] border-[#f3e8ff] dark:bg-purple-900/20 dark:border-purple-500/30",
    badgeBg: "bg-purple-600 text-white dark:bg-purple-500",
    ribbonBg: "bg-[#f3e8ff] text-[#7e22ce] dark:bg-purple-600 dark:text-white",
    badgeNumber: 4,
  },
  {
    headerBg: "bg-[#eef2ff] border-[#e0e7ff] dark:bg-indigo-900/20 dark:border-indigo-500/30",
    badgeBg: "bg-indigo-600 text-white dark:bg-indigo-500",
    ribbonBg: "bg-[#e0e7ff] text-[#4338ca] dark:bg-indigo-600 dark:text-white",
    badgeNumber: 5,
  },
  {
    headerBg: "bg-[#eff6ff] border-[#dbeafe] dark:bg-sky-900/20 dark:border-sky-500/30",
    badgeBg: "bg-sky-600 text-white dark:bg-sky-500",
    ribbonBg: "bg-[#dbeafe] text-[#1d4ed8] dark:bg-sky-600 dark:text-white",
    badgeNumber: 6,
  },
  {
    headerBg: "bg-[#f0fdf4] border-[#dcfce7] dark:bg-teal-900/20 dark:border-teal-500/30",
    badgeBg: "bg-teal-600 text-white dark:bg-teal-500",
    ribbonBg: "bg-[#dcfce7] text-[#15803d] dark:bg-teal-600 dark:text-white",
    badgeNumber: 7,
  },
  {
    headerBg: "bg-[#fff1f2] border-[#ffe4e6] dark:bg-rose-900/20 dark:border-rose-500/30",
    badgeBg: "bg-rose-500 text-white dark:bg-rose-500",
    ribbonBg: "bg-[#ffe4e6] text-[#be123c] dark:bg-rose-600 dark:text-white",
    badgeNumber: 8,
  },
];

const TASK_ROLE_MAP = {
  "Call": "Tele Caller Executive",
  "Call customer": "Tele Caller Executive",
  "Send email": "Sales Support Executive",
  "Send quotation": "BDE",
  "Schedule demo": "Area Sales Manager",
  "Client meeting": "Sales Support Executive",
  "Negotiate pricing": "BDE",
};

/**
 * A master task the Task Name pickers may offer: active, named, and saved on the
 * server (an unsaved row has no id a stage task could link to).
 */
function isEligibleMaster(master) {
  return Boolean(
    master &&
      !master._pending &&
      master.status !== 'Inactive' &&
      master.isActive !== false &&
      (master.name || master.title)
  );
}

/**
 * The Task Name options: the master task library by id. `current` is the row's
 * own task when it is no longer offered (retired master, or an old row saved by
 * name only), so the select still shows what the row holds.
 */
function TaskNameOptions({ options, status, current, emptyLabel = 'No active master tasks' }) {
  const showCurrent = current && !options.some((m) => String(m.id) === current.value);
  let placeholder = 'Select Task Name';
  if (!options.length) {
    if (status === 'loading') placeholder = 'Loading tasks...';
    else if (status === 'error') placeholder = 'Could not load tasks';
    else placeholder = emptyLabel;
  }
  return (
    <>
      {showCurrent ? (
        <option value={current.value} disabled>
          {current.label}
        </option>
      ) : (
        <option value="" disabled>
          {placeholder}
        </option>
      )}
      {options.map((master) => (
        <option key={master.id} value={String(master.id)}>
          {master.name || master.title}
        </option>
      ))}
    </>
  );
}

/**
 * The screen renders a stage with its tasks nested. The API keeps them apart
 * (`/crm/stages/` and `/crm/stage-tasks/`), so they are joined here.
 */
function stagesWithTasks(stages, stageTasks) {
  return stages.map((stage) => ({
    ...stage,
    tasks: stageTasks
      .filter((task) => String(task.stageId) === String(stage.id))
      .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0)),
  }));
}

export default function LeadStageTasks({ leadForms = [] }) {
  const storeStages = useCrmStore((s) => s.stages);
  const storeStageTasks = useCrmStore((s) => s.stageTasks);
  const storeForms = useCrmStore((s) => s.forms);
  const availableForms = useMemo(() => {
    const list = (storeForms && storeForms.length > 0 ? storeForms : leadForms) || [];
    return list.filter((f) => f && f.isActive !== false && f.is_active !== false);
  }, [storeForms, leadForms]);
  const [stages, setStages] = useState([]);

  useEffect(() => {
    setStages(stagesWithTasks(storeStages, storeStageTasks));
  }, [storeStages, storeStageTasks]);
  const [openStages, setOpenStages] = useState([]);
  const [isTaskRolesOpen, setIsTaskRolesOpen] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [isGuideOpen, setIsGuideOpen] = useState(false);
  const [addTaskStageId, setAddTaskStageId] = useState(null);
  const permissions = useAppStore((s) => s.permissions);
  const currentUser = useAppStore((s) => s.currentUser);
  const planFeatures = useAppStore((s) => s.planFeatures);
  const theme = useAppStore((s) => s.theme) || "light";
  const canManageStages = canOpenPath("/crm/system-setup", permissions, currentUser, planFeatures);
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = canManageStages && searchParams.get("tab") === "stages" ? "stages" : "tasks";
  const setActiveTab = (tab) => {
    const next = new URLSearchParams(searchParams);
    if (tab === "stages") next.set("tab", "stages");
    else next.delete("tab");
    setSearchParams(next, { replace: true });
  };
  const [stageDrafts, setStageDrafts] = useState({});
  const [warning, setWarning] = useState('');
  const stageSectionRef = useRef(null);
  const masterTasks = useCrmStore((s) => s.masterTasks);

  // The library is re-read on open, so a master task created or re-activated
  // on the Tasks Master page since sign-in is offered here too.
  const [libraryStatus, setLibraryStatus] = useState('loading');
  function loadLibrary() {
    setLibraryStatus('loading');
    return useCrmStore.getState().refresh('masterTasks')
      .then((rows) => {
        const loaded = rows || useCrmStore.getState().masterTasks.length > 0;
        setLibraryStatus(loaded ? 'ready' : 'error');
      })
      .catch(() => setLibraryStatus('error'));
  }
  useEffect(() => {
    loadLibrary();
  }, []);

  const masterById = useMemo(
    () => new Map(masterTasks.map((m) => [String(m.id), m])),
    [masterTasks]
  );
  const masterOptions = useMemo(
    () =>
      masterTasks
        .filter(isEligibleMaster)
        .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0)),
    [masterTasks]
  );

  // Task Roles lists every task in the Lead Tasks Master library.
  const roleTasks = useMemo(
    () => masterTasks.filter((m) => !m._pending).sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0)),
    [masterTasks]
  );
  const roleNames = useAdminRoleNames();
  // Unsaved Task Roles edits, by master task id, until that row's Save.
  const [roleDrafts, setRoleDrafts] = useState({});

  /**
   * A master task picked by id: the stage task links to it and starts from its
   * role, department, priority, due days and form. `null` when the id is not in
   * the library.
   */
  function fieldsForMaster(masterId, fallbackRole) {
    const master = masterById.get(String(masterId));
    if (!master) return null;
    const name = master.name || master.title;
    return {
      name,
      masterTaskId: master.id,
      role: master.role || TASK_ROLE_MAP[name] || fallbackRole,
      department: master.department || undefined,
      priority: master.priority || undefined,
      dueIn: master.dueIn ?? undefined,
    };
  }

  /** A stage holds each master task once; `exceptTaskId` is the row being edited. */
  function stageHasMaster(stage, masterId, exceptTaskId) {
    return (stage?.tasks || []).some(
      (task) =>
        (exceptTaskId == null || String(task.id) !== String(exceptTaskId)) &&
        task.masterTaskId != null &&
        String(task.masterTaskId) === String(masterId)
    );
  }

  function showWarning(text) {
    setWarning(text);
    setTimeout(() => setWarning(''), 3000);
  }


  // An edit anywhere in the tree is written back as the flat task collection
  // the API stores, with each task carrying the stage it belongs to. Only on a
  // user edit: syncing from an effect on [stages, storeStageTasks] compared a
  // local copy one render behind the store and wrote again on every reply.
  function commitStages(update) {
    const next = typeof update === 'function' ? update(stages) : update;
    setStages(next);
    // A typed ORDER wins; rows without one take their list position.
    const flat = next.flatMap((stage) =>
      (stage.tasks || []).map((task, index) => ({
        ...task,
        stageId: stage.id,
        order: task.order !== '' && Number.isFinite(Number(task.order)) && Number(task.order) > 0 ? Number(task.order) : index + 1,
      }))
    );
    syncCollection('stageTasks', flat, storeStageTasks);
  }

  /**
   * The server keeps a master task's "used in stages" in step with the stage
   * tasks, so the library behind Task Roles is re-read after a task is put into
   * a stage or taken out of one. Not on every keystroke in the stage tables,
   * which would pull the library per character.
   */
  function refreshRoleTasks() {
    useCrmStore.getState().refresh('masterTasks').catch(() => {});
  }

  /** Re-read the configured stages and their tasks from the server. */
  function resetToDefaults() {
    const store = useCrmStore.getState();
    Promise.all([store.refresh('stages'), store.refresh('stageTasks')]).catch((err) => {
      console.warn('[CRM] could not reload stage tasks:', err?.message || err);
    });
  }

  const EMPTY_DRAFT = {
    masterTaskId: "",
    order: 0,
    required: true,
    autoCreate: true,
    repeats: "",
    dueIn: "",
    defaultTime: "",
    formId: "",
  };

  function getDraft(stageId) {
    return stageDrafts[stageId] || EMPTY_DRAFT;
  }

  function updateDraft(stageId, key, value) {
    setStageDrafts((prev) => ({
      ...prev,
      [stageId]: {
        ...getDraft(stageId),
        [key]: value,
      },
    }));
  }

  function addDraftTask(stageId) {
    const draft = getDraft(stageId);
    const linked = fieldsForMaster(draft.masterTaskId, "Tele Caller Executive");
    if (!linked) {
      showWarning("Select a task name first.");
      return;
    }
    const target = stages.find((stage) => String(stage.id) === String(stageId));
    if (stageHasMaster(target, linked.masterTaskId)) {
      showWarning(`${linked.name} is already in ${target.name}.`);
      return;
    }
    const master = masterById.get(String(linked.masterTaskId));
    commitStages((current) =>
      current.map((stage) => {
        if (String(stage.id) !== String(stageId)) return stage;
        return {
          ...stage,
          tasks: [
            ...stage.tasks,
            {
              id: Date.now(),
              description: master?.description || `${linked.name} task`,
              department: "Any",
              ...linked,
              order: Number(draft.order) || 0,
              required: draft.required ?? true,
              autoCreate: draft.autoCreate ?? true,
              repeats: draft.repeats === "" ? 14 : Number(draft.repeats) || 0,
              dueIn: draft.dueIn === "" ? linked.dueIn ?? 0 : Number(draft.dueIn) || 0,
              defaultTime: draft.defaultTime || null,
              formId: draft.formId || null,
            },
          ],
        };
      })
    );
    setStageDrafts((prev) => ({ ...prev, [stageId]: EMPTY_DRAFT }));
    refreshRoleTasks();
    triggerSaveToast();
  }

  /** Create from the "Add Task to Stage" modal; returns an error text or undefined. */
  function createFromModal(stageId, form) {
    const linked = fieldsForMaster(form.masterTaskId, form.role || "Tele Caller Executive");
    if (!linked) return "Select a task name first.";
    const target = stages.find((stage) => String(stage.id) === String(stageId));
    if (stageHasMaster(target, linked.masterTaskId)) return `${linked.name} is already in ${target.name}.`;
    commitStages((current) =>
      current.map((stage) =>
        String(stage.id) !== String(stageId)
          ? stage
          : {
              ...stage,
              tasks: [
                ...stage.tasks,
                {
                  id: Date.now(),
                  ...linked,
                  description: form.description || `${linked.name} task`,
                  role: form.role || linked.role,
                  department: form.department || "Any",
                  priority: form.priority || undefined,
                  order: stage.tasks.length + 1,
                  required: true,
                  autoCreate: true,
                  repeats: form.repeats === "" ? 14 : Number(form.repeats) || 0,
                  dueIn: form.dueIn === "" ? linked.dueIn ?? 0 : Number(form.dueIn) || 0,
                  // "Default Time": the time of day generated tasks are due.
                  defaultTime: form.time || null,
                  formId: form.formId || null,
                },
              ],
            }
      )
    );
    setAddTaskStageId(null);
    setOpenStages((cur) => (cur.includes(stageId) || cur.includes(target.id) ? cur : [...cur, target.id]));
    refreshRoleTasks();
    triggerSaveToast();
    return undefined;
  }

  function deleteTask(stageId, taskId) {
    commitStages((current) =>
      current.map((stage) =>
        String(stage.id) === String(stageId)
          ? {
              ...stage,
              tasks: stage.tasks.filter((task) => String(task.id) !== String(taskId)),
            }
          : stage
      )
    );
    refreshRoleTasks();
    triggerSaveToast();
  }

  /**
   * Task Roles rows are master tasks (`/crm/master-tasks/`), so a save rewrites
   * the library row -- the same one the Tasks Master page lists. The server
   * keeps each master's linked stage tasks in step, hence the re-read.
   */
  function saveMaster(masterId, patch) {
    return useCrmStore
      .getState()
      .updateRecord('masterTasks', masterId, patch)
      .then(() => useCrmStore.getState().refresh('stageTasks'))
      .catch((err) => {
        console.warn('[CRM] could not save master task:', err?.message || err);
        showWarning("Could not save the task. Please try again.");
        throw err;
      });
  }

  function updateRoleTask(taskId, patch) {
    setRoleDrafts((prev) => ({ ...prev, [taskId]: { ...prev[taskId], ...patch } }));
  }

  function saveRoleTask(taskId) {
    const patch = roleDrafts[taskId];
    const task = masterById.get(String(taskId));
    if (!patch || !task) {
      triggerSaveToast();
      return;
    }
    saveMaster(taskId, { ...task, ...patch })
      .then(() => {
        setRoleDrafts((prev) => {
          const next = { ...prev };
          delete next[taskId];
          return next;
        });
        triggerSaveToast();
      })
      .catch(() => {});
  }

  function updateTask(stageId, taskId, key, value) {
    updateTaskFields(stageId, taskId, { [key]: value });
  }

  /** Several fields in one save (two separate saves raced and reverted). */
  function updateTaskFields(stageId, taskId, patch) {
    commitStages((current) =>
      current.map((stage) =>
        String(stage.id) === String(stageId)
          ? {
              ...stage,
              tasks: stage.tasks.map((task) =>
                String(task.id) === String(taskId) ? { ...task, ...patch } : task
              ),
            }
          : stage
      )
    );
  }

  function toggleStage(stageId) {
    setOpenStages((current) =>
      current.includes(stageId)
        ? current.filter((id) => id !== stageId)
        : [...current, stageId]
    );
  }

  function triggerSaveToast() {
    setSaveSuccess(true);
    setTimeout(() => setSaveSuccess(false), 2500);
  }

  /** The stages a master task is already used in, for the Task Roles table. */
  const roleStageNames = useMemo(() => {
    const byId = new Map(stages.map((stage) => [String(stage.id), stage.name]));
    return (task) =>
      (task.stages || [])
        .map((id) => byId.get(String(id)) || String(id))
        .filter(Boolean)
        .join(', ');
  }, [stages]);

  return (
    <section className="w-full space-y-4">
      <PageHeader
        title="Lead Stage Tasks"
        subtitle={
          activeTab === "stages"
            ? "Manage lead stages for your business follow-up process."
            : "Assign and manage tasks for each lead stage. When a lead moves to a stage, selected tasks are created automatically."
        }
        breadcrumb={[{ label: 'Dashboard', path: '/crm/dashboard' }, { label: 'CRM', path: '/crm/dashboard' }, { label: 'Leads', path: '/crm/leads' }, { label: 'Lead Stage Tasks' }]}
        actions={
          activeTab === "tasks" ? (
            <>
              <button
                type="button"
                onClick={() => setIsGuideOpen(true)}
                className="btn-outline h-9 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-2"
                aria-label="How to create lead stage tasks"
              >
                <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-primary text-[11px] font-bold text-white">?</span>
                <span>How to create lead stage tasks?</span>
              </button>
              <button
                type="button"
                onClick={() => setAddTaskStageId((stages.find((st) => st.isActive !== false) || stages[0]).id)}
                disabled={stages.length === 0}
                title={stages.length === 0 ? "Create a lead stage first" : undefined}
                className="btn-primary h-9 disabled:opacity-50 disabled:cursor-not-allowed px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs cursor-pointer"
              >
                <Plus size={15} />
                Add Stage Task
              </button>
            </>
          ) : null
        }
      />

      {canManageStages && (
        <div className="inline-flex items-center gap-1 p-1 bg-card border border-border rounded-xl shadow-2xs" role="tablist" aria-label="Lead stage configuration tabs">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "tasks"}
            onClick={() => setActiveTab("tasks")}
            className={`inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
              activeTab === "tasks"
                ? "bg-primary text-white shadow-2xs"
                : "text-text-secondary hover:text-text hover:bg-soft"
            }`}
          >
            <ListChecks size={14} />
            <span>Stage Tasks</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "stages"}
            onClick={() => setActiveTab("stages")}
            className={`inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
              activeTab === "stages"
                ? "bg-primary text-white shadow-2xs"
                : "text-text-secondary hover:text-text hover:bg-soft"
            }`}
          >
            <Layers size={14} />
            <span>Lead Stages</span>
            <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${activeTab === "stages" ? "bg-white/20 text-white" : "bg-slate-100 text-slate-600"}`}>
              {stages.length}
            </span>
          </button>
        </div>
      )}

      {activeTab === "stages" ? (
        <LeadStagesManager />
      ) : (
        <>
      <InfoBanner
        storageKey="infoBannerLeadStageTasksV1"
        title="Why use Lead Stage Tasks?"
        text="These auto-create the right tasks when a lead enters a stage. You map tasks once, then every stage change creates follow-ups automatically."
      />

      <div className="bg-card rounded-xl border border-border shadow-xs mb-6 overflow-hidden">
        <div
          onClick={() => setIsTaskRolesOpen((prev) => !prev)}
          role="button"
          tabIndex={0}
          aria-expanded={isTaskRolesOpen}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setIsTaskRolesOpen((prev) => !prev);
            }
          }}
          className="flex items-center justify-between gap-3 lg:gap-0 p-4 sm:p-5 cursor-pointer hover:bg-slate-50/50 transition select-none"
        >
          <div className="flex items-start gap-3">
            <span className="text-slate-500 mt-0.5">
              {isTaskRolesOpen ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-slate-900">Task Roles</h3>
                <span className="text-xs font-medium text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full">
                  {roleTasks.length} {roleTasks.length === 1 ? 'Task' : 'Tasks'}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Every task in the Lead Tasks Master library, each done by one role. A task
                only enters a lead stage when you add it in that stage&apos;s table.
              </p>
            </div>
          </div>
        </div>

        {isTaskRolesOpen && (
          <div className="border-t border-slate-100 overflow-x-auto">
            <table className="w-full min-w-[640px] lg:min-w-0 text-left text-xs border-collapse">
              <thead>
                <tr className="bg-table-head border-b border-border text-[11px] font-semibold text-text-secondary uppercase tracking-wider whitespace-nowrap">
                  <th className="px-5 py-3">TASK</th>
                  <th className="px-4 py-3">ROLE</th>
                  <th className="px-4 py-3">DEPARTMENT</th>
                  <th className="px-4 py-3">Due in (days)</th>
                  <th className="px-4 py-3">USED IN STAGES</th>
                  <th className="px-5 py-3 text-center">ACTION</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {roleTasks.map((saved) => {
                  const task = { ...saved, ...roleDrafts[saved.id] };
                  return (
                  <tr key={task.id} className="hover:bg-slate-50/60 transition">
                    <td className="px-5 py-3.5">
                      {/* The task's name is its identity here, so it is shown as
                          plain text rather than a picker over the shared list. */}
                      <div className="w-full max-w-xs bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-xs font-bold text-slate-800 shadow-2xs truncate">
                        {task.name || task.title}
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <select
                        value={task.role}
                        onChange={(e) => updateRoleTask(task.id, { role: e.target.value })}
                        className="w-full max-w-xs bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-700 focus:outline-none focus:border-blue-500 shadow-2xs cursor-pointer"
                      >
                        {roleOptionNames(roleNames, task.role).map((r) => (
                          <option key={r} value={r}>{r}</option>
                        ))}
                      </select>
                    </td>
                    <td className="px-4 py-3.5">
                      <select
                        value={task.department || "Any"}
                        onChange={(e) => updateRoleTask(task.id, { department: e.target.value })}
                        className="w-full max-w-xs bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-700 focus:outline-none focus:border-blue-500 shadow-2xs cursor-pointer"
                      >
                        <option>Any</option>
                        <option>Sales</option>
                        <option>Support</option>
                      </select>
                    </td>
                    <td className="px-4 py-3.5">
                      <input
                        type="number"
                        min="0"
                        value={task.dueIn ?? 0}
                        onChange={(e) =>
                          updateRoleTask(task.id, { dueIn: Number(e.target.value) || 0 })
                        }
                        className="w-24 bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-700 focus:outline-none focus:border-blue-500 shadow-2xs"
                      />
                    </td>
                    <td className="px-4 py-3.5 text-slate-500">
                      {roleStageNames(task) || <span className="text-muted italic">Not added to a stage yet</span>}
                    </td>
                    <td className="px-5 py-3.5 text-center whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => saveRoleTask(task.id)}
                          className="btn-primary btn-sm"
                        >
                          Save
                        </button>
                      </div>
                    </td>
                  </tr>
                  );
                })}
                {roleTasks.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-5 py-8 text-center text-slate-500">
                      No tasks in Task Roles yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="mb-4 scroll-mt-4" ref={stageSectionRef}>
        <h3 className="text-sm font-bold text-slate-900">Lead Stage Tasks</h3>
        <p className="text-xs text-slate-500 mt-0.5 mb-3.5">
          Configure the tasks that are created when a lead enters each stage.
        </p>
        <div className="flex flex-wrap gap-1.5 p-1.5 bg-card-alt rounded-xl border border-border mb-4">
          {stages.map((stage, idx) => {
            const theme = STAGE_THEMES[idx % STAGE_THEMES.length] ?? STAGE_THEMES[0];
            const isOpen = openStages.includes(stage.id);
            return (
              <button
                key={stage.id}
                type="button"
                onClick={() => toggleStage(stage.id)}
                aria-pressed={isOpen}
                className={`flex items-center gap-1.5 h-8 px-3 rounded-lg text-xs font-semibold whitespace-nowrap transition cursor-pointer select-none ${
                  isOpen
                    ? `${theme.ribbonBg} ring-2 ring-white/10 shadow-xs`
                    : 'bg-card text-text-secondary border border-border hover:bg-soft'
                }`}
              >
                <span className={`w-4.5 h-4.5 rounded-full flex items-center justify-center text-[11px] shrink-0 font-bold ${isOpen ? 'bg-white/25 text-white' : 'bg-soft text-muted'}`}>
                  {idx + 1}
                </span>
                <span>{stage.name}</span>
              </button>
            );
          })}
        </div>

        <div className="space-y-3.5">
          {stages.map((stage, idx) => {
            const isOpen = openStages.includes(stage.id);
            const theme = STAGE_THEMES[idx] ?? STAGE_THEMES[0];
            const draft = getDraft(stage.id);

            return (
              <div
                key={stage.id}
                className="bg-card rounded-2xl border border-border shadow-xs overflow-hidden transition"
              >
                <div
                  onClick={() => toggleStage(stage.id)}
                  className={`flex items-center justify-between gap-2 lg:gap-0 px-4 sm:px-5 py-3 cursor-pointer transition select-none ${theme.headerBg}`}
                >
                  <div className="flex flex-wrap lg:flex-nowrap items-center gap-2.5 min-w-0 lg:min-w-auto">
                    <span className="text-muted">
                      {isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                    </span>
                    <span
                      className={`w-5 h-5 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${theme.badgeBg}`}
                    >
                      {idx + 1}
                    </span>
                    <span className="text-sm font-bold text-text">{stage.name}</span>
                    <span className="text-xs text-muted font-normal">
                      {stage.tasks.length} {stage.tasks.length === 1 ? 'Task' : 'Tasks'}
                    </span>
                  </div>

                </div>

                {isOpen && (
                  <div className="border-t border-slate-100 overflow-x-auto">
                    <table className="w-full min-w-[900px] lg:min-w-0 text-left text-xs border-collapse">
                      <thead>
                        <tr className="bg-white border-b border-slate-100 text-[11px] font-bold text-slate-800 uppercase tracking-wider">
                          <th className="px-3 py-3 w-64">TASK</th>
                          <th className="px-3 py-3">ROLE</th>
                          <th className="px-3 py-3 w-28">ORDER</th>
                          <th className="px-3 py-3 w-24 text-center">REQUIRED</th>
                          <th className="px-3 py-3 w-28 text-center">
                            <div>AUTO CREATE</div>
                            <div className="text-[11px] font-normal text-slate-400 normal-case tracking-normal mt-0.5">Auto-created when lead enters stage</div>
                          </th>
                          <th className="px-3 py-3 w-32">MAX REPEATS</th>
                          <th className="px-3 py-3 w-32">DUE IN (DAYS)</th>
                          <th className="px-3 py-3 w-32">DEFAULT TIME</th>
                          <th className="px-3 py-3 w-44">LINKED FORM</th>
                          <th className="px-3 py-3 w-40 text-right"></th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 bg-white">
                        {stage.tasks.map((task) => {
                          const currentRole = task.role || TASK_ROLE_MAP[task.name] || "Tele Caller Executive";
                          return (
                            <tr key={task.id} className="hover:bg-slate-50/50 transition">
                              <td className="px-3 py-2.5">
                                <select
                                  value={task.masterTaskId != null ? String(task.masterTaskId) : ""}
                                  onChange={(e) => {
                                    const linked = fieldsForMaster(e.target.value, task.role);
                                    if (!linked) return;
                                    if (stageHasMaster(stage, linked.masterTaskId, task.id)) {
                                      showWarning(`${linked.name} is already in ${stage.name}.`);
                                      return;
                                    }
                                    updateTaskFields(stage.id, task.id, linked);
                                  }}
                                  className="w-full bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-blue-500 shadow-2xs cursor-pointer"
                                >
                                  <TaskNameOptions
                                    options={masterOptions}
                                    status={libraryStatus}
                                    current={{
                                      value: task.masterTaskId != null ? String(task.masterTaskId) : "",
                                      label: task.name || task.title,
                                    }}
                                  />
                                </select>
                              </td>
                              <td className="px-3 py-2.5 whitespace-nowrap">
                                <span className="inline-flex items-center px-2.5 py-1 bg-[#22b7c6] text-white text-xs font-semibold rounded-md shadow-2xs">
                                  {currentRole}
                                </span>
                              </td>
                              <td className="px-3 py-2.5">
                                <input
                                  type="number"
                                  value={task.order}
                                  onChange={(e) =>
                                    updateTask(stage.id, task.id, "order", Number(e.target.value))
                                  }
                                  className="w-20 bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-800 text-center focus:outline-none focus:border-blue-500 shadow-2xs"
                                />
                              </td>
                              <td className="px-3 py-2.5 text-center">
                                <input
                                  type="checkbox"
                                  checked={task.required}
                                  onChange={(e) =>
                                    updateTask(stage.id, task.id, "required", e.target.checked)
                                  }
                                  className="w-4 h-4 text-[#0f4c81] rounded border-slate-300 cursor-pointer"
                                />
                              </td>
                              <td className="px-3 py-2.5 text-center">
                                <input
                                  type="checkbox"
                                  checked={task.autoCreate}
                                  onChange={(e) =>
                                    updateTask(stage.id, task.id, "autoCreate", e.target.checked)
                                  }
                                  className="w-4 h-4 text-[#0f4c81] rounded border-slate-300 cursor-pointer"
                                />
                              </td>
                              <td className="px-3 py-2.5">
                                <input
                                  type="text"
                                  value={task.repeats ?? ""}
                                  onChange={(e) =>
                                    updateTask(stage.id, task.id, "repeats", e.target.value)
                                  }
                                  className="w-24 bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-blue-500 shadow-2xs"
                                />
                              </td>
                              <td className="px-3 py-2.5">
                                <input
                                  type="text"
                                  value={task.dueIn ?? ""}
                                  onChange={(e) =>
                                    updateTask(stage.id, task.id, "dueIn", e.target.value)
                                  }
                                  className="w-24 bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-blue-500 shadow-2xs"
                                />
                              </td>
                              <td className="px-3 py-2.5">
                                <input
                                  type="time"
                                  aria-label="Default time"
                                  value={task.defaultTime ?? ""}
                                  onChange={(e) =>
                                    updateTask(stage.id, task.id, "defaultTime", e.target.value || null)
                                  }
                                  className="w-28 bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-blue-500 shadow-2xs"
                                />
                              </td>
                              <td className="px-3 py-2.5">
                                <select
                                  aria-label="Linked form"
                                  value={task.formId != null ? String(task.formId) : ""}
                                  onChange={(e) =>
                                    updateTask(stage.id, task.id, "formId", e.target.value || null)
                                  }
                                  className="w-40 bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-blue-500 shadow-2xs cursor-pointer"
                                >
                                  <option value="">No form</option>
                                  {availableForms.map((f) => (
                                    <option key={f.id} value={String(f.id)}>{f.name}</option>
                                  ))}
                                </select>
                              </td>
                              <td className="px-3 py-2.5 whitespace-nowrap text-right">
                                <div className="inline-flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      commitStages(stages);
                                      triggerSaveToast();
                                    }}
                                    className="btn-primary btn-sm"
                                  >
                                    Save
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => deleteTask(stage.id, task.id)}
                                    className="btn-danger btn-sm"
                                  >
                                    Remove
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}

                        <tr className="bg-white hover:bg-slate-50/50 transition">
                          <td className="px-3 py-2.5">
                            <select
                              value={draft.masterTaskId}
                              onChange={(e) => updateDraft(stage.id, "masterTaskId", e.target.value)}
                              className="w-full bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-blue-500 shadow-2xs cursor-pointer"
                            >
                              <TaskNameOptions options={masterOptions} status={libraryStatus} />
                            </select>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <span className="inline-flex items-center px-2.5 py-1 bg-transparent text-transparent text-xs font-semibold rounded-md min-w-[20px]">
                              &nbsp;
                            </span>
                          </td>
                          <td className="px-3 py-2.5">
                            <input
                              type="number"
                              value={draft.order}
                              onChange={(e) =>
                                updateDraft(stage.id, "order", Number(e.target.value))
                              }
                              className="w-20 bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-800 text-center focus:outline-none focus:border-blue-500 shadow-2xs"
                            />
                          </td>
                          <td className="px-3 py-2.5 text-center">
                            <input
                              type="checkbox"
                              checked={draft.required}
                              onChange={(e) => updateDraft(stage.id, "required", e.target.checked)}
                              className="w-4 h-4 text-[#0f4c81] rounded border-slate-300 cursor-pointer"
                            />
                          </td>
                          <td className="px-3 py-2.5 text-center">
                            <input
                              type="checkbox"
                              checked={draft.autoCreate}
                              onChange={(e) =>
                                updateDraft(stage.id, "autoCreate", e.target.checked)
                              }
                              className="w-4 h-4 text-[#0f4c81] rounded border-slate-300 cursor-pointer"
                            />
                          </td>
                          <td className="px-3 py-2.5">
                            <input
                              type="text"
                              placeholder="default"
                              value={draft.repeats}
                              onChange={(e) => updateDraft(stage.id, "repeats", e.target.value)}
                              className="w-24 bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-blue-500 shadow-2xs"
                            />
                          </td>
                          <td className="px-3 py-2.5">
                            <input
                              type="text"
                              placeholder="default"
                              value={draft.dueIn}
                              onChange={(e) => updateDraft(stage.id, "dueIn", e.target.value)}
                              className="w-24 bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-blue-500 shadow-2xs"
                            />
                          </td>
                          <td className="px-3 py-2.5">
                            <input
                              type="time"
                              aria-label="Default time"
                              value={draft.defaultTime}
                              onChange={(e) => updateDraft(stage.id, "defaultTime", e.target.value)}
                              className="w-28 bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-blue-500 shadow-2xs"
                            />
                          </td>
                          <td className="px-3 py-2.5">
                            <select
                              aria-label="Draft linked form"
                              value={draft.formId || ""}
                              onChange={(e) => updateDraft(stage.id, "formId", e.target.value)}
                              className="w-40 bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-blue-500 shadow-2xs cursor-pointer"
                            >
                              <option value="">No form</option>
                              {availableForms.map((f) => (
                                <option key={f.id} value={String(f.id)}>{f.name}</option>
                              ))}
                            </select>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap text-right">
                            <button
                              type="button"
                              onClick={() => addDraftTask(stage.id)}
                              className="btn-primary btn-sm inline-flex items-center gap-1"
                            >
                              <Plus size={13} /> Add
                            </button>
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
        </>
      )}

      {saveSuccess && createPortal(
        <div className="fixed bottom-6 right-6 z-[2147483000] flex items-center gap-2 px-4 py-2.5 bg-emerald-600 text-white rounded-xl shadow-lg text-xs font-semibold pointer-events-auto">
          <CheckCircle2 size={16} />
          <span>Stage tasks updated successfully!</span>
        </div>,
        document.body
      )}
      {warning && createPortal(
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[2147483000] px-4 py-2.5 bg-rose-600 text-white rounded-xl shadow-lg text-xs font-semibold pointer-events-auto" role="alert">
          {warning}
        </div>,
        document.body
      )}
      <AddStageTaskModal
        isOpen={addTaskStageId != null}
        onClose={() => setAddTaskStageId(null)}
        stages={stages}
        initialStageId={addTaskStageId}
        masterOptions={masterOptions}
        masterStatus={libraryStatus}
        roleNames={roleNames}
        canManageMasters={canOpenPath("/crm/leads/tasks-master", permissions, currentUser)}
        onRefreshMasters={loadLibrary}
        forms={availableForms}
        onCreate={createFromModal}
      />
      <StageTasksGuideModal isOpen={isGuideOpen} onClose={() => setIsGuideOpen(false)} />
    </section>
  );
}
