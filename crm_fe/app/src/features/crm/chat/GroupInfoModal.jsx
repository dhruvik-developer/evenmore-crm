import React, { useMemo, useState } from 'react';
import {
  X,
  Users,
  Building2,
  UserPlus,
  UserMinus,
  LogOut,
  ShieldCheck,
  Loader2,
} from 'lucide-react';
import { chatService } from '../../../services/chatService';

export default function GroupInfoModal({
  isOpen,
  onClose,
  room,
  employees = [],
  departments = [],
  currentUserId,
  canManageGroups = false,
  onlineIds = new Set(),
  onUpdated,
  onLeft,
}) {
  const [selectedUserId, setSelectedUserId] = useState('');
  const [selectedDept, setSelectedDept] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const isAdmin = Boolean(canManageGroups);
  const participants = room?.participants || [];
  const memberIdSet = useMemo(
    () => new Set(participants.map((p) => String(p.userId))),
    [participants]
  );

  const nonMembers = useMemo(
    () => employees.filter((e) => !memberIdSet.has(String(e.id))),
    [employees, memberIdSet]
  );

  if (!isOpen || !room) return null;

  const handleAddMember = async () => {
    if (!selectedUserId) return;
    setBusy(true);
    setError('');
    try {
      const updated = await chatService.addMembers(room.id, {
        memberIds: [selectedUserId],
      });
      setSelectedUserId('');
      onUpdated?.(updated);
    } catch (err) {
      setError(err?.message || 'Failed to add member.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddDepartment = async () => {
    if (!selectedDept) return;
    setBusy(true);
    setError('');
    try {
      const updated = await chatService.addMembers(room.id, {
        department: selectedDept,
      });
      setSelectedDept('');
      onUpdated?.(updated);
    } catch (err) {
      setError(err?.message || 'Failed to add department members.');
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async (userId) => {
    setBusy(true);
    setError('');
    try {
      await chatService.removeMember(room.id, userId);
      if (String(userId) === String(currentUserId)) {
        onLeft?.(room.id);
        onClose?.();
      } else {
        const refreshed = await chatService.getRoom(room.id);
        onUpdated?.(refreshed);
      }
    } catch (err) {
      setError(err?.message || 'Action failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
              <Users className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 truncate">
                {room.name}
              </h3>
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span>{participants.length} members</span>
                {room.department && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-500/10 text-blue-700 dark:text-blue-300 font-medium">
                    <Building2 className="w-3 h-3" />
                    {room.department}
                  </span>
                )}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 space-y-4 overflow-y-auto flex-1">
          {error && (
            <div className="rounded-lg bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}

          {room.description && (
            <div className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 rounded-xl p-3">
              {room.description}
            </div>
          )}

          {isAdmin && (
            <div className="space-y-2.5 rounded-xl border border-slate-200 dark:border-slate-700 p-3 bg-slate-50/70 dark:bg-slate-800/40">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                Add Members
              </div>
              <div className="flex gap-2">
                <select
                  value={selectedUserId}
                  onChange={(e) => setSelectedUserId(e.target.value)}
                  className="flex-1 px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                >
                  <option value="">Select employee...</option>
                  {nonMembers.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name} {e.department ? `(${e.department})` : ''}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!selectedUserId || busy}
                  onClick={handleAddMember}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg disabled:opacity-50"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  Add
                </button>
              </div>

              {departments.length > 0 && (
                <div className="flex gap-2">
                  <select
                    value={selectedDept}
                    onChange={(e) => setSelectedDept(e.target.value)}
                    className="flex-1 px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                  >
                    <option value="">Add entire department...</option>
                    {departments.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={!selectedDept || busy}
                    onClick={handleAddDepartment}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-blue-700 dark:text-blue-300 bg-blue-100 dark:bg-blue-500/20 hover:bg-blue-200/70 rounded-lg disabled:opacity-50"
                  >
                    <Building2 className="w-3.5 h-3.5" />
                    Add Dept
                  </button>
                </div>
              )}
            </div>
          )}

          <div>
            <div className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">
              Members ({participants.length})
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-700">
              {participants.map((p) => {
                const isSelf = String(p.userId) === String(currentUserId);
                const isOnline = onlineIds.has(String(p.userId));
                return (
                  <div
                    key={p.userId}
                    className="flex items-center justify-between px-3 py-2.5"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="relative w-8 h-8 rounded-full bg-slate-200 dark:bg-slate-700 flex items-center justify-center text-xs font-semibold text-slate-700 dark:text-slate-200 shrink-0">
                        {(p.name || '?').slice(0, 2).toUpperCase()}
                        {isOnline && (
                          <span className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-emerald-500 ring-2 ring-white dark:ring-slate-900" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                            {p.name} {isSelf && '(You)'}
                          </span>
                          {p.role === 'admin' && (
                            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[10px] font-semibold rounded bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300">
                              <ShieldCheck className="w-2.5 h-2.5" />
                              Admin
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {p.department || 'No Department'}
                          {p.roleName ? ` · ${p.roleName}` : ''}
                        </div>
                      </div>
                    </div>
                    {isAdmin && !isSelf && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleRemove(p.userId)}
                        title="Remove member"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10"
                      >
                        <UserMinus className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60">
          <button
            type="button"
            disabled={busy}
            onClick={() => handleRemove(currentUserId)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10 rounded-lg"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LogOut className="w-3.5 h-3.5" />}
            Leave Group
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
