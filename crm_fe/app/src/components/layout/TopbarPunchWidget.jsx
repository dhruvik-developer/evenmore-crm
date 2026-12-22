import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import {
  ChevronDown,
  Clock,
  Coffee,
  LogIn,
  LogOut,
  MapPin,
  CheckCircle2,
  ArrowRight,
  Play,
} from 'lucide-react';
import { hrmsApi } from '../../services/hrmsApi';
import { describeError } from '../../services/resourceSync';

export const ATTENDANCE_UPDATED_EVENT = 'hrms:attendance-updated';

function formatTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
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

function computeElapsedMinutes(record, nowMs) {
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

export default function TopbarPunchWidget({
  currentUser,
  showToast,
  isOpen,
  onToggle,
  onClose,
}) {
  const containerRef = useRef(null);
  const [todayRecord, setTodayRecord] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [workLocation, setWorkLocation] = useState('Office');
  const [notes, setNotes] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadToday = useCallback(async () => {
    try {
      const res = await hrmsApi.getTodayAttendance();
      const record = res?.record !== undefined ? res.record : res?.data?.record;
      setTodayRecord(record || null);
    } catch {
      // keep previous state on transient errors
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadToday();
  }, [loadToday]);

  useEffect(() => {
    const onUpdated = () => loadToday();
    window.addEventListener(ATTENDANCE_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(ATTENDANCE_UPDATED_EVENT, onUpdated);
  }, [loadToday]);

  const isCheckedIn = Boolean(todayRecord?.checkIn);
  const isCheckedOut = Boolean(todayRecord?.checkOut);
  const isOnBreak = Boolean(
    isCheckedIn &&
      !isCheckedOut &&
      (todayRecord?.isOnBreak || (todayRecord?.breaks || []).some((b) => !b.breakOut))
  );
  const isWorking = isCheckedIn && !isCheckedOut && !isOnBreak;

  // Tick every 30s while checked in (working or on break) so live durations stay accurate.
  useEffect(() => {
    if (!isCheckedIn || isCheckedOut) return undefined;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(id);
  }, [isCheckedIn, isCheckedOut]);

  // Close on click outside
  useEffect(() => {
    if (!isOpen) return undefined;
    function handleOutside(e) {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        onClose();
      }
    }
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [isOpen, onClose]);

  const elapsedMinutes = computeElapsedMinutes(todayRecord, nowMs);
  const breakMinutes = computeBreakMinutes(todayRecord, nowMs);
  const durationLabel = formatDuration(elapsedMinutes);
  const breakDurationLabel = formatDuration(breakMinutes);

  const handlePunchIn = async () => {
    setBusy(true);
    try {
      const res = await hrmsApi.checkIn({ workLocation, notes });
      const record = res?.data && res.data.id ? res.data : res;
      setTodayRecord(record || null);
      setNotes('');
      showToast?.('Punched in successfully');
      window.dispatchEvent(new CustomEvent(ATTENDANCE_UPDATED_EVENT));
    } catch (err) {
      if (err?.payload?.code === 'ALREADY_CHECKED_IN') {
        await loadToday();
        window.dispatchEvent(new CustomEvent(ATTENDANCE_UPDATED_EVENT));
      } else {
        showToast?.(describeError(err, 'Punch in failed'), 'error');
      }
    } finally {
      setBusy(false);
    }
  };

  const handlePunchOut = async () => {
    setBusy(true);
    try {
      const res = await hrmsApi.checkOut({ notes });
      const record = res?.data && res.data.id ? res.data : res;
      setTodayRecord(record || null);
      setNotes('');
      showToast?.('Punched out successfully');
      window.dispatchEvent(new CustomEvent(ATTENDANCE_UPDATED_EVENT));
    } catch (err) {
      if (err?.payload?.code === 'ALREADY_CHECKED_OUT' || err?.payload?.code === 'ON_BREAK') {
        await loadToday();
        window.dispatchEvent(new CustomEvent(ATTENDANCE_UPDATED_EVENT));
        if (err?.payload?.code === 'ON_BREAK') {
          showToast?.(describeError(err, 'Please break out before punching out'), 'error');
        }
      } else {
        showToast?.(describeError(err, 'Punch out failed'), 'error');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleBreakIn = async () => {
    setBusy(true);
    try {
      const res = await hrmsApi.breakIn({ notes });
      const record = res?.data && res.data.id ? res.data : res;
      setTodayRecord(record || null);
      setNotes('');
      showToast?.('Break started');
      window.dispatchEvent(new CustomEvent(ATTENDANCE_UPDATED_EVENT));
    } catch (err) {
      if (err?.payload?.code === 'ALREADY_ON_BREAK') {
        await loadToday();
        window.dispatchEvent(new CustomEvent(ATTENDANCE_UPDATED_EVENT));
      } else {
        showToast?.(describeError(err, 'Break in failed'), 'error');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleBreakOut = async () => {
    setBusy(true);
    try {
      const res = await hrmsApi.breakOut({ notes });
      const record = res?.data && res.data.id ? res.data : res;
      setTodayRecord(record || null);
      setNotes('');
      showToast?.('Break ended');
      window.dispatchEvent(new CustomEvent(ATTENDANCE_UPDATED_EVENT));
    } catch (err) {
      if (err?.payload?.code === 'NOT_ON_BREAK') {
        await loadToday();
        window.dispatchEvent(new CustomEvent(ATTENDANCE_UPDATED_EVENT));
      } else {
        showToast?.(describeError(err, 'Break out failed'), 'error');
      }
    } finally {
      setBusy(false);
    }
  };

  const statusText = isOnBreak
    ? 'On Break'
    : isWorking
      ? 'Working'
      : isCheckedOut
        ? 'Completed'
        : 'Not Punched In';

  const statusBadgeCls = isOnBreak
    ? 'bg-amber-50 text-amber-700 border-amber-200'
    : isWorking
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
      : isCheckedOut
        ? 'bg-blue-50 text-blue-700 border-blue-200'
        : 'bg-slate-100 text-slate-600 border-slate-200';

  const pillCls = isOnBreak
    ? 'bg-amber-50/90 hover:bg-amber-100/80 border-amber-200 text-amber-700'
    : isWorking
      ? 'bg-emerald-50/90 hover:bg-emerald-100/80 border-emerald-200 text-emerald-700'
      : isCheckedOut
        ? 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-700'
        : 'bg-card hover:bg-soft border-border text-text';

  const events = [];
  if (todayRecord?.checkIn) {
    events.push({ label: 'Punch In', time: formatTime(todayRecord.checkIn), iso: todayRecord.checkIn, tone: 'text-emerald-600' });
  }
  for (const br of todayRecord?.breaks || []) {
    if (br?.breakIn) {
      events.push({ label: 'Break In', time: formatTime(br.breakIn), iso: br.breakIn, tone: 'text-amber-600' });
    }
    if (br?.breakOut) {
      events.push({ label: 'Break Out', time: formatTime(br.breakOut), iso: br.breakOut, tone: 'text-blue-600' });
    }
  }
  if (todayRecord?.checkOut) {
    events.push({ label: 'Punch Out', time: formatTime(todayRecord.checkOut), iso: todayRecord.checkOut, tone: 'text-rose-600' });
  }
  const lastPunchIso = events.length > 0 ? events[events.length - 1].iso : null;

  const roleLabel =
    typeof currentUser?.role === 'object'
      ? currentUser?.role?.name || currentUser?.role?.code
      : currentUser?.role;
  const subTitle = [currentUser?.department, roleLabel].filter(Boolean).join(' • ');

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={isOpen}
        aria-label="Punch In / Punch Out status"
        title="Punch In / Punch Out"
        className={`h-9 px-3 rounded-full border text-xs font-semibold inline-flex items-center gap-2 transition cursor-pointer shadow-2xs whitespace-nowrap ${pillCls}`}
      >
        {isOnBreak ? (
          <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse shrink-0" />
        ) : isWorking ? (
          <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
        ) : isCheckedOut ? (
          <CheckCircle2 size={14} className="text-emerald-600 shrink-0" />
        ) : (
          <Clock size={14} className="text-blue-600 shrink-0" />
        )}
        <span className="hidden sm:inline">
          {loading
            ? 'Attendance...'
            : isOnBreak
              ? `On Break • ${breakDurationLabel}`
              : isWorking
                ? `Working • ${durationLabel}`
                : isCheckedOut
                  ? `Done • ${durationLabel}`
                  : 'Punch In'}
        </span>
        <ChevronDown size={13} className={`transition-transform ${isOpen ? 'rotate-180' : ''}`} />
      </button>

      {isOpen && (
        <div className="top-dropdown-menu w-80 p-3.5 animate-in fade-in zoom-in-95 duration-150 shadow-xl">
          {/* Header */}
          <div className="flex items-start justify-between gap-2 pb-3 border-b border-border">
            <div className="min-w-0">
              <div className="text-sm font-bold text-text truncate">
                {currentUser?.name || 'Employee'}
              </div>
              {subTitle && (
                <div className="text-[11px] text-muted truncate mt-0.5">{subTitle}</div>
              )}
            </div>
            <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border shrink-0 ${statusBadgeCls}`}>
              {statusText}
            </span>
          </div>

          {/* Summary Details */}
          <div className="mt-3 bg-soft/60 border border-border rounded-xl p-3 space-y-1.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-muted">Status</span>
              <span className="font-semibold text-text">{statusText}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted">First Punch In</span>
              <span className="font-semibold text-text tabular-nums">{formatTime(todayRecord?.checkIn)}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted">Last Punch</span>
              <span className="font-semibold text-text tabular-nums">
                {formatTime(lastPunchIso)}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted">Work Location</span>
              <span className="font-semibold text-text">{todayRecord?.workLocation || workLocation}</span>
            </div>
            {(breakMinutes > 0 || isOnBreak) && (
              <div className="flex items-center justify-between">
                <span className="text-muted">Break Duration</span>
                <span className="font-semibold text-amber-600 tabular-nums">{breakDurationLabel}</span>
              </div>
            )}
            <div className="flex items-center justify-between">
              <span className="text-muted">Net Working Duration</span>
              <span className="font-semibold text-blue-600 tabular-nums">{durationLabel}</span>
            </div>
          </div>

          {/* Today's Punches */}
          <div className="mt-3">
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-muted mb-1.5">
              <span>Today&apos;s Punches</span>
              <span>{events.length} {events.length === 1 ? 'Event' : 'Events'}</span>
            </div>
            {events.length > 0 ? (
              <div className="space-y-1 max-h-24 overflow-y-auto">
                {events.map((ev, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between text-xs px-2.5 py-1.5 rounded-lg bg-card border border-border"
                  >
                    <span className="text-text-secondary tabular-nums">{ev.time}</span>
                    <span className={`font-semibold ${ev.tone}`}>{ev.label}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-xs text-muted italic py-1.5">No punches recorded today.</div>
            )}
          </div>

          {/* Controls */}
          {(!isCheckedIn || !isCheckedOut) && (
            <div className="mt-3 pt-3 border-t border-border space-y-2">
              <div className="flex items-center gap-2">
                {!isCheckedIn && (
                  <div className="flex items-center gap-1 h-8 px-2 rounded-lg border border-border bg-card shrink-0">
                    <MapPin size={12} className="text-muted" />
                    <select
                      aria-label="Work location"
                      value={workLocation}
                      onChange={(e) => setWorkLocation(e.target.value)}
                      className="bg-transparent text-xs font-medium text-text focus:outline-none"
                    >
                      <option value="Office">Office</option>
                      <option value="Remote">Remote</option>
                      <option value="Field">Field</option>
                    </select>
                  </div>
                )}
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional note..."
                  aria-label="Punch note"
                  className="flex-1 min-w-0 h-8 px-2.5 rounded-lg border border-border bg-card text-xs text-text focus:outline-none focus:border-blue-500"
                />
              </div>

              {!isCheckedIn ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handlePunchIn}
                  className="w-full h-9 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition shadow-2xs"
                >
                  <LogIn size={14} />
                  {busy ? 'Punching In...' : 'Punch In'}
                </button>
              ) : isOnBreak ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleBreakOut}
                  className="w-full h-9 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition shadow-2xs"
                >
                  <Play size={14} />
                  {busy ? 'Resuming...' : 'Break Out'}
                </button>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleBreakIn}
                    className="h-9 rounded-xl bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition shadow-2xs"
                  >
                    <Coffee size={14} />
                    {busy ? 'Starting...' : 'Break In'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handlePunchOut}
                    className="h-9 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition shadow-2xs"
                  >
                    <LogOut size={14} />
                    {busy ? 'Punching Out...' : 'Punch Out'}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Footer link */}
          <div className="mt-2.5 pt-2 border-t border-border flex items-center justify-between text-[11px]">
            <span className="text-muted">
              Net Working Time: <strong className="text-blue-600 tabular-nums">{durationLabel}</strong>
            </span>
            <Link
              to="/hrms/attendance/daily"
              onClick={onClose}
              className="inline-flex items-center gap-1 font-semibold text-blue-600 hover:underline"
            >
              Daily Attendance <ArrowRight size={11} />
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
