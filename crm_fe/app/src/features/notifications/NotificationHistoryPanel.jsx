import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowUpRight, CheckCheck, Mail, MailOpen, RefreshCw } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { onRealtime } from '../../services/realtime';
import { fetchNotificationHistory, markAllRead, markNotificationRead, markNotificationUnread } from './notificationApi';
import { NOTIFICATION_MODULES, routeForNotification } from './notificationRoutes';
import { useNotificationFeed } from './useNotifications';
import { Pagination } from '../../components/ui/Pagination';

const DEFAULT_PAGE_SIZE = 25;

function formatWhen(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/**
 * Full notification history from the server (spec §8.2): every module,
 * paged, filtered on the server, with click-through to the exact record.
 */
export default function NotificationHistoryPanel() {
  const navigate = useNavigate();
  const showToast = useAppStore((s) => s.showToast);
  const { dismissClientAlerts, clientUnreadCount } = useNotificationFeed();
  const [module, setModule] = useState('all');
  const [readState, setReadState] = useState('all');
  const [search, setSearch] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [state, setState] = useState({ rows: [], count: 0, aggregates: {}, loading: true, error: null });

  const load = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const body = await fetchNotificationHistory({
        page, pageSize, module, unread: readState, search: search.trim(), dateFrom, dateTo,
      });
      setState({
        rows: body?.results || [],
        count: body?.count || 0,
        aggregates: body?.aggregates || {},
        loading: false,
        error: null,
      });
    } catch (err) {
      setState((s) => ({ ...s, loading: false, error: err?.message || 'Could not load notifications.' }));
    }
  }, [page, pageSize, module, readState, search, dateFrom, dateTo]);

  useEffect(() => {
    const timer = setTimeout(load, search ? 300 : 0);
    return () => clearTimeout(timer);
  }, [load, search]);

  // New notifications or reads elsewhere refresh this page live.
  useEffect(() => {
    const offNew = onRealtime('notification:new', load);
    const offCount = onRealtime('notification:count', load);
    return () => { offNew(); offCount(); };
  }, [load]);

  const open = async (row) => {
    if (!row.read) {
      try { await markNotificationRead(row.id); } catch { /* opening still works */ }
    }
    const path = routeForNotification(row);
    if (path) navigate(path);
  };

  const toggleRead = async (row) => {
    try {
      if (row.read) await markNotificationUnread(row.id);
      else await markNotificationRead(row.id);
      load();
    } catch (err) {
      showToast?.(err?.message || 'Could not update the notification.');
    }
  };

  const clientUnread = clientUnreadCount(module);
  const readAll = async () => {
    try {
      // The server rows, then the alerts the browser computes for the bell
      // (low stock, overdue invoices, ...), which have no server row.
      const result = await markAllRead(module);
      dismissClientAlerts(module);
      showToast?.(`${(result?.updated ?? 0) + clientUnread} notification(s) marked as read`);
      load();
    } catch (err) {
      showToast?.(err?.message || 'Could not mark notifications as read.');
    }
  };

  const byModule = state.aggregates.byModule || {};
  const resetPage = (setter) => (value) => { setter(value); setPage(1); };

  return (
    <div className="space-y-4">
      <div className="bg-card border border-border rounded-2xl p-4 space-y-3 shadow-2xs">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => resetPage(setModule)('all')}
            aria-pressed={module === 'all'}
            className={`h-8 px-3 rounded-full text-xs border transition cursor-pointer ${module === 'all' ? 'bg-[var(--primary)] border-[var(--primary)] text-white font-bold' : 'bg-card border-border text-muted hover:text-text'}`}
          >
            All modules
          </button>
          {NOTIFICATION_MODULES.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => resetPage(setModule)(m.id)}
              aria-pressed={module === m.id}
              className={`h-8 px-3 rounded-full text-xs border transition cursor-pointer ${module === m.id ? 'bg-[var(--primary)] border-[var(--primary)] text-white font-bold' : 'bg-card border-border text-muted hover:text-text'}`}
            >
              {m.label}
              {module === 'all' && byModule[m.id] ? <span className="ml-1.5 text-[11px] font-bold">{byModule[m.id]}</span> : null}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-5 gap-2">
          <input
            type="text"
            value={search}
            onChange={(e) => resetPage(setSearch)(e.target.value)}
            placeholder="Search title or text"
            aria-label="Search notifications"
            className="form-input sm:col-span-2 text-xs"
          />
          <select
            value={readState}
            onChange={(e) => resetPage(setReadState)(e.target.value)}
            aria-label="Read state"
            className="form-input text-xs"
          >
            <option value="all">Read and unread</option>
            <option value="unread">Unread only</option>
            <option value="read">Read only</option>
          </select>
          <input type="date" value={dateFrom} onChange={(e) => resetPage(setDateFrom)(e.target.value)} aria-label="From date" className="form-input text-xs" />
          <input type="date" value={dateTo} onChange={(e) => resetPage(setDateTo)(e.target.value)} aria-label="To date" className="form-input text-xs" />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted">
            {state.count} notification{state.count === 1 ? '' : 's'} · {state.aggregates.unread ?? 0} unread
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={load} className="btn-outline btn-sm inline-flex items-center gap-1.5 text-xs">
              <RefreshCw size={13} /> Refresh
            </button>
            <button
              type="button"
              onClick={readAll}
              disabled={!state.aggregates.unread && !clientUnread}
              className="btn-primary btn-sm inline-flex items-center gap-1.5 text-xs disabled:opacity-50"
            >
              <CheckCheck size={13} /> Mark all as read
            </button>
          </div>
        </div>
      </div>

      {state.error && (
        <div className="rounded-xl border border-red-200 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 text-xs p-3">{state.error}</div>
      )}

      <div className="bg-card border border-border rounded-2xl divide-y divide-border overflow-hidden" data-testid="notification-history">
        {state.loading && state.rows.length === 0 && (
          <div className="p-6 text-center text-xs text-muted">Loading…</div>
        )}
        {!state.loading && state.rows.length === 0 && (
          <div className="p-6 text-center text-xs text-muted">No notifications match these filters.</div>
        )}
        {state.rows.map((row) => {
          const path = routeForNotification(row);
          return (
            <div key={row.id} className={`flex items-start gap-3 p-3.5 ${row.read ? '' : 'bg-primary/5'}`}>
              <span
                className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${row.read ? 'bg-transparent' : 'bg-blue-600'}`}
                aria-label={row.read ? 'Read' : 'Unread'}
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`text-[13px] text-text ${row.read ? 'font-medium' : 'font-bold'}`}>{row.title}</span>
                  <span className="px-2 py-0.5 rounded-lg text-[11px] border border-border bg-soft text-muted uppercase">
                    {row.module || row.category}
                  </span>
                </div>
                {row.body && <p className="text-xs text-muted mt-0.5">{row.body}</p>}
                <p className="text-[11px] text-muted mt-1">
                  {formatWhen(row.createdAt)}
                  {row.actorName ? ` · by ${row.actorName}` : ''}
                  {Array.isArray(row.channels) && row.channels.length ? ` · ${row.channels.join(', ')}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => toggleRead(row)}
                  title={row.read ? 'Mark as unread' : 'Mark as read'}
                  aria-label={row.read ? 'Mark as unread' : 'Mark as read'}
                  className="p-1.5 rounded-lg text-muted hover:text-text hover:bg-soft cursor-pointer"
                >
                  {row.read ? <Mail size={15} /> : <MailOpen size={15} />}
                </button>
                {path && (
                  <button
                    type="button"
                    onClick={() => open(row)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-semibold text-primary hover:bg-primary/10 cursor-pointer"
                  >
                    Open <ArrowUpRight size={13} />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {state.count > 0 && (
        <div className="bg-card border border-border rounded-xl px-3 py-2">
          <Pagination
            total={state.count}
            page={page}
            pageSize={pageSize}
            pageSizeOptions={[10, 25, 50, 100]}
            onPageSizeChange={(newSize) => {
              setPageSize(newSize);
              setPage(1);
            }}
            onChange={setPage}
          />
        </div>
      )}
    </div>
  );
}
