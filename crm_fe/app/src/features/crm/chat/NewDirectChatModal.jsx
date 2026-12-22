import React, { useMemo, useState } from 'react';
import { X, Search, MessageSquare, Building2, Loader2 } from 'lucide-react';
import { chatService } from '../../../services/chatService';

export default function NewDirectChatModal({
  isOpen,
  onClose,
  employees = [],
  departments = [],
  currentUserId,
  onlineIds = new Set(),
  onOpened,
}) {
  const [search, setSearch] = useState('');
  const [department, setDepartment] = useState('');
  const [loadingId, setLoadingId] = useState(null);
  const [error, setError] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return employees.filter((e) => {
      if (String(e.id) === String(currentUserId)) return false;
      if (department && (e.department || '').toLowerCase() !== department.toLowerCase()) {
        return false;
      }
      if (!q) return true;
      return (
        (e.name || '').toLowerCase().includes(q) ||
        (e.email || '').toLowerCase().includes(q) ||
        (e.department || '').toLowerCase().includes(q) ||
        (e.roleName || '').toLowerCase().includes(q)
      );
    });
  }, [employees, currentUserId, department, search]);

  if (!isOpen) return null;

  const startChat = async (emp) => {
    setError('');
    setLoadingId(emp.id);
    try {
      const room = await chatService.createDirectRoom(emp.id);
      onOpened?.(room);
      onClose?.();
    } catch (err) {
      setError(err?.message || 'Could not start chat.');
    } finally {
      setLoadingId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Start Employee Chat"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4"
    >
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
              <MessageSquare className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Start Employee Chat
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Message any colleague directly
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

        <div className="p-4 space-y-3 border-b border-slate-100 dark:border-slate-800">
          {error && (
            <div className="rounded-lg bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search employee by name or email..."
              className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
              autoFocus
            />
          </div>
          {departments.length > 0 && (
            <div className="relative">
              <Building2 className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <select
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200"
              >
                <option value="">All Departments</option>
                {departments.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
          {filtered.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-400">
              No employees found.
            </div>
          ) : (
            filtered.map((emp) => {
              const isOnline = onlineIds.has(String(emp.id));
              const isLoading = loadingId === emp.id;
              return (
                <button
                  key={emp.id}
                  type="button"
                  disabled={Boolean(loadingId)}
                  onClick={() => startChat(emp)}
                  className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="relative w-9 h-9 rounded-full bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-300 flex items-center justify-center text-xs font-semibold shrink-0">
                      {(emp.name || '?').slice(0, 2).toUpperCase()}
                      {isOnline && (
                        <span className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-emerald-500 ring-2 ring-white dark:ring-slate-900" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                        {emp.name}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                        {emp.department || 'No Department'}
                        {emp.roleName ? ` · ${emp.roleName}` : ''}
                      </div>
                    </div>
                  </div>
                  {isLoading ? (
                    <Loader2 className="w-4 h-4 animate-spin text-blue-600 shrink-0" />
                  ) : (
                    <span className="text-xs font-medium text-blue-600 dark:text-blue-400 shrink-0">
                      Chat
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
