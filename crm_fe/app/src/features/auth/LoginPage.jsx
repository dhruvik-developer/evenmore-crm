import React, { useState, useEffect } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import {
  Infinity as InfinityIcon,
  Mail,
  Lock,
  Eye,
  EyeOff,
  ArrowRight,
  ShieldCheck,
  Sun,
  Moon,
  CheckCircle2,
  AlertCircle,
  KeyRound,
  Users,
  Briefcase,
  Target,
  ListChecks,
  MessagesSquare,
  HelpCircle,
  Check,
  Sparkles,
  X,
} from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { login as loginRequest } from '../../services/authService';
import { canUseDashboard, canOpenPath } from '../../utils/navAccess';
import { describeError } from '../../services/resourceSync';
import { useRateLimitCountdown } from '../../hooks/useRateLimitCountdown';
import { getStoredToken } from '../../utils/authUtils';
import { api } from '../../services/api';
import ForgotPasswordModal from './ForgotPasswordModal';
import { CompanyAvatar, readCachedCompanyProfile } from '../../components/common/CompanyBrand';

/**
 * One request per page load for the sign-in screen's public lookups.
 *
 * React StrictMode mounts the page twice in development, and a redirect to
 * /login can mount it again; each mount used to start its own request and the
 * abandoned ones showed up as cancelled (status 0) fetches (BUG-020/021).
 * Every mount now shares the same promise; a failed lookup is forgotten so
 * the next visit asks again.
 */
const publicLookups = new Map();
function loadOnce(key, load) {
  if (!publicLookups.has(key)) {
    const pending = load().catch((err) => {
      publicLookups.delete(key);
      throw err;
    });
    publicLookups.set(key, pending);
  }
  return publicLookups.get(key);
}

