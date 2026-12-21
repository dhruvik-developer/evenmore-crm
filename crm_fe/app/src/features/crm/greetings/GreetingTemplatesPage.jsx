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
} from 'lucide-react';
import {
  createGreetingTemplate,
  deleteGreetingTemplate,
  fetchGreetingLogs,
  fetchGreetingTemplates,
  fetchGreetingVariables,
  fetchUpcomingCelebrations,
  previewGreetingTemplate,
  seedDefaultGreetingTemplates,
  sendGreetingNow,
  sendTestGreeting,
  updateGreetingTemplate,
} from '../../../services/greetingService';
import { Pagination } from '../../../components/ui/Pagination';
import { useAsyncConfirm } from '../../../components/ui/useAsyncConfirm';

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
  subject: '',
  bodyHtml: '',
  bodyText: '',
  bannerUrl: '',
  accentColor: '#2563eb',
  isActive: true,
};

function badgeClass(audience) {
  if (audience === 'customer') return 'bg-blue-50 text-blue-700 border-blue-200';
  if (audience === 'employee') return 'bg-purple-50 text-purple-700 border-purple-200';
  return 'bg-amber-50 text-amber-700 border-amber-200';
}

function labelFor(options, val) {
  return options.find((o) => o.value === val)?.label || val;
}

export default function GreetingTemplatesPage() {
  const [tab, setTab] = useState('templates');
  const [audienceFilter, setAudienceFilter] = useState('all');
  const [templates, setTemplates] = useState([]);
  const [variables, setVariables] = useState([]);
  const [celebrations, setCelebrations] = useState([]);
  const [logs, setLogs] = useState([]);
  const [logPage, setLogPage] = useState(1);
  const [logPageSize, setLogPageSize] = useState(10);
  const { confirm: confirmDialog, dialog: confirmDialogNode } = useAsyncConfirm();
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState(null);

  const [editing, setEditing] = useState(null); // null | 'new' | template object
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  const [previewData, setPreviewData] = useState(null); // { subject, bodyHtml, template }
  const [sendingId, setSendingId] = useState(null);

  const showToast = useCallback((message, type = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3500);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [tpls, vars, upc, logRows] = await Promise.all([
        fetchGreetingTemplates({ audience: audienceFilter }),
        fetchGreetingVariables(),
        fetchUpcomingCelebrations(14),
        fetchGreetingLogs(),
      ]);
      setTemplates(tpls);
      setVariables(vars);
      setCelebrations(upc);
      setLogs(Array.isArray(logRows) ? logRows : []);
    } catch (err) {
      showToast(err?.message || 'Failed to load greeting data', 'error');
    } finally {
      setLoading(false);
    }
  }, [audienceFilter, showToast]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const logTotalPages = Math.max(1, Math.ceil(logs.length / logPageSize));
  const pagedLogs = useMemo(() => {
    const start = (logPage - 1) * logPageSize;
    return logs.slice(start, start + logPageSize);
  }, [logs, logPage, logPageSize]);

  // Reloading (fewer rows) can leave the current page past the end.
  useEffect(() => {
    if (logPage > logTotalPages) setLogPage(logTotalPages);
  }, [logPage, logTotalPages]);

  // Opening the Delivery Logs tab always starts from the newest page.
  useEffect(() => {
    if (tab === 'logs') setLogPage(1);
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
      subject: tpl.subject || '',
      bodyHtml: tpl.bodyHtml || '',
      bodyText: tpl.bodyText || '',
      bannerUrl: tpl.bannerUrl || '',
      accentColor: tpl.accentColor || '#2563eb',
      isActive: tpl.isActive !== false,
    });
    setEditing(tpl);
  };

  useEffect(() => {
    if (!editing && !previewData) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (previewData) setPreviewData(null);
        else if (editing) setEditing(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editing, previewData]);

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

  const filteredTemplates = useMemo(() => {
    if (audienceFilter === 'all') return templates;
    return templates.filter((t) => t.audience === audienceFilter || t.audience === 'both');
  }, [templates, audienceFilter]);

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
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleSeedDefaults}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
          >
            <RefreshCw className="w-4 h-4" />
            Load Starters
          </button>
          <button
            type="button"
            onClick={openNew}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700"
          >
            <Plus className="w-4 h-4" />
            New Template
          </button>
        </div>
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
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredTemplates.map((tpl) => (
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
                          {tpl.scheduledDate ? ` • Scheduled: ${tpl.scheduledDate}` : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleToggleActive(tpl)}
                        className={`text-xs px-2.5 py-1 rounded-full font-medium border ${
                          tpl.isActive
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-slate-100 text-slate-500 border-slate-200'
                        }`}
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
                      <button
                        type="button"
                        onClick={() => openEdit(tpl)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => handlePreview(tpl)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Preview
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(tpl)}
                        className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 rounded-lg"
                        title="Delete"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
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
                      <button
                        type="button"
                        disabled={sendingId === tpl.id || !tpl.isActive}
                        onClick={() => handleSendAudience(tpl)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50"
                      >
                        <Send className="w-3.5 h-3.5" />
                        Send All
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Tab 2: Upcoming Celebrations */}
      {tab === 'upcoming' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {celebrations.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No birthdays or anniversaries in the next 14 days. Add <code className="text-xs bg-slate-100 px-1 py-0.5 rounded">dateOfBirth</code> or{' '}
              <code className="text-xs bg-slate-100 px-1 py-0.5 rounded">joinedDate</code> / <code className="text-xs bg-slate-100 px-1 py-0.5 rounded">anniversaryDate</code> on users or party contacts.
            </div>
          ) : (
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
                {celebrations.map((item) => (
                  <tr key={`${item.recipientType}-${item.id}-${item.occasion}`} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{item.name}</div>
                      <div className="text-xs text-slate-500">
                        {item.recipientType === 'template'
                          ? `Scheduled automatic greeting (${item.date})`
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
                      <button
                        type="button"
                        disabled={sendingId === item.id}
                        onClick={() => handleQuickCelebrate(item)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50"
                      >
                        <Send className="w-3.5 h-3.5" />
                        Send Greeting
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* Tab 3: Delivery Logs */}
      {tab === 'logs' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {logs.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">No greetings sent yet.</div>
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
                      {row.sentAt ? new Date(row.sentAt).toLocaleString() : '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
            <div className="border-t border-slate-200 px-3 py-2">
              <Pagination
                total={logs.length}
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
                className="text-slate-400 hover:text-slate-600 text-sm cursor-pointer"
              >
                Close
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
                    onChange={(e) => setForm({ ...form, audience: e.target.value })}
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
                    {CHANNEL_OPTIONS.map((o) => (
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
                className="text-sm text-slate-500 hover:text-slate-700 cursor-pointer"
              >
                Close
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
      {confirmDialogNode}
    </div>
  );
}
