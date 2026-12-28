import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { formatDisplayDate } from '../../utils/dateUtils';
import {
  Plus,
  Search,
  Building2,
  CreditCard,
  PauseCircle,
  PlayCircle,
  Users,
  LogIn,
  X,
  RefreshCw,
  Plug,
  Eye,
  EyeOff,
  Shield,
  Trash2,
  AlertCircle,
  Clock,
  CheckCircle2,
  XCircle,
  Mail,
  Phone,
  Globe,
  Calendar,
  Briefcase,
  KeyRound,
  ArrowLeft,
} from 'lucide-react';
import superadminService from '../../services/superadminService';
import { describeError } from '../../services/resourceSync';
import { useAppStore } from '../../stores/appStore';
import { PageHeader } from '../../components/ui/PageHeader';
import { Pagination } from '../../components/ui/Pagination';
import { PermissionPicker } from '../administration/PermissionPicker';
import { validatePhone } from '../../utils/validators';
import {
  convertCurrencyAmount,
  currencyLabelFor,
  fetchLiveExchangeRates,
  formatMoney,
  normalizeCurrencyCode,
  roundCurrencyAmount,
} from '../../utils/currencyUtils';

/** `first_name` / `firstName` -> `First name`. */
function humanizeField(key) {
  const words = String(key).replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The API's specific reason for a failed request. A 400 carries its detail in
 * `field_errors` while `message` is only the generic "Some fields need
 * attention.", so every field error is listed, e.g.
 * "Password: This password is too common."
 */
function formatApiError(err, fallback) {
  const lines = [];
  const walk = (value, path) => {
    if (value == null || value === '') return;
    if (Array.isArray(value)) {
      value.forEach((item) => walk(item, path));
      return;
    }
    if (typeof value === 'object') {
      Object.entries(value).forEach(([key, nested]) => walk(nested, [...path, key]));
      return;
    }
    const field = path.filter((key) => !/^(non_field_errors|__all__|detail|\d+)$/.test(key)).map(humanizeField).join(' ');
    const line = field ? `${field}: ${value}` : String(value);
    if (!lines.includes(line)) lines.push(line);
  };
  walk(err?.payload?.field_errors, []);
  walk(err?.payload?.non_field_errors, []);
  if (lines.length) return lines.join(' ');
  return describeError(err) || fallback;
}

const STATUS_BADGE = {
  active: 'bg-emerald-500/10 text-success-text border-emerald-500/20',
  trialing: 'bg-sky-500/10 text-info-text border-sky-500/20',
  past_due: 'bg-amber-500/10 text-warning-text border-amber-500/20',
  suspended: 'bg-rose-500/10 text-danger-text border-rose-500/20',
  cancelled: 'bg-soft text-muted border-border',
  expired: 'bg-rose-500/15 text-danger-text border-rose-500/30',
  extra_time: 'bg-amber-500/15 text-warning-text border-amber-500/30',
};

export default function SuperAdminTenantsPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [tenants, setTenants] = useState([]);
  const [plans, setPlans] = useState([]);
  const [featureCatalogue, setFeatureCatalogue] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState(() => searchParams.get('status') || '');
  const [totalTenants, setTotalTenants] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [activeTab, setActiveTab] = useState('tenants');
  const [renewalRequests, setRenewalRequests] = useState([]);
  const [pendingRenewalCount, setPendingRenewalCount] = useState(0);
  const [renewalStatusFilter, setRenewalStatusFilter] = useState('pending');
  const [renewalLoading, setRenewalLoading] = useState(false);
  const [processingRequestId, setProcessingRequestId] = useState(null);

  const [extraTimeModalTenant, setExtraTimeModalTenant] = useState(null);
  const [detailTenant, setDetailTenant] = useState(null);
  const [detailUsers, setDetailUsers] = useState([]);
  const [detailUsersLoading, setDetailUsersLoading] = useState(false);
  const [detailPasswordOpen, setDetailPasswordOpen] = useState(false);
  const [detailPasswordForm, setDetailPasswordForm] = useState({
    userId: '',
    newPassword: '',
    confirmPassword: '',
  });
  const [showDetailNewPassword, setShowDetailNewPassword] = useState(false);
  const [showDetailConfirmPassword, setShowDetailConfirmPassword] = useState(false);
  const [changingDetailPassword, setChangingDetailPassword] = useState(false);
  const [detailPasswordError, setDetailPasswordError] = useState('');
  const [detailPasswordSuccess, setDetailPasswordSuccess] = useState('');
  const [extraTimeForm, setExtraTimeForm] = useState({ extra_days: 7, notes: '' });
  const [savingExtraTime, setSavingExtraTime] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const [createFieldErrors, setCreateFieldErrors] = useState({});
  const createFormRef = useRef(null);
  const [showCreateAdminPassword, setShowCreateAdminPassword] = useState(false);
  const [fxRates, setFxRates] = useState(null);

  // Plan prices are stored in each plan's own currency (INR by default); the
  // create-tenant form shows them converted into the tenant's chosen currency.
  useEffect(() => {
    let alive = true;
    fetchLiveExchangeRates()
      .then((rates) => {
        if (alive && rates) setFxRates(rates);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  const planCurrencyOf = (plan) => normalizeCurrencyCode(plan?.currency || 'INR');
  const convertPlanAmount = (amount, plan, toCode) => {
    const target = normalizeCurrencyCode(toCode);
    return roundCurrencyAmount(
      convertCurrencyAmount(Number(amount || 0), planCurrencyOf(plan), target, fxRates),
      target
    );
  };
  /** Format a plan amount in `toCode`; '~' marks an exchange-rate estimate. */
  const formatPlanAmount = (amount, plan, toCode) => {
    const target = normalizeCurrencyCode(toCode);
    const approx = planCurrencyOf(plan) !== target ? '~' : '';
    return `${approx}${formatMoney(convertPlanAmount(amount, plan, target), target)}`;
  };
  const [createForm, setCreateForm] = useState({
    name: '',
    slug: '',
    industry: '',
    contact_name: '',
    contact_email: '',
    contact_phone: '',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
    fy_start_month: 4,
    is_demo: false,
    notes: '',
    plan_id: '',
    billing_cycle: 'monthly',
    subscription_status: 'active',
    duration_days: 30,
    custom_price: '',
    extra_users: 0,
    admin_name: '',
    admin_email: '',
    admin_password: '',
    allowed_integrations: [],
  });
  const [integrationCatalogue, setIntegrationCatalogue] = useState([]);

  const [planModalTenant, setPlanModalTenant] = useState(null);
  const [planForm, setPlanForm] = useState({
    plan_id: '',
    billing_cycle: 'monthly',
    status: 'active',
    duration_days: 30,
    custom_price: '',
    extra_users: 0,
    extra_features: {},
    notes: '',
  });
  const [assigning, setAssigning] = useState(false);

  const [usersModal, setUsersModal] = useState({ open: false, tenant: null, users: [], roles: [] });
  const [addEmployeeOpen, setAddEmployeeOpen] = useState(false);
  const [showAddEmployeePassword, setShowAddEmployeePassword] = useState(false);
  const [addEmployeeForm, setAddEmployeeForm] = useState({
    name: '',
    email: '',
    password: '',
    phone: '',
    department: '',
    roleId: '',
    add_extra_seat: false,
  });
  const [addingEmployee, setAddingEmployee] = useState(false);
  const [addEmployeeError, setAddEmployeeError] = useState('');

  const [rolesModal, setRolesModal] = useState({
    open: false,
    tenant: null,
    roles: [],
    selectedRoleId: null,
    loading: false,
  });
  const [permissionCatalogue, setPermissionCatalogue] = useState([]);
  const [roleDraft, setRoleDraft] = useState({
    name: '',
    description: '',
    isActive: true,
    permissions: [],
  });
  const [newRoleOpen, setNewRoleOpen] = useState(false);
  const [newRoleForm, setNewRoleForm] = useState({
    name: '',
    description: '',
    permissions: [],
  });
  const [savingRole, setSavingRole] = useState(false);
  const [roleError, setRoleError] = useState('');

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return;
      if (extraTimeModalTenant) setExtraTimeModalTenant(null);
      else if (planModalTenant) setPlanModalTenant(null);
      else if (usersModal.open) setUsersModal({ open: false, tenant: null, users: [], roles: [] });
      else if (rolesModal.open) setRolesModal({ open: false, tenant: null, roles: [], selectedRoleId: null, loading: false });
      else if (detailTenant) setDetailTenant(null);
      else if (createOpen) setCreateOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [extraTimeModalTenant, planModalTenant, usersModal.open, rolesModal.open, detailTenant, createOpen]);

  const loadData = async (overrides = {}) => {
    const targetPage = overrides.page ?? page;
    const targetPageSize = overrides.pageSize ?? pageSize;
    setLoading(true);
    setError('');
    try {
      const [tenantsRes, plansRes, catRes, renewalsRes] = await Promise.all([
        superadminService.listTenants({
          search,
          status: statusFilter,
          page: targetPage,
          page_size: targetPageSize,
        }),
        superadminService.listPlans(),
        superadminService.getIntegrationCatalogue().catch(() => ({ categories: [] })),
        superadminService.listRenewalRequests({ status: renewalStatusFilter }).catch(() => ({ results: [], pendingCount: 0 })),
      ]);
      const tList = tenantsRes.results || tenantsRes.data || tenantsRes || [];
      const pList = plansRes.results || [];
      const cats = catRes.categories || catRes.data?.categories || [];
      setIntegrationCatalogue(cats.flatMap((c) => c.integrations || []));
      setTenants(Array.isArray(tList) ? tList : []);
      setTotalTenants(tenantsRes.count ?? (Array.isArray(tList) ? tList.length : 0));
      setPlans(pList);
      setFeatureCatalogue(plansRes.featureCatalogue || []);
      setRenewalRequests(Array.isArray(renewalsRes?.results) ? renewalsRes.results : []);
      setPendingRenewalCount(renewalsRes?.pendingCount || 0);
      const activePlans = pList.filter((p) => p.isActive !== false);
      if ((activePlans.length > 0 || pList.length > 0) && !createForm.plan_id) {
        setCreateForm((prev) => ({ ...prev, plan_id: (activePlans[0] || pList[0]).id }));
      }
    } catch (err) {
      setError(formatApiError(err, 'Failed to load tenants.'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilter, page, pageSize, renewalStatusFilter]);

  const loadRenewalRequests = async (statusVal = renewalStatusFilter) => {
    setRenewalLoading(true);
    try {
      const res = await superadminService.listRenewalRequests({ status: statusVal });
      setRenewalRequests(Array.isArray(res?.results) ? res.results : []);
      setPendingRenewalCount(res?.pendingCount || 0);
    } catch (err) {
      setError(formatApiError(err, 'Failed to load renewal requests.'));
    } finally {
      setRenewalLoading(false);
    }
  };

  const handleApproveRenewal = async (reqItem) => {
    setProcessingRequestId(reqItem.id);
    setError('');
    try {
      await superadminService.approveRenewalRequest(reqItem.id, {});
      await loadData();
    } catch (err) {
      setError(formatApiError(err, 'Failed to confirm renewal request.'));
    } finally {
      setProcessingRequestId(null);
    }
  };

  const handleRejectRenewal = async (reqItem) => {
    setProcessingRequestId(reqItem.id);
    setError('');
    try {
      await superadminService.rejectRenewalRequest(reqItem.id, {
        admin_notes: 'Declined by SuperAdmin',
      });
      await loadData();
    } catch (err) {
      setError(formatApiError(err, 'Failed to decline renewal request.'));
    } finally {
      setProcessingRequestId(null);
    }
  };

  const openTenantDetail = async (tenant) => {
    setDetailTenant(tenant);
    setDetailPasswordOpen(false);
    setDetailPasswordError('');
    setDetailPasswordSuccess('');
    setShowDetailNewPassword(false);
    setShowDetailConfirmPassword(false);
    setDetailPasswordForm({ userId: '', newPassword: '', confirmPassword: '' });
    setDetailUsers([]);
    setDetailUsersLoading(true);
    try {
      const res = await superadminService.listTenantUsers(tenant.id);
      const uList = res.results || res.data || res || [];
      const list = Array.isArray(uList) ? uList : [];
      setDetailUsers(list);
      const defaultUser =
        list.find((u) => u.role?.code === 'AD' || u.roleCode === 'AD') || list[0];
      if (defaultUser) {
        setDetailPasswordForm((f) => ({ ...f, userId: defaultUser.id }));
      }
    } catch {
      setDetailUsers([]);
    } finally {
      setDetailUsersLoading(false);
    }
  };

  const handleChangeTenantPassword = async (e) => {
    e.preventDefault();
    if (!detailTenant) return;
    setDetailPasswordError('');
    setDetailPasswordSuccess('');

    const pwd = detailPasswordForm.newPassword;
    if (!pwd || pwd.length < 8) {
      setDetailPasswordError('Password must be at least 8 characters.');
      return;
    }
    if (pwd !== detailPasswordForm.confirmPassword) {
      setDetailPasswordError('Passwords do not match.');
      return;
    }

    setChangingDetailPassword(true);
    try {
      const payload = { new_password: pwd };
      if (detailPasswordForm.userId) {
        payload.user_id = detailPasswordForm.userId;
      }
      const res = await superadminService.changeTenantPassword(detailTenant.id, payload);
      setDetailPasswordSuccess(res?.detail || 'Password updated successfully.');
      setDetailPasswordForm((f) => ({ ...f, newPassword: '', confirmPassword: '' }));
    } catch (err) {
      setDetailPasswordError(formatApiError(err, 'Failed to update password.'));
    } finally {
      setChangingDetailPassword(false);
    }
  };

  const openExtraTimeModal = (tenant) => {
    setExtraTimeModalTenant(tenant);
    setExtraTimeForm({ extra_days: 7, notes: tenant?.subscription?.extraTimeNote || '' });
  };

  const handleSaveExtraTime = async (e, { clear = false } = {}) => {
    if (e) e.preventDefault();
    if (!extraTimeModalTenant) return;
    setSavingExtraTime(true);
    setError('');
    try {
      await superadminService.grantExtraTime(extraTimeModalTenant.id, {
        extra_days: clear ? 0 : Number(extraTimeForm.extra_days || 0),
        clear,
        notes: extraTimeForm.notes,
      });
      setExtraTimeModalTenant(null);
      await loadData();
    } catch (err) {
      setError(formatApiError(err, 'Failed to update extra time.'));
    } finally {
      setSavingExtraTime(false);
    }
  };

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    if (page !== 1) {
      setPage(1);
    } else {
      loadData({ page: 1 });
    }
  };

  const CREATE_FIELD_LABELS = {
    name: 'Company / Tenant Name',
    slug: 'Workspace Slug',
    contact_email: 'Contact Email',
    contact_phone: 'Contact Phone',
    plan_id: 'Subscription Plan',
    admin_name: 'Admin Name',
    admin_email: 'Admin Email',
    admin_password: 'Password',
  };

  const updateCreateField = (field, value) => {
    setCreateForm((prev) => ({ ...prev, [field]: value }));
    if (createFieldErrors[field]) {
      setCreateFieldErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
  };

  const scrollToCreateField = (fieldKey) => {
    if (!fieldKey || !createFormRef.current) return;
    const el = createFormRef.current.querySelector(`[data-create-field="${fieldKey}"]`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const focusable = el.querySelector('input, select, textarea') || el;
      if (typeof focusable.focus === 'function') {
        focusable.focus({ preventScroll: true });
      }
    }
  };

  const validateCreateForm = () => {
    const errors = {};
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    if (!createForm.name.trim()) {
      errors.name = 'Company / Tenant Name is required.';
    }
    if (createForm.contact_email.trim() && !emailRe.test(createForm.contact_email.trim())) {
      errors.contact_email = 'Please enter a valid contact email address.';
    }
    if (createForm.contact_phone.trim()) {
      const phoneRes = validatePhone(createForm.contact_phone, false);
      if (!phoneRes.isValid) {
        errors.contact_phone = phoneRes.message;
      }
    }
    if (!createForm.plan_id) {
      errors.plan_id = 'Please select a subscription plan.';
    }
    if (!createForm.admin_email.trim()) {
      errors.admin_email = 'Admin Email is required.';
    } else if (!emailRe.test(createForm.admin_email.trim())) {
      errors.admin_email = 'Please enter a valid admin email address.';
    }
    if (!createForm.admin_password) {
      errors.admin_password = 'Password is required (min 8 characters).';
    } else if (createForm.admin_password.length < 8) {
      errors.admin_password = 'Password must be at least 8 characters.';
    }

    return errors;
  };

  const openCreateModal = () => {
    setCreateError('');
    setCreateFieldErrors({});
    setCreateOpen(true);
  };

  const closeCreateModal = () => {
    setCreateError('');
    setCreateFieldErrors({});
    setCreateOpen(false);
  };

  const handleCreateTenant = async (e, openIntegrationsAfter = false) => {
    if (e?.preventDefault) e.preventDefault();
    setCreateError('');
    setCreateFieldErrors({});

    const validationErrors = validateCreateForm();
    if (Object.keys(validationErrors).length > 0) {
      setCreateFieldErrors(validationErrors);
      setCreateError('Please fill in all required fields highlighted below.');
      const firstKey = Object.keys(validationErrors)[0];
      requestAnimationFrame(() => scrollToCreateField(firstKey));
      return;
    }

    setCreating(true);
    try {
      const payload = {
        ...createForm,
        name: createForm.name.trim(),
        admin_name: createForm.admin_name.trim() || 'Administrator',
        admin_email: createForm.admin_email.trim(),
        fy_start_month: Number(createForm.fy_start_month || 4),
        // The override is typed in the tenant's selected currency; the
        // subscription stores it in the plan's own currency (as MRR and
        // renewals read it), so convert it back before sending.
        custom_price:
          createForm.custom_price === ''
            ? null
            : Math.round(
                convertCurrencyAmount(
                  Number(createForm.custom_price),
                  normalizeCurrencyCode(createForm.currency),
                  planCurrencyOf(plans.find((p) => p.id === createForm.plan_id)),
                  fxRates
                ) * 100
              ) / 100,
        extra_users: Number(createForm.extra_users || 0),
        duration_days: Number(createForm.duration_days || 30),
      };
      const created = await superadminService.createTenant(payload);
      setCreateOpen(false);
      setCreateError('');
      setCreateFieldErrors({});
      setCreateForm((prev) => ({
        ...prev,
        name: '',
        slug: '',
        industry: '',
        contact_name: '',
        contact_email: '',
        contact_phone: '',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        fy_start_month: 4,
        is_demo: false,
        notes: '',
        custom_price: '',
        extra_users: 0,
        allowed_integrations: [],
        admin_name: '',
        admin_email: '',
        admin_password: '',
      }));
      if (openIntegrationsAfter && created?.id) {
        navigate(`/superadmin/integrations?tenant=${created.id}`);
        return;
      }
      await loadData();
    } catch (err) {
      const rawFieldErrors = err?.payload?.field_errors;
      const parsedFieldErrors = {};
      if (rawFieldErrors && typeof rawFieldErrors === 'object') {
        Object.entries(rawFieldErrors).forEach(([key, val]) => {
          const msg = Array.isArray(val) ? val[0] : val;
          if (msg) parsedFieldErrors[key] = String(msg);
        });
      }
      setCreateFieldErrors(parsedFieldErrors);
      const nonField = err?.payload?.non_field_errors;
      const nonFieldMsg = Array.isArray(nonField) ? nonField[0] : nonField;
      setCreateError(
        nonFieldMsg ||
          err?.message ||
          (Object.keys(parsedFieldErrors).length > 0
            ? 'Please check the highlighted fields below.'
            : 'Failed to create tenant.'),
      );
      const firstKey = Object.keys(parsedFieldErrors)[0];
      if (firstKey) {
        requestAnimationFrame(() => scrollToCreateField(firstKey));
      }
    } finally {
      setCreating(false);
    }
  };

  const openAssignPlan = (tenant) => {
    const sub = tenant.subscription;
    setPlanModalTenant(tenant);
    setPlanForm({
      plan_id: sub?.planId || plans[0]?.id || '',
      billing_cycle: sub?.billingCycle || 'monthly',
      status: sub?.status || 'active',
      duration_days: sub?.billingCycle === 'yearly' ? 365 : 30,
      custom_price: sub?.customPrice ?? '',
      extra_users: sub?.extraUsers ?? 0,
      extra_features: sub?.extraFeatures ? { ...sub.extraFeatures } : {},
      notes: sub?.notes || '',
    });
  };

  const handleAssignPlan = async (e) => {
    e.preventDefault();
    if (!planModalTenant) return;
    setAssigning(true);
    setError('');
    try {
      const selectedPlan = plans.find((p) => p.id === planForm.plan_id);
      const cleanedExtra = {};
      Object.entries(planForm.extra_features || {}).forEach(([k, v]) => {
        if (v && !selectedPlan?.features?.[k]) {
          cleanedExtra[k] = true;
        }
      });
      await superadminService.assignPlan(planModalTenant.id, {
        ...planForm,
        extra_features: cleanedExtra,
        extra_users: Number(planForm.extra_users || 0),
        custom_price: planForm.custom_price === '' ? null : Number(planForm.custom_price),
        duration_days: Number(planForm.duration_days || 30),
      });
      setPlanModalTenant(null);
      await loadData();
    } catch (err) {
      setError(formatApiError(err, 'Failed to assign subscription plan.'));
    } finally {
      setAssigning(false);
    }
  };

  const handleToggleSuspend = async (tenant) => {
    try {
      if (tenant.status === 'Suspended') {
        await superadminService.activateTenant(tenant.id);
      } else {
        await superadminService.suspendTenant(tenant.id);
      }
      await loadData();
    } catch (err) {
      setError(formatApiError(err, 'Failed to update tenant status.'));
    }
  };

  const handleViewUsers = async (tenant) => {
    try {
      const [usersRes, rolesRes] = await Promise.all([
        superadminService.listTenantUsers(tenant.id),
        superadminService.listTenantRoles(tenant.id).catch(() => ({ results: [] })),
      ]);
      const users = usersRes.results || usersRes.data || usersRes || [];
      const roles = rolesRes.results || rolesRes.data || rolesRes || [];
      setAddEmployeeOpen(false);
      setAddEmployeeError('');
      setAddEmployeeForm({ name: '', email: '', password: '', phone: '', department: '', roleId: '', add_extra_seat: false });
      setUsersModal({
        open: true,
        tenant,
        users: Array.isArray(users) ? users : [],
        roles: Array.isArray(roles) ? roles : [],
      });
    } catch (err) {
      setError(formatApiError(err, 'Failed to load tenant users.'));
    }
  };

  const handleAddTenantEmployee = async (e) => {
    e.preventDefault();
    if (!usersModal.tenant) return;
    setAddEmployeeError('');
    if (!addEmployeeForm.name.trim() || !addEmployeeForm.email.trim()) {
      setAddEmployeeError('Name and email are required.');
      return;
    }
    if (!addEmployeeForm.roleId) {
      setAddEmployeeError('Please select a role for this user.');
      return;
    }
    const employeePhoneRes = validatePhone(addEmployeeForm.phone, false);
    if (!employeePhoneRes.isValid) {
      setAddEmployeeError(employeePhoneRes.message);
      return;
    }
    setAddingEmployee(true);
    try {
      const payload = {
        name: addEmployeeForm.name.trim(),
        email: addEmployeeForm.email.trim(),
        phone: addEmployeeForm.phone.trim() || undefined,
        department: addEmployeeForm.department.trim() || undefined,
        roleId: addEmployeeForm.roleId || undefined,
      };
      if (addEmployeeForm.password.trim()) {
        payload.password = addEmployeeForm.password.trim();
      }
      if (addEmployeeForm.add_extra_seat) {
        payload.add_extra_seat = true;
      }
      await superadminService.createTenantUser(usersModal.tenant.id, payload);
      const [usersRes] = await Promise.all([
        superadminService.listTenantUsers(usersModal.tenant.id),
        loadData(),
      ]);
      const users = usersRes.results || usersRes.data || usersRes || [];
      setUsersModal((prev) => ({
        ...prev,
        users: Array.isArray(users) ? users : [],
        tenant:
          addEmployeeForm.add_extra_seat && prev.tenant?.subscription
            ? {
                ...prev.tenant,
                subscription: {
                  ...prev.tenant.subscription,
                  extraUsers: Number(prev.tenant.subscription.extraUsers || 0) + 1,
                  totalAllowedUsers:
                    prev.tenant.subscription.maxUsers > 0
                      ? Number(prev.tenant.subscription.totalAllowedUsers || prev.tenant.subscription.maxUsers) + 1
                      : 0,
                  extraUsersMonthlyCost:
                    Number(prev.tenant.subscription.extraUsersMonthlyCost || 0) +
                    Number(prev.tenant.subscription.pricePerExtraUser || 0),
                },
              }
            : prev.tenant,
      }));
      setAddEmployeeForm({ name: '', email: '', password: '', phone: '', department: '', roleId: '', add_extra_seat: false });
      setAddEmployeeOpen(false);
    } catch (err) {
      setAddEmployeeError(formatApiError(err, 'Failed to add employee.'));
    } finally {
      setAddingEmployee(false);
    }
  };

  const handleOpenRolesModal = async (tenant) => {
    setRoleError('');
    setNewRoleOpen(false);
    setNewRoleForm({ name: '', description: '', permissions: [] });
    setRolesModal({ open: true, tenant, roles: [], selectedRoleId: null, loading: true });
    try {
      const [rolesRes, catRes] = await Promise.all([
        superadminService.listTenantRoles(tenant.id),
        permissionCatalogue.length > 0
          ? Promise.resolve({ modules: permissionCatalogue })
          : superadminService.getPermissionCatalogue(),
      ]);
      const rolesList = rolesRes?.results || rolesRes?.data || rolesRes || [];
      const modules = catRes?.modules || [];
      if (modules.length > 0 && permissionCatalogue.length === 0) {
        setPermissionCatalogue(modules);
      }
      const normalized = Array.isArray(rolesList) ? rolesList : [];
      const first = normalized[0] || null;
      setRolesModal({
        open: true,
        tenant,
        roles: normalized,
        selectedRoleId: first?.id || null,
        loading: false,
      });
      if (first) {
        setRoleDraft({
          name: first.name || '',
          description: first.description || '',
          isActive: first.isActive ?? first.is_active ?? true,
          permissions: Array.isArray(first.permissions) ? first.permissions : [],
        });
      }
    } catch (err) {
      setRoleError(formatApiError(err, 'Failed to load tenant roles.'));
      setRolesModal((prev) => ({ ...prev, loading: false }));
    }
  };

  const handleSelectRole = (role) => {
    setRoleError('');
    setNewRoleOpen(false);
    setRolesModal((prev) => ({ ...prev, selectedRoleId: role.id }));
    setRoleDraft({
      name: role.name || '',
      description: role.description || '',
      isActive: role.isActive ?? role.is_active ?? true,
      permissions: Array.isArray(role.permissions) ? role.permissions : [],
    });
  };

  const handleSaveRole = async (e) => {
    e?.preventDefault();
    if (!rolesModal.tenant || !rolesModal.selectedRoleId) return;
    setRoleError('');
    setSavingRole(true);
    try {
      const updated = await superadminService.updateTenantRole(
        rolesModal.tenant.id,
        rolesModal.selectedRoleId,
        {
          name: roleDraft.name.trim(),
          description: roleDraft.description,
          is_active: roleDraft.isActive,
          permissions: roleDraft.permissions,
        }
      );
      setRolesModal((prev) => ({
        ...prev,
        roles: prev.roles.map((r) => (r.id === updated.id ? updated : r)),
      }));
    } catch (err) {
      setRoleError(formatApiError(err, 'Failed to update role.'));
    } finally {
      setSavingRole(false);
    }
  };

  const handleCreateRole = async (e) => {
    e.preventDefault();
    if (!rolesModal.tenant || !newRoleForm.name.trim()) return;
    setRoleError('');
    setSavingRole(true);
    try {
      const created = await superadminService.createTenantRole(rolesModal.tenant.id, {
        name: newRoleForm.name.trim(),
        description: newRoleForm.description.trim(),
        permissions: newRoleForm.permissions,
      });
      setRolesModal((prev) => ({
        ...prev,
        roles: [...prev.roles, created].sort((a, b) => a.name.localeCompare(b.name)),
        selectedRoleId: created.id,
      }));
      setRoleDraft({
        name: created.name || '',
        description: created.description || '',
        isActive: created.isActive ?? created.is_active ?? true,
        permissions: Array.isArray(created.permissions) ? created.permissions : [],
      });
      setNewRoleForm({ name: '', description: '', permissions: [] });
      setNewRoleOpen(false);
    } catch (err) {
      setRoleError(formatApiError(err, 'Failed to create role.'));
    } finally {
      setSavingRole(false);
    }
  };

  const handleDeleteRole = async (role) => {
    if (!rolesModal.tenant || !role) return;
    setRoleError('');
    setSavingRole(true);
    try {
      await superadminService.deleteTenantRole(rolesModal.tenant.id, role.id);
      const remaining = rolesModal.roles.filter((r) => r.id !== role.id);
      const nextSelected = remaining[0] || null;
      setRolesModal((prev) => ({
        ...prev,
        roles: remaining,
        selectedRoleId: nextSelected?.id || null,
      }));
      if (nextSelected) {
        setRoleDraft({
          name: nextSelected.name || '',
          description: nextSelected.description || '',
          isActive: nextSelected.isActive ?? nextSelected.is_active ?? true,
          permissions: Array.isArray(nextSelected.permissions) ? nextSelected.permissions : [],
        });
      }
    } catch (err) {
      setRoleError(formatApiError(err, 'Failed to delete role.'));
    } finally {
      setSavingRole(false);
    }
  };

  const handleSwitchWorkspace = async (tenant) => {
    if (tenant?.status === 'Suspended' || tenant?.status === 'Cancelled') {
      setError(`Cannot enter "${tenant.name}" because its status is ${tenant.status}. Activate it first.`);
      return;
    }
    try {
      const res = await superadminService.switchTenantToken(tenant.id);
      if (res?.access) {
        try {
          sessionStorage.removeItem('evenmore_auth_token');
          sessionStorage.removeItem('evenmore_refresh_token');
          localStorage.removeItem('evenmore_company_profile');
        } catch {}
        localStorage.setItem('evenmore_auth_token', res.access);
        if (res.refresh) localStorage.setItem('evenmore_refresh_token', res.refresh);
        useAppStore.getState().setTenant?.(res.client);
        window.location.assign('/crm/dashboard');
      }
    } catch (err) {
      setError(describeError(err, 'Failed to switch into tenant workspace.'));
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Tenants & Customers"
        subtitle="Onboard new SaaS customers, manage subscriptions, and monitor tenant workspaces."
        breadcrumb={[
          { label: 'SuperAdmin', path: '/superadmin/dashboard' },
          { label: 'Tenants', isCurrent: true },
        ]}
        actions={
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 bg-primary hover:bg-primary-hover text-white text-xs font-semibold px-4 py-2 rounded-[var(--btn-radius)] cursor-pointer"
          >
            <Plus size={15} />
            Add Tenant / Customer
          </button>
        }
      />

      {/* Tab Switcher */}
      <div className="flex items-center gap-2 border-b border-border pb-1">
        <button
          type="button"
          onClick={() => setActiveTab('tenants')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeTab === 'tenants'
              ? 'bg-primary text-white shadow-xs'
              : 'text-muted hover:text-text hover:bg-soft'
          }`}
        >
          Tenants ({totalTenants})
        </button>
        <button
          type="button"
          onClick={() => {
            setActiveTab('renewals');
            loadRenewalRequests();
          }}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition inline-flex items-center gap-2 cursor-pointer ${
            activeTab === 'renewals'
              ? 'bg-primary text-white shadow-xs'
              : 'text-muted hover:text-text hover:bg-soft'
          }`}
        >
          Renewal Requests
          {pendingRenewalCount > 0 && (
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold ${
                activeTab === 'renewals'
                  ? 'bg-white text-primary'
                  : 'bg-rose-500 text-white'
              }`}
            >
              {pendingRenewalCount}
            </span>
          )}
        </button>
      </div>

      {activeTab === 'renewals' ? (
        <div className="space-y-4">
          <div className="bg-card rounded-2xl border border-border p-4 flex flex-wrap items-center justify-between gap-3 shadow-card">
            <div className="flex items-center gap-2">
              {['pending', 'approved', 'rejected', 'all'].map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setRenewalStatusFilter(st)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold capitalize cursor-pointer transition ${
                    renewalStatusFilter === st
                      ? 'bg-primary/15 text-primary-text border border-primary/30'
                      : 'bg-soft text-muted hover:text-text border border-transparent'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => loadRenewalRequests()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl border border-border bg-card hover:bg-card-hover text-xs font-semibold text-text cursor-pointer"
            >
              <RefreshCw size={13} />
              Refresh
            </button>
          </div>

          <div className="bg-card rounded-2xl border border-border shadow-card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1120px] text-left border-collapse">
                <thead>
                  <tr className="bg-table-head border-b border-border text-[11px] font-bold uppercase tracking-wider text-muted">
                    <th className="py-3.5 px-5">Tenant</th>
                    <th className="py-3.5 px-4">Requested Plan</th>
                    <th className="py-3.5 px-4">Duration</th>
                    <th className="py-3.5 px-4">Requested By</th>
                    <th className="py-3.5 px-4">Notes</th>
                    <th className="py-3.5 px-4">Status</th>
                    <th className="py-3.5 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle text-sm">
                  {renewalLoading ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-muted">
                        Loading renewal requests...
                      </td>
                    </tr>
                  ) : renewalRequests.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-muted">
                        No {renewalStatusFilter === 'all' ? '' : renewalStatusFilter} renewal requests found.
                      </td>
                    </tr>
                  ) : (
                    renewalRequests.map((req) => (
                      <tr key={req.id} className="hover:bg-table-row-hover transition-colors">
                        <td className="py-3.5 px-5">
                          <div className="font-bold text-text">{req.clientName}</div>
                          <div className="text-xs text-muted">{req.clientSlug}</div>
                        </td>
                        <td className="py-3.5 px-4">
                          <span className="inline-block text-xs font-bold px-2.5 py-1 rounded-full bg-soft text-primary-text">
                            {req.planName}
                          </span>
                          <span className="ml-1.5 text-xs text-muted capitalize">
                            ({req.billingCycle})
                          </span>
                        </td>
                        <td className="py-3.5 px-4 text-xs font-semibold text-text">
                          {req.durationDays || (req.billingCycle === 'yearly' ? 365 : 30)} days
                        </td>
                        <td className="py-3.5 px-4 text-xs text-text-secondary">
                          <div>{req.requestedByName || '—'}</div>
                          <div className="text-muted">{req.requestedByEmail}</div>
                        </td>
                        <td className="py-3.5 px-4 text-xs text-muted max-w-[220px] truncate">
                          {req.tenantNotes || '—'}
                        </td>
                        <td className="py-3.5 px-4">
                          <span
                            className={`inline-block text-[11px] font-bold uppercase px-2.5 py-0.5 rounded-full border ${
                              req.status === 'approved'
                                ? 'bg-emerald-500/10 text-success-text border-emerald-500/20'
                                : req.status === 'rejected'
                                ? 'bg-rose-500/10 text-danger-text border-rose-500/20'
                                : 'bg-amber-500/10 text-warning-text border-amber-500/20'
                            }`}
                          >
                            {req.status}
                          </span>
                        </td>
                        <td className="py-3.5 px-5 text-right">
                          {req.status === 'pending' ? (
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                disabled={processingRequestId === req.id}
                                onClick={() => handleApproveRenewal(req)}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                              >
                                <CheckCircle2 size={13} />
                                Confirm &amp; Renew
                              </button>
                              <button
                                type="button"
                                disabled={processingRequestId === req.id}
                                onClick={() => handleRejectRenewal(req)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-300 dark:border-rose-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 text-xs font-bold cursor-pointer disabled:opacity-50"
                              >
                                <XCircle size={13} />
                                Decline
                              </button>
                            </div>
                          ) : (
                            <span className="text-xs text-muted">
                              {req.reviewedAt
                                ? formatDisplayDate(req.reviewedAt)
                                : '—'}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : (
      <>
      {/* Filters */}
      <div className="bg-card rounded-2xl border border-border p-4 flex flex-wrap items-center gap-3 shadow-card">
        <form onSubmit={handleSearchSubmit} className="flex items-center gap-2 flex-1 min-w-[240px]">
          <div className="relative flex-1">
            <Search size={15} className="text-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search tenant name, slug, or contact email..."
              className="w-full pl-10 pr-4 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
            />
          </div>
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-primary hover:bg-primary-hover text-white text-sm font-semibold cursor-pointer"
          >
            <Search size={14} />
            Search
          </button>
        </form>
        <select
          value={statusFilter}
          onChange={(e) => {
            const next = e.target.value;
            setStatusFilter(next);
            setPage(1);
            if (next) setSearchParams({ status: next }, { replace: true });
            else setSearchParams({}, { replace: true });
          }}
          className="px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm focus:outline-none focus:border-primary"
        >
          <option value="">All Statuses</option>
          <option value="attention">Need Attention (Expired / Suspended)</option>
          <option value="Active">Active</option>
          <option value="Suspended">Suspended</option>
          <option value="Cancelled">Cancelled</option>
        </select>
        <button
          type="button"
          onClick={loadData}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-border bg-card hover:bg-card-hover text-sm font-medium text-text cursor-pointer"
        >
          <RefreshCw size={14} />
          Refresh
        </button>
      </div>

      {error && (
        <div className="bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-danger-text px-4 py-3 rounded-xl text-sm">
          {error}
        </div>
      )}

      {/* Tenants Table */}
      <div className="bg-card rounded-2xl border border-border shadow-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1120px] text-left border-collapse">
            <thead>
              <tr className="bg-table-head border-b border-border text-[11px] font-bold uppercase tracking-wider text-muted">
                <th className="py-3.5 px-3">Tenant / Customer</th>
                <th className="py-3.5 px-3">Plan</th>
                <th className="py-3.5 px-3">Subscription</th>
                <th className="py-3.5 px-3">MRR</th>
                <th className="py-3.5 px-3">Users</th>
                <th className="py-3.5 px-3">Expires</th>
                <th className="py-3.5 px-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle text-sm">
              {loading ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-muted">
                    Loading tenants...
                  </td>
                </tr>
              ) : tenants.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-muted">
                    No tenants found. Click &ldquo;Add Tenant / Customer&rdquo; to create one.
                  </td>
                </tr>
              ) : (
                tenants.map((t) => {
                  const sub = t.subscription;
                  const subStatus = sub?.effectiveStatus || sub?.status || (t.status === 'Active' ? 'active' : 'suspended');
                  const badgeCls =
                    STATUS_BADGE[subStatus] || 'bg-soft text-muted border-border';
                  return (
                    <tr key={t.id} className="hover:bg-table-row-hover transition-colors">
                      <td className="py-3.5 px-3">
                        <button
                          type="button"
                          onClick={() => openTenantDetail(t)}
                          className="flex items-center gap-3 text-left group cursor-pointer"
                          title="View tenant details"
                        >
                          <div className="w-9 h-9 rounded-xl bg-soft text-primary-text font-bold text-xs flex items-center justify-center shrink-0 group-hover:bg-primary group-hover:text-white transition-colors">
                            <Building2 size={16} />
                          </div>
                          <div>
                            <div className="font-bold text-text group-hover:text-primary-text transition-colors">{t.name}</div>
                            <div className="text-xs text-muted">
                              {t.slug} • {t.contactEmail || t.contact_email || '—'}
                            </div>
                          </div>
                        </button>
                      </td>
                      <td className="py-3.5 px-4">
                        <span className="inline-block whitespace-nowrap text-xs font-bold px-2.5 py-1 rounded-full bg-soft text-primary-text">
                          {sub?.planName || t.plan || 'Standard'}
                        </span>
                      </td>
                      <td className="py-3.5 px-4">
                        <span
                          className={`inline-block text-[11px] font-bold uppercase px-2.5 py-0.5 rounded-full border ${badgeCls}`}
                        >
                          {subStatus.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 font-semibold text-text whitespace-nowrap">
                        <div>
                          {sub
                            ? formatMoney(Number(sub.effectiveMonthlyPrice || 0), t.currency || 'INR', { maxDecimals: 0 })
                            : '—'}
                        </div>
                        {sub && Number(sub.extraUsersMonthlyCost || 0) > 0 && sub.customPrice == null && (
                          <div className="text-[10px] font-medium text-muted">
                            incl. +{formatMoney(Number(sub.extraUsersMonthlyCost), t.currency || 'INR', { maxDecimals: 0 })} ({sub.extraUsers} extra)
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-text-secondary">
                        <span>{t.userCount ?? 0}</span>
                        {sub?.totalAllowedUsers > 0 && (
                          <span className="text-xs text-muted"> / {sub.totalAllowedUsers}</span>
                        )}
                        {sub?.extraUsers > 0 && (
                          <div className="text-[10px] font-semibold text-primary">
                            +{sub.extraUsers} extra seat{sub.extraUsers > 1 ? 's' : ''}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-xs text-muted whitespace-nowrap min-w-[105px]">
                        <div>
                          {sub?.effectiveEnd
                            ? formatDisplayDate(sub.effectiveEnd)
                            : sub?.currentPeriodEnd
                            ? formatDisplayDate(sub.currentPeriodEnd)
                            : '—'}
                        </div>
                        {t.status === 'Suspended' || subStatus === 'suspended' ? (
                          <div className="text-[11px] font-bold text-danger-text">Suspended</div>
                        ) : t.status === 'Cancelled' || subStatus === 'cancelled' ? (
                          <div className="text-[11px] font-bold text-muted">Cancelled</div>
                        ) : sub?.isExpired ? (
                          <div className="text-[11px] font-bold text-danger-text">Expired (0d left)</div>
                        ) : sub?.isInExtraTime ? (
                          <div className="text-[11px] font-bold text-warning-text">
                            Extra Time: {sub.remainingDays}d left
                          </div>
                        ) : sub?.remainingDays != null ? (
                          <div className="text-[11px] text-muted">{sub.remainingDays}d left</div>
                        ) : null}
                      </td>
                      <td className="py-3.5 px-3">
                        <div className="flex items-center justify-end gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => openExtraTimeModal(t)}
                            className={`p-2 rounded-lg hover:bg-soft cursor-pointer shrink-0 ${
                              sub?.isInExtraTime || sub?.isExpired
                                ? 'text-warning-text'
                                : 'text-muted hover:text-text'
                            }`}
                            title="Grant Extra Time"
                          >
                            <Clock size={16} />
                          </button>
                          <button
                            type="button"
                            onClick={() => navigate(`/superadmin/integrations?tenant=${t.id}`)}
                            className="p-2 rounded-lg text-primary-text hover:bg-soft cursor-pointer shrink-0"
                            title="Manage Subscribed Integrations & API Keys"
                          >
                            <Plug size={16} />
                          </button>
                          <button
                            type="button"
                            onClick={() => openAssignPlan(t)}
                            className="p-2 rounded-lg text-primary-text hover:bg-soft cursor-pointer shrink-0"
                            title="Assign / Renew Plan"
                          >
                            <CreditCard size={16} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenRolesModal(t)}
                            className="p-2 rounded-lg text-primary-text hover:bg-soft cursor-pointer shrink-0"
                            title="Manage Tenant Roles & Permissions"
                          >
                            <Shield size={16} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleViewUsers(t)}
                            className="p-2 rounded-lg text-muted hover:text-text hover:bg-soft cursor-pointer shrink-0"
                            title="View Tenant Users"
                          >
                            <Users size={16} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleSuspend(t)}
                            className={`p-2 rounded-lg cursor-pointer shrink-0 ${
                              t.status === 'Suspended'
                                ? 'text-success-text hover:bg-emerald-500/10'
                                : 'text-warning-text hover:bg-amber-500/10'
                            }`}
                            title={t.status === 'Suspended' ? 'Activate Tenant' : 'Suspend Tenant'}
                          >
                            {t.status === 'Suspended' ? (
                              <PlayCircle size={16} />
                            ) : (
                              <PauseCircle size={16} />
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={t.status === 'Suspended' || t.status === 'Cancelled'}
                            onClick={() => handleSwitchWorkspace(t)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-soft hover:bg-primary hover:text-white text-primary-text text-xs font-semibold cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                            title={t.status === 'Suspended' || t.status === 'Cancelled' ? `Tenant is ${t.status}` : 'Open Tenant CRM Workspace'}
                          >
                            <LogIn size={13} />
                            Enter
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <div className="border-t border-border-subtle px-3">
          <Pagination
            total={totalTenants}
            page={page}
            pageSize={pageSize}
            pageSizeOptions={[10, 20, 50, 100]}
            onPageSizeChange={(sz) => {
              setPageSize(sz);
              setPage(1);
            }}
            onChange={(nextPage) => setPage(nextPage)}
          />
        </div>
      </div>
      </>
      )}

      {/* Add Tenant / Customer Modal */}
      {createOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Add New Tenant & Customer"
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-card border border-border rounded-2xl shadow-modal w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between bg-table-head">
              <h2 className="text-base font-extrabold text-text">
                Add New Tenant &amp; Customer
              </h2>
              <button
                type="button"
                aria-label="Close"
                onClick={closeCreateModal}
                className="p-2 rounded-xl hover:bg-soft text-muted cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            {createError && (
              <div
                role="alert"
                className="mx-6 mt-4 rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-rose-700 dark:text-rose-300 text-xs shadow-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2">
                    <AlertCircle size={16} className="shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
                    <div className="space-y-1">
                      <div className="font-bold text-rose-800 dark:text-rose-200">{createError}</div>
                      {Object.keys(createFieldErrors).length > 0 && (
                        <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                          {Object.entries(createFieldErrors).map(([field, msg]) => (
                            <li key={field}>
                              <button
                                type="button"
                                onClick={() => scrollToCreateField(field)}
                                className="text-left underline decoration-rose-400/70 hover:text-rose-900 dark:hover:text-rose-100 cursor-pointer"
                              >
                                <span className="font-semibold">
                                  {CREATE_FIELD_LABELS[field] || field}:
                                </span>{' '}
                                {msg}
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCreateError('')}
                    aria-label="Dismiss error"
                    className="p-0.5 rounded hover:bg-rose-200/50 dark:hover:bg-rose-900/50 text-rose-600 dark:text-rose-400 cursor-pointer"
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>
            )}

            <form
              ref={createFormRef}
              noValidate
              onSubmit={handleCreateTenant}
              autoComplete="off"
              className="flex-1 overflow-y-auto p-6 space-y-5"
            >
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div data-create-field="name">
                  <label className="block text-xs font-bold text-text-secondary mb-1">
                    Company / Tenant Name *
                  </label>
                  <input
                    required
                    value={createForm.name}
                    onChange={(e) => updateCreateField('name', e.target.value)}
                    placeholder="Acme Corp"
                    className={`w-full px-3.5 py-2 rounded-xl border bg-card text-text text-sm ${
                      createFieldErrors.name
                        ? 'border-rose-500 focus:outline-none focus:border-rose-500'
                        : 'border-border'
                    }`}
                  />
                  {createFieldErrors.name && (
                    <p className="text-[11px] font-medium text-rose-600 mt-1">
                      {createFieldErrors.name}
                    </p>
                  )}
                </div>
                <div data-create-field="slug">
                  <label className="block text-xs font-bold text-text-secondary mb-1">
                    Workspace Slug
                  </label>
                  <input
                    value={createForm.slug}
                    onChange={(e) => updateCreateField('slug', e.target.value)}
                    placeholder="auto-generated if blank"
                    className={`w-full px-3.5 py-2 rounded-xl border bg-card text-text text-sm ${
                      createFieldErrors.slug
                        ? 'border-rose-500 focus:outline-none focus:border-rose-500'
                        : 'border-border'
                    }`}
                  />
                  {createFieldErrors.slug && (
                    <p className="text-[11px] font-medium text-rose-600 mt-1">
                      {createFieldErrors.slug}
                    </p>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-bold text-text-secondary mb-1">
                    Customer Contact Name
                  </label>
                  <input
                    value={createForm.contact_name}
                    onChange={(e) =>
                      setCreateForm({ ...createForm, contact_name: e.target.value })
                    }
                    placeholder="Primary customer contact"
                    className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm"
                  />
                </div>
                <div data-create-field="contact_phone">
                  <label className="block text-xs font-bold text-text-secondary mb-1">
                    Contact Phone
                  </label>
                  <input
                    value={createForm.contact_phone}
                    onChange={(e) => updateCreateField('contact_phone', e.target.value)}
                    placeholder="+91 ..."
                    className={`w-full px-3.5 py-2 rounded-xl border bg-card text-text text-sm ${
                      createFieldErrors.contact_phone
                        ? 'border-rose-500 focus:outline-none focus:border-rose-500'
                        : 'border-border'
                    }`}
                  />
                  {createFieldErrors.contact_phone && (
                    <p className="text-[11px] font-medium text-rose-600 mt-1">
                      {createFieldErrors.contact_phone}
                    </p>
                  )}
                </div>
                <div data-create-field="contact_email">
                  <label className="block text-xs font-bold text-text-secondary mb-1">
                    Contact Email
                  </label>
                  <input
                    type="email"
                    value={createForm.contact_email}
                    onChange={(e) => updateCreateField('contact_email', e.target.value)}
                    placeholder="contact@company.com"
                    className={`w-full px-3.5 py-2 rounded-xl border bg-card text-text text-sm ${
                      createFieldErrors.contact_email
                        ? 'border-rose-500 focus:outline-none focus:border-rose-500'
                        : 'border-border'
                    }`}
                  />
                  {createFieldErrors.contact_email && (
                    <p className="text-[11px] font-medium text-rose-600 mt-1">
                      {createFieldErrors.contact_email}
                    </p>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-bold text-text-secondary mb-1">
                    Industry
                  </label>
                  <input
                    value={createForm.industry}
                    onChange={(e) =>
                      setCreateForm({ ...createForm, industry: e.target.value })
                    }
                    placeholder="e.g. Manufacturing, Real Estate, SaaS"
                    className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm"
                  />
                </div>
              </div>

              <div className="bg-soft border border-border rounded-2xl p-4 space-y-3">
                <div className="text-xs font-extrabold uppercase tracking-wider text-muted">
                  Workspace &amp; Regional Settings
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Timezone
                    </label>
                    <select
                      value={createForm.timezone}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, timezone: e.target.value })
                      }
                      className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                    >
                      <option value="Asia/Kolkata">Asia/Kolkata (IST)</option>
                      <option value="UTC">UTC</option>
                      <option value="America/New_York">America/New_York (EST)</option>
                      <option value="Europe/London">Europe/London (GMT)</option>
                      <option value="Asia/Dubai">Asia/Dubai (GST)</option>
                      <option value="Asia/Singapore">Asia/Singapore (SGT)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Currency
                    </label>
                    <select
                      value={createForm.currency}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, currency: e.target.value })
                      }
                      className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                    >
                      <option value="INR">INR (₹)</option>
                      <option value="USD">USD ($)</option>
                      <option value="EUR">EUR (€)</option>
                      <option value="GBP">GBP (£)</option>
                      <option value="AED">AED</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      FY Start Month
                    </label>
                    <select
                      value={createForm.fy_start_month}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, fy_start_month: Number(e.target.value) })
                      }
                      className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                    >
                      <option value={1}>January</option>
                      <option value={4}>April (India FY)</option>
                      <option value={7}>July</option>
                      <option value={10}>October</option>
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                  <input
                    value={createForm.notes}
                    onChange={(e) => setCreateForm({ ...createForm, notes: e.target.value })}
                    placeholder="Internal onboarding notes (optional)"
                    className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                  />
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-text cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(createForm.is_demo)}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, is_demo: e.target.checked })
                      }
                      className="rounded border-border"
                    />
                    Mark as Demo Workspace
                  </label>
                </div>
              </div>

              <div className="bg-soft border border-border rounded-2xl p-4 space-y-3">
                <div className="text-xs font-extrabold uppercase tracking-wider text-primary-text">
                  Subscription Package
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div data-create-field="plan_id">
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Select Plan *
                    </label>
                    <select
                      required
                      value={createForm.plan_id}
                      onChange={(e) => updateCreateField('plan_id', e.target.value)}
                      className={`w-full px-3 py-2 rounded-xl border bg-card text-text text-sm ${
                        createFieldErrors.plan_id
                          ? 'border-rose-500 focus:outline-none focus:border-rose-500'
                          : 'border-border'
                      }`}
                    >
                      {plans
                        .filter((p) => p.isActive !== false || p.id === createForm.plan_id)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} ({formatPlanAmount(p.priceMonthly, p, createForm.currency)}/mo)
                          </option>
                        ))}
                    </select>
                    {createFieldErrors.plan_id && (
                      <p className="text-[11px] font-medium text-rose-600 mt-1">
                        {createFieldErrors.plan_id}
                      </p>
                    )}
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Billing Cycle
                    </label>
                    <select
                      value={createForm.billing_cycle}
                      onChange={(e) =>
                        setCreateForm({
                          ...createForm,
                          billing_cycle: e.target.value,
                          duration_days: e.target.value === 'yearly' ? 365 : 30,
                        })
                      }
                      className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                    >
                      <option value="monthly">Monthly</option>
                      <option value="yearly">Yearly</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Initial Status
                    </label>
                    <select
                      value={createForm.subscription_status}
                      onChange={(e) =>
                        setCreateForm({
                          ...createForm,
                          subscription_status: e.target.value,
                          duration_days: e.target.value === 'trialing' ? 14 : 30,
                        })
                      }
                      className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                    >
                      <option value="active">Active (Paid)</option>
                      <option value="trialing">Free Trial</option>
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Duration (Days)
                    </label>
                    <input
                      type="number"
                      min="1"
                      value={createForm.duration_days}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, duration_days: e.target.value })
                      }
                      className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Extra Staff Seats
                    </label>
                    <input
                      type="number"
                      min="0"
                      disabled={
                        Number(plans.find((p) => p.id === createForm.plan_id)?.maxUsers ?? 0) === 0
                      }
                      value={
                        Number(plans.find((p) => p.id === createForm.plan_id)?.maxUsers ?? 0) === 0
                          ? 0
                          : createForm.extra_users
                      }
                      onChange={(e) =>
                        setCreateForm({
                          ...createForm,
                          extra_users: Math.max(0, Number(e.target.value || 0)),
                        })
                      }
                      className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Custom Price Override ({currencyLabelFor(createForm.currency)}/mo, optional)
                    </label>
                    <input
                      type="number"
                      min="0"
                      value={createForm.custom_price}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, custom_price: e.target.value })
                      }
                      placeholder={`Leave blank for plan price (${normalizeCurrencyCode(createForm.currency)})`}
                      className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                    />
                    {(() => {
                      const selectedPlan = plans.find((p) => p.id === createForm.plan_id);
                      const target = normalizeCurrencyCode(createForm.currency);
                      if (
                        !selectedPlan ||
                        createForm.custom_price === '' ||
                        createForm.custom_price == null ||
                        planCurrencyOf(selectedPlan) === target
                      ) {
                        return null;
                      }
                      const stored = convertCurrencyAmount(
                        Number(createForm.custom_price),
                        target,
                        planCurrencyOf(selectedPlan),
                        fxRates
                      );
                      return (
                        <p className="text-[10px] text-muted mt-1">
                          Saved as ~{formatMoney(stored, planCurrencyOf(selectedPlan))}/mo (plan currency{' '}
                          {planCurrencyOf(selectedPlan)})
                        </p>
                      );
                    })()}
                  </div>
                </div>
                {(() => {
                  const selectedPlan = plans.find((p) => p.id === createForm.plan_id);
                  if (!selectedPlan) return null;
                  const displayCurrency = normalizeCurrencyCode(createForm.currency);
                  const isApprox = planCurrencyOf(selectedPlan) !== displayCurrency;
                  const includedUsers = Number(selectedPlan.maxUsers ?? 0);
                  const extraUsers = includedUsers === 0 ? 0 : Number(createForm.extra_users || 0);
                  const ratePerExtra = Number(selectedPlan.pricePerExtraUser || 0);
                  const extraSeatCost = extraUsers * ratePerExtra;
                  const baseMonthly =
                    createForm.billing_cycle === 'yearly'
                      ? Math.round((Number(selectedPlan.priceYearly || 0) / 12) * 100) / 100
                      : Number(selectedPlan.priceMonthly || 0);
                  // The custom override is already in the selected currency.
                  const hasCustomPrice =
                    createForm.custom_price !== '' && createForm.custom_price != null;
                  const totalMonthlyLabel = hasCustomPrice
                    ? formatMoney(Number(createForm.custom_price), displayCurrency)
                    : `${isApprox ? '~' : ''}${formatMoney(
                        convertPlanAmount(baseMonthly + extraSeatCost, selectedPlan, displayCurrency),
                        displayCurrency
                      )}`;
                  return (
                    <div className="p-3 rounded-xl bg-card border border-border flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div>
                        <span className="font-bold text-text">
                          Staff Seats:{' '}
                          {includedUsers === 0
                            ? 'Unlimited'
                            : `${includedUsers + extraUsers} (${includedUsers} included${
                                extraUsers > 0 ? ` + ${extraUsers} extra` : ''
                              })`}
                        </span>
                        {includedUsers > 0 && ratePerExtra > 0 && (
                          <div className="text-[11px] text-muted mt-0.5">
                            Extra staff rate: {formatPlanAmount(ratePerExtra, selectedPlan, displayCurrency)}/user/mo
                            {extraSeatCost > 0
                              ? ` • Extra payment: +${formatPlanAmount(extraSeatCost, selectedPlan, displayCurrency)}/mo`
                              : ''}
                          </div>
                        )}
                      </div>
                      <div className="text-right">
                        <div className="text-[11px] text-muted">Effective Monthly</div>
                        <div className="text-sm font-extrabold text-primary">
                          {totalMonthlyLabel}/mo
                        </div>
                      </div>
                    </div>
                  );
                })()}
                {(() => {
                  const selectedPlan = plans.find((p) => p.id === createForm.plan_id);
                  if (!selectedPlan) return null;
                  const enabledMods = featureCatalogue.filter((f) =>
                    Boolean(selectedPlan.features?.[f.key])
                  );
                  return (
                    <div className="pt-2 border-t border-border-subtle">
                      <div className="text-[11px] font-bold text-text-secondary mb-1.5">
                        Modules Visible to This Tenant ({enabledMods.length}):
                      </div>
                      {enabledMods.length === 0 ? (
                        <div className="text-[11px] text-muted">No modules enabled in this plan.</div>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {enabledMods.map((mod) => (
                            <span
                              key={mod.key}
                              className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/10 text-success-text border border-emerald-500/20"
                            >
                              {mod.label}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>

              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-extrabold uppercase tracking-wider text-muted">
                    Subscribed Lead Integrations (Optional)
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setCreateForm((prev) => ({
                          ...prev,
                          allowed_integrations: ['meta', 'facebook_lead'],
                        }))
                      }
                      className="px-2 py-1 rounded-lg border border-border bg-soft text-[11px] font-semibold text-text hover:bg-card-hover cursor-pointer"
                    >
                      Meta Ads Only
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setCreateForm((prev) => ({ ...prev, allowed_integrations: ['*'] }))
                      }
                      className="px-2 py-1 rounded-lg border border-border bg-soft text-[11px] font-semibold text-text hover:bg-card-hover cursor-pointer"
                    >
                      All
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setCreateForm((prev) => ({ ...prev, allowed_integrations: [] }))
                      }
                      className="px-2 py-1 rounded-lg border border-border bg-card text-[11px] font-semibold text-muted hover:bg-soft cursor-pointer"
                    >
                      Inherit from Plan
                    </button>
                  </div>
                </div>
                {(() => {
                  const selectedPlan = plans.find((p) => p.id === createForm.plan_id);
                  const planAllowed = Array.isArray(selectedPlan?.allowedIntegrations)
                    ? selectedPlan.allowedIntegrations
                    : [];
                  const isInheriting = (createForm.allowed_integrations || []).length === 0;
                  const effectiveList = isInheriting ? planAllowed : createForm.allowed_integrations;

                  return (
                    <>
                      <div className="text-[11px] text-muted">
                        {isInheriting
                          ? planAllowed.includes('*')
                            ? `Inheriting from ${selectedPlan?.name || 'Plan'}: All integrations allowed.`
                            : planAllowed.length > 0
                              ? `Inheriting from ${selectedPlan?.name || 'Plan'}: ${planAllowed.length} integration(s) included.`
                              : `Selected plan (${selectedPlan?.name || 'Plan'}) has no default integrations — pick below to override.`
                          : `Custom override: ${effectiveList.includes('*') ? 'All' : effectiveList.length} integration(s) selected.`}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {integrationCatalogue.map((integ) => {
                          const selected = effectiveList.includes('*') || effectiveList.includes(integ.key);
                          return (
                            <button
                              key={integ.key}
                              type="button"
                              onClick={() => {
                                const baseList = isInheriting ? [...planAllowed] : [...(createForm.allowed_integrations || [])];
                                let next;
                                if (baseList.includes('*')) {
                                  next = integrationCatalogue.map((i) => i.key).filter((k) => k !== integ.key);
                                } else if (baseList.includes(integ.key)) {
                                  next = baseList.filter((k) => k !== integ.key);
                                } else {
                                  next = [...baseList, integ.key];
                                }
                                setCreateForm((prev) => ({ ...prev, allowed_integrations: next }));
                              }}
                              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border cursor-pointer transition-colors ${
                                selected
                                  ? 'bg-emerald-500/10 text-success-text border-emerald-500/30'
                                  : 'bg-card text-muted border-border hover:bg-soft'
                              }`}
                            >
                              {integ.label}
                            </button>
                          );
                        })}
                      </div>
                    </>
                  );
                })()}
              </div>

              <div className="space-y-3">
                <div className="text-xs font-extrabold uppercase tracking-wider text-muted">
                  Initial Tenant Admin Account
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div data-create-field="admin_name">
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Admin Name
                    </label>
                    <input
                      value={createForm.admin_name}
                      onChange={(e) => updateCreateField('admin_name', e.target.value)}
                      placeholder="Administrator"
                      className={`w-full px-3 py-2 rounded-xl border bg-card text-text text-sm ${
                        createFieldErrors.admin_name
                          ? 'border-rose-500 focus:outline-none focus:border-rose-500'
                          : 'border-border'
                      }`}
                    />
                    {createFieldErrors.admin_name && (
                      <p className="text-[11px] font-medium text-rose-600 mt-1">
                        {createFieldErrors.admin_name}
                      </p>
                    )}
                  </div>
                  <div data-create-field="admin_email">
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Admin Email *
                    </label>
                    <input
                      required
                      type="email"
                      name="tenant_admin_email"
                      autoComplete="off"
                      value={createForm.admin_email}
                      onChange={(e) => updateCreateField('admin_email', e.target.value)}
                      placeholder="xyz@gmail.com"
                      className={`w-full px-3 py-2 rounded-xl border bg-card text-text text-sm ${
                        createFieldErrors.admin_email
                          ? 'border-rose-500 focus:outline-none focus:border-rose-500'
                          : 'border-border'
                      }`}
                    />
                    {createFieldErrors.admin_email && (
                      <p className="text-[11px] font-medium text-rose-600 mt-1">
                        {createFieldErrors.admin_email}
                      </p>
                    )}
                  </div>
                  <div data-create-field="admin_password">
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Password * (min 8 chars)
                    </label>
                    <div className="relative">
                      <input
                        required
                        type={showCreateAdminPassword ? 'text' : 'password'}
                        name="tenant_admin_password"
                        autoComplete="new-password"
                        minLength={8}
                        value={createForm.admin_password}
                        onChange={(e) => updateCreateField('admin_password', e.target.value)}
                        placeholder="Password"
                        className={`w-full px-3 py-2 pr-9 rounded-xl border bg-card text-text text-sm ${
                          createFieldErrors.admin_password
                            ? 'border-rose-500 focus:outline-none focus:border-rose-500'
                            : 'border-border'
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowCreateAdminPassword((prev) => !prev)}
                        aria-label={showCreateAdminPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted hover:text-text cursor-pointer"
                      >
                        {showCreateAdminPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                    </div>
                    {createFieldErrors.admin_password && (
                      <p className="text-[11px] font-medium text-rose-600 mt-1">
                        {createFieldErrors.admin_password}
                      </p>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap justify-end gap-2 pt-3 border-t border-border-subtle">
                <button
                  type="button"
                  onClick={closeCreateModal}
                  className="px-4 py-2 rounded-[var(--btn-radius)] text-sm font-semibold text-muted hover:bg-soft cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => handleCreateTenant(null, true)}
                  className="px-4 py-2 rounded-[var(--btn-radius)] text-sm font-semibold border border-primary/40 text-primary-text hover:bg-primary/10 disabled:opacity-60 cursor-pointer"
                >
                  {creating ? 'Provisioning...' : 'Create & Setup Integrations'}
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="px-5 py-2 rounded-[var(--btn-radius)] text-sm font-semibold bg-primary hover:bg-primary-hover text-white disabled:opacity-60 cursor-pointer"
                >
                  {creating ? 'Provisioning...' : 'Create Tenant'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Assign / Renew Plan Modal */}
      {planModalTenant && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Subscription: ${planModalTenant.name}`}
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-card border border-border rounded-2xl shadow-modal w-full max-w-md overflow-hidden">
            <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between bg-table-head">
              <h2 className="text-base font-extrabold text-text">
                Subscription: {planModalTenant.name}
              </h2>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setPlanModalTenant(null)}
                className="p-1.5 rounded-lg hover:bg-soft text-muted cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleAssignPlan} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-bold text-text-secondary mb-1">Plan</label>
                <select
                  required
                  value={planForm.plan_id}
                  onChange={(e) => {
                    const nextPlan = plans.find((p) => p.id === e.target.value);
                    const nextExtra = { ...(planForm.extra_features || {}) };
                    Object.keys(nextExtra).forEach((k) => {
                      if (nextPlan?.features?.[k]) delete nextExtra[k];
                    });
                    setPlanForm({ ...planForm, plan_id: e.target.value, extra_features: nextExtra });
                  }}
                  className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm"
                >
                  {plans.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} — {formatMoney(p.priceMonthly, planCurrencyOf(p))}/mo
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-text-secondary mb-1">
                    Billing Cycle
                  </label>
                  <select
                    value={planForm.billing_cycle}
                    onChange={(e) =>
                      setPlanForm({
                        ...planForm,
                        billing_cycle: e.target.value,
                        duration_days: e.target.value === 'yearly' ? 365 : 30,
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                  >
                    <option value="monthly">Monthly</option>
                    <option value="yearly">Yearly</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-text-secondary mb-1">Status</label>
                  <select
                    value={planForm.status}
                    onChange={(e) => setPlanForm({ ...planForm, status: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                  >
                    <option value="active">Active</option>
                    <option value="trialing">Trialing</option>
                    <option value="past_due">Past Due</option>
                    <option value="suspended">Suspended</option>
                    <option value="cancelled">Cancelled</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-bold text-text-secondary mb-1">
                    Duration (Days)
                  </label>
                  <input
                    type="number"
                    min="1"
                    value={planForm.duration_days}
                    onChange={(e) =>
                      setPlanForm({ ...planForm, duration_days: e.target.value })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-text-secondary mb-1">
                    Extra Staff Seats
                  </label>
                  <input
                    type="number"
                    min="0"
                    disabled={
                      Number(plans.find((p) => p.id === planForm.plan_id)?.maxUsers ?? 0) === 0
                    }
                    value={
                      Number(plans.find((p) => p.id === planForm.plan_id)?.maxUsers ?? 0) === 0
                        ? 0
                        : planForm.extra_users
                    }
                    onChange={(e) =>
                      setPlanForm({
                        ...planForm,
                        extra_users: Math.max(0, Number(e.target.value || 0)),
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm disabled:opacity-50"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-text-secondary mb-1">
                    Custom Price (optional)
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={planForm.custom_price}
                    onChange={(e) =>
                      setPlanForm({ ...planForm, custom_price: e.target.value })
                    }
                    placeholder="Default plan price"
                    className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                  />
                </div>
              </div>
              {(() => {
                const selectedPlan = plans.find((p) => p.id === planForm.plan_id);
                if (!selectedPlan) return null;
                const enabledMods = featureCatalogue.filter((f) =>
                  Boolean(selectedPlan.features?.[f.key])
                );
                const addonCandidates = featureCatalogue.filter(
                  (f) => !selectedPlan.features?.[f.key]
                );
                const selectedExtra = planForm.extra_features || {};
                const addonTotal = addonCandidates.reduce((sum, mod) => {
                  if (!selectedExtra[mod.key]) return sum;
                  const price = Number(
                    selectedPlan.featurePrices?.[mod.key] ?? mod.defaultPrice ?? 0
                  );
                  return sum + price;
                }, 0);
                const baseMonthly =
                  planForm.billing_cycle === 'yearly'
                    ? Math.round((Number(selectedPlan.priceYearly || 0) / 12) * 100) / 100
                    : Number(selectedPlan.priceMonthly || 0);
                const includedUsers = Number(selectedPlan.maxUsers ?? 0);
                const extraUsers = includedUsers === 0 ? 0 : Number(planForm.extra_users || 0);
                const ratePerExtra = Number(selectedPlan.pricePerExtraUser || 0);
                const extraSeatCost = extraUsers * ratePerExtra;
                const effectiveTotal =
                  planForm.custom_price !== '' && planForm.custom_price != null
                    ? Number(planForm.custom_price)
                    : baseMonthly + addonTotal + extraSeatCost;
                return (
                  <div className="space-y-3">
                    <div className="bg-soft border border-border rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div>
                        <div className="font-bold text-text">
                          Staff Seats:{' '}
                          {includedUsers === 0
                            ? 'Unlimited'
                            : `${includedUsers + extraUsers} (${includedUsers} included${
                                extraUsers > 0 ? ` + ${extraUsers} extra` : ''
                              })`}
                        </div>
                        {includedUsers > 0 && ratePerExtra > 0 && (
                          <div className="text-[11px] text-muted mt-0.5">
                            Extra staff: {formatMoney(ratePerExtra, planCurrencyOf(selectedPlan), { maximumFractionDigits: 0 })}/user/mo
                            {extraSeatCost > 0
                              ? ` • +${formatMoney(extraSeatCost, planCurrencyOf(selectedPlan), { maximumFractionDigits: 0 })}/mo`
                              : ''}
                          </div>
                        )}
                      </div>
                      <div className="text-right">
                        <div className="text-[11px] text-muted">Total Monthly</div>
                        <div className="text-sm font-extrabold text-primary">
                          {formatMoney(effectiveTotal, planCurrencyOf(selectedPlan), { maximumFractionDigits: 0 })}/mo
                        </div>
                      </div>
                    </div>
                    <div className="bg-soft border border-border rounded-xl p-3">
                      <div className="text-[11px] font-bold text-text-secondary mb-1.5">
                        Included Modules ({enabledMods.length}):
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {enabledMods.map((mod) => (
                          <span
                            key={mod.key}
                            className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/10 text-success-text border border-emerald-500/20"
                          >
                            {mod.label}
                          </span>
                        ))}
                      </div>
                    </div>
                    {addonCandidates.length > 0 && (
                      <div className="bg-soft border border-border rounded-xl p-3">
                        <div className="flex items-center justify-between gap-2 mb-2">
                          <span className="text-[11px] font-bold text-text-secondary">
                            Extra / Add-On Features (optional):
                          </span>
                          <span className="text-[11px] font-semibold text-primary">
                            Total: {formatMoney(baseMonthly + addonTotal, planCurrencyOf(selectedPlan), { maximumFractionDigits: 0 })}/mo
                            {addonTotal > 0 ? ` (+${formatMoney(addonTotal, planCurrencyOf(selectedPlan), { maximumFractionDigits: 0 })})` : ''}
                          </span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-44 overflow-y-auto pr-1">
                          {addonCandidates.map((mod) => {
                            const checked = Boolean(selectedExtra[mod.key]);
                            const price = Number(
                              selectedPlan.featurePrices?.[mod.key] ?? mod.defaultPrice ?? 0
                            );
                            return (
                              <label
                                key={mod.key}
                                className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-[11px] cursor-pointer transition-colors ${
                                  checked
                                    ? 'bg-primary/10 border-primary/40 text-text font-semibold'
                                    : 'bg-card border-border text-text-secondary hover:border-primary/30'
                                }`}
                              >
                                <span className="flex items-center gap-1.5 truncate">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(e) => {
                                      const next = { ...selectedExtra };
                                      if (e.target.checked) next[mod.key] = true;
                                      else delete next[mod.key];
                                      setPlanForm({ ...planForm, extra_features: next });
                                    }}
                                    className="rounded border-border text-primary focus:ring-primary"
                                  />
                                  <span className="truncate">{mod.label}</span>
                                </span>
                                <span className="shrink-0 text-[10px] font-semibold text-muted">
                                  +{formatMoney(price, planCurrencyOf(selectedPlan), { maximumFractionDigits: 0 })}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPlanModalTenant(null)}
                  className="px-4 py-2 rounded-[var(--btn-radius)] text-sm font-semibold text-muted hover:bg-soft cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={assigning}
                  className="px-5 py-2 rounded-[var(--btn-radius)] text-sm font-semibold bg-primary hover:bg-primary-hover text-white cursor-pointer"
                >
                  {assigning ? 'Saving...' : 'Save Subscription'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Tenant Users Modal */}
      {usersModal.open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Users in ${usersModal.tenant?.name || 'tenant'}`}
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-card border border-border rounded-2xl shadow-modal w-full max-w-xl max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between bg-table-head">
              <h2 className="text-base font-extrabold text-text">
                Users in {usersModal.tenant?.name}
              </h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setAddEmployeeError('');
                    setAddEmployeeOpen((v) => !v);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-white text-xs font-semibold hover:bg-primary-dark cursor-pointer"
                >
                  <Plus size={14} />
                  {addEmployeeOpen ? 'Cancel' : 'Add Employee'}
                </button>
                <button
                  type="button"
                  aria-label="Close"
                  onClick={() => setUsersModal({ open: false, tenant: null, users: [], roles: [] })}
                  className="p-1.5 rounded-lg hover:bg-soft text-muted cursor-pointer"
                >
                  <X size={16} />
                </button>
              </div>
            </div>
            <div className="p-6 overflow-y-auto space-y-3">
              {(() => {
                const tSub = usersModal.tenant?.subscription;
                const maxU = Number(tSub?.maxUsers ?? 0);
                const extraU = Number(tSub?.extraUsers ?? 0);
                const totalAllowed = Number(tSub?.totalAllowedUsers ?? 0);
                const activeCount = usersModal.users.filter((u) => u.status === 'Active').length;
                const rate = Number(tSub?.pricePerExtraUser ?? 0);
                const extraCost = Number(tSub?.extraUsersMonthlyCost ?? 0);
                if (!tSub) return null;
                return (
                  <div className="p-3 rounded-xl bg-soft border border-border flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div>
                      <span className="font-bold text-text">
                        Staff Seats: {activeCount} / {totalAllowed === 0 ? 'Unlimited' : totalAllowed}
                      </span>
                      {maxU > 0 && (
                        <span className="text-muted ml-1.5">
                          ({maxU} included{extraU > 0 ? ` + ${extraU} extra` : ''})
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-semibold text-primary">
                      {extraCost > 0
                        ? `Extra Staff Payment: +${formatMoney(extraCost, usersModal.tenant?.currency || 'INR', { maximumFractionDigits: 0 })}/mo`
                        : maxU > 0 && rate > 0
                        ? `Extra seat rate: ${formatMoney(rate, usersModal.tenant?.currency || 'INR', { maximumFractionDigits: 0 })}/user/mo`
                        : ''}
                    </div>
                  </div>
                );
              })()}
              {addEmployeeOpen && (
                <form
                  onSubmit={handleAddTenantEmployee}
                  autoComplete="off"
                  className="p-4 rounded-xl bg-soft border border-border space-y-3 mb-2"
                >
                  <div className="text-xs font-bold text-text">Add New Employee to {usersModal.tenant?.name}</div>
                  {addEmployeeError && (
                    <div className="text-xs text-rose-600 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                      {addEmployeeError}
                    </div>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <input
                      type="text"
                      required
                      placeholder="Full Name *"
                      value={addEmployeeForm.name}
                      onChange={(e) => setAddEmployeeForm((f) => ({ ...f, name: e.target.value }))}
                      className="px-3 py-2 text-xs rounded-lg border border-border bg-card text-text"
                    />
                    <input
                      type="email"
                      name="tenant_employee_email"
                      autoComplete="off"
                      required
                      placeholder="xyz@gmail.com"
                      value={addEmployeeForm.email}
                      onChange={(e) => setAddEmployeeForm((f) => ({ ...f, email: e.target.value }))}
                      className="px-3 py-2 text-xs rounded-lg border border-border bg-card text-text"
                    />
                    <div className="relative">
                      <input
                        type={showAddEmployeePassword ? 'text' : 'password'}
                        name="tenant_employee_password"
                        autoComplete="new-password"
                        placeholder="Password (optional - sends invite if blank)"
                        value={addEmployeeForm.password}
                        onChange={(e) => setAddEmployeeForm((f) => ({ ...f, password: e.target.value }))}
                        className="w-full px-3 py-2 pr-9 text-xs rounded-lg border border-border bg-card text-text"
                      />
                      <button
                        type="button"
                        onClick={() => setShowAddEmployeePassword((prev) => !prev)}
                        aria-label={showAddEmployeePassword ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted hover:text-text cursor-pointer"
                      >
                        {showAddEmployeePassword ? <EyeOff size={15} /> : <Eye size={15} />}
                      </button>
                    </div>
                    <select
                      required
                      value={addEmployeeForm.roleId}
                      onChange={(e) => setAddEmployeeForm((f) => ({ ...f, roleId: e.target.value }))}
                      className="px-3 py-2 text-xs rounded-lg border border-border bg-card text-text"
                    >
                      <option value="">Select a role</option>
                      {usersModal.roles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      placeholder="Department (e.g. Sales)"
                      value={addEmployeeForm.department}
                      onChange={(e) => setAddEmployeeForm((f) => ({ ...f, department: e.target.value }))}
                      className="px-3 py-2 text-xs rounded-lg border border-border bg-card text-text"
                    />
                    <div>
                      <input
                        type="tel"
                        placeholder="Phone (e.g. 9876543210 or +91 9876543210)"
                        value={addEmployeeForm.phone}
                        onChange={(e) => setAddEmployeeForm((f) => ({ ...f, phone: e.target.value }))}
                        className={`w-full px-3 py-2 text-xs rounded-lg border bg-card text-text ${
                          addEmployeeForm.phone.trim() && !validatePhone(addEmployeeForm.phone, false).isValid
                            ? 'border-rose-400 ring-1 ring-rose-400'
                            : 'border-border'
                        }`}
                      />
                      {addEmployeeForm.phone.trim() && !validatePhone(addEmployeeForm.phone, false).isValid && (
                        <p className="text-[11px] text-rose-500 mt-0.5">
                          {validatePhone(addEmployeeForm.phone, false).message}
                        </p>
                      )}
                    </div>
                  </div>
                  {(() => {
                    const tSub = usersModal.tenant?.subscription;
                    const totalAllowed = Number(tSub?.totalAllowedUsers ?? 0);
                    const activeCount = usersModal.users.filter((u) => u.status === 'Active').length;
                    const rate = Number(tSub?.pricePerExtraUser ?? 0);
                    const atLimit = totalAllowed > 0 && activeCount >= totalAllowed;
                    if (!atLimit) return null;
                    return (
                      <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs space-y-2">
                        <div className="font-semibold text-amber-700 dark:text-amber-300">
                          Plan seat limit reached ({activeCount}/{totalAllowed}). Adding a new staff
                          member will add +1 extra staff seat
                          {rate > 0 ? ` (+${formatMoney(rate, usersModal.tenant?.currency || 'INR', { maximumFractionDigits: 0 })}/mo)` : ''}.
                        </div>
                        <label className="flex items-center gap-2 font-semibold text-text cursor-pointer">
                          <input
                            type="checkbox"
                            required
                            checked={Boolean(addEmployeeForm.add_extra_seat)}
                            onChange={(e) =>
                              setAddEmployeeForm((f) => ({ ...f, add_extra_seat: e.target.checked }))
                            }
                            className="rounded border-border text-primary focus:ring-primary"
                          />
                          <span>
                            Confirm +1 extra staff seat
                            {rate > 0 ? ` (+${formatMoney(rate, usersModal.tenant?.currency || 'INR', { maximumFractionDigits: 0 })}/mo extra payment)` : ''}
                          </span>
                        </label>
                      </div>
                    );
                  })()}
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={addingEmployee}
                      className="px-4 py-1.5 rounded-lg bg-primary text-white text-xs font-semibold hover:bg-primary-dark disabled:opacity-50 cursor-pointer"
                    >
                      {addingEmployee ? 'Adding...' : 'Create Employee'}
                    </button>
                  </div>
                </form>
              )}
              {usersModal.users.length === 0 ? (
                <div className="text-sm text-muted text-center py-6">
                  No users found in this tenant.
                </div>
              ) : (
                usersModal.users.map((u) => (
                  <div
                    key={u.id}
                    className="flex items-center justify-between p-3 rounded-xl bg-soft border border-border"
                  >
                    <div>
                      <div className="text-sm font-bold text-text">{u.name}</div>
                      <div className="text-xs text-muted">{u.email}{u.department ? ` · ${u.department}` : ''}</div>
                    </div>
                    <div className="text-right">
                      <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-card text-primary-text border border-border">
                        {(typeof u.role === 'string' ? u.role : u.role?.name) || u.roleName || 'User'}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
      {/* Tenant Roles & Permissions Modal */}
      {rolesModal.open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Roles & Permissions — ${rolesModal.tenant?.name || 'tenant'}`}
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-card border border-border rounded-2xl shadow-modal w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between bg-table-head">
              <div>
                <h2 className="text-base font-extrabold text-text">
                  Roles &amp; Permissions — {rolesModal.tenant?.name}
                </h2>
                <p className="text-xs text-muted">
                  Create, edit, and assign module permissions for this tenant&apos;s roles.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setRoleError('');
                    setNewRoleOpen((v) => !v);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-white text-xs font-semibold hover:bg-primary-dark cursor-pointer"
                >
                  {newRoleOpen ? <ArrowLeft size={14} /> : <Plus size={14} />}
                  {newRoleOpen ? 'Back to Roles' : 'Create Role'}
                </button>
                <button
                  type="button"
                  aria-label="Close"
                  onClick={() =>
                    setRolesModal({ open: false, tenant: null, roles: [], selectedRoleId: null, loading: false })
                  }
                  className="p-1.5 rounded-lg hover:bg-soft text-muted cursor-pointer"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            {roleError && (
              <div className="mx-6 mt-4 text-xs text-rose-600 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                {roleError}
              </div>
            )}

            {rolesModal.loading ? (
              <div className="p-10 text-center text-sm text-muted">Loading roles &amp; permissions...</div>
            ) : newRoleOpen ? (
              <form onSubmit={handleCreateRole} className="flex-1 overflow-y-auto p-6 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-text-secondary mb-1">
                      Role Name *
                    </label>
                    <input
                      required
                      value={newRoleForm.name}
                      onChange={(e) => setNewRoleForm((f) => ({ ...f, name: e.target.value }))}
                      placeholder="e.g. Sales Assistant"
                      className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-text-secondary mb-1">
                      Description
                    </label>
                    <input
                      value={newRoleForm.description}
                      onChange={(e) => setNewRoleForm((f) => ({ ...f, description: e.target.value }))}
                      placeholder="Optional description"
                      className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-text text-sm"
                    />
                  </div>
                </div>
                <div>
                  <div className="text-xs font-bold text-text-secondary mb-2">
                    Permissions ({newRoleForm.permissions.length} selected)
                  </div>
                  <PermissionPicker
                    modules={permissionCatalogue}
                    selected={newRoleForm.permissions}
                    onChange={(perms) => setNewRoleForm((f) => ({ ...f, permissions: perms }))}
                  />
                </div>
                <div className="flex justify-end gap-2 pt-3 border-t border-border-subtle">
                  <button
                    type="button"
                    onClick={() => setNewRoleOpen(false)}
                    className="px-4 py-2 rounded-lg text-xs font-semibold text-muted hover:bg-soft cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingRole}
                    className="px-4 py-2 rounded-lg bg-primary text-white text-xs font-semibold hover:bg-primary-dark disabled:opacity-50 cursor-pointer"
                  >
                    {savingRole ? 'Creating...' : 'Create Role'}
                  </button>
                </div>
              </form>
            ) : (
              <div className="flex-1 overflow-hidden grid grid-cols-1 md:grid-cols-12">
                <div className="md:col-span-4 border-r border-border-subtle overflow-y-auto p-4 space-y-2 bg-soft/40">
                  {rolesModal.roles.length === 0 ? (
                    <div className="text-xs text-muted text-center py-6">No roles found.</div>
                  ) : (
                    rolesModal.roles.map((role) => {
                      const active = role.id === rolesModal.selectedRoleId;
                      return (
                        <button
                          key={role.id}
                          type="button"
                          onClick={() => handleSelectRole(role)}
                          className={`w-full text-left p-3 rounded-xl border transition-colors cursor-pointer ${
                            active
                              ? 'bg-card border-primary shadow-xs'
                              : 'bg-card/70 border-border hover:bg-card'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-bold text-text truncate">{role.name}</span>
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-soft text-muted border border-border">
                              {role.code}
                            </span>
                          </div>
                          <div className="text-[11px] text-muted mt-1 flex items-center justify-between">
                            <span>{role.userCount ?? 0} user(s)</span>
                            <span>{(role.permissions || []).length} perms</span>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>

                <div className="md:col-span-8 overflow-y-auto p-5">
                  {(() => {
                    const selectedRole = rolesModal.roles.find(
                      (r) => r.id === rolesModal.selectedRoleId
                    );
                    if (!selectedRole) {
                      return (
                        <div className="text-sm text-muted text-center py-10">
                          Select a role to edit its permissions.
                        </div>
                      );
                    }
                    const isSystem = Boolean(selectedRole.isSystem ?? selectedRole.is_system);
                    return (
                      <form onSubmit={handleSaveRole} className="space-y-4">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs font-bold text-text-secondary mb-1">
                              Role Name
                            </label>
                            <input
                              required
                              disabled={isSystem}
                              value={roleDraft.name}
                              onChange={(e) =>
                                setRoleDraft((d) => ({ ...d, name: e.target.value }))
                              }
                              className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm disabled:opacity-60"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-text-secondary mb-1">
                              Description
                            </label>
                            <input
                              value={roleDraft.description}
                              onChange={(e) =>
                                setRoleDraft((d) => ({ ...d, description: e.target.value }))
                              }
                              placeholder="Role description"
                              className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-sm"
                            />
                          </div>
                        </div>

                        <div className="flex items-center justify-between">
                          <label className="inline-flex items-center gap-2 text-xs font-semibold text-text cursor-pointer">
                            <input
                              type="checkbox"
                              disabled={isSystem}
                              checked={Boolean(roleDraft.isActive)}
                              onChange={(e) =>
                                setRoleDraft((d) => ({ ...d, isActive: e.target.checked }))
                              }
                              className="rounded border-border"
                            />
                            Role Active
                          </label>
                          {!isSystem && (
                            <button
                              type="button"
                              disabled={savingRole}
                              onClick={() => handleDeleteRole(selectedRole)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold text-danger-text hover:bg-rose-500/10 cursor-pointer"
                            >
                              <Trash2 size={13} />
                              Delete Role
                            </button>
                          )}
                        </div>

                        <PermissionPicker
                          modules={permissionCatalogue}
                          selected={roleDraft.permissions}
                          onChange={(perms) =>
                            setRoleDraft((d) => ({ ...d, permissions: perms }))
                          }
                        />

                        <div className="flex justify-end pt-3 border-t border-border-subtle">
                          <button
                            type="submit"
                            disabled={savingRole}
                            className="px-4 py-2 rounded-lg bg-primary text-white text-xs font-semibold hover:bg-primary-dark disabled:opacity-50 cursor-pointer"
                          >
                            {savingRole ? 'Saving...' : 'Update Role'}
                          </button>
                        </div>
                      </form>
                    );
                  })()}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tenant Details Modal */}
      {detailTenant && (() => {
        const sub = detailTenant.subscription;
        const subStatus =
          sub?.effectiveStatus ||
          sub?.status ||
          (detailTenant.status === 'Active' ? 'active' : 'suspended');
        const badgeCls = STATUS_BADGE[subStatus] || 'bg-soft text-muted border-border';
        const expiryDate = sub?.effectiveEnd || sub?.currentPeriodEnd;
        const onboardedDate = detailTenant.onboardedOn || detailTenant.onboarded_on || detailTenant.createdAt || detailTenant.created_at;

        return (
          <div
            className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={() => setDetailTenant(null)}
          >
            <div
              className="bg-card border border-border rounded-2xl shadow-modal w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between bg-table-head">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary-text flex items-center justify-center shrink-0">
                    <Building2 size={20} />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-base font-extrabold text-text truncate">
                        {detailTenant.name}
                      </h2>
                      <span
                        className={`inline-block text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border ${badgeCls}`}
                      >
                        {subStatus.replace('_', ' ')}
                      </span>
                      {detailTenant.isDemo && (
                        <span className="inline-block text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-sky-500/10 text-info-text border border-sky-500/20">
                          Demo
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-muted truncate">
                      {detailTenant.slug}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setDetailTenant(null)}
                  className="p-2 rounded-xl hover:bg-soft text-muted cursor-pointer shrink-0"
                  aria-label="Close tenant details"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="p-6 overflow-y-auto space-y-5">
                {/* Subscription & Usage Summary */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="p-3 rounded-xl bg-soft border border-border-subtle">
                    <div className="text-[11px] font-bold uppercase text-muted">Plan</div>
                    <div className="text-sm font-bold text-text mt-0.5 truncate">
                      {sub?.planName || detailTenant.plan || 'Standard'}
                    </div>
                    {sub?.billingCycle && (
                      <div className="text-[11px] text-muted capitalize">{sub.billingCycle}</div>
                    )}
                  </div>
                  <div className="p-3 rounded-xl bg-soft border border-border-subtle">
                    <div className="text-[11px] font-bold uppercase text-muted">MRR</div>
                    <div className="text-sm font-bold text-text mt-0.5">
                      {sub
                        ? formatMoney(Number(sub.effectiveMonthlyPrice || 0), detailTenant.currency || 'INR', { maximumFractionDigits: 0 })
                        : '—'}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-soft border border-border-subtle">
                    <div className="text-[11px] font-bold uppercase text-muted">Users</div>
                    <div className="text-sm font-bold text-text mt-0.5">
                      {detailTenant.userCount ?? 0}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-soft border border-border-subtle">
                    <div className="text-[11px] font-bold uppercase text-muted">Expires</div>
                    <div className="text-sm font-bold text-text mt-0.5">
                      {expiryDate ? formatDisplayDate(expiryDate) : '—'}
                    </div>
                    {sub?.isExpired ? (
                      <div className="text-[11px] font-bold text-danger-text">Expired (0d left)</div>
                    ) : sub?.isInExtraTime ? (
                      <div className="text-[11px] font-bold text-warning-text">
                        Extra Time: {sub.remainingDays}d left
                      </div>
                    ) : sub?.remainingDays != null ? (
                      <div className="text-[11px] text-muted">{sub.remainingDays}d left</div>
                    ) : null}
                  </div>
                </div>

                {/* Contact & Workspace Details */}
                <div className="rounded-xl border border-border-subtle divide-y divide-border-subtle">
                  <div className="px-4 py-2.5 bg-table-head text-[11px] font-bold uppercase tracking-wider text-muted">
                    Tenant Information
                  </div>
                  <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                    <div className="flex items-start gap-2.5">
                      <Users size={14} className="text-muted mt-0.5 shrink-0" />
                      <div>
                        <div className="text-muted">Contact Name</div>
                        <div className="font-semibold text-text">
                          {detailTenant.contactName || detailTenant.contact_name || '—'}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-start gap-2.5">
                      <Mail size={14} className="text-muted mt-0.5 shrink-0" />
                      <div>
                        <div className="text-muted">Contact Email</div>
                        <div className="font-semibold text-text break-all">
                          {detailTenant.contactEmail || detailTenant.contact_email || '—'}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-start gap-2.5">
                      <Phone size={14} className="text-muted mt-0.5 shrink-0" />
                      <div>
                        <div className="text-muted">Contact Phone</div>
                        <div className="font-semibold text-text">
                          {detailTenant.contactPhone || detailTenant.contact_phone || '—'}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-start gap-2.5">
                      <Briefcase size={14} className="text-muted mt-0.5 shrink-0" />
                      <div>
                        <div className="text-muted">Industry</div>
                        <div className="font-semibold text-text">
                          {detailTenant.industry || '—'}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-start gap-2.5">
                      <Globe size={14} className="text-muted mt-0.5 shrink-0" />
                      <div>
                        <div className="text-muted">Timezone &amp; Currency</div>
                        <div className="font-semibold text-text">
                          {detailTenant.timezone || '—'} • {detailTenant.currency || '—'}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-start gap-2.5">
                      <Calendar size={14} className="text-muted mt-0.5 shrink-0" />
                      <div>
                        <div className="text-muted">Onboarded On</div>
                        <div className="font-semibold text-text">
                          {onboardedDate ? formatDisplayDate(onboardedDate) : '—'}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {detailTenant.notes && (
                  <div className="rounded-xl border border-border-subtle p-4 bg-soft/50">
                    <div className="text-[11px] font-bold uppercase text-muted mb-1">Notes</div>
                    <p className="text-xs text-text whitespace-pre-wrap">{detailTenant.notes}</p>
                  </div>
                )}

                {/* Change Tenant Password Section */}
                <div className="rounded-xl border border-border-subtle overflow-hidden">
                  <div className="px-4 py-2.5 bg-table-head flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-muted">
                      <KeyRound size={13} />
                      Tenant Password
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setDetailPasswordOpen((v) => !v);
                        setDetailPasswordError('');
                        setDetailPasswordSuccess('');
                      }}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-primary/10 hover:bg-primary/20 text-primary-text text-xs font-semibold cursor-pointer transition-colors"
                    >
                      <KeyRound size={12} />
                      {detailPasswordOpen ? 'Hide' : 'Change Password'}
                    </button>
                  </div>

                  {detailPasswordOpen && (
                    <form onSubmit={handleChangeTenantPassword} autoComplete="off" className="p-4 space-y-3 bg-card">
                      {detailPasswordError && (
                        <div className="text-xs text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 rounded-lg px-3 py-2">
                          {detailPasswordError}
                        </div>
                      )}
                      {detailPasswordSuccess && (
                        <div className="text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 rounded-lg px-3 py-2 flex items-center gap-1.5">
                          <CheckCircle2 size={14} className="shrink-0" />
                          <span>{detailPasswordSuccess}</span>
                        </div>
                      )}

                      <div>
                        <label className="block text-xs font-bold text-text-secondary mb-1">
                          Tenant User
                        </label>
                        {detailUsersLoading ? (
                          <div className="text-xs text-muted py-1.5">Loading users...</div>
                        ) : detailUsers.length === 0 ? (
                          <div className="text-xs text-muted py-1.5">
                            Defaulting to primary tenant administrator.
                          </div>
                        ) : (
                          <select
                            value={detailPasswordForm.userId}
                            onChange={(e) =>
                              setDetailPasswordForm((f) => ({ ...f, userId: e.target.value }))
                            }
                            className="w-full px-3 py-2 rounded-xl border border-border bg-card text-text text-xs focus:outline-none focus:border-primary"
                          >
                            {detailUsers.map((u) => {
                              const roleLabel = (typeof u.role === 'string' ? u.role : u.role?.name) || u.roleName;
                              return (
                                <option key={u.id} value={u.id}>
                                  {u.name || u.email} ({u.email}){roleLabel ? ` — ${roleLabel}` : ''}
                                </option>
                              );
                            })}
                          </select>
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-bold text-text-secondary mb-1">
                            New Password * (min 8 chars)
                          </label>
                          <div className="relative">
                            <input
                              type={showDetailNewPassword ? 'text' : 'password'}
                              required
                              minLength={8}
                              autoComplete="new-password"
                              value={detailPasswordForm.newPassword}
                              onChange={(e) =>
                                setDetailPasswordForm((f) => ({ ...f, newPassword: e.target.value }))
                              }
                              placeholder="Enter new password"
                              className="w-full pl-3 pr-9 py-2 rounded-xl border border-border bg-card text-text text-xs focus:outline-none focus:border-primary"
                            />
                            <button
                              type="button"
                              onClick={() => setShowDetailNewPassword((v) => !v)}
                              aria-label={showDetailNewPassword ? 'Hide password' : 'Show password'}
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted hover:text-text cursor-pointer"
                            >
                              {showDetailNewPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                            </button>
                          </div>
                        </div>

                        <div>
                          <label className="block text-xs font-bold text-text-secondary mb-1">
                            Confirm Password *
                          </label>
                          <div className="relative">
                            <input
                              type={showDetailConfirmPassword ? 'text' : 'password'}
                              required
                              minLength={8}
                              autoComplete="new-password"
                              value={detailPasswordForm.confirmPassword}
                              onChange={(e) =>
                                setDetailPasswordForm((f) => ({ ...f, confirmPassword: e.target.value }))
                              }
                              placeholder="Confirm new password"
                              className="w-full pl-3 pr-9 py-2 rounded-xl border border-border bg-card text-text text-xs focus:outline-none focus:border-primary"
                            />
                            <button
                              type="button"
                              onClick={() => setShowDetailConfirmPassword((v) => !v)}
                              aria-label={showDetailConfirmPassword ? 'Hide password' : 'Show password'}
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted hover:text-text cursor-pointer"
                            >
                              {showDetailConfirmPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                            </button>
                          </div>
                        </div>
                      </div>

                      {(() => {
                    const tSub = usersModal.tenant?.subscription;
                    const totalAllowed = Number(tSub?.totalAllowedUsers ?? 0);
                    const activeCount = usersModal.users.filter((u) => u.status === 'Active').length;
                    const rate = Number(tSub?.pricePerExtraUser ?? 0);
                    const atLimit = totalAllowed > 0 && activeCount >= totalAllowed;
                    if (!atLimit) return null;
                    return (
                      <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs space-y-2">
                        <div className="font-semibold text-amber-700 dark:text-amber-300">
                          Plan seat limit reached ({activeCount}/{totalAllowed}). Adding a new staff
                          member will add +1 extra staff seat
                          {rate > 0 ? ` (+${formatMoney(rate, usersModal.tenant?.currency || 'INR', { maximumFractionDigits: 0 })}/mo)` : ''}.
                        </div>
                        <label className="flex items-center gap-2 font-semibold text-text cursor-pointer">
                          <input
                            type="checkbox"
                            required
                            checked={Boolean(addEmployeeForm.add_extra_seat)}
                            onChange={(e) =>
                              setAddEmployeeForm((f) => ({ ...f, add_extra_seat: e.target.checked }))
                            }
                            className="rounded border-border text-primary focus:ring-primary"
                          />
                          <span>
                            Confirm +1 extra staff seat
                            {rate > 0 ? ` (+${formatMoney(rate, usersModal.tenant?.currency || 'INR', { maximumFractionDigits: 0 })}/mo extra payment)` : ''}
                          </span>
                        </label>
                      </div>
                    );
                  })()}
                  <div className="flex justify-end">
                        <button
                          type="submit"
                          disabled={changingDetailPassword}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-primary hover:bg-primary-hover text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                        >
                          <KeyRound size={13} />
                          {changingDetailPassword ? 'Updating...' : 'Update Password'}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              </div>

              <div className="px-6 py-4 border-t border-border-subtle bg-table-head flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const target = detailTenant;
                      setDetailTenant(null);
                      openAssignPlan(target);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-card hover:bg-soft text-xs font-semibold text-text cursor-pointer"
                  >
                    <CreditCard size={13} />
                    Plan
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const target = detailTenant;
                      setDetailTenant(null);
                      handleViewUsers(target);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-card hover:bg-soft text-xs font-semibold text-text cursor-pointer"
                  >
                    <Users size={13} />
                    Users
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const target = detailTenant;
                      setDetailTenant(null);
                      handleOpenRolesModal(target);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-card hover:bg-soft text-xs font-semibold text-text cursor-pointer"
                  >
                    <Shield size={13} />
                    Roles
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const targetId = detailTenant.id;
                      setDetailTenant(null);
                      navigate(`/superadmin/integrations?tenant=${targetId}`);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-card hover:bg-soft text-xs font-semibold text-text cursor-pointer"
                  >
                    <Plug size={13} />
                    Integrations
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setDetailTenant(null)}
                    className="px-4 py-1.5 rounded-lg border border-border bg-card hover:bg-soft text-xs font-semibold text-text cursor-pointer"
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    disabled={detailTenant.status === 'Suspended' || detailTenant.status === 'Cancelled'}
                    onClick={() => {
                      const target = detailTenant;
                      setDetailTenant(null);
                      handleSwitchWorkspace(target);
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-primary hover:bg-primary-hover text-white text-xs font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <LogIn size={13} />
                    Enter Workspace
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Grant Extra Time Modal */}
      {extraTimeModalTenant && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Grant Extra Time — ${extraTimeModalTenant.name}`}
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-card border border-border rounded-2xl shadow-modal w-full max-w-md overflow-hidden">
            <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between bg-table-head">
              <div>
                <h2 className="text-base font-extrabold text-text">
                  Grant Extra Time — {extraTimeModalTenant.name}
                </h2>
                <p className="text-xs text-muted">
                  Only SuperAdmin can grant temporary extra days to keep this tenant active.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setExtraTimeModalTenant(null)}
                className="p-1.5 rounded-lg hover:bg-soft text-muted cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>
            <form onSubmit={(e) => handleSaveExtraTime(e)} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-bold text-text mb-1.5">
                  Extra Days to Grant
                </label>
                <div className="flex flex-wrap gap-2 mb-2.5">
                  {[3, 7, 15, 30].map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setExtraTimeForm((f) => ({ ...f, extra_days: d }))}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold border cursor-pointer transition ${
                        Number(extraTimeForm.extra_days) === d
                          ? 'border-primary bg-primary/10 text-primary-text'
                          : 'border-border bg-soft text-text hover:bg-card'
                      }`}
                    >
                      +{d} Days
                    </button>
                  ))}
                </div>
                <input
                  type="number"
                  min={1}
                  max={365}
                  required
                  value={extraTimeForm.extra_days}
                  onChange={(e) =>
                    setExtraTimeForm((f) => ({ ...f, extra_days: e.target.value }))
                  }
                  className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-sm text-text focus:outline-none focus:border-primary"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-text mb-1.5">
                  Reason / Note <span className="text-muted font-normal">(Optional)</span>
                </label>
                <textarea
                  rows={2}
                  value={extraTimeForm.notes}
                  onChange={(e) =>
                    setExtraTimeForm((f) => ({ ...f, notes: e.target.value }))
                  }
                  placeholder="e.g. Payment under process, granted 7 days grace period"
                  className="w-full px-3.5 py-2 rounded-xl border border-border bg-card text-sm text-text focus:outline-none focus:border-primary resize-none"
                />
              </div>

              <div className="flex items-center justify-between gap-2 pt-2">
                {extraTimeModalTenant.subscription?.isInExtraTime ? (
                  <button
                    type="button"
                    disabled={savingExtraTime}
                    onClick={() => handleSaveExtraTime(null, { clear: true })}
                    className="px-3 py-2 rounded-xl border border-rose-300 dark:border-rose-800 text-rose-600 dark:text-rose-400 text-xs font-bold hover:bg-rose-50 dark:hover:bg-rose-950/30 cursor-pointer"
                  >
                    Revoke Extra Time
                  </button>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setExtraTimeModalTenant(null)}
                    className="px-4 py-2 rounded-xl border border-border text-xs font-bold text-text hover:bg-soft cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingExtraTime}
                    className="btn-primary px-4 py-2 rounded-xl text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {savingExtraTime ? 'Saving…' : 'Grant Extra Time'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
