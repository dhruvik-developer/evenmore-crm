import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowUp, BarChart3, Pencil, Plus, RotateCw, Trash2, Users, X } from 'lucide-react';
import PageHeader from '../../../../components/ui/PageHeader';
import { Modal } from '../../../../components/ui/Modal';
import InfoBanner from '../../common/InfoBanner';
import { useAppStore } from '../../../../stores/appStore';
import { useCrmStore } from '../../../../stores/crmStore';
import { describeError } from '../../../../services/crmSync';
import {
  deleteCallingPool,
  getCallingPoolTaskTypes,
  listCallingPools,
  saveCallingPool,
} from '../../../../services/crmCallingService';
import { loadEmployees } from './taskAllocationStore';

const inputCls = 'w-full h-10 px-3 bg-card border border-border rounded-lg text-[13px] text-text focus:outline-none focus:border-blue-500';
const labelCls = 'block text-xs font-semibold text-text-secondary mb-1.5';

function emptyPool() {
  return {
    name: '', description: '', isActive: true, sortOrder: 0, taskTypes: ['lead'], taskRoles: [],
    workloadCap: '', managerId: '', fallbackMode: 'escalate', members: [],
  };
}

function toDraft(pool) {
  return {
    id: pool.id,
    name: pool.name || '',
    description: pool.description || '',
    isActive: pool.isActive !== false,
    sortOrder: pool.sortOrder || 0,
    taskTypes: pool.taskTypes || [],
    taskRoles: pool.taskRoles || [],
    workloadCap: pool.workloadCap ?? '',
    managerId: pool.managerId || '',
    fallbackMode: pool.fallbackMode || 'escalate',
    members: (pool.members || []).map((m) => ({
      userId: m.userId, userName: m.userName, isActive: m.isActive !== false, isAvailable: m.isAvailable !== false,
      availabilityNote: m.availabilityNote || '', workloadCap: m.workloadCap ?? '', taskTypes: m.taskTypes || [],
    })),
  };
}

function toPayload(draft) {
  const cap = (v) => (v === '' || v == null ? null : Number(v));
  return {
    ...(draft.id ? { id: draft.id } : {}),
    name: draft.name.trim(),
    description: draft.description,
    isActive: draft.isActive,
    sortOrder: Number(draft.sortOrder) || 0,
    taskTypes: draft.taskTypes,
    taskRoles: draft.taskRoles,
    workloadCap: cap(draft.workloadCap),
    managerId: draft.managerId || null,
    fallbackMode: draft.fallbackMode,
    members: draft.members.map((m, index) => ({
      userId: m.userId, sequence: index + 1, isActive: m.isActive, isAvailable: m.isAvailable,
      availabilityNote: m.availabilityNote, workloadCap: cap(m.workloadCap), taskTypes: m.taskTypes,
    })),
  };
}

function Toggle({ checked, onChange, label }) {
  return (
    <label className="inline-flex items-center gap-1.5 text-xs text-text-secondary cursor-pointer">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="accent-[var(--primary)]" />
      {label}
    </label>
  );
}

function Chip({ active, onClick, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`px-2.5 py-1 rounded-full border text-[11px] font-semibold transition ${active ? 'bg-[var(--primary)] border-[var(--primary)] text-white' : 'bg-card border-border text-text-secondary hover:border-primary/40'}`}
    >
      {children}
    </button>
  );
}

