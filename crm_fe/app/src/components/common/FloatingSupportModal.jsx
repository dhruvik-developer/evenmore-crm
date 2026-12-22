import React, { useState, useRef, useEffect, useCallback } from 'react';
import { 
  Headphones, 
  X, 
  Send, 
  PhoneCall, 
  Mail, 
  BookOpen, 
  Clock, 
  CheckCircle2, 
  MessageSquare,
  RotateCcw,
  ExternalLink,
  ShieldAlert,
  Inbox
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAppStore } from '../../stores/appStore';
import { formatDisplayDate } from '../../utils/dateUtils';
import { UserGuideModal } from './UserGuideModal';
import { api } from '../../services/api';
import { SEARCH_SHORTCUT } from '../../utils/platform';
import { canOpenPath } from '../../utils/navAccess';

const DEFAULT_HELPDESK_SUPPORT = {
  title: 'Help & Support',
  email: 'support@evenmore.io',
  phone: '+91 800 425 9000',
  hours: 'Mon–Sat, 9 AM – 7 PM IST',
  slaNote: 'Evenmore Cloud SLA',
  description: 'Support team online',
};

export function FloatingSupportModal() {
  const [isOpen, setIsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState('new'); // 'new' | 'tickets'
  const [isGuideOpen, setIsGuideOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [subject, setSubject] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [sent, setSent] = useState(false);
  const [createdTicket, setCreatedTicket] = useState(null);
  const [hasActiveOverlay, setHasActiveOverlay] = useState(false);

  // Tickets state
  const [myTickets, setMyTickets] = useState([]);
  const [loadingTickets, setLoadingTickets] = useState(false);

  // User & permissions
  const currentUser = useAppStore((s) => s.currentUser);
  const permissions = useAppStore((s) => s.permissions) || [];
  const planFeatures = useAppStore((s) => s.planFeatures);
  const canOpenSupportDesk = canOpenPath('/administration/support-tickets', permissions, currentUser, planFeatures);

  // Dynamic Support configuration from System Settings
  const [helpdesk, setHelpdesk] = useState(() => {
    try {
      const stored = localStorage.getItem('evenmore_it_helpdesk');
      if (stored) return { ...DEFAULT_HELPDESK_SUPPORT, ...JSON.parse(stored) };
    } catch (e) {}
    return DEFAULT_HELPDESK_SUPPORT;
  });

  const fetchMyTickets = useCallback(async () => {
    setLoadingTickets(true);
    try {
      const res = await api.get('/support/tickets/?my=true');
      const list = Array.isArray(res) ? res : (res?.results || []);
      setMyTickets(list);
    } catch (e) {
      // Ignore background ticket fetch error
    } finally {
      setLoadingTickets(false);
    }
  }, []);

  useEffect(() => {
    const handleUpdate = () => {
      try {
        const stored = localStorage.getItem('evenmore_it_helpdesk');
        if (stored) {
          setHelpdesk((prev) => ({ ...prev, ...JSON.parse(stored) }));
        }
      } catch (e) {}
    };

    window.addEventListener('helpdesk_settings_updated', handleUpdate);
    window.addEventListener('storage', handleUpdate);

    api.get('/settings/helpdesk/')
      .then((data) => {
        if (data && typeof data === 'object') {
          setHelpdesk((prev) => ({ ...prev, ...data }));
          try {
            localStorage.setItem('evenmore_it_helpdesk', JSON.stringify({ ...DEFAULT_HELPDESK_SUPPORT, ...data }));
          } catch (e) {}
        }
      })
      .catch(() => {});

    return () => {
      window.removeEventListener('helpdesk_settings_updated', handleUpdate);
      window.removeEventListener('storage', handleUpdate);
    };
  }, []);

  useEffect(() => {
    if (isOpen) {
      fetchMyTickets();
    }
  }, [isOpen, fetchMyTickets]);

  const setToast = useAppStore((s) => s.setToast);
  const setCommandPaletteOpen = useAppStore((s) => s.setCommandPaletteOpen);
  const modalRef = useRef(null);

  // Auto-detect when any external drawer, modal, or dialog is active
  useEffect(() => {
    function checkOverlays() {
      const allDialogs = Array.from(
        document.querySelectorAll('[role="dialog"], .modal-backdrop, [aria-modal="true"]')
      );
      // Exclude this support modal itself
      const externalDialogs = allDialogs.filter(
        (el) => !modalRef.current || !modalRef.current.contains(el)
      );
      const isBodyLocked = document.body.style.overflow === 'hidden' || document.body.classList.contains('modal-open');
      const hasOverlay = externalDialogs.length > 0 || isBodyLocked;
      setHasActiveOverlay((prev) => (prev !== hasOverlay ? hasOverlay : prev));
    }

    checkOverlays();

    const observer = new MutationObserver(checkOverlays);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });

    return () => observer.disconnect();
  }, []);

  // Get out of the way while the page scrolls down (so it never sits on a
  // control the user is scrolling towards); come back on scroll up, near
  // the top, or at the end of the page (which has clear space under it).
  const [tucked, setTucked] = useState(false);
  useEffect(() => {
    let lastY = window.scrollY;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const y = window.scrollY;
        if (y < 80) setTucked(false);
        else if (y > lastY + 4) setTucked(true);
        else if (y < lastY - 4) setTucked(false);
        lastY = y;
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll);
    };
  }, []);

  useEffect(() => {
    function handleClickOutside(e) {
      if (modalRef.current && !modalRef.current.contains(e.target)) {
        setIsOpen(false);
      }
    }
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;
    if (!subject.trim()) {
      setFormError('Please enter a subject or issue topic.');
      return;
    }
    if (!message.trim()) {
      setFormError('Please describe your question or issue.');
      return;
    }
    setFormError('');

    setSubmitting(true);
    try {
      const ticket = await api.post('/support/tickets/', {
        subject: subject.trim(),
        message: message.trim(),
        page_url: `${window.location.pathname}${window.location.search}${window.location.hash}`,
        app_version: '1.0.0',
      });
      setCreatedTicket(ticket);
      setSent(true);
      setToast?.(`Ticket #${ticket?.ticket_number || ticket?.id?.slice(0, 8).toUpperCase()} logged successfully.`);
      setSubject('');
      setMessage('');
      fetchMyTickets();
    } catch (err) {
      setToast?.(err?.message || 'Failed to submit support ticket');
    } finally {
      setSubmitting(false);
    }
  };

  const getStatusBadge = (status) => {
    const s = (status || 'Open').toLowerCase();
    if (s === 'open') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">
          <Clock size={10} /> Open
        </span>
      );
    }
    if (s === 'in progress') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-blue-50 text-blue-700 border border-blue-200">
          <RotateCcw size={10} /> In Progress
        </span>
      );
    }
    if (s === 'resolved') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
          <CheckCircle2 size={10} /> Resolved
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
        Closed
      </span>
    );
  };

  // Automatically hide when any modal, drawer, or dialog is open
  if (hasActiveOverlay && !isOpen) {
    return null;
  }

  return (
    <div className="floating-support fixed bottom-3 right-3 z-30 font-sans" ref={modalRef}>
      {/* Floating trigger: a compact docked right-edge tab (label in the tooltip),
          positioned clear of bottom-right pagination and table action columns. */}
      {!isOpen && (
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          className={`floating-support-btn relative flex items-center justify-center w-9 h-9 rounded-full${tucked ? ' translate-x-10 opacity-0 pointer-events-none' : ''} bg-gradient-to-br from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white shadow-lg hover:shadow-xl active:scale-95 transition duration-200 cursor-pointer ring-2 ring-white/40`}
          aria-label="Need help? Contact support"
          tabIndex={tucked ? -1 : undefined}
          title="Need help? Contact support"
        >
          <Headphones size={17} aria-hidden="true" />
          <span className="absolute top-0.5 right-0.5 w-2 h-2 bg-emerald-400 rounded-full ring-2 ring-white" aria-hidden="true" />
        </button>
      )}

      {/* Support Popover Card */}
      {isOpen && (
        <div className="w-[calc(100vw-1.5rem)] max-w-96 sm:w-96 max-h-[calc(100dvh-5rem)] overflow-y-auto overscroll-contain rounded-2xl bg-card border border-border shadow-2xl p-4 animate-in fade-in slide-in-from-bottom-4 duration-200 text-text">
          {/* Header */}
          <div className="flex items-center justify-between pb-2.5 border-b border-border">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-blue-600/10 border border-blue-500/20 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                <Headphones size={18} />
              </div>
              <div>
                <h3 className="text-sm font-bold text-text leading-tight">{helpdesk.title || 'Help & Support'}</h3>
                <p className="text-[11px] text-muted flex items-center gap-1 mt-0.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  {helpdesk.description || 'Support team online'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              className="p-1.5 rounded-lg text-muted hover:text-text hover:bg-soft transition cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>

          {/* Navigation Tabs (Submit Ticket vs My Tickets) */}
          <div className="flex items-center gap-1 p-1 bg-soft rounded-xl my-2.5 text-xs">
            <button
              type="button"
              onClick={() => {
                setActiveTab('new');
                setSent(false);
              }}
              className={`flex-1 py-1.5 rounded-lg font-bold transition text-center cursor-pointer ${
                activeTab === 'new'
                  ? 'bg-card text-primary shadow-xs'
                  : 'text-muted hover:text-text'
              }`}
            >
              Contact Desk
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('tickets');
                fetchMyTickets();
              }}
              className={`flex-1 py-1.5 rounded-lg font-bold transition flex items-center justify-center gap-1 cursor-pointer ${
                activeTab === 'tickets'
                  ? 'bg-card text-primary shadow-xs'
                  : 'text-muted hover:text-text'
              }`}
            >
              <span>My Tickets</span>
              {myTickets.length > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[11px] bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300 font-bold">
                  {myTickets.length}
                </span>
              )}
            </button>
          </div>

          {activeTab === 'new' ? (
            <>
              {/* Contact Direct Channels */}
              <div className="grid grid-cols-2 gap-2 mb-3">
                <a
                  href={`tel:${String(helpdesk.phone || '+91 800 425 9000').replace(/\s+/g, '')}`}
                  className="p-2.5 rounded-xl border border-border bg-soft hover:border-primary/50 transition text-left group"
                >
                  <PhoneCall size={14} className="text-blue-500 mb-1 group-hover:scale-110 transition-transform" />
                  <p className="text-[11px] text-muted">Phone Direct</p>
                  <p className="text-xs font-bold text-text truncate">{helpdesk.phone || '+91 800 425 9000'}</p>
                </a>
                <a
                  href={`mailto:${helpdesk.email || 'support@evenmore.io'}`}
                  className="p-2.5 rounded-xl border border-border bg-soft hover:border-primary/50 transition text-left group"
                >
                  <Mail size={14} className="text-indigo-500 mb-1 group-hover:scale-110 transition-transform" />
                  <p className="text-[11px] text-muted">Email Desk</p>
                  <p className="text-xs font-bold text-text truncate">{helpdesk.email || 'support@evenmore.io'}</p>
                </a>
              </div>

              {/* Quick Shortcuts */}
              <div className="flex items-center gap-2 mb-3">
                <button
                  type="button"
                  onClick={() => {
                    setIsOpen(false);
                    setCommandPaletteOpen(true);
                  }}
                  className="flex-1 py-1.5 px-2 rounded-lg border border-border bg-card hover:bg-soft text-[11px] font-semibold text-text-secondary transition flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <MessageSquare size={13} className="text-blue-500" />
                  <span>Search ({SEARCH_SHORTCUT})</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsOpen(false);
                    setIsGuideOpen(true);
                  }}
                  className="flex-1 py-1.5 px-2 rounded-xl border border-border bg-card hover:bg-soft text-[11px] font-semibold text-text-secondary transition flex items-center justify-center gap-1.5 text-center cursor-pointer"
                >
                  <BookOpen size={13} className="text-emerald-500" />
                  <span>User Guides</span>
                </button>
              </div>

              {/* Quick Ticket Form / Success View */}
              {sent ? (
                <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-center space-y-2 my-2">
                  <CheckCircle2 size={26} className="text-emerald-500 mx-auto" />
                  <p className="text-xs font-bold text-emerald-600 dark:text-emerald-400">
                    Ticket Logged Successfully!
                  </p>
                  <p className="text-[11px] text-muted">
                    Ticket <span className="font-mono font-bold text-text">#{createdTicket?.ticket_number || createdTicket?.id?.slice(0, 8).toUpperCase()}</span> has been recorded.{' '}
                    {helpdesk.title || 'Our support team'}
                    {helpdesk.email ? ` (${helpdesk.email})` : ''} has been notified.
                  </p>
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setSent(false);
                        setActiveTab('tickets');
                      }}
                      className="flex-1 py-1.5 px-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition cursor-pointer"
                    >
                      View in My Tickets
                    </button>
                    <button
                      type="button"
                      onClick={() => setSent(false)}
                      className="py-1.5 px-2 rounded-lg border border-border bg-card hover:bg-soft text-text text-xs font-medium transition cursor-pointer"
                    >
                      New Request
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleSubmit} noValidate className="space-y-2">
                  <div>
                    <input
                      type="text"
                      placeholder="Subject / Issue topic..."
                      value={subject}
                      onChange={(e) => { setSubject(e.target.value); if (formError) setFormError(''); }}
                      disabled={submitting}
                      className="w-full text-xs px-3 py-2 rounded-xl border border-border bg-soft text-text placeholder:text-muted focus:outline-none focus:border-primary focus:bg-card transition disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <textarea
                      rows={2}
                      placeholder="Describe your question or difficulty..."
                      value={message}
                      onChange={(e) => { setMessage(e.target.value); if (formError) setFormError(''); }}
                      disabled={submitting}
                      className="w-full text-xs px-3 py-2 rounded-xl border border-border bg-soft text-text placeholder:text-muted focus:outline-none focus:border-primary focus:bg-card transition resize-none disabled:opacity-50"
                    />
                  </div>
                  {formError && (
                    <p className="text-[11px] font-medium text-rose-600 px-1" role="alert">{formError}</p>
                  )}
                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full py-2 px-3 rounded-xl bg-primary hover:bg-primary-hover text-white text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer shadow-xs disabled:opacity-50"
                  >
                    {submitting ? (
                      <>
                        <RotateCcw size={13} className="animate-spin" />
                        <span>Submitting Ticket...</span>
                      </>
                    ) : (
                      <>
                        <Send size={13} />
                        <span>Submit Ticket</span>
                      </>
                    )}
                  </button>
                </form>
              )}
            </>
          ) : (
            /* My Tickets List */
            <div className="space-y-2.5 my-2">
              <div className="flex items-center justify-between text-xs text-muted pb-1">
                <span className="font-semibold text-text">Your Submitted Tickets</span>
                <button
                  type="button"
                  onClick={fetchMyTickets}
                  disabled={loadingTickets}
                  className="flex items-center gap-1 hover:text-text cursor-pointer transition disabled:opacity-50"
                >
                  <RotateCcw size={11} className={loadingTickets ? 'animate-spin' : ''} />
                  <span>Refresh</span>
                </button>
              </div>

              {loadingTickets ? (
                <div className="p-6 text-center text-muted text-xs">
                  <RotateCcw size={18} className="animate-spin mx-auto text-primary mb-2" />
                  <p>Loading your tickets...</p>
                </div>
              ) : myTickets.length === 0 ? (
                <div className="p-6 text-center text-muted space-y-1 bg-soft rounded-xl border border-border">
                  <Inbox size={24} className="mx-auto text-muted" />
                  <p className="text-xs font-bold text-text">No tickets filed yet</p>
                  <p className="text-[11px]">Need assistance? Switch to Contact Desk to submit a ticket.</p>
                </div>
              ) : (
                <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                  {myTickets.map((t) => (
                    <div
                      key={t.id}
                      className="p-2.5 rounded-xl border border-border bg-soft space-y-1.5 text-xs text-text"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-bold text-primary text-[11px]">
                          {t.ticket_number || `#SPT-${t.id.slice(0, 8).toUpperCase()}`}
                        </span>
                        {getStatusBadge(t.status)}
                      </div>
                      <p className="font-semibold text-text text-xs leading-snug line-clamp-1">{t.subject}</p>
                      <p className="text-[11px] text-muted line-clamp-2">{t.message}</p>
                      {t.resolution && (
                        <div className="p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-[11px] text-emerald-700 dark:text-emerald-400">
                          <span className="font-bold">Resolution: </span>
                          <span>{t.resolution}</span>
                        </div>
                      )}
                      <div className="flex items-center justify-between text-[11px] text-muted pt-0.5">
                        <span>
                          {t.created_at ? formatDisplayDate(t.created_at, 'Recent') : 'Recent'}
                        </span>
                        {t.status === 'Resolved' && (
                          <span className="text-emerald-600 font-semibold flex items-center gap-0.5">
                            <CheckCircle2 size={10} /> Completed
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Operating Schedule & Admin Link */}
          <div className="pt-2.5 mt-2.5 border-t border-border flex items-center justify-between text-[11px] text-muted">
            <span className="flex items-center gap-1">
              <Clock size={11} /> {helpdesk.hours || 'Mon–Sat, 9 AM – 7 PM IST'}
            </span>
            {canOpenSupportDesk ? (
              <Link
                to="/administration/support-tickets"
                onClick={() => setIsOpen(false)}
                className="font-bold text-primary hover:underline flex items-center gap-0.5"
              >
                <span>Admin Desk</span>
                <ExternalLink size={10} />
              </Link>
            ) : (
              <span className="font-semibold text-primary">{helpdesk.slaNote || 'Evenmore Cloud SLA'}</span>
            )}
          </div>
        </div>
      )}

      {/* Interactive Global User Guide Modal */}
      <UserGuideModal
        isOpen={isGuideOpen}
        onClose={() => setIsGuideOpen(false)}
      />
    </div>
  );
}
