import Pagination from '../../components/ui/Pagination';
import InfoBanner from '../../components/ui/InfoBanner';
import AdministrationGuideButton from './AdministrationGuideButton';
import KpiCard from '../../components/ui/KpiCard';
import { useDialogA11y } from '../../hooks/useDialogA11y';
import React, { useState, useMemo, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { adminSync, duplicateRole, activateRole, deactivateRole, describeError, pullPermissionCatalogue, pullUserStats } from '../../services/adminSync';
import { fetchMe } from '../../services/authService';
import { useAppStore } from '../../stores/appStore';
import { PermissionPicker } from './PermissionPicker';
import {
  Users,
  Shield,
  Clock,
  Search,
  Plus,
  MoreVertical,
  X,
  FileText,
  Trash2,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  AlertTriangle,
  Copy,
  Edit2,
  Lock,
  PowerOff,
} from 'lucide-react';

const DEFAULT_ROLES_PER_PAGE = 10;

/** Lower-cased text, safe on a field the server left unset. */
function text(value) {
  return String(value ?? '').toLowerCase();
}

/** A stable chip colour per role, so a role added on the server needs no code. */
const ROLE_BADGE_COLORS = [
  'bg-blue-100 text-blue-700',
  'bg-emerald-100 text-emerald-700',
  'bg-amber-100 text-amber-700',
  'bg-purple-100 text-purple-700',
  'bg-rose-100 text-rose-700',
  'bg-cyan-100 text-cyan-700',
];

function roleBadgeColor(role) {
  const key = String(role?.code || role?.name || '');
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) | 0;
  return ROLE_BADGE_COLORS[Math.abs(hash) % ROLE_BADGE_COLORS.length];
}

function sameSet(a, b) {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((id) => set.has(id));
}

