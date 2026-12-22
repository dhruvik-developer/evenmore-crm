import React, { useEffect, useState, useCallback, useMemo } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  RefreshCw,
  Search,
  Users,
} from 'lucide-react';
import PageHeader from '../../components/ui/PageHeader';
import KpiCard from '../../components/ui/KpiCard';
import Pagination from '../../components/ui/Pagination';
import { hrmsApi } from '../../services/hrmsApi';
import { useAppStore } from '../../stores/appStore';
import { describeError } from '../../services/resourceSync';
import { exportTable } from '../../services/exportUtils';
import { appAlert } from '../../components/ui/useAsyncConfirm';

const EXPORT_FORMATS = [
  { key: 'csv', label: 'CSV' },
  { key: 'xlsx', label: 'XLSX' },
  { key: 'pdf', label: 'PDF' },
];

const inputCls =
  'h-9 px-3 bg-card border border-border rounded-lg text-[13px] text-text focus:outline-none focus:border-blue-500';

function firstOfMonthISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}-01`;
}

function todayISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export default function AttendanceReportPage() {
  const showToast = useAppStore((s) => s.showToast);

  const [fromDate, setFromDate] = useState(firstOfMonthISO);
  const [toDate, setToDate] = useState(todayISO);
  const [department, setDepartment] = useState('');
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState([]);
  const [aggregates, setAggregates] = useState({});
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  // Every department seen so far, so filtering by one department does not
  // collapse the dropdown down to just that department.
  const [knownDepartments, setKnownDepartments] = useState([]);

  const rangeInvalid = Boolean(fromDate && toDate && fromDate > toDate);

  const loadReport = useCallback(async () => {
    if (fromDate && toDate && fromDate > toDate) {
      // The API rejects this range; don't fire a request that can only fail.
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const params = { fromDate, toDate };
      if (department.trim()) params.department = department.trim();
      if (search.trim()) params.search = search.trim();
      const res = await hrmsApi.getAttendanceReport(params);
      // `api.get` returns the parsed JSON body directly (no axios `{ data }` wrapper).
      const list = res?.results ?? res?.data?.results ?? (Array.isArray(res) ? res : []);
      const agg = res?.aggregates ?? res?.data?.aggregates ?? {};
      setRows(Array.isArray(list) ? list : []);
      setAggregates(agg && typeof agg === 'object' ? agg : {});
      setKnownDepartments((prev) => {
        const set = new Set(prev);
        (Array.isArray(list) ? list : []).forEach((r) => {
          if (r?.department) set.add(r.department);
        });
        return set.size === prev.length ? prev : Array.from(set).sort();
      });
    } catch (err) {
      showToast?.(describeError(err, 'Failed to load attendance report'), 'error');
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate, department, search, showToast]);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  const departments = useMemo(() => {
    const set = new Set(knownDepartments);
    if (department) set.add(department);
    return Array.from(set).sort();
  }, [knownDepartments, department]);

  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageRows = useMemo(
    () => rows.slice((safePage - 1) * pageSize, safePage * pageSize),
    [rows, safePage, pageSize],
  );

  useEffect(() => { setPage(1); }, [fromDate, toDate, department, search, pageSize]);
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);

  const [exporting, setExporting] = useState('');

  const handleExport = async (format) => {
    if (exporting) return;
    const headers = [
      'Staff Name',
      'Email',
      'Department',
      'Present',
      'Late',
      'Half Day',
      'Absent',
      'On Leave',
      'Total Hours',
      'Avg Hours/Day',
      'Overtime Hours',
      'Attendance %',
    ];
    const tableRows = rows.map((r) => [
      r.employeeName || '',
      r.employeeEmail || '',
      r.department || '',
      r.present ?? 0,
      r.late ?? 0,
      r.halfDay ?? 0,
      r.absent ?? 0,
      r.onLeave ?? 0,
      r.totalWorkingHours ?? 0,
      r.avgWorkingHours ?? 0,
      r.overtimeHours ?? 0,
      `${r.attendancePercent ?? 0}%`,
    ]);
    setExporting(format);
    try {
      await exportTable(format, {
        filename: `attendance-report-${fromDate}-to-${toDate}`,
        title: 'Attendance Report',
        subtitle: `${fromDate} to ${toDate}`,
        headers,
        rows: tableRows,
        sheetName: 'Attendance Report',
      });
    } catch (err) {
      appAlert({ title: 'Export failed', message: err?.message || `Could not create the ${format.toUpperCase()} file.` });
    } finally {
      setExporting('');
    }
  };

  const exportDisabled = loading || rangeInvalid || rows.length === 0 || Boolean(exporting);

  return (
    <section className="w-full space-y-4">
      <PageHeader
        title="Attendance Report"
        subtitle="Staff attendance summary, working hours, and attendance percentage across date ranges"
        breadcrumb={[
          { label: 'Dashboard', path: '/crm/dashboard' },
          { label: 'HR', path: '/hrms/attendance/daily' },
          { label: 'Attendance', path: '/hrms/attendance/daily' },
          { label: 'Attendance Report' },
        ]}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={loadReport}
              className="btn-outline h-9 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <RefreshCw size={14} /> Refresh
            </button>
            <div
              className="inline-flex items-center h-9 rounded-xl border border-border bg-card overflow-hidden whitespace-nowrap"
              role="group"
              aria-label="Export attendance report"
            >
              <span className="inline-flex items-center h-full pl-3 pr-1.5 text-xs font-semibold text-text-secondary gap-1.5">
                <Download size={14} className="text-primary" /> Export
              </span>
              {EXPORT_FORMATS.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => handleExport(f.key)}
                  disabled={exportDisabled}
                  title={`Download ${f.label}`}
                  className="h-full px-3 border-l border-border text-xs font-semibold text-text hover:bg-soft transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {exporting === f.key ? '…' : f.label}
                </button>
              ))}
            </div>
          </div>
        }
      />

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <KpiCard label="Active Staff" value={aggregates.staffCount ?? rows.length} icon={Users} tone="blue" loading={loading} />
        <KpiCard label="Total Present" value={aggregates.totalPresent ?? 0} icon={CheckCircle2} tone="emerald" loading={loading} />
        <KpiCard label="Total Late" value={aggregates.totalLate ?? 0} icon={Clock} tone="amber" loading={loading} />
        <KpiCard label="Total Half Day" value={aggregates.totalHalfDay ?? 0} icon={Clock} tone="sky" loading={loading} />
        <KpiCard label="Total Absent" value={aggregates.totalAbsent ?? 0} icon={AlertTriangle} tone="rose" loading={loading} />
        <KpiCard label="Total Hours" value={`${aggregates.totalWorkingHours ?? 0}h`} icon={Clock} tone="purple" loading={loading} />
      </div>

      <div className="bg-card border border-border rounded-2xl shadow-sm overflow-hidden">
        <div className="p-4 border-b border-border flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[200px]">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search staff name or email..."
              className={`${inputCls} w-full pl-8`}
            />
          </div>
          <div className="flex items-center gap-2 text-xs">
            <Calendar size={14} className="text-muted" />
            <input
              type="date"
              value={fromDate}
              max={toDate || undefined}
              onChange={(e) => setFromDate(e.target.value)}
              className={`${inputCls} ${rangeInvalid ? 'border-rose-500' : ''}`}
              aria-invalid={rangeInvalid}
            />
            <span className="text-muted">to</span>
            <input
              type="date"
              value={toDate}
              min={fromDate || undefined}
              onChange={(e) => setToDate(e.target.value)}
              className={`${inputCls} ${rangeInvalid ? 'border-rose-500' : ''}`}
              aria-invalid={rangeInvalid}
            />
          </div>
          {rangeInvalid && (
            <p className="w-full text-[11px] font-medium text-rose-600">
              "From" date cannot be after the "To" date.
            </p>
          )}
          {departments.length > 0 && (
            <select
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
              className={inputCls}
            >
              <option value="">All Departments</option>
              {departments.map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-black/[0.02] border-b border-border text-muted uppercase text-[11px]">
              <tr>
                <th className="px-4 py-3 font-semibold">Staff</th>
                <th className="px-4 py-3 font-semibold text-center">Present</th>
                <th className="px-4 py-3 font-semibold text-center">Late</th>
                <th className="px-4 py-3 font-semibold text-center">Half Day</th>
                <th className="px-4 py-3 font-semibold text-center">Absent</th>
                <th className="px-4 py-3 font-semibold text-center">On Leave</th>
                <th className="px-4 py-3 font-semibold text-right">Total Hrs</th>
                <th className="px-4 py-3 font-semibold text-right">Avg Hrs/Day</th>
                <th className="px-4 py-3 font-semibold text-right">Overtime</th>
                <th className="px-4 py-3 font-semibold">Attendance %</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading ? (
                <tr>
                  <td colSpan={10} className="px-4 py-10 text-center text-muted">
                    Generating attendance report...
                  </td>
                </tr>
              ) : rangeInvalid ? (
                <tr>
                  <td colSpan={10} className="px-4 py-10 text-center text-rose-600">
                    Choose a valid date range to generate the report.
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-4 py-10 text-center text-muted">
                    No staff attendance records for the selected period.
                  </td>
                </tr>
              ) : (
                pageRows.map((r) => (
                  <tr key={r.userId} className="hover:bg-black/[0.02]">
                    <td className="px-4 py-3">
                      <p className="font-semibold text-text">{r.employeeName}</p>
                      <p className="text-[11px] text-muted">{r.department || r.employeeEmail}</p>
                    </td>
                    <td className="px-4 py-3 text-center font-semibold text-emerald-600">{r.present}</td>
                    <td className="px-4 py-3 text-center font-semibold text-amber-600">{r.late}</td>
                    <td className="px-4 py-3 text-center font-semibold text-sky-600">{r.halfDay}</td>
                    <td className="px-4 py-3 text-center font-semibold text-rose-600">{r.absent}</td>
                    <td className="px-4 py-3 text-center font-semibold text-purple-600">{r.onLeave}</td>
                    <td className="px-4 py-3 text-right tabular-nums font-medium text-text">{r.totalWorkingHours}h</td>
                    <td className="px-4 py-3 text-right tabular-nums text-muted">{r.avgWorkingHours}h</td>
                    <td className="px-4 py-3 text-right tabular-nums text-muted">{r.overtimeHours}h</td>
                    <td className="px-4 py-3 min-w-[140px]">
                      <div className="flex items-center gap-2">
                        <div className="flex-1 h-2 rounded-full bg-black/[0.06] overflow-hidden">
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-blue-600 to-pink-500"
                            style={{ width: `${Math.min(100, Math.max(0, r.attendancePercent || 0))}%` }}
                          />
                        </div>
                        <span className="tabular-nums font-semibold text-text w-10 text-right">
                          {r.attendancePercent}%
                        </span>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="border-t border-border-subtle px-3">
          <Pagination
            total={rows.length}
            page={safePage}
            pageSize={pageSize}
            pageSizeOptions={[10, 20, 50, 100]}
            onPageSizeChange={(sz) => { setPageSize(sz); setPage(1); }}
            onChange={setPage}
          />
        </div>
      </div>
    </section>
  );
}
