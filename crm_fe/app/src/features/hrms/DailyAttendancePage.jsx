import React, { useEffect, useState, useCallback } from 'react';
import {
  Clock,
  Coffee,
  LogIn,
  LogOut,
  MapPin,
  Play,
  Search,
  Plus,
  Calendar,
  CheckCircle2,
  AlertTriangle,
  Users,
  X,
  Edit2,
  RefreshCw,
} from 'lucide-react';
import PageHeader from '../../components/ui/PageHeader';
import KpiCard from '../../components/ui/KpiCard';
import Pagination from '../../components/ui/Pagination';
import { hrmsApi } from '../../services/hrmsApi';
import { useAppStore } from '../../stores/appStore';
import { canUse, isTenantAdmin } from '../../utils/navAccess';
import { describeError } from '../../services/resourceSync';
import { ATTENDANCE_UPDATED_EVENT } from '../../components/layout/TopbarPunchWidget';

const STATUS_STYLES = {
  Present: 'bg-emerald-500/12 text-emerald-700 border-emerald-500/25',
  Late: 'bg-amber-500/12 text-amber-700 border-amber-500/25',
  'Half Day': 'bg-sky-500/12 text-sky-700 border-sky-500/25',
  Absent: 'bg-rose-500/12 text-rose-700 border-rose-500/25',
  'On Leave': 'bg-purple-500/12 text-purple-700 border-purple-500/25',
};

const inputCls =
  'h-9 px-3 bg-card border border-border rounded-lg text-[13px] text-text focus:outline-none focus:border-blue-500';

function formatTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatDate(iso) {
  if (!iso) return '—';
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return y && m && d ? `${d}/${m}/${y}` : iso;
}

function todayISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatDuration(minutes) {
  const total = Math.max(0, Math.floor(Number(minutes) || 0));
  const hrs = Math.floor(total / 60);
  const mins = total % 60;
  return `${String(hrs).padStart(2, '0')}h ${String(mins).padStart(2, '0')}m`;
}

function computeBreakMs(record, nowMs) {
  const breaks = Array.isArray(record?.breaks) ? record.breaks : [];
  let totalMs = 0;
  for (const br of breaks) {
    if (!br?.breakIn) continue;
    const start = new Date(br.breakIn).getTime();
    const end = br.breakOut ? new Date(br.breakOut).getTime() : nowMs;
    if (!Number.isNaN(start) && !Number.isNaN(end) && end > start) {
      totalMs += end - start;
    }
  }
  return totalMs;
}

function computeBreakMinutes(record, nowMs) {
  const breaks = Array.isArray(record?.breaks) ? record.breaks : [];
  if (breaks.length === 0 && record?.breakMinutes != null) {
    return Math.max(0, Number(record.breakMinutes) || 0);
  }
  return Math.max(0, Math.floor(computeBreakMs(record, nowMs) / 60000));
}

function computeLiveMinutes(record, nowMs) {
  if (!record?.checkIn) return 0;
  if (record.checkOut) {
    if (record.workingMinutes != null) return Number(record.workingMinutes) || 0;
    const grossMs = new Date(record.checkOut).getTime() - new Date(record.checkIn).getTime();
    const breakMs = computeBreakMs(record, new Date(record.checkOut).getTime());
    return Math.max(0, Math.floor((grossMs - breakMs) / 60000));
  }
  const grossMs = nowMs - new Date(record.checkIn).getTime();
  const breakMs = computeBreakMs(record, nowMs);
  return Math.max(0, Math.floor((grossMs - breakMs) / 60000));
}

