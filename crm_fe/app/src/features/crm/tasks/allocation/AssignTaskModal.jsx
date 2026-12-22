import { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { useDialogA11y } from '../../../../hooks/useDialogA11y';
import { useCrmStore } from '../../../../stores/crmStore';
import { EMPLOYEES, PRIORITIES, useDepartmentOptions } from './taskAllocationStore';

const TASK_LIST_PRIORITIES = ['Low', 'Medium', 'High', 'Urgent'];
const TASK_LIST_STATUSES = ['Open', 'In Progress', 'Waiting', 'Completed'];

export default function AssignTaskModal({ isOpen, initial, showTaskFields = false, onClose, onSubmit }) {
  const leads = useCrmStore((s) => s.leads) || [];
  const [form, setForm] = useState(() => ({
    title: initial?.title ?? '',
    leadId: initial?.leadId ?? '',
    department: initial?.department ?? 'Any',
    assigneeId: initial?.assigneeId ?? '',
    priority: initial?.priority ?? 'Medium',
    status: initial?.status ?? 'Open',
    deadline: initial?.deadline ? toInputValue(initial.deadline) : '',
    description: initial?.description ?? '',
    fileName: initial?.fileName ?? '',
  }));
  const [error, setError] = useState('');
  const departments = useDepartmentOptions();
  const priorityOptions = showTaskFields ? TASK_LIST_PRIORITIES : PRIORITIES;

  const assigneeOptions = useMemo(() => {
    if (!form.department || form.department === 'Any') return EMPLOYEES;
    return EMPLOYEES.filter((e) => e.department === form.department);
  }, [form.department]);

  // Escape closes the dialog (it was a hand-built panel with no key handling).
  const dlg = useDialogA11y(isOpen, onClose);

  if (!isOpen) return null;

  function toInputValue(value) {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function update(key, value) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  function handleSubmit(e) {
    e.preventDefault();
    if (!form.title.trim()) {
      setError('Task title is required.');
      return;
    }
    if (showTaskFields && !form.leadId) {
      setError('Please select a related lead.');
      return;
    }
    if (!form.assigneeId) {
      setError('Please select an employee.');
      return;
    }
    setError('');
    onSubmit({
      title: form.title.trim(),
      ...(showTaskFields ? { leadId: form.leadId, status: form.status } : {}),
      department: form.department === 'Any' ? assigneeDept(form.assigneeId) : form.department,
      assigneeId: form.assigneeId,
      priority: form.priority,
      deadline: form.deadline ? new Date(form.deadline).toISOString() : null,
      description: form.description.trim(),
      fileName: form.fileName,
    });
  }

  function assigneeDept(id) {
    return EMPLOYEES.find((e) => e.id === id)?.department || '';
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-2 sm:p-4 bg-slate-900/45 backdrop-blur-sm" onClick={onClose}>
      <div
        className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl overflow-hidden max-h-[92vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
        {...dlg.dialogProps}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100">
          <h2 id={dlg.titleId} className="text-[15px] font-bold text-slate-900">{initial ? 'Edit Task' : 'Assign Task'}</h2>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600 p-1" aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="px-4 sm:px-6 py-5 overflow-y-auto space-y-4 text-sm">
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1.5">Task Title<span className="text-rose-500">*</span></label>
            <input
              autoFocus
              value={form.title}
              onChange={(e) => update('title', e.target.value)}
              placeholder="e.g. Market Analysis Report"
              className="w-full px-3.5 py-2.5 bg-white border border-slate-200 rounded-lg text-[13px] text-slate-800 focus:outline-none focus:border-blue-500"
            />
          </div>

          {showTaskFields && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1.5">Related Lead<span className="text-rose-500">*</span></label>
                <select
                  value={form.leadId}
                  onChange={(e) => update('leadId', e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-white border border-slate-200 rounded-lg text-[13px] text-slate-800 focus:outline-none focus:border-blue-500"
                >
                  <option value="">Select lead</option>
                  {leads.map((lead) => (
                    <option key={lead.id} value={lead.id}>
                      {lead.leadNumber ? `${lead.leadNumber} — ` : ''}{lead.name || lead.company || 'Unnamed Lead'}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-slate-400 mt-1">Required — link to a lead for Lead ID.</p>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1.5">Status</label>
                <select
                  value={form.status}
                  onChange={(e) => update('status', e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-white border border-slate-200 rounded-lg text-[13px] text-slate-800 focus:outline-none focus:border-blue-500"
                >
                  {TASK_LIST_STATUSES.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1.5">Department</label>
              <select
                value={form.department}
                onChange={(e) => update('department', e.target.value)}
                className="w-full px-3.5 py-2.5 bg-white border border-slate-200 rounded-lg text-[13px] text-slate-800 focus:outline-none focus:border-blue-500"
              >
                <option value="Any">Any</option>
                {(form.department && form.department !== 'Any' && !departments.includes(form.department)
                  ? [...departments, form.department]
                  : departments
                ).map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
              <p className="text-[11px] text-slate-400 mt-1">Filters the assignee list below.</p>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1.5">Assign To<span className="text-rose-500">*</span></label>
              <select
                value={form.assigneeId}
                onChange={(e) => update('assigneeId', e.target.value)}
                className="w-full px-3.5 py-2.5 bg-white border border-slate-200 rounded-lg text-[13px] text-slate-800 focus:outline-none focus:border-blue-500"
              >
                <option value="">Select employee</option>
                {assigneeOptions.map((e) => (
                  <option key={e.id} value={e.id}>{e.name}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1.5">Priority<span className="text-rose-500">*</span></label>
              <select
                value={form.priority}
                onChange={(e) => update('priority', e.target.value)}
                className="w-full px-3.5 py-2.5 bg-white border border-slate-200 rounded-lg text-[13px] text-slate-800 focus:outline-none focus:border-blue-500"
              >
                {priorityOptions.map((p) => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1.5">{showTaskFields ? 'Due Date & Time' : 'Deadline'}</label>
              <input
                type="datetime-local"
                value={form.deadline}
                onChange={(e) => update('deadline', e.target.value)}
                className="w-full px-3.5 py-2.5 bg-white border border-slate-200 rounded-lg text-[13px] text-slate-800 focus:outline-none focus:border-blue-500"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1.5">Description</label>
            <textarea
              rows={3}
              value={form.description}
              onChange={(e) => update('description', e.target.value)}
              placeholder="What needs doing?"
              className="w-full px-3.5 py-2.5 bg-white border border-slate-200 rounded-lg text-[13px] text-slate-800 focus:outline-none focus:border-blue-500 resize-y"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1.5">Relevant File</label>
            <div className="flex items-center border border-slate-200 rounded-lg overflow-hidden">
              <label className="px-4 py-2.5 bg-slate-50 border-r border-slate-200 text-[13px] font-medium text-slate-600 cursor-pointer hover:bg-slate-100 whitespace-nowrap">
                Choose File
                <input
                  type="file"
                  className="hidden"
                  onChange={(e) => update('fileName', e.target.files?.[0]?.name ?? '')}
                />
              </label>
              <span className="px-3.5 py-2.5 text-[13px] text-slate-500 truncate min-w-0 lg:min-w-auto">{form.fileName || 'No file chosen'}</span>
            </div>
          </div>

          {error && <p className="text-xs font-semibold text-rose-600">{error}</p>}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2.5 bg-slate-500 hover:bg-slate-600 text-white text-[13px] font-semibold rounded-lg transition"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-5 py-2.5 bg-[#1d4a79] hover:bg-[#163a61] text-white text-[13px] font-semibold rounded-lg transition"
            >
              {initial ? 'Save Changes' : 'Assign Task'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
