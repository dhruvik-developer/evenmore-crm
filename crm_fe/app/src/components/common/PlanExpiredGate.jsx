import React, { useState } from 'react';
import { Lock, RefreshCw, CheckCircle2, Clock } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import RenewPlanModal from './RenewPlanModal';

export default function PlanExpiredGate() {
  const currentUser = useAppStore((s) => s.currentUser);
  const tenantSubscription = useAppStore((s) => s.tenantSubscription);
  const [renewOpen, setRenewOpen] = useState(false);
  const [checking, setChecking] = useState(false);

  const sub = tenantSubscription || {};
  const pending = sub.pendingRenewalRequest;
  const isCustomer = Boolean(currentUser?.isCustomer);

  const handleRefreshStatus = () => {
    setChecking(true);
    window.dispatchEvent(new CustomEvent('evenmore:subscription-updated'));
    setTimeout(() => setChecking(false), 800);
  };

  return (
    <>
      <div
        role="status"
        className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3"
      >
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-9 h-9 shrink-0 rounded-lg bg-rose-500/15 border border-rose-500/25 text-rose-600 dark:text-rose-400 flex items-center justify-center mt-0.5">
            <Lock size={17} />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-extrabold uppercase tracking-wider text-rose-700 dark:text-rose-300">
                Subscription Expired — Read-Only Mode
              </span>
              {pending ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/25">
                  <Clock size={11} />
                  Renewal Pending ({pending.planName})
                </span>
              ) : null}
            </div>
            <p className="text-xs text-text-secondary mt-0.5 leading-relaxed">
              Your workspace plan (<strong>{sub.planName || 'Standard'}</strong>) expired
              {sub.effectiveEnd
                ? ` on ${new Date(sub.effectiveEnd).toLocaleDateString('en-IN', {
                    day: 'numeric',
                    month: 'short',
                    year: 'numeric',
                  })}`
                : ''}
              . You can view your past data, but creating, editing, and deleting are disabled until renewed.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleRefreshStatus}
            disabled={checking}
            className="py-1.5 px-3 rounded-lg border border-border bg-card text-xs font-bold text-text hover:bg-soft cursor-pointer inline-flex items-center gap-1.5"
          >
            <RefreshCw size={13} className={checking ? 'animate-spin' : ''} />
            {checking ? 'Checking…' : 'Check Status'}
          </button>
          {!isCustomer && (
            <button
              type="button"
              onClick={() => setRenewOpen(true)}
              className="btn-primary py-1.5 px-3.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              {pending ? <CheckCircle2 size={14} /> : <RefreshCw size={14} />}
              {pending ? 'View Renewal Request' : 'Renew Plan'}
            </button>
          )}
        </div>
      </div>

      <RenewPlanModal isOpen={renewOpen} onClose={() => setRenewOpen(false)} />
    </>
  );
}
