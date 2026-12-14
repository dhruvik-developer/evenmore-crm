import React from 'react';
import {
  AlertTriangle,
  Bell,
  User,
  ArrowUpRight,
  Package,
  Layers,
  FileText,
  Clock,
} from 'lucide-react';

export function NotificationCard({ notification, onOpen, onMarkRead }) {
  const n = notification;
  const isAlertCard = n.isAlert || n.iconType === 'warning';

  const handleClick = (e) => {
    // If clicked on open button, onOpen is handled there
    if (e.target.closest('button')) return;
    if (onOpen) onOpen(n);
  };

  const renderIcon = () => {
    if (isAlertCard) {
      return <AlertTriangle size={19} strokeWidth={2.2} className="text-amber-500" />;
    }
    if (n.iconType === 'user' || n.module === 'hr') {
      return <User size={18} strokeWidth={2} className="text-slate-600 dark:text-slate-300" />;
    }
    if (n.module === 'inventory' || n.module === 'purchase') {
      return <Package size={18} strokeWidth={2} className="text-slate-600 dark:text-slate-300" />;
    }
    return <Bell size={18} strokeWidth={2} className="text-slate-600 dark:text-slate-300" />;
  };

  return (
    <div
      onClick={handleClick}
      className={`relative group rounded-2xl transition-all cursor-pointer ${
        isAlertCard
          ? 'border border-blue-200/90 dark:border-border/80 bg-white dark:bg-card p-3.5 pl-4 shadow-2xs hover:shadow-xs'
          : 'border border-transparent hover:border-slate-200/60 dark:hover:border-border/60 hover:bg-slate-50/70 dark:hover:bg-soft/40 p-3 rounded-2xl'
      }`}
    >
      {/* Yellow vertical accent indicator for Alert/Warning cards */}
      {isAlertCard && (
        <div
          className="absolute left-1.5 top-3.5 bottom-3.5 w-1 bg-amber-400 rounded-full"
          aria-hidden="true"
        />
      )}

      <div className="flex items-start gap-3">
        {/* Left Circular Icon with Unread Badge */}
        <div className="relative shrink-0 mt-0.5">
          <div
            className={`w-10 h-10 rounded-full flex items-center justify-center transition-colors ${
              isAlertCard
                ? 'bg-amber-50/90 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-700/50'
                : 'bg-slate-100 dark:bg-soft border border-slate-200/60 dark:border-border'
            }`}
          >
            {renderIcon()}
          </div>
          {n.unread && (
            <span
              className="absolute -top-0.5 -right-0.5 w-3 h-3 rounded-full bg-blue-600 ring-2 ring-white dark:ring-card"
              title="Unread"
              aria-label="Unread notification"
            />
          )}
        </div>

        {/* Content Column */}
        <div className="min-w-0 flex-1">
          {/* Header Row: Title & Right-side Live or Date tag */}
          <div className="flex items-start justify-between gap-2">
            <h4 className="text-[13px] font-bold text-slate-800 dark:text-slate-100 leading-snug">
              {String(n.title || '').replace(/\s*#[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '')}
            </h4>
            {n.isLive ? (
              <span className="shrink-0 flex items-center gap-1 text-[12px] font-semibold text-blue-600 dark:text-blue-400">
                <span className="w-1.5 h-1.5 rounded-full bg-blue-600 inline-block animate-pulse" />
                <span>Live</span>
              </span>
            ) : (
              <span className="shrink-0 text-xs font-normal text-slate-400 dark:text-slate-500 whitespace-nowrap">
                {n.dateDisplay}
              </span>
            )}
          </div>

          {/* Description */}
          {n.desc && (
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
              {String(n.desc).replace(/\s*#[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '')}
            </p>
          )}

          {/* Tags Row */}
          {n.tags && n.tags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 mt-2">
              {n.tags.map((tag, idx) => {
                const isWarningTag = tag.toLowerCase() === 'warning';
                return (
                  <span
                    key={idx}
                    className={`px-2 py-0.5 rounded-lg text-[11px] font-medium border ${
                      isWarningTag
                        ? 'border-amber-200 dark:border-amber-800/40 bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-400'
                        : 'border-slate-200 dark:border-border bg-slate-50 dark:bg-soft text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {tag}
                  </span>
                );
              })}
            </div>
          )}

          {/* Bottom Action Link (Open ↗) */}
          {isAlertCard && (
            <div className="mt-2.5">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (onOpen) onOpen(n);
                }}
                className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:text-blue-600 dark:hover:text-blue-400 transition cursor-pointer"
              >
                <span>{n.actionText || 'Open'}</span>
                <ArrowUpRight size={13} className="text-slate-600 dark:text-slate-300 group-hover:text-blue-600 transition" />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
