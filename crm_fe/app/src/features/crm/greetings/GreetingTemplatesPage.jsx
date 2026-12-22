import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Gift,
  Plus,
  Send,
  Sparkles,
  Trash2,
  Edit3,
  Eye,
  Mail,
  Bell,
  Users,
  Building2,
  Calendar,
  CheckCircle2,
  XCircle,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  createGreetingTemplate,
  deleteGreetingTemplate,
  fetchGreetingLogs,
  fetchGreetingRecipients,
  fetchGreetingTemplates,
  fetchGreetingVariables,
  fetchUpcomingCelebrations,
  previewGreetingTemplate,
  seedDefaultGreetingTemplates,
  sendGreetingNow,
  sendTestGreeting,
  updateGreetingTemplate,
} from '../../../services/greetingService';
import { useAppStore } from '../../../stores/appStore';
import {
  addDaysISO,
  formatDisplayDate,
  formatDisplayDateTime,
  getCurrentISODate,
  parseDateTime,
  toISODate,
} from '../../../utils/dateUtils';
import { Pagination } from '../../../components/ui/Pagination';
import { useAsyncConfirm } from '../../../components/ui/useAsyncConfirm';

const getLocalTodayStr = () => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const AUDIENCE_OPTIONS = [
  { value: 'customer', label: 'Customer' },
  { value: 'employee', label: 'Employee' },
  { value: 'both', label: 'Both (Customer & Employee)' },
];

const TYPE_OPTIONS = [
  { value: 'birthday', label: 'Birthday' },
  { value: 'work_anniversary', label: 'Work Anniversary' },
  { value: 'wedding_anniversary', label: 'Wedding / Business Anniversary' },
  { value: 'welcome', label: 'Welcome / Onboarding' },
  { value: 'festival', label: 'Festival / Seasonal' },
  { value: 'deal_won', label: 'Deal Won / Thank You' },
  { value: 'custom', label: 'Custom' },
];

const CHANNEL_OPTIONS = [
  { value: 'email', label: 'Email' },
  { value: 'in_app', label: 'In-App Notification' },
  { value: 'both', label: 'Email & In-App' },
];

const TRIGGER_OPTIONS = [
  { value: 'auto_daily', label: 'Automatic (Daily Date Match)' },
  { value: 'auto_event', label: 'Automatic (Event)' },
  { value: 'manual', label: 'Manual / Campaign' },
];

const EMPTY_FORM = {
  name: '',
  audience: 'both',
  greetingType: 'festival',
  channel: 'email',
  triggerMode: 'manual',
  scheduledDate: '',
  recipientScope: 'all',
  targetUserIds: [],
  targetPartyIds: [],
  targetContactIds: [],
  subject: '',
  bodyHtml: '',
  bodyText: '',
  bannerUrl: '',
  accentColor: '#2563eb',
  isActive: true,
};

function RecipientSelector({
  audience,
  recipientScope,
  onScopeChange,
  targetUserIds,
  targetPartyIds,
  targetContactIds,
  onChangeIds,
  recipients,
}) {
  const [search, setSearch] = useState('');
  const q = search.trim().toLowerCase();

  const toggleId = (field, currentIds, id) => {
    const exists = currentIds.includes(id);
    onChangeIds(
      field,
      exists ? currentIds.filter((item) => item !== id) : [...currentIds, id]
    );
  };

  const showEmployees = audience === 'employee' || audience === 'both';
  const showCustomers = audience === 'customer' || audience === 'both';

  const filteredEmployees = useMemo(
    () =>
      (recipients.employees || []).filter(
        (e) =>
          !q ||
          (e.name || '').toLowerCase().includes(q) ||
          (e.email || '').toLowerCase().includes(q) ||
          (e.department || '').toLowerCase().includes(q)
      ),
    [recipients.employees, q]
  );

  const filteredCustomers = useMemo(
    () =>
      (recipients.customers || []).filter(
        (c) =>
          !q ||
          (c.name || '').toLowerCase().includes(q) ||
          (c.email || '').toLowerCase().includes(q)
      ),
    [recipients.customers, q]
  );

  const filteredMembers = useMemo(
    () =>
      (recipients.members || []).filter(
        (m) =>
          !q ||
          (m.name || '').toLowerCase().includes(q) ||
          (m.email || '').toLowerCase().includes(q) ||
          (m.partyName || '').toLowerCase().includes(q)
      ),
    [recipients.members, q]
  );

  const renderGroup = (title, items, selectedIds, field, subtitleFn) => (
    <div className="border border-slate-200 rounded-lg overflow-hidden">
      <div className="flex items-center justify-between px-3 py-2 bg-slate-50 border-b border-slate-200">
        <span className="text-xs font-semibold text-slate-700">
          {title} ({selectedIds.length}/{items.length})
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onChangeIds(field, items.map((i) => i.id))}
            className="text-[11px] font-medium text-blue-600 hover:underline cursor-pointer"
          >
            Select All
          </button>
          <button
            type="button"
            onClick={() => onChangeIds(field, [])}
            className="text-[11px] font-medium text-slate-500 hover:underline cursor-pointer"
          >
            Clear
          </button>
        </div>
      </div>
      <div className="max-h-36 overflow-y-auto divide-y divide-slate-100 bg-white">
        {items.length === 0 ? (
          <div className="px-3 py-2.5 text-xs text-slate-400">No matching records</div>
        ) : (
          items.map((item) => {
            const checked = selectedIds.includes(item.id);
            return (
              <label
                key={item.id}
                className="flex items-center gap-2.5 px-3 py-2 text-xs hover:bg-slate-50 cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleId(field, selectedIds, item.id)}
                  className="rounded border-slate-300 text-blue-600"
                />
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-slate-800 truncate">{item.name}</div>
                  <div className="text-[11px] text-slate-500 truncate">{subtitleFn(item)}</div>
                </div>
              </label>
            );
          })
        )}
      </div>
    </div>
  );

  return (
    <div className="space-y-3 p-3.5 bg-slate-50/70 border border-slate-200 rounded-xl">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="text-xs font-semibold text-slate-700">Forward Automatically To</span>
        <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
          {[
            { id: 'all', label: 'All Recipients' },
            { id: 'selected', label: 'Selected Only' },
          ].map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => onScopeChange(opt.id)}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                recipientScope === opt.id
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {recipientScope === 'selected' && (
        <div className="space-y-2.5">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search employees, customers, or members..."
            className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <div className="grid grid-cols-1 gap-2.5">
            {showEmployees &&
              renderGroup(
                'Employees',
                filteredEmployees,
                targetUserIds,
                'targetUserIds',
                (e) => e.email || e.department || 'No email'
              )}
            {showCustomers &&
              renderGroup(
                'Customers',
                filteredCustomers,
                targetPartyIds,
                'targetPartyIds',
                (c) => c.email || 'No email'
              )}
            {showCustomers &&
              renderGroup(
                'Customer Members / Contacts',
                filteredMembers,
                targetContactIds,
                'targetContactIds',
                (m) => `${m.partyName}${m.email ? ` • ${m.email}` : ''}`
              )}
          </div>
        </div>
      )}
    </div>
  );
}