export function RolesPage() {
  // Roles and the permission catalogue both come from the server, so the
  // checkbox tree can only offer permissions the API will actually enforce.
  const [roles, setRoles] = useState([]);
  const [selectedRoleId, setSelectedRoleId] = useState(null);
  const [rolesError, setRolesError] = useState(false);
  const [catalogue, setCatalogue] = useState([]);
  const [catalogueLoaded, setCatalogueLoaded] = useState(false);
  const [rolesLoaded, setRolesLoaded] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  // Every user, counted the way Administration > Users counts them (the same
  // `/admin/users/` query), so the two screens never disagree (BUG-055).
  // Summing the roles' user counts left out users with no role.
  const [userStats, setUserStats] = useState(null);
  const [users, setUsers] = useState([]);
  const [isAssignModalOpen, setIsAssignModalOpen] = useState(false);
  const [employeeSearch, setEmployeeSearch] = useState('');
  const [savingUserId, setSavingUserId] = useState(null);

  // The server refuses role changes without `manage_roles`; the screen only
  // follows suit so nobody fills in a form that cannot be saved.
  const grantedPermissions = useAppStore((s) => s.permissions) || [];
  const currentUser = useAppStore((s) => s.currentUser);
  const tenantSubscription = useAppStore((s) => s.tenantSubscription);
  const planName = tenantSubscription?.planName || currentUser?.tenant?.plan || null;
  const canManage = Boolean(
    currentUser?.isSuperuser ||
    currentUser?.isAdmin ||
    grantedPermissions.includes('manage_roles')
  );
  const canViewUsers = Boolean(
    currentUser?.isSuperuser ||
    currentUser?.isAdmin ||
    grantedPermissions.includes('view_staff')
  );
  const canEditUsers = Boolean(
    currentUser?.isSuperuser ||
    currentUser?.isAdmin ||
    grantedPermissions.includes('edit_staff')
  );

  useEffect(() => {
    let cancelled = false;
    setRolesError(false);
    adminSync.pull('roles').then((rows) => {
      if (cancelled) return;
      setRolesLoaded(true);
      if (!rows) {
        setRolesError(true);
        return;
      }
      setRoles(rows);
      setSelectedRoleId((current) => current || rows[0]?.id || null);
    });
    pullPermissionCatalogue().then((modules) => {
      if (cancelled) return;
      setCatalogue(Array.isArray(modules) ? modules : []);
      setCatalogueLoaded(true);
    });
    pullUserStats().then((body) => {
      if (!cancelled && body && typeof body === 'object') setUserStats(body);
    });
    if (canViewUsers) {
      adminSync.pull('users').then((rows) => {
        if (!cancelled && Array.isArray(rows)) {
          setUsers(rows.filter((u) => !u.isCustomer));
        }
      });
    }
    return () => { cancelled = true; };
  }, [reloadKey, canViewUsers]);

  const [roleSearchQuery, setRoleSearchQuery] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_ROLES_PER_PAGE);
  const [toastMessage, setToastMessage] = useState(null);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [roleToDelete, setRoleToDelete] = useState(null);
  const [openMenuRoleId, setOpenMenuRoleId] = useState(null);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isDeactivateModalOpen, setIsDeactivateModalOpen] = useState(false);
  const [roleToDeactivate, setRoleToDeactivate] = useState(null);
  const [isDeactivating, setIsDeactivating] = useState(false);
  const deleteDialog = useDialogA11y(isDeleteModalOpen, () => { setIsDeleteModalOpen(false); setRoleToDelete(null); });
  const deactivateDialog = useDialogA11y(isDeactivateModalOpen && Boolean(roleToDeactivate), () => {
    if (isDeactivating) return;
    setIsDeactivateModalOpen(false);
    setRoleToDeactivate(null);
  });
  const assignDialog = useDialogA11y(isAssignModalOpen, () => {
    if (savingUserId) return;
    setIsAssignModalOpen(false);
    setEmployeeSearch('');
  });

  const [editingRoleName, setEditingRoleName] = useState('');
  const [editingDescription, setEditingDescription] = useState('');
  const [editingPermissions, setEditingPermissions] = useState([]);

  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (!e.target.closest('.role-menu-container')) {
        setOpenMenuRoleId(null);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  const activeRole = useMemo(() => {
    return roles.find((r) => r.id === selectedRoleId) || roles[0] || null;
  }, [roles, selectedRoleId]);

  const usersByRoleId = useMemo(() => {
    const map = {};
    for (const u of users) {
      if (!u.roleId) continue;
      if (!map[u.roleId]) map[u.roleId] = [];
      map[u.roleId].push(u);
    }
    return map;
  }, [users]);

  const activeRoleUsers = useMemo(() => {
    return activeRole ? (usersByRoleId[activeRole.id] || []) : [];
  }, [activeRole, usersByRoleId]);
  // An inactive role is read-only until it is activated again (the server
  // refuses the edit too); Activate / Delete stay available.
  const isInactive = activeRole?.isActive === false;
  const canEditRole = canManage && !isInactive;

  const filteredModalUsers = useMemo(() => {
    const q = text(employeeSearch).trim();
    if (!q) return users;
    return users.filter(
      (u) => text(u.name).includes(q) || text(u.email).includes(q) || text(u.role).includes(q)
    );
  }, [users, employeeSearch]);

  // Opening a role (or its saved copy coming back) starts the editor from
  // exactly what the server holds.
  useEffect(() => {
    if (activeRole) {
      setEditingRoleName(activeRole.name);
      setEditingDescription(activeRole.description || '');
      setEditingPermissions(activeRole.permissions || []);
    }
  }, [activeRole]);

  const isDirty = Boolean(activeRole) && (
    editingRoleName.trim() !== activeRole.name ||
    editingDescription.trim() !== (activeRole.description || '') ||
    !sameSet(editingPermissions, activeRole.permissions || [])
  );

  const showNotification = (msg) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  const filteredRoles = useMemo(() => {
    return roles.filter((r) => {
      const q = roleSearchQuery.trim().toLowerCase();
      if (!q) return true;
      return (
        text(r.name).includes(q) ||
        text(r.description).includes(q) ||
        String(r.code ?? '').toLowerCase().includes(q)
      );
    });
  }, [roles, roleSearchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredRoles.length / pageSize));
  const paginatedRoles = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredRoles.slice(start, start + pageSize);
  }, [filteredRoles, currentPage, pageSize]);

  const startCount = filteredRoles.length === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const endCount = Math.min(currentPage * pageSize, filteredRoles.length);

  const stats = useMemo(() => {
    const permissionCount = catalogue.reduce(
      (sum, m) => sum + m.groups.reduce((n, g) => n + g.permissions.length, 0),
      0
    );
    const activeRoles = roles.filter((r) => r.isActive !== false).length;
    const inactiveRoles = roles.filter((r) => r.isActive === false).length;
    return {
      totalRoles: roles.length,
      activeRoles,
      inactiveRoles,
      systemRoles: roles.filter((r) => r.isSystem).length,
      assignedUsers: roles.reduce((sum, r) => sum + (Number(r.userCount) || 0), 0),
      totalPermissions: permissionCount,
      activeModules: catalogue.length,
    };
  }, [roles, catalogue]);
  // Without `view_staff` the users count is not readable; fall back to the
  // users the roles hold.
  const totalUsers = userStats && userStats.total != null ? Number(userStats.total) : stats.assignedUsers;

  const handleUpdateRole = async () => {
    if (!activeRole || !canManage) return;
    if (activeRole.isActive === false) {
      showNotification('Activate this role before editing it.');
      return;
    }
    const name = editingRoleName.trim();
    if (!name) {
      showNotification('Please provide a valid role name.');
      return;
    }

    setIsSaving(true);
    try {
      const saved = await adminSync.update('roles', activeRole.id, {
        name,
        description: editingDescription.trim(),
        permissions: editingPermissions,
        selectedPermissions: editingPermissions,
      });
      if (saved) {
        // The server's copy replaces ours, so the screen shows what was stored.
        setRoles((prev) => prev.map((r) => (r.id === saved.id ? saved : r)));
        const stored = saved.permissions || [];
        showNotification(
          sameSet(stored, editingPermissions)
            ? `Role "${saved.name}" saved with ${stored.length} permissions.`
            : `Role "${saved.name}" saved, but the server kept ${stored.length} permissions.`
        );

        // Immediately refresh current session permissions so changes take effect in UI and navigation
        try {
          const me = await fetchMe();
          if (me) {
            if (me.permissions) {
              useAppStore.getState().setPermissions(me.permissions);
            }
            if (me.user) {
              useAppStore.getState().setCurrentUser(me.user);
            }
          }
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('evenmore:permissions-updated'));
            try {
              localStorage.setItem('evenmore_perms_updated_at', String(Date.now()));
            } catch {}
          }
        } catch (sessionErr) {
          console.warn('[RolesPage] Failed to refresh current session:', sessionErr);
        }
      }
    } catch (err) {
      showNotification(`Role not saved — ${describeError(err)}`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleCancelChanges = () => {
    if (activeRole) {
      setEditingRoleName(activeRole.name);
      setEditingDescription(activeRole.description || '');
      setEditingPermissions(activeRole.permissions || []);
      showNotification('Changes reverted.');
    }
  };

  const handleDuplicateRole = async (targetRole) => {
    if (!targetRole) return;
    setOpenMenuRoleId(null);
    try {
      // `POST /admin/roles/{id}/duplicate/` copies the permission set and
      // allocates a code that does not collide with an existing role.
      const copy = await duplicateRole(targetRole.id);
      if (!copy) return;
      setRoles((prev) => [copy, ...prev]);
      setSelectedRoleId(copy.id);
      showNotification(`Role "${targetRole.name}" duplicated successfully!`);
    } catch (err) {
      showNotification(`Role not duplicated — ${describeError(err)}`);
    }
  };

  const handleDeleteRole = async () => {
    const target = roleToDelete || activeRole;
    if (!target) return;
    setIsDeleteModalOpen(false);
    setRoleToDelete(null);
    try {
      await adminSync.remove('roles', target.id);
    } catch (err) {
      showNotification(`Role not deleted — ${describeError(err)}`);
      return;
    }
    const remaining = roles.filter((r) => r.id !== target.id);
    setRoles(remaining);
    if (selectedRoleId === target.id) setSelectedRoleId(remaining[0]?.id || null);
    showNotification(`Role "${target.name}" was deleted.`);
  };

  const handleToggleRoleStatus = async (targetRole) => {
    if (!targetRole || !canManage) return;
    setOpenMenuRoleId(null);

    const isCurrentlyActive = targetRole.isActive !== false;
    if (isCurrentlyActive) {
      if (targetRole.code === 'AD' || targetRole.code === 'FC') {
        showNotification('Administrator and Founder roles cannot be deactivated.');
        return;
      }
      const myRoleCode = currentUser?.role?.code || currentUser?.role;
      const myRoleId = currentUser?.role?.id;
      if ((myRoleId && myRoleId === targetRole.id) || (myRoleCode && myRoleCode === targetRole.code)) {
        showNotification('You cannot deactivate your own role.');
        return;
      }
      setRoleToDeactivate(targetRole);
      setIsDeactivateModalOpen(true);
    } else {
      await executeStatusChange(targetRole, true);
    }
  };

  const executeStatusChange = async (targetRole, activate) => {
    setIsDeactivating(true);
    try {
      const res = activate
        ? await activateRole(targetRole.id)
        : await deactivateRole(targetRole.id);

      const updated = res?.id ? res : { ...targetRole, isActive: activate };
      setRoles((prev) => prev.map((r) => (r.id === targetRole.id ? updated : r)));
      showNotification(
        activate
          ? `Role "${targetRole.name}" has been activated.`
          : `Role "${targetRole.name}" has been deactivated.`
      );

      // Refresh current session permissions in case this affects active users
      try {
        const me = await fetchMe();
        if (me) {
          if (me.permissions) useAppStore.getState().setPermissions(me.permissions);
          if (me.user) useAppStore.getState().setCurrentUser(me.user);
        }
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('evenmore:permissions-updated'));
        }
      } catch (sessionErr) {
        console.warn('[RolesPage] Failed to refresh current session:', sessionErr);
      }
    } catch (err) {
      showNotification(`Failed to ${activate ? 'activate' : 'deactivate'} role — ${describeError(err)}`);
    } finally {
      setIsDeactivating(false);
      setIsDeactivateModalOpen(false);
      setRoleToDeactivate(null);
    }
  };

  const handleSetUserRole = async (targetUser, nextRoleId) => {
    if (!canEditUsers || savingUserId) return;
    setSavingUserId(targetUser.id);
    try {
      const updated = await adminSync.update('users', targetUser.id, { roleId: nextRoleId });
      if (!updated) return;
      setUsers((prev) => prev.map((u) => (u.id === targetUser.id ? updated : u)));
      adminSync.pull('roles').then((rows) => {
        if (Array.isArray(rows)) setRoles(rows);
      });
      if (targetUser.id === currentUser?.id) {
        try {
          const me = await fetchMe();
          if (me.user) useAppStore.getState().setCurrentUser(me.user);
        } catch {
          // ignore session refresh failure
        }
      }
      const actionLabel = nextRoleId
        ? `Assigned ${updated.name || targetUser.email} to "${activeRole?.name || 'role'}".`
        : `Removed ${updated.name || targetUser.email} from "${activeRole?.name || 'role'}".`;
      showNotification(actionLabel);
    } catch (err) {
      showNotification(`Could not update employee role — ${describeError(err)}`);
    } finally {
      setSavingUserId(null);
    }
  };

  const handleCreateNewRole = async (name, description, copyFromId) => {
    if (!name.trim()) return;
    const source = roles.find((r) => r.id === copyFromId);
    try {
      const created = await adminSync.create('roles', {
        name: name.trim(),
        description: description.trim() || undefined,
        permissions: source ? source.permissions : [],
        selectedPermissions: source ? source.permissions : [],
      });
      if (!created) return;
      setRoles((prev) => [created, ...prev]);
      setSelectedRoleId(created.id);
      setIsCreateModalOpen(false);
      showNotification(`New role "${created.name}" created. Now choose its permissions.`);
    } catch (err) {
      showNotification(`Role not created — ${describeError(err)}`);
    }
  };

  return (
    <div className="space-y-4" style={{ color: 'var(--text)' }}>
      {toastMessage && createPortal(
        <div className="fixed top-4 right-4 left-4 sm:left-auto sm:top-6 sm:right-6 z-[2147483000] bg-[#0f172a] text-white px-4 py-3 rounded-xl shadow-2xl flex items-center gap-3 border border-slate-700 animate-in fade-in slide-in-from-top-4 duration-200 pointer-events-auto">
          <CheckCircle2 size={18} className="text-emerald-400" />
          <span className="text-sm font-medium">{toastMessage}</span>
        </div>,
        document.body
      )}

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-slate-500 mb-1">
            <Link to="/crm/dashboard" className="hover:text-blue-600 transition-colors">
              Dashboard
            </Link>
            <span>&gt;</span>
            <span className="text-slate-700 font-medium">Roles</span>
          </div>
          <h1 className="text-2xl font-bold text-[#0f172a] tracking-tight">Manage Roles</h1>
          <p className="text-xs md:text-sm text-slate-500 mt-0.5">
            Create and manage user roles with granular permissions across modules.
            {planName && (
              <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-primary/10 text-primary">
                Plan: {planName}
              </span>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 sm:shrink-0">
          <AdministrationGuideButton entity="role" />
        {canManage && (
        <button
          onClick={() => setIsCreateModalOpen(true)}
          className="inline-flex items-center justify-center gap-2 bg-primary hover:bg-primary-dark text-white font-semibold text-xs h-9 px-4 rounded-xl shadow-2xs hover:shadow transition-all duration-150 active:scale-[0.99] cursor-pointer"
        >
          <Plus size={16} strokeWidth={2.4} />
          <span>Create Role</span>
        </button>
        )}
        </div>
      </div>

      <InfoBanner
        storageKey="adminRolesInfoBannerV1"
        title="Why use Roles & Permissions?"
        text="Group permissions into roles to control which modules and actions users can access. Select a role to review its permissions and keep access consistent for people with similar responsibilities."
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <KpiCard label="Total Roles" value={stats.totalRoles} icon={Users} tone="blue" loading={!rolesLoaded}>
            <div className="text-[11px] text-slate-400 mt-1">
              {stats.activeRoles} active · {stats.inactiveRoles} inactive · {stats.systemRoles} system
            </div>
        </KpiCard>

        <KpiCard label="Total Users" value={totalUsers} icon={Users} tone="emerald" loading={!rolesLoaded}>
            <div className="text-[11px] text-slate-400 mt-1">{stats.assignedUsers} assigned to a role</div>
        </KpiCard>

        <KpiCard label="Total Permissions" value={stats.totalPermissions} icon={Shield} tone="sky" loading={!catalogueLoaded}>
            <div className="text-[11px] text-slate-400 mt-1">
              {planName ? `included in ${planName} plan` : 'in the permission catalogue'}
            </div>
        </KpiCard>

        <KpiCard label="Active Modules" value={stats.activeModules} icon={Clock} tone="purple" loading={!catalogueLoaded}>
            <div className="text-[11px] text-slate-400 mt-1">permission modules</div>
        </KpiCard>
      </div>

      <div className="flex flex-col lg:flex-row items-start gap-5">
        <div className="w-full lg:w-80 xl:w-96 flex-shrink-0 bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex flex-col space-y-3.5">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900">Roles</h2>
            <span className="text-xs text-slate-400 font-medium">{roles.length} total</span>
          </div>

          <div className="relative">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="Search roles..."
              value={roleSearchQuery}
              onChange={(e) => {
                setRoleSearchQuery(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="space-y-2">
            {paginatedRoles.map((r) => {
              const isSelected = r.id === selectedRoleId;
              const isMenuOpen = openMenuRoleId === r.id;
              return (
                <div
                  key={r.id}
                  onClick={() => {
                    setSelectedRoleId(r.id);
                    setOpenMenuRoleId(null);
                  }}
                  className={`relative flex items-center justify-between p-3 rounded-2xl border transition-all cursor-pointer select-none ${
                    isSelected
                      ? 'border-[#1f6bff] bg-blue-50/20 ring-1 ring-[#1f6bff] shadow-xs'
                      : 'border-slate-100 hover:border-slate-200 hover:bg-slate-50/70'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`w-10 h-10 rounded-full flex items-center justify-center font-bold text-xs flex-shrink-0 ${
                        r.isActive === false
                          ? 'bg-slate-200 text-slate-500'
                          : roleBadgeColor(r)
                      }`}
                    >
                      {r.code}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <h4
                          className={`text-sm font-bold truncate leading-tight ${
                            r.isActive === false
                              ? 'text-slate-400 line-through'
                              : isSelected
                              ? 'text-[var(--primary)]'
                              : 'text-slate-800'
                          }`}
                        >
                          {r.name}
                        </h4>
                        {r.isActive === false && (
                          <span className="px-1.5 py-0.5 text-[11px] font-bold rounded-md bg-rose-50 text-rose-600 border border-rose-200">
                            Inactive
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-400 truncate mt-0.5">
                        {r.description}
                      </p>
                      <p className="text-[11px] text-slate-500 font-medium mt-0.5 flex flex-wrap items-center gap-x-1.5">
                        <span className="whitespace-nowrap tabular-nums">{r.userCount} {r.userCount === 1 ? 'user' : 'users'} · {(r.permissions || []).length} permissions</span>
                        {r.isSystem && <span className="text-[11px] font-semibold uppercase text-slate-400">System</span>}
                      </p>
                      {(usersByRoleId[r.id]?.length > 0) && (
                        <p className="text-[11px] text-slate-500 truncate mt-0.5" title={usersByRoleId[r.id].map((u) => u.name || u.email).join(', ')}>
                          {usersByRoleId[r.id].slice(0, 3).map((u) => u.name || u.email).join(', ')}
                          {usersByRoleId[r.id].length > 3 ? ` +${usersByRoleId[r.id].length - 3} more` : ''}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="relative role-menu-container" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpenMenuRoleId((prev) => (prev === r.id ? null : r.id));
                      }}
                      aria-label={`Actions for ${r.name}`}
                      title="More actions"
                      aria-haspopup="menu"
                      aria-expanded={isMenuOpen}
                      className={`w-8 h-8 shrink-0 rounded-lg flex items-center justify-center transition-colors ${
                        isMenuOpen
                          ? 'bg-slate-200 text-slate-800 shadow-2xs'
                          : 'text-slate-400 hover:text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <MoreVertical size={15} />
                    </button>

                    {isMenuOpen && (
                      <div className="absolute right-0 top-full mt-1.5 w-48 bg-white border border-slate-200 rounded-xl shadow-xl z-30 py-1.5 animate-in fade-in zoom-in-95 duration-150">
                        <button
                          type="button"
                          disabled={r.isActive === false}
                          title={r.isActive === false ? 'Activate role to edit' : undefined}
                          onClick={() => {
                            if (r.isActive === false) return;
                            setSelectedRoleId(r.id);
                            setOpenMenuRoleId(null);
                          }}
                          className={`w-full px-3.5 py-2 text-left text-xs font-semibold text-slate-700 flex items-center gap-2.5 transition-colors ${
                            r.isActive === false ? 'opacity-50 cursor-not-allowed' : 'hover:bg-slate-50'
                          }`}
                        >
                          <Edit2 size={14} className="text-blue-600" />
                          <span>Edit Role</span>
                        </button>

                        {canManage && (
                        <button
                          type="button"
                          onClick={() => handleDuplicateRole(r)}
                          className="w-full px-3.5 py-2 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 transition-colors"
                        >
                          <Copy size={14} className="text-amber-600" />
                          <span>Duplicate Role</span>
                        </button>
                        )}

                        {canManage && (
                        <button
                          type="button"
                          onClick={() => handleToggleRoleStatus(r)}
                          className={`w-full px-3.5 py-2 text-left text-xs font-semibold flex items-center gap-2.5 transition-colors ${
                            r.isActive !== false
                              ? 'text-amber-600 hover:bg-amber-50'
                              : 'text-emerald-600 hover:bg-emerald-50'
                          }`}
                        >
                          {r.isActive !== false ? (
                            <>
                              <PowerOff size={14} className="text-amber-500" />
                              <span>Deactivate Role</span>
                            </>
                          ) : (
                            <>
                              <CheckCircle2 size={14} className="text-emerald-500" />
                              <span>Activate Role</span>
                            </>
                          )}
                        </button>
                        )}

                        {canManage && !r.isSystem && (
                        <>
                        <div className="my-1 border-t border-slate-100" />

                        <button
                          type="button"
                          onClick={() => {
                            setRoleToDelete(r);
                            setIsDeleteModalOpen(true);
                            setOpenMenuRoleId(null);
                          }}
                          className="w-full px-3.5 py-2 text-left text-xs font-semibold text-rose-600 hover:bg-rose-50 flex items-center gap-2.5 transition-colors"
                        >
                          <Trash2 size={14} className="text-rose-500" />
                          <span>Delete Role</span>
                        </button>
                        </>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="pt-2.5 border-t border-slate-100 mt-auto overflow-hidden">
            <Pagination
              compact
              total={filteredRoles.length}
              page={currentPage}
              pageSize={pageSize}
              pageSizeOptions={[5, 10, 20, 50]}
              onPageSizeChange={(sz) => { setPageSize(sz); setCurrentPage(1); }}
              onChange={setCurrentPage}
            />
          </div>
        </div>

        <div className="flex-1 min-w-0 w-full bg-white border border-slate-200 rounded-2xl p-5 md:p-6 shadow-xs flex flex-col space-y-6">
          {rolesError ? (
            <div className="text-center py-16 text-xs text-slate-500">
              <Lock size={28} className="mx-auto text-slate-300 mb-2" />
              Roles could not be loaded. Check your connection, or whether you may manage roles.
              <div className="mt-3">
                <button type="button" onClick={() => setReloadKey((k) => k + 1)} className="btn-outline h-8 px-3 rounded-lg text-xs font-semibold cursor-pointer">
                  Retry
                </button>
              </div>
            </div>
          ) : !activeRole ? (
            <div className="text-center py-16 text-xs text-slate-400">
              {roles.length === 0 ? 'No roles yet.' : 'Select a role to view its permissions.'}
            </div>
          ) : (
          <>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-4 border-b border-slate-100 gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-blue-50 border border-blue-100 flex items-center justify-center text-[#1f6bff]">
                <FileText size={20} />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-bold text-slate-900">{canManage ? 'Edit Role' : 'View Role'}</h3>
                  {activeRole.isActive === false ? (
                    <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-rose-50 text-rose-600 border border-rose-200">
                      Inactive
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-emerald-50 text-emerald-600 border border-emerald-200">
                      Active
                    </span>
                  )}
                  {activeRole.isSystem && (
                    <span className="px-1.5 py-0.5 text-[11px] font-semibold uppercase text-slate-400 bg-slate-100 rounded-md">
                      System
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  {canEditRole
                    ? 'Configure permissions for this role'
                    : isInactive && canManage
                    ? 'Inactive roles are read-only.'
                    : "You can view this role's permissions but not change them."}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {canManage && !activeRole.isSystem && (
                <button
                  type="button"
                  onClick={() => handleToggleRoleStatus(activeRole)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                    activeRole.isActive === false
                      ? 'border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-700'
                      : 'border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-700'
                  }`}
                >
                  {activeRole.isActive === false ? (
                    <>
                      <CheckCircle2 size={14} />
                      <span>Activate Role</span>
                    </>
                  ) : (
                    <>
                      <PowerOff size={14} />
                      <span>Deactivate Role</span>
                    </>
                  )}
                </button>
              )}

              {canManage && !activeRole.isSystem && (
                <button
                  type="button"
                  onClick={() => {
                    setRoleToDelete(activeRole);
                    setIsDeleteModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-600 text-xs font-semibold transition-colors cursor-pointer"
                >
                  <Trash2 size={14} />
                  <span>Delete Role</span>
                </button>
              )}
            </div>
          </div>

          {isInactive && (
            <div
              role="status"
              className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-800"
            >
              <PowerOff size={14} className="mt-0.5 shrink-0" />
              <span>This role is inactive. Activate it to edit details, permissions, or assigned employees.</span>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Role Name <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                value={editingRoleName}
                disabled={!canEditRole || activeRole.isSystem}
                onChange={(e) => setEditingRoleName(e.target.value)}
                placeholder="e.g. Employee"
                className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs md:text-sm text-slate-800 font-medium focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-70"
              />
              <p className="text-[11px] text-slate-400 mt-1">
                Role name will be displayed across the system. Code: <span className="font-mono">{activeRole.code}</span>
              </p>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Description</label>
              <input
                type="text"
                value={editingDescription}
                disabled={!canEditRole}
                onChange={(e) => setEditingDescription(e.target.value)}
                placeholder="What this role is for"
                className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs md:text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-70"
              />
            </div>
          </div>

          {canViewUsers && (
            <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Users size={15} className="text-slate-500" />
                  <h4 className="text-xs font-bold text-slate-800">
                    Assigned Employees ({activeRoleUsers.length})
                  </h4>
                </div>
                {canEditUsers && (
                  <button
                    type="button"
                    disabled={isInactive}
                    title={isInactive ? 'Activate role to edit' : undefined}
                    onClick={() => {
                      if (isInactive) return;
                      setEmployeeSearch('');
                      setIsAssignModalOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <Edit2 size={12} className="text-blue-600" />
                    <span>Edit Employees</span>
                  </button>
                )}
              </div>

              {activeRoleUsers.length === 0 ? (
                <p className="text-xs text-slate-400">No employees assigned to this role yet.</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {activeRoleUsers.map((u) => (
                    <span
                      key={u.id}
                      className="inline-flex items-center gap-1.5 pl-2.5 pr-2 py-1 rounded-lg bg-white border border-slate-200 text-xs text-slate-700 shadow-2xs"
                    >
                      <span className="font-semibold text-slate-800">{u.name || u.email}</span>
                      {u.email && u.name && (
                        <span className="text-[11px] text-slate-400 hidden sm:inline">({u.email})</span>
                      )}
                      {canEditUsers && !isInactive && (
                        <button
                          type="button"
                          disabled={savingUserId === u.id}
                          onClick={() => handleSetUserRole(u, null)}
                          title={`Remove ${u.name || u.email} from ${activeRole.name}`}
                          aria-label={`Remove ${u.name || u.email} from ${activeRole.name}`}
                          className="ml-0.5 p-0.5 rounded hover:bg-rose-50 text-slate-400 hover:text-rose-600 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <X size={12} />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {catalogueLoaded ? (
            <PermissionPicker
              modules={catalogue}
              selected={editingPermissions}
              onChange={setEditingPermissions}
              readOnly={!canEditRole}
            />
          ) : (
            <div className="text-center py-10 text-xs text-slate-400">Loading permissions…</div>
          )}

          {canManage && (
          <div className="flex flex-wrap lg:flex-nowrap items-center justify-end gap-3 pt-4 border-t border-slate-100">
            {isDirty && <span className="text-[11px] font-semibold text-amber-600 mr-auto">Unsaved changes</span>}
            <button
              onClick={handleCancelChanges}
              disabled={!isDirty || isSaving || isInactive}
              className="px-4 h-9 border border-border bg-card hover:bg-card-hover text-text rounded-xl text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              onClick={handleUpdateRole}
              disabled={!isDirty || isSaving || isInactive}
              title={isInactive ? 'Activate role to edit' : undefined}
              className="px-4 h-9 bg-primary hover:bg-primary-dark text-white rounded-xl text-xs font-semibold shadow-2xs hover:shadow transition-all active:scale-[0.99] cursor-pointer disabled:opacity-50"
            >
              {isSaving ? 'Saving…' : 'Update Role'}
            </button>
          </div>
          )}
          </>
          )}
        </div>
      </div>

      {isDeleteModalOpen && (roleToDelete || activeRole) && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
          <div {...deleteDialog.dialogProps} className="bg-white rounded-2xl max-w-md w-full p-4 sm:p-6 shadow-2xl border border-slate-100 max-h-[95vh] overflow-y-auto">
            <div className="flex items-center gap-3 text-rose-600 mb-3">
              <div className="w-10 h-10 rounded-full bg-rose-100 flex items-center justify-center">
                <AlertTriangle size={20} />
              </div>
              <h3 id={deleteDialog.titleId} className="text-base font-bold text-slate-900">Delete Role?</h3>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              Are you sure you want to delete the <strong>{(roleToDelete || activeRole).name}</strong> role?
              Users currently assigned to this role will lose their permission scope.
            </p>

            <div className="flex flex-wrap lg:flex-nowrap items-center justify-end gap-2 mt-6 pt-3 border-t border-slate-100 text-xs">
              <button
                type="button"
                onClick={() => {
                  setIsDeleteModalOpen(false);
                  setRoleToDelete(null);
                }}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteRole}
                className="px-5 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl font-semibold shadow-xs"
              >
                Yes, Delete Role
              </button>
            </div>
          </div>
        </div>
      )}

      {isAssignModalOpen && activeRole && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={() => { if (!savingUserId) { setIsAssignModalOpen(false); setEmployeeSearch(''); } }}
        >
          <div
            ref={assignDialog.ref}
            role="dialog"
            aria-modal="true"
            aria-labelledby={assignDialog.titleId}
            tabIndex={-1}
            className="bg-white border border-slate-200 rounded-2xl w-full max-w-lg p-6 shadow-2xl animate-in fade-in zoom-in-95 duration-200 flex flex-col max-h-[80vh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <h3 id={assignDialog.titleId} className="text-base font-bold text-slate-900">
                  Manage Employees — {activeRole.name}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Assign or remove employees for this role.
                </p>
              </div>
              <button
                type="button"
                onClick={() => { if (!savingUserId) { setIsAssignModalOpen(false); setEmployeeSearch(''); } }}
                aria-label="Close"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <div className="relative my-3">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={employeeSearch}
                onChange={(e) => setEmployeeSearch(e.target.value)}
                placeholder="Search employees by name, email, or role..."
                className="w-full pl-8 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div className="overflow-y-auto divide-y divide-slate-100 flex-1 min-h-0 pr-1">
              {filteredModalUsers.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-400">No employees match your search.</p>
              ) : (
                filteredModalUsers.map((u) => {
                  const inThisRole = String(u.roleId) === String(activeRole.id);
                  const isSavingThis = savingUserId === u.id;
                  return (
                    <div key={u.id} className="py-2.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-800 truncate">
                          {u.name || u.email}
                        </div>
                        <div className="text-[11px] text-slate-400 truncate">
                          {u.email}{u.role && !inThisRole ? ` · Current: ${u.role}` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={Boolean(savingUserId)}
                        onClick={() => handleSetUserRole(u, inThisRole ? null : activeRole.id)}
                        className={`shrink-0 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                          inThisRole
                            ? 'bg-rose-50 text-rose-600 border border-rose-200 hover:bg-rose-100'
                            : 'bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-100'
                        }`}
                      >
                        {isSavingThis ? 'Saving…' : inThisRole ? 'Remove' : 'Assign'}
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            <div className="flex justify-end pt-3 mt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => { if (!savingUserId) { setIsAssignModalOpen(false); setEmployeeSearch(''); } }}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {isDeactivateModalOpen && roleToDeactivate && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
          <div {...deactivateDialog.dialogProps} className="bg-white rounded-2xl max-w-md w-full p-4 sm:p-6 shadow-2xl border border-slate-100 max-h-[95vh] overflow-y-auto">
            <div className="flex items-center gap-3 text-amber-600 mb-3">
              <div className="w-10 h-10 rounded-full bg-amber-100 flex items-center justify-center">
                <AlertTriangle size={20} />
              </div>
              <h3 id={deactivateDialog.titleId} className="text-base font-bold text-slate-900">Deactivate Role?</h3>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              Are you sure you want to deactivate the <strong>{roleToDeactivate.name}</strong> role?
            </p>
            {Number(roleToDeactivate.userCount) > 0 ? (
              <div className="mt-3 p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 leading-relaxed">
                <strong>Notice:</strong> This role currently has{' '}
                <span className="font-bold">{roleToDeactivate.userCount} assigned {roleToDeactivate.userCount === 1 ? 'user' : 'users'}</span>.
                Deactivating it will suspend role-based module permissions for these users until reactivated.
              </div>
            ) : (
              <p className="text-xs text-slate-500 mt-2 leading-relaxed">
                Deactivating this role will prevent it from being assigned to users and disable its permissions.
              </p>
            )}

            <div className="flex flex-wrap lg:flex-nowrap items-center justify-end gap-2 mt-6 pt-3 border-t border-slate-100 text-xs">
              <button
                type="button"
                onClick={() => {
                  setIsDeactivateModalOpen(false);
                  setRoleToDeactivate(null);
                }}
                disabled={isDeactivating}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => executeStatusChange(roleToDeactivate, false)}
                disabled={isDeactivating}
                className="px-5 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl font-semibold shadow-xs flex items-center gap-1.5 disabled:opacity-60"
              >
                <PowerOff size={14} />
                <span>{isDeactivating ? 'Deactivating…' : 'Yes, Deactivate Role'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {isAssignModalOpen && activeRole && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={() => { if (!savingUserId) { setIsAssignModalOpen(false); setEmployeeSearch(''); } }}
        >
          <div
            ref={assignDialog.ref}
            role="dialog"
            aria-modal="true"
            aria-labelledby={assignDialog.titleId}
            tabIndex={-1}
            className="bg-white border border-slate-200 rounded-2xl w-full max-w-lg p-6 shadow-2xl animate-in fade-in zoom-in-95 duration-200 flex flex-col max-h-[80vh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <h3 id={assignDialog.titleId} className="text-base font-bold text-slate-900">
                  Manage Employees — {activeRole.name}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Assign or remove employees for this role.
                </p>
              </div>
              <button
                type="button"
                onClick={() => { if (!savingUserId) { setIsAssignModalOpen(false); setEmployeeSearch(''); } }}
                aria-label="Close"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <div className="relative my-3">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={employeeSearch}
                onChange={(e) => setEmployeeSearch(e.target.value)}
                placeholder="Search employees by name, email, or role..."
                className="w-full pl-8 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div className="overflow-y-auto divide-y divide-slate-100 flex-1 min-h-0 pr-1">
              {filteredModalUsers.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-400">No employees match your search.</p>
              ) : (
                filteredModalUsers.map((u) => {
                  const inThisRole = String(u.roleId) === String(activeRole.id);
                  const isSavingThis = savingUserId === u.id;
                  return (
                    <div key={u.id} className="py-2.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-800 truncate">
                          {u.name || u.email}
                        </div>
                        <div className="text-[11px] text-slate-400 truncate">
                          {u.email}{u.role && !inThisRole ? ` · Current: ${u.role}` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={Boolean(savingUserId)}
                        onClick={() => handleSetUserRole(u, inThisRole ? null : activeRole.id)}
                        className={`shrink-0 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                          inThisRole
                            ? 'bg-rose-50 text-rose-600 border border-rose-200 hover:bg-rose-100'
                            : 'bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-100'
                        }`}
                      >
                        {isSavingThis ? 'Saving…' : inThisRole ? 'Remove' : 'Assign'}
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            <div className="flex justify-end pt-3 mt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => { if (!savingUserId) { setIsAssignModalOpen(false); setEmployeeSearch(''); } }}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {isCreateModalOpen && (
        <CreateRoleModal
          roles={roles}
          onClose={() => setIsCreateModalOpen(false)}
          onCreate={handleCreateNewRole}
        />
      )}
    </div>
  );
}

function CreateRoleModal({ roles, onClose, onCreate }) {
  const [roleName, setRoleName] = useState('');
  const [description, setDescription] = useState('');
  const [copyFromId, setCopyFromId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const createDialog = useDialogA11y(true, () => { if (!submitting) onClose(); });

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!roleName.trim() || submitting) return;
    setSubmitting(true);
    try {
      await onCreate(roleName, description, copyFromId);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
      <div {...createDialog.dialogProps} className="bg-white rounded-2xl max-w-md w-full p-4 sm:p-6 shadow-2xl border border-slate-100 max-h-[95vh] overflow-y-auto">
        <div className="flex items-center justify-between pb-3 border-b border-slate-100">
          <h3 id={createDialog.titleId} className="text-base font-bold text-slate-900">Create New Role</h3>
          <button
            onClick={onClose}
            aria-label="Close"
            title="Close"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 mt-4 text-xs">
          <div>
            <label className="block font-semibold text-slate-700 mb-1">
              Role Name <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              required
              placeholder="e.g. Regional Sales Lead"
              value={roleName}
              onChange={(e) => setRoleName(e.target.value)}
              className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div>
            <label className="block font-semibold text-slate-700 mb-1">Description</label>
            <textarea
              rows={3}
              placeholder="Describe access boundaries..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div>
            <label className="block font-semibold text-slate-700 mb-1">Start with permissions from</label>
            <select
              value={copyFromId}
              onChange={(e) => setCopyFromId(e.target.value)}
              className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">No permissions (choose them next)</option>
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} ({(r.permissions || []).length} permissions)
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-semibold"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2 bg-[#1f6bff] hover:bg-blue-700 text-white rounded-xl font-semibold shadow-xs disabled:opacity-60"
            >
              {submitting ? 'Creating…' : 'Create Role'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default RolesPage;
