import { useEffect, useMemo, useState } from 'react';
import { Calendar, Clock, Link2, MapPin, Phone, Trash2, Users, Video } from 'lucide-react';
import { Modal } from '../../../components/ui/Modal';
import { OptionSelect } from '../../../components/ui/OptionSelect';
import { useCrmStore } from '../../../stores/crmStore';
import { createMeeting, deleteMeeting, updateMeeting } from '../../../services/crmCalendarService';
import { describeError } from '../../../services/crmSync';

const MEETING_TYPES = [
  { value: 'Video Call', label: 'Video Call', Icon: Video },
  { value: 'In-Person', label: 'In-Person', Icon: MapPin },
  { value: 'Phone', label: 'Phone', Icon: Phone },
];

const MEETING_STATUSES = ['Scheduled', 'Completed', 'Rescheduled', 'Cancelled'];

function toLocalDateStr(isoOrDate) {
  const d = isoOrDate ? new Date(isoOrDate) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function toLocalTimeStr(isoOrDate, fallback = '10:00') {
  if (!isoOrDate) return fallback;
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return fallback;
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function buildInitialState(meeting, defaultDate) {
  const baseDate = meeting?.startAt || meeting?.start || defaultDate || toLocalDateStr(new Date());
  const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(baseDate) ? baseDate : toLocalDateStr(baseDate);
  const startTime = meeting?.startAt || meeting?.start
    ? toLocalTimeStr(meeting.startAt || meeting.start, '10:00')
    : '10:00';
  const endTime = meeting?.endAt || meeting?.end
    ? toLocalTimeStr(meeting.endAt || meeting.end, '11:00')
    : '11:00';

  return {
    title: meeting?.title || '',
    description: meeting?.description || '',
    meetingType: meeting?.meetingType || 'Video Call',
    status: meeting?.status || 'Scheduled',
    date: dateStr,
    startTime,
    endTime,
    location: meeting?.location || '',
    meetingLink: meeting?.meetingLink || '',
    leadId: meeting?.leadId || '',
    dealId: meeting?.dealId || '',
    organizerId: meeting?.organizerId || meeting?.assigneeId || '',
    attendeeIds: Array.isArray(meeting?.attendeeIds) ? meeting.attendeeIds : [],
  };
}

export default function MeetingFormModal({
  isOpen,
  onClose,
  meeting = null,
  defaultDate = null,
  onSaved,
}) {
  const leads = useCrmStore((s) => s.leads) || [];
  const deals = useCrmStore((s) => s.deals) || [];
  const teamMembers = useCrmStore((s) => s.teamMembers) || [];

  const isEdit = Boolean(meeting?.recordId || meeting?.id);
  const [form, setForm] = useState(() => buildInitialState(meeting, defaultDate));
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');

  // "Now" for the pickers' lower bounds; refreshed when the modal opens and
  // whenever the date changes, so it does not go stale while the form is open.
  const { today, nowTime } = useMemo(() => {
    const now = new Date();
    return { today: isOpen ? toLocalDateStr(now) : '', nowTime: toLocalTimeStr(now) };
  }, [isOpen, form.date]); // eslint-disable-line react-hooks/exhaustive-deps

  const leadOptions = useMemo(
    () => leads.map((l) => ({ value: l.id, label: l.company ? `${l.name} (${l.company})` : l.name })),
    [leads],
  );
  const dealOptions = useMemo(() => deals.map((d) => ({ value: d.id, label: d.title })), [deals]);
  const organizerOptions = useMemo(() => teamMembers.map((u) => ({ value: u.id, label: u.name })), [teamMembers]);

  useEffect(() => {
    if (isOpen) {
      setForm(buildInitialState(meeting, defaultDate));
      setError('');
    }
  }, [isOpen, meeting, defaultDate]);

  function toggleAttendee(userId) {
    setForm((prev) => {
      const exists = prev.attendeeIds.includes(userId);
      return {
        ...prev,
        attendeeIds: exists
          ? prev.attendeeIds.filter((id) => id !== userId)
          : [...prev.attendeeIds, userId],
      };
    });
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');

    if (!form.title.trim()) {
      setError('Meeting title is required.');
      return;
    }
    if (!form.date || !form.startTime || !form.endTime) {
      setError('Date, start time, and end time are required.');
      return;
    }

    const startDt = new Date(`${form.date}T${form.startTime}:00`);
    const endDt = new Date(`${form.date}T${form.endTime}:00`);
    if (Number.isNaN(startDt.getTime()) || Number.isNaN(endDt.getTime())) {
      setError('Invalid date or time.');
      return;
    }
    if (endDt <= startDt) {
      setError('End time must be after start time.');
      return;
    }
    // New meetings cannot be booked in the past; existing ones stay editable
    // (e.g. marking yesterday's meeting Completed).
    if (!isEdit && startDt.getTime() < Date.now()) {
      setError('Cannot schedule a meeting in the past. Pick a future date and start time.');
      return;
    }

    const origStartMs = isEdit && meeting?.startAt ? new Date(meeting.startAt).getTime() : null;
    const startChanged = !isEdit || origStartMs === null || Number.isNaN(origStartMs) || Math.abs(startDt.getTime() - origStartMs) > 1000;

    const payload = {
      title: form.title.trim(),
      description: form.description.trim() || null,
      meetingType: form.meetingType,
      status: form.status,
      ...(startChanged ? { startAt: startDt.toISOString() } : {}),
      endAt: endDt.toISOString(),
      location: form.location.trim() || null,
      meetingLink: form.meetingLink.trim() || null,
      leadId: form.leadId || null,
      dealId: form.dealId || null,
      organizerId: form.organizerId || null,
      attendeeIds: form.attendeeIds,
    };

    setSaving(true);
    try {
      const targetId = meeting?.recordId || meeting?.id;
      const saved = isEdit
        ? await updateMeeting(targetId, payload)
        : await createMeeting(payload);
      onSaved?.(saved, isEdit ? 'updated' : 'created');
      onClose?.();
    } catch (err) {
      setError(describeError(err) || 'Could not save meeting.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    const targetId = meeting?.recordId || meeting?.id;
    if (!targetId) return;
    setDeleting(true);
    setError('');
    try {
      await deleteMeeting(targetId);
      onSaved?.(null, 'deleted');
      onClose?.();
    } catch (err) {
      setError(describeError(err) || 'Could not delete meeting.');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={isEdit ? 'Edit Meeting' : 'Schedule Meeting'}
      subtitle="Add a customer or team meeting to the CRM calendar"
      size="lg"
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          {isEdit ? (
            <button
              type="button"
              onClick={handleDelete}
              disabled={deleting || saving}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 dark:border-rose-800 px-3 py-2 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-50 cursor-pointer"
            >
              <Trash2 size={14} />
              {deleting ? 'Deleting...' : 'Delete'}
            </button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving || deleting}
              className="rounded-lg border border-border bg-card px-4 py-2 text-xs font-semibold text-text hover:bg-card-hover cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="crm-meeting-form"
              disabled={saving || deleting}
              className="rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-white hover:opacity-95 disabled:opacity-50 cursor-pointer"
            >
              {saving ? 'Saving...' : isEdit ? 'Save Changes' : 'Schedule Meeting'}
            </button>
          </div>
        </div>
      }
    >
      <form id="crm-meeting-form" onSubmit={handleSubmit} className="grid gap-4">
        {error && (
          <div className="rounded-lg border border-rose-300 bg-rose-50 dark:border-rose-800 dark:bg-rose-950/40 px-3 py-2 text-xs font-medium text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}

        <div>
          <label className="mb-1.5 block text-xs font-semibold text-text-secondary">
            Meeting Title *
          </label>
          <input
            type="text"
            value={form.title}
            onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
            placeholder="e.g. Product Demo with Acme Corp"
            className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-text outline-none focus:border-primary"
            required
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-text-secondary">
              Meeting Type
            </label>
            <div className="grid grid-cols-3 gap-1.5">
              {MEETING_TYPES.map(({ value, label, Icon }) => {
                const active = form.meetingType === value;
                return (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setForm((p) => ({ ...p, meetingType: value }))}
                    className={`flex items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-xs font-semibold transition cursor-pointer ${
                      active
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-border bg-card text-text-secondary hover:bg-card-hover'
                    }`}
                  >
                    <Icon size={13} />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-text-secondary">
              Status
            </label>
            <select
              value={form.status}
              onChange={(e) => setForm((p) => ({ ...p, status: e.target.value }))}
              className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-text outline-none focus:border-primary"
            >
              {MEETING_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label className="mb-1.5 flex items-center gap-1 text-xs font-semibold text-text-secondary">
              <Calendar size={12} /> Date *
            </label>
            <input
              type="date"
              value={form.date}
              min={!isEdit ? today : undefined}
              onChange={(e) => setForm((p) => ({ ...p, date: e.target.value }))}
              className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-text outline-none focus:border-primary"
              required
            />
          </div>
          <div>
            <label className="mb-1.5 flex items-center gap-1 text-xs font-semibold text-text-secondary">
              <Clock size={12} /> Start Time *
            </label>
            <input
              type="time"
              value={form.startTime}
              min={!isEdit && form.date === today ? nowTime : undefined}
              onChange={(e) => setForm((p) => ({ ...p, startTime: e.target.value }))}
              className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-text outline-none focus:border-primary"
              required
            />
          </div>
          <div>
            <label className="mb-1.5 flex items-center gap-1 text-xs font-semibold text-text-secondary">
              <Clock size={12} /> End Time *
            </label>
            <input
              type="time"
              value={form.endTime}
              onChange={(e) => setForm((p) => ({ ...p, endTime: e.target.value }))}
              className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-text outline-none focus:border-primary"
              required
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 flex items-center gap-1 text-xs font-semibold text-text-secondary">
              <Link2 size={12} /> Meeting Link (Zoom / Meet / Teams)
            </label>
            <input
              type="url"
              value={form.meetingLink}
              onChange={(e) => setForm((p) => ({ ...p, meetingLink: e.target.value }))}
              placeholder="https://meet.google.com/..."
              className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-text outline-none focus:border-primary"
            />
          </div>
          <div>
            <label className="mb-1.5 flex items-center gap-1 text-xs font-semibold text-text-secondary">
              <MapPin size={12} /> Location / Room
            </label>
            <input
              type="text"
              value={form.location}
              onChange={(e) => setForm((p) => ({ ...p, location: e.target.value }))}
              placeholder="Office / Client site / Address"
              className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-text outline-none focus:border-primary"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-text-secondary">
              Related Lead (Optional)
            </label>
            <OptionSelect
              value={form.leadId}
              onChange={(v) => setForm((p) => ({ ...p, leadId: v }))}
              options={leadOptions}
              emptyLabel="-- None --"
              searchPlaceholder="Search leads..."
              aria-label="Related lead"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-text-secondary">
              Related Deal (Optional)
            </label>
            <OptionSelect
              value={form.dealId}
              onChange={(v) => setForm((p) => ({ ...p, dealId: v }))}
              options={dealOptions}
              emptyLabel="-- None --"
              searchPlaceholder="Search deals..."
              aria-label="Related deal"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-text-secondary">
              Organizer
            </label>
            <OptionSelect
              value={form.organizerId}
              onChange={(v) => setForm((p) => ({ ...p, organizerId: v }))}
              options={organizerOptions}
              emptyLabel="Me (Current User)"
              searchPlaceholder="Search team..."
              aria-label="Organizer"
            />
          </div>

          <div>
            <label className="mb-1.5 flex items-center gap-1 text-xs font-semibold text-text-secondary">
              <Users size={12} /> Attendees ({form.attendeeIds.length} selected)
            </label>
            <div className="max-h-24 overflow-y-auto rounded-lg border border-border bg-card p-2 flex flex-wrap gap-1.5">
              {teamMembers.length === 0 ? (
                <span className="text-xs text-muted">No team members loaded</span>
              ) : (
                teamMembers.map((u) => {
                  const selected = form.attendeeIds.includes(u.id);
                  return (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => toggleAttendee(u.id)}
                      className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
                        selected
                          ? 'bg-primary text-white'
                          : 'bg-soft text-text-secondary hover:bg-card-hover'
                      }`}
                    >
                      {u.name}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-semibold text-text-secondary">
            Agenda / Notes
          </label>
          <textarea
            rows={3}
            value={form.description}
            onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
            placeholder="Discussion points, preparation notes..."
            className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-text outline-none focus:border-primary"
          />
        </div>
      </form>
    </Modal>
  );
}
