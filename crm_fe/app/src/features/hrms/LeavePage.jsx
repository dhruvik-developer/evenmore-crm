import React, { useEffect, useState, useCallback } from 'react';
import {
  Plus,
  Check,
  X,
  Ban,
  Settings,
  RefreshCw,
  Edit2,
} from 'lucide-react';
import PageHeader from '../../components/ui/PageHeader';
import Pagination from '../../components/ui/Pagination';
import { hrmsApi } from '../../services/hrmsApi';
import { useAppStore } from '../../stores/appStore';
import { canUse } from '../../utils/navAccess';
import { describeError } from '../../services/resourceSync';
import { useAsyncConfirm } from '../../components/ui/useAsyncConfirm';

const STATUS_BADGE = {
  Pending: 'bg-amber-500/12 text-amber-700 border-amber-500/25',
  Approved: 'bg-emerald-500/12 text-emerald-700 border-emerald-500/25',
  Rejected: 'bg-rose-500/12 text-rose-700 border-rose-500/25',
  Cancelled: 'bg-slate-500/12 text-slate-600 border-slate-500/25',
};

const inputCls =
  'h-9 px-3 bg-card border border-border rounded-lg text-[13px] text-text focus:outline-none focus:border-blue-500';

// `api.get` returns the parsed JSON body (no axios `{ data }` wrapper), but keep
// the `.data` fallback in case a caller hands us a wrapped response.
function extractRows(res) {
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.results)) return res.results;
  if (Array.isArray(res?.data?.results)) return res.data.results;
  if (Array.isArray(res?.data)) return res.data;
  return [];
}

function todayISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatDate(iso) {
  if (!iso) return '—';
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return y && m && d ? `${d}/${m}/${y}` : iso;
}

