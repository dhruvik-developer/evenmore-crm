import React, { useMemo, useState } from 'react';
import { X, Users, Building2, Search, Check, Loader2 } from 'lucide-react';
import { chatService } from '../../../services/chatService';

export default function CreateGroupModal({
  isOpen,
  onClose,
  employees = [],
  departments = [],
  currentUserId,
  onlineIds = new Set(),
  onCreated,
}) {
  const [name, setName] = useState('');
  const [department, setDepartment] = useState('');
  const [description, setDescription] = useState('');
  const [includeDeptMembers, setIncludeDeptMembers] = useState(true);
  const [selectedIds, setSelectedIds] = useState([]);
  const [search, setSearch] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const availableEmployees = useMemo(
    () => employees.filter((e) => String(e.id) !== String(currentUserId)),
    [employees, currentUserId]
  );

  const deptMemberIds = useMemo(() => {
    if (!department) return new Set();
    return new Set(
      availableEmployees
        .filter((e) => (e.department || '').toLowerCase() === department.toLowerCase())
        .map((e) => String(e.id))
    );
  }, [availableEmployees, department]);

  const filteredEmployees = useMemo(() => {
    const q = search.trim().toLowerCase();
    return availableEmployees.filter((e) => {
      if (!q) return true;
      return (
        (e.name || '').toLowerCase().includes(q) ||
        (e.email || '').toLowerCase().includes(q) ||
        (e.department || '').toLowerCase().includes(q) ||
        (e.roleName || '').toLowerCase().includes(q)
      );
    });
  }, [availableEmployees, search]);

  if (!isOpen) return null;

  const handleDepartmentChange = (val) => {
    setDepartment(val);
    if (!name.trim() && val) {
      setName(`${val} Team`);
    }
  };

  const toggleMember = (id) => {
    const sid = String(id);
    setSelectedIds((prev) =>
      prev.includes(sid) ? prev.filter((item) => item !== sid) : [...prev, sid]
    );
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('Please enter a group name.');
      return;
    }

    setSubmitting(true);
    try {
      const room = await chatService.createGroupRoom({
        name: trimmedName,
        description: description.trim(),
        department: department.trim(),
        includeDepartmentMembers: Boolean(department.trim() && includeDeptMembers),
        memberIds: selectedIds,
      });
      setName('');
      setDepartment('');
      setDescription('');
      setSelectedIds([]);
      setSearch('');
      onCreated?.(room);
      onClose?.();
    } catch (err) {
      setError(err?.message || 'Failed to create group.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Create Department Group"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4"
    >
      <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center">
              <Users className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Create Department Group
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Group employees by department or pick members manually
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col flex-1 overflow-hidden">
          <div className="p-5 space-y-4 overflow-y-auto">
            {error && (
              <div className="rounded-lg bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                {error}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Department
                </label>
                <div className="relative">
                  <Building2 className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <select
                    value={department}
                    onChange={(e) => handleDepartmentChange(e.target.value)}
                    className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                  >
                    <option value="">All / General</option>
                    {departments.map((dept) => (
                      <option key={dept} value={dept}>
                        {dept}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Group Name *
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Sales Team"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                  required
                />
              </div>
            </div>

            {department && (
              <label className="flex items-center justify-between gap-3 rounded-xl border border-blue-200/80 dark:border-blue-500/30 bg-blue-50/60 dark:bg-blue-500/10 px-3.5 py-2.5 cursor-pointer">
                <div>
                  <div className="text-xs font-semibold text-blue-900 dark:text-blue-200">
                    Include all {department} employees ({deptMemberIds.size})
                  </div>
                  <div className="text-[11px] text-blue-700/80 dark:text-blue-300/80">
                    Automatically adds every active colleague in {department}
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={includeDeptMembers}
                  onChange={(e) => setIncludeDeptMembers(e.target.checked)}
                  className="h-4 w-4 rounded border-blue-300 text-blue-600 focus:ring-blue-500"
                />
              </label>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Description (optional)
              </label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What is this group for?"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Additional Members
                </label>
                <span className="text-[11px] text-slate-500">
                  {selectedIds.length} manually selected
                </span>
              </div>
              <div className="relative mb-2">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search employees by name, email, or department..."
                  className="w-full pl-9 pr-3 py-1.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                />
              </div>
              <div className="max-h-48 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-700">
                {filteredEmployees.length === 0 ? (
                  <div className="p-4 text-center text-xs text-slate-400">
                    No matching employees found.
                  </div>
                ) : (
                  filteredEmployees.map((emp) => {
                    const sid = String(emp.id);
                    const autoIncluded = includeDeptMembers && deptMemberIds.has(sid);
                    const checked = autoIncluded || selectedIds.includes(sid);
                    const isOnline = onlineIds.has(sid);
                    return (
                      <button
                        key={sid}
                        type="button"
                        disabled={autoIncluded}
                        onClick={() => toggleMember(sid)}
                        className="w-full flex items-center justify-between px-3 py-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800/60 disabled:opacity-75 transition-colors"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="relative w-8 h-8 rounded-full bg-slate-200 dark:bg-slate-700 flex items-center justify-center text-xs font-semibold text-slate-700 dark:text-slate-200 shrink-0">
                            {(emp.name || '?').slice(0, 2).toUpperCase()}
                            {isOnline && (
                              <span className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-emerald-500 ring-2 ring-white dark:ring-slate-900" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                              {emp.name}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                              {emp.department || 'No Department'}
                              {emp.roleName ? ` · ${emp.roleName}` : ''}
                            </div>
                          </div>
                        </div>
                        <div
                          className={`w-5 h-5 rounded-md flex items-center justify-center border shrink-0 ${
                            checked
                              ? 'bg-blue-600 border-blue-600 text-white'
                              : 'border-slate-300 dark:border-slate-600'
                          }`}
                        >
                          {checked && <Check className="w-3.5 h-3.5" />}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 rounded-lg hover:bg-slate-200/60 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg disabled:opacity-60"
            >
              {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
              Create Group
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
