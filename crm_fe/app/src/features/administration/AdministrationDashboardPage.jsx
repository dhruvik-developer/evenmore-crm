import InfoBanner from '../../components/ui/InfoBanner';
import AdministrationGuideButton from './AdministrationGuideButton';
import KpiCard from '../../components/ui/KpiCard';
import React, { useState, useMemo, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import {
  adminSync,
  activateUser,
  deactivateUser,
  pullUserStats,
  describeError,
} from '../../services/adminSync';
import { useAppStore } from '../../stores/appStore';
import { isTenantAdmin, isFeatureEnabled } from '../../utils/navAccess';
import { validateEmail, validatePhone } from '../../utils/validators';
import { useDialogA11y } from '../../hooks/useDialogA11y';
import {
  Users,
  UserCheck,
  UserX,
  Shield,
  ShieldCheck,
  Search,
  RotateCcw,
  Plus,
  MoreVertical,
  X,
  Mail,
  Phone,
  Calendar,
  Clock,
  User,
  Building2,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  LayoutGrid,
  List,
  Edit2,
  KeyRound,
  Trash2,
  UserMinus,
  UserPlus,
  Eye,
  EyeOff,
  AlertTriangle,
  Ticket,
  FileText,
  Headphones,
} from 'lucide-react';

const DEFAULT_USERS_PER_PAGE = 16;

/**
 * Tenant Administration Dashboard — the central hub for workspace
 * administration (users, roles, settings, support tickets, custom fields).
 *
 * Mirrors the SuperAdmin administration overview but is scoped to the
 * current tenant and gated by the `administration` plan feature +
 * `menu_admin` module permission, exactly like the other /administration
 * screens.
 */
export function AdministrationDashboardPage() {
  const currentUser = useAppStore((s) => s.currentUser);
  const planFeatures = useAppStore((s) => s.planFeatures) || {};
  const isAdmin = isTenantAdmin(currentUser);
  const grantedPermissions = useAppStore((s) => s.permissions) || [];
  const hasAdminPlan = Boolean(
    currentUser?.isSuperuser || isFeatureEnabled('/administration', planFeatures),
  );
  const canReadAdminUsers = hasAdminPlan && Boolean(
    currentUser?.isSuperuser ||
    isAdmin ||
    grantedPermissions.includes('view_users') ||
    grantedPermissions.includes('manage_users') ||
    grantedPermissions.includes('view_staff'),
  );

  // ── Users (from /admin/users/) ────────────────────────────────
  const [users, setUsers] = useState([]);
  const [usersLoaded, setUsersLoaded] = useState(false);
  const [usersError, setUsersError] = useState(false);
  const [usersReloadKey, setUsersReloadKey] = useState(0);

  // ── Roles (from /admin/roles/) ────────────────────────────────
  const [roles, setRoles] = useState([]);
  const [rolesLoaded, setRolesLoaded] = useState(false);

  // ── User stats (GET /admin/users/stats/) ──────────────────────
  const [stats, setStats] = useState(null);
  const [statsLoaded, setStatsLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!canReadAdminUsers) {
      setUsersLoaded(true);
      setStatsLoaded(true);
      if (currentUser) setUsers([currentUser]);
      return undefined;
    }
    adminSync.pull('users').then((rows) => {
      if (cancelled) return;
      setUsersLoaded(true);
      setUsers(rows || []);
      if (!rows || rows.length === 0) {
        if (currentUser) setUsers([currentUser]);
      }
    }).catch((err) => {
      setUsersError(true);
      setUsersLoaded(true);
      console.warn('[AdministrationDashboard] users load failed:', err?.message || err);
    });

    adminSync.pull('roles').then((rows) => {
      if (cancelled) return;
      setRolesLoaded(true);
      setRoles(rows || []);
    }).catch((err) => {
      setRolesLoaded(true);
      console.warn('[AdministrationDashboard] roles load failed:', err?.message || err);
    });

    pullUserStats().then((body) => {
      if (cancelled) return;
      setStatsLoaded(true);
      setStats(body || null);
    }).catch((err) => {
      setStatsLoaded(true);
      console.warn('[AdministrationDashboard] stats load failed:', err?.message || err);
    });

    return () => { cancelled = true; };
  }, [usersReloadKey, canReadAdminUsers, currentUser]);

  // ── Derived KPIs ─────────────────────────────────────────────
  const activeUsers = useMemo(() =>
    users.filter((u) => u.status === 'Active').length,
  [users]);
  const inactiveUsers = useMemo(() =>
    users.filter((u) => u.status !== 'Active').length,
  [users]);

  const totalTickets = 0; // placeholder until a tickets stats endpoint exists
  const openTickets = 0;

  const kpis = [
    {
      label: 'Total Users',
      value: stats?.activeUsers !== undefined
        ? (stats.totalAllowedUsers > 0 ? `${stats.activeUsers} / ${stats.totalAllowedUsers}` : stats.activeUsers)
        : users.length,
      subLabel: activeUsers + ' active',
      icon: Users,
      tone: 'blue',
      loading: !usersLoaded || !statsLoaded,
    },
    {
      label: 'Roles',
      value: roles.length,
      subLabel: 'team positions',
      icon: Shield,
      tone: 'purple',
      loading: !rolesLoaded,
    },
    {
      label: 'Active Users',
      value: activeUsers,
      subLabel: 'signed in & working',
      icon: UserCheck,
      tone: 'emerald',
      loading: !usersLoaded,
    },
    {
      label: 'Inactive Users',
      value: inactiveUsers,
      subLabel: 'access revoked',
      icon: UserX,
      tone: 'rose',
      loading: !usersLoaded,
    },
    {
      label: 'Support Tickets',
      value: totalTickets,
      subLabel: openTickets + ' open',
      icon: Ticket,
      tone: 'amber',
      loading: false,
    },
  ];

  const statsSummary = useMemo(() => {
    const admins = users.filter(
      (u) =>
        Boolean(u.isAdmin || u.isSuperuser) ||
        (u.roleCode && (u.roleCode === 'AD' || u.roleCode === 'CEO')) ||
        (u.department && u.department.toLowerCase().includes('admin')),
    ).length;
    return { total: users.length, active: activeUsers, inactive: inactiveUsers, admins };
  }, [users, activeUsers, inactiveUsers]);

  // ── Modals (create / edit / delete / reset password) ──────────
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isResetPasswordModalOpen, setIsResetPasswordModalOpen] = useState(false);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [createModalError, setCreateModalError] = useState('');
  const [editModalError, setEditModalError] = useState('');
  const [userToModify, setUserToModify] = useState(null);
  const [newPassword, setNewPassword] = useState('');
  const [passwordSuccess, setPasswordSuccess] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [userForm, setUserForm] = useState({
    name: '', email: '', phone: '', roleId: '', partyId: '',
    status: 'Active', reportingManagerId: '', password: '', dateOfBirth: '',
  });
  const [rolesForForm, setRolesForForm] = useState([]);
  const createFormRef = useRef(null);

  const createDialog = useDialogA11y(isCreateModalOpen, () => { setIsCreateModalOpen(false); setCreateModalError(''); });
  const editDialog = useDialogA11y(isEditModalOpen, () => { setIsEditModalOpen(false); setEditModalError(''); });
  const resetDialog = useDialogA11y(isResetPasswordModalOpen, () => setIsResetPasswordModalOpen(false));
  const deleteDialog = useDialogA11y(isDeleteModalOpen, () => setIsDeleteModalOpen(false));

  const canCreateStaff = hasAdminPlan && currentUser?.isSuperuser;

  const openCreateModal = () => {
    if (!canCreateStaff) return;
    setCreateModalError('');
    setUserForm({ name: '', email: '', phone: '+91 ', roleId: '', partyId: '',
      status: 'Active', reportingManagerId: '', password: '', dateOfBirth: '' });
    setRolesForForm(roles);
    setIsCreateModalOpen(true);
  };

  const handleCreateSubmit = async (e) => {
    e.preventDefault();
    if (!canCreateStaff || isSubmitting) return;
    setCreateModalError('');
    if (!userForm.name || !userForm.name.trim()) {
      setCreateModalError('Full Name is required.'); return;
    }
    if (!userForm.email || !userForm.email.trim()) {
      setCreateModalError('Email Address is required.'); return;
    }
    const emailRes = validateEmail(userForm.email, true);
    if (!emailRes.isValid) { setCreateModalError(emailRes.message); return; }
    if (!userForm.phone || userForm.phone.trim() === '+91') {
      setCreateModalError('Phone Number is required.'); return;
    }
    const phoneRes = validatePhone(userForm.phone);
    if (!phoneRes.isValid) { setCreateModalError(phoneRes.message); return; }
    if (!userForm.roleId) { setCreateModalError('Role / Position is required.'); return; }
    if (!userForm.password || userForm.password.trim().length < 6) {
      setCreateModalError('Password must be at least 6 characters.'); return;
    }

    setIsSubmitting(true);
    try {
      const newUser = await adminSync.create('users', {
        name: userForm.name.trim(),
        email: emailRes.cleanValue,
        phone: userForm.phone.trim(),
        roleId: userForm.roleId,
        partyId: userForm.partyId || undefined,
        status: userForm.status || 'Active',
        reportingManagerId: userForm.reportingManagerId || null,
        password: userForm.password || undefined,
      });
      setUsers((prev) => [newUser, ...prev]);
      setIsCreateModalOpen(false);
      setCreateModalError('');
      showNotification(`User "${newUser.name}" created!`);
      setUsersReloadKey((k) => k + 1);
    } catch (err) {
      setCreateModalError(`User not created — ${describeError(err)}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const openEditModal = (user) => {
    const target = user;
    if (!target) return;
    setUserToModify(target);
    setUserForm({
      name: target.name, email: target.email, phone: target.phone || '',
      roleId: target.roleId || '', partyId: target.partyId || '',
      status: target.status || 'Active', reportingManagerId: target.reportingManagerId || '',
      password: '', dateOfBirth: target.dateOfBirth || '',
    });
    setRolesForForm(roles);
    setIsEditModalOpen(true);
  };

  const handleEditSubmit = async (e) => {
    e.preventDefault();
    if (!userToModify || isSubmitting) return;
    setEditModalError('');
    const emailRes = validateEmail(userForm.email, true);
    if (!emailRes.isValid) { setEditModalError(emailRes.message); return; }
    const updates = {
      name: userForm.name.trim(),
      email: emailRes.cleanValue,
      phone: userForm.phone ? userForm.phone.trim() : '',
      roleId: userForm.roleId,
      partyId: userForm.partyId || null,
      status: userForm.status,
      reportingManagerId: userForm.reportingManagerId || null,
      dateOfBirth: userForm.dateOfBirth || null,
    };
    setIsSubmitting(true);
    try {
      const saved = await adminSync.update('users', userToModify.id, updates);
      if (saved) setUsers((prev) => prev.map((u) => (u.id === saved.id ? saved : u)));
      setIsEditModalOpen(false);
      setEditModalError('');
      showNotification(`User details updated for "${saved?.name || userForm.name}"!`);
      setUsersReloadKey((k) => k + 1);
    } catch (err) {
      setEditModalError(`Change not saved — ${describeError(err)}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleToggleStatus = (user) => {
    const target = user;
    if (!target) return;
    const newStatus = target.status === 'Active' ? 'Inactive' : 'Active';
    (newStatus === 'Active' ? activateUser(target.id) : deactivateUser(target.id))
      .then((saved) => {
        setUsers((prev) =>
          prev.map((u) => (u.id === target.id ? (saved?.id ? saved : { ...u, status: newStatus }) : u))
        );
        showNotification(`User "${target.name}" is now ${newStatus}.`);
        setUsersReloadKey((k) => k + 1);
      })
      .catch((err) => showNotification(`Status not saved — ${describeError(err)}`));
  };

  const openDeleteModal = (user) => {
    const target = user;
    if (!target) return;
    setUserToModify(target);
    setIsDeleteModalOpen(true);
  };

  const confirmDeleteUser = async () => {
    if (!userToModify) return;
    setIsDeleteModalOpen(false);
    try {
      await adminSync.remove('users', userToModify.id);
      setUsers((prev) => prev.filter((u) => u.id !== userToModify.id));
      showNotification(`User "${userToModify.name}" removed.`);
      setUsersReloadKey((k) => k + 1);
    } catch (err) {
      showNotification(`User not deleted — ${describeError(err)}`);
    }
  };

  const openResetPasswordModal = (user) => {
    const target = user;
    if (!target) return;
    setUserToModify(target);
    setNewPassword('');
    setShowResetPassword(false);
    setPasswordSuccess(false);
    setIsResetPasswordModalOpen(true);
  };

  const handlePasswordResetSubmit = async (e) => {
    e.preventDefault();
    if (!userToModify || !newPassword) return;
    try {
      await adminSync.update('users', userToModify.id, { password: newPassword });
      setPasswordSuccess(true);
      setTimeout(() => {
        setIsResetPasswordModalOpen(false);
        setPasswordSuccess(false);
        showNotification(`Password reset for "${userToModify?.name}".`);
      }, 1200);
    } catch (err) {
      showNotification(`Failed to reset password — ${describeError(err)}`);
    }
  };

  const [showResetPassword, setShowResetPassword] = useState(false);

  const showNotification = (msg) => {
    // Re-use a module-level toast via a lightweight portal. Kept here so the
    // dashboard is self-contained even when opened directly from the sidebar.
    const existing = document.getElementById('admin-dashboard-toast');
    if (existing) existing.remove();
    const el = document.createElement('div');
    el.id = 'admin-dashboard-toast';
    el.className = 'fixed top-4 right-4 left-4 sm:left-auto sm:top-6 sm:right-6 z-[2147483000] bg-[#0f172a] text-white px-4 py-3 rounded-xl shadow-2xl flex items-center gap-3 border border-slate-700 animate-in fade-in slide-in-from-top-4 duration-200';
    el.innerHTML = `
      <div style="display:flex;align-items:center;gap-3">
        <svg class="shrink-0 text-emerald-400" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
        <span class="text-sm font-medium">${escapeHtml(msg)}</span>
      </div>`;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3500);
  };

  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  const activeFeature = Boolean(currentUser?.isSuperuser || hasAdminPlan);

  return (
    <div className="space-y-4" style={{ color: 'var(--text)' }}>
      {/* ── Breadcrumb & Page Header ───────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-slate-500 mb-1">
            <Link to="/crm/dashboard" className="hover:text-blue-600 transition-colors">Dashboard</Link>
            <span>&gt;</span>
            <span className="text-slate-700 font-medium">Administration</span>
          </div>
          <h1 className="text-2xl font-bold text-[#0f172a] tracking-tight">Administration</h1>
          <p className="text-xs md:text-sm text-slate-500 mt-0.5">
            Manage your workspace — users, roles and support tickets.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 sm:shrink-0">
          <AdministrationGuideButton entity="user" />
          {canCreateStaff && (
            <button
              onClick={openCreateModal}
              className="inline-flex items-center justify-center gap-2 bg-primary hover:bg-primary-dark text-white font-semibold text-xs h-9 px-4 rounded-xl shadow-2xs hover:shadow transition-all duration-150 active:scale-[0.99] cursor-pointer"
            >
              <Plus size={16} strokeWidth={2.4} />
              <span>Create User</span>
            </button>
          )}
        </div>
      </div>

      {!activeFeature && (
        <div className="bg-white border border-rose-200 rounded-2xl p-6 text-center">
          <Shield size={32} className="mx-auto text-rose-300 mb-3" />
          <h3 className="text-base font-bold text-slate-700">Administration not available</h3>
          <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
            Your plan does not include the Administration feature, or your role does not have access to the Admin module.
          </p>
        </div>
      )}

      {activeFeature && (
        <>
          {/* ── Top Metric Cards ────────────────────────────────── */}
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
            {kpis.map((card) => (
              <KpiCard
                key={card.label}
                label={card.label}
                value={card.value}
                icon={card.icon}
                tone={card.tone}
                loading={card.loading}
              >
                {card.subLabel && (
                  <span className="text-[10px] text-slate-400 mt-1 block">{card.subLabel}</span>
                )}
              </KpiCard>
            ))}
          </div>

          <div className="mt-2 sm:mt-4">
            <InfoBanner
              storageKey="adminDashboardInfoBannerV1"
              title="What you can do from here"
              text="Create and manage team members, assign roles and permissions, and track support tickets. Changes you make apply only to this workspace (tenant)."
            />
          </div>

          {/* ── Quick Actions Grid ──────────────────────────────── */}
          <div className="mt-4 sm:mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <QuickActionCard
              to="/administration/users"
              label="Users"
              icon={Users}
              tone="blue"
              description={`Manage ${statsSummary.total} team member${statsSummary.total !== 1 ? 's' : ''}.`}
              canOpen={canReadAdminUsers}
              required="menu_admin / view_staff"
            />
            <QuickActionCard
              to="/administration/roles"
              label="Roles"
              icon={Shield}
              tone="purple"
              description={`Assign ${roles.length} position${roles.length !== 1 ? 's' : ''} and permissions.`}
              canOpen={canReadAdminUsers}
              required="menu_admin / manage_roles"
            />
            <QuickActionCard
              to="/administration/support-tickets"
              label="Support Tickets"
              icon={Ticket}
              tone="amber"
              description="Track and reply to support requests raised by your team."
              canOpen={isFeatureEnabled('/administration/support-tickets', planFeatures)}
              required="view_support_tickets / manage_support_tickets"
            />
            <QuickActionCard
              to="/administration/custom-fields"
              label="Custom Fields"
              icon={FileText}
              tone="indigo"
              description="Add custom fields to leads, deals and parties."
              canOpen={isFeatureEnabled('/administration/custom-fields', planFeatures)}
              required="view_custom_fields / manage_custom_fields"
            />
            <QuickActionCard
              to="/crm/integrations"
              label="Lead Integrations"
              icon={Headphones}
              tone="cyan"
              description="Connect Meta, Google Ads and other lead sources."
              canOpen={isFeatureEnabled('/crm/integrations', planFeatures)}
              required="manage_integrations / webhooks"
            />
          </div>

          {/* ── Recent Users (compact list) ─────────────────────── */}
          <div className="mt-6 sm:mt-8 bg-white border border-slate-200 rounded-2xl p-4 sm:p-6 shadow-xs">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-bold text-slate-700">Recent Users</h2>
              <Link
                to="/administration/users"
                className="text-xs text-blue-600 hover:text-blue-700 font-semibold inline-flex items-center gap-1"
              >
                View all <ChevronRight size={13} />
              </Link>
            </div>
            {!usersLoaded ? (
              <div className="h-24 flex items-center justify-center text-xs text-slate-400">Loading users…</div>
            ) : usersError ? (
              <div className="h-24 flex items-center justify-center text-xs text-rose-500">
                Could not load users.
                <button
                  onClick={() => setUsersReloadKey((k) => k + 1)}
                  className="ml-2 text-xs text-blue-600 hover:underline"
                >
                  Retry
                </button>
              </div>
            ) : users.length === 0 ? (
              <div className="h-24 flex items-center justify-center text-xs text-slate-400">No users yet.</div>
            ) : (
              <div className="space-y-2">
                {users.slice(0, 5).map((user) => (
                  <div key={user.id} className="flex items-center gap-3 px-3 py-2 rounded-xl border border-transparent hover:bg-slate-50 hover:border-slate-100 transition-colors text-xs">
                    <div className="w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 bg-slate-100 text-slate-600 font-semibold">
                      {String(user.name || '').charAt(0).toUpperCase()}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-slate-700 font-medium truncate">{user.name || '—'}</div>
                      <div className="text-slate-400 truncate">{user.email || '—'}</div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                          user.status === 'Active'
                            ? 'bg-emerald-50 text-emerald-600 border border-emerald-100'
                            : 'bg-rose-50 text-rose-600 border border-rose-100'
                        }`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${
                          user.status === 'Active' ? 'bg-emerald-500' : 'bg-rose-500'
                        }`} />
                        {user.status}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleToggleStatus(user)}
                        className="w-6 h-6 rounded-full flex items-center justify-center text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition-colors"
                        title={user.status === 'Active' ? 'Deactivate user' : 'Activate user'}
                        aria-label={user.status === 'Active' ? 'Deactivate user' : 'Activate user'}
                      >
                        {user.status === 'Active' ? <UserMinus size={12} /> : <UserPlus size={12} />}
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditModal(user)}
                        className="w-6 h-6 rounded-full flex items-center justify-center text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition-colors"
                        title="Edit user"
                        aria-label="Edit user"
                      >
                        <Edit2 size={12} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** Single quick-action tile linking to an administration feature. */
function QuickActionCard({ to, label, icon: Icon, tone, description, canOpen, required }) {
  const toneClasses = {
    blue: 'bg-blue-50 border-blue-100 text-blue-700 hover:bg-blue-100',
    purple: 'bg-purple-50 border-purple-100 text-purple-700 hover:bg-purple-100',
    slate: 'bg-slate-50 border-slate-100 text-slate-700 hover:bg-slate-100',
    amber: 'bg-amber-50 border-amber-100 text-amber-700 hover:bg-amber-100',
    indigo: 'bg-indigo-50 border-indigo-100 text-indigo-700 hover:bg-indigo-100',
    cyan: 'bg-cyan-50 border-cyan-100 text-cyan-700 hover:bg-cyan-100',
  }[tone] || toneClasses.blue;

  return (
    <Link
      to={to}
      className={`
        block bg-white border rounded-2xl p-4 sm:p-5 shadow-xs transition-all hover:shadow-sm
        ${canOpen ? toneClasses : 'bg-slate-50/50 border-slate-200/60 text-slate-400 cursor-not-allowed'}
      `}
      title={canOpen ? label : `Requires ${required}`}
      onClick={(e) => { if (!canOpen) e.preventDefault(); }}
    >
      <div className="flex items-center justify-between mb-2">
        <div className={`w-9 h-9 rounded-xl flex items-center justify-center ${toneClasses.replace('hover:bg-', 'hover:').replace('border-', 'bg-')}`}>
          <Icon size={17} strokeWidth={2} />
        </div>
        {canOpen ? (
          <ChevronRight size={14} className="text-slate-300 shrink-0" />
        ) : null}
      </div>
      <h3 className="text-sm font-bold text-slate-700 mb-1">{label}</h3>
      <p className="text-xs text-slate-500 leading-relaxed">{description}</p>
    </Link>
  );
}