function toTimeInputValue(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function combineDateAndTime(dateStr, timeStr) {
  if (!dateStr || !timeStr) return null;
  const d = new Date(`${dateStr}T${timeStr}:00`);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

export default function DailyAttendancePage() {
  const permissions = useAppStore((s) => s.permissions) || [];
  const currentUser = useAppStore((s) => s.currentUser);
  const showToast = useAppStore((s) => s.showToast);
  const canManageTeam = isTenantAdmin(currentUser) || canUse(['view_team_attendance', 'manage_attendance'], permissions);

  const [nowClock, setNowClock] = useState(() => new Date());
  const [todayRecord, setTodayRecord] = useState(null);
  const [workLocation, setWorkLocation] = useState('Office');
  const [punchNotes, setPunchNotes] = useState('');
  const [punchBusy, setPunchBusy] = useState(false);

  const [records, setRecords] = useState([]);
  const [aggregates, setAggregates] = useState({});
  const [loading, setLoading] = useState(true);
  const [dateFilter, setDateFilter] = useState(todayISO);
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const [staffList, setStaffList] = useState([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingRow, setEditingRow] = useState(null);
  const [form, setForm] = useState({
    userId: '',
    date: todayISO(),
    checkInTime: '',
    checkOutTime: '',
    status: 'Present',
    workLocation: 'Office',
    notes: '',
  });
  const [savingModal, setSavingModal] = useState(false);
  const [modalError, setModalError] = useState('');

  useEffect(() => {
    const id = setInterval(() => setNowClock(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  const loadToday = useCallback(async () => {
    try {
      const res = await hrmsApi.getTodayAttendance();
      const record = res?.record !== undefined ? res.record : res?.data?.record;
      setTodayRecord(record || null);
    } catch {
      // ignore if user lacks mark_attendance
    }
  }, []);

  const loadRecords = useCallback(async () => {
    setLoading(true);
    try {
      const params = {};
      if (dateFilter) params.date = dateFilter;
      if (statusFilter) params.status = statusFilter;
      if (search.trim()) params.search = search.trim();
      const res = await hrmsApi.listAttendance(params);
      setRecords(res?.results ?? res?.data?.results ?? []);
      setAggregates(res?.aggregates ?? res?.data?.aggregates ?? {});
    } catch (err) {
      showToast?.(describeError(err, 'Failed to load attendance'), 'error');
    } finally {
      setLoading(false);
    }
  }, [dateFilter, statusFilter, search, showToast]);

  useEffect(() => {
    loadToday();
  }, [loadToday]);

  useEffect(() => {
    loadRecords();
  }, [loadRecords]);

  useEffect(() => {
    const onUpdated = () => {
      loadToday();
      loadRecords();
    };
    window.addEventListener(ATTENDANCE_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(ATTENDANCE_UPDATED_EVENT, onUpdated);
  }, [loadToday, loadRecords]);

  useEffect(() => {
    if (!canManageTeam) return;
    hrmsApi.listStaff().then((res) => {
      setStaffList(res?.results ?? res?.data?.results ?? []);
    }).catch(() => {});
  }, [canManageTeam]);

  const handleCheckIn = async () => {
    setPunchBusy(true);
    try {
      const res = await hrmsApi.checkIn({ workLocation, notes: punchNotes });
      const record = res?.data && res.data.id ? res.data : res;
      setTodayRecord(record || null);
      setPunchNotes('');
      showToast?.('Checked in successfully');
      loadRecords();
      window.dispatchEvent(new CustomEvent(ATTENDANCE_UPDATED_EVENT));
    } catch (err) {
      if (err?.payload?.code === 'ALREADY_CHECKED_IN') {
        await loadToday();
        loadRecords();
        window.dispatchEvent(new CustomEvent(ATTENDANCE_UPDATED_EVENT));
      } else {
        showToast?.(describeError(err, 'Check-in failed'), 'error');
      }
    } finally {
      setPunchBusy(false);
    }
  };

  const handleCheckOut = async () => {
    setPunchBusy(true);
    try {
      const res = await hrmsApi.checkOut({ notes: punchNotes });
      const record = res?.data && res.data.id ? res.data : res;
      setTodayRecord(record || null);
      setPunchNotes('');
      showToast?.('Checked out successfully');
      loadRecords();
      window.dispatchEvent(new CustomEvent(ATTENDANCE_UPDATED_EVENT));
    } catch (err) {
      if (err?.payload?.code === 'ALREADY_CHECKED_OUT' || err?.payload?.code === 'ON_BREAK') {
        await loadToday();
        loadRecords();
        window.dispatchEvent(new CustomEvent(ATTENDANCE_UPDATED_EVENT));
        if (err?.payload?.code === 'ON_BREAK') {
          showToast?.(describeError(err, 'Please break out before checking out'), 'error');
        }
      } else {
        showToast?.(describeError(err, 'Check-out failed'), 'error');
      }
    } finally {
      setPunchBusy(false);
    }
  };

  const handleBreakIn = async () => {
    setPunchBusy(true);
    try {
      const res = await hrmsApi.breakIn({ notes: punchNotes });
      const record = res?.data && res.data.id ? res.data : res;
      setTodayRecord(record || null);
      setPunchNotes('');
      showToast?.('Break started');
      loadRecords();
      window.dispatchEvent(new CustomEvent(ATTENDANCE_UPDATED_EVENT));
    } catch (err) {
      if (err?.payload?.code === 'ALREADY_ON_BREAK') {
        await loadToday();
        loadRecords();
        window.dispatchEvent(new CustomEvent(ATTENDANCE_UPDATED_EVENT));
      } else {
        showToast?.(describeError(err, 'Break in failed'), 'error');
      }
    } finally {
      setPunchBusy(false);
    }
  };

  const handleBreakOut = async () => {
    setPunchBusy(true);
    try {
      const res = await hrmsApi.breakOut({ notes: punchNotes });
      const record = res?.data && res.data.id ? res.data : res;
      setTodayRecord(record || null);
      setPunchNotes('');
      showToast?.('Break ended');
      loadRecords();
      window.dispatchEvent(new CustomEvent(ATTENDANCE_UPDATED_EVENT));
    } catch (err) {
      if (err?.payload?.code === 'NOT_ON_BREAK') {
        await loadToday();
        loadRecords();
        window.dispatchEvent(new CustomEvent(ATTENDANCE_UPDATED_EVENT));
      } else {
        showToast?.(describeError(err, 'Break out failed'), 'error');
      }
    } finally {
      setPunchBusy(false);
    }
  };

  const openCreateModal = () => {
    setEditingRow(null);
    setForm({
      userId: staffList[0]?.id || '',
      date: dateFilter || todayISO(),
      checkInTime: '',
      checkOutTime: '',
      status: 'Present',
      workLocation: 'Office',
      notes: '',
    });
    setModalError('');
    setModalOpen(true);
  };

  const openEditModal = (row) => {
    setEditingRow(row);
    setForm({
      userId: row.userId || '',
      date: row.date,
      checkInTime: toTimeInputValue(row.checkIn),
      checkOutTime: toTimeInputValue(row.checkOut),
      status: row.status || 'Present',
      workLocation: row.workLocation || 'Office',
      notes: row.notes || '',
    });
    setModalError('');
    setModalOpen(true);
  };

  const closeModal = () => {
    setModalOpen(false);
    setModalError('');
  };

  const handleSaveManual = async (e) => {
    e.preventDefault();
    setModalError('');
    const checkInIso = combineDateAndTime(form.date, form.checkInTime);
    const checkOutIso = combineDateAndTime(form.date, form.checkOutTime);
    if (!editingRow && ['Present', 'Late', 'Half Day'].includes(form.status) && !checkInIso) {
      setModalError('Check-in time is required for Present, Late, or Half Day attendance.');
      return;
    }
    if (checkInIso && checkOutIso && new Date(checkOutIso) < new Date(checkInIso)) {
      setModalError('Check-out time cannot be earlier than check-in time.');
      return;
    }
    setSavingModal(true);
    try {
      if (editingRow) {
        await hrmsApi.updateAttendance(editingRow.id, {
          status: form.status,
          workLocation: form.workLocation,
          notes: form.notes,
          checkIn: checkInIso,
          checkOut: checkOutIso,
        });
        showToast?.('Attendance updated');
      } else {
        await hrmsApi.createAttendance({
          userId: form.userId,
          date: form.date,
          status: form.status,
          workLocation: form.workLocation,
          notes: form.notes,
          ...(checkInIso ? { checkIn: checkInIso } : {}),
          ...(checkOutIso ? { checkOut: checkOutIso } : {}),
        });
        showToast?.('Attendance recorded');
      }
      closeModal();
      loadRecords();
      loadToday();
      window.dispatchEvent(new CustomEvent(ATTENDANCE_UPDATED_EVENT));
    } catch (err) {
      const message = describeError(err, 'Failed to save attendance') || 'Failed to save attendance';
      setModalError(message);
      showToast?.(message, 'error');
    } finally {
      setSavingModal(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(records.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageRecords = records.slice((safePage - 1) * pageSize, safePage * pageSize);

  useEffect(() => { setPage(1); }, [dateFilter, statusFilter, search, pageSize]);
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);

  const isCheckedIn = Boolean(todayRecord?.checkIn);
  const isCheckedOut = Boolean(todayRecord?.checkOut);
  const isOnBreak = Boolean(
    isCheckedIn &&
      !isCheckedOut &&
      (todayRecord?.isOnBreak || (todayRecord?.breaks || []).some((b) => !b.breakOut))
  );

  return (
    <section className="w-full space-y-4">
      <PageHeader
        title="Daily Attendance"
        subtitle="Self check-in/check-out and daily team attendance tracking"
        breadcrumb={[
          { label: 'Dashboard', path: '/crm/dashboard' },
          { label: 'HR', path: '/hrms/attendance/daily' },
          { label: 'Attendance', path: '/hrms/attendance/daily' },
          { label: 'Daily Attendance' },
        ]}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => { loadToday(); loadRecords(); }}
              className="btn-outline h-9 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <RefreshCw size={14} /> Refresh
            </button>
            {canManageTeam && (
              <button
                type="button"
                onClick={openCreateModal}
                className="btn-primary h-9 px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Plus size={14} /> Mark Attendance
              </button>
            )}
          </div>
        }
      />

      {/* Self Check-in / Check-out Card */}
      <div className="bg-card border border-border rounded-2xl p-5 shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2.5">
              <span className="text-[11px] font-bold uppercase tracking-wider text-blue-600">
                Today&apos;s Shift
              </span>
              {todayRecord?.status && (
                <span className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${STATUS_STYLES[todayRecord.status] || ''}`}>
                  {todayRecord.status}
                </span>
              )}
              {isOnBreak && (
                <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full border bg-amber-500/12 text-amber-700 border-amber-500/25">
                  On Break
                </span>
              )}
            </div>
            <div className="flex items-baseline gap-3">
              <span className="text-2xl font-bold tabular-nums text-text">
                {nowClock.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
              </span>
              <span className="text-xs text-muted">
                {nowClock.toLocaleDateString([], { weekday: 'long', year: 'numeric', month: 'short', day: 'numeric' })}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-4 text-xs text-muted pt-0.5">
              <span>
                Check In: <strong className="text-text">{formatTime(todayRecord?.checkIn)}</strong>
              </span>
              <span>
                Check Out: <strong className="text-text">{formatTime(todayRecord?.checkOut)}</strong>
              </span>
              <span>
                Break: <strong className="text-amber-600 tabular-nums">
                  {todayRecord?.checkIn
                    ? formatDuration(computeBreakMinutes(todayRecord, nowClock.getTime()))
                    : '00h 00m'}
                </strong>
              </span>
              <span>
                Worked: <strong className="text-text tabular-nums">
                  {todayRecord?.checkIn
                    ? formatDuration(computeLiveMinutes(todayRecord, nowClock.getTime()))
                    : '00h 00m'}
                </strong>
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {!isCheckedIn && (
              <div className="flex items-center gap-1.5 h-9 px-3 rounded-lg border border-border bg-card">
                <MapPin size={14} className="text-muted" />
                <select
                  value={workLocation}
                  onChange={(e) => setWorkLocation(e.target.value)}
                  className="bg-transparent text-[13px] font-medium text-text focus:outline-none"
                >
                  <option value="Office">Office</option>
                  <option value="Remote">Remote</option>
                  <option value="Field">Field</option>
                </select>
              </div>
            )}
            {(!isCheckedIn || !isCheckedOut) && (
              <input
                type="text"
                value={punchNotes}
                onChange={(e) => setPunchNotes(e.target.value)}
                placeholder="Optional note..."
                className={`${inputCls} w-44`}
              />
            )}
            {!isCheckedIn ? (
              <button
                type="button"
                disabled={punchBusy}
                onClick={handleCheckIn}
                className="btn-primary h-9 px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <LogIn size={14} /> {punchBusy ? 'Checking In...' : 'Check In'}
              </button>
            ) : !isCheckedOut ? (
              isOnBreak ? (
                <button
                  type="button"
                  disabled={punchBusy}
                  onClick={handleBreakOut}
                  className="h-9 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition"
                >
                  <Play size={14} /> {punchBusy ? 'Resuming...' : 'Break Out'}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={punchBusy}
                    onClick={handleBreakIn}
                    className="h-9 px-4 rounded-xl bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition"
                  >
                    <Coffee size={14} /> {punchBusy ? 'Starting...' : 'Break In'}
                  </button>
                  <button
                    type="button"
                    disabled={punchBusy}
                    onClick={handleCheckOut}
                    className="h-9 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition"
                  >
                    <LogOut size={14} /> {punchBusy ? 'Checking Out...' : 'Check Out'}
                  </button>
                </>
              )
            ) : (
              <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-500/12 text-emerald-700 text-xs font-semibold border border-emerald-500/25">
                <CheckCircle2 size={14} /> Shift Completed
              </span>
            )}
          </div>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <KpiCard label="Present" value={aggregates.present ?? 0} icon={CheckCircle2} tone="emerald" loading={loading} />
        <KpiCard label="Late" value={aggregates.late ?? 0} icon={Clock} tone="amber" loading={loading} />
        <KpiCard label="Half Day" value={aggregates.halfDay ?? 0} icon={Clock} tone="sky" loading={loading} />
        <KpiCard label="Absent" value={aggregates.absent ?? 0} icon={AlertTriangle} tone="rose" loading={loading} />
        <KpiCard label="On Leave" value={aggregates.onLeave ?? 0} icon={Calendar} tone="purple" loading={loading} />
        <KpiCard
          label="Total Hours"
          value={formatDuration(Math.round((Number(aggregates.totalWorkingHours) || 0) * 60))}
          icon={Clock}
          tone="blue"
          loading={loading}
        />
      </div>

      {/* Filters & Table */}
      <div className="bg-card border border-border rounded-2xl shadow-sm overflow-hidden">
        <div className="p-4 border-b border-border flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[200px]">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search staff name, email, department..."
              className={`${inputCls} w-full pl-8`}
            />
          </div>
          <div className="flex items-center gap-2">
            <Calendar size={14} className="text-muted" />
            <input
              type="date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              className={inputCls}
            />
            {dateFilter && (
              <button
                type="button"
                onClick={() => setDateFilter('')}
                className="text-xs font-medium text-blue-600 hover:underline cursor-pointer"
              >
                All dates
              </button>
            )}
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className={inputCls}
          >
            <option value="">All Statuses</option>
            <option value="Present">Present</option>
            <option value="Late">Late</option>
            <option value="Half Day">Half Day</option>
            <option value="Absent">Absent</option>
            <option value="On Leave">On Leave</option>
          </select>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-black/[0.02] border-b border-border text-muted uppercase text-[11px]">
              <tr>
                <th className="px-4 py-3 font-semibold">Staff</th>
                <th className="px-4 py-3 font-semibold">Date</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold">Check In</th>
                <th className="px-4 py-3 font-semibold">Check Out</th>
                <th className="px-4 py-3 font-semibold">Break</th>
                <th className="px-4 py-3 font-semibold">Hours</th>
                <th className="px-4 py-3 font-semibold">Location</th>
                <th className="px-4 py-3 font-semibold">Notes</th>
                {canManageTeam && <th className="px-4 py-3 font-semibold text-right">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading ? (
                <tr>
                  <td colSpan={canManageTeam ? 10 : 9} className="px-4 py-10 text-center text-muted">
                    Loading attendance records...
                  </td>
                </tr>
              ) : records.length === 0 ? (
                <tr>
                  <td colSpan={canManageTeam ? 10 : 9} className="px-4 py-10 text-center text-muted">
                    No attendance records found for this filter.
                  </td>
                </tr>
              ) : (
                pageRecords.map((row) => (
                  <tr key={row.id} className="hover:bg-black/[0.02]">
                    <td className="px-4 py-3">
                      <p className="font-semibold text-text">{row.employeeName}</p>
                      <p className="text-[11px] text-muted">{row.department || row.employeeEmail}</p>
                    </td>
                    <td className="px-4 py-3 text-text">{formatDate(row.date)}</td>
                    <td className="px-4 py-3">
                      <span className={`inline-block px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${STATUS_STYLES[row.status] || ''}`}>
                        {row.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 tabular-nums text-text">{formatTime(row.checkIn)}</td>
                    <td className="px-4 py-3 tabular-nums text-text">{formatTime(row.checkOut)}</td>
                    <td className="px-4 py-3 tabular-nums text-amber-700">
                      {row.isOnBreak
                        ? `${formatDuration(computeBreakMinutes(row, nowClock.getTime()))} (on break)`
                        : (row.breakMinutes || 0) > 0
                          ? formatDuration(row.breakMinutes)
                          : '—'}
                    </td>
                    <td className="px-4 py-3 tabular-nums font-medium text-text">
                      {row.checkIn && !row.checkOut
                        ? row.date === todayISO()
                          ? `${formatDuration(computeLiveMinutes(row, nowClock.getTime()))} (live)`
                          : <span className="text-amber-700 dark:text-amber-400">Missed check-out</span>
                        : row.workingMinutes != null
                          ? formatDuration(row.workingMinutes)
                          : row.workingHours != null
                            ? formatDuration(Math.round(Number(row.workingHours) * 60))
                            : formatDuration(0)}
                    </td>
                    <td className="px-4 py-3 text-muted">{row.workLocation || 'Office'}</td>
                    <td className="px-4 py-3 text-muted max-w-[200px] truncate" title={row.notes || ''}>
                      {row.notes || '—'}
                    </td>
                    {canManageTeam && (
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => openEditModal(row)}
                          className="p-1.5 rounded-lg hover:bg-black/[0.05] text-muted hover:text-blue-600 cursor-pointer"
                          title="Edit attendance"
                        >
                          <Edit2 size={14} />
                        </button>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="border-t border-border-subtle px-3">
          <Pagination
            total={records.length}
            page={safePage}
            pageSize={pageSize}
            pageSizeOptions={[10, 20, 50, 100]}
            onPageSizeChange={(sz) => { setPageSize(sz); setPage(1); }}
            onChange={setPage}
          />
        </div>
      </div>

      {/* HR/Admin Manual Attendance Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={closeModal}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label={editingRow ? 'Edit Attendance' : 'Mark Daily Attendance'}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-card border border-border shadow-xl overflow-hidden max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <h3 className="text-sm font-bold text-text flex items-center gap-2">
                <Users size={16} className="text-blue-600" />
                {editingRow ? 'Edit Attendance' : 'Mark Daily Attendance'}
              </h3>
              <button
                type="button"
                onClick={closeModal}
                className="text-muted hover:text-text cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleSaveManual} className="p-5 space-y-4 text-xs">
              {modalError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[12px] font-medium text-rose-700"
                >
                  <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                  <span>{modalError}</span>
                </div>
              )}
              {!editingRow && (
                <>
                  <div>
                    <label className="block font-semibold text-text mb-1">Staff Member</label>
                    <select
                      required
                      value={form.userId}
                      onChange={(e) => setForm({ ...form, userId: e.target.value })}
                      className={`${inputCls} w-full`}
                    >
                      {staffList.map((u) => (
                        <option key={u.id} value={u.id}>{u.name} ({u.email})</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold text-text mb-1">Date</label>
                    <input
                      type="date"
                      required
                      value={form.date}
                      onChange={(e) => setForm({ ...form, date: e.target.value })}
                      className={`${inputCls} w-full`}
                    />
                  </div>
                </>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-text mb-1">Check In</label>
                  <input
                    type="time"
                    value={form.checkInTime}
                    onChange={(e) => setForm({ ...form, checkInTime: e.target.value })}
                    className={`${inputCls} w-full`}
                  />
                </div>
                <div>
                  <label className="block font-semibold text-text mb-1">Check Out</label>
                  <input
                    type="time"
                    value={form.checkOutTime}
                    onChange={(e) => setForm({ ...form, checkOutTime: e.target.value })}
                    className={`${inputCls} w-full`}
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-text mb-1">Status</label>
                <select
                  value={form.status}
                  onChange={(e) => setForm({ ...form, status: e.target.value })}
                  className={`${inputCls} w-full`}
                >
                  <option value="Present">Present</option>
                  <option value="Late">Late</option>
                  <option value="Half Day">Half Day</option>
                  <option value="Absent">Absent</option>
                  <option value="On Leave">On Leave</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-text mb-1">Work Location</label>
                <select
                  value={form.workLocation}
                  onChange={(e) => setForm({ ...form, workLocation: e.target.value })}
                  className={`${inputCls} w-full`}
                >
                  <option value="Office">Office</option>
                  <option value="Remote">Remote</option>
                  <option value="Field">Field</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-text mb-1">Notes</label>
                <textarea
                  rows={2}
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  className="w-full px-3 py-2 bg-card border border-border rounded-lg text-[13px] text-text focus:outline-none focus:border-blue-500"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={closeModal}
                  className="btn-outline h-9 px-4 rounded-xl text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingModal}
                  className="btn-primary h-9 px-4 rounded-xl text-xs font-semibold disabled:opacity-50"
                >
                  {savingModal ? 'Saving...' : 'Save'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}