export default function LeavePage() {
  const permissions = useAppStore((s) => s.permissions) || [];
  const currentUser = useAppStore((s) => s.currentUser);
  const showToast = useAppStore((s) => s.showToast);
  const { prompt, dialog } = useAsyncConfirm();

  const canApprove = canUse(['approve_leave'], permissions);
  const canManageTypes = canUse(['manage_leave_types'], permissions);

  const [tab, setTab] = useState('requests');
  const [statusFilter, setStatusFilter] = useState('');
  const [leaves, setLeaves] = useState([]);
  const [leaveTypes, setLeaveTypes] = useState([]);
  const [balances, setBalances] = useState([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const [applyOpen, setApplyOpen] = useState(false);
  const [applyForm, setApplyForm] = useState({
    leaveTypeId: '',
    fromDate: todayISO(),
    toDate: todayISO(),
    isHalfDay: false,
    halfDaySession: 'First Half',
    reason: '',
  });
  const [applying, setApplying] = useState(false);

  const [typeModalOpen, setTypeModalOpen] = useState(false);
  const [editingType, setEditingType] = useState(null);
  const [typeForm, setTypeForm] = useState({
    name: '',
    code: '',
    annualQuota: 12,
    isPaid: true,
    carryForward: false,
    maxCarryForward: 0,
    color: '#6366f1',
    description: '',
  });
  const [savingType, setSavingType] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [typesRes, balRes, reqRes] = await Promise.all([
        hrmsApi.listLeaveTypes(),
        hrmsApi.listLeaveBalances({ year: new Date().getFullYear() }),
        hrmsApi.listLeaves(statusFilter ? { status: statusFilter } : {}),
      ]);
      const types = extractRows(typesRes);
      setLeaveTypes(types);
      setBalances(extractRows(balRes));
      setLeaves(extractRows(reqRes));
      setApplyForm((prev) => ({
        ...prev,
        leaveTypeId:
          prev.leaveTypeId && types.some((t) => String(t.id) === String(prev.leaveTypeId))
            ? prev.leaveTypeId
            : types[0]?.id || '',
      }));
    } catch (err) {
      showToast?.(describeError(err, 'Failed to load leave data'), 'error');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, showToast]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const totalPages = Math.max(1, Math.ceil(leaves.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageLeaves = leaves.slice((safePage - 1) * pageSize, safePage * pageSize);

  useEffect(() => { setPage(1); }, [statusFilter, pageSize]);
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);

  const handleApplyLeave = async (e) => {
    e.preventDefault();
    setApplying(true);
    try {
      await hrmsApi.applyLeave({
        ...applyForm,
        toDate: applyForm.isHalfDay ? applyForm.fromDate : applyForm.toDate,
      });
      showToast?.('Leave request submitted');
      setApplyOpen(false);
      setApplyForm((prev) => ({ ...prev, reason: '', isHalfDay: false }));
      loadAll();
    } catch (err) {
      showToast?.(describeError(err, 'Failed to submit leave request'), 'error');
    } finally {
      setApplying(false);
    }
  };

  const handleAction = async (id, actionType) => {
    let remark = '';
    if (actionType === 'reject') {
      const reason = await prompt({
        title: 'Reject leave request',
        message: 'The employee will see this reason on their leave request.',
        label: 'Reason for rejection',
        optionalHint: true,
        placeholder: 'e.g. Team is short-staffed on these dates',
        confirmLabel: 'Reject',
        danger: true,
      });
      if (reason === null) return; // cancelled
      remark = reason;
    }
    try {
      if (actionType === 'approve') await hrmsApi.approveLeave(id, remark);
      if (actionType === 'reject') await hrmsApi.rejectLeave(id, remark);
      if (actionType === 'cancel') await hrmsApi.cancelLeave(id, remark);
      showToast?.(`Leave ${actionType}d`);
      loadAll();
    } catch (err) {
      showToast?.(describeError(err, `Failed to ${actionType} leave`), 'error');
    }
  };

  const openTypeModal = (lt = null) => {
    setEditingType(lt);
    if (lt) {
      setTypeForm({
        name: lt.name || '',
        code: lt.code || '',
        annualQuota: lt.annualQuota ?? 12,
        isPaid: Boolean(lt.isPaid),
        carryForward: Boolean(lt.carryForward),
        maxCarryForward: lt.maxCarryForward ?? 0,
        color: lt.color || '#6366f1',
        description: lt.description || '',
      });
    } else {
      setTypeForm({
        name: '',
        code: '',
        annualQuota: 12,
        isPaid: true,
        carryForward: false,
        maxCarryForward: 0,
        color: '#6366f1',
        description: '',
      });
    }
    setTypeModalOpen(true);
  };

  const handleSaveType = async (e) => {
    e.preventDefault();
    setSavingType(true);
    try {
      const saved = editingType
        ? await hrmsApi.updateLeaveType(editingType.id, typeForm)
        : await hrmsApi.createLeaveType(typeForm);
      const record = saved?.id ? saved : saved?.data?.id ? saved.data : null;
      if (record) {
        // Show the saved type immediately, even before the reload lands.
        setLeaveTypes((prev) => {
          const exists = prev.some((t) => String(t.id) === String(record.id));
          return exists
            ? prev.map((t) => (String(t.id) === String(record.id) ? { ...t, ...record } : t))
            : [...prev, record];
        });
      }
      showToast?.(editingType ? 'Leave type updated' : 'Leave type created');
      setTypeModalOpen(false);
      await loadAll();
    } catch (err) {
      showToast?.(describeError(err, 'Failed to save leave type'), 'error');
    } finally {
      setSavingType(false);
    }
  };

  return (
    <section className="w-full space-y-4">
      <PageHeader
        title="Leave Management"
        subtitle="Track leave balances, apply for time off, and manage team approvals"
        breadcrumb={[
          { label: 'HR', path: '/hrms/leave' },
          { label: 'Leave' },
        ]}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={loadAll}
              className="btn-outline h-9 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <RefreshCw size={14} /> Refresh
            </button>
            <button
              type="button"
              onClick={() => setApplyOpen(true)}
              className="btn-primary h-9 px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Plus size={14} /> Apply Leave
            </button>
          </div>
        }
      />

      {/* Balance Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {balances.map((b) => (
          <div
            key={b.id}
            className="bg-card border border-border rounded-2xl p-4 shadow-sm"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span
                  className="w-2.5 h-2.5 rounded-full"
                  style={{ backgroundColor: b.leaveTypeColor || '#6366f1' }}
                />
                <span className="text-xs font-bold text-text">{b.leaveTypeName}</span>
              </div>
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-black/[0.04] text-muted">
                {b.leaveTypeCode}
              </span>
            </div>
            <div className="mt-3 flex items-baseline justify-between">
              <div>
                {b.isPaid === false || /without pay|\blwp\b/i.test(String(b.name || b.code || '')) ? (
                  <>
                    <span className="text-lg font-bold text-text">Unlimited</span>
                    <span className="text-[11px] text-muted ml-1">(Unpaid)</span>
                  </>
                ) : (
                  <>
                    <span className="text-2xl font-bold text-text">{b.available}</span>
                    <span className="text-[11px] text-muted ml-1">days left</span>
                  </>
                )}
              </div>
              <div className="text-[11px] text-muted text-right space-x-2">
                <span>Used: <strong className="text-text">{b.used}</strong></span>
                <span>Pending: <strong className="text-amber-600">{b.pending}</strong></span>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Tabs */}
      <div className="flex items-center justify-between border-b border-border">
        <div className="flex gap-5">
          <button
            type="button"
            onClick={() => setTab('requests')}
            className={`pb-2.5 text-xs font-semibold border-b-2 cursor-pointer transition ${
              tab === 'requests'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-muted hover:text-text'
            }`}
          >
            Leave Requests
          </button>
          <button
            type="button"
            onClick={() => setTab('types')}
            className={`pb-2.5 text-xs font-semibold border-b-2 cursor-pointer transition flex items-center gap-1.5 ${
              tab === 'types'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-muted hover:text-text'
            }`}
          >
            <Settings size={13} /> Leave Types
          </button>
        </div>
        {tab === 'requests' && (
          <select
            aria-label="Filter leave requests by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className={`${inputCls} mb-2`}
          >
            <option value="">All Statuses</option>
            <option value="Pending">Pending</option>
            <option value="Approved">Approved</option>
            <option value="Rejected">Rejected</option>
            <option value="Cancelled">Cancelled</option>
          </select>
        )}
        {tab === 'types' && canManageTypes && (
          <button
            type="button"
            onClick={() => openTypeModal(null)}
            className="btn-primary h-8 px-3 rounded-xl text-xs font-semibold inline-flex items-center gap-1 mb-2"
          >
            <Plus size={13} /> Add Leave Type
          </button>
        )}
      </div>

      {/* Tab Content */}
      {tab === 'requests' ? (
        <div className="bg-card border border-border rounded-2xl shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
            <thead className="bg-black/[0.02] border-b border-border text-muted uppercase text-[11px]">
              <tr>
                <th className="px-4 py-3 font-semibold">Staff</th>
                <th className="px-4 py-3 font-semibold">Leave Type</th>
                <th className="px-4 py-3 font-semibold">Dates</th>
                <th className="px-4 py-3 font-semibold text-center">Days</th>
                <th className="px-4 py-3 font-semibold">Reason</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-muted">
                    Loading leave requests...
                  </td>
                </tr>
              ) : leaves.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-muted">
                    No leave requests found.
                  </td>
                </tr>
              ) : (
                pageLeaves.map((row) => {
                  const isOwn = row.userId === currentUser?.id;
                  return (
                    <tr key={row.id} className="hover:bg-black/[0.02]">
                      <td className="px-4 py-3">
                        <p className="font-semibold text-text">{row.employeeName}</p>
                        <p className="text-[11px] text-muted">{row.department || row.employeeEmail}</p>
                      </td>
                      <td className="px-4 py-3">
                        <span className="inline-flex items-center gap-1.5 font-medium text-text">
                          <span
                            className="w-2 h-2 rounded-full"
                            style={{ backgroundColor: row.leaveTypeColor || '#6366f1' }}
                          />
                          {row.leaveTypeName}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-text">
                        {formatDate(row.fromDate)}
                        {row.fromDate !== row.toDate && ` – ${formatDate(row.toDate)}`}
                        {row.isHalfDay && (
                          <span className="ml-1 text-[10px] text-blue-600 font-semibold">
                            ({row.halfDaySession || 'Half Day'})
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-center font-semibold text-text">{row.days}</td>
                      <td className="px-4 py-3 text-muted max-w-[220px] truncate" title={row.reason || ''}>
                        {row.reason || '—'}
                      </td>
                      <td className="px-4 py-3">
                        <span className={`inline-block px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${STATUS_BADGE[row.status] || ''}`}>
                          {row.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right space-x-1">
                        {canApprove && row.status === 'Pending' && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleAction(row.id, 'approve')}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold cursor-pointer"
                            >
                              <Check size={12} /> Approve
                            </button>
                            <button
                              type="button"
                              onClick={() => handleAction(row.id, 'reject')}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold cursor-pointer"
                            >
                              <X size={12} /> Reject
                            </button>
                          </>
                        )}
                        {(isOwn || canApprove) && (row.status === 'Pending' || row.status === 'Approved') && (
                          <button
                            type="button"
                            onClick={() => handleAction(row.id, 'cancel')}
                            className="btn-outline inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold"
                          >
                            <Ban size={12} /> Cancel
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
            </table>
          </div>

          <div className="border-t border-border-subtle px-3">
            <Pagination
              total={leaves.length}
              page={safePage}
              pageSize={pageSize}
              pageSizeOptions={[10, 20, 50, 100]}
              onPageSizeChange={(sz) => { setPageSize(sz); setPage(1); }}
              onChange={setPage}
            />
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {!loading && leaveTypes.length === 0 && (
            <div className="col-span-full bg-card border border-dashed border-border rounded-2xl p-8 text-center space-y-2">
              <p className="text-sm font-semibold text-text">No leave types yet</p>
              <p className="text-xs text-muted">
                {canManageTypes
                  ? 'Create a leave type (e.g. Casual Leave, Sick Leave) so staff can apply for leave.'
                  : 'Ask an HR admin to set up leave types before applying for leave.'}
              </p>
              {canManageTypes && (
                <button
                  type="button"
                  onClick={() => openTypeModal(null)}
                  className="btn-primary h-8 px-3 rounded-xl text-xs font-semibold inline-flex items-center gap-1"
                >
                  <Plus size={13} /> Add Leave Type
                </button>
              )}
            </div>
          )}
          {leaveTypes.map((lt) => (
            <div
              key={lt.id}
              className="bg-card border border-border rounded-2xl p-4 space-y-2 shadow-sm"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: lt.color || '#6366f1' }} />
                  <h3 className="text-sm font-bold text-text">{lt.name}</h3>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-black/[0.04] text-muted">
                    {lt.code}
                  </span>
                </div>
                {canManageTypes && (
                  <button
                    type="button"
                    onClick={() => openTypeModal(lt)}
                    className="p-1.5 rounded-lg hover:bg-black/[0.05] text-muted hover:text-blue-600 cursor-pointer"
                  >
                    <Edit2 size={14} />
                  </button>
                )}
              </div>
              <p className="text-xs text-muted">{lt.description || 'No description'}</p>
              <div className="flex flex-wrap gap-3 pt-2 text-[11px] text-muted">
                <span>Annual Quota: <strong className="text-text">{lt.annualQuota} days</strong></span>
                <span>{lt.isPaid ? 'Paid' : 'Unpaid'}</span>
                {lt.carryForward && <span>Carry Forward: up to {lt.maxCarryForward}d</span>}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Apply Leave Modal */}
      {applyOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Apply for Leave"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-md rounded-2xl bg-card border border-border shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <h3 className="text-sm font-bold text-text">Apply for Leave</h3>
              <button type="button" onClick={() => setApplyOpen(false)} className="text-muted hover:text-text cursor-pointer">
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleApplyLeave} className="p-5 space-y-4 text-xs">
              <div>
                <label className="block font-semibold text-text mb-1">Leave Type</label>
                <select
                  required
                  value={applyForm.leaveTypeId}
                  onChange={(e) => setApplyForm({ ...applyForm, leaveTypeId: e.target.value })}
                  className={`${inputCls} w-full`}
                >
                  {leaveTypes.length === 0 && <option value="">No leave types configured</option>}
                  {leaveTypes.map((lt) => (
                    <option key={lt.id} value={lt.id}>{lt.name} ({lt.code})</option>
                  ))}
                </select>
              </div>
              <label className="flex items-center gap-2 font-medium text-text cursor-pointer">
                <input
                  type="checkbox"
                  checked={applyForm.isHalfDay}
                  onChange={(e) => setApplyForm({ ...applyForm, isHalfDay: e.target.checked })}
                />
                Half Day Leave
              </label>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-text mb-1">From Date</label>
                  <input
                    type="date"
                    required
                    value={applyForm.fromDate}
                    onChange={(e) => setApplyForm({ ...applyForm, fromDate: e.target.value })}
                    className={`${inputCls} w-full`}
                  />
                </div>
                {applyForm.isHalfDay ? (
                  <div>
                    <label className="block font-semibold text-text mb-1">Session</label>
                    <select
                      value={applyForm.halfDaySession}
                      onChange={(e) => setApplyForm({ ...applyForm, halfDaySession: e.target.value })}
                      className={`${inputCls} w-full`}
                    >
                      <option value="First Half">First Half</option>
                      <option value="Second Half">Second Half</option>
                    </select>
                  </div>
                ) : (
                  <div>
                    <label className="block font-semibold text-text mb-1">To Date</label>
                    <input
                      type="date"
                      required
                      min={applyForm.fromDate}
                      value={applyForm.toDate}
                      onChange={(e) => setApplyForm({ ...applyForm, toDate: e.target.value })}
                      className={`${inputCls} w-full`}
                    />
                  </div>
                )}
              </div>
              <div>
                <label className="block font-semibold text-text mb-1">Reason</label>
                <textarea
                  rows={3}
                  required
                  value={applyForm.reason}
                  onChange={(e) => setApplyForm({ ...applyForm, reason: e.target.value })}
                  placeholder="Briefly explain the reason for leave..."
                  className="w-full px-3 py-2 bg-card border border-border rounded-lg text-[13px] text-text focus:outline-none focus:border-blue-500"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setApplyOpen(false)}
                  className="btn-outline h-9 px-4 rounded-xl text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={applying}
                  className="btn-primary h-9 px-4 rounded-xl text-xs font-semibold disabled:opacity-50"
                >
                  {applying ? 'Submitting...' : 'Submit Request'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Leave Type Modal */}
      {typeModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={editingType ? 'Edit Leave Type' : 'New Leave Type'}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-md rounded-2xl bg-card border border-border shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <h3 className="text-sm font-bold text-text">
                {editingType ? 'Edit Leave Type' : 'New Leave Type'}
              </h3>
              <button type="button" aria-label="Close" onClick={() => setTypeModalOpen(false)} className="text-muted hover:text-text cursor-pointer">
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleSaveType} className="p-5 space-y-4 text-xs">
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className="block font-semibold text-text mb-1">Name</label>
                  <input
                    type="text"
                    required
                    value={typeForm.name}
                    onChange={(e) => setTypeForm({ ...typeForm, name: e.target.value })}
                    className={`${inputCls} w-full`}
                  />
                </div>
                <div>
                  <label className="block font-semibold text-text mb-1">Code</label>
                  <input
                    type="text"
                    required
                    value={typeForm.code}
                    onChange={(e) => setTypeForm({ ...typeForm, code: e.target.value.toUpperCase() })}
                    className={`${inputCls} w-full`}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-text mb-1">Annual Quota (days)</label>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    required
                    value={typeForm.annualQuota}
                    onChange={(e) => setTypeForm({ ...typeForm, annualQuota: Number(e.target.value) })}
                    className={`${inputCls} w-full`}
                  />
                </div>
                <div>
                  <label className="block font-semibold text-text mb-1">Badge Color</label>
                  <input
                    type="color"
                    value={typeForm.color}
                    onChange={(e) => setTypeForm({ ...typeForm, color: e.target.value })}
                    className="w-full h-9 rounded-lg border border-border bg-card cursor-pointer"
                  />
                </div>
              </div>
              <div className="flex items-center gap-4">
                <label className="flex items-center gap-2 text-text cursor-pointer">
                  <input
                    type="checkbox"
                    checked={typeForm.isPaid}
                    onChange={(e) => setTypeForm({ ...typeForm, isPaid: e.target.checked })}
                  />
                  Paid Leave
                </label>
                <label className="flex items-center gap-2 text-text cursor-pointer">
                  <input
                    type="checkbox"
                    checked={typeForm.carryForward}
                    onChange={(e) => setTypeForm({ ...typeForm, carryForward: e.target.checked })}
                  />
                  Carry Forward
                </label>
              </div>
              <div>
                <label className="block font-semibold text-text mb-1">Description</label>
                <textarea
                  rows={2}
                  value={typeForm.description}
                  onChange={(e) => setTypeForm({ ...typeForm, description: e.target.value })}
                  className="w-full px-3 py-2 bg-card border border-border rounded-lg text-[13px] text-text focus:outline-none focus:border-blue-500"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setTypeModalOpen(false)}
                  className="btn-outline h-9 px-4 rounded-xl text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingType}
                  className="btn-primary h-9 px-4 rounded-xl text-xs font-semibold disabled:opacity-50"
                >
                  {savingType ? 'Saving...' : 'Save'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {dialog}
    </section>
  );
}
