import React, { useEffect, useMemo, useState } from 'react';
import { Save, RotateCcw } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { fetchPreferences, savePreferences } from './notificationApi';

const CHANNELS = [
  { key: 'inApp', label: 'In-app' },
  { key: 'email', label: 'Email' },
  { key: 'push', label: 'Push' },
];
const DEFAULT = { inApp: true, email: false, push: false };

const ruleKey = (module, type) => `${module}|${type}`;

/**
 * The caller's own notification switches by module and type (spec §8.2).
 * A module row applies to every type in it; a type row overrides its module.
 * Rows equal to the module's setting are not stored.
 */
export default function NotificationPreferencesPanel() {
  const showToast = useAppStore((s) => s.showToast);
  const [catalogue, setCatalogue] = useState({ modules: [], types: [], channels: [] });
  const [rules, setRules] = useState({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  const apply = (body) => {
    setCatalogue(body?.catalogue || { modules: [], types: [], channels: [] });
    const next = {};
    (body?.preferences || []).forEach((p) => {
      next[ruleKey(p.module, p.type)] = { inApp: !!p.inApp, email: !!p.email, push: !!p.push };
    });
    setRules(next);
  };

  useEffect(() => {
    let cancelled = false;
    fetchPreferences()
      .then((body) => { if (!cancelled) apply(body); })
      .catch((err) => { if (!cancelled) setError(err?.message || 'Could not load preferences.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const typesByModule = useMemo(() => {
    const map = {};
    (catalogue.types || []).forEach((t) => {
      (map[t.module] = map[t.module] || []).push(t);
    });
    return map;
  }, [catalogue]);

  const channelAvailable = (key) => {
    const id = key === 'inApp' ? 'in_app' : key;
    const found = (catalogue.channels || []).find((c) => c.id === id);
    return found ? found.available !== false : true;
  };

  const effective = (module, type) => (
    rules[ruleKey(module, type)] || rules[ruleKey(module, '*')] || rules[ruleKey('*', '*')] || DEFAULT
  );

  const toggle = (module, type, channel) => {
    setRules((prev) => {
      const current = { ...effective(module, type) };
      current[channel] = !current[channel];
      const next = { ...prev, [ruleKey(module, type)]: current };
      // A type row identical to its module's setting is redundant.
      if (type !== '*') {
        const parent = prev[ruleKey(module, '*')] || prev[ruleKey('*', '*')] || DEFAULT;
        if (CHANNELS.every((c) => parent[c.key] === current[c.key])) delete next[ruleKey(module, type)];
      }
      return next;
    });
  };

  const save = async () => {
    setSaving(true);
    try {
      const preferences = Object.entries(rules).map(([key, value]) => {
        const [module, type] = key.split('|');
        return { module, type, ...value };
      });
      apply(await savePreferences(preferences));
      showToast?.('Notification preferences saved');
    } catch (err) {
      showToast?.(err?.message || 'Could not save preferences.');
    } finally {
      setSaving(false);
    }
  };

  const reset = () => setRules({});

  if (loading) return <div className="bg-card border border-border rounded-2xl p-6 text-center text-xs text-muted">Loading…</div>;
  if (error) return <div className="rounded-xl border border-red-200 bg-red-50 text-red-700 text-xs p-3">{error}</div>;

  const renderToggle = (module, type, channel, label) => {
    const on = !!effective(module, type)[channel];
    const available = channelAvailable(channel);
    return (
      <label key={channel} className="inline-flex items-center gap-1.5 text-xs text-text cursor-pointer select-none">
        <input
          type="checkbox"
          checked={on}
          onChange={() => toggle(module, type, channel)}
          aria-label={`${label} for ${type === '*' ? module : type}`}
          className="w-4 h-4 accent-[var(--primary)]"
        />
        <span className={available ? '' : 'text-muted'}>{label}{available ? '' : ' (not configured)'}</span>
      </label>
    );
  };

  return (
    <div className="space-y-4" data-testid="notification-preferences">
      <div className="bg-card border border-border rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <p className="text-xs text-muted max-w-xl">
          Choose how you hear about each module and event. In-app notifications are on by default;
          email goes to your login address. Push is stored now and starts once a push provider is configured.
        </p>
        <div className="flex items-center gap-2 shrink-0">
          <button type="button" onClick={reset} className="btn-outline btn-sm inline-flex items-center gap-1.5 text-xs">
            <RotateCcw size={13} /> Reset to defaults
          </button>
          <button type="button" onClick={save} disabled={saving} className="btn-primary btn-sm inline-flex items-center gap-1.5 text-xs">
            <Save size={13} /> {saving ? 'Saving…' : 'Save preferences'}
          </button>
        </div>
      </div>

      {(catalogue.modules || []).map((m) => (
        <div key={m.id} className="bg-card border border-border rounded-2xl overflow-hidden">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-3 bg-soft border-b border-border">
            <span className="text-sm font-bold text-text">{m.label}</span>
            <div className="flex flex-wrap items-center gap-4">
              {CHANNELS.map((c) => renderToggle(m.id, '*', c.key, `All ${c.label}`))}
            </div>
          </div>
          <div className="divide-y divide-border">
            {(typesByModule[m.id] || []).map((t) => (
              <div key={t.type} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-2.5">
                <span className="text-xs text-text">
                  {t.label}
                  {rules[ruleKey(m.id, t.type)] && <span className="ml-2 text-[11px] text-primary font-semibold">custom</span>}
                </span>
                <div className="flex flex-wrap items-center gap-4">
                  {CHANNELS.map((c) => renderToggle(m.id, t.type, c.key, c.label))}
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