function badgeClass(audience) {
  if (audience === 'customer') return 'bg-blue-50 text-blue-700 border-blue-200';
  if (audience === 'employee') return 'bg-purple-50 text-purple-700 border-purple-200';
  return 'bg-amber-50 text-amber-700 border-amber-200';
}

function labelFor(options, val) {
  return options.find((o) => o.value === val)?.label || val;
}

export default function GreetingTemplatesPage() {
  const hasPermission = useAppStore((s) => s.hasPermission);
  const canManage = hasPermission('manage_greetings') || hasPermission('manage_pipeline');

  const [tab, setTab] = useState('templates');
  const [audienceFilter, setAudienceFilter] = useState('all');
  const [templates, setTemplates] = useState([]);
  const [variables, setVariables] = useState([]);
  const [celebrations, setCelebrations] = useState([]);
  const [recipients, setRecipients] = useState({ employees: [], customers: [], members: [] });
  const [logs, setLogs] = useState([]);
  const [logPage, setLogPage] = useState(1);
  const [logPageSize, setLogPageSize] = useState(10);
  const [logDateFrom, setLogDateFrom] = useState('');
  const [logDateTo, setLogDateTo] = useState('');
  const [templatePage, setTemplatePage] = useState(1);
  const [templatePageSize, setTemplatePageSize] = useState(10);
  const [celebrationPage, setCelebrationPage] = useState(1);
  const [celebrationPageSize, setCelebrationPageSize] = useState(10);
  const { confirm: confirmDialog, dialog: confirmDialogNode } = useAsyncConfirm();
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState(null);

  const [editing, setEditing] = useState(null); // null | 'new' | template object
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  const [celebrationModal, setCelebrationModal] = useState(null);
  const [savingCelebration, setSavingCelebration] = useState(false);

  const [previewData, setPreviewData] = useState(null); // { subject, bodyHtml, template }
  const [sendingId, setSendingId] = useState(null);

  const showToast = useCallback((message, type = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3500);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [tpls, vars, upc, logRows, recips] = await Promise.all([
        fetchGreetingTemplates({ audience: audienceFilter }),
        fetchGreetingVariables(),
        fetchUpcomingCelebrations(14),
        fetchGreetingLogs(),
        canManage
          ? fetchGreetingRecipients().catch(() => ({ employees: [], customers: [], members: [] }))
          : Promise.resolve({ employees: [], customers: [], members: [] }),
      ]);
      setTemplates(tpls);
      setVariables(vars);
      setCelebrations(upc);
      setLogs(Array.isArray(logRows) ? logRows : []);
      setRecipients(recips);
    } catch (err) {
      showToast(err?.message || 'Failed to load greeting data', 'error');
    } finally {
      setLoading(false);
    }
  }, [audienceFilter, canManage, showToast]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const filteredLogs = useMemo(() => {
    if (!logDateFrom && !logDateTo) return logs;
    return logs.filter((row) => {
      if (!row.sentAt) return false;
      const parsed = parseDateTime(row.sentAt);
      const iso = parsed ? toISODate(parsed) : '';
      if (!iso) return false;
      if (logDateFrom && iso < logDateFrom) return false;
      if (logDateTo && iso > logDateTo) return false;
      return true;
    });
  }, [logs, logDateFrom, logDateTo]);

  const hasLogDateFilter = Boolean(logDateFrom || logDateTo);
  const todayIso = getCurrentISODate();
  const last7Iso = addDaysISO(todayIso, -6);
  const last30Iso = addDaysISO(todayIso, -29);

  const activeLogPreset = useMemo(() => {
    if (!logDateFrom && !logDateTo) return 'all';
    if (logDateFrom === todayIso && logDateTo === todayIso) return 'today';
    if (logDateFrom === last7Iso && logDateTo === todayIso) return '7d';
    if (logDateFrom === last30Iso && logDateTo === todayIso) return '30d';
    return 'custom';
  }, [logDateFrom, logDateTo, todayIso, last7Iso, last30Iso]);

  const applyLogPreset = (preset) => {
    if (preset === 'all') {
      setLogDateFrom('');
      setLogDateTo('');
    } else if (preset === 'today') {
      setLogDateFrom(todayIso);
      setLogDateTo(todayIso);
    } else if (preset === '7d') {
      setLogDateFrom(last7Iso);
      setLogDateTo(todayIso);
    } else if (preset === '30d') {
      setLogDateFrom(last30Iso);
      setLogDateTo(todayIso);
    }
    setLogPage(1);
  };

  const logTotalPages = Math.max(1, Math.ceil(filteredLogs.length / logPageSize));
  const pagedLogs = useMemo(() => {
    const start = (logPage - 1) * logPageSize;
    return filteredLogs.slice(start, start + logPageSize);
  }, [filteredLogs, logPage, logPageSize]);

  // Reloading (fewer rows) can leave the current page past the end.
  useEffect(() => {
    if (logPage > logTotalPages) setLogPage(logTotalPages);
  }, [logPage, logTotalPages]);

  useEffect(() => {
    setLogPage(1);
  }, [logDateFrom, logDateTo]);

  const celebrationTotalPages = Math.max(1, Math.ceil(celebrations.length / celebrationPageSize));
  const pagedCelebrations = useMemo(() => {
    const start = (celebrationPage - 1) * celebrationPageSize;
    return celebrations.slice(start, start + celebrationPageSize);
  }, [celebrations, celebrationPage, celebrationPageSize]);

  useEffect(() => {
    if (celebrationPage > celebrationTotalPages) setCelebrationPage(celebrationTotalPages);
  }, [celebrationPage, celebrationTotalPages]);

  // Opening a tab always starts from page 1.
  useEffect(() => {
    if (tab === 'logs') setLogPage(1);
    else if (tab === 'upcoming') setCelebrationPage(1);
    else if (tab === 'templates') setTemplatePage(1);
  }, [tab]);

  const openNew = () => {
    setForm(EMPTY_FORM);
    setEditing('new');
  };

  const openEdit = (tpl) => {
    setForm({
      name: tpl.name || '',
      audience: tpl.audience || 'both',
      greetingType: tpl.greetingType || 'custom',
      channel: tpl.channel || 'email',
      triggerMode: tpl.triggerMode || 'manual',
      scheduledDate: tpl.scheduledDate || '',
      recipientScope: tpl.recipientScope || 'all',
      targetUserIds: Array.isArray(tpl.targetUserIds) ? tpl.targetUserIds : [],
      targetPartyIds: Array.isArray(tpl.targetPartyIds) ? tpl.targetPartyIds : [],
      targetContactIds: Array.isArray(tpl.targetContactIds) ? tpl.targetContactIds : [],
      subject: tpl.subject || '',
      bodyHtml: tpl.bodyHtml || '',
      bodyText: tpl.bodyText || '',
      bannerUrl: tpl.bannerUrl || '',
      accentColor: tpl.accentColor || '#2563eb',
      isActive: tpl.isActive !== false,
    });
    setEditing(tpl);
  };

  const openCelebrationModal = () => {
    const defaultTpl =
      templates.find((t) => t.greetingType === 'festival' || t.greetingType === 'custom') ||
      templates[0] ||
      null;
    const initialAudience = defaultTpl?.audience || 'both';
    const todayStr = getLocalTodayStr();
    const initialDate =
      defaultTpl?.scheduledDate && defaultTpl.scheduledDate >= todayStr
        ? defaultTpl.scheduledDate
        : todayStr;
    setCelebrationModal({
      mode: defaultTpl ? 'existing' : 'new',
      templateId: defaultTpl?.id || '',
      name: '',
      audience: initialAudience,
      greetingType: 'festival',
      channel: defaultTpl?.channel || 'email',
      scheduledDate: initialDate,
      subject: '',
      bodyHtml: '',
      bodyText: '',
      recipientScope: defaultTpl?.recipientScope || 'all',
      targetUserIds: Array.isArray(defaultTpl?.targetUserIds) ? defaultTpl.targetUserIds : [],
      targetPartyIds: Array.isArray(defaultTpl?.targetPartyIds) ? defaultTpl.targetPartyIds : [],
      targetContactIds: Array.isArray(defaultTpl?.targetContactIds) ? defaultTpl.targetContactIds : [],
    });
  };

  useEffect(() => {
    if (!editing && !previewData && !celebrationModal) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (previewData) setPreviewData(null);
        else if (celebrationModal) setCelebrationModal(null);
        else if (editing) setEditing(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editing, previewData, celebrationModal]);

  const handleSave = async (e) => {
    e.preventDefault();
    if (!form.name.trim()) {
      showToast('Template name is required', 'error');
      return;
    }
    if (
      form.triggerMode === 'auto_daily' &&
      (form.greetingType === 'festival' || form.greetingType === 'custom') &&
      !form.scheduledDate
    ) {
      showToast('Scheduled date is required for automatic festival/custom greetings', 'error');
      return;
    }
    const todayStr = getLocalTodayStr();
    if (
      form.scheduledDate &&
      form.scheduledDate < todayStr &&
      (editing === 'new' || form.scheduledDate !== editing?.scheduledDate)
    ) {
      showToast('Scheduled date cannot be in the past', 'error');
      return;
    }
    const payload = {
      ...form,
      scheduledDate: form.scheduledDate || null,
    };
    setSaving(true);
    try {
      if (editing === 'new') {
        await createGreetingTemplate(payload);
        showToast('Greeting template created');
      } else {
        await updateGreetingTemplate(editing.id, payload);
        showToast('Greeting template updated');
      }
      setEditing(null);
      await loadAll();
    } catch (err) {
      showToast(err?.message || 'Failed to save template', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveCelebration = async (e) => {
    e.preventDefault();
    if (!celebrationModal) return;
    if (!celebrationModal.scheduledDate) {
      showToast('Please select a celebration date', 'error');
      return;
    }
    const todayStr = getLocalTodayStr();
    if (celebrationModal.scheduledDate < todayStr) {
      showToast('Celebration date cannot be in the past', 'error');
      return;
    }
    if (celebrationModal.recipientScope === 'selected') {
      const totalSelected =
        (celebrationModal.targetUserIds?.length || 0) +
        (celebrationModal.targetPartyIds?.length || 0) +
        (celebrationModal.targetContactIds?.length || 0);
      if (totalSelected === 0) {
        showToast('Please select at least one employee, customer, or member', 'error');
        return;
      }
    }

    setSavingCelebration(true);
    try {
      const targetingPayload = {
        audience: celebrationModal.audience,
        channel: celebrationModal.channel,
        triggerMode: 'auto_daily',
        scheduledDate: celebrationModal.scheduledDate,
        recipientScope: celebrationModal.recipientScope,
        targetUserIds: celebrationModal.recipientScope === 'selected' ? celebrationModal.targetUserIds : [],
        targetPartyIds: celebrationModal.recipientScope === 'selected' ? celebrationModal.targetPartyIds : [],
        targetContactIds: celebrationModal.recipientScope === 'selected' ? celebrationModal.targetContactIds : [],
        isActive: true,
      };

      if (celebrationModal.mode === 'existing') {
        if (!celebrationModal.templateId) {
          showToast('Please select a template', 'error');
          setSavingCelebration(false);
          return;
        }
        const selectedTpl = templates.find((t) => t.id === celebrationModal.templateId);
        await updateGreetingTemplate(celebrationModal.templateId, {
          ...targetingPayload,
          greetingType:
            selectedTpl?.greetingType === 'festival' || selectedTpl?.greetingType === 'custom'
              ? selectedTpl.greetingType
              : 'custom',
        });
      } else {
        if (!celebrationModal.name.trim()) {
          showToast('Celebration title is required', 'error');
          setSavingCelebration(false);
          return;
        }
        await createGreetingTemplate({
          ...targetingPayload,
          name: celebrationModal.name.trim(),
          greetingType: celebrationModal.greetingType || 'festival',
          subject: celebrationModal.subject || `Warm wishes for ${celebrationModal.name.trim()}!`,
          bodyHtml:
            celebrationModal.bodyHtml ||
            `<p>Dear <strong>{{name}}</strong>,</p><p>Wishing you a wonderful ${celebrationModal.name.trim()} from {{company_name}}!</p>`,
          bodyText:
            celebrationModal.bodyText ||
            `Dear {{name}}, wishing you a wonderful ${celebrationModal.name.trim()} from {{company_name}}!`,
          accentColor: '#2563eb',
        });
      }
      showToast(
        celebrationModal.scheduledDate === todayStr
          ? 'Celebration scheduled for today — sending greetings in the background'
          : 'Upcoming celebration date scheduled'
      );
      setCelebrationModal(null);
      setTab('upcoming');
      await loadAll();
    } catch (err) {
      showToast(err?.message || 'Failed to schedule celebration', 'error');
    } finally {
      setSavingCelebration(false);
    }
  };

  const handleToggleActive = async (tpl) => {
    try {
      await updateGreetingTemplate(tpl.id, { isActive: !tpl.isActive });
      showToast(`Template ${!tpl.isActive ? 'activated' : 'paused'}`);
      await loadAll();
    } catch (err) {
      showToast(err?.message || 'Failed to update status', 'error');
    }
  };

  const handleDelete = async (tpl) => {
    const ok = await confirmDialog({
      title: 'Delete Greeting Template',
      message: `Delete "${tpl.name}"? This cannot be undone.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteGreetingTemplate(tpl.id);
      showToast('Template deleted');
      await loadAll();
    } catch (err) {
      showToast(err?.message || 'Failed to delete template', 'error');
    }
  };

  const handleSeedDefaults = async () => {
    try {
      const res = await seedDefaultGreetingTemplates();
      showToast(`Loaded ${res?.createdCount || 0} starter template(s)`);
      await loadAll();
    } catch (err) {
      showToast(err?.message || 'Failed to load starter templates', 'error');
    }
  };

  const handlePreview = async (tpl) => {
    try {
      const res = await previewGreetingTemplate(tpl.id, {});
      setPreviewData({ ...res, template: tpl });
    } catch (err) {
      showToast(err?.message || 'Preview failed', 'error');
    }
  };

  const handleSendTest = async (tpl) => {
    setSendingId(tpl.id);
    try {
      const res = await sendTestGreeting(tpl.id);
      showToast(
        res?.status === 'sent'
          ? `Test greeting sent to ${res.recipientEmail || 'your account'}`
          : `Test status: ${res?.status || 'done'}${res?.errorMessage ? ` (${res.errorMessage})` : ''}`,
        res?.status === 'failed' ? 'error' : 'success'
      );
      await loadAll();
    } catch (err) {
      showToast(err?.message || 'Failed to send test', 'error');
    } finally {
      setSendingId(null);
    }
  };

  const handleSendAudience = async (tpl) => {
    const ok = await confirmDialog({
      title: 'Send Greeting Now',
      message: `Send "${tpl.name}" to all active ${tpl.audience} recipients now?`,
      confirmLabel: 'Send Now',
      tone: 'info',
    });
    if (!ok) return;
    setSendingId(tpl.id);
    try {
      const res = await sendGreetingNow(tpl.id, { sendAllAudience: true });
      showToast(`Sent: ${res?.sent || 0}, Failed: ${res?.failed || 0}`);
      await loadAll();
    } catch (err) {
      showToast(err?.message || 'Bulk send failed', 'error');
    } finally {
      setSendingId(null);
    }
  };

  const handleQuickCelebrate = async (item) => {
    if (item.recipientType === 'template') {
      setSendingId(item.id);
      try {
        const res = await sendGreetingNow(item.id, { sendAllAudience: true });
        showToast(`Sent "${item.name}" (${res?.sent || 0} delivered, ${res?.failed || 0} failed)`);
        await loadAll();
      } catch (err) {
        showToast(err?.message || 'Failed to send greeting', 'error');
      } finally {
        setSendingId(null);
      }
      return;
    }
    const match = templates.find(
      (t) =>
        t.isActive &&
        t.greetingType === item.occasion &&
        (t.audience === item.audience || t.audience === 'both')
    );
    if (!match) {
      showToast(`No active ${item.occasion.replace('_', ' ')} template for ${item.audience}`, 'error');
      return;
    }
    setSendingId(item.id);
    try {
      const payload =
        item.recipientType === 'user'
          ? { userIds: [item.id] }
          : { partyContactIds: [item.id] };
      const res = await sendGreetingNow(match.id, payload);
      showToast(`Greeting sent to ${item.name} (${res?.sent || 0} delivered)`);
      await loadAll();
    } catch (err) {
      showToast(err?.message || 'Failed to send greeting', 'error');
    } finally {
      setSendingId(null);
    }
  };

  const insertVariable = (key, field = 'bodyHtml') => {
    const token = `{{${key}}}`;
    setForm((prev) => ({
      ...prev,
      [field]: `${prev[field] || ''}${prev[field] ? ' ' : ''}${token}`,
    }));
  };

  const isAutoCelebration = useCallback(
    (item) => {
      if (item.recipientType === 'template') return true;
      return templates.some((t) => {
        if (!t.isActive || t.triggerMode !== 'auto_daily') return false;
        if (t.greetingType !== item.occasion) return false;
        if (t.audience !== item.audience && t.audience !== 'both') return false;
        if (t.recipientScope === 'selected') {
          if (item.recipientType === 'user') {
            return (t.targetUserIds || []).map(String).includes(String(item.id));
          }
          if (item.recipientType === 'party_contact') {
            return (t.targetContactIds || []).map(String).includes(String(item.id));
          }
          return false;
        }
        return true;
      });
    },
    [templates]
  );

  const celebrationMatchingTemplates = useMemo(() => {
    if (!celebrationModal) return [];
    return templates.filter(
      (t) => t.audience === celebrationModal.audience || t.audience === 'both'
    );
  }, [templates, celebrationModal]);

  const filteredTemplates = useMemo(() => {
    if (audienceFilter === 'all') return templates;
    return templates.filter((t) => t.audience === audienceFilter || t.audience === 'both');
  }, [templates, audienceFilter]);

  const templateTotalPages = Math.max(1, Math.ceil(filteredTemplates.length / templatePageSize));
  const pagedTemplates = useMemo(() => {
    const start = (templatePage - 1) * templatePageSize;
    return filteredTemplates.slice(start, start + templatePageSize);
  }, [filteredTemplates, templatePage, templatePageSize]);

  useEffect(() => {
    if (templatePage > templateTotalPages) setTemplatePage(templateTotalPages);
  }, [templatePage, templateTotalPages]);

  useEffect(() => {
    setTemplatePage(1);
  }, [audienceFilter]);

  return (
    <div className="space-y-6">
      {toast && createPortal(
        <div
          className={`fixed top-5 right-5 z-[2147483000] px-4 py-3 rounded-lg shadow-lg text-sm font-medium border pointer-events-auto ${
            toast.type === 'error'
              ? 'bg-red-50 text-red-800 border-red-200'
              : 'bg-emerald-50 text-emerald-800 border-emerald-200'
          }`}
        >
          {toast.message}
        </div>,
        document.body
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <Gift className="w-6 h-6 text-blue-600" />
            Greeting Templates
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Create dynamic, editable greeting templates for customers and employees across Email &amp; In-App notifications.
          </p>
        </div>
        {canManage && (
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={openCelebrationModal}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 cursor-pointer"
            >
              <Calendar className="w-4 h-4" />
              Set Celebration Date
            </button>
            <button
              type="button"
              onClick={handleSeedDefaults}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
              Load Starters
            </button>
            <button
              type="button"
              onClick={openNew}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              New Template
            </button>
          </div>
        )}
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 border-b border-slate-200">
        {[
          { id: 'templates', label: `Templates (${templates.length})`, icon: Sparkles },
          { id: 'upcoming', label: `Upcoming Celebrations (${celebrations.length})`, icon: Calendar },
          { id: 'logs', label: `Delivery Logs (${logs.length})`, icon: Mail },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${
                active
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-slate-500 hover:text-slate-700'
              }`}
            >
              <Icon className="w-4 h-4" />
              {item.label}
            </button>
          );
        })}
      </div>

      {/* Tab 1: Templates */}
      {tab === 'templates' && (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            {[
              { id: 'all', label: 'All Audiences' },
              { id: 'customer', label: 'Customer' },
              { id: 'employee', label: 'Employee' },
              { id: 'both', label: 'Both' },
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setAudienceFilter(f.id)}
                className={`px-3 py-1.5 rounded-full text-xs font-medium border ${
                  audienceFilter === f.id
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {loading ? (
            <div className="text-sm text-slate-500 py-8 text-center">Loading templates...</div>
          ) : filteredTemplates.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
              <Gift className="w-10 h-10 text-slate-300 mx-auto mb-3" />
              <p className="text-slate-700 font-medium">No greeting templates found</p>
              <p className="text-sm text-slate-500 mt-1">Click &ldquo;New Template&rdquo; or &ldquo;Load Starters&rdquo; to get started.</p>
            </div>
          ) : (
            <>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {pagedTemplates.map((tpl) => (
                <div
                  key={tpl.id}
                  className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between shadow-sm"
                >
                  <div>
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className="w-3 h-3 rounded-full inline-block"
                            style={{ backgroundColor: tpl.accentColor || '#2563eb' }}
                          />
                          <h3 className="font-semibold text-slate-900">{tpl.name}</h3>
                          <span className={`text-xs px-2 py-0.5 rounded-full border font-medium ${badgeClass(tpl.audience)}`}>
                            {tpl.audience === 'customer' ? 'Customer' : tpl.audience === 'employee' ? 'Employee' : 'Both'}
                          </span>
                        </div>
                        <p className="text-xs text-slate-500 mt-1">
                          {labelFor(TYPE_OPTIONS, tpl.greetingType)} &bull; {labelFor(CHANNEL_OPTIONS, tpl.channel)} &bull;{' '}
                          {labelFor(TRIGGER_OPTIONS, tpl.triggerMode)}
                          {tpl.scheduledDate ? ` • Scheduled: ${formatDisplayDate(tpl.scheduledDate)}` : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={!canManage}
                        onClick={() => canManage && handleToggleActive(tpl)}
                        className={`text-xs px-2.5 py-1 rounded-full font-medium border ${
                          tpl.isActive
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-slate-100 text-slate-500 border-slate-200'
                        } ${!canManage ? 'cursor-default opacity-80' : 'cursor-pointer'}`}
                      >
                        {tpl.isActive ? 'Active' : 'Paused'}
                      </button>
                    </div>

                    <div className="mt-3 p-3 bg-slate-50 rounded-lg border border-slate-100">
                      <div className="text-xs font-medium text-slate-700 truncate">
                        Subject: {tpl.subject || '(No subject)'}
                      </div>
                      <div className="text-xs text-slate-500 mt-1 line-clamp-2">
                        {tpl.bodyText || tpl.bodyHtml?.replace(/<[^>]+>/g, ' ') || 'No body content'}
                      </div>
                    </div>
                  </div>

                  <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5">
                      {canManage && (
                        <button
                          type="button"
                          onClick={() => openEdit(tpl)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          Edit
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handlePreview(tpl)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Preview
                      </button>
                      {canManage && (
                        <button
                          type="button"
                          onClick={() => handleDelete(tpl)}
                          className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 rounded-lg"
                          title="Delete"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    {canManage && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={sendingId === tpl.id}
                          onClick={() => handleSendTest(tpl)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 disabled:opacity-50"
                        >
                          <Mail className="w-3.5 h-3.5" />
                          Send Test
                        </button>
                        {tpl.triggerMode === 'manual' && (
                          <button
                            type="button"
                            disabled={sendingId === tpl.id || !tpl.isActive}
                            onClick={() => handleSendAudience(tpl)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50"
                          >
                            <Send className="w-3.5 h-3.5" />
                            Send All
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <div className="bg-white border border-slate-200 rounded-xl px-3 py-2">
              <Pagination
                total={filteredTemplates.length}
                page={templatePage}
                pageSize={templatePageSize}
                pageSizeOptions={[10, 20, 50, 100]}
                onPageSizeChange={(newSize) => {
                  setTemplatePageSize(newSize);
                  setTemplatePage(1);
                }}
                onChange={setTemplatePage}
              />
            </div>
            </>
          )}
        </div>
      )}

      {/* Tab 2: Upcoming Celebrations */}
      {tab === 'upcoming' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {canManage && (
            <div className="px-4 py-3 border-b border-slate-100 bg-slate-50/60 flex items-center justify-between gap-3 flex-wrap">
              <p className="text-xs text-slate-600">
                Birthdays, anniversaries, and scheduled celebrations for the next 14 days.
              </p>
              <button
                type="button"
                onClick={openCelebrationModal}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 cursor-pointer"
              >
                <Calendar className="w-3.5 h-3.5" />
                Set Celebration Date
              </button>
            </div>
          )}
          {celebrations.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No birthdays or anniversaries in the next 14 days. Add <code className="text-xs bg-slate-100 px-1 py-0.5 rounded">dateOfBirth</code> or{' '}
              <code className="text-xs bg-slate-100 px-1 py-0.5 rounded">joinedDate</code> / <code className="text-xs bg-slate-100 px-1 py-0.5 rounded">anniversaryDate</code> on users or party contacts.
            </div>
          ) : (
            <>
            <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
                <tr>
                  <th className="px-4 py-3">Person</th>
                  <th className="px-4 py-3">Audience</th>
                  <th className="px-4 py-3">Occasion</th>
                  <th className="px-4 py-3">When</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pagedCelebrations.map((item) => (
                  <tr key={`${item.recipientType}-${item.id}-${item.occasion}`} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{item.name}</div>
                      <div className="text-xs text-slate-500">
                        {item.recipientType === 'template'
                          ? `Scheduled automatic greeting (${formatDisplayDate(item.date)}) • ${
                              item.recipientScope === 'selected'
                                ? `${item.targetCount || 0} selected recipient(s)`
                                : 'All recipients'
                            }`
                          : item.partyName || item.department || item.email || 'No email'}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border font-medium ${badgeClass(item.audience)}`}>
                        {item.audience === 'customer' ? <Building2 className="w-3 h-3" /> : <Users className="w-3 h-3" />}
                        {item.audience}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-700 capitalize">
                      {item.occasion.replace('_', ' ')}
                      {item.years ? ` (${item.years} yrs)` : ''}
                    </td>
                    <td className="px-4 py-3">
                      {item.daysUntil === 0 ? (
                        <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full">Today</span>
                      ) : (
                        <span className="text-xs text-slate-600">In {item.daysUntil} day(s)</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {item.alreadySent ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-full">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Sent
                        </span>
                      ) : isAutoCelebration(item) ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 px-2.5 py-1 rounded-full">
                          <Calendar className="w-3.5 h-3.5" />
                          Auto-Scheduled
                        </span>
                      ) : canManage ? (
                        <button
                          type="button"
                          disabled={sendingId === item.id}
                          onClick={() => handleQuickCelebrate(item)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                        >
                          <Send className="w-3.5 h-3.5" />
                          Send Greeting
                        </button>
                      ) : (
                        <span className="text-xs text-slate-400">Pending</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
            <div className="border-t border-slate-200 px-3 py-2">
              <Pagination
                total={celebrations.length}
                page={celebrationPage}
                pageSize={celebrationPageSize}
                pageSizeOptions={[10, 20, 50, 100]}
                onPageSizeChange={(newSize) => {
                  setCelebrationPageSize(newSize);
                  setCelebrationPage(1);
                }}
                onChange={setCelebrationPage}
              />
            </div>
            </>
          )}
        </div>
      )}

      {/* Tab 3: Delivery Logs */}
      {tab === 'logs' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {logs.length > 0 && (
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
              <div className="flex items-center gap-1.5 flex-wrap">
                {[
                  { id: 'all', label: 'All Dates' },
                  { id: 'today', label: 'Today' },
                  { id: '7d', label: 'Last 7 Days' },
                  { id: '30d', label: 'Last 30 Days' },
                ].map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => applyLogPreset(preset.id)}
                    className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
                      activeLogPreset === preset.id
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                  <Calendar className="w-3.5 h-3.5 text-slate-400" />
                  <span>From</span>
                  <input
                    type="date"
                    aria-label="Filter delivery logs from date"
                    value={logDateFrom}
                    max={logDateTo || undefined}
                    onChange={(e) => setLogDateFrom(e.target.value)}
                    className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </label>
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                  <span>To</span>
                  <input
                    type="date"
                    aria-label="Filter delivery logs to date"
                    value={logDateTo}
                    min={logDateFrom || undefined}
                    onChange={(e) => setLogDateTo(e.target.value)}
                    className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </label>
                {hasLogDateFilter && (
                  <button
                    type="button"
                    onClick={() => applyLogPreset('all')}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                    Clear
                  </button>
                )}
              </div>
            </div>
          )}
          {hasLogDateFilter && logs.length > 0 && (
            <div className="px-4 py-2 text-xs text-slate-500 bg-blue-50/40 border-b border-slate-100">
              Showing <span className="font-semibold text-slate-700">{filteredLogs.length}</span> of{' '}
              <span className="font-semibold text-slate-700">{logs.length}</span> delivery log(s)
              {logDateFrom && logDateTo
                ? logDateFrom === logDateTo
                  ? ` on ${formatDisplayDate(logDateFrom)}`
                  : ` from ${formatDisplayDate(logDateFrom)} to ${formatDisplayDate(logDateTo)}`
                : logDateFrom
                  ? ` from ${formatDisplayDate(logDateFrom)} onwards`
                  : ` up to ${formatDisplayDate(logDateTo)}`}
            </div>
          )}
          {logs.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">No greetings sent yet.</div>
          ) : filteredLogs.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500 space-y-3">
              <div>No delivery logs found for the selected date range.</div>
              <button
                type="button"
                onClick={() => applyLogPreset('all')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 cursor-pointer"
              >
                Clear date filter
              </button>
            </div>
          ) : (
            <>
            <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
                <tr>
                  <th className="px-4 py-3">Recipient</th>
                  <th className="px-4 py-3">Template</th>
                  <th className="px-4 py-3">Channel</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Sent At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pagedLogs.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{row.recipientName}</div>
                      <div className="text-xs text-slate-500">{row.recipientEmail || row.recipientType}</div>
                    </td>
                    <td className="px-4 py-3 text-slate-700">{row.templateName || row.subject}</td>
                    <td className="px-4 py-3 text-xs text-slate-600 uppercase">{row.channel}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full font-medium ${
                          row.status === 'sent'
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-red-50 text-red-700'
                        }`}
                      >
                        {row.status === 'sent' ? <CheckCircle2 className="w-3 h-3" /> : <XCircle className="w-3 h-3" />}
                        {row.status}
                      </span>
                      {row.errorMessage && (
                        <div className="text-xs text-red-600 mt-0.5">{row.errorMessage}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500">
                      {row.sentAt ? formatDisplayDateTime(row.sentAt, '-') : '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
            <div className="border-t border-slate-200 px-3 py-2">
              <Pagination
                total={filteredLogs.length}
                page={logPage}
                pageSize={logPageSize}
                pageSizeOptions={[10, 20, 50, 100]}
                onPageSizeChange={(newSize) => {
                  setLogPageSize(newSize);
                  setLogPage(1);
                }}
                onChange={setLogPage}
              />
            </div>
            </>
          )}
        </div>
      )}

      {/* Create / Edit Modal */}
      {editing && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label={editing === 'new' ? 'Create Greeting Template' : `Edit ${editing.name}`}
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          onClick={(e) => { if (e.target === e.currentTarget) setEditing(null); }}
        >
          <div className="bg-white rounded-2xl shadow-xl max-w-2xl w-full flex flex-col max-h-[90vh] overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 shrink-0">
              <h2 className="text-lg font-bold text-slate-900">
                {editing === 'new' ? 'Create Greeting Template' : `Edit: ${editing.name}`}
              </h2>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition cursor-pointer"
                aria-label="Close"
                title="Close"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSave} className="flex flex-col flex-1 min-h-0">
              <div className="p-6 space-y-4 overflow-y-auto flex-1">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Template Name *</label>
                  <input
                    type="text"
                    required
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="e.g. Diwali Customer Wish"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Audience</label>
                  <select
                    value={form.audience}
                    onChange={(e) => {
                      const nextAudience = e.target.value;
                      setForm({
                        ...form,
                        audience: nextAudience,
                        channel: nextAudience === 'customer' && form.channel === 'in_app' ? 'email' : form.channel,
                      });
                    }}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  >
                    {AUDIENCE_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Greeting Type</label>
                  <select
                    value={form.greetingType}
                    onChange={(e) => setForm({ ...form, greetingType: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  >
                    {TYPE_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Channel</label>
                  <select
                    value={form.channel}
                    onChange={(e) => setForm({ ...form, channel: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  >
                    {CHANNEL_OPTIONS.filter((o) => !(form.audience === 'customer' && o.value === 'in_app')).map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Trigger Mode</label>
                  <select
                    value={form.triggerMode}
                    onChange={(e) => setForm({ ...form, triggerMode: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  >
                    {TRIGGER_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                </div>
                {(form.greetingType === 'festival' || form.greetingType === 'custom') && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Scheduled Date {form.triggerMode === 'auto_daily' ? '*' : '(Optional)'}
                    </label>
                    <input
                      type="date"
                      min={
                        editing === 'new' || !editing?.scheduledDate || editing.scheduledDate >= getLocalTodayStr()
                          ? getLocalTodayStr()
                          : undefined
                      }
                      value={form.scheduledDate || ''}
                      onChange={(e) => setForm({ ...form, scheduledDate: e.target.value })}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    <p className="text-[11px] text-slate-400 mt-1">
                      Set Trigger Mode to Automatic (Daily Date Match) to auto-send on this date.
                    </p>
                  </div>
                )}
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Accent Color</label>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={form.accentColor}
                      onChange={(e) => setForm({ ...form, accentColor: e.target.value })}
                      className="h-9 w-12 rounded border border-slate-300 cursor-pointer"
                    />
                    <input
                      type="text"
                      value={form.accentColor}
                      onChange={(e) => setForm({ ...form, accentColor: e.target.value })}
                      className="flex-1 px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>
              </div>

              {form.triggerMode === 'auto_daily' &&
                (form.greetingType === 'festival' || form.greetingType === 'custom') && (
                  <RecipientSelector
                    audience={form.audience}
                    recipientScope={form.recipientScope || 'all'}
                    onScopeChange={(scope) => setForm({ ...form, recipientScope: scope })}
                    targetUserIds={form.targetUserIds || []}
                    targetPartyIds={form.targetPartyIds || []}
                    targetContactIds={form.targetContactIds || []}
                    onChangeIds={(field, ids) => setForm({ ...form, [field]: ids })}
                    recipients={recipients}
                  />
                )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Subject / Notification Title</label>
                <input
                  type="text"
                  value={form.subject}
                  onChange={(e) => setForm({ ...form, subject: e.target.value })}
                  placeholder="Happy Birthday, {{name}}!"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-medium text-slate-700">Dynamic Variables (click to insert)</label>
                </div>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {variables.map((v) => (
                    <button
                      key={v.key}
                      type="button"
                      onClick={() => insertVariable(v.key, 'bodyHtml')}
                      className="text-xs px-2 py-1 rounded bg-slate-100 hover:bg-blue-50 hover:text-blue-700 text-slate-700 border border-slate-200"
                      title={`Example: ${v.example}`}
                    >
                      {`{{${v.key}}}`}
                    </button>
                  ))}
                </div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Email Body (HTML supported)</label>
                <textarea
                  rows={5}
                  value={form.bodyHtml}
                  onChange={(e) => setForm({ ...form, bodyHtml: e.target.value })}
                  placeholder="<p>Dear <strong>{{name}}</strong>,</p><p>Wishing you all the best!</p>"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Plain Text / In-App Notification Body</label>
                <textarea
                  rows={3}
                  value={form.bodyText}
                  onChange={(e) => setForm({ ...form, bodyText: e.target.value })}
                  placeholder="Dear {{name}}, wishing you all the best from {{company_name}}!"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Optional Banner Image URL</label>
                <input
                  type="url"
                  value={form.bannerUrl}
                  onChange={(e) => setForm({ ...form, bannerUrl: e.target.value })}
                  placeholder="https://..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <label className="inline-flex items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={form.isActive}
                  onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
                  className="rounded border-slate-300"
                />
                Active (available for automated &amp; manual sends)
              </label>

              </div>
              <div className="flex justify-end gap-2 px-6 py-3.5 border-t border-slate-100 bg-slate-50/70 shrink-0">
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                >
                  {saving ? 'Saving...' : 'Save Template'}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* Preview Modal */}
      {previewData && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Preview ${previewData.template?.name || 'Greeting Template'}`}
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          onClick={(e) => { if (e.target === e.currentTarget) setPreviewData(null); }}
        >
          <div className="bg-white rounded-2xl shadow-xl max-w-2xl w-full overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between">
              <div className="text-sm font-semibold text-slate-900">
                Preview: {previewData.template?.name}
              </div>
              <button
                type="button"
                onClick={() => setPreviewData(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition cursor-pointer"
                aria-label="Close"
                title="Close"
              >
                <X size={18} />
              </button>
            </div>
            <div className="p-4 bg-slate-50 space-y-3">
              <div className="text-xs text-slate-600">
                <strong>Subject:</strong> {previewData.subject}
              </div>
              <iframe
                title="Greeting Preview"
                sandbox=""
                srcDoc={previewData.bodyHtml || previewData.body_html || ''}
                className="w-full h-96 bg-white rounded-lg border border-slate-200"
              />
            </div>
          </div>
        </div>,
        document.body
      )}
      {celebrationModal && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Set Upcoming Celebration Date"
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          onClick={(e) => { if (e.target === e.currentTarget) setCelebrationModal(null); }}
        >
          <div className="bg-white rounded-2xl shadow-xl max-w-2xl w-full flex flex-col max-h-[90vh] overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 shrink-0">
              <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <Calendar className="w-5 h-5 text-blue-600" />
                Set Upcoming Celebration Date
              </h2>
              <button
                type="button"
                onClick={() => setCelebrationModal(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition cursor-pointer"
                aria-label="Close"
                title="Close"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveCelebration} className="flex flex-col flex-1 min-h-0">
              <div className="p-6 space-y-4 overflow-y-auto flex-1">
                <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                  {[
                    { id: 'existing', label: 'Use Existing Template' },
                    { id: 'new', label: 'Create New Celebration' },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setCelebrationModal((prev) => ({ ...prev, mode: opt.id }))}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                        celebrationModal.mode === opt.id
                          ? 'bg-white text-blue-700 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Audience *</label>
                    <select
                      value={celebrationModal.audience}
                      onChange={(e) => {
                        const nextAudience = e.target.value;
                        const matching = templates.filter(
                          (t) => t.audience === nextAudience || t.audience === 'both'
                        );
                        const todayStr = getLocalTodayStr();
                        setCelebrationModal((prev) => {
                          const keepCurrent = matching.find((t) => t.id === prev.templateId);
                          const nextTpl =
                            keepCurrent ||
                            matching.find((t) => t.greetingType === 'festival' || t.greetingType === 'custom') ||
                            matching[0] ||
                            null;
                          const nextChannel = nextTpl?.channel || prev.channel;
                          return {
                            ...prev,
                            audience: nextAudience,
                            templateId: nextTpl?.id || '',
                            channel:
                              nextAudience === 'customer' && nextChannel === 'in_app'
                                ? 'email'
                                : nextChannel,
                            scheduledDate:
                              nextTpl?.scheduledDate && nextTpl.scheduledDate >= todayStr
                                ? nextTpl.scheduledDate
                                : prev.scheduledDate >= todayStr
                                  ? prev.scheduledDate
                                  : todayStr,
                            recipientScope: nextTpl?.recipientScope || 'all',
                            targetUserIds: Array.isArray(nextTpl?.targetUserIds) ? nextTpl.targetUserIds : [],
                            targetPartyIds: Array.isArray(nextTpl?.targetPartyIds) ? nextTpl.targetPartyIds : [],
                            targetContactIds: Array.isArray(nextTpl?.targetContactIds) ? nextTpl.targetContactIds : [],
                          };
                        });
                      }}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    >
                      {AUDIENCE_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                      ))}
                    </select>
                  </div>

                  {celebrationModal.mode === 'existing' ? (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Greeting Template *</label>
                      <select
                        value={celebrationModal.templateId}
                        onChange={(e) => {
                          const tpl = celebrationMatchingTemplates.find((t) => t.id === e.target.value);
                          const todayStr = getLocalTodayStr();
                          setCelebrationModal((prev) => ({
                            ...prev,
                            templateId: e.target.value,
                            channel:
                              prev.audience === 'customer' && tpl?.channel === 'in_app'
                                ? 'email'
                                : tpl?.channel || prev.channel,
                            scheduledDate:
                              tpl?.scheduledDate && tpl.scheduledDate >= todayStr
                                ? tpl.scheduledDate
                                : prev.scheduledDate >= todayStr
                                  ? prev.scheduledDate
                                  : todayStr,
                            recipientScope: tpl?.recipientScope || 'all',
                            targetUserIds: Array.isArray(tpl?.targetUserIds) ? tpl.targetUserIds : [],
                            targetPartyIds: Array.isArray(tpl?.targetPartyIds) ? tpl.targetPartyIds : [],
                            targetContactIds: Array.isArray(tpl?.targetContactIds) ? tpl.targetContactIds : [],
                          }));
                        }}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      >
                        {celebrationMatchingTemplates.length === 0 && (
                          <option value="">No templates for this audience</option>
                        )}
                        {celebrationMatchingTemplates.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name} ({labelFor(AUDIENCE_OPTIONS, t.audience)})
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Celebration Name *</label>
                      <input
                        type="text"
                        required
                        value={celebrationModal.name}
                        onChange={(e) => setCelebrationModal((prev) => ({ ...prev, name: e.target.value }))}
                        placeholder="e.g. New Year Celebration"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Celebration Date *</label>
                    <input
                      type="date"
                      required
                      min={getLocalTodayStr()}
                      value={celebrationModal.scheduledDate}
                      onChange={(e) => setCelebrationModal((prev) => ({ ...prev, scheduledDate: e.target.value }))}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Channel</label>
                    <select
                      value={celebrationModal.channel}
                      onChange={(e) => setCelebrationModal((prev) => ({ ...prev, channel: e.target.value }))}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    >
                      {CHANNEL_OPTIONS.filter((o) => !(celebrationModal.audience === 'customer' && o.value === 'in_app')).map((o) => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {celebrationModal.mode === 'new' && (
                  <div className="space-y-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Subject / Notification Title</label>
                      <input
                        type="text"
                        value={celebrationModal.subject}
                        onChange={(e) => setCelebrationModal((prev) => ({ ...prev, subject: e.target.value }))}
                        placeholder="Warm wishes, {{name}}!"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Message</label>
                      <textarea
                        rows={3}
                        value={celebrationModal.bodyText}
                        onChange={(e) =>
                          setCelebrationModal((prev) => ({
                            ...prev,
                            bodyText: e.target.value,
                            bodyHtml: `<p>${e.target.value.replace(/\n/g, '<br/>')}</p>`,
                          }))
                        }
                        placeholder="Dear {{name}}, wishing you all the best from {{company_name}}!"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                  </div>
                )}

                <RecipientSelector
                  audience={celebrationModal.audience}
                  recipientScope={celebrationModal.recipientScope}
                  onScopeChange={(scope) => setCelebrationModal((prev) => ({ ...prev, recipientScope: scope }))}
                  targetUserIds={celebrationModal.targetUserIds}
                  targetPartyIds={celebrationModal.targetPartyIds}
                  targetContactIds={celebrationModal.targetContactIds}
                  onChangeIds={(field, ids) => setCelebrationModal((prev) => ({ ...prev, [field]: ids }))}
                  recipients={recipients}
                />
              </div>

              <div className="flex justify-end gap-2 px-6 py-3.5 border-t border-slate-100 bg-slate-50/70 shrink-0">
                <button
                  type="button"
                  onClick={() => setCelebrationModal(null)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingCelebration}
                  className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                >
                  {savingCelebration ? 'Scheduling...' : 'Save Celebration Date'}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}
      {confirmDialogNode}
    </div>
  );
}
