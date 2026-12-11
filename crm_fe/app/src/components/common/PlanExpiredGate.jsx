import React, { useState } from 'react';
import { Lock, RefreshCw, LogOut, CheckCircle2, Clock } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAppStore } from '../../stores/appStore';
import { logout } from '../../services/authService';
import RenewPlanModal from './RenewPlanModal';

export default function PlanExpiredGate() {
  const navigate = useNavigate();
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

  const handleLogout = async () => {
    try {
      await logout();
    } catch {
      // ignore
    }
    navigate('/login', { replace: true });
  };

  return (
    <div className="min-h-[75vh] flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-card border border-border rounded-2xl shadow-card p-8 text-center space-y-5">
        <div className="w-14 h-14 mx-auto rounded-2xl bg-rose-500/10 border border-rose-500/20 text-rose-500 flex items-center justify-center">
          <Lock size={28} />
        </div>

        <div>
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider bg-rose-500/10 text-rose-600 dark:text-rose-300 border border-rose-500/20">
            0 Days Remaining
          </span>
          <h1 className="text-xl font-extrabold text-text mt-3">
            Subscription Plan Expired
          </h1>
          <p className="text-sm text-muted mt-2 leading-relaxed">
            Your workspace plan (<strong>{sub.planName || 'Standard'}</strong>) has expired
            {sub.effectiveEnd
              ? ` on ${new Date(sub.effectiveEnd).toLocaleDateString('en-IN', {
                  day: 'numeric',
                  month: 'short',
                  year: 'numeric',
                })}`
              : ''}
            . You cannot work in the system until the SuperAdmin confirms your plan renewal or grants extra time.
          </p>
        </div>

        {pending ? (
          <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-left space-y-1.5">
            <div className="flex items-center gap-2 text-amber-700 dark:text-amber-300 text-xs font-bold">
              <Clock size={14} />
              Renewal Request Sent — Awaiting SuperAdmin Confirmation
            </div>
            <p className="text-xs text-text-secondary">
              Requested <strong>{pending.planName}</strong> ({pending.billingCycle})
              {pending.createdAt
                ? ` on ${new Date(pending.createdAt).toLocaleDateString('en-IN')}`
                : ''}
              .
            </p>
          </div>
        ) : null}

        <div className="flex flex-col gap-2.5 pt-2">
          {!isCustomer && (
            <button
              type="button"
              onClick={() => setRenewOpen(true)}
              className="btn-primary w-full py-2.5 px-4 rounded-xl text-sm font-bold inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              {pending ? <CheckCircle2 size={16} /> : <RefreshCw size={16} />}
              {pending ? 'View Renewal Request' : 'Renew Plan'}
            </button>
          )}

          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={handleRefreshStatus}
              disabled={checking}
              className="py-2 px-3 rounded-xl border border-border bg-soft text-xs font-bold text-text hover:bg-card cursor-pointer inline-flex items-center justify-center gap-1.5"
            >
              <RefreshCw size={13} className={checking ? 'animate-spin' : ''} />
              {checking ? 'Checking…' : 'Check Status'}
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="py-2 px-3 rounded-xl border border-border bg-card text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 cursor-pointer inline-flex items-center justify-center gap-1.5"
            >
              <LogOut size={13} />
              Sign Out
            </button>
          </div>
        </div>
      </div>

      <RenewPlanModal isOpen={renewOpen} onClose={() => setRenewOpen(false)} />
    </div>
  );
}
