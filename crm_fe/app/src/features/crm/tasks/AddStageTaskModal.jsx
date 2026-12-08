import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { roleOptionNames } from "../common/useAdminRoles";

const DEPARTMENTS = ["Sales", "Support", "Marketing"];
const PRIORITIES = ["High", "Medium", "Low"];
const FIELD = "w-full px-3 py-2 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-500 text-slate-800";

/**
 * "Add Task to Stage": picks a master task not yet in the target stage and
 * lets its defaults (role, department, priority, due days, repeats, time,
 * description) be overridden before the stage task is created.
 * `onCreate(stageId, form)` does the saving; the modal only collects input.
 */
export default function AddStageTaskModal({
  isOpen,
  onClose,
  stages,
  initialStageId,
  masterOptions,
  masterStatus,
  roleNames,
  canManageMasters,
  onRefreshMasters,
  forms = [],
  onCreate,
}) {
  const [stageId, setStageId] = useState("");
  const [form, setForm] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!isOpen) return;
    setStageId(initialStageId != null ? String(initialStageId) : "");
    setForm({ masterTaskId: "", role: "", department: "Sales", priority: "Medium", dueIn: "", repeats: "", time: "", formId: "", description: "" });
    setError("");
  }, [isOpen, initialStageId]);

  // Returning from the Tasks Master tab: pick up tasks created there.
  useEffect(() => {
    if (!isOpen || !onRefreshMasters) return undefined;
    window.addEventListener("focus", onRefreshMasters);
    return () => window.removeEventListener("focus", onRefreshMasters);
  }, [isOpen, onRefreshMasters]);

  const stage = stages.find((s) => String(s.id) === stageId);
  const available = useMemo(() => {
    const used = new Set((stage?.tasks || []).map((t) => t.masterTaskId != null && String(t.masterTaskId)));
    return masterOptions.filter((m) => !used.has(String(m.id)));
  }, [stage, masterOptions]);

  if (!isOpen || !form) return null;

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));

  function pickMaster(id) {
    const master = available.find((m) => String(m.id) === id);
    if (!master) return set({ masterTaskId: "" });
    set({
      masterTaskId: id,
      role: master.role || form.role,
      department: master.department || form.department,
      priority: master.priority || form.priority,
      dueIn: master.dueIn ?? "",
      description: master.description || "",
    });
  }

  function submit(e) {
    e.preventDefault();
    if (!stage) return setError("Select a stage.");
    if (!form.masterTaskId) return setError("Task Name is required.");
    const err = onCreate(stageId, form);
    if (err) setError(err);
  }

  let placeholder = "Select Task Name";
  if (!available.length) placeholder = masterStatus === "loading" ? "Loading tasks..." : "No master tasks available";

  return (
    <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center z-50 p-2 sm:p-4" role="presentation" onMouseDown={onClose}>
      <form
        onSubmit={submit}
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Add Task to Stage"
        className="bg-white rounded-2xl shadow-xl w-full max-w-lg border border-slate-200 overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
          <h2 className="text-sm font-bold text-slate-900">Add Task to Stage</h2>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600 p-1" aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <div className="p-5 space-y-3.5 max-h-[72vh] overflow-y-auto text-xs">
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Stage</label>
            <select value={stageId} onChange={(e) => { setStageId(e.target.value); set({ masterTaskId: "" }); }} className={FIELD}>
              {stages.map((s) => <option key={s.id} value={String(s.id)}>{s.name}</option>)}
            </select>
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block font-semibold text-slate-700">Task Name <span className="text-rose-500">*</span></label>
              {canManageMasters && (
                <a href="/crm/leads/tasks-master" target="_blank" rel="noopener noreferrer" className="text-blue-600 font-semibold hover:underline">
                  + Add / Manage
                </a>
              )}
            </div>
            <select value={form.masterTaskId} onChange={(e) => pickMaster(e.target.value)} className={FIELD}>
              <option value="" disabled>{placeholder}</option>
              {available.map((m) => <option key={m.id} value={String(m.id)}>{m.name || m.title}</option>)}
            </select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Performed By (Role)</label>
              <select value={form.role} onChange={(e) => set({ role: e.target.value })} className={FIELD}>
                {!form.role && <option value="">Select Role</option>}
                {roleOptionNames(roleNames, form.role).map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Department</label>
              <select value={form.department} onChange={(e) => set({ department: e.target.value })} className={FIELD}>
                {(DEPARTMENTS.includes(form.department) ? DEPARTMENTS : [...DEPARTMENTS, form.department]).map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Default Priority</label>
              <select value={form.priority} onChange={(e) => set({ priority: e.target.value })} className={FIELD}>
                {(PRIORITIES.includes(form.priority) ? PRIORITIES : [...PRIORITIES, form.priority]).map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Due In (Days)</label>
              <input type="number" min="0" value={form.dueIn} onChange={(e) => set({ dueIn: e.target.value })} className={FIELD} />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Max Repeats</label>
              <input type="number" min="0" value={form.repeats} onChange={(e) => set({ repeats: e.target.value })} placeholder="default" className={FIELD} />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Default Time</label>
              <input type="time" value={form.time} onChange={(e) => set({ time: e.target.value })} className={FIELD} />
            </div>
          </div>
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Linked Form (Optional)</label>
            <select value={form.formId || ""} onChange={(e) => set({ formId: e.target.value })} className={FIELD}>
              <option value="">No linked form</option>
              {forms.map((f) => (
                <option key={f.id} value={String(f.id)}>{f.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Description</label>
            <input value={form.description} onChange={(e) => set({ description: e.target.value })} placeholder="What should be done?" className={FIELD} />
          </div>
          {error && <p className="text-rose-600 font-semibold" role="alert">{error}</p>}
        </div>
        <div className="flex justify-end gap-2 px-5 py-3.5 border-t border-slate-100 bg-slate-50/60">
          <button type="button" onClick={onClose} className="btn-outline h-9 px-4 rounded-xl text-xs font-semibold">Cancel</button>
          <button type="submit" className="btn-primary h-9 px-4 rounded-xl text-xs font-semibold">Create</button>
        </div>
      </form>
    </div>
  );
}
