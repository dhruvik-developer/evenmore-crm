import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Clock,
  ExternalLink,
  Layers,
  ListChecks,
  MapPin,
  Phone,
  Plus,
  Search,
  User,
  Video,
} from 'lucide-react';
import { PageHeader } from '../../../components/ui/PageHeader';
import { useCrmStore } from '../../../stores/crmStore';
import { useAppStore } from '../../../stores/appStore';
import { hasPlanFeature } from '../../../utils/navAccess';
import { fetchCalendarFeed } from '../../../services/crmCalendarService';
import { describeError } from '../../../services/crmSync';
import { completeTaskWithOutcome, resolveLeadForTask } from '../../../services/taskCompletionService';
import CompleteTaskModal from '../tasks/CompleteTaskModal';
import MeetingFormModal from './MeetingFormModal';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toYMD(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function parseYMD(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function addDays(date, days) {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
  return next;
}

function startOfWeek(date) {
  return addDays(date, -date.getDay());
}

function getMonthGridBounds(anchorDate) {
  const firstOfMonth = new Date(anchorDate.getFullYear(), anchorDate.getMonth(), 1);
  const lastOfMonth = new Date(anchorDate.getFullYear(), anchorDate.getMonth() + 1, 0);
  const gridStart = startOfWeek(firstOfMonth);
  const gridEnd = addDays(startOfWeek(lastOfMonth), 6);
  const days = [];
  let cur = gridStart;
  while (cur <= gridEnd) {
    days.push(cur);
    cur = addDays(cur, 1);
  }
  return { gridStart, gridEnd, days };
}

function getWeekDays(anchorDate) {
  const start = startOfWeek(anchorDate);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

function formatEventTime(ev) {
  if (ev.allDay || !ev.start || !ev.start.includes('T')) return 'All day';
  const startDt = new Date(ev.start);
  if (Number.isNaN(startDt.getTime())) return ev.dueTime || 'All day';
  const startStr = startDt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (ev.kind === 'meeting' && ev.end) {
    const endDt = new Date(ev.end);
    if (!Number.isNaN(endDt.getTime())) {
      const endStr = endDt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      return `${startStr} – ${endStr}`;
    }
  }
  return startStr;
}

function eventDateKey(ev) {
  if (ev.dueDate) return ev.dueDate;
  if (!ev.start) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(ev.start)) return ev.start;
  const d = new Date(ev.start);
  return Number.isNaN(d.getTime()) ? ev.start.slice(0, 10) : toYMD(d);
}

function eventBadgeClasses(ev) {
  if (ev.kind === 'meeting') {
    if (ev.status === 'Cancelled') {
      return 'bg-slate-100 text-slate-500 border-slate-200 line-through dark:bg-slate-800/60 dark:text-slate-400 dark:border-slate-700';
    }
    if (ev.status === 'Completed') {
      return 'bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/40 dark:text-purple-300 dark:border-purple-800';
    }
    return 'bg-purple-100/90 text-purple-800 border-purple-300 dark:bg-purple-950/60 dark:text-purple-200 dark:border-purple-700';
  }
  if (ev.kind === 'allocation') {
    if (ev.status === 'Completed') {
      return 'bg-emerald-50 text-emerald-700 border-emerald-200 line-through dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800';
    }
    return 'bg-teal-50 text-teal-800 border-teal-200 dark:bg-teal-950/50 dark:text-teal-200 dark:border-teal-800';
  }
  // CRM Task
  if (ev.status === 'Completed') {
    return 'bg-emerald-50 text-emerald-700 border-emerald-200 line-through dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800';
  }
  if (ev.priority === 'Urgent' || ev.priority === 'High') {
    return 'bg-amber-100/90 text-amber-900 border-amber-300 dark:bg-amber-950/60 dark:text-amber-200 dark:border-amber-700';
  }
  return 'bg-blue-50 text-blue-800 border-blue-200 dark:bg-blue-950/50 dark:text-blue-200 dark:border-blue-800';
}

function MeetingTypeIcon({ type, size = 12 }) {
  if (type === 'In-Person') return <MapPin size={size} />;
  if (type === 'Phone') return <Phone size={size} />;
  return <Video size={size} />;
}

export default function CalendarPage() {
  const tasks = useCrmStore((s) => s.tasks) || [];
  const teamMembers = useCrmStore((s) => s.teamMembers) || [];
  const permissions = useAppStore((s) => s.permissions) || [];
  const planFeatures = useAppStore((s) => s.planFeatures);
  const hasTeamAllocations = hasPlanFeature('team_allocations', planFeatures);

  const canCreateMeeting = ['create_task', '*'].some((p) => permissions.includes(p));
  const canEditMeeting = ['edit_task', '*'].some((p) => permissions.includes(p));

  const todayStr = useMemo(() => toYMD(new Date()), []);
  const [view, setView] = useState('month'); // 'month' | 'week' | 'agenda'
  const [anchorDate, setAnchorDate] = useState(() => new Date());
  const [selectedDate, setSelectedDate] = useState(todayStr);

  // Filters
  const [showMeetings, setShowMeetings] = useState(true);
  const [showTasks, setShowTasks] = useState(true);
  const [showAllocations, setShowAllocations] = useState(false);
  const [assigneeId, setAssigneeId] = useState('');
  const [search, setSearch] = useState('');

  // Data
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  // Modals
  const [meetingModalOpen, setMeetingModalOpen] = useState(false);
  const [editingMeeting, setEditingMeeting] = useState(null);
  const [completeTarget, setCompleteTarget] = useState(null);

  const visibleRange = useMemo(() => {
    if (view === 'week') {
      const days = getWeekDays(anchorDate);
      return { start: toYMD(days[0]), end: toYMD(days[6]), days };
    }
    const { gridStart, gridEnd, days } = getMonthGridBounds(anchorDate);
    return { start: toYMD(gridStart), end: toYMD(gridEnd), days };
  }, [view, anchorDate]);

  const wantedTypes = useMemo(() => {
    const list = [];
    if (showMeetings) list.push('meeting');
    if (showTasks) list.push('task');
    if (hasTeamAllocations && showAllocations) list.push('allocation');
    return list;
  }, [showMeetings, showTasks, hasTeamAllocations, showAllocations]);

  const loadEvents = useCallback(async () => {
    if (wantedTypes.length === 0) {
      setEvents([]);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const rows = await fetchCalendarFeed({
        start: visibleRange.start,
        end: visibleRange.end,
        types: wantedTypes,
        assigneeId: assigneeId || undefined,
      });
      setEvents(rows);
    } catch (err) {
      setError(describeError(err) || 'Failed to load calendar events.');
    } finally {
      setLoading(false);
    }
  }, [visibleRange.start, visibleRange.end, wantedTypes, assigneeId]);

  useEffect(() => {
    loadEvents();
  }, [loadEvents]);

  useEffect(() => {
    if (view === 'week' && (selectedDate < visibleRange.start || selectedDate > visibleRange.end)) {
      setSelectedDate(toYMD(anchorDate));
    }
  }, [view, visibleRange.start, visibleRange.end, selectedDate, anchorDate]);

  function showSuccessToast(msg) {
    setToast(msg);
    window.setTimeout(() => setToast(''), 2800);
  }

  const filteredEvents = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return events;
    return events.filter((ev) => {
      return (
        (ev.title && ev.title.toLowerCase().includes(q)) ||
        (ev.leadName && ev.leadName.toLowerCase().includes(q)) ||
        (ev.dealTitle && ev.dealTitle.toLowerCase().includes(q)) ||
        (ev.assigneeName && ev.assigneeName.toLowerCase().includes(q))
      );
    });
  }, [events, search]);

  const eventsByDate = useMemo(() => {
    const map = new Map();
    for (const ev of filteredEvents) {
      const key = eventDateKey(ev);
      if (!key) continue;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(ev);
    }
    return map;
  }, [filteredEvents]);

  const selectedDayEvents = useMemo(
    () => eventsByDate.get(selectedDate) || [],
    [eventsByDate, selectedDate]
  );

  const summaryCounts = useMemo(() => {
    let meetings = 0;
    let taskCount = 0;
    let allocCount = 0;
    for (const ev of filteredEvents) {
      if (ev.kind === 'meeting') meetings += 1;
      else if (ev.kind === 'task') taskCount += 1;
      else if (ev.kind === 'allocation') allocCount += 1;
    }
    return { meetings, tasks: taskCount, allocations: allocCount };
  }, [filteredEvents]);

  function handlePrev() {
    if (view === 'week') {
      setAnchorDate((d) => addDays(d, -7));
    } else {
      setAnchorDate((d) => new Date(d.getFullYear(), d.getMonth() - 1, 1));
    }
  }

  function handleNext() {
    if (view === 'week') {
      setAnchorDate((d) => addDays(d, 7));
    } else {
      setAnchorDate((d) => new Date(d.getFullYear(), d.getMonth() + 1, 1));
    }
  }

  function handleToday() {
    const now = new Date();
    setAnchorDate(now);
    setSelectedDate(toYMD(now));
  }

  function openNewMeeting(dateStr = selectedDate) {
    setEditingMeeting(null);
    if (dateStr) setSelectedDate(dateStr);
    setMeetingModalOpen(true);
  }

  function openEditMeeting(ev) {
    if (!canEditMeeting) return;
    setEditingMeeting(ev);
    setMeetingModalOpen(true);
  }

  function openCompleteTask(ev) {
    const taskObj = tasks.find((t) => String(t.id) === String(ev.recordId)) || {
      id: ev.recordId,
      title: ev.title,
      leadId: ev.leadId,
      dealId: ev.dealId,
      dueDate: ev.dueDate,
      status: ev.status,
      priority: ev.priority,
    };
    const lead = resolveLeadForTask(taskObj);
    setCompleteTarget({ task: taskObj, lead });
  }

  async function handleComplete(outcome, nextAction, note, options = {}) {
    if (!completeTarget?.task) return { ok: false, message: 'No task selected.' };
    const result = await completeTaskWithOutcome({
      task: completeTarget.task,
      outcome,
      nextAction,
      note,
      ...options,
    });
    if (result.ok !== false) {
      showSuccessToast(result.message || 'Task completed.');
      await loadEvents();
    }
    return result;
  }

  const headerTitle = useMemo(() => {
    if (view === 'week') {
      const days = visibleRange.days;
      const first = days[0];
      const last = days[6];
      const sameMonth = first.getMonth() === last.getMonth();
      if (sameMonth) {
        return `${first.toLocaleDateString([], { month: 'long' })} ${first.getDate()}–${last.getDate()}, ${last.getFullYear()}`;
      }
      return `${first.toLocaleDateString([], { month: 'short', day: 'numeric' })} – ${last.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}`;
    }
    return anchorDate.toLocaleDateString([], { month: 'long', year: 'numeric' });
  }, [view, anchorDate, visibleRange.days]);

  const agendaDates = useMemo(() => {
    return Array.from(eventsByDate.keys()).sort();
  }, [eventsByDate]);

  return (
    <div className="space-y-4">
      <PageHeader
        title="CRM Calendar"
        subtitle="Track scheduled meetings and task deadlines in one unified view"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/crm/tasks"
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-xs font-semibold text-text hover:bg-card-hover"
            >
              <ListChecks size={14} />
              Tasks List
            </Link>
            {canCreateMeeting && selectedDate >= todayStr && (
              <button
                type="button"
                onClick={() => openNewMeeting(selectedDate)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-white hover:opacity-95 cursor-pointer"
              >
                <Plus size={14} />
                Schedule Meeting
              </button>
            )}
          </div>
        }
      />

      {toast && (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/40 px-4 py-2.5 text-xs font-semibold text-emerald-800 dark:text-emerald-200">
          {toast}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-rose-300 bg-rose-50 dark:border-rose-800 dark:bg-rose-950/40 px-4 py-2.5 text-xs font-semibold text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Toolbar: navigation, view switcher, filters */}
      <div className="rounded-xl border border-border bg-card p-3.5 shadow-2xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleToday}
              className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold text-text hover:bg-card-hover cursor-pointer"
            >
              Today
            </button>
            <div className="flex items-center rounded-lg border border-border bg-card">
              <button
                type="button"
                onClick={handlePrev}
                aria-label="Previous"
                className="p-1.5 text-text-secondary hover:text-text cursor-pointer"
              >
                <ChevronLeft size={16} />
              </button>
              <button
                type="button"
                onClick={handleNext}
                aria-label="Next"
                className="p-1.5 text-text-secondary hover:text-text cursor-pointer"
              >
                <ChevronRight size={16} />
              </button>
            </div>
            <h2 className="ml-1 text-base font-bold text-text">{headerTitle}</h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* View Switcher */}
            <div className="inline-flex rounded-lg border border-border bg-soft p-0.5">
              {[
                { key: 'month', label: 'Month' },
                { key: 'week', label: 'Week' },
                { key: 'agenda', label: 'Agenda' },
              ].map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setView(tab.key)}
                  className={`rounded-md px-3 py-1 text-xs font-semibold transition cursor-pointer ${
                    view === tab.key
                      ? 'bg-card text-text shadow-2xs'
                      : 'text-text-secondary hover:text-text'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-border/60">
          {/* Type filter pills */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowMeetings((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition cursor-pointer ${
                showMeetings
                  ? 'border-purple-300 bg-purple-100/80 text-purple-800 dark:border-purple-700 dark:bg-purple-950/60 dark:text-purple-200'
                  : 'border-border bg-card text-muted'
              }`}
            >
              <Video size={12} />
              Meetings ({summaryCounts.meetings})
            </button>

            <button
              type="button"
              onClick={() => setShowTasks((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition cursor-pointer ${
                showTasks
                  ? 'border-blue-300 bg-blue-50 text-blue-800 dark:border-blue-700 dark:bg-blue-950/50 dark:text-blue-200'
                  : 'border-border bg-card text-muted'
              }`}
            >
              <ClipboardList size={12} />
              Tasks ({summaryCounts.tasks})
            </button>

            {hasTeamAllocations && (
              <button
                type="button"
                onClick={() => setShowAllocations((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition cursor-pointer ${
                  showAllocations
                    ? 'border-teal-300 bg-teal-50 text-teal-800 dark:border-teal-700 dark:bg-teal-950/50 dark:text-teal-200'
                    : 'border-border bg-card text-muted'
                }`}
              >
                <Layers size={12} />
                Task Allocations ({summaryCounts.allocations})
              </button>
            )}
          </div>

          {/* Search + Assignee */}
          <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 w-full sm:w-auto">
            <div className="relative w-full sm:w-auto">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search title, lead, deal..."
                className="h-8 w-full sm:w-52 rounded-lg border border-border bg-card pl-8 pr-3 text-xs text-text outline-none focus:border-primary"
              />
            </div>

            <select
              value={assigneeId}
              onChange={(e) => setAssigneeId(e.target.value)}
              className="h-8 w-full sm:w-auto rounded-lg border border-border bg-card px-2.5 text-xs text-text outline-none focus:border-primary"
            >
              <option value="">All Team Members</option>
              {teamMembers.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Main Split: Calendar Grid + Selected Day Panel */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="xl:col-span-8 min-w-0 rounded-xl border border-border bg-card overflow-hidden shadow-2xs">
          {loading && events.length === 0 ? (
            <div className="p-10 text-center text-xs text-muted">Loading calendar...</div>
          ) : view === 'month' ? (
            <div className="overflow-x-auto">
              <div className="min-w-[600px]">
                <div className="grid grid-cols-7 border-b border-border bg-soft">
                {WEEKDAYS.map((day) => (
                  <div
                    key={day}
                    className="py-2 text-center text-[11px] font-bold uppercase tracking-wider text-text-secondary"
                  >
                    {day}
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-7 auto-rows-[minmax(108px,auto)]">
                {visibleRange.days.map((dayObj) => {
                  const ymd = toYMD(dayObj);
                  const inCurrentMonth = dayObj.getMonth() === anchorDate.getMonth();
                  const isToday = ymd === todayStr;
                  const isSelected = ymd === selectedDate;
                  const dayEvents = eventsByDate.get(ymd) || [];
                  const visiblePills = dayEvents.slice(0, 3);
                  const overflowCount = dayEvents.length - visiblePills.length;

                  return (
                    <div
                      key={ymd}
                      onClick={() => setSelectedDate(ymd)}
                      onDoubleClick={() => canCreateMeeting && ymd >= todayStr && openNewMeeting(ymd)}
                      className={`group border-b border-r border-border p-1.5 transition cursor-pointer ${
                        isSelected
                          ? 'bg-primary/5 ring-1 ring-inset ring-primary/40'
                          : inCurrentMonth
                            ? 'bg-card hover:bg-card-hover'
                            : 'bg-soft/50 text-muted hover:bg-soft'
                      }`}
                    >
                      <div className="mb-1 flex items-center justify-between">
                        <span
                          className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold ${
                            isToday
                              ? 'bg-primary text-white'
                              : inCurrentMonth
                                ? 'text-text'
                                : 'text-muted'
                          }`}
                        >
                          {dayObj.getDate()}
                        </span>
                        {canCreateMeeting && ymd >= todayStr && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openNewMeeting(ymd);
                            }}
                            title="Schedule meeting on this day"
                            className="opacity-0 group-hover:opacity-100 rounded p-0.5 text-muted hover:bg-soft hover:text-primary transition cursor-pointer"
                          >
                            <Plus size={12} />
                          </button>
                        )}
                      </div>

                      <div className="space-y-1">
                        {visiblePills.map((ev) => (
                          <div
                            key={ev.id}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedDate(ymd);
                            }}
                            className={`flex items-center gap-1 truncate rounded border px-1.5 py-0.5 text-[10.5px] font-semibold ${eventBadgeClasses(ev)}`}
                            title={`${formatEventTime(ev)} • ${ev.title}`}
                          >
                            {ev.kind === 'meeting' ? (
                              <MeetingTypeIcon type={ev.meetingType} size={10} />
                            ) : (
                              <ClipboardList size={10} />
                            )}
                            <span className="truncate">{ev.title}</span>
                          </div>
                        ))}
                        {overflowCount > 0 && (
                          <div className="px-1 text-[10px] font-bold text-primary">
                            +{overflowCount} more
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              </div>
            </div>
          ) : view === 'week' ? (
            <div className="grid grid-cols-1 divide-y divide-border md:grid-cols-7 md:divide-y-0 md:divide-x">
              {visibleRange.days.map((dayObj) => {
                const ymd = toYMD(dayObj);
                const isToday = ymd === todayStr;
                const isSelected = ymd === selectedDate;
                const dayEvents = eventsByDate.get(ymd) || [];
                return (
                  <div
                    key={ymd}
                    onClick={() => setSelectedDate(ymd)}
                    className={`min-h-[90px] md:min-h-[340px] p-2 transition cursor-pointer ${
                      isSelected ? 'bg-primary/5' : 'bg-card hover:bg-card-hover/50'
                    }`}
                  >
                    <div className="mb-2 flex items-center justify-between border-b border-border/60 pb-1.5">
                      <div>
                        <div className="text-[10px] font-bold uppercase text-muted">
                          {WEEKDAYS[dayObj.getDay()]}
                        </div>
                        <div
                          className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold ${
                            isToday ? 'bg-primary text-white' : 'text-text'
                          }`}
                        >
                          {dayObj.getDate()}
                        </div>
                      </div>
                      {canCreateMeeting && ymd >= todayStr && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openNewMeeting(ymd);
                          }}
                          className="rounded p-1 text-muted hover:bg-soft hover:text-primary cursor-pointer"
                          title="Schedule meeting"
                        >
                          <Plus size={13} />
                        </button>
                      )}
                    </div>
                    <div className="space-y-1.5">
                      {dayEvents.length === 0 ? (
                        <p className="text-[11px] text-muted italic">No items</p>
                      ) : (
                        dayEvents.map((ev) => (
                          <div
                            key={ev.id}
                            className={`rounded-lg border p-1.5 text-[11px] ${eventBadgeClasses(ev)}`}
                          >
                            <div className="flex items-center gap-1 font-bold">
                              {ev.kind === 'meeting' ? (
                                <MeetingTypeIcon type={ev.meetingType} size={11} />
                              ) : (
                                <ClipboardList size={11} />
                              )}
                              <span className="truncate">{ev.title}</span>
                            </div>
                            <div className="mt-0.5 text-[10px] opacity-80">
                              {formatEventTime(ev)}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            /* Agenda view */
            <div className="divide-y divide-border">
              {agendaDates.length === 0 ? (
                <div className="p-10 text-center text-xs text-muted">
                  No meetings or tasks scheduled for this period.
                </div>
              ) : (
                agendaDates.map((ymd) => {
                  const dateObj = parseYMD(ymd);
                  const dayEvents = eventsByDate.get(ymd) || [];
                  return (
                    <div
                      key={ymd}
                      onClick={() => setSelectedDate(ymd)}
                      className={`p-3.5 transition cursor-pointer ${
                        selectedDate === ymd ? 'bg-primary/5' : 'hover:bg-card-hover/50'
                      }`}
                    >
                      <div className="mb-2 flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-text">
                            {dateObj.toLocaleDateString([], {
                              weekday: 'short',
                              month: 'short',
                              day: 'numeric',
                            })}
                          </span>
                          {ymd === todayStr && (
                            <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-bold text-primary">
                              Today
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] text-muted">
                          {dayEvents.length} {dayEvents.length === 1 ? 'item' : 'items'}
                        </span>
                      </div>
                      <div className="space-y-1.5">
                        {dayEvents.map((ev) => (
                          <div
                            key={ev.id}
                            className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-xs ${eventBadgeClasses(ev)}`}
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              {ev.kind === 'meeting' ? (
                                <MeetingTypeIcon type={ev.meetingType} size={14} />
                              ) : (
                                <ClipboardList size={14} />
                              )}
                              <div className="min-w-0">
                                <div className="truncate font-bold">{ev.title}</div>
                                <div className="text-[11px] opacity-80">
                                  {formatEventTime(ev)}
                                  {ev.leadName ? ` • ${ev.leadName}` : ''}
                                  {ev.assigneeName ? ` • ${ev.assigneeName}` : ''}
                                </div>
                              </div>
                            </div>
                            <span className="shrink-0 rounded-full bg-card/80 px-2 py-0.5 text-[10px] font-bold">
                              {ev.status}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>

        {/* Right Side Panel: Selected Day Agenda */}
        <div className="xl:col-span-4 rounded-xl border border-border bg-card p-4 shadow-2xs flex flex-col gap-3">
          <div className="flex items-center justify-between border-b border-border pb-3">
            <div>
              <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted">
                <CalendarDays size={13} />
                Selected Day
              </div>
              <h3 className="mt-0.5 text-sm font-bold text-text">
                {parseYMD(selectedDate).toLocaleDateString([], {
                  weekday: 'long',
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                })}
              </h3>
            </div>
            {canCreateMeeting && selectedDate >= todayStr && (
              <button
                type="button"
                onClick={() => openNewMeeting(selectedDate)}
                className="inline-flex items-center gap-1 rounded-lg border border-primary/30 bg-primary/10 px-2.5 py-1.5 text-xs font-semibold text-primary hover:bg-primary/15 cursor-pointer"
              >
                <Plus size={13} />
                Meeting
              </button>
            )}
          </div>

          {selectedDayEvents.length === 0 ? (
            <div className="py-10 text-center space-y-2">
              <CalendarDays size={28} className="mx-auto text-muted/60" />
              <p className="text-xs font-medium text-muted">
                No meetings or tasks scheduled for this day.
              </p>
              {canCreateMeeting && selectedDate >= todayStr && (
                <button
                  type="button"
                  onClick={() => openNewMeeting(selectedDate)}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline cursor-pointer"
                >
                  <Plus size={13} /> Schedule a meeting
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-2.5 max-h-[540px] overflow-y-auto pr-1">
              {selectedDayEvents.map((ev) => (
                <div
                  key={ev.id}
                  className="rounded-xl border border-border bg-soft/50 p-3 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${eventBadgeClasses(ev)}`}
                        >
                          {ev.kind === 'meeting' ? (
                            <>
                              <MeetingTypeIcon type={ev.meetingType} size={10} />
                              {ev.meetingType || 'Meeting'}
                            </>
                          ) : ev.kind === 'allocation' ? (
                            'Allocation'
                          ) : (
                            `Task${ev.priority ? ` • ${ev.priority}` : ''}`
                          )}
                        </span>
                        <span className="text-[11px] font-semibold text-text-secondary">
                          {ev.status}
                        </span>
                      </div>
                      <h4 className="mt-1.5 text-sm font-bold text-text leading-snug">
                        {ev.title}
                      </h4>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-text-secondary">
                    <span className="inline-flex items-center gap-1">
                      <Clock size={11} className="text-muted" />
                      {formatEventTime(ev)}
                    </span>
                    {ev.assigneeName && (
                      <span className="inline-flex items-center gap-1">
                        <User size={11} className="text-muted" />
                        {ev.assigneeName}
                      </span>
                    )}
                    {ev.leadName && (
                      <Link
                        to={`/crm/leads/${ev.leadId}`}
                        className="font-semibold text-primary hover:underline"
                      >
                        Lead: {ev.leadName}
                      </Link>
                    )}
                    {ev.dealTitle && (
                      <Link
                        to="/crm/deals"
                        className="font-semibold text-primary hover:underline"
                      >
                        Deal: {ev.dealTitle}
                      </Link>
                    )}
                  </div>

                  {ev.description && (
                    <p className="text-xs text-text-secondary line-clamp-2">{ev.description}</p>
                  )}

                  {ev.kind === 'meeting' && (ev.meetingLink || ev.location) && (
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      {ev.meetingLink && (
                        <a
                          href={ev.meetingLink}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 font-semibold text-primary hover:underline"
                        >
                          <ExternalLink size={11} />
                          Join Meeting
                        </a>
                      )}
                      {ev.location && (
                        <span className="inline-flex items-center gap-1 text-text-secondary">
                          <MapPin size={11} />
                          {ev.location}
                        </span>
                      )}
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2 pt-1 border-t border-border/60">
                    {ev.kind === 'meeting' && canEditMeeting && !(ev.startAt ? new Date(ev.startAt).getTime() < Date.now() : (ev.date || '') < todayStr) && (
                      <button
                        type="button"
                        onClick={() => openEditMeeting(ev)}
                        className="rounded-lg border border-border bg-card px-2.5 py-1 text-[11px] font-semibold text-text hover:bg-card-hover cursor-pointer"
                      >
                        Edit Meeting
                      </button>
                    )}
                    {ev.kind === 'task' && ev.status !== 'Completed' && (
                      <button
                        type="button"
                        onClick={() => openCompleteTask(ev)}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 cursor-pointer"
                      >
                        <CheckCircle2 size={12} />
                        Complete
                      </button>
                    )}
                    {hasTeamAllocations && ev.kind === 'allocation' && (
                      <Link
                        to="/crm/tasks/allocation"
                        className="rounded-lg border border-border bg-card px-2.5 py-1 text-[11px] font-semibold text-text hover:bg-card-hover"
                      >
                        Open Allocations
                      </Link>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <MeetingFormModal
        isOpen={meetingModalOpen}
        onClose={() => {
          setMeetingModalOpen(false);
          setEditingMeeting(null);
        }}
        meeting={editingMeeting}
        defaultDate={selectedDate}
        onSaved={async (_, action) => {
          showSuccessToast(
            action === 'deleted'
              ? 'Meeting deleted.'
              : action === 'updated'
                ? 'Meeting updated.'
                : 'Meeting scheduled.'
          );
          await loadEvents();
        }}
      />

      {completeTarget && (
        <CompleteTaskModal
          isOpen
          task={completeTarget.task}
          lead={completeTarget.lead}
          onClose={() => setCompleteTarget(null)}
          onComplete={handleComplete}
          onSuccess={() => setCompleteTarget(null)}
        />
      )}
    </div>
  );
}