export default function LoginPage() {
  // Client company last signed in to on this device (if any).
  const [lastWorkspace] = useState(() => {
    const p = readCachedCompanyProfile();
    const name = (p?.tradeName || p?.name || p?.legalName || '').trim();
    return name ? { name, logo: p?.logo || '' } : null;
  });
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  // Only an in-app path may be a post-login destination (no `//host`, no
  // `https://`), and never the sign-in page itself.
  const rawReturnTo = searchParams.get('returnTo');
  const returnToParam =
    rawReturnTo && rawReturnTo.startsWith('/') && !rawReturnTo.startsWith('//') &&
    !rawReturnTo.startsWith('/\\') && !rawReturnTo.startsWith('/login')
      ? rawReturnTo
      : null;

  const theme = useAppStore((s) => s.theme) || 'light';
  const setTheme = useAppStore((s) => s.setTheme);
  const currentUser = useAppStore((s) => s.currentUser);
  const setCurrentUser = useAppStore((s) => s.setCurrentUser);
  const setPermissions = useAppStore((s) => s.setPermissions);
  const setPlanFeatures = useAppStore((s) => s.setPlanFeatures);
  const showToast = useAppStore((s) => s.showToast);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);

  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const {
    remainingSeconds: retryRemaining,
    rateLimitMessage,
    startCountdown,
    clearCountdown,
  } = useRateLimitCountdown();
  const displayedError = rateLimitMessage || error;

  // Modals
  const [isForgotModalOpen, setIsForgotModalOpen] = useState(false);
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const [legalDoc, setLegalDoc] = useState(null);

  useEffect(() => {
    if (!isHelpOpen && !legalDoc) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (legalDoc) setLegalDoc(null);
        if (isHelpOpen) setIsHelpOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isHelpOpen, legalDoc]);

  // Dynamic IT Helpdesk support info configured from System Settings
  const DEFAULT_HELPDESK = {
    title: 'Help & Support',
    email: 'support@evenmore.io',
    phone: '+91 800 425 9000',
    hours: 'Mon–Sat, 9 AM – 7 PM IST',
    slaNote: 'Evenmore Cloud SLA',
    description: 'Support team online',
  };

  const [helpdeskInfo, setHelpdeskInfo] = useState(() => {
    try {
      const stored = localStorage.getItem('evenmore_it_helpdesk');
      if (stored) {
        return { ...DEFAULT_HELPDESK, ...JSON.parse(stored) };
      }
    } catch (e) {}
    return DEFAULT_HELPDESK;
  });

  useEffect(() => {
    let cancelled = false;
    const syncFromStorage = () => {
      try {
        const stored = localStorage.getItem('evenmore_it_helpdesk');
        if (stored) {
          setHelpdeskInfo((prev) => ({ ...prev, ...DEFAULT_HELPDESK, ...JSON.parse(stored) }));
        }
      } catch (e) {}
    };
    window.addEventListener('helpdesk_settings_updated', syncFromStorage);
    window.addEventListener('storage', syncFromStorage);

    // `/login?tenant=<slug>` shows that workspace's own helpdesk. Without it,
    // keep the helpdesk saved from Settings on this device; only ask the
    // server when nothing is cached (single-tenant installs return their own
    // contacts, multi-tenant installs return defaults). Never overwrite a
    // saved workspace's settings with the server's generic defaults.
    const tenant = new URLSearchParams(window.location.search).get('tenant');
    let hasCached = false;
    try {
      hasCached = Boolean(localStorage.getItem('evenmore_it_helpdesk'));
    } catch (e) {}

    if (tenant || !hasCached) {
      loadOnce(`helpdesk:${tenant || ''}`, () =>
        api.get('/public/helpdesk/', tenant ? { query: { tenant } } : undefined)
      )
        .then((data) => {
          if (!cancelled && data && typeof data === 'object') {
            setHelpdeskInfo((prev) => {
              const updated = { ...prev, ...data };
              if (!tenant) {
                try {
                  localStorage.setItem('evenmore_it_helpdesk', JSON.stringify(updated));
                } catch (e) {}
              }
              return updated;
            });
          }
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
      window.removeEventListener('helpdesk_settings_updated', syncFromStorage);
      window.removeEventListener('storage', syncFromStorage);
    };
  }, []);

  // If already authenticated with a valid token, auto-forward to appropriate landing page
  useEffect(() => {
    const existingToken = getStoredToken();
    if (existingToken) {
      const isCustomer = Boolean(
        currentUser?.isCustomer ||
        currentUser?.role?.code === 'CU' ||
        String(currentUser?.role?.name || currentUser?.role || '').toLowerCase() === 'customer'
      );
      const permissions = useAppStore.getState().permissions || [];
      const userCanUseDashboard = canUseDashboard(currentUser, permissions);
      const defaultDest = isCustomer
        ? '/customer/projects'
        : userCanUseDashboard
        ? '/dashboard'
        : '/employee/portal';
      // A remembered page this role cannot open falls back to the role's home.
      const dest = returnToParam && canOpenPath(returnToParam, permissions, currentUser) ? returnToParam : defaultDest;
      navigate(dest, { replace: true });
    }
  }, [navigate, returnToParam, currentUser]);

  // The tab title is set per page inside the app shell; the sign-in page is
  // outside it, so without this it kept the last page's title (e.g. an
  // access-denied screen) after sign-out.
  useEffect(() => {
    document.title = 'Sign in | Evenmore CRM';
  }, []);

  // Open forgot password modal if navigated with ?action=forgot-password or ?action=reset-password
  useEffect(() => {
    const action = searchParams.get('action');
    if (action === 'forgot-password' || action === 'reset-password') {
      // An account-activation email links here with the address filled in.
      const linkedEmail = searchParams.get('email');
      if (linkedEmail) setEmail(linkedEmail);
      setIsForgotModalOpen(true);
    }
  }, [searchParams]);

  const [tenantSlug, setTenantSlug] = useState(
    () => new URLSearchParams(window.location.search).get('tenant') || ''
  );
  const [showTenantInput, setShowTenantInput] = useState(
    () => Boolean(new URLSearchParams(window.location.search).get('tenant'))
  );
  // Test-account picker: only when this build opts in (VITE_TEST_LOGIN_PICKER=true)
  // and the server has it on too (development, see TEST_LOGIN_PICKER) with a
  // test tenant. Without the flag the call is never made, so a server with the
  // picker off logs no 404; a 404 still just hides it.
  const [testTenants, setTestTenants] = useState([]);
  const [testAccount, setTestAccount] = useState('');
  useEffect(() => {
    if (import.meta.env.VITE_TEST_LOGIN_PICKER !== 'true') return undefined;
    let cancelled = false;
    loadOnce('test-accounts', () => api.get('/auth/test-accounts/'))
      .then((body) => { if (!cancelled) setTestTenants(body?.tenants || []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const testAccounts = testTenants.flatMap((t) =>
    t.accounts.map((a) => ({ ...a, password: t.password, tenantName: t.name }))
  );

  const handleLoginSubmit = (e) => {
    e?.preventDefault();
    signIn(email, password);
  };

  /** Sign in as a picked test account — fills the form and signs straight in. */
  const signInAsTestAccount = () => {
    const account = testAccounts.find((a) => a.email === testAccount);
    if (!account) return;
    setEmail(account.email);
    setPassword(account.password || '');
    signIn(account.email, account.password || '');
  };

  const signIn = async (emailValue, passwordValue) => {
    if (!String(emailValue || '').trim()) {
      setError('Please enter your email address.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(emailValue).trim())) {
      setError('Please enter a valid email address.');
      return;
    }
    if (!passwordValue) {
      setError('Please enter your password.');
      return;
    }

    setIsLoading(true);
    setError('');
    clearCountdown();

    try {
      // The server owns the session. There is no local persona to fall back on:
      // if this throws, the user is not signed in and the form says why.
      const { user, permissions, tenant } = await loginRequest({
        email: emailValue,
        password: passwordValue,
        remember: rememberMe,
        ...(tenantSlug.trim() ? { tenant: tenantSlug.trim() } : {}),
      });

      setCurrentUser(user);
      setPermissions(permissions);
      setPlanFeatures(tenant?.features || null);

      showToast?.(`Signed in successfully as ${user?.name || emailValue}`);
      const isCustomer = Boolean(
        user?.isCustomer ||
        user?.role?.code === 'CU' ||
        String(user?.role?.name || user?.role || '').toLowerCase() === 'customer'
      );
      const userCanUseDashboard = canUseDashboard(user, permissions);
      const defaultDest = user?.isSuperuser
        ? '/superadmin/dashboard'
        : isCustomer
        ? '/customer/projects'
        : userCanUseDashboard
        ? '/crm'
        : '/staff';
      const destination =
        returnToParam && canOpenPath(returnToParam, permissions, user, tenant?.features || null)
          ? returnToParam
          : defaultDest;
      navigate(destination, { replace: true });
    } catch (err) {
      if (err?.status === 429 && err?.retryAfter > 0) {
        startCountdown(err.retryAfter);
        setError('');
      } else {
        setError(describeError(err));
      }
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen w-full bg-[var(--page)] text-[var(--text)] flex flex-col justify-between selection:bg-blue-500/20 selection:text-blue-600 relative overflow-x-hidden font-sans">
      {/* Top Navbar Strip */}
      <header className="relative z-10 w-full px-4 sm:px-6 py-3 sm:py-4 flex items-center justify-between border-b border-[var(--border)]/50 bg-[var(--card)]">
        <div className="flex items-center gap-3">
          <img
            src="/evenmore-mark.png"
            alt="Evenmore Infotech"
            className="h-7 sm:h-8 w-auto object-contain dark:hidden"
          />
          <img
            src="/evenmore-logo-white.png"
            alt="Evenmore Infotech"
            className="h-7 sm:h-8 w-auto object-contain hidden dark:block"
          />
          <div className="flex flex-col">
            <span className="text-xs font-black tracking-wider uppercase text-[var(--text)]">
              Evenmore Infotech
            </span>
            <span className="text-[11px] font-medium tracking-widest text-[var(--muted)]">
              Standalone CRM Platform
            </span>
          </div>
        </div>

        {/* Top Right Controls: Theme Toggle & Status */}
        <div className="flex items-center gap-2 sm:gap-3">
          <button
            type="button"
            onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
            className="w-8 h-8 rounded-xl border border-[var(--border)] bg-[var(--soft)] hover:bg-[var(--card-hover)] text-[var(--text)] flex items-center justify-center transition cursor-pointer"
            aria-label={theme === 'light' ? 'Switch to Dark Mode' : 'Switch to Light Mode'}
            title={theme === 'light' ? 'Switch to Dark Mode' : 'Switch to Light Mode'}
          >
            {theme === 'light' ? <Moon size={15} /> : <Sun size={15} className="text-amber-400" />}
          </button>
          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--soft)] border border-[var(--border)] text-[11px] sm:text-[11px] font-medium text-[var(--muted)]">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
            <span className="hidden xs:inline sm:inline">Systems Normal</span>
            <span className="inline xs:hidden sm:hidden">Online</span>
          </div>
        </div>
      </header>

      {/* Main Content Area: Split View on Large Screens */}
      <main className="relative z-10 flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-10 py-6 sm:py-8 lg:py-12 flex items-center justify-center">
        <div className="w-full grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-8 lg:gap-12 items-center">
          
          {/* Left Hero Column (Showcase on Desktop) */}
          <div className="hidden lg:flex lg:col-span-6 flex-col justify-center space-y-6 pr-4">
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-blue-500/10 border border-blue-500/20 text-blue-600 dark:text-blue-400 text-xs font-semibold w-fit">
              <Sparkles size={14} />
              <span>Standalone CRM Platform</span>
            </div>

            <div>
              <h1 className="text-3xl sm:text-4xl xl:text-5xl font-extrabold tracking-tight text-[var(--text)] leading-tight">
                Turn Every Lead Into Lasting Relationships.
              </h1>
              <p className="mt-3 text-sm sm:text-base text-[var(--muted)] leading-relaxed max-w-xl">
                Experience unified intelligence across lead pipelines, calling pools, deals & contracts, live customer chat, and real-time sales analytics.
              </p>
            </div>

            {/* Feature Highlights Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-2">
              <div className="p-3.5 rounded-2xl bg-[var(--card)] border border-[var(--border)] shadow-xs transition hover:border-blue-500/40">
                <div className="w-8 h-8 rounded-lg bg-blue-500/10 text-blue-600 flex items-center justify-center mb-2.5">
                  <Target size={16} />
                </div>
                <h2 className="text-xs font-bold text-[var(--text)]">Leads & Deal Pipeline</h2>
                <p className="text-[11px] text-[var(--muted)] mt-1">
                  Lead capture forms, stage-gate tracking, deal conversions, and contract management.
                </p>
              </div>

              <div className="p-3.5 rounded-2xl bg-[var(--card)] border border-[var(--border)] shadow-xs transition hover:border-emerald-500/40">
                <div className="w-8 h-8 rounded-lg bg-emerald-500/10 text-emerald-600 flex items-center justify-center mb-2.5">
                  <ListChecks size={16} />
                </div>
                <h2 className="text-xs font-bold text-[var(--text)]">Tasks & Calling Pools</h2>
                <p className="text-[11px] text-[var(--muted)] mt-1">
                  Task allocations, calling pool workflows, follow-up calendars, and calling reports.
                </p>
              </div>

              <div className="p-3.5 rounded-2xl bg-[var(--card)] border border-[var(--border)] shadow-xs transition hover:border-purple-500/40">
                <div className="w-8 h-8 rounded-lg bg-purple-500/10 text-purple-600 flex items-center justify-center mb-2.5">
                  <MessagesSquare size={16} />
                </div>
                <h2 className="text-xs font-bold text-[var(--text)]">Chat, Parties & Catalog</h2>
                <p className="text-[11px] text-[var(--muted)] mt-1">
                  Live team & client chat, greeting templates, party directories, and product inventory.
                </p>
              </div>

              <div className="p-3.5 rounded-2xl bg-[var(--card)] border border-[var(--border)] shadow-xs transition hover:border-amber-500/40">
                <div className="w-8 h-8 rounded-lg bg-amber-500/10 text-amber-600 flex items-center justify-center mb-2.5">
                  <ShieldCheck size={16} />
                </div>
                <h2 className="text-xs font-bold text-[var(--text)]">Role Security & Analytics</h2>
                <p className="text-[11px] text-[var(--muted)] mt-1">
                  Role-based access policies, JWT sessions, user tracking, and CRM performance reports.
                </p>
              </div>
            </div>

            {/* Platform Guarantee strip */}
            <div className="flex items-center gap-6 pt-3 border-t border-[var(--border)] text-xs text-[var(--muted)]">
              <div className="flex items-center gap-1.5">
                <CheckCircle2 size={14} className="text-emerald-500" />
                <span>99.99% Cloud Uptime</span>
              </div>
              <div className="flex items-center gap-1.5">
                <CheckCircle2 size={14} className="text-emerald-500" />
                <span>256-Bit TLS Security</span>
              </div>
              <div className="flex items-center gap-1.5">
                <CheckCircle2 size={14} className="text-emerald-500" />
                <span>ISO 27001 Certified</span>
              </div>
            </div>
          </div>

          {/* Right Column: Interactive Login Container */}
          <div className="w-full lg:col-span-6 flex flex-col items-center justify-center">
            
            {/* Mobile / Tablet Compact Tagline */}
            <div className="lg:hidden text-center mb-3">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-500/10 border border-blue-500/20 text-blue-600 dark:text-blue-400 text-xs font-semibold">
                <Sparkles size={12} />
                <span>Standalone CRM Platform</span>
              </span>
            </div>

            <div className="w-full max-w-md bg-[var(--card)] border border-[var(--border)] rounded-2xl sm:rounded-3xl p-5 sm:p-8 shadow-xl shadow-slate-900/5 relative">
              
              {/* Card Header */}
              <div className="text-center mb-5 sm:mb-6">
                <img
                  src="/evenmore-mark.png"
                  alt="Evenmore CRM"
                  className="h-9 sm:h-10 w-auto object-contain mx-auto mb-2.5 sm:mb-3"
                />
                <h2 className="text-lg sm:text-2xl font-black text-[var(--text)] tracking-tight">
                  Welcome to Evenmore CRM
                </h2>
                <p className="text-xs sm:text-sm text-[var(--muted)] mt-1">
                  Sign in to access your CRM workspace
                </p>
                {lastWorkspace && (
                  // The client company last used on this device (cached
                  // Company Profile) — Evenmore stays the app brand above.
                  <div className="mt-3 inline-flex items-center gap-2 max-w-full rounded-xl border border-[var(--border)] bg-[var(--soft)] pl-1 pr-3 py-1">
                    <CompanyAvatar name={lastWorkspace.name} logo={lastWorkspace.logo} size={26} />
                    <span className="text-xs text-[var(--muted)] whitespace-nowrap">Workspace</span>
                    <span className="text-[13px] font-semibold text-[var(--text)] truncate">{lastWorkspace.name}</span>
                  </div>
                )}
              </div>

              {/* Error Alert */}
              {displayedError && (
                <div className="mb-4 p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-xs flex items-start gap-2.5 animate-in fade-in duration-200">
                  <AlertCircle size={16} className="shrink-0 mt-0.5" />
                  <div className="flex-1 text-[12px] leading-relaxed tabular-nums">{displayedError}</div>
                </div>
              )}

              {/* Login Form */}
              <form onSubmit={handleLoginSubmit} noValidate className="space-y-3.5 sm:space-y-4">
                {/* Email Address */}
                <div>
                  <label className="block text-xs font-semibold text-[var(--text)] mb-1.5">
                    Email Address or Username
                  </label>
                  <div className="relative flex items-center">
                    <Mail size={16} className="absolute left-3.5 text-[var(--muted)] pointer-events-none" />
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="name@company.com"
                      className="w-full bg-[var(--soft)] border border-[var(--border)] rounded-xl py-2.5 pl-10 pr-3.5 text-xs sm:text-sm text-[var(--text)] placeholder:text-[var(--muted)] focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 transition"
                    />
                  </div>
                </div>

                {/* Password */}
                <div>
                  <div className="flex items-center justify-between mb-1.5 flex-wrap gap-1">
                    <label className="block text-xs font-semibold text-[var(--text)]">
                      Password
                    </label>
                    <button
                      type="button"
                      onClick={() => setIsForgotModalOpen(true)}
                      className="text-[11px] sm:text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      Forgot password?
                    </button>
                  </div>
                  <div className="relative flex items-center">
                    <Lock size={16} className="absolute left-3.5 text-[var(--muted)] pointer-events-none" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••••••"
                      className="w-full bg-[var(--soft)] border border-[var(--border)] rounded-xl py-2.5 pl-10 pr-10 text-xs sm:text-sm text-[var(--text)] placeholder:text-[var(--muted)] focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 transition"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-3 text-[var(--muted)] hover:text-[var(--text)] p-1 rounded cursor-pointer"
                      title={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                </div>

                {/* Remember Me Checkbox + Optional Company Slug */}
                <div className="space-y-2 pt-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-2 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={rememberMe}
                        onChange={(e) => setRememberMe(e.target.checked)}
                        className="w-4 h-4 rounded border-[var(--border)] text-blue-600 focus:ring-blue-500/30 accent-blue-600 cursor-pointer"
                      />
                      <span className="text-[12px] sm:text-xs text-[var(--muted)]">Keep me signed in on this device</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => setShowTenantInput((v) => !v)}
                      className="text-[11px] font-medium text-blue-600 hover:text-blue-700 cursor-pointer"
                    >
                      {showTenantInput ? 'Hide company' : 'Company slug'}
                    </button>
                  </div>
                  {showTenantInput && (
                    <input
                      type="text"
                      value={tenantSlug}
                      onChange={(e) => setTenantSlug(e.target.value)}
                      placeholder="Company slug (only needed if email is in multiple companies)"
                      className="w-full bg-[var(--soft)] border border-[var(--border)] rounded-xl py-2 px-3 text-xs text-[var(--text)] placeholder:text-[var(--muted)] focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 transition"
                    />
                  )}
                </div>

                {/* Submit Sign In Button */}
                <button
                  type="submit"
                  disabled={isLoading || retryRemaining > 0}
                  className="w-full min-h-[42px] py-2.5 sm:py-3 px-4 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white font-semibold text-xs sm:text-sm shadow-md shadow-blue-500/25 flex items-center justify-center gap-2 transition-all active:scale-[0.99] cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed mt-2"
                >
                  {isLoading ? (
                    <>
                      <div className="w-4 h-4 rounded-full border-2 border-white/30 border-t-white animate-spin" />
                      <span>Authenticating Workspace...</span>
                    </>
                  ) : (
                    <>
                      <span>Sign In to Workspace</span>
                      <ArrowRight size={15} />
                    </>
                  )}
                </button>
              </form>

              {/* Test-account picker (development only; the server decides) */}
              {testAccounts.length > 0 && (
                <div className="mt-4 rounded-xl border border-dashed border-amber-400/70 bg-amber-50/60 dark:bg-amber-500/10 p-3">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="text-[11px] font-bold uppercase tracking-wide text-amber-800 dark:text-amber-300">
                      Test accounts
                    </span>
                    <span className="text-[11px] text-amber-700/80 dark:text-amber-300/80 truncate">
                      {testTenants.map((t) => t.name).join(', ')} · dev
                    </span>
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <select
                      value={testAccount}
                      onChange={(e) => setTestAccount(e.target.value)}
                      className="w-full sm:flex-1 min-w-0 text-xs rounded-lg border border-amber-300 bg-white dark:bg-[var(--card)] px-2.5 py-2 text-[var(--text)] truncate"
                      aria-label="Choose a test account"
                    >
                      <option value="">Choose who to sign in as…</option>
                      {testTenants.map((t) => (
                        <optgroup key={t.slug} label={t.name}>
                          {t.accounts.map((a) => (
                            <option key={a.email} value={a.email}>
                              {a.role || 'No role'} — {a.name}{a.designation ? ` (${a.designation})` : ''}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={signInAsTestAccount}
                      disabled={!testAccount || isLoading}
                      className="w-full sm:w-auto shrink-0 px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer text-center"
                    >
                      Sign in
                    </button>
                  </div>
                  {testAccount && (
                    <p className="mt-1.5 text-[11px] text-amber-800/80 dark:text-amber-300/80 font-mono truncate">{testAccount}</p>
                  )}
                </div>
              )}

              {/* Bottom Support Link */}
              <div className="mt-5 pt-4 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--muted)]">
                <span>Need access assistance?</span>
                <button
                  type="button"
                  onClick={() => setIsHelpOpen(true)}
                  className="text-blue-600 dark:text-blue-400 font-semibold hover:underline flex items-center gap-1 cursor-pointer"
                >
                  <HelpCircle size={12} />
                  <span>IT Helpdesk</span>
                </button>
              </div>
            </div>
          </div>

        </div>
      </main>

      {/* Footer Copyright Strip */}
      <footer className="relative z-10 w-full px-4 sm:px-6 py-3 sm:py-4 border-t border-[var(--border)]/50 bg-[var(--card)]/90 text-center text-xs text-[var(--muted)] flex flex-col sm:flex-row items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[11px] sm:text-[11px] flex-wrap justify-center">
          <span className="font-semibold text-[var(--text)]">Evenmore Infotech CRM</span>
          <span>•</span>
          <span>LEADS | PIPELINE | GROWTH</span>
        </div>
        <div className="flex items-center gap-3 sm:gap-4 text-[11px] sm:text-[11px] flex-wrap justify-center">
          <button type="button" onClick={() => setLegalDoc('privacy')} className="hover:text-[var(--text)] transition cursor-pointer">Privacy Policy</button>
          <span>•</span>
          <button type="button" onClick={() => setLegalDoc('terms')} className="hover:text-[var(--text)] transition cursor-pointer">Terms of Service</button>
          <span>•</span>
          <span className="font-mono text-[11px]">Cloud Rev 2.6.4</span>
        </div>
      </footer>

      {/* Forgot & Reset Password Modal with Email OTP */}
      <ForgotPasswordModal
        isOpen={isForgotModalOpen}
        onClose={() => setIsForgotModalOpen(false)}
        initialEmail={email}
        onSuccess={(resetEmail) => {
          setEmail(resetEmail);
          setPassword('');
          setError('');
          showToast?.('Password reset successfully! Please sign in with your new password.');
        }}
      />

      {/* IT Helpdesk Modal */}
      {legalDoc && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={legalDoc === 'privacy' ? 'Privacy Policy' : 'Terms of Service'}
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 animate-in fade-in duration-150"
          onClick={(e) => { if (e.target === e.currentTarget) setLegalDoc(null); }}
        >
          <div className="w-full max-w-md bg-[var(--card)] border border-[var(--border)] rounded-2xl p-5 sm:p-6 shadow-2xl">
            <div className="flex items-center justify-between gap-3 mb-2">
              <h3 className="text-base font-bold text-[var(--text)]">
                {legalDoc === 'privacy' ? 'Privacy Policy' : 'Terms of Service'}
              </h3>
              <button
                type="button"
                onClick={() => setLegalDoc(null)}
                className="p-1 rounded-lg text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--soft)] transition cursor-pointer"
                aria-label="Close"
                title="Close"
              >
                <X size={18} />
              </button>
            </div>
            <p className="text-xs text-[var(--muted)] leading-relaxed">
              {legalDoc === 'privacy'
                ? 'All workspace data is isolated per organization tenant. Access is audited and restricted to authorized members of your organization.'
                : 'Use of the Evenmore CRM platform is governed by your organization workspace agreement and role-based access policies.'}
            </p>
          </div>
        </div>
      )}

      {isHelpOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="IT Helpdesk"
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 animate-in fade-in duration-150"
          onClick={(e) => { if (e.target === e.currentTarget) setIsHelpOpen(false); }}
        >
          <div className="w-full max-w-sm sm:max-w-md max-h-[90vh] overflow-y-auto bg-[var(--card)] border border-[var(--border)] rounded-2xl sm:rounded-3xl p-5 sm:p-6 shadow-2xl relative">
            <div className="w-10 h-10 rounded-xl bg-indigo-500/10 text-indigo-600 flex items-center justify-center mb-3">
              <HelpCircle size={20} />
            </div>

            <h3 className="text-base font-bold text-[var(--text)]">
              {helpdeskInfo.title || DEFAULT_HELPDESK.title}
            </h3>
            <div className="text-xs text-[var(--muted)] mt-2 space-y-2.5 leading-relaxed">
              <p className="break-words">{helpdeskInfo.description || DEFAULT_HELPDESK.description}</p>
              <div className="p-3 rounded-xl bg-[var(--soft)] border border-[var(--border)] space-y-1.5 text-[11px] font-mono">
                <p className="break-all">
                  <span className="text-[var(--text)] font-semibold">Email:</span>{' '}
                  <a
                    href={`mailto:${helpdeskInfo.email || DEFAULT_HELPDESK.email}`}
                    className="hover:underline text-blue-600 dark:text-blue-400"
                  >
                    {helpdeskInfo.email || DEFAULT_HELPDESK.email}
                  </a>
                </p>
                <p className="break-words">
                  <span className="text-[var(--text)] font-semibold">Ext:</span>{' '}
                  <span>{helpdeskInfo.phone || DEFAULT_HELPDESK.phone}</span>
                </p>
                <p className="break-words">
                  <span className="text-[var(--text)] font-semibold">Hours:</span>{' '}
                  <span>{helpdeskInfo.hours || DEFAULT_HELPDESK.hours}</span>
                </p>
              </div>
              {helpdeskInfo.slaNote && (
                <p className="text-[11px] break-words">{helpdeskInfo.slaNote}</p>
              )}
            </div>

            <div className="mt-5">
              <button
                type="button"
                onClick={() => setIsHelpOpen(false)}
                className="w-full py-2.5 rounded-xl bg-[var(--soft)] text-[var(--text)] text-xs font-semibold hover:bg-[var(--border)] transition cursor-pointer"
              >
                Close Window
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
