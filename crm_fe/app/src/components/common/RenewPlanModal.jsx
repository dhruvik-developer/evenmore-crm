import React, { useEffect, useState } from 'react';
import { X, RefreshCw, Clock, CheckCircle2, AlertTriangle, Send, Sparkles } from 'lucide-react';
import { getSubscriptionRenewalInfo, submitPlanRenewalRequest } from '../../services/authService';
import { useAppStore } from '../../stores/appStore';

export default function RenewPlanModal({ isOpen, onClose }) {
  const tenantSubscription = useAppStore((s) => s.tenantSubscription);
  const setTenantSubscription = useAppStore((s) => s.setTenantSubscription);
  const showToast = useAppStore((s) => s.showToast || s.setToast);

  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [plans, setPlans] = useState([]);
  const [planId, setPlanId] = useState('');
  const [billingCycle, setBillingCycle] = useState('monthly');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isOpen) return undefined;
    let active = true;
    setLoading(true);
    setError('');
    getSubscriptionRenewalInfo()
      .then((res) => {
        if (!active) return;
        const sub = res?.subscription || tenantSubscription;
        if (res?.subscription) {
          setTenantSubscription(res.subscription);
        }
        const availPlans = Array.isArray(res?.plans) ? res.plans : [];
        setPlans(availPlans);
        const matchedPlan =
          availPlans.find((p) => String(p.id) === String(sub?.planId)) ||
          availPlans.find((p) => String(p.name || '').toLowerCase() === String(sub?.planName || '').toLowerCase()) ||
          availPlans[0];
        setPlanId(matchedPlan?.id ? String(matchedPlan.id) : '');
        setBillingCycle(sub?.billingCycle || 'monthly');
      })
      .catch((err) => {
        if (!active) return;
        setError(err?.message || 'Unable to load subscription details.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const sub = tenantSubscription || {};
  const pending = sub.pendingRenewalRequest;
  const lastReq = sub.lastRenewalRequest;
  const selectedPlan = plans.find((p) => String(p.id) === String(planId));

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      await submitPlanRenewalRequest({
        plan_id: planId || undefined,
        billing_cycle: billingCycle,
        notes,
      });
      setNotes('');
      if (typeof showToast === 'function') {
        showToast('Renewal request sent to SuperAdmin for confirmation.', 'success');
      }
      window.dispatchEvent(new CustomEvent('evenmore:subscription-updated'));
      onClose?.();
    } catch (err) {
      setError(err?.message || 'Failed to send renewal request.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Plan Renewal" onClick={(e) => e.stopPropagation()} className="bg-card border border-border rounded-2xl shadow-modal w-full max-w-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between bg-table-head">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-primary/10 text-primary-text flex items-center justify-center">
              <RefreshCw size={18} />
            </div>
            <div>
              <h2 className="text-base font-extrabold text-text">Plan Renewal</h2>
              <p className="text-xs text-muted">
                Send a renewal request to SuperAdmin for confirmation
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-soft text-muted cursor-pointer"
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-6 space-y-4">
          {/* Current Subscription Summary */}
          <div className="p-4 rounded-xl bg-soft border border-border flex items-center justify-between gap-3">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted">
                Current Plan
              </p>
              <p className="text-sm font-extrabold text-text mt-0.5">
                {sub.planName || 'Standard'}{' '}
                <span className="text-xs font-medium text-muted capitalize">
                  ({sub.billingCycle || 'monthly'})
                </span>
              </p>
              {sub.effectiveEnd && (
                <p className="text-xs text-muted mt-0.5">
                  {sub.isExpired ? 'Expired on' : sub.isInExtraTime ? 'Extra time until' : 'Valid until'}{' '}
                  {new Date(sub.effectiveEnd).toLocaleDateString('en-IN', {
                    day: 'numeric',
                    month: 'short',
                    year: 'numeric',
                  })}
                </p>
              )}
            </div>
            <div className="text-right">
              {sub.isExpired ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-rose-500/15 text-rose-600 dark:text-rose-300 border border-rose-500/30">
                  <AlertTriangle size={12} />
                  Expired
                </span>
              ) : sub.isInExtraTime ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-amber-500/15 text-amber-600 dark:text-amber-300 border border-amber-500/30">
                  <Sparkles size={12} />
                  Extra Time: {sub.remainingDays}d left
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border border-emerald-500/30">
                  <Clock size={12} />
                  {sub.remainingDays != null ? `${sub.remainingDays} days left` : 'Active'}
                </span>
              )}
            </div>
          </div>

          {lastReq?.status === 'rejected' && !pending && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
              <strong>Previous request declined:</strong>{' '}
              {lastReq.adminNotes || 'No reason provided by SuperAdmin.'}
            </div>
          )}

          {error && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-xs text-danger-text">
              {error}
            </div>
          )}

          {loading ? (
            <div className="py-8 text-center text-xs text-muted">Loading plan options…</div>
          ) : pending ? (
            <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 space-y-2">
              <div className="flex items-center gap-2 text-amber-700 dark:text-amber-300 font-bold text-sm">
                <CheckCircle2 size={16} />
                Renewal Request Pending Confirmation
              </div>
              <p className="text-xs text-text-secondary leading-relaxed">
                Your request for the <strong>{pending.planName}</strong> ({pending.billingCycle}) plan was sent to the SuperAdmin portal
                {pending.createdAt ? ` on ${new Date(pending.createdAt).toLocaleDateString('en-IN')}` : ''}.
                Your plan will be renewed as soon as the SuperAdmin confirms it.
              </p>
              {pending.tenantNotes && (
                <p className="text-xs text-muted italic">Note: &ldquo;{pending.tenantNotes}&rdquo;</p>
              )}
              <div className="pt-2 flex justify-end">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl bg-card border border-border text-xs font-bold text-text hover:bg-soft cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              {plans.length > 0 && (
                <div>
                  <label className="block text-xs font-bold text-text mb-1.5">
                    Select Plan
                  </label>
                  <select
                    value={planId}
                    onChange={(e) => setPlanId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-border bg-card text-sm text-text focus:outline-none focus:ring-2 focus:ring-primary/30"
                  >
                    {plans.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} — ₹{Number(p.priceMonthly || 0).toLocaleString('en-IN')}/mo
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-text mb-1.5">
                  Billing Cycle
                </label>
                <div className="grid grid-cols-2 gap-2.5">
                  {[
                    {
                      value: 'monthly',
                      label: 'Monthly (30 Days)',
                      price: selectedPlan ? `₹${Number(selectedPlan.priceMonthly || 0).toLocaleString('en-IN')}` : null,
                    },
                    {
                      value: 'yearly',
                      label: 'Yearly (365 Days)',
                      price: selectedPlan ? `₹${Number(selectedPlan.priceYearly || 0).toLocaleString('en-IN')}` : null,
                    },
                  ].map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setBillingCycle(opt.value)}
                      className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                        billingCycle === opt.value
                          ? 'border-primary bg-primary/10 text-primary-text'
                          : 'border-border bg-card text-text hover:bg-soft'
                      }`}
                    >
                      <div className="text-xs font-bold">{opt.label}</div>
                      {opt.price && (
                        <div className="text-[11px] text-muted mt-0.5">{opt.price}</div>
                      )}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-text mb-1.5">
                  Notes for SuperAdmin <span className="text-muted font-normal">(Optional)</span>
                </label>
                <textarea
                  rows={3}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Add payment reference or renewal notes..."
                  className="w-full px-3 py-2 rounded-xl border border-border bg-card text-sm text-text placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/30 resize-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl border border-border text-xs font-bold text-text hover:bg-soft cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="btn-primary px-4 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <Send size={13} />
                  {submitting ? 'Sending Request…' : 'Send Renewal Request'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
