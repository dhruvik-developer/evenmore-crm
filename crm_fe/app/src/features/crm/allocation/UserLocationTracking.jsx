import Pagination from '../../../components/ui/Pagination';
import CrmKpiCard from '../common/CrmKpiCard';
import EmployeeLocationMap from './EmployeeLocationMap';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAppStore } from '../../../stores/appStore';
import { useCrmStore } from '../../../stores/crmStore';
import { useLocationSharingStore } from '../../../stores/locationSharingStore';
import { activeDepartmentNames, useDepartmentStore } from '../../../stores/departmentStore';
import { avatarColorFor } from '../../../services/crmSync';
import { deleteUserLocation, listUserLocations } from '../../../services/userLocationService';
import { canUse, isTenantAdmin } from '../../../utils/navAccess';
import {
  Search,
  MapPin,
  Users,
  Wifi,
  WifiOff,
  Navigation,
  Briefcase,
  RefreshCw,
  FileSpreadsheet,
  FileText,
  X,
  MessageCircle,
  LocateFixed,
  Clock,
  Battery,
  Footprints,
  Timer,
  History,
  ChevronLeft,
  ChevronRight,
  CalendarDays,
  CheckCircle2,
  Download,
  Trash2,
} from 'lucide-react';

const PER_PAGE_OPTIONS = [5, 10, 20];

const ONLINE_WINDOW_MS = 15 * 60 * 1000;

function haversineKm(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatDurationMs(ms, { showZero = false } = {}) {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (ms === 0) return showZero ? '0m' : '—';
  const totalMins = Math.round(ms / 60000);
  if (totalMins === 0) return showZero ? '0m' : '—';
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
}

function formatPingTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

function formatCoords(lat, lng, accuracy) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return '';
  const acc = Number.isFinite(accuracy) ? ` (±${Math.round(accuracy)}m)` : '';
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}${acc}`;
}

function mapsUrl(lat, lng) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return `https://www.google.com/maps?q=${lat},${lng}`;
}

function toLogEntry(ping, idx = 0, total = 1, { isOnline = false } = {}) {
  const lat = Number(ping.latitude);
  const lng = Number(ping.longitude);
  const acc = ping.accuracy != null ? Number(ping.accuracy) : null;
  let status = 'GPS Ping';
  if (total === 1) {
    status = isOnline ? 'Started Sharing' : 'Shared Location';
  } else if (idx === total - 1) {
    status = 'Started Sharing';
  } else if (idx === 0) {
    status = isOnline ? 'Latest Location' : 'Ended Sharing';
  }
  return {
    id: ping.id,
    time: formatPingTime(ping.recordedAt),
    status,
    loc: formatCoords(lat, lng, acc) || '—',
    battery: '—',
    lat,
    lng,
  };
}

function summarizeEndpoints(sorted) {
  if (!sorted.length) {
    return { startLocation: null, endLocation: null };
  }
  const first = sorted[sorted.length - 1];
  const last = sorted[0];
  const makePoint = (p) => {
    const lat = Number(p.latitude);
    const lng = Number(p.longitude);
    const acc = p.accuracy != null ? Number(p.accuracy) : null;
    return {
      time: formatPingTime(p.recordedAt),
      loc: formatCoords(lat, lng, acc) || '—',
      lat,
      lng,
    };
  };
  return {
    startLocation: makePoint(first),
    endLocation: makePoint(last),
  };
}

/**
 * Compute distance, worked duration, and idle duration from pings sorted newest-first.
 */
function computeActivityMetrics(sorted, { isToday = true } = {}) {
  if (!sorted.length) {
    return { totalDistKm: 0, worked: '—', idle: '—' };
  }
  let totalDistKm = 0;
  let activeMs = 0;
  let idleMs = 0;

  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    const prevMs = new Date(prev.recordedAt).getTime();
    const currMs = new Date(curr.recordedAt).getTime();
    const gapMs = Number.isFinite(prevMs) && Number.isFinite(currMs) ? Math.max(0, prevMs - currMs) : 0;
    const d = haversineKm(Number(curr.latitude), Number(curr.longitude), Number(prev.latitude), Number(prev.longitude));
    if (Number.isFinite(d)) totalDistKm += d;

    if (gapMs > ONLINE_WINDOW_MS && (!Number.isFinite(d) || d < 0.05)) {
      idleMs += gapMs;
    } else {
      activeMs += gapMs;
    }
  }

  if (isToday) {
    const latestMs = new Date(sorted[0].recordedAt).getTime();
    if (Number.isFinite(latestMs)) {
      const sinceLatestMs = Math.max(0, Date.now() - latestMs);
      if (sinceLatestMs <= ONLINE_WINDOW_MS) {
        activeMs += sinceLatestMs;
      } else {
        idleMs += sinceLatestMs;
      }
    }
  }

  return {
    totalDistKm,
    worked: formatDurationMs(activeMs, { showZero: true }),
    idle: formatDurationMs(idleMs, { showZero: true }),
  };
}

/**
 * Merge a CRM roster member with their day's GPS pings from `/crm/user-locations/`.
 */
