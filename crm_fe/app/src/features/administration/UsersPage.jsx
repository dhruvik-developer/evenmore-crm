import Pagination from '../../components/ui/Pagination';
import InfoBanner from '../../components/ui/InfoBanner';
import AdministrationGuideButton from './AdministrationGuideButton';
import KpiCard from '../../components/ui/KpiCard';
import React, { useState, useMemo, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import {
  adminSync,
  activateUser,
  deactivateUser,
  setUserPermissions,
  pullUserPermissions,
  pullPermissionCatalogue,
  describeError,
} from '../../services/adminSync';
import { useAppStore } from '../../stores/appStore';
import { useCrmStore } from '../../stores/crmStore';
import { isTenantAdmin, isFeatureEnabled } from '../../utils/navAccess';
import { PermissionPicker, permissionLabels } from './PermissionPicker';
import { validateEmail, validatePhone } from '../../utils/validators';
import DepartmentSelect, { useDepartmentNames } from './departments/DepartmentSelect';
import { useERP } from '../../context/ERPContext';
import { useDialogA11y } from '../../hooks/useDialogA11y';
import { formatDisplayDate, formatDisplayDateTime } from '../../utils/dateUtils';
import RenewPlanModal from '../../components/common/RenewPlanModal';
import {
  Users,
  UserCheck,
  UserX,
  Shield,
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
  Check,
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
  ShieldCheck,
  Eye,
  EyeOff,
  AlertTriangle,
} from 'lucide-react';

const DEFAULT_USERS_PER_PAGE = 16;

/**
 * A random temporary password from the browser's CSPRNG. A guessable pattern
 * ("Password@" + 3 digits) is a few hundred tries from an account takeover.
 */
function generateTempPassword(length = 16) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789@#$%&*!';
  const bytes = new Uint32Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (n) => alphabet[n % alphabet.length]).join('');
}

/**
 * Case-insensitive contains, safe on a field the server left unset — a user can
 * exist before they have been given a role, a department or an employee number.
 */
function matches(value, query) {
  if (!query) return false;
  return String(value || '').toLowerCase().includes(query);
}

/**
 * Tailwind classes for a role chip. The colour is derived from the role name so
 * a role added on the server gets a stable chip without a frontend change.
 */
const ROLE_BADGE_STYLES = [
  'bg-blue-50 text-blue-700 border-blue-200',
  'bg-violet-50 text-violet-700 border-violet-200',
  'bg-emerald-50 text-emerald-700 border-emerald-200',
  'bg-amber-50 text-amber-700 border-amber-200',
  'bg-rose-50 text-rose-700 border-rose-200',
  'bg-cyan-50 text-cyan-700 border-cyan-200',
  'bg-indigo-50 text-indigo-700 border-indigo-200',
];

function getRoleBadgeStyle(role) {
  const key = String(role || '');
  if (!key) return 'bg-slate-100 text-slate-600 border-slate-200';
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) | 0;
  return ROLE_BADGE_STYLES[Math.abs(hash) % ROLE_BADGE_STYLES.length];
}

/**
 * The person's initials in a coloured circle. Users carry no photo here, so
 * there is never a broken image or a call to an outside avatar service.
 */
function UserInitials({ name, className = 'w-12 h-12 text-sm' }) {
  const initials = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0])
    .join('')
    .toUpperCase();
  return (
    <div
      aria-hidden="true"
      className={`${className} rounded-full flex items-center justify-center font-bold ring-2 ring-slate-100 shadow-xs flex-shrink-0 border ${getRoleBadgeStyle(name)}`}
    >
      {initials || <User size={18} />}
    </div>
  );
}

/**
 * Clean contained dropdown select to replace native <select> in forms.
 * Prevents OS-level popups escaping the modal/form window into outer space.
 */
/** When someone joined: their joining date, else when the login was made. */
const joinedOn = (user) => formatDisplayDate(user?.joinedDate || user?.createdAt);