function PoolEditor({ draft, setDraft, taskTypes, roles, employees }) {
  const [addUserId, setAddUserId] = useState('');
  const memberIds = new Set(draft.members.map((m) => m.userId));
  const typeLabel = (key) => taskTypes.find((t) => t.key === key)?.label || key;

  const set = (key, value) => setDraft((d) => ({ ...d, [key]: value }));
  const toggleIn = (key, value) => setDraft((d) => ({
    ...d,
    [key]: d[key].includes(value) ? d[key].filter((v) => v !== value) : [...d[key], value],
  }));
  const setMember = (index, patch) => setDraft((d) => ({
    ...d, members: d.members.map((m, i) => (i === index ? { ...m, ...patch } : m)),
  }));
  const moveMember = (index, delta) => setDraft((d) => {
    const members = [...d.members];
    const target = index + delta;
    if (target < 0 || target >= members.length) return d;
    [members[index], members[target]] = [members[target], members[index]];
    return { ...d, members };
  });
  const removeMember = (index) => setDraft((d) => ({ ...d, members: d.members.filter((_, i) => i !== index) }));
  const addMember = () => {
    const emp = employees.find((e) => String(e.id) === String(addUserId));
    if (!emp) return;
    setDraft((d) => ({
      ...d,
      members: [...d.members, {
        userId: emp.id, userName: emp.name, isActive: true, isAvailable: true, availabilityNote: '', workloadCap: '', taskTypes: [],
      }],
    }));
    setAddUserId('');
  };

  return (
    <div className="space-y-4 text-sm">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className={labelCls} htmlFor="pool-name">Team name<span className="text-rose-500">*</span></label>
          <input id="pool-name" className={inputCls} value={draft.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Inside Sales - Gujarati" />
        </div>
        <div>
          <label className={labelCls} htmlFor="pool-manager">Pool manager</label>
          <select id="pool-manager" className={inputCls} value={draft.managerId} onChange={(e) => set('managerId', e.target.value)}>
            <option value="">No manager</option>
            {employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
        </div>
        <div>
          <label className={labelCls} htmlFor="pool-cap">Workload cap (max pending calls per member)</label>
          <input id="pool-cap" type="number" min="0" className={inputCls} value={draft.workloadCap} onChange={(e) => set('workloadCap', e.target.value)} placeholder="No cap" />
        </div>
        <div>
          <label className={labelCls} htmlFor="pool-fallback">When nobody is available</label>
          <select id="pool-fallback" className={inputCls} value={draft.fallbackMode} onChange={(e) => set('fallbackMode', e.target.value)}>
            <option value="escalate">Hold as Unassigned - Escalated and notify the manager</option>
            <option value="manager">Assign to the pool manager</option>
          </select>
        </div>
        <div className="sm:col-span-2">
          <label className={labelCls} htmlFor="pool-desc">Description</label>
          <input id="pool-desc" className={inputCls} value={draft.description} onChange={(e) => set('description', e.target.value)} placeholder="Optional" />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-4">
        <Toggle checked={draft.isActive} onChange={(v) => set('isActive', v)} label="Pool active" />
        <label className="inline-flex items-center gap-2 text-xs text-text-secondary">
          Priority
          <input type="number" className="w-16 h-8 px-2 bg-card border border-border rounded-lg text-[13px]" value={draft.sortOrder} onChange={(e) => set('sortOrder', e.target.value)} />
        </label>
      </div>

      <div>
        <p className={labelCls}>Eligible task types</p>
        <div className="flex flex-wrap gap-1.5">
          {taskTypes.map((t) => (
            <Chip key={t.key} active={draft.taskTypes.includes(t.key)} onClick={() => toggleIn('taskTypes', t.key)}>{t.label}</Chip>
          ))}
        </div>
      </div>
      <div>
        <p className={labelCls}>Also take generated tasks for these roles</p>
        <div className="flex flex-wrap gap-1.5">
          {roles.map((r) => (
            <Chip key={r} active={draft.taskRoles.includes(r)} onClick={() => toggleIn('taskRoles', r)}>{r}</Chip>
          ))}
          {roles.length === 0 && <span className="text-xs text-muted">No task roles configured.</span>}
        </div>
      </div>

      <div>
        <p className={labelCls}>Members (rotation order)</p>
        <div className="border border-border rounded-xl divide-y divide-border">
          {draft.members.map((m, index) => (
            <div key={m.userId} className="p-3 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="w-6 h-6 grid place-items-center rounded-full bg-soft text-[11px] font-bold text-text-secondary">{index + 1}</span>
                <span className="font-semibold text-[13px] text-text flex-1 min-w-[120px]">{m.userName}</span>
                <Toggle checked={m.isActive} onChange={(v) => setMember(index, { isActive: v })} label="Active" />
                <Toggle checked={m.isAvailable} onChange={(v) => setMember(index, { isAvailable: v })} label="Available" />
                <input
                  type="number" min="0" aria-label={`Workload cap for ${m.userName}`} placeholder="Cap"
                  className="w-20 h-8 px-2 bg-card border border-border rounded-lg text-[13px]"
                  value={m.workloadCap} onChange={(e) => setMember(index, { workloadCap: e.target.value })}
                />
                <button type="button" onClick={() => moveMember(index, -1)} disabled={index === 0} aria-label="Move up" className="w-8 h-8 grid place-items-center border border-border rounded-lg text-muted disabled:opacity-40"><ArrowUp size={14} /></button>
                <button type="button" onClick={() => moveMember(index, 1)} disabled={index === draft.members.length - 1} aria-label="Move down" className="w-8 h-8 grid place-items-center border border-border rounded-lg text-muted disabled:opacity-40"><ArrowDown size={14} /></button>
                <button type="button" onClick={() => removeMember(index)} aria-label={`Remove ${m.userName}`} className="w-8 h-8 grid place-items-center border border-border rounded-lg text-rose-500 hover:bg-rose-50"><X size={14} /></button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 pl-8">
                <span className="text-[11px] text-muted">Takes:</span>
                <Chip active={m.taskTypes.length === 0} onClick={() => setMember(index, { taskTypes: [] })}>All pool types</Chip>
                {draft.taskTypes.map((key) => (
                  <Chip
                    key={key}
                    active={m.taskTypes.includes(key)}
                    onClick={() => setMember(index, {
                      taskTypes: m.taskTypes.includes(key) ? m.taskTypes.filter((k) => k !== key) : [...m.taskTypes, key],
                    })}
                  >
                    {typeLabel(key)}
                  </Chip>
                ))}
                {!m.isAvailable && (
                  <input
                    aria-label={`Availability note for ${m.userName}`} placeholder="Why unavailable (e.g. on leave)"
                    className="h-8 px-2 bg-card border border-border rounded-lg text-xs flex-1 min-w-[160px]"
                    value={m.availabilityNote} onChange={(e) => setMember(index, { availabilityNote: e.target.value })}
                  />
                )}
              </div>
            </div>
          ))}
          {draft.members.length === 0 && <p className="p-3 text-xs text-muted">No members yet.</p>}
        </div>
        <div className="flex gap-2 mt-2">
          <select aria-label="Employee to add" className={inputCls} value={addUserId} onChange={(e) => setAddUserId(e.target.value)}>
            <option value="">Add an employee…</option>
            {employees.filter((e) => !memberIds.has(e.id)).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
          <button type="button" onClick={addMember} disabled={!addUserId} className="btn-primary h-10 px-4 rounded-lg text-xs font-semibold disabled:opacity-50">Add</button>
        </div>
      </div>
    </div>
  );
}

/**
 * Round-robin calling teams (upgrade spec section 3): who takes new leads and
 * calling tasks in turn, their availability and workload caps, and what
 * happens when nobody can take one.
 */
export default function CallingPoolsPage() {
  const showToast = useAppStore((s) => s.showToast);
  const permissions = useAppStore((s) => s.permissions) || [];
  const canEdit = ['manage_calling_pool', 'manage_pipeline', '*'].some((p) => permissions.includes(p));
  const canReport = ['view_calling_report', 'assign_task', 'manage_task_allocation', '*'].some((p) => permissions.includes(p));
  const teamMembers = useCrmStore((s) => s.teamMembers);
  const employees = useMemo(() => loadEmployees(), [teamMembers]); // eslint-disable-line react-hooks/exhaustive-deps

  const [pools, setPools] = useState([]);
  const [types, setTypes] = useState({ types: [], roles: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState(null);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [body, typeBody] = await Promise.all([listCallingPools(), getCallingPoolTaskTypes()]);
      setPools(body?.results || []);
      setTypes({ types: typeBody?.types || [], roles: typeBody?.roles || [] });
    } catch (err) {
      setError(describeError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const typeLabel = (key) => types.types.find((t) => t.key === key)?.label || key;

  async function handleSave() {
    if (!draft.name.trim()) {
      setFormError('Team name is required.');
      return;
    }
    setFormError('');
    setSaving(true);
    try {
      await saveCallingPool(toPayload(draft));
      setDraft(null);
      setFormError('');
      showToast?.('Calling pool saved.');
      await load();
    } catch (err) {
      setFormError(`Pool not saved — ${describeError(err)}`);
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete() {
    const pool = deleting;
    setDeleting(null);
    try {
      await deleteCallingPool(pool.id);
      showToast?.('Calling pool deleted.');
      await load();
    } catch (err) {
      showToast?.(`Pool not deleted — ${describeError(err)}`);
    }
  }

  return (
    <section className="w-full space-y-4">
      <PageHeader
        title="Calling Pools"
        breadcrumb={[{ label: 'CRM', path: '/crm/dashboard' }, { label: 'Task Allocation', path: '/crm/tasks/allocation' }, { label: 'Calling Pools' }]}
        actions={(
          <div className="flex items-center gap-2">
            {canReport && (
              <Link to="/crm/tasks/calling-report" className="btn-outline h-9 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5">
                <BarChart3 size={14} /> Calling Report
              </Link>
            )}
            <button type="button" onClick={load} className="btn-outline h-9 px-3 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5" aria-label="Refresh">
              <RotateCw size={14} />
            </button>
            {canEdit && (
              <button type="button" onClick={() => setDraft(emptyPool())} className="btn-primary h-9 px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5">
                <Plus size={15} strokeWidth={2.5} /> New Pool
              </button>
            )}
          </div>
        )}
      />

      <InfoBanner
        storageKey="callingPoolsInfoBannerV1"
        title="How round-robin allocation works"
        text="New leads and calling tasks go to the next member of the matching pool in order (E1, E2 … E5, then E1 again). Inactive, unavailable or ineligible members and members at their workload cap are skipped. Manual reassignment never changes the order."
      />

      {error && <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">{error}</p>}
      {loading && pools.length === 0 && <p className="text-sm text-muted">Loading pools…</p>}
      {!loading && pools.length === 0 && !error && (
        <div className="bg-card border border-border rounded-xl p-8 text-center">
          <Users size={22} className="mx-auto text-muted" />
          <p className="text-sm font-semibold text-text mt-2">No calling pools yet</p>
          <p className="text-xs text-muted mt-1">Without a pool, leads stay unassigned and generated tasks go to the team member with the fewest open tasks.</p>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {pools.map((pool) => (
          <div key={pool.id} className="bg-card border border-border rounded-xl shadow-xs p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-[15px] font-bold text-text truncate">{pool.name}</h2>
                  <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${pool.isActive ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-500 border-slate-200'}`}>
                    {pool.isActive ? 'Active' : 'Inactive'}
                  </span>
                </div>
                {pool.description && <p className="text-xs text-muted mt-0.5">{pool.description}</p>}
              </div>
              {canEdit && (
                <div className="flex items-center gap-1.5 shrink-0">
                  <button type="button" onClick={() => setDraft(toDraft(pool))} aria-label={`Edit ${pool.name}`} className="w-8 h-8 grid place-items-center border border-border rounded-lg text-muted hover:text-blue-600"><Pencil size={14} /></button>
                  <button type="button" onClick={() => setDeleting(pool)} aria-label={`Delete ${pool.name}`} className="w-8 h-8 grid place-items-center border border-border rounded-lg text-muted hover:text-rose-600"><Trash2 size={14} /></button>
                </div>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(pool.taskTypes || []).map((key) => (
                <span key={key} className="px-2 py-0.5 rounded-full bg-soft border border-border text-[11px] font-semibold text-text-secondary">{typeLabel(key)}</span>
              ))}
              {(pool.taskRoles || []).map((role) => (
                <span key={role} className="px-2 py-0.5 rounded-full bg-violet-50 border border-violet-200 text-[11px] font-semibold text-violet-700">Role: {role}</span>
              ))}
            </div>
            <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <div><dt className="text-muted">Next up</dt><dd className="font-semibold text-text">{pool.nextMember?.name || '—'}</dd></div>
              <div><dt className="text-muted">Workload cap</dt><dd className="font-semibold text-text">{pool.workloadCap ?? 'None'}</dd></div>
              <div><dt className="text-muted">Manager</dt><dd className="font-semibold text-text">{pool.managerName || '—'}</dd></div>
              <div><dt className="text-muted">Fallback</dt><dd className="font-semibold text-text">{pool.fallbackMode === 'manager' ? 'Pool manager' : 'Escalate'}</dd></div>
            </dl>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px] border-collapse">
                <thead>
                  <tr className="bg-table-head text-[11px] font-semibold text-text-secondary uppercase tracking-wider">
                    <th className="px-3 py-2">#</th>
                    <th className="px-3 py-2">Member</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2 text-right">Pending</th>
                    <th className="px-3 py-2 text-right">Cap</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {(pool.members || []).map((m, index) => (
                    <tr key={m.id} className={pool.nextMember?.id === m.id ? 'bg-blue-50/60' : ''}>
                      <td className="px-3 py-2 text-muted">{index + 1}</td>
                      <td className="px-3 py-2 font-medium text-text">
                        {m.userName}
                        {pool.lastMemberId === m.id && <span className="ml-2 text-[11px] text-muted">(last allocated)</span>}
                      </td>
                      <td className="px-3 py-2 text-xs">
                        {!m.isActive ? <span className="text-slate-500">Inactive</span>
                          : !m.isAvailable ? <span className="text-amber-700" title={m.availabilityNote}>Unavailable{m.availabilityNote ? ` — ${m.availabilityNote}` : ''}</span>
                          : <span className="text-emerald-700">Available</span>}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">{m.pendingCount}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{m.workloadCap ?? pool.workloadCap ?? '—'}</td>
                    </tr>
                  ))}
                  {(pool.members || []).length === 0 && (
                    <tr><td colSpan={5} className="px-3 py-3 text-xs text-muted">No members.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        ))}
      </div>

      <Modal
        isOpen={Boolean(draft)}
        onClose={() => { setDraft(null); setFormError(''); }}
        title={draft?.id ? 'Edit Calling Pool' : 'New Calling Pool'}
        size="lg"
        footer={(
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => { setDraft(null); setFormError(''); }} className="btn-outline h-9 px-4 rounded-xl text-xs font-semibold">Cancel</button>
            <button type="button" onClick={handleSave} disabled={saving} className="btn-primary h-9 px-4 rounded-xl text-xs font-semibold disabled:opacity-50">{saving ? 'Saving…' : 'Save Pool'}</button>
          </div>
        )}
      >
        {formError && (
          <div role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
            {formError}
          </div>
        )}
        {draft && <PoolEditor draft={draft} setDraft={setDraft} taskTypes={types.types} roles={types.roles} employees={employees} />}
      </Modal>

      <Modal
        isOpen={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title="Delete this calling pool?"
        footer={(
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setDeleting(null)} className="btn-outline h-9 px-4 rounded-xl text-xs font-semibold">Cancel</button>
            <button type="button" onClick={confirmDelete} className="h-9 px-4 rounded-xl text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white">Delete</button>
          </div>
        )}
      >
        <p className="text-[13px] text-text-secondary">New leads and tasks stop going to {deleting?.name}. Existing assignments and their history stay as they are.</p>
      </Modal>
    </section>
  );
}
