import { useEffect, useMemo, useState } from 'react';
import { Building2, Pencil, Plus, Power, RotateCcw, Search, Trash2 } from 'lucide-react';
import PageHeader from '../../components/ui/PageHeader';
import Modal from '../../components/ui/Modal';
import Pagination from '../../components/ui/Pagination';
import { useAsyncConfirm } from '../../components/ui/useAsyncConfirm';
import { useAppStore } from '../../stores/appStore';
import { useDepartmentStore } from '../../stores/departmentStore';
import { describeError } from '../../services/resourceSync';
import { useCanManageDepartments } from './departments/DepartmentSelect';

const EMPTY_FORM = { name: '', description: '', isActive: true };
const FIELD = 'w-full px-3 py-2 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-500 text-slate-800 text-xs';

/**
 * Administration -> Departments: the tenant's managed department list that the
 * user form, Tasks Master, stage tasks and task allocation pick from.
 */
export default function DepartmentsPage() {
  const departments = useDepartmentStore((s) => s.departments);
  const status = useDepartmentStore((s) => s.status);
  const loadError = useDepartmentStore((s) => s.error);
  const load = useDepartmentStore((s) => s.load);
  const createDepartment = useDepartmentStore((s) => s.createDepartment);
  const updateDepartment = useDepartmentStore((s) => s.updateDepartment);
  const deleteDepartment = useDepartmentStore((s) => s.deleteDepartment);
  const showToast = useAppStore((s) => s.showToast);
  const canManage = useCanManageDepartments();
  const { confirm, dialog } = useAsyncConfirm();

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('All');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => { load({ force: true }); }, [load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return departments.filter((d) => {
      if (statusFilter !== 'All' && d.status !== statusFilter) return false;
      if (!q) return true;
      return d.name.toLowerCase().includes(q) || String(d.description || '').toLowerCase().includes(q);
    });
  }, [departments, search, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageItems = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

  useEffect(() => { setPage(1); }, [search, statusFilter, pageSize]);
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);

  function openCreate() {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setFormError('');
    setModalOpen(true);
  }

  function openEdit(dept) {
    setEditingId(dept.id);
    setForm({ name: dept.name, description: dept.description || '', isActive: dept.isActive });
    setFormError('');
    setModalOpen(true);
  }

  function closeModal() {
    if (busy) return;
    setModalOpen(false);
    setFormError('');
  }

  async function submit(e) {
    e?.preventDefault?.();
    const name = form.name.trim();
    if (!name) { setFormError('Department name is required.'); return; }
    setBusy(true);
    setFormError('');
    try {
      if (editingId) {
        await updateDepartment(editingId, { name, description: form.description.trim(), isActive: form.isActive });
        showToast(`Department "${name}" updated`);
      } else {
        await createDepartment({ name, description: form.description.trim(), isActive: form.isActive });
        showToast(`Department "${name}" created`);
      }
      setModalOpen(false);
    } catch (err) {
      setFormError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(dept) {
    try {
      await updateDepartment(dept.id, { isActive: !dept.isActive });
      showToast(`Department "${dept.name}" ${dept.isActive ? 'deactivated' : 'activated'}`);
    } catch (err) {
      showToast(describeError(err), { type: 'error' });
    }
  }

  async function remove(dept) {
    const ok = await confirm({
      title: 'Delete department?',
      message: dept.userCount
        ? `"${dept.name}" still has ${dept.userCount} user${dept.userCount === 1 ? '' : 's'}. Move them to another department first, or deactivate it instead.`
        : `"${dept.name}" will be removed from every department list.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteDepartment(dept.id);
      showToast(`Department "${dept.name}" deleted`);
    } catch (err) {
      showToast(describeError(err), { type: 'error' });
    }
  }

  return (
    <section className="space-y-4">
      <PageHeader
        title="Departments"
        subtitle="Create and maintain the departments offered on users, task masters, stage tasks and task allocation."
        actions={canManage ? (
          <button type="button" onClick={openCreate} className="btn-primary h-9 px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5">
            <Plus size={14} /> Add Department
          </button>
        ) : null}
      />

      <div className="bg-card border border-border rounded-2xl shadow-xs overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 p-3 border-b border-border">
          <div className="relative flex-1 min-w-0">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search departments..."
              aria-label="Search departments"
              className="h-9 w-full pl-8 pr-3 bg-card border border-border rounded-lg text-xs text-text focus:outline-none focus:border-primary"
            />
          </div>
          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-9 px-2.5 bg-card border border-border rounded-lg text-xs text-text focus:outline-none focus:border-primary cursor-pointer"
          >
            <option value="All">All Status</option>
            <option value="Active">Active</option>
            <option value="Inactive">Inactive</option>
          </select>
          <button
            type="button"
            onClick={() => { setSearch(''); setStatusFilter('All'); load({ force: true }); }}
            className="btn-outline h-9 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5"
          >
            <RotateCcw size={13} /> Refresh
          </button>
        </div>

        {status === 'error' && (
          <p className="px-4 py-2 text-xs font-semibold text-rose-600 bg-rose-50 border-b border-rose-100" role="alert">
            Could not load departments — {loadError}
          </p>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse min-w-[640px]">
            <thead>
              <tr className="border-b border-border bg-table-head text-[11px] font-semibold text-text-secondary uppercase tracking-wider whitespace-nowrap">
                <th className="px-4 py-3">Department</th>
                <th className="px-3 py-3">Description</th>
                <th className="px-3 py-3 text-right">Users</th>
                <th className="px-3 py-3">Status</th>
                {canManage && <th className="px-4 py-3 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {pageItems.map((d) => (
                <tr key={d.id} className="hover:bg-card-hover transition">
                  <td className="px-4 py-3">
                    <span className="inline-flex items-center gap-2 font-bold text-slate-800">
                      <Building2 size={14} className="text-slate-400" /> {d.name}
                    </span>
                  </td>
                  <td className="px-3 py-3 text-slate-600 max-w-[320px] truncate" title={d.description || ''}>{d.description || '—'}</td>
                  <td className="px-3 py-3 text-right tabular-nums text-slate-700">{d.userCount}</td>
                  <td className="px-3 py-3">
                    <span className={`inline-flex px-2 py-0.5 rounded-full border text-[11px] font-semibold ${d.isActive ? 'bg-emerald-50 text-emerald-700 border-emerald-100' : 'bg-slate-100 text-slate-500 border-slate-200'}`}>
                      {d.status}
                    </span>
                  </td>
                  {canManage && (
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button type="button" onClick={() => openEdit(d)} title="Edit" aria-label={`Edit ${d.name}`} className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50">
                          <Pencil size={14} />
                        </button>
                        <button type="button" onClick={() => toggleActive(d)} title={d.isActive ? 'Deactivate' : 'Activate'} aria-label={`${d.isActive ? 'Deactivate' : 'Activate'} ${d.name}`} className={`p-1.5 rounded-lg hover:bg-slate-100 ${d.isActive ? 'text-amber-600' : 'text-emerald-600'}`}>
                          <Power size={14} />
                        </button>
                        <button type="button" onClick={() => remove(d)} title="Delete" aria-label={`Delete ${d.name}`} className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50">
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
              {pageItems.length === 0 && (
                <tr>
                  <td colSpan={canManage ? 5 : 4} className="px-4 py-10 text-center">
                    <p className="text-sm font-semibold text-text">
                      {status === 'loading' ? 'Loading departments...' : 'No departments found'}
                    </p>
                    {status !== 'loading' && canManage && departments.length === 0 && (
                      <p className="text-xs text-muted mt-1">Add your first department to use it on users and tasks.</p>
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="border-t border-border-subtle px-3">
          <Pagination
            total={filtered.length}
            page={safePage}
            pageSize={pageSize}
            pageSizeOptions={[10, 20, 50, 100]}
            onPageSizeChange={(size) => setPageSize(size)}
            onChange={setPage}
          />
        </div>
      </div>

      <Modal
        isOpen={modalOpen}
        onClose={closeModal}
        title={editingId ? 'Edit Department' : 'Add Department'}
        footer={(
          <>
            <button type="button" onClick={closeModal} disabled={busy} className="btn-outline h-9 px-4 rounded-xl text-xs font-semibold">Cancel</button>
            <button type="submit" form="department-form" disabled={busy} className="btn-primary h-9 px-4 rounded-xl text-xs font-semibold">
              {busy ? 'Saving…' : editingId ? 'Save' : 'Create'}
            </button>
          </>
        )}
      >
        <form id="department-form" onSubmit={submit} className="space-y-3 text-xs">
          <div>
            <label htmlFor="department-name" className="block font-semibold text-slate-700 mb-1">
              Department Name <span className="text-rose-500">*</span>
            </label>
            <input
              id="department-name"
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              maxLength={80}
              autoFocus
              className={FIELD}
            />
          </div>
          <div>
            <label htmlFor="department-description" className="block font-semibold text-slate-700 mb-1">Description</label>
            <textarea
              id="department-description"
              rows={3}
              value={form.description}
              onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              className={FIELD}
            />
          </div>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={form.isActive}
              onChange={(e) => setForm((f) => ({ ...f, isActive: e.target.checked }))}
              className="w-4 h-4 rounded border-slate-300"
            />
            <span className="font-semibold text-slate-700">Active</span>
          </label>
          {editingId && (
            <p className="text-[11px] text-slate-500">Renaming updates every user and task that uses this department.</p>
          )}
          {formError && <p className="text-rose-600 font-semibold" role="alert">{formError}</p>}
        </form>
      </Modal>
      {dialog}
    </section>
  );
}