function CustomFormSelect({
  label,
  required = false,
  value,
  onChange,
  options = [],
  placeholder = 'Select an option',
  helperText,
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const containerRef = useRef(null);

  useEffect(() => {
    function handleClickOutside(e) {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setIsOpen(false);
      }
    }
    function handleKeyDown(e) {
      if (e.key === 'Escape') setIsOpen(false);
    }
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('keydown', handleKeyDown);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const selectedOption = options.find((opt) => String(opt.value) === String(value));

  const filteredOptions = useMemo(() => {
    if (!search || !search.trim()) return options;
    const q = search.toLowerCase().trim();
    return options.filter((opt) => String(opt.label || '').toLowerCase().includes(q));
  }, [options, search]);

  return (
    <div ref={containerRef} className="relative">
      {label && (
        <label className="block font-semibold text-slate-700 mb-1">
          {label} {required && <span className="text-rose-500">*</span>}
        </label>
      )}
      <button
        type="button"
        onClick={() => {
          setIsOpen((prev) => !prev);
          setSearch('');
        }}
        className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between text-left focus:outline-none focus:ring-2 focus:ring-blue-500 hover:bg-slate-100/50 transition-colors text-xs"
      >
        <span className={`truncate ${selectedOption && selectedOption.value !== '' ? 'text-slate-800 font-medium' : 'text-slate-400'}`}>
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown
          size={15}
          className={`text-slate-400 shrink-0 ml-1.5 transition-transform duration-150 ${isOpen ? 'rotate-180 text-blue-500' : ''}`}
        />
      </button>

      {isOpen && (
        <div className="absolute left-0 right-0 top-full mt-1 z-50 bg-white border border-slate-200 rounded-xl shadow-xl max-h-52 overflow-y-auto py-1 text-xs">
          {options.length > 7 && (
            <div className="p-1.5 border-b border-slate-100 sticky top-0 bg-white z-10">
              <div className="relative">
                <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  placeholder="Search..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onClick={(e) => e.stopPropagation()}
                  className="w-full pl-7 pr-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-blue-500"
                  autoFocus
                />
              </div>
            </div>
          )}
          {filteredOptions.length > 0 ? (
            filteredOptions.map((opt) => {
              const isSelected = String(value) === String(opt.value);
              return (
                <div
                  key={String(opt.value)}
                  onClick={() => {
                    onChange(opt.value);
                    setIsOpen(false);
                  }}
                  className={`px-3 py-2 flex items-center justify-between cursor-pointer transition-colors ${
                    isSelected
                      ? 'bg-blue-50 text-blue-700 font-semibold'
                      : 'text-slate-700 hover:bg-slate-50 hover:text-blue-600'
                  }`}
                >
                  <span className="truncate">{opt.label}</span>
                  {isSelected && <Check size={14} className="text-blue-600 shrink-0 ml-2" />}
                </div>
              );
            })
          ) : (
            <div className="px-3 py-2 text-slate-400 text-center">No matching options</div>
          )}
        </div>
      )}
      {helperText && <p className="text-[11px] text-slate-400 mt-1">{helperText}</p>}
    </div>
  );
}

/** Roles from `/admin/roles/`; the value is the role id the API writes. */
function RoleSelect({ value, onChange, roles, currentName, required = true }) {
  const known = roles.some((r) => String(r.id) === String(value));
  const options = [
    { value: '', label: roles.length ? 'Select a role / position' : 'No roles available' },
    ...(value && !known ? [{ value, label: currentName || 'Current role' }] : []),
    ...roles.map((r) => ({
      value: r.id,
      label: r.isActive === false ? `${r.name} (Inactive)` : r.name,
      disabled: r.isActive === false && String(r.id) !== String(value),
    })),
  ];
  return (
    <CustomFormSelect
      label="Role / Position"
      required={required}
      value={value || ''}
      onChange={onChange}
      options={options}
      placeholder={roles.length ? 'Select a role / position' : 'No roles available'}
    />
  );
}


/** Select an existing internal user as Reporting Manager (`reportingManagerId`). */
function ReportingManagerSelect({ value, onChange, users, excludeUserId }) {
  const options = [
    { value: '', label: 'None' },
    ...users
      .filter((u) => !u.isCustomer && (!excludeUserId || String(u.id) !== String(excludeUserId)))
      .map((u) => ({
        value: u.id,
        label: u.role ? `${u.name} (${u.role})` : u.name,
      })),
  ];
  return (
    <CustomFormSelect
      label="Reporting Manager"
      value={value || ''}
      onChange={onChange}
      options={options}
      placeholder="Select reporting manager"
    />
  );
}

export function UsersPage() {
  const [showRenewModal, setShowRenewModal] = useState(false);
  // ── Customer Parties from ERP Context ─────────────────────────
  const { parties = [], customers = [] } = useERP();
  const customerParties = useMemo(() => {
    const list = [];
    const seen = new Set();
    customers.forEach((c) => {
      if (c.id && !seen.has(String(c.id))) {
        seen.add(String(c.id));
        list.push(c);
      }
    });
    parties.forEach((p) => {
      const isCust = p.type === 'Customer' || p.type === 'Both' || !p.type;
      if (isCust && p.id && !seen.has(String(p.id))) {
        seen.add(String(p.id));
        list.push(p);
      }
    });
    return list;
  }, [customers, parties]);

  // ── Users, from /admin/users/ ────────────────────────────────
  const [users, setUsers] = useState([]);
  // Until the first answer the KPI tiles show a placeholder, not "0" (BUG-022).
  const [usersLoaded, setUsersLoaded] = useState(false);
  const [usersError, setUsersError] = useState(false);
  const [usersReloadKey, setUsersReloadKey] = useState(0);

  // Only `manage_roles` may change per-user permissions; the server enforces
  // it, the screen just doesn't offer an editor that can only fail.
  const currentUser = useAppStore((s) => s.currentUser);
  const planFeatures = useAppStore((s) => s.planFeatures);
  const tenantSubscription = useAppStore((s) => s.tenantSubscription);
  const isAdmin = isTenantAdmin(currentUser);
  const grantedPermissions = useAppStore((s) => s.permissions) || [];
  const hasAdminPlan = Boolean(currentUser?.isSuperuser || isFeatureEnabled('/administration/users', planFeatures));
  const hasRolesPlan = Boolean(currentUser?.isSuperuser || isFeatureEnabled('/administration/roles', planFeatures));
  const canReadAdminUsers = hasAdminPlan && Boolean(
    currentUser?.isSuperuser ||
    isAdmin ||
    grantedPermissions.includes('view_users') ||
    grantedPermissions.includes('manage_users')
  );
  const canReadAdminRoles = hasRolesPlan && Boolean(
    currentUser?.isSuperuser ||
    isAdmin ||
    grantedPermissions.includes('view_roles') ||
    grantedPermissions.includes('manage_roles')
  );
  const canManageRoles = hasRolesPlan && isAdmin && grantedPermissions.includes('manage_roles');
  // A tenant admin (or anyone granted `create_staff`) adds their own
  // employees. The server enforces the permission and the plan's seat limit.
  const canCreateStaff = hasAdminPlan && Boolean(
    currentUser?.isSuperuser || grantedPermissions.includes('create_staff')
  );
  const canEditStaff = Boolean(
    currentUser?.isSuperuser || isAdmin || grantedPermissions.includes('edit_staff')
  );
  const canResetStaffPassword = Boolean(
    currentUser?.isSuperuser || isAdmin || grantedPermissions.includes('reset_staff_password')
  );
  const canDeleteStaff = Boolean(
    currentUser?.isSuperuser || isAdmin || grantedPermissions.includes('delete_staff')
  );

  // The permission catalogue the server will actually enforce.
  const [permissionModules, setPermissionModules] = useState([]);
  const permissionLabelMap = useMemo(() => permissionLabels(permissionModules), [permissionModules]);
  useEffect(() => {
    if (!canReadAdminRoles) return undefined;
    let cancelled = false;
    pullPermissionCatalogue().then((modules) => {
      if (!cancelled && modules) setPermissionModules(modules);
    });
    return () => { cancelled = true; };
  }, [canReadAdminRoles]);

  // Roles for the user form and the filters -- from the server, so a role
  // added there appears here as-is.
  const [roles, setRoles] = useState([]);
  useEffect(() => {
    if (!canReadAdminRoles) return undefined;
    let cancelled = false;
    adminSync.pull('roles').then((rows) => {
      if (!cancelled && rows) setRoles(rows);
    });
    return () => { cancelled = true; };
  }, [canReadAdminRoles]);

  useEffect(() => {
    let cancelled = false;
    setUsersError(false);
    if (!canReadAdminUsers) {
      setUsersLoaded(true);
      if (currentUser) {
        setUsers([currentUser]);
        setSelectedUserId((current) => current || currentUser.id || null);
      }
      return undefined;
    }
    adminSync.pull('users').then((rows) => {
      if (cancelled) return;
      setUsersLoaded(true);
      if (!rows) {
        if (!isAdmin && currentUser) {
          setUsers([currentUser]);
          setSelectedUserId((current) => current || currentUser.id || null);
          return;
        }
        setUsersError(true);
        return;
      }
      setUsers(rows);
      setSelectedUserId((current) => current || rows[0]?.id || null);
    });
    return () => { cancelled = true; };
  }, [usersReloadKey, isAdmin, currentUser]);

  // ── State for Filter & Search ────────────────────────────────
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedRole, setSelectedRole] = useState('All Roles');
  const [selectedDepartment, setSelectedDepartment] = useState('All Departments');
  const [selectedStatus, setSelectedStatus] = useState('All Status');
  const [viewMode, setViewMode] = useState('grid');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_USERS_PER_PAGE);

  // ── Selected User for Side Drawer ────────────────────────────
  const [selectedUserId, setSelectedUserId] = useState(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(true);

  // ── Modals State ─────────────────────────────────────────────
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [createModalError, setCreateModalError] = useState('');
  const [editModalError, setEditModalError] = useState('');
  const [isPermissionsModalOpen, setIsPermissionsModalOpen] = useState(false);
  const [isResetPasswordModalOpen, setIsResetPasswordModalOpen] = useState(false);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [userToModify, setUserToModify] = useState(null);
  // role="dialog", aria-labelledby and Escape for each modal (BUG-081).
  const createDialog = useDialogA11y(isCreateModalOpen, () => { setIsCreateModalOpen(false); setCreateModalError(''); });
  const editDialog = useDialogA11y(isEditModalOpen, () => { setIsEditModalOpen(false); setEditModalError(''); });
  const permissionsDialog = useDialogA11y(isPermissionsModalOpen, () => setIsPermissionsModalOpen(false));
  const resetDialog = useDialogA11y(isResetPasswordModalOpen, () => setIsResetPasswordModalOpen(false));
  const deleteDialog = useDialogA11y(isDeleteModalOpen, () => setIsDeleteModalOpen(false));
  const createFormRef = useRef(null);

  // ── Form State for Create / Edit ─────────────────────────────
  const [userForm, setUserForm] = useState({
    name: '',
    email: '',
    phone: '',
    roleId: '',
    partyId: '',
    department: '',
    status: 'Active',
    reportingManagerId: '',
    permissions: [],
    dateOfBirth: '',
  });
  // Inline error under the Phone Number field (create + edit modals).
  const [phoneError, setPhoneError] = useState('');
  // Inline error under the Email Address field (create + edit modals).
  const [emailError, setEmailError] = useState('');
  // The role's own permissions, so the modal can save the difference.
  const [rolePermissions, setRolePermissions] = useState([]);
  const [permissionsLoading, setPermissionsLoading] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // ── Password Reset & Visibility State ────────────────────────
  const [showCreatePassword, setShowCreatePassword] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [passwordSuccess, setPasswordSuccess] = useState(false);

  // ── Notification toast ───────────────────────────────────────
  const [toastMessage, setToastMessage] = useState(null);
  const showNotification = (msg) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  // ── Active User in Detail Drawer ─────────────────────────────
  const activeUser = useMemo(() => {
    return users.find((u) => u.id === selectedUserId) || users[0] || null;
  }, [users, selectedUserId]);

  // ── Dynamic Roles & Departments list for Dropdowns ───────────
  const uniqueRoles = useMemo(() => {
    const set = new Set([...roles.map((r) => r.name), ...users.map((u) => u.role)].filter(Boolean));
    return ['All Roles', ...Array.from(set)];
  }, [roles, users]);

  // Departments already on users, merged with Administration -> Departments
  // (so a department created before anyone joins it is still offered).
  const userDepartments = useMemo(
    () => users.map((u) => u.department).filter(Boolean),
    [users]
  );
  const departmentSuggestions = useDepartmentNames({ includeRoster: false, extra: userDepartments });

  const uniqueDepartments = useMemo(() => {
    return ['All Departments', ...departmentSuggestions];
  }, [departmentSuggestions]);

  // ── Filtering Logic ──────────────────────────────────────────
  const filteredUsers = useMemo(() => {
    return users.filter((u) => {
      const q = searchQuery.trim().toLowerCase();
      const matchesSearch =
        !q ||
        matches(u.name, q) ||
        matches(u.email, q) ||
        matches(u.role, q) ||
        matches(u.department, q);

      const matchesRole = selectedRole === 'All Roles' || u.role === selectedRole;
      const matchesDept = selectedDepartment === 'All Departments' || u.department === selectedDepartment;
      const matchesStatus = selectedStatus === 'All Status' || u.status === selectedStatus;

      return matchesSearch && matchesRole && matchesDept && matchesStatus;
    });
  }, [users, searchQuery, selectedRole, selectedDepartment, selectedStatus]);

  // ── Pagination Calculation ───────────────────────────────────
  const totalPages = Math.max(1, Math.ceil(filteredUsers.length / pageSize));
  const paginatedUsers = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredUsers.slice(start, start + pageSize);
  }, [filteredUsers, currentPage, pageSize]);

  const startCount = filteredUsers.length === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const endCount = Math.min(currentPage * pageSize, filteredUsers.length);

  // ── Stats Summary Calculation ────────────────────────────────
  const stats = useMemo(() => {
    const total = users.length;
    const active = users.filter((u) => u.status === 'Active').length;
    const inactive = users.filter((u) => u.status === 'Inactive').length;
    const admins = users.filter(
      (u) =>
        Boolean(u.isAdmin || u.isSuperuser) ||
        matches(u.role, 'admin') ||
        matches(u.role, 'super') ||
        matches(u.role, 'director') ||
        matches(u.roleCode, 'SA') ||
        matches(u.roleCode, 'AD') ||
        matches(u.department, 'executive') ||
        (Array.isArray(u.permissions) && (u.permissions.includes('menu_admin') || u.permissions.includes('manage_roles')))
    ).length;
    return { total, active, inactive, admins };
  }, [users]);

  // ── Handlers ─────────────────────────────────────────────────
  const handleResetFilters = () => {
    setSearchQuery('');
    setSelectedRole('All Roles');
    setSelectedDepartment('All Departments');
    setSelectedStatus('All Status');
    setCurrentPage(1);
  };

  useEffect(() => {
    setCurrentPage(1);
  }, [pageSize]);

  const handleCardClick = (user) => {
    setSelectedUserId(user.id);
    setIsDrawerOpen(true);
  };

  const openCreateModal = () => {
    setCreateModalError('');
    setPhoneError('');
    setEmailError('');
    setShowCreatePassword(false);
    setUserForm({
      name: '',
      email: '',
      phone: '+91 ',
      roleId: '',
      partyId: '',
      department: '',
      status: 'Active',
      reportingManagerId: '',
      password: '',
      permissions: [],
      dateOfBirth: '',
    });
    setIsCreateModalOpen(true);
  };

  // The modal scrolls; bring a validation message into view (BUG-052).
  useEffect(() => {
    if (!createModalError) return;
    createFormRef.current?.querySelector('[data-form-error]')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [createModalError]);

  const handleCreateSubmit = async (e) => {
    e.preventDefault();
    if (isSubmitting) return;
    setCreateModalError('');

    const totalAllowed = tenantSubscription?.totalAllowedUsers || 0;
    const currentSeats = usersLoaded ? stats.active : (tenantSubscription?.activeUsers ?? stats.active);
    if (totalAllowed > 0 && currentSeats >= totalAllowed) {
      const msg = `User seat limit reached (${currentSeats}/${totalAllowed}). Upgrade your plan or add extra seats.`;
      setCreateModalError(msg);
      showNotification(msg);
      return;
    }

    if (!userForm.name || !userForm.name.trim()) {
      const msg = 'Full Name is required.';
      setCreateModalError(msg);
      showNotification(msg);
      return;
    }

    if (!userForm.email || !userForm.email.trim()) {
      const msg = 'Email Address is required.';
      setEmailError(msg);
      setCreateModalError(msg);
      showNotification(msg);
      return;
    }

    const emailRes = validateEmail(userForm.email, true);
    if (!emailRes.isValid) {
      setEmailError(emailRes.message);
      setCreateModalError(emailRes.message);
      showNotification(emailRes.message);
      return;
    }
    setEmailError('');

    if (!userForm.phone || !userForm.phone.trim() || userForm.phone.trim() === '+91') {
      const msg = 'Phone Number is required.';
      setPhoneError(msg);
      setCreateModalError(msg);
      showNotification(msg);
      return;
    }

    const phoneRes = validatePhone(userForm.phone, true);
    if (!phoneRes.isValid) {
      setPhoneError(phoneRes.message);
      setCreateModalError(phoneRes.message);
      showNotification(phoneRes.message);
      return;
    }
    setPhoneError('');

    if (!userForm.roleId) {
      const msg = 'Role / Position is required.';
      setCreateModalError(msg);
      showNotification(msg);
      return;
    }

    if (!userForm.password || !userForm.password.trim()) {
      const msg = 'Password is required.';
      setCreateModalError(msg);
      showNotification(msg);
      return;
    }

    if (userForm.password.trim().length < 6) {
      const msg = 'Password must be at least 6 characters.';
      setCreateModalError(msg);
      showNotification(msg);
      return;
    }

    const selRole = roles.find((r) => String(r.id) === String(userForm.roleId));
    const isCustomerRole = Boolean(
      selRole?.code === 'CU' ||
      String(selRole?.name || '').toLowerCase().includes('customer') ||
      userForm.partyId
    );

    let newUser;
    setIsSubmitting(true);
    try {
      newUser = await adminSync.create('users', {
        name: userForm.name.trim(),
        email: emailRes.cleanValue,
        phone: phoneRes.cleanValue || userForm.phone.trim(),
        roleId: userForm.roleId,
        partyId: isCustomerRole ? userForm.partyId : undefined,
        department: (userForm.department || '').trim() || undefined,
        status: userForm.status || 'Active',
        reportingManagerId: !isCustomerRole ? (userForm.reportingManagerId || null) : undefined,
        // Password is required in UI so accounts work even when SMTP is not configured.
        password: userForm.password,
      });
    } catch (err) {
      const rawEmailErr = err?.payload?.field_errors?.email;
      const emailErrMsg = Array.isArray(rawEmailErr) ? rawEmailErr[0] : rawEmailErr;
      if (emailErrMsg) setEmailError(String(emailErrMsg));
      const msg = `User not created — ${describeError(err)}`;
      setCreateModalError(msg);
      showNotification(msg);
      return;
    } finally {
      setIsSubmitting(false);
    }
    if (!newUser) return;

    setUsers((prev) => [newUser, ...prev]);
    setSelectedUserId(newUser.id);
    setIsCreateModalOpen(false);
    setCreateModalError('');
    showNotification(`User "${newUser.name}" successfully created!`);
  };

  const openEditModal = (user) => {
    setEditModalError('');
    setPhoneError('');
    setEmailError('');
    const target = user || activeUser;
    if (!target) return;
    setUserToModify(target);
    setUserForm({
      name: target.name,
      email: target.email,
      phone: target.phone,
      roleId: target.roleId || '',
      department: target.department || '',
      status: target.status,
      // Keep the linked customer: the save sends partyId, and an absent
      // value used to unlink the customer login on every edit.
      partyId: target.partyId || '',
      reportingManagerId: target.reportingManagerId || '',
      permissions: target.permissions || [],
      dateOfBirth: target.dateOfBirth || '',
    });
    setIsEditModalOpen(true);
  };

  const handleEditSubmit = async (e) => {
    e.preventDefault();
    if (!userToModify || isSubmitting) return;
    setEditModalError('');

    const emailRes = validateEmail(userForm.email, true);
    if (!emailRes.isValid) {
      setEmailError(emailRes.message);
      setEditModalError(emailRes.message);
      showNotification(emailRes.message);
      return;
    }
    setEmailError('');

    const editPhone = validatePhone(userForm.phone);
    if (!editPhone.isValid) {
      setPhoneError(editPhone.message);
      setEditModalError(editPhone.message);
      showNotification(editPhone.message);
      return;
    }
    setPhoneError('');

    const updates = {
      name: userForm.name.trim(),
      email: emailRes.cleanValue,
      phone: editPhone.cleanValue || '',
      roleId: userForm.roleId,
      partyId: userForm.partyId || null,
      department: (userForm.department || '').trim(),
      status: userForm.status,
      reportingManagerId: userForm.reportingManagerId || null,
      dateOfBirth: userForm.dateOfBirth || null,
    };
    setIsSubmitting(true);
    try {
      const saved = await adminSync.update('users', userToModify.id, updates);
      if (saved) setUsers((prev) => prev.map((u) => (u.id === saved.id ? saved : u)));
      useCrmStore.getState().refreshTeamRoster?.().catch(() => {});
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('evenmore:permissions-updated'));
        try {
          localStorage.setItem('evenmore_perms_updated_at', String(Date.now()));
        } catch {}
      }
      setIsEditModalOpen(false);
      setEditModalError('');
      showNotification(`User details updated for "${saved?.name || userForm.name}"!`);
    } catch (err) {
      const rawEmailErr = err?.payload?.field_errors?.email;
      const emailErrMsg = Array.isArray(rawEmailErr) ? rawEmailErr[0] : rawEmailErr;
      if (emailErrMsg) setEmailError(String(emailErrMsg));
      const msg = `Change not saved — ${describeError(err)}`;
      setEditModalError(msg);
      showNotification(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleToggleStatus = (user) => {
    const target = user || activeUser;
    if (!target) return;
    const newStatus = target.status === 'Active' ? 'Inactive' : 'Active';
    // Activation is its own endpoint: it also ends the user's open sessions.
    (newStatus === 'Active' ? activateUser(target.id) : deactivateUser(target.id))
      .then((saved) => {
        setUsers((prev) =>
          prev.map((u) => (u.id === target.id ? (saved?.id ? saved : { ...u, status: newStatus }) : u))
        );
        useCrmStore.getState().refreshTeamRoster?.().catch(() => {});
        showNotification(`User "${target.name}" is now marked as ${newStatus}.`);
      })
      .catch((err) => showNotification(`Status not saved — ${describeError(err)}`));
  };

  const openDeleteModal = (user) => {
    const target = user || activeUser;
    if (!target) return;
    setUserToModify(target);
    setIsDeleteModalOpen(true);
  };

  const confirmDeleteUser = async () => {
    if (!userToModify) return;
    setIsDeleteModalOpen(false);
    try {
      await adminSync.remove('users', userToModify.id);
    } catch (err) {
      showNotification(`User not deleted — ${describeError(err)}`);
      return;
    }
    setUsers((prev) => prev.filter((u) => u.id !== userToModify.id));
    useCrmStore.getState().refreshTeamRoster?.().catch(() => {});
    if (selectedUserId === userToModify.id) {
      const remaining = users.filter((u) => u.id !== userToModify.id);
      if (remaining.length > 0) setSelectedUserId(remaining[0].id);
    }
    showNotification(`User "${userToModify.name}" has been removed.`);
  };

  const openResetPasswordModal = (user) => {
    const target = user || activeUser;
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
        showNotification(`Password has been reset for "${userToModify?.name}".`);
      }, 1200);
    } catch (err) {
      showNotification(`Failed to reset password — ${describeError(err)}`);
    }
  };

  const openPermissionsModal = (user) => {
    const target = user || activeUser;
    if (!target) return;
    setUserToModify(target);
    setUserForm((prev) => ({ ...prev, permissions: target.permissions || [] }));
    setRolePermissions([]);
    setIsPermissionsModalOpen(true);
    if (!canManageRoles) return;
    // Start from what the server holds: the role's set plus this user's overrides.
    setPermissionsLoading(true);
    pullUserPermissions(target.id)
      .then((body) => {
        if (!body) return;
        setRolePermissions(body.role || []);
        setUserForm((prev) => ({ ...prev, permissions: body.effective || [] }));
      })
      .catch((err) => showNotification(`Permissions not loaded — ${describeError(err)}`))
      .finally(() => setPermissionsLoading(false));
  };

  const handleSavePermissions = async () => {
    if (!userToModify || !canManageRoles || isSubmitting) return;
    setIsSubmitting(true);
    try {
      const body = await setUserPermissions(userToModify.id, userForm.permissions, rolePermissions);
      const effective = body?.effective || userForm.permissions;
      setUsers((prev) =>
        prev.map((u) => (u.id === userToModify.id ? { ...u, permissions: effective } : u))
      );
      setIsPermissionsModalOpen(false);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('evenmore:permissions-updated'));
        try {
          localStorage.setItem('evenmore_perms_updated_at', String(Date.now()));
        } catch {}
      }
      showNotification(`Permissions saved for "${userToModify.name}" (${effective.length} effective).`);
    } catch (err) {
      showNotification(`Permissions not saved — ${describeError(err)}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="space-y-4" style={{ color: 'var(--text)' }}>
      {/* ── Toast Notification ─────────────────────────────────── */}
      {toastMessage && createPortal(
        <div className="fixed top-4 right-4 left-4 sm:left-auto sm:top-6 sm:right-6 z-[2147483000] bg-[#0f172a] text-white px-4 py-3 rounded-xl shadow-2xl flex items-center gap-3 border border-slate-700 animate-in fade-in slide-in-from-top-4 duration-200 pointer-events-auto">
          {String(toastMessage).toLowerCase().includes('not') || String(toastMessage).toLowerCase().includes('failed') || String(toastMessage).toLowerCase().includes('required') || String(toastMessage).toLowerCase().includes('must') ? (
            <AlertTriangle size={18} className="text-rose-400 shrink-0" />
          ) : (
            <CheckCircle2 size={18} className="text-emerald-400 shrink-0" />
          )}
          <span className="text-sm font-medium">{toastMessage}</span>
        </div>,
        document.body
      )}

      {/* ── Breadcrumb & Page Header ───────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-slate-500 mb-1">
            <Link to="/crm/dashboard" className="hover:text-blue-600 transition-colors">
              Dashboard
            </Link>
            <span>&gt;</span>
            <span className="text-slate-700 font-medium">{isAdmin ? 'Users' : 'Staff Details'}</span>
          </div>
          <h1 className="text-2xl font-bold text-[#0f172a] tracking-tight">
            {isAdmin ? 'Manage Users' : 'Staff Details'}
          </h1>
          <p className="text-xs md:text-sm text-slate-500 mt-0.5">
            {isAdmin
              ? 'View, manage and assign roles to your team members.'
              : 'View staff profiles and contact details.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 sm:shrink-0">
          {isAdmin && <AdministrationGuideButton entity="user" />}
          {canCreateStaff && !usersError && (() => {
            const totalAllowed = tenantSubscription?.totalAllowedUsers || 0;
            const currentSeats = usersLoaded ? stats.active : (tenantSubscription?.activeUsers ?? stats.active);
            const seatLimitReached = totalAllowed > 0 && currentSeats >= totalAllowed;
            return (
              <button
                onClick={() => (seatLimitReached ? setShowRenewModal(true) : openCreateModal())}
                title={seatLimitReached ? `User seat limit reached (${currentSeats}/${totalAllowed}). Click to request an upgrade or add extra seats.` : 'Create User'}
                className={`inline-flex items-center justify-center gap-2 font-semibold text-xs h-9 px-4 rounded-xl shadow-2xs transition-all duration-150 cursor-pointer ${
                  seatLimitReached
                    ? 'bg-amber-500/15 text-amber-700 border border-amber-500/30 hover:bg-amber-500/25'
                    : 'bg-primary hover:bg-primary-dark text-white hover:shadow active:scale-[0.99]'
                }`}
              >
                <Plus size={16} strokeWidth={2.4} />
                <span>{seatLimitReached ? `Seat Limit Reached (${currentSeats}/${totalAllowed}) — Upgrade` : 'Create User'}</span>
              </button>
            );
          })()}
        </div>
      </div>

      {/* ── Top Metric / Stat Cards (4 Cards) ──────────────────── */}
      <InfoBanner
        storageKey="adminUsersInfoBannerV1"
        title="Why use User Management?"
        text={
          canCreateStaff
            ? 'Create user accounts, assign roles and manage active or inactive status. Keep team details up to date so each person has the right access for their responsibilities.'
            : 'View team members, assign roles and manage active or inactive status. Ask an administrator to add new employees.'
        }
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <KpiCard label="Total Users" value={stats.total} icon={Users} tone="blue" loading={!usersLoaded} />
        <KpiCard label={stats.active === 1 ? 'Active User' : 'Active Users'} value={stats.active} icon={UserCheck} tone="emerald" loading={!usersLoaded} />
        <KpiCard label={stats.inactive === 1 ? 'Inactive User' : 'Inactive Users'} value={stats.inactive} icon={UserX} tone="rose" loading={!usersLoaded} />
        <KpiCard label={stats.admins === 1 ? 'Administrator' : 'Administrators'} value={stats.admins} icon={Shield} tone="purple" loading={!usersLoaded} />
      </div>

      {tenantSubscription && tenantSubscription.totalAllowedUsers > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-xl bg-soft border border-border text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold text-text">
              {/* The live list once loaded: the session's count is a login-time
                  snapshot and goes stale as users are added or deactivated. */}
              Plan Staff Seats: {usersLoaded ? stats.active : (tenantSubscription.activeUsers ?? stats.active)} / {tenantSubscription.totalAllowedUsers}
            </span>
            <span className="text-muted">
              ({tenantSubscription.maxUsers} included
              {tenantSubscription.extraUsers > 0 ? ` + ${tenantSubscription.extraUsers} extra` : ''})
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="font-semibold text-primary">
              {(() => {
                const cur = tenantSubscription.currency || 'INR';
                const sym = { INR: '₹', USD: '$', EUR: '€', GBP: '£', AED: 'AED ' }[cur] || `${cur} `;
                return tenantSubscription.extraUsersMonthlyCost > 0
                  ? `Extra Staff Payment: +${sym}${Number(tenantSubscription.extraUsersMonthlyCost).toLocaleString('en-IN')}/mo`
                  : tenantSubscription.pricePerExtraUser > 0
                  ? `Additional staff: ${sym}${Number(tenantSubscription.pricePerExtraUser).toLocaleString('en-IN')}/user/mo`
                  : '';
              })()}
            </div>
            <button
              type="button"
              onClick={() => setShowRenewModal(true)}
              className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-primary/10 text-primary hover:bg-primary/20 transition-colors cursor-pointer"
            >
              Upgrade / Add Seats
            </button>
          </div>
        </div>
      )}

      {/* ── Search & Filter Bar ────────────────────────────────── */}
      <div className="bg-white border border-slate-200 rounded-2xl p-3 shadow-xs flex flex-col md:flex-row md:flex-wrap items-stretch md:items-center gap-3">
        {/* Search Input */}
        <div className="relative flex-1 md:min-w-[180px]">
          <Search size={17} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            placeholder="Search name, email, role…"
            aria-label="Search users by name, email or role"
            title="Search users by name, email or role"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setCurrentPage(1);
            }}
            className="w-full pl-10 pr-4 py-2 text-xs md:text-sm bg-transparent border-0 focus:outline-none focus:ring-0 text-slate-800 placeholder:text-slate-400"
          />
        </div>

        <div className="h-5 w-px bg-slate-200 hidden md:block" />

        {/* Filters Group */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Role Dropdown */}
          <div className="relative min-w-[140px]">
            <select
              value={selectedRole}
              onChange={(e) => {
                setSelectedRole(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              {uniqueRoles.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>

          {/* Department Dropdown */}
          <div className="relative min-w-[140px]">
            <select
              value={selectedDepartment}
              onChange={(e) => {
                setSelectedDepartment(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              {uniqueDepartments.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>

          {/* Status Dropdown */}
          <div className="relative min-w-[110px]">
            <select
              value={selectedStatus}
              onChange={(e) => {
                setSelectedStatus(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="All Status">All Status</option>
              <option value="Active">Active</option>
              <option value="Inactive">Inactive</option>
            </select>
          </div>

          {/* Reset Button */}
          <button
            onClick={handleResetFilters}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-blue-600 bg-slate-50 hover:bg-slate-100 border border-slate-200 px-3 py-1.5 rounded-xl transition-colors"
            title="Reset Filters"
          >
            <RotateCcw size={13} />
            <span>Reset</span>
          </button>
        </div>

        <div className="flex items-center gap-1 self-end md:self-auto md:ml-auto">
          <button
            type="button"
            onClick={() => setViewMode('grid')}
            className={`p-2 rounded-xl border transition-all ${
              viewMode === 'grid'
                ? 'bg-[#1f6bff] border-[#1f6bff] text-white shadow-2xs'
                : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
            title="Grid View"
            aria-label="Grid View"
          >
            <LayoutGrid size={16} />
          </button>
          <button
            type="button"
            onClick={() => setViewMode('list')}
            className={`p-2 rounded-xl border transition-all ${
              viewMode === 'list'
                ? 'bg-[#1f6bff] border-[#1f6bff] text-white shadow-2xs'
                : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
            title="List View"
            aria-label="List View"
          >
            <List size={16} />
          </button>
        </div>
      </div>

      {/* ── Main Layout: Grid + Drawer ─────────────────────────── */}
      <div className="flex flex-col lg:flex-row items-start gap-5">
        {/* User Cards Grid Area */}
        <div className="flex-1 min-w-0 w-full space-y-5">
          {!usersLoaded ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center text-xs text-slate-400" role="status">
              Loading users…
            </div>
          ) : usersError ? (
            <div className="bg-white border border-rose-200 rounded-2xl p-12 text-center" role="alert">
              <UserX size={44} className="mx-auto text-rose-300 mb-3" />
              <h3 className="text-base font-bold text-slate-700">Users could not be loaded</h3>
              <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">Could not load users. Check your permissions or connection and try again.</p>
              <button
                type="button"
                onClick={() => { setUsersLoaded(false); setUsersReloadKey((k) => k + 1); }}
                className="mt-4 px-4 py-2 bg-blue-50 text-blue-600 rounded-xl text-xs font-semibold hover:bg-blue-100"
              >
                Retry
              </button>
            </div>
          ) : paginatedUsers.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center">
              <UserX size={44} className="mx-auto text-slate-300 mb-3" />
              <h3 className="text-base font-bold text-slate-700">No users found</h3>
              <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
                No users match your active search and filter criteria. Try resetting the filters.
              </p>
              <button
                onClick={handleResetFilters}
                className="mt-4 px-4 py-2 bg-blue-50 text-blue-600 rounded-xl text-xs font-semibold hover:bg-blue-100"
              >
                Reset All Filters
              </button>
            </div>
          ) : viewMode === 'grid' ? (
            <div
              className="grid gap-3.5 grid-cols-[repeat(auto-fill,minmax(min(100%,232px),1fr))]"
            >
              {paginatedUsers.map((user) => {
                const isSelected = selectedUserId === user.id && isDrawerOpen;
                return (
                  <UserCardItem
                    key={user.id}
                    user={user}
                    isSelected={isSelected}
                    onClick={() => handleCardClick(user)}
                    onEdit={() => openEditModal(user)}
                    onToggleStatus={() => handleToggleStatus(user)}
                    onResetPassword={() => openResetPasswordModal(user)}
                    onDelete={() => openDeleteModal(user)}
                    onViewPermissions={() => openPermissionsModal(user)}
                  />
                );
              })}
            </div>
          ) : (
            <div className="space-y-3">
              {paginatedUsers.map((user) => {
                const isSelected = selectedUserId === user.id && isDrawerOpen;
                return (
                  <UserListItem
                    key={user.id}
                    user={user}
                    isSelected={isSelected}
                    onClick={() => handleCardClick(user)}
                    onEdit={() => openEditModal(user)}
                    onToggleStatus={() => handleToggleStatus(user)}
                    onResetPassword={() => openResetPasswordModal(user)}
                    onDelete={() => openDeleteModal(user)}
                    onViewPermissions={() => openPermissionsModal(user)}
                  />
                );
              })}
            </div>
          )}

          {/* ── Footer / Pagination ─────────────────────────────── */}
          <div className="bg-card border border-border rounded-2xl px-3">
            <Pagination
              total={filteredUsers.length}
              page={currentPage}
              pageSize={pageSize}
              pageSizeOptions={[8, 16, 32, 64]}
              onPageSizeChange={(sz) => { setPageSize(sz); setCurrentPage(1); }}
              onChange={setCurrentPage}
            />
          </div>
        </div>

        {/* ── Right Side Details Panel ("User Details") ─────────── */}
        {isDrawerOpen && activeUser && (
          <aside className="w-full lg:w-80 xl:w-96 flex-shrink-0 bg-white border border-slate-200 rounded-2xl p-5 shadow-xs flex flex-col gap-5 sticky top-4 animate-in fade-in slide-in-from-right-4 duration-200">
            {/* Drawer Header */}
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h2 className="text-base font-bold text-slate-900">User Details</h2>
              <button
                onClick={() => setIsDrawerOpen(false)}
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
                title="Close details"
                aria-label="Close user details"
              >
                <X size={17} />
              </button>
            </div>

            {/* Profile Hero */}
            <div className="flex items-center gap-3.5">
              <UserInitials name={activeUser.name} className="w-14 h-14 text-base" />
              <div className="min-w-0">
                <h3 className="font-bold text-slate-900 text-base leading-tight truncate">
                  {activeUser.name}
                </h3>
                <div className="flex items-center gap-1.5 mt-1">
                  <span
                    className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                      activeUser.status === 'Active'
                        ? 'bg-emerald-50 text-emerald-600'
                        : 'bg-rose-50 text-rose-600'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        activeUser.status === 'Active' ? 'bg-emerald-500' : 'bg-rose-500'
                      }`}
                    />
                    {activeUser.status}
                  </span>
                </div>
                <div className="text-xs text-slate-500 mt-1 truncate">
                  {activeUser.role || 'No role'} | {activeUser.department || 'No department'}
                </div>
              </div>
            </div>

            {/* Contact & Date Info */}
            <div className="space-y-2.5 text-xs text-slate-600 bg-slate-50/60 p-3.5 rounded-xl border border-slate-100">
              <div className="flex items-center gap-2.5 truncate">
                <Mail size={14} className="text-slate-400 flex-shrink-0" />
                <span className="truncate">{activeUser.email}</span>
              </div>
              <div className="flex items-center gap-2.5">
                <Phone size={14} className="text-slate-400 flex-shrink-0" />
                <span>{activeUser.phone || '—'}</span>
              </div>
              <div className="flex items-center gap-2.5">
                <Calendar size={14} className="text-slate-400 flex-shrink-0" />
                <span>Joined {joinedOn(activeUser)}</span>
              </div>
              {activeUser.dateOfBirth && (
                <div className="flex items-center gap-2.5">
                  <Calendar size={14} className="text-slate-400 flex-shrink-0" />
                  <span>Birthday {formatDisplayDate(activeUser.dateOfBirth)}</span>
                </div>
              )}
              <div className="flex items-center gap-2.5">
                <Clock size={14} className="text-slate-400 flex-shrink-0" />
                <span>Last Login {formatDisplayDateTime(activeUser.lastLogin, 'Never')}</span>
              </div>
            </div>

            {/* Role & Department */}
            <div>
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-2">
                Role & Department
              </h4>
              <div className="space-y-2 text-xs">
                <div className="flex items-center gap-2.5 text-slate-700 bg-white border border-slate-200 px-3 py-2 rounded-xl font-medium">
                  <User size={15} className="text-blue-600 flex-shrink-0" />
                  <span>{activeUser.role || 'No role assigned'}</span>
                </div>
                <div className="flex items-center gap-2.5 text-slate-700 bg-white border border-slate-200 px-3 py-2 rounded-xl font-medium">
                  <Building2 size={15} className="text-blue-600 flex-shrink-0" />
                  <span>{activeUser.department ? `${activeUser.department} Department` : 'No department'}</span>
                </div>
              </div>
            </div>

            {/* Permissions */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                  Permissions
                </h4>
                <button
                  onClick={() => openPermissionsModal(activeUser)}
                  className="text-xs text-blue-600 hover:text-blue-700 font-semibold inline-flex items-center gap-0.5"
                >
                  View All Permissions &gt;
                </button>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {(activeUser.permissions || []).slice(0, 4).map((p) => (
                  <span
                    key={p}
                    className="inline-flex items-center gap-1.5 bg-blue-50/80 text-blue-700 border border-blue-100 px-2.5 py-1 rounded-lg text-[11px] font-medium"
                  >
                    <ShieldCheck size={12} className="text-blue-600" />
                    {permissionLabelMap[p] || p}
                  </span>
                ))}
                {(activeUser.permissions || []).length > 4 && (
                  <button
                    onClick={() => openPermissionsModal(activeUser)}
                    className="inline-flex items-center bg-slate-100 hover:bg-slate-200 text-slate-600 px-2 py-1 rounded-lg text-[11px] font-semibold transition-colors"
                  >
                    +{activeUser.permissions.length - 4} more
                  </button>
                )}
              </div>
            </div>

            {/* Additional Information */}
            <div>
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-2">
                Additional Information
              </h4>
              <div className="space-y-2 text-xs divide-y divide-slate-100">
                <div className="flex items-center justify-between py-1">
                  <span className="text-slate-500">HRMS Employee</span>
                  <span className="font-semibold text-slate-800">
                    {activeUser.employeeId ? `${activeUser.employeeId} · ${activeUser.employeeName || ''}` : 'Not linked'}
                  </span>
                </div>
                <div className="flex items-center justify-between py-1">
                  <span className="text-slate-500">Location</span>
                  <span className="font-semibold text-slate-800">{activeUser.location || '—'}</span>
                </div>
                <div className="flex items-center justify-between py-1">
                  <span className="text-slate-500">Reporting Manager</span>
                  <span className="font-semibold text-slate-800">{activeUser.reportingManager || '—'}</span>
                </div>
              </div>
            </div>

            {/* Action Buttons */}
            {(canEditStaff || canResetStaffPassword || canDeleteStaff) && (
            <div className="space-y-2 pt-2 border-t border-slate-100 mt-auto">
              {canEditStaff && (
              <button
                onClick={() => openEditModal(activeUser)}
                className="w-full py-2 px-3 bg-[#1f6bff] hover:bg-blue-700 text-white rounded-xl text-xs font-semibold flex items-center justify-center gap-2 shadow-xs transition-colors"
              >
                <Edit2 size={14} />
                <span>Edit User</span>
              </button>
              )}

              {canResetStaffPassword && (
              <button
                onClick={() => openResetPasswordModal(activeUser)}
                className="w-full py-2 px-3 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
              >
                <KeyRound size={14} className="text-slate-500" />
                <span>Reset Password</span>
              </button>
              )}

              {canEditStaff && (
              <button
                onClick={() => handleToggleStatus(activeUser)}
                className="w-full py-2 px-3 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
              >
                {activeUser.status === 'Active' ? (
                  <>
                    <UserMinus size={14} className="text-slate-500" />
                    <span>Disable Login</span>
                  </>
                ) : (
                  <>
                    <UserPlus size={14} className="text-emerald-600" />
                    <span>Enable Login</span>
                  </>
                )}
              </button>
              )}

              {canDeleteStaff && (
              <button
                onClick={() => openDeleteModal(activeUser)}
                className="w-full py-2 px-3 bg-rose-50/60 hover:bg-rose-100/80 border border-rose-200 text-rose-600 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
              >
                <Trash2 size={14} />
                <span>Delete User</span>
              </button>
              )}
            </div>
            )}
          </aside>
        )}
      </div>

      {/* ── Modal 1: Create New User ────────────────────────────── */}
      {isCreateModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
          <div {...createDialog.dialogProps} className="bg-white rounded-2xl max-w-xl w-full p-4 sm:p-6 shadow-2xl border border-slate-100 max-h-[95vh] sm:max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <div>
                <h3 id={createDialog.titleId} className="text-lg font-bold text-slate-900">Create New User</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Add a new team member and configure their role and permissions.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => { setIsCreateModalOpen(false); setCreateModalError(''); }}
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100"
              >
                <X size={18} />
              </button>
            </div>

            <form ref={createFormRef} onSubmit={handleCreateSubmit} autoComplete="off" noValidate className="space-y-4 mt-4 text-xs">
              {createModalError && (
                <div role="alert" data-form-error className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center justify-between gap-2 animate-in fade-in duration-150">
                  <div className="flex items-center gap-2">
                    <AlertTriangle size={16} className="text-rose-500 shrink-0" />
                    <span className="font-medium">{createModalError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCreateModalError('')}
                    className="text-rose-400 hover:text-rose-700 p-0.5 rounded-md hover:bg-rose-100"
                  >
                    <X size={14} />
                  </button>
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Full Name *</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Ramesh Sharma"
                    value={userForm.name}
                    onChange={(e) => setUserForm({ ...userForm, name: e.target.value })}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Email Address *</label>
                  <input
                    type="email"
                    name="new_user_email"
                    autoComplete="off"
                    required
                    placeholder="xyz@gmail.com"
                    value={userForm.email}
                    onChange={(e) => {
                      setUserForm({ ...userForm, email: e.target.value });
                      if (emailError) setEmailError('');
                    }}
                    aria-invalid={emailError ? 'true' : undefined}
                    aria-describedby={emailError ? 'create-user-email-error' : undefined}
                    className={`w-full p-2.5 bg-slate-50 border rounded-xl focus:outline-none focus:ring-2 ${emailError ? 'border-rose-400 focus:ring-rose-500' : 'border-slate-200 focus:ring-blue-500'}`}
                  />
                  {emailError && (
                    <p id="create-user-email-error" className="mt-1 text-[11px] font-semibold text-rose-600">
                      {emailError}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Phone Number <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="+91 98765 43210"
                    value={userForm.phone}
                    onChange={(e) => {
                      setUserForm({ ...userForm, phone: e.target.value });
                      if (phoneError) setPhoneError('');
                    }}
                    onBlur={() => {
                      const res = validatePhone(userForm.phone, true);
                      setPhoneError(res.isValid ? '' : res.message);
                    }}
                    aria-invalid={phoneError ? 'true' : undefined}
                    aria-describedby={phoneError ? 'create-user-phone-error' : undefined}
                    className={`w-full p-2.5 bg-slate-50 border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 ${phoneError ? 'border-rose-400' : 'border-slate-200'}`}
                  />
                  {phoneError && (
                    <p id="create-user-phone-error" className="mt-1 text-[11px] font-semibold text-rose-600" role="alert">
                      {phoneError}
                    </p>
                  )}
                </div>

                <div>
                  <label htmlFor="create-user-department" className="block font-semibold text-slate-700 mb-1">Department</label>
                  <DepartmentSelect
                    id="create-user-department"
                    value={userForm.department || ''}
                    onChange={(department) => setUserForm((f) => ({ ...f, department }))}
                    placeholder="No department"
                    extraOptions={departmentSuggestions}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                <RoleSelect
                  value={userForm.roleId}
                  onChange={(roleId) => {
                    setUserForm({
                      ...userForm,
                      roleId,
                    });
                  }}
                  roles={roles}
                  currentName={userToModify?.role}
                />

                {(() => {
                  const selRole = roles.find((r) => String(r.id) === String(userForm.roleId));
                  const isCust = selRole?.code === 'CU' || String(selRole?.name || '').toLowerCase().includes('customer') || userForm.partyId;
                  if (!isCust) return null;
                  return (
                    <div className="sm:col-span-2 p-3 bg-blue-50/70 border border-blue-200 rounded-xl space-y-1.5">
                      <label className="block font-semibold text-blue-900 mb-1">
                        Linked Customer / Client Party <span className="text-rose-500">*</span>
                      </label>
                      <select
                        required
                        value={userForm.partyId || ''}
                        onChange={(e) => {
                          const pId = e.target.value;
                          const pObj = customerParties.find((p) => String(p.id) === String(pId));
                          setUserForm({
                            ...userForm,
                            partyId: pId,
                            name: userForm.name || pObj?.contactPerson || pObj?.name || '',
                            email: userForm.email || pObj?.email || '',
                            phone: userForm.phone || pObj?.phone || '',
                          });
                        }}
                        className="w-full p-2.5 bg-white border border-blue-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-xs"
                      >
                        <option value="">Select Customer Party...</option>
                        {customerParties.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} {p.code ? `(${p.code})` : ''} {p.email ? `- ${p.email}` : ''}
                          </option>
                        ))}
                      </select>
                      <p className="text-[11px] text-blue-700">
                        Linking this user to this customer party allows them to securely log in, view only their own projects, track stage progress %, deliverables & proofs.
                      </p>
                    </div>
                  );
                })()}

                <ReportingManagerSelect
                  value={userForm.reportingManagerId}
                  onChange={(reportingManagerId) => setUserForm({ ...userForm, reportingManagerId })}
                  users={users}
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Password <span className="text-rose-500">*</span> <span className="font-normal text-slate-400">(enter password or click Generate)</span>
                </label>
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <input
                      type={showCreatePassword ? 'text' : 'password'}
                      name="new_user_password"
                      autoComplete="new-password"
                      required
                      placeholder="Password"
                      value={userForm.password || ''}
                      onChange={(e) => setUserForm({ ...userForm, password: e.target.value })}
                      className="w-full p-2.5 pr-9 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 font-mono text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => setShowCreatePassword((prev) => !prev)}
                      aria-label={showCreatePassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                    >
                      {showCreatePassword ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setUserForm({
                        ...userForm,
                        password: generateTempPassword(),
                      })
                    }
                    className="px-3 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-semibold transition-colors cursor-pointer"
                  >
                    Generate
                  </button>
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Account Status</label>
                <div className="flex flex-wrap lg:flex-nowrap items-center gap-x-4 gap-y-2 pt-1">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      name="status"
                      value="Active"
                      checked={userForm.status === 'Active'}
                      onChange={() => setUserForm({ ...userForm, status: 'Active' })}
                      className="text-blue-600 focus:ring-blue-500"
                    />
                    <span className="text-emerald-700 font-semibold">Active</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      name="status"
                      value="Inactive"
                      checked={userForm.status === 'Inactive'}
                      onChange={() => setUserForm({ ...userForm, status: 'Inactive' })}
                      className="text-blue-600 focus:ring-blue-500"
                    />
                    <span className="text-rose-600 font-semibold">Inactive</span>
                  </label>
                </div>
              </div>

              <div className="flex flex-wrap lg:flex-nowrap items-center justify-end gap-2 pt-4 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => { setIsCreateModalOpen(false); setCreateModalError(''); }}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-semibold transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-5 py-2 bg-[#1f6bff] hover:bg-blue-700 text-white rounded-xl font-semibold shadow-xs transition-colors disabled:opacity-60"
                >
                  {isSubmitting ? 'Saving…' : 'Save & Create User'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Modal 2: Edit User ──────────────────────────────────── */}
      {isEditModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
          <div {...editDialog.dialogProps} className="bg-white rounded-2xl max-w-xl w-full p-4 sm:p-6 shadow-2xl border border-slate-100 max-h-[95vh] sm:max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <div>
                <h3 id={editDialog.titleId} className="text-lg font-bold text-slate-900">Edit User Details</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Update profile information and credentials for {userToModify?.name}.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => { setIsEditModalOpen(false); setEditModalError(''); }}
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleEditSubmit} className="space-y-4 mt-4 text-xs">
              {editModalError && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center justify-between gap-2 animate-in fade-in duration-150">
                  <div className="flex items-center gap-2">
                    <AlertTriangle size={16} className="text-rose-500 shrink-0" />
                    <span className="font-medium">{editModalError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setEditModalError('')}
                    className="text-rose-400 hover:text-rose-700 p-0.5 rounded-md hover:bg-rose-100"
                  >
                    <X size={14} />
                  </button>
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Full Name</label>
                  <input
                    type="text"
                    required
                    value={userForm.name}
                    onChange={(e) => setUserForm({ ...userForm, name: e.target.value })}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Email Address</label>
                  <input
                    type="email"
                    required
                    value={userForm.email}
                    onChange={(e) => {
                      setUserForm({ ...userForm, email: e.target.value });
                      if (emailError) setEmailError('');
                    }}
                    aria-invalid={emailError ? 'true' : undefined}
                    aria-describedby={emailError ? 'edit-user-email-error' : undefined}
                    className={`w-full p-2.5 bg-slate-50 border rounded-xl focus:outline-none focus:ring-2 ${emailError ? 'border-rose-400 focus:ring-rose-500' : 'border-slate-200 focus:ring-blue-500'}`}
                  />
                  {emailError && (
                    <p id="edit-user-email-error" className="mt-1 text-[11px] font-semibold text-rose-600">
                      {emailError}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Phone Number</label>
                  <input
                    type="text"
                    value={userForm.phone}
                    onChange={(e) => {
                      setUserForm({ ...userForm, phone: e.target.value });
                      if (phoneError) setPhoneError('');
                    }}
                    onBlur={() => {
                      const res = validatePhone(userForm.phone);
                      setPhoneError(res.isValid ? '' : res.message);
                    }}
                    aria-invalid={phoneError ? 'true' : undefined}
                    aria-describedby={phoneError ? 'edit-user-phone-error' : undefined}
                    className={`w-full p-2.5 bg-slate-50 border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 ${phoneError ? 'border-rose-400' : 'border-slate-200'}`}
                  />
                  {phoneError && (
                    <p id="edit-user-phone-error" className="mt-1 text-[11px] font-semibold text-rose-600" role="alert">
                      {phoneError}
                    </p>
                  )}
                </div>

                <div>
                  <label htmlFor="edit-user-department" className="block font-semibold text-slate-700 mb-1">Department</label>
                  <DepartmentSelect
                    id="edit-user-department"
                    value={userForm.department || ''}
                    onChange={(department) => setUserForm((f) => ({ ...f, department }))}
                    placeholder="No department"
                    extraOptions={departmentSuggestions}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Date of Birth</label>
                  <input
                    type="date"
                    value={userForm.dateOfBirth || ''}
                    onChange={(e) => setUserForm({ ...userForm, dateOfBirth: e.target.value })}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <p className="text-[11px] text-slate-400 mt-1">
                    Used for birthday greetings (month & day match each year).
                  </p>
                </div>

                <RoleSelect
                  value={userForm.roleId}
                  onChange={(roleId) => setUserForm({ ...userForm, roleId })}
                  roles={roles}
                  currentName={userToModify?.role}
                />

                {(() => {
                  const selRole = roles.find((r) => String(r.id) === String(userForm.roleId));
                  const isCust = selRole?.code === 'CU' || String(selRole?.name || '').toLowerCase().includes('customer') || userForm.partyId;
                  if (!isCust) return null;
                  return (
                    <div className="sm:col-span-2 p-3 bg-blue-50/70 border border-blue-200 rounded-xl space-y-1.5">
                      <label htmlFor="edit-user-party" className="block font-semibold text-blue-900 mb-1">
                        Linked Customer / Client Party
                      </label>
                      <select
                        id="edit-user-party"
                        data-testid="edit-user-party"
                        value={userForm.partyId || ''}
                        onChange={(e) => setUserForm({ ...userForm, partyId: e.target.value })}
                        className="w-full p-2.5 bg-white border border-blue-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-xs"
                      >
                        <option value="">Not linked (sees nothing in the portal)</option>
                        {customerParties.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} {p.code ? `(${p.code})` : ''} {p.email ? `- ${p.email}` : ''}
                          </option>
                        ))}
                      </select>
                      <p className="text-[11px] text-blue-700">
                        This login sees only the linked customer&apos;s orders, projects and estimates. A login that is not linked sees nothing.
                      </p>
                    </div>
                  );
                })()}

                <ReportingManagerSelect
                  value={userForm.reportingManagerId}
                  onChange={(reportingManagerId) => setUserForm({ ...userForm, reportingManagerId })}
                  users={users}
                  excludeUserId={userToModify?.id}
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Status</label>
                <div className="flex flex-wrap lg:flex-nowrap items-center gap-x-4 gap-y-2 pt-1">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      name="editStatus"
                      value="Active"
                      checked={userForm.status === 'Active'}
                      onChange={() => setUserForm({ ...userForm, status: 'Active' })}
                      className="text-blue-600 focus:ring-blue-500"
                    />
                    <span className="text-emerald-700 font-semibold">Active</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      name="editStatus"
                      value="Inactive"
                      checked={userForm.status === 'Inactive'}
                      onChange={() => setUserForm({ ...userForm, status: 'Inactive' })}
                      className="text-blue-600 focus:ring-blue-500"
                    />
                    <span className="text-rose-600 font-semibold">Inactive</span>
                  </label>
                </div>
              </div>

              <div className="flex flex-wrap lg:flex-nowrap items-center justify-end gap-2 pt-4 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => { setIsEditModalOpen(false); setEditModalError(''); }}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-semibold transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-5 py-2 bg-[#1f6bff] hover:bg-blue-700 text-white rounded-xl font-semibold shadow-xs transition-colors disabled:opacity-60"
                >
                  {isSubmitting ? 'Saving…' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Modal 3: View & Configure Permissions Matrix ─────────── */}
      {isPermissionsModalOpen && userToModify && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
          <div {...permissionsDialog.dialogProps} className="bg-white rounded-2xl max-w-4xl w-full p-4 sm:p-6 shadow-2xl border border-slate-100 max-h-[95vh] sm:max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <div>
                <h3 id={permissionsDialog.titleId} className="text-lg font-bold text-slate-900">
                  Granular Permissions — {userToModify.name}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Role: <span className="font-semibold text-blue-600">{userToModify.role}</span> |{' '}
                  Department: <span className="font-semibold text-slate-700">{userToModify.department}</span>
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setIsPermissionsModalOpen(false)}
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100"
              >
                <X size={18} />
              </button>
            </div>

            <div className="my-5 text-xs">
              {canManageRoles && (
                <p className="text-[11px] text-slate-500 mb-3">
                  Ticks marked <span className="font-bold uppercase">role</span> come from the user's role.
                  Adding one the role lacks grants it to this user only; removing a role permission denies it to this user only.
                </p>
              )}
              {permissionsLoading ? (
                <div className="text-center py-10 text-slate-400">Loading permissions…</div>
              ) : permissionModules.length ? (
                <PermissionPicker
                  modules={permissionModules}
                  selected={userForm.permissions || []}
                  onChange={(permissions) => setUserForm((prev) => ({ ...prev, permissions }))}
                  readOnly={!canManageRoles}
                  inherited={new Set(rolePermissions)}
                />
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {(userForm.permissions || []).map((p) => (
                    <span
                      key={p}
                      className="inline-flex items-center gap-1.5 bg-blue-50/80 text-blue-700 border border-blue-100 px-2.5 py-1 rounded-lg text-[11px] font-medium"
                    >
                      <ShieldCheck size={12} className="text-blue-600" />
                      {p}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 lg:gap-0 pt-4 border-t border-slate-100">
              <span className="text-xs text-slate-500">
                {(userForm.permissions || []).length} permissions active
              </span>
              <div className="flex flex-wrap lg:flex-nowrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsPermissionsModalOpen(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-semibold transition-colors"
                >
                  Cancel
                </button>
                {canManageRoles && (
                <button
                  type="button"
                  onClick={handleSavePermissions}
                  disabled={permissionsLoading || isSubmitting}
                  className="px-5 py-2 bg-[#1f6bff] hover:bg-blue-700 text-white rounded-xl font-semibold shadow-xs transition-colors disabled:opacity-60"
                >
                  {isSubmitting ? 'Saving…' : 'Save Permissions'}
                </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal 4: Reset Password ─────────────────────────────── */}
      {isResetPasswordModalOpen && userToModify && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
          <div {...resetDialog.dialogProps} className="bg-white rounded-2xl max-w-md w-full p-4 sm:p-6 shadow-2xl border border-slate-100 max-h-[95vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 id={resetDialog.titleId} className="text-base font-bold text-slate-900">Reset User Password</h3>
              <button
                onClick={() => setIsResetPasswordModalOpen(false)}
                aria-label="Close"
                title="Close"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handlePasswordResetSubmit} autoComplete="off" className="space-y-4 mt-4 text-xs">
              <p className="text-slate-600">
                Set a new temporary password for{' '}
                <strong className="text-slate-900">{userToModify.name}</strong> ({userToModify.email}).
              </p>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">New Temporary Password</label>
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <input
                      type={showResetPassword ? 'text' : 'password'}
                      name="reset_temp_password"
                      autoComplete="new-password"
                      required
                      placeholder="Password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      className="w-full p-2.5 pr-9 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => setShowResetPassword((prev) => !prev)}
                      aria-label={showResetPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                    >
                      {showResetPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setNewPassword(generateTempPassword())
                    }
                    className="px-3 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-semibold"
                  >
                    Generate
                  </button>
                </div>
              </div>

              {passwordSuccess && (
                <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-700 rounded-xl text-xs flex items-center gap-2">
                  <CheckCircle2 size={16} />
                  <span>Password successfully reset and invitation sent!</span>
                </div>
              )}

              <div className="flex flex-wrap lg:flex-nowrap items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsResetPasswordModalOpen(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-[#1f6bff] hover:bg-blue-700 text-white rounded-xl font-semibold shadow-xs"
                >
                  Confirm Reset
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Modal 5: Delete Confirmation ────────────────────────── */}
      {isDeleteModalOpen && userToModify && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
          <div {...deleteDialog.dialogProps} className="bg-white rounded-2xl max-w-md w-full p-4 sm:p-6 shadow-2xl border border-slate-100 max-h-[95vh] overflow-y-auto">
            <div className="flex items-center gap-3 text-rose-600 mb-3">
              <div className="w-10 h-10 rounded-full bg-rose-100 flex items-center justify-center">
                <AlertTriangle size={20} />
              </div>
              <h3 id={deleteDialog.titleId} className="text-base font-bold text-slate-900">Delete User Account?</h3>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              Are you sure you want to remove <strong>{userToModify.name}</strong> ({userToModify.email})?
              This action cannot be undone and will revoke their system access immediately.
            </p>

            <div className="flex flex-wrap lg:flex-nowrap items-center justify-end gap-2 mt-6 pt-3 border-t border-slate-100 text-xs">
              <button
                type="button"
                onClick={() => setIsDeleteModalOpen(false)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmDeleteUser}
                className="px-5 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl font-semibold shadow-xs"
              >
                Yes, Delete User
              </button>
            </div>
          </div>
        </div>
      )}
      <RenewPlanModal isOpen={showRenewModal} onClose={() => setShowRenewModal(false)} />
    </div>
  );
}

// ── Subcomponent: User Card Item ─────────────────────────────
function UserCardItem({
  user,
  isSelected,
  onClick,
  onEdit,
  onToggleStatus,
  onResetPassword,
  onDelete,
  onViewPermissions,
}) {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const menuRef = useRef(null);

  useEffect(() => {
    function handleClickOutside(e) {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setIsMenuOpen(false);
      }
    }
    if (isMenuOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isMenuOpen]);

  const badgeStyle = getRoleBadgeStyle(user.role);

  return (
    <div
      onClick={onClick}
      className={`group relative bg-white border rounded-2xl p-4 transition-all duration-150 cursor-pointer flex flex-col justify-between select-none ${
        isSelected
          ? 'border-[#1f6bff] ring-2 ring-blue-500/20 shadow-md bg-blue-50/10'
          : 'border-slate-200/90 hover:border-blue-300 hover:shadow-md'
      }`}
    >
      {/* ── Top Row: Role Badge & Three-dots Menu ─────────────── */}
      <div className="flex items-center justify-between gap-2 mb-3">
        <span
          className={`inline-block text-[11px] font-semibold px-2.5 py-0.5 rounded-full border truncate max-w-[170px] ${badgeStyle}`}
          title={user.role || 'No role'}
        >
          {user.role || 'No role'}
        </span>

        {/* Action Menu */}
        <div className="relative" ref={menuRef}>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setIsMenuOpen(!isMenuOpen);
            }}
            aria-label={`Actions for ${user.name}`}
            title="More actions"
            aria-haspopup="menu"
            aria-expanded={isMenuOpen}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
          >
            <MoreVertical size={16} />
          </button>

          {isMenuOpen && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute right-0 top-8 z-30 w-44 bg-white border border-slate-200 rounded-xl shadow-xl py-1 text-xs text-slate-700 animate-in fade-in zoom-in-95 duration-100"
            >
              <button
                onClick={() => {
                  setIsMenuOpen(false);
                  onClick();
                }}
                className="w-full px-3 py-2 text-left hover:bg-slate-50 flex items-center gap-2"
              >
                <Eye size={14} className="text-slate-500" />
                <span>View Details</span>
              </button>
              <button
                onClick={() => {
                  setIsMenuOpen(false);
                  onEdit();
                }}
                className="w-full px-3 py-2 text-left hover:bg-slate-50 flex items-center gap-2"
              >
                <Edit2 size={14} className="text-slate-500" />
                <span>Edit User</span>
              </button>
              <button
                onClick={() => {
                  setIsMenuOpen(false);
                  onViewPermissions();
                }}
                className="w-full px-3 py-2 text-left hover:bg-slate-50 flex items-center gap-2"
              >
                <ShieldCheck size={14} className="text-blue-600" />
                <span>Permissions</span>
              </button>
              <button
                onClick={() => {
                  setIsMenuOpen(false);
                  onResetPassword();
                }}
                className="w-full px-3 py-2 text-left hover:bg-slate-50 flex items-center gap-2"
              >
                <KeyRound size={14} className="text-slate-500" />
                <span>Reset Password</span>
              </button>
              <button
                onClick={() => {
                  setIsMenuOpen(false);
                  onToggleStatus();
                }}
                className="w-full px-3 py-2 text-left hover:bg-slate-50 flex items-center gap-2"
              >
                {user.status === 'Active' ? (
                  <>
                    <UserMinus size={14} className="text-amber-600" />
                    <span>Disable Account</span>
                  </>
                ) : (
                  <>
                    <UserPlus size={14} className="text-emerald-600" />
                    <span>Enable Account</span>
                  </>
                )}
              </button>
              <div className="h-px bg-slate-100 my-1" />
              <button
                onClick={() => {
                  setIsMenuOpen(false);
                  onDelete();
                }}
                className="w-full px-3 py-2 text-left hover:bg-rose-50 text-rose-600 flex items-center gap-2"
              >
                <Trash2 size={14} />
                <span>Delete User</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* ── Middle: Avatar, Name, Email, Department ───────────── */}
      <div className="flex items-center gap-3 mb-4">
        <UserInitials name={user.name} />
        <div className="min-w-0 flex-1">
          <h4 className="font-bold text-slate-900 text-sm leading-tight group-hover:text-blue-600 transition-colors truncate">
            {user.name}
          </h4>
          <p className="text-xs text-slate-500 truncate mt-0.5" title={user.email}>
            {user.email}
          </p>
          <p className="text-[11px] text-slate-400 font-medium mt-0.5 truncate">
            {user.department || 'No department'}
          </p>
        </div>
      </div>

      {/* ── Bottom Row: Status Badge & Joined Date ────────────── */}
      <div className="flex items-center justify-between pt-2.5 border-t border-slate-100/90 text-xs">
        <span
          className={`inline-flex items-center gap-1.5 font-medium text-[11px] ${
            user.status === 'Active' ? 'text-emerald-600' : 'text-rose-600'
          }`}
        >
          <span
            className={`w-2 h-2 rounded-full ${
              user.status === 'Active' ? 'bg-emerald-500' : 'bg-rose-500'
            }`}
          />
          {user.status}
        </span>

        <span className="text-[11px] text-slate-400 flex items-center gap-1">
          <Calendar size={12} className="text-slate-400" />
          <span>Joined {joinedOn(user)}</span>
        </span>
      </div>
    </div>
  );
}

function UserListItem({
  user,
  isSelected,
  onClick,
  onEdit,
  onToggleStatus,
  onResetPassword,
  onDelete,
  onViewPermissions,
}) {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const menuRef = useRef(null);

  useEffect(() => {
    function handleClickOutside(e) {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setIsMenuOpen(false);
      }
    }
    if (isMenuOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isMenuOpen]);

  const badgeStyle = getRoleBadgeStyle(user.role);

  return (
    <div
      onClick={onClick}
      className={`group relative bg-white border rounded-2xl px-4 py-3.5 transition-all duration-150 cursor-pointer ${
        isSelected
          ? 'border-[#1f6bff] ring-2 ring-blue-500/20 shadow-md bg-blue-50/10'
          : 'border-slate-200/90 hover:border-blue-300 hover:shadow-md'
      }`}
    >
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <UserInitials name={user.name} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="font-bold text-slate-900 text-sm leading-tight group-hover:text-blue-600 transition-colors truncate">
                {user.name}
              </h4>
              <span
                className={`inline-flex max-w-full items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold truncate ${badgeStyle}`}
              >
                {user.role || 'No role'}
              </span>
            </div>
            <p className="text-xs text-slate-500 truncate mt-0.5" title={user.email}>
              {user.email}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2 text-xs text-slate-600 sm:grid-cols-3 lg:w-[460px] lg:flex-shrink-0">
          <div className="flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2">
            <Building2 size={13} className="text-slate-400 flex-shrink-0" />
            <span className="truncate">{user.department || 'No department'}</span>
          </div>
          <div className="flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2">
            <span
              className={`h-2 w-2 rounded-full ${
                user.status === 'Active' ? 'bg-emerald-500' : 'bg-rose-500'
              }`}
            />
            <span className={user.status === 'Active' ? 'text-emerald-700' : 'text-rose-600'}>
              {user.status}
            </span>
          </div>
          <div className="flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2">
            <Calendar size={13} className="text-slate-400 flex-shrink-0" />
            <span className="truncate">Joined {joinedOn(user)}</span>
          </div>
        </div>

        <div className="relative self-end lg:self-auto" ref={menuRef}>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setIsMenuOpen(!isMenuOpen);
            }}
            aria-label={`Actions for ${user.name}`}
            title="More actions"
            aria-haspopup="menu"
            aria-expanded={isMenuOpen}
            className="w-9 h-9 rounded-xl border border-slate-200 flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
          >
            <MoreVertical size={16} />
          </button>

          {isMenuOpen && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute right-0 top-11 z-30 w-44 bg-white border border-slate-200 rounded-xl shadow-xl py-1 text-xs text-slate-700 animate-in fade-in zoom-in-95 duration-100"
            >
              <button
                onClick={() => {
                  setIsMenuOpen(false);
                  onClick();
                }}
                className="w-full px-3 py-2 text-left hover:bg-slate-50 flex items-center gap-2"
              >
                <Eye size={14} className="text-slate-500" />
                <span>View Details</span>
              </button>
              <button
                onClick={() => {
                  setIsMenuOpen(false);
                  onEdit();
                }}
                className="w-full px-3 py-2 text-left hover:bg-slate-50 flex items-center gap-2"
              >
                <Edit2 size={14} className="text-slate-500" />
                <span>Edit User</span>
              </button>
              <button
                onClick={() => {
                  setIsMenuOpen(false);
                  onViewPermissions();
                }}
                className="w-full px-3 py-2 text-left hover:bg-slate-50 flex items-center gap-2"
              >
                <ShieldCheck size={14} className="text-blue-600" />
                <span>Permissions</span>
              </button>
              <button
                onClick={() => {
                  setIsMenuOpen(false);
                  onResetPassword();
                }}
                className="w-full px-3 py-2 text-left hover:bg-slate-50 flex items-center gap-2"
              >
                <KeyRound size={14} className="text-slate-500" />
                <span>Reset Password</span>
              </button>
              <button
                onClick={() => {
                  setIsMenuOpen(false);
                  onToggleStatus();
                }}
                className="w-full px-3 py-2 text-left hover:bg-slate-50 flex items-center gap-2"
              >
                {user.status === 'Active' ? (
                  <>
                    <UserMinus size={14} className="text-amber-600" />
                    <span>Disable Account</span>
                  </>
                ) : (
                  <>
                    <UserPlus size={14} className="text-emerald-600" />
                    <span>Enable Account</span>
                  </>
                )}
              </button>
              <div className="h-px bg-slate-100 my-1" />
              <button
                onClick={() => {
                  setIsMenuOpen(false);
                  onDelete();
                }}
                className="w-full px-3 py-2 text-left hover:bg-rose-50 text-rose-600 flex items-center gap-2"
              >
                <Trash2 size={14} />
                <span>Delete User</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default UsersPage;