function toStaff(member, userPings = [], { isToday = true } = {}) {
  const name = String(member?.name || '').trim();
  const sorted = [...userPings].sort(
    (a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime()
  );
  const latest = sorted[0] || null;
  const lat = latest ? Number(latest.latitude) : null;
  const lng = latest ? Number(latest.longitude) : null;
  const acc = latest?.accuracy != null ? Number(latest.accuracy) : null;
  const latestMs = latest ? new Date(latest.recordedAt).getTime() : NaN;
  const isOnline = Number.isFinite(latestMs) && Date.now() - latestMs <= ONLINE_WINDOW_MS;
  const metrics = computeActivityMetrics(sorted, { isToday });
  const endpoints = summarizeEndpoints(sorted);

  return {
    id: String(member?.id ?? member?.email ?? name),
    name,
    short: name.split(' ')[0] || name,
    email: member?.email || '',
    dept: member?.department || '',
    role: member?.designation || member?.role || '',
    phone: member?.phone || '',
    status: latest ? (isOnline ? 'Online' : 'Offline') : (member?.online ? 'Online' : 'Offline'),
    lastSeen: latest ? formatPingTime(latest.recordedAt) : (member?.lastSeen || '—'),
    lat: Number.isFinite(lat) ? lat : null,
    lng: Number.isFinite(lng) ? lng : null,
    color: avatarColorFor(member?.id ?? name),
    loc: latest ? formatCoords(lat, lng, acc) : (member?.location || ''),
    dist: sorted.length > 1 ? `${metrics.totalDistKm.toFixed(2)} km` : (latest ? '0.00 km' : (member?.distance || '—')),
    worked: sorted.length > 0 ? metrics.worked : (member?.worked || '—'),
    idle: sorted.length > 0 ? metrics.idle : (member?.idle || '—'),
    atSite: latest ? (isOnline ? 'Active in Field' : 'Last Ping Logged') : (member?.atSite || '—'),
    battery: member?.battery ?? null,
    startLocation: endpoints.startLocation,
    endLocation: endpoints.endLocation,
    activity: sorted.slice(0, 8).map((p) => ({
      id: p.id,
      title: 'Location Ping',
      sub: formatCoords(Number(p.latitude), Number(p.longitude), p.accuracy != null ? Number(p.accuracy) : null),
      time: formatPingTime(p.recordedAt),
      tone: isOnline ? '#10b981' : '#64748b',
    })),
    logs: sorted.map((p, idx) => toLogEntry(p, idx, sorted.length, { isOnline })),
  };
}

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function nowLabel() {
  return new Date().toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function initials(name) {
  return String(name || '').split(' ').filter(Boolean).map((p) => p[0]).join('').slice(0, 2).toUpperCase();
}

function downloadCsv(filename, rows) {
  const body = rows.map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob([body], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export default function UserLocationTracking() {
  const currentUser = useAppStore((s) => s.currentUser);
  const permissions = useAppStore((s) => s.permissions);
  const roster = useCrmStore((s) => s.teamMembers);
  const departments = useDepartmentStore((s) => s.departments);
  const loadDepartments = useDepartmentStore((s) => s.load);
  const [date, setDate] = useState(todayISO);
  const [pings, setPings] = useState([]);
  const isTrackingSelf = useLocationSharingStore((s) => s.isSharing);
  const sharingLocation = useLocationSharingStore((s) => s.isLocating);
  const startLocationSharing = useLocationSharingStore((s) => s.start);
  const stopLocationSharing = useLocationSharingStore((s) => s.stop);

  const canViewAllLocations = useMemo(
    () => isTenantAdmin(currentUser) || canUse(['view_user_locations', 'edit_user_locations', 'manage_user_allocations'], permissions),
    [currentUser, permissions]
  );
  const canEditLocations = useMemo(
    () => isTenantAdmin(currentUser) || canUse(['edit_user_locations', 'manage_user_allocations'], permissions),
    [currentUser, permissions]
  );
  const isViewOnly = canViewAllLocations && !canEditLocations;
  const canShareOwnLocation = !isViewOnly;

  const [search, setSearch] = useState('');
  const [dept, setDept] = useState('All');
  const [status, setStatus] = useState('All');
  const [mapType, setMapType] = useState('map');
  const [focusRequest, setFocusRequest] = useState(null);
  const [selectedId, setSelectedId] = useState('');
  const [tab, setTab] = useState('live');
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(10);
  const [reportsOpen, setReportsOpen] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(nowLabel);

  const effectiveDate = canViewAllLocations ? date : todayISO();
  const [toastMessage, setToastMessage] = useState(null);
  const isToday = effectiveDate === todayISO();
  const isLiveActive = isToday;
  const [activeMessageStaff, setActiveMessageStaff] = useState(null);
  const [messageText, setMessageText] = useState('');
  const [historyModalStaff, setHistoryModalStaff] = useState(null);
  const [historyDate, setHistoryDate] = useState(todayISO);
  const [historyRows, setHistoryRows] = useState(null);

  const loadLocations = useCallback(async () => {
    try {
      const rows = await listUserLocations({ date: effectiveDate });
      setPings(rows);
      setUpdatedAt(nowLabel());
    } catch {
      // Keep existing pings visible if a background poll fails.
    }
  }, [effectiveDate]);

  useEffect(() => {
    const crm = useCrmStore.getState();
    if (!roster || roster.length === 0) {
      crm.hydrate?.({ force: true });
    } else {
      crm.refreshTeamRoster?.();
    }
    loadDepartments({ force: true });
  }, [loadDepartments]);

  useEffect(() => {
    loadLocations();
  }, [loadLocations]);

  useEffect(() => {
    if (!isLiveActive) return undefined;
    const t = setInterval(() => {
      loadLocations();
    }, 10000);
    return () => clearInterval(t);
  }, [isLiveActive, loadLocations]);

  useEffect(() => {
    if (!historyModalStaff) {
      setHistoryRows(null);
      return undefined;
    }
    let cancelled = false;
    const queryDate = canViewAllLocations ? historyDate : todayISO();
    listUserLocations({ userId: historyModalStaff.id, date: queryDate })
      .then((rows) => {
        if (!cancelled) setHistoryRows(rows);
      })
      .catch(() => {
        if (!cancelled) setHistoryRows([]);
      });
    return () => {
      cancelled = true;
    };
  }, [historyModalStaff, historyDate, canViewAllLocations]);

  const historySummary = useMemo(() => {
    if (!historyModalStaff) return null;
    if (historyRows == null) {
      return {
        logs: historyModalStaff.logs,
        dist: historyModalStaff.dist,
        worked: historyModalStaff.worked,
        idle: historyModalStaff.idle,
        atSite: historyModalStaff.atSite,
        startLocation: historyModalStaff.startLocation,
        endLocation: historyModalStaff.endLocation,
      };
    }
    const sorted = [...historyRows].sort(
      (a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime()
    );
    const latest = sorted[0] || null;
    const latestMs = latest ? new Date(latest.recordedAt).getTime() : NaN;
    const isOnline = Number.isFinite(latestMs) && Date.now() - latestMs <= ONLINE_WINDOW_MS;
    const metrics = computeActivityMetrics(sorted, { isToday: historyDate === todayISO() });
    const endpoints = summarizeEndpoints(sorted);
    return {
      logs: sorted.map((p, idx) => toLogEntry(p, idx, sorted.length, { isOnline })),
      dist: sorted.length > 1 ? `${metrics.totalDistKm.toFixed(2)} km` : (latest ? '0.00 km' : '—'),
      worked: metrics.worked,
      idle: metrics.idle,
      atSite: latest ? (isOnline ? 'Active in Field' : 'Last Ping Logged') : 'No Pings',
      startLocation: endpoints.startLocation,
      endLocation: endpoints.endLocation,
    };
  }, [historyModalStaff, historyRows, historyDate]);

  const STAFF = useMemo(() => {
    const myId = currentUser?.id != null ? String(currentUser.id) : '';
    const myEmail = String(currentUser?.email || '').trim().toLowerCase();
    const isSelfMember = (m) => {
      if (!myId && !myEmail) return false;
      if (myId && m?.id != null && String(m.id) === myId) return true;
      const email = String(m?.email || '').trim().toLowerCase();
      return Boolean(myEmail && email && email === myEmail);
    };

    const byUser = new Map();
    for (const row of pings) {
      const uid = String(row.userId || '');
      if (!uid) continue;
      if (!canViewAllLocations && myId && uid !== myId) continue;
      if (!byUser.has(uid)) byUser.set(uid, []);
      byUser.get(uid).push(row);
    }
    const seen = new Set();
    const list = (roster || [])
      .filter((m) => {
        if (!canViewAllLocations && !isSelfMember(m)) return false;
        const key = String(m?.id ?? m?.email ?? m?.name ?? '');
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((m) => toStaff(m, byUser.get(String(m?.id ?? '')) || [], { isToday }));

    // Fallback: if any user has recorded GPS pings (e.g., currentUser or superuser
    // before/outside team_roster), still display them on the map and table.
    byUser.forEach((userPings, uid) => {
      if (seen.has(uid)) return;
      if (!canViewAllLocations && myId && uid !== myId) return;
      seen.add(uid);
      const isMe = myId !== '' && myId === uid;
      const fallbackMember = isMe
        ? currentUser
        : { id: uid, name: userPings[0]?.userName || `User ${uid.slice(0, 6)}` };
      list.push(toStaff(fallbackMember, userPings, { isToday }));
    });

    if (!canViewAllLocations && currentUser && myId && !seen.has(myId)) {
      list.push(toStaff(currentUser, byUser.get(myId) || [], { isToday }));
    }

    return list;
  }, [roster, pings, currentUser, isToday, canViewAllLocations]);
  const DEPTS = useMemo(() => activeDepartmentNames(departments), [departments]);

  const showToast = (msg) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return STAFF.filter((s) => {
      if (dept !== 'All' && s.dept !== dept) return false;
      if (status !== 'All' && s.status !== status) return false;
      if (!q) return true;
      return (s.name + ' ' + s.id + ' ' + s.phone).toLowerCase().includes(q);
    });
  }, [STAFF, search, dept, status]);

  const online = STAFF.filter((s) => s.status === 'Online');
  const offline = STAFF.filter((s) => s.status !== 'Online');
  const selected = selectedId ? STAFF.find((s) => s.id === selectedId) || null : null;
  const located = filtered.filter((s) => s.lat != null && s.lng != null);
  const pct = (n) => `${STAFF.length ? ((n / STAFF.length) * 100).toFixed(1) : '0.0'}%`;

  const totalPages = Math.max(1, Math.ceil(filtered.length / perPage));
  const safePage = Math.min(page, totalPages);
  const pageItems = filtered.slice((safePage - 1) * perPage, safePage * perPage);

  useEffect(() => {
    setPage(1);
  }, [search, dept, status, perPage]);

  function handleLocateStaff(staff) {
    setSelectedId(staff.id);
    if (staff.lat == null || staff.lng == null) {
      showToast(`No GPS coordinates recorded for ${staff.name}`);
      return;
    }
    setFocusRequest({ id: staff.id, seq: Date.now() });
    showToast(`Focused map location for ${staff.name}`);
  }

  function handleOpenMessage(staff) {
    setActiveMessageStaff(staff);
    setMessageText('');
  }

  function handleSendMessage() {
    if (!activeMessageStaff) return;
    const body = messageText.trim();
    if (!body) {
      showToast('Please enter a message.');
      return;
    }
    const digits = String(activeMessageStaff.phone || '').replace(/[^\d]/g, '');
    if (!digits) {
      showToast(`No phone number on record for ${activeMessageStaff.name}.`);
      return;
    }
    const whatsappUrl = `https://wa.me/${digits}?text=${encodeURIComponent(body)}`;
    window.open(whatsappUrl, '_blank', 'noopener,noreferrer');
    showToast(`Opening WhatsApp for ${activeMessageStaff.name}...`);
    setActiveMessageStaff(null);
    setMessageText('');
  }

  function handleOpenHistory(staff) {
    if (!staff && !selected) return;
    setHistoryDate(effectiveDate);
    setHistoryModalStaff(staff || selected);
  }

  async function handleDeletePing(pingId) {
    if (!canEditLocations || !pingId) return;
    try {
      await deleteUserLocation(pingId);
      setHistoryRows((prev) => (Array.isArray(prev) ? prev.filter((r) => r.id !== pingId) : prev));
      await loadLocations();
      showToast('Location record deleted.');
    } catch (err) {
      showToast(err?.message || 'Failed to delete location record.');
    }
  }

  function handleShareMyLocation() {
    if (!isToday) return;
    startLocationSharing({
      userId: currentUser?.id,
      onPingSaved: async () => {
        await loadLocations();
        if (!isTrackingSelf) {
          showToast('Your live GPS location is now being shared!');
        }
      },
      onError: (msg) => showToast(msg),
    });
  }

  async function handleStopSharingLocation() {
    await stopLocationSharing({
      onPingSaved: loadLocations,
    });
    await loadLocations();
    showToast('Live location sharing stopped.');
  }

  function exportExcel() {
    downloadCsv('user_locations.csv', [
      ['ID', 'Name', 'Department', 'Role', 'Phone', 'Status', 'Last Seen', 'Location'],
      ...filtered.map((s) => [s.id, s.name, s.dept, s.role, s.phone, s.status, s.lastSeen, s.loc]),
    ]);
    showToast('User locations exported to CSV.');
  }

  function escapeHtml(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function exportPdf() {
    const w = window.open('', '_blank', 'width=1000,height=700');
    if (!w) return;
    const rows = filtered.map((s) => `<tr><td>${escapeHtml(s.id)}</td><td>${escapeHtml(s.name)}</td><td>${escapeHtml(s.dept)}</td><td>${escapeHtml(s.status)}</td><td>${escapeHtml(s.lastSeen)}</td></tr>`).join('');
    w.document.write(`<!doctype html><html><head><title>User Locations</title><style>body{font-family:Arial;color:#172033;padding:24px}table{border-collapse:collapse;width:100%;font-size:11px}th,td{border:1px solid #cbd5e1;padding:7px;text-align:left}th{background:#e2e8f0}</style></head><body><h1>User Location Tracking</h1><table><thead><tr><th>ID</th><th>Name</th><th>Department</th><th>Status</th><th>Last Seen</th></tr></thead><tbody>${rows}</tbody></table></body></html>`);
    w.document.close();
    w.focus();
    showToast('PDF print preview generated.');
  }

  return (
    <div className="space-y-4">
      {toastMessage && createPortal(
        <div className="fixed top-6 right-6 z-[2147483000] bg-[#0f172a] text-white px-4 py-3 rounded-xl shadow-2xl flex items-center gap-3 border border-slate-700 animate-in fade-in slide-in-from-top-4 duration-200 pointer-events-auto">
          <CheckCircle2 size={18} className="text-emerald-400 flex-shrink-0" />
          <span className="text-sm font-medium">{toastMessage}</span>
        </div>,
        document.body
      )}

      <div className="flex flex-col xl:flex-row xl:items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight">User Location Tracking</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {canEditLocations
              ? "Track your team's live location, activity and working hours in real time."
              : isViewOnly
                ? "View-only access: monitor your team's live location, activity and working hours."
                : 'Share and view your own live location and current day activity.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label
            className={`inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs font-medium text-slate-600 ${!canViewAllLocations ? 'opacity-75' : ''}`}
            title={!canViewAllLocations ? 'Employees can only view current day data' : undefined}
          >
            <CalendarDays size={14} className="text-slate-400" />
            <input
              type="date"
              value={effectiveDate}
              disabled={!canViewAllLocations}
              onChange={(e) => {
                if (canViewAllLocations) setDate(e.target.value);
              }}
              className="outline-none bg-transparent text-xs text-slate-700 disabled:cursor-not-allowed"
            />
          </label>
          {canShareOwnLocation && (!isTrackingSelf ? (
            <button
              type="button"
              onClick={handleShareMyLocation}
              disabled={!isToday || sharingLocation}
              title={!isToday ? 'Location sharing is only available for today' : undefined}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-lg text-xs font-bold transition cursor-pointer"
            >
              <LocateFixed size={14} /> {sharingLocation ? 'Locating...' : 'Share My Location'}
            </button>
          ) : (
            <div className="inline-flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-3 py-2 bg-emerald-50 border border-emerald-200 text-emerald-700 rounded-lg text-xs font-bold">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" /> Sharing Live
              </span>
              <button
                type="button"
                onClick={handleStopSharingLocation}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold transition cursor-pointer"
              >
                <X size={14} /> Stop Sharing Location
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => setReportsOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-50 transition cursor-pointer"
          >
            <FileText size={14} /> Reports
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3">
        <CrmKpiCard label="Total Employees" value={STAFF.length} icon={Users} tone="blue" />
        <CrmKpiCard label="Online Now" value={online.length} icon={Wifi} tone="emerald"> <em className="not-italic text-[11px] font-bold text-emerald-600">{pct(online.length)}</em></CrmKpiCard>
        <CrmKpiCard label="Offline" value={offline.length} icon={WifiOff} tone="rose"> <em className="not-italic text-[11px] font-bold text-slate-400">{pct(offline.length)}</em></CrmKpiCard>
        <CrmKpiCard label="Tracked with Location" value={STAFF.filter((s) => s.lat != null && s.lng != null).length} icon={Navigation} tone="purple" />
        <CrmKpiCard label="Out of Office" value={STAFF.filter((s) => s.atSite === 'Out of Office').length} icon={Briefcase} tone="amber" />
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-[220px] flex-1">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name, ID, mobile..." className="w-full pl-9 pr-3 py-2 bg-white border border-slate-200 rounded-lg text-xs focus:outline-none focus:border-blue-500" />
        </div>
        <select value={dept} onChange={(e) => setDept(e.target.value)} className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs text-slate-700 focus:outline-none focus:border-blue-500 cursor-pointer">
          <option value="All">All Departments</option>
          {DEPTS.map((d) => <option key={d} value={d}>{d}</option>)}
        </select>
        <select value={status} onChange={(e) => setStatus(e.target.value)} className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs text-slate-700 focus:outline-none focus:border-blue-500 cursor-pointer">
          <option value="All">All Status</option>
          <option value="Online">Online</option>
          <option value="Offline">Offline</option>
        </select>
        <button type="button" onClick={() => { setSearch(''); setDept('All'); setStatus('All'); showToast('Filters reset'); }} className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer">Reset</button>
        <button type="button" onClick={() => { loadLocations(); showToast('Live location data refreshed!'); }} className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer">
          <RefreshCw size={13} /> Auto Refresh
        </button>
        <button type="button" onClick={exportExcel} className="inline-flex items-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition cursor-pointer">
          <FileSpreadsheet size={13} /> Excel
        </button>
        <button type="button" onClick={exportPdf} className="inline-flex items-center gap-1.5 px-3 py-2 bg-rose-500 hover:bg-rose-600 text-white rounded-lg text-xs font-bold transition cursor-pointer">
          <FileText size={13} /> PDF
        </button>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className={`${selected ? 'xl:col-span-2' : 'xl:col-span-3'} space-y-4`}>
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 lg:gap-0 px-4 py-3 border-b border-slate-100">
              <div>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5"><span className={`w-2 h-2 rounded-full ${isLiveActive ? 'bg-emerald-500 animate-pulse' : 'bg-slate-300'}`} /> Live Employee Locations</h3>
                <p className="text-[11px] text-slate-400 mt-0.5">Real-time tracking. Last updated: {updatedAt}</p>
              </div>
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-[11px] font-bold">
                <button type="button" onClick={() => setMapType('map')} className={`px-3 py-1 rounded-md transition cursor-pointer ${mapType === 'map' ? 'bg-blue-600 text-white' : 'text-slate-500'}`}>Map</button>
                <button type="button" onClick={() => setMapType('sat')} className={`px-3 py-1 rounded-md transition cursor-pointer ${mapType === 'sat' ? 'bg-blue-600 text-white' : 'text-slate-500'}`}>Satellite</button>
              </div>
            </div>
            <EmployeeLocationMap
              staff={located}
              selectedId={selected?.id || ''}
              mapType={mapType}
              focusRequest={focusRequest}
              fitKey={`${effectiveDate}|${dept}|${status}`}
              onSelectStaff={handleLocateStaff}
            />
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-100">
              <div className="text-sm font-bold text-slate-900">All Users ({filtered.length})</div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse min-w-[760px]">
                <thead>
                  <tr className="border-b border-slate-100 text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                    <th className="px-4 py-2.5">#</th>
                    <th className="px-2 py-2.5">Employee</th>
                    <th className="px-2 py-2.5">Department</th>
                    <th className="px-2 py-2.5">Contact</th>
                    <th className="px-2 py-2.5">Status</th>
                    <th className="px-2 py-2.5">Last Seen</th>
                    <th className="px-3 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {pageItems.map((s, i) => (
                    <tr key={s.id} onClick={() => setSelectedId(s.id)} className={`cursor-pointer transition ${selectedId === s.id ? 'bg-blue-50/60' : 'hover:bg-slate-50/60'}`}>
                      <td className="px-4 py-2.5 text-slate-400">{(safePage - 1) * perPage + i + 1}</td>
                      <td className="px-2 py-2.5">
                        <span className="flex items-center gap-2">
                          <span className="w-7 h-7 rounded-full grid place-items-center text-[11px] font-bold text-white shrink-0" style={{ background: s.color }}>{initials(s.name)}</span>
                          <span><strong className="block text-slate-800 leading-tight">{s.name}</strong>{s.email && <span className="block text-[11px] text-slate-400 truncate">{s.email}</span>}</span>
                        </span>
                      </td>
                      <td className="px-2 py-2.5 text-slate-600">
                        <span className="block font-medium leading-tight">{s.dept || '—'}</span>
                        {s.role && <span className="block text-[11px] text-slate-400 leading-tight mt-0.5">{s.role}</span>}
                      </td>
                      <td className="px-2 py-2.5 text-slate-500 font-mono text-[11px]">{s.phone || '—'}</td>
                      <td className="px-2 py-2.5">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border ${s.status === 'Online' ? 'bg-emerald-50 text-emerald-600 border-emerald-200' : 'bg-rose-50 text-rose-500 border-rose-200'}`}>
                          <span className={`w-1.5 h-1.5 rounded-full ${s.status === 'Online' ? 'bg-emerald-500' : 'bg-rose-500'}`} />{s.status}
                        </span>
                      </td>
                      <td className="px-2 py-2.5 text-slate-400 text-[11px]">{s.lastSeen}</td>
                      <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                        <span className="flex items-center justify-end gap-1">
                          <button type="button" onClick={() => handleLocateStaff(s)} title="Locate on Map" className="p-1.5 text-blue-500 hover:bg-blue-50 rounded-lg cursor-pointer"><LocateFixed size={14} /></button>
                          {canEditLocations && (
                            <button type="button" onClick={() => handleOpenMessage(s)} title="Send WhatsApp Message" className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg cursor-pointer"><MessageCircle size={14} /></button>
                          )}
                        </span>
                      </td>
                    </tr>
                  ))}
                  {pageItems.length === 0 && (
                    <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-400">{STAFF.length === 0 ? 'No users on the CRM roster yet.' : 'No employees match the filters.'}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="border-t border-border-subtle px-3">
              <Pagination
                total={filtered.length}
                page={safePage}
                pageSize={perPage}
                pageSizeOptions={[5, 10, 20, 50]}
                onPageSizeChange={(sz) => { setPerPage(sz); setPage(1); }}
                onChange={setPage}
              />
            </div>
          </div>
        </div>

        {selected && (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden h-fit xl:sticky xl:top-4">
          <div className="flex items-center gap-2.5 px-4 py-3 border-b border-slate-100">
            <span className="w-9 h-9 rounded-full grid place-items-center text-xs font-bold text-white shrink-0" style={{ background: selected.color }}>{initials(selected.name)}</span>
            <div className="flex-1 min-w-0">
              <strong className="block text-sm text-slate-900 truncate">{selected.name}</strong>
              <span className="block text-[11px] text-slate-400 truncate">{[selected.dept, selected.role].filter(Boolean).join(' | ')}</span>
            </div>
            <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${selected.status === 'Online' ? 'bg-emerald-50 text-emerald-600 border-emerald-200' : 'bg-slate-100 text-slate-500 border-slate-200'}`}>{selected.status}</span>
            <button type="button" onClick={() => setSelectedId('')} aria-label="Close user details" className="text-slate-300 hover:text-slate-500 cursor-pointer"><X size={15} /></button>
          </div>
          <div className="flex gap-1 px-4 pt-3 text-[11px] font-bold">
            {[['live', 'Live Info'], ['history', 'Activity History']].map(([k, label]) => (
              <button key={k} type="button" onClick={() => setTab(k)} className={`px-3 py-1.5 rounded-lg transition cursor-pointer ${tab === k ? 'bg-blue-50 text-blue-600' : 'text-slate-400 hover:text-slate-600'}`}>{label}</button>
            ))}
          </div>
          <div className="p-4">
            {tab === 'live' && (
              <div className="space-y-3">
                <div className="rounded-xl border border-slate-200 p-3">
                  <p className="text-[11px] font-bold text-slate-700 flex items-center gap-1.5"><MapPin size={13} className="text-blue-500" /> Current Location</p>
                  <p className="text-[11px] text-slate-500 mt-1">{selected.loc || 'Location not available'}</p>
                  {selected.lat != null && selected.lng != null && (
                    <div className="flex items-center gap-3 mt-1">
                      <a
                        href={`https://www.google.com/maps?q=${selected.lat},${selected.lng}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[11px] font-bold text-emerald-600 hover:underline"
                      >
                        Open in Google Maps
                      </a>
                    </div>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2.5 text-center">
                  <div className="rounded-xl bg-slate-50 border border-slate-100 p-2.5"><Footprints size={15} className="mx-auto text-slate-400" /><p className="text-[11px] text-slate-400 mt-1">Distance</p><strong className="text-xs text-slate-800">{selected.dist}</strong></div>
                  <div className="rounded-xl bg-slate-50 border border-slate-100 p-2.5"><Clock size={15} className="mx-auto text-slate-400" /><p className="text-[11px] text-slate-400 mt-1">Last Update</p><strong className="text-xs text-slate-800">{selected.lastSeen}</strong></div>
                  <div className="rounded-xl bg-slate-50 border border-slate-100 p-2.5"><Timer size={15} className="mx-auto text-slate-400" /><p className="text-[11px] text-slate-400 mt-1">Worked Time</p><strong className="text-xs text-slate-800">{selected.worked}</strong></div>
                  <div className="rounded-xl bg-slate-50 border border-slate-100 p-2.5"><History size={15} className="mx-auto text-slate-400" /><p className="text-[11px] text-slate-400 mt-1">Idle Time</p><strong className="text-xs text-slate-800">{selected.idle}</strong></div>
                </div>
                <div className="rounded-xl border border-slate-200 p-2.5 text-[11px] space-y-2">
                  <div>
                    <p className="text-slate-400 text-[11px]">Location Status</p>
                    <strong className="text-emerald-600 flex items-center gap-1 mt-0.5"><span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />{selected.atSite}</strong>
                  </div>
                  {selected.startLocation && (
                    <div className="pt-1.5 border-t border-slate-100">
                      <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400 block">Started Sharing From ({selected.startLocation.time})</span>
                      {mapsUrl(selected.startLocation.lat, selected.startLocation.lng) ? (
                        <a href={mapsUrl(selected.startLocation.lat, selected.startLocation.lng)} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline font-mono text-[11px] break-all">
                          {selected.startLocation.loc}
                        </a>
                      ) : (
                        <span className="text-slate-700 font-mono text-[11px]">{selected.startLocation.loc}</span>
                      )}
                    </div>
                  )}
                  {selected.endLocation && (
                    <div className="pt-1.5 border-t border-slate-100">
                      <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400 block">
                        {selected.status === 'Online' ? 'Latest Location' : 'Ended Sharing At'} ({selected.endLocation.time})
                      </span>
                      {mapsUrl(selected.endLocation.lat, selected.endLocation.lng) ? (
                        <a href={mapsUrl(selected.endLocation.lat, selected.endLocation.lng)} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline font-mono text-[11px] break-all">
                          {selected.endLocation.loc}
                        </a>
                      ) : (
                        <span className="text-slate-700 font-mono text-[11px]">{selected.endLocation.loc}</span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
            {tab !== 'live' && (
              <div className="space-y-0">
                <p className="text-[11px] font-bold text-slate-500 mb-2">Today's Activity</p>
                {selected.activity.length === 0 && (
                  <p className="text-[11px] text-slate-400 pb-2">No activity recorded today.</p>
                )}
                {selected.activity.map((a, idx) => (
                  <div key={a.id || idx} className="flex gap-2.5 pb-3.5 relative">
                    <span className="flex flex-col items-center">
                      <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: a.tone }} />
                      <span className="w-px flex-1 bg-slate-200" />
                    </span>
                    <div className="flex-1 flex items-start justify-between gap-2">
                      <div><strong className="block text-[11px] text-slate-800">{a.title}</strong><span className="block text-[11px] text-slate-400">{a.sub}</span></div>
                      <span className="text-[11px] text-slate-400 font-mono whitespace-nowrap">{a.time}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <button type="button" onClick={() => handleOpenHistory(selected)} className="w-full mt-3 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold transition cursor-pointer">View Full History</button>
          </div>
        </div>
        )}
      </div>

      {activeMessageStaff && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center z-50 p-2 sm:p-4" onClick={() => setActiveMessageStaff(null)}>
          <div onClick={(e) => e.stopPropagation()} className="bg-white rounded-2xl shadow-2xl w-full max-w-md border border-slate-200 overflow-hidden animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <span className="w-8 h-8 rounded-full grid place-items-center text-xs font-bold text-white" style={{ background: activeMessageStaff.color }}>
                  {initials(activeMessageStaff.name)}
                </span>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Message {activeMessageStaff.name}</h3>
                  <span className="text-[11px] text-slate-400 font-mono">{activeMessageStaff.phone}</span>
                </div>
              </div>
              <button type="button" onClick={() => setActiveMessageStaff(null)} className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer"><X size={18} /></button>
            </div>
            <div className="p-5 space-y-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1.5">Quick Templates</label>
                <div className="flex flex-wrap gap-1.5">
                  {['Where are you currently?', 'Please check-in at office', 'Client update requested', 'Call manager ASAP'].map((tmpl) => (
                    <button type="button" key={tmpl} onClick={() => setMessageText(tmpl)} className="px-2.5 py-1 bg-slate-100 hover:bg-blue-50 hover:text-blue-600 text-slate-600 rounded-lg text-[11px] font-medium transition cursor-pointer">
                      {tmpl}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1.5">Custom Message</label>
                <textarea
                  rows={4}
                  value={messageText}
                  onChange={(e) => setMessageText(e.target.value)}
                  placeholder="Type message or broadcast instruction here..."
                  className="w-full px-3.5 py-2.5 border border-slate-200 rounded-xl text-xs text-slate-800 focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 px-5 py-3.5 bg-slate-50/80 border-t border-slate-100">
              <button type="button" onClick={() => setActiveMessageStaff(null)} className="px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 text-xs font-semibold rounded-xl cursor-pointer">
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSendMessage}
                disabled={!messageText.trim()}
                className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold rounded-xl shadow-xs transition flex items-center gap-1.5 cursor-pointer"
              >
                <MessageCircle size={13} /> Send &amp; Open WhatsApp
              </button>
            </div>
          </div>
        </div>
      )}

      {historyModalStaff && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center z-50 p-2 sm:p-4" onClick={() => setHistoryModalStaff(null)}>
          <div onClick={(e) => e.stopPropagation()} className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh] animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between gap-3 lg:gap-0 px-5 py-4 border-b border-slate-100 bg-slate-50/50">
              <div className="flex items-center gap-3 min-w-0 lg:min-w-auto">
                <span className="w-10 h-10 rounded-full grid place-items-center text-xs font-bold text-white shadow-sm" style={{ background: historyModalStaff.color }}>
                  {initials(historyModalStaff.name)}
                </span>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">{historyModalStaff.name} — Full Location History</h3>
                  <p className="text-[11px] text-slate-500">{[historyModalStaff.dept, historyModalStaff.role, historyModalStaff.phone].filter(Boolean).join(' • ')}</p>
                </div>
              </div>
              <button type="button" onClick={() => setHistoryModalStaff(null)} className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer"><X size={18} /></button>
            </div>
            <div className="p-5 overflow-y-auto space-y-4">
              <div className="flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 lg:gap-0 bg-blue-50 border border-blue-100 rounded-xl p-3">
                <div className="flex items-center gap-2 text-xs text-blue-900 font-semibold">
                  <CalendarDays size={16} className="text-blue-600" />
                  <span>Log Date:</span>
                  <input
                    type="date"
                    value={canViewAllLocations ? historyDate : todayISO()}
                    disabled={!canViewAllLocations}
                    onChange={(e) => {
                      if (canViewAllLocations) setHistoryDate(e.target.value);
                    }}
                    className="bg-white border border-blue-200 rounded-lg px-2 py-1 text-xs text-slate-700 outline-none disabled:opacity-75 disabled:cursor-not-allowed"
                  />
                </div>
                <span className="text-[11px] font-bold text-blue-700 bg-blue-100 px-2.5 py-1 rounded-full">
                  Status: {historySummary?.atSite ?? historyModalStaff.atSite}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center">
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5">
                  <Footprints size={16} className="mx-auto text-blue-600 mb-1" />
                  <span className="block text-[11px] text-slate-400">Total Distance</span>
                  <strong className="text-xs font-bold text-slate-800">{historySummary?.dist ?? historyModalStaff.dist}</strong>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5">
                  <Timer size={16} className="mx-auto text-purple-600 mb-1" />
                  <span className="block text-[11px] text-slate-400 font-medium">Worked Hours</span>
                  <strong className="text-xs font-bold text-slate-800">{historySummary?.worked ?? historyModalStaff.worked}</strong>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5">
                  <Clock size={16} className="mx-auto text-amber-600 mb-1" />
                  <span className="block text-[11px] text-slate-400 font-medium">Idle Duration</span>
                  <strong className="text-xs font-bold text-slate-800">{historySummary?.idle ?? historyModalStaff.idle}</strong>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5">
                  <Battery size={16} className="mx-auto text-emerald-600 mb-1" />
                  <span className="block text-[11px] text-slate-400 font-medium">Battery Level</span>
                  <strong className="text-xs font-bold text-slate-800">{historyModalStaff.battery != null ? `${historyModalStaff.battery}%` : '—'}</strong>
                </div>
              </div>

              {(historySummary?.startLocation || historySummary?.endLocation) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-3 text-xs">
                    <span className="block text-[10px] font-bold uppercase tracking-wide text-emerald-700">Started Sharing From</span>
                    {historySummary?.startLocation ? (
                      <>
                        <p className="text-[11px] font-mono text-slate-700 mt-1">{historySummary.startLocation.time}</p>
                        {mapsUrl(historySummary.startLocation.lat, historySummary.startLocation.lng) ? (
                          <a href={mapsUrl(historySummary.startLocation.lat, historySummary.startLocation.lng)} target="_blank" rel="noopener noreferrer" className="text-[11px] font-mono text-blue-600 hover:underline break-all">
                            {historySummary.startLocation.loc}
                          </a>
                        ) : (
                          <span className="text-[11px] font-mono text-slate-600">{historySummary.startLocation.loc}</span>
                        )}
                      </>
                    ) : (
                      <span className="text-[11px] text-slate-400">—</span>
                    )}
                  </div>
                  <div className="bg-rose-50/60 border border-rose-200 rounded-xl p-3 text-xs">
                    <span className="block text-[10px] font-bold uppercase tracking-wide text-rose-700">
                      {historySummary?.atSite === 'Active in Field' ? 'Latest Shared Location' : 'Ended Sharing At'}
                    </span>
                    {historySummary?.endLocation ? (
                      <>
                        <p className="text-[11px] font-mono text-slate-700 mt-1">{historySummary.endLocation.time}</p>
                        {mapsUrl(historySummary.endLocation.lat, historySummary.endLocation.lng) ? (
                          <a href={mapsUrl(historySummary.endLocation.lat, historySummary.endLocation.lng)} target="_blank" rel="noopener noreferrer" className="text-[11px] font-mono text-blue-600 hover:underline break-all">
                            {historySummary.endLocation.loc}
                          </a>
                        ) : (
                          <span className="text-[11px] font-mono text-slate-600">{historySummary.endLocation.loc}</span>
                        )}
                      </>
                    ) : (
                      <span className="text-[11px] text-slate-400">—</span>
                    )}
                  </div>
                </div>
              )}

              <div>
                <h4 className="text-xs font-bold text-slate-800 mb-2.5">Chronological Movement & GPS Timeline</h4>
                <div className="border border-slate-200 rounded-xl overflow-x-auto text-xs">
                  <table className="w-full text-left border-collapse min-w-[480px] lg:min-w-0">
                    <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase">
                      <tr>
                        <th className="px-3 py-2">Timestamp</th>
                        <th className="px-3 py-2">Activity Stage</th>
                        <th className="px-3 py-2">Location Point</th>
                        <th className="px-3 py-2 text-right">Battery</th>
                        {canEditLocations && <th className="px-3 py-2 text-right">Action</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-[11px]">
                      {(historySummary?.logs ?? historyModalStaff.logs).length === 0 && (
                        <tr><td colSpan={canEditLocations ? 5 : 4} className="px-3 py-6 text-center text-slate-400">No location history for this date.</td></tr>
                      )}
                      {(historySummary?.logs ?? historyModalStaff.logs).map((log, idx) => (
                        <tr key={log.id || idx} className="hover:bg-slate-50/70">
                          <td className="px-3 py-2.5 font-mono text-slate-500 font-semibold">{log.time}</td>
                          <td className="px-3 py-2.5 font-bold text-slate-800">{log.status}</td>
                          <td className="px-3 py-2.5 text-slate-600">
                            {mapsUrl(log.lat, log.lng) ? (
                              <a href={mapsUrl(log.lat, log.lng)} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline font-mono">
                                {log.loc}
                              </a>
                            ) : (
                              log.loc
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-semibold text-emerald-600">{log.battery}</td>
                          {canEditLocations && (
                            <td className="px-3 py-2.5 text-right">
                              <button
                                type="button"
                                onClick={() => handleDeletePing(log.id)}
                                title="Delete location record"
                                className="p-1 text-rose-500 hover:bg-rose-50 rounded cursor-pointer"
                              >
                                <Trash2 size={13} />
                              </button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
            <div className="flex justify-between items-center px-5 py-3.5 bg-slate-50 border-t border-slate-100">
              <button type="button" onClick={() => downloadCsv(`location_history_${historyModalStaff.id}.csv`, [['Time', 'Status', 'Location', 'Battery'], ...(historySummary?.logs ?? historyModalStaff.logs).map((l) => [l.time, l.status, l.loc, l.battery])])} className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl transition flex items-center gap-1.5 cursor-pointer">
                <Download size={13} /> Export Route Log
              </button>
              <button type="button" onClick={() => setHistoryModalStaff(null)} className="px-4 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-700 text-xs font-semibold rounded-xl cursor-pointer">
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {reportsOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Tracking Report — ${effectiveDate}`}
          className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center z-50 p-2 sm:p-4"
          onMouseDown={() => setReportsOpen(false)}
        >
          <div onMouseDown={(e) => e.stopPropagation()} className="bg-white rounded-2xl shadow-xl w-full max-w-md border border-slate-200 overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
              <h2 className="text-sm font-bold text-slate-900">Tracking Report — {effectiveDate}</h2>
              <button type="button" aria-label="Close" onClick={() => setReportsOpen(false)} className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer"><X size={18} /></button>
            </div>
            <div className="p-5 space-y-2.5 text-xs">
              <div className="flex justify-between bg-slate-50 rounded-lg px-3 py-2"><span className="text-slate-500">Total employees</span><strong>{STAFF.length}</strong></div>
              <div className="flex justify-between bg-slate-50 rounded-lg px-3 py-2"><span className="text-slate-500">Online</span><strong className="text-emerald-600">{online.length}</strong></div>
              <div className="flex justify-between bg-slate-50 rounded-lg px-3 py-2"><span className="text-slate-500">Offline</span><strong className="text-slate-500">{offline.length}</strong></div>
              {DEPTS.map((d) => (
                <div key={d} className="flex justify-between bg-slate-50 rounded-lg px-3 py-2"><span className="text-slate-500">{d}</span><strong>{STAFF.filter((s) => s.dept === d).length}</strong></div>
              ))}
            </div>
            <div className="flex justify-end gap-2 px-5 py-3.5 bg-slate-50/70 border-t border-slate-100">
              <button type="button" onClick={exportExcel} className="px-4 py-1.5 bg-emerald-600 text-white text-xs font-bold rounded-lg cursor-pointer">Excel</button>
              <button type="button" onClick={() => setReportsOpen(false)} className="px-4 py-1.5 bg-blue-600 text-white text-xs font-bold rounded-lg cursor-pointer">Close</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
