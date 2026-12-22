/**
 * Which navigation the signed-in user can see.
 *
 * UX only: the server refuses anything these rules hide (api-integration.md §6,
 * "a hidden button must still 403 if called"). The rules mirror the backend:
 *
 *  - a module section needs its `menu_*` permission (the section's `menu` key
 *    in Sidebar's NAV);
 *  - a page needs the permission its API list endpoint requires, so the menu
 *    never offers a screen that would only answer 403;
 *  - self-service pages (own leave, payslips, attendance, tasks) show even
 *    without the module's `menu_*`.
 *
 * A permission value is an id, or an array meaning "any of these".
 */

// Mirrors `sees_all_projects` + customers in the server's
// `check_customer_tracking_permission`.
const TRACKING_VIEWERS = ['view_projects', 'menu_pms', 'create_pms_project', 'assign_stage', 'menu_admin'];

// The policy library: HR staff, plus anyone holding a V2 policy permission
// (employees read published policies in the Employee Portal instead).
const POLICY_LIBRARY = ['view_staff', 'view_all_policies', 'manage_company_policies', 'approve_company_policies'];

// Longest matching prefix wins.
const ROUTE_PERMISSIONS = [
  ['/dashboard', null],
  ['/my-profile', null],
  ['/staff', ['view_staff', 'create_staff', 'edit_staff', 'manage_users']],
  ['/project-chats', ['view_projects', 'view_pms']],

  // Customer Tracking & Estimates portal
  ['/customer/projects', TRACKING_VIEWERS],
  ['/customer/estimates', ['view_customer_estimates', 'view_sales', 'menu_admin']],
  ['/pms/tracking', TRACKING_VIEWERS],

  // Employee Portal (Self-Service)
  ['/employee/portal', ['apply_leave', 'mark_attendance', 'view_own_payslip', 'view_staff', 'show_hrm_dashboard']],

  // CRM
  ['/crm/dashboard', 'show_crm_dashboard'],
  ['/crm/reports', ['view_crm_reports', 'manage_pipeline']],
  ['/crm/chat', ['use_team_chat', 'use_live_chat']],
  ['/crm/deals', 'manage_deals'],
  ['/crm/contracts', ['view_contracts', 'manage_contracts', 'manage_pipeline']],
  ['/crm/tasks/allocation', ['manage_task_allocation', 'assign_task', 'manage_pipeline']],
  ['/crm/tasks', ['view_task', 'manage_task_allocation']],
  ['/crm/calendar', ['view_crm_calendar', 'view_meetings', 'view_task', 'view_all_crm_tasks', 'view_own_crm_tasks', 'manage_task_allocation']],
  ['/crm/tasks/calling-pools', ['manage_calling_pool', 'manage_pipeline', 'assign_task', 'manage_task_allocation']],
  ['/crm/tasks/calling-report', ['view_calling_report', 'assign_task', 'manage_task_allocation']],
  ['/crm/leads/forms', ['manage_lead_forms', 'manage_pipeline']],
  ['/crm/leads/form-builder', ['manage_lead_forms', 'manage_pipeline']],
  ['/crm/leads/create-form', ['manage_lead_forms', 'manage_pipeline']],
  ['/crm/leads/tasks-master', ['manage_pipeline', 'manage_task_allocation']],
  ['/crm/leads/stage-tasks', ['manage_pipeline', 'manage_task_allocation']],
  ['/crm/leads', 'view_lead'],
  ['/crm/user-allocation', ['view_user_locations', 'edit_user_locations', 'manage_user_allocations', 'view_staff', 'menu_crm']],
  ['/crm/integrations', ['manage_integrations', 'manage_pipeline']],
  ['/crm/greetings', ['view_greetings', 'manage_greetings', 'manage_pipeline']],
  ['/crm/system-setup', ['manage_pipeline', 'menu_admin']],
  ['/crm/projects', ['manage_crm_projects', 'manage_deals', 'view_lead']],
  ['/crm', ['view_lead', 'show_crm_dashboard', 'manage_deals', 'view_task']],

  // PMS (Projects)
  ['/pms/delays', ['view_pms', 'log_delay']],
  ['/pms/stages', ['view_pms', 'assign_stage', 'handoff_stage']],
  ['/pms/timeline', ['view_pms', 'view_projects']],
  ['/pms/calendar', ['view_pms', 'view_projects']],
  ['/pms/timesheets', ['view_pms', 'view_projects']],
  ['/pms/reports', ['view_pms', 'view_projects']],
  ['/pms/settings', ['view_pms', 'menu_admin']],
  ['/pms/machinery', ['request_machinery', 'approve_machinery_request', 'issue_machinery', 'view_machinery_reports']],
  ['/pms/qc-reports', ['view_qc_reports']],
  ['/pms/my-projects', ['view_pms', 'view_projects']],
  // V2 Phase 10: part-making projects have their own permissions.
  ['/pms/inventory-projects/new', 'manage_inventory_projects'],
  ['/pms/inventory-projects', ['view_inventory_projects', 'manage_inventory_projects']],
  ['/pms/my-tasks', ['view_pms', 'view_task']],
  ['/pms/projects', ['view_pms', 'view_projects']],
  ['/pms', ['view_pms', 'view_projects']],

  // Sales
  ['/sales/estimates', ['view_sales', 'create_quotation']],
  ['/sales/quotations', ['view_sales', 'create_quotation']],
  ['/sales/orders', ['view_sales', 'create_sales_order']],
  ['/sales/proforma', ['view_sales', 'create_invoice']],
  ['/sales/invoices', ['view_sales', 'create_invoice']],
  ['/sales/delivery', ['view_sales', 'create_sales_order']],
  ['/sales/returns', 'view_sales'],
  ['/sales/payments', ['view_sales', 'record_payment_in']],
  ['/sales/whatsapp-templates', ['manage_whatsapp_templates', 'share_quotation_whatsapp']],
  ['/sales', 'view_sales'],

  // Purchase
  ['/purchase/orders', ['view_purchase', 'create_purchase_order']],
  ['/purchase/receipts', ['view_purchase', 'receive_goods', 'approve_qc']],
  ['/purchase/bills', ['view_purchase', 'create_bill']],
  ['/purchase/returns', ['view_purchase', 'cancel_purchase_document']],
  ['/purchase/payments', ['view_purchase', 'record_payment_out']],
  ['/purchase', 'view_purchase'],

  // Expenses (top-level; formerly Purchase > Expenses and Accounts > General Expenses)
  ['/expenses', ['view_purchase', 'create_bill', 'record_payment_out']],

  // Parties
  ['/parties', ['manage_parties', 'view_parties', 'view_masters']],

  // Product Inventory
  ['/products', ['view_masters', 'manage_items', 'manage_masters', 'view_inventory', 'edit_inventory']],

  // Inventory
  ['/inventory/raw-materials', ['view_inventory', 'manage_items']],
  ['/inventory/parts', ['view_inventory', 'manage_items']],
  ['/inventory/in-house-parts', ['view_inventory', 'manage_items']],
  ['/inventory/products', ['view_inventory', 'manage_items']],
  ['/inventory/items', ['view_inventory', 'manage_items']],
  ['/inventory/manufacturing', ['view_manufacturing', 'manage_manufacturing_orders']],
  ['/inventory/categories', ['view_inventory', 'manage_items']],
  ['/inventory/stock-position', 'view_inventory'],
  ['/inventory/transfers', ['view_inventory', 'create_transfer']],
  ['/inventory/locations', ['view_inventory', 'manage_warehouses']],
  ['/inventory/rework', ['view_inventory', 'edit_inventory']],
  ['/inventory/audit', ['view_inventory', 'perform_audit']],
  ['/inventory/demo-units', ['view_inventory', 'edit_inventory']],
  ['/inventory/part-requests', ['view_inventory', 'approve_zone_request']],
  ['/inventory/valuation', 'view_inventory_valuation'],
  ['/inventory', 'view_inventory'],

  // Accounts
  ['/accounts/cash-bank', 'view_bank_accounts'],
  ['/accounts/general-ledger', 'view_ledger'],
  ['/accounts/ledgers', 'view_ledger'],
  ['/accounts/budgets', ['view_financial_reports', 'view_ledger']],
  ['/accounts/reports', 'view_financial_reports'],
  ['/accounts/vendor-ageing', 'view_vendor_reports'],
  ['/accounts/tds-management', ['view_tds', 'manage_tds_settings', 'manage_tds_challans', 'manage_tds_returns', 'approve_tds_changes']],
  ['/accounts/tds', ['view_tds', 'manage_tds_settings', 'manage_financial_year']],
  ['/accounts', ['view_ledger', 'view_bank_accounts', 'view_financial_reports']],

  // HRMS
  ['/hrms/dashboard', 'show_hrm_dashboard'],
  ['/hrms/attendance/daily', ['mark_attendance', 'view_team_attendance']],
  ['/hrms/attendance/report', ['view_attendance_report', 'view_team_attendance']],
  ['/hrms/attendance/mark', 'mark_attendance'],
  ['/hrms/attendance', ['mark_attendance', 'view_team_attendance']],
  ['/hrms/leave', ['apply_leave', 'approve_leave', 'manage_leave_types']],
  ['/hrms/payroll', ['view_own_payslip', 'generate_payroll', 'approve_payroll']],
  ['/hrms/recruitment', ['create_staff', 'manage_roles']],
  ['/hrms/performance', ['approve_payroll', 'manage_roles', 'edit_salary_structure']],
  ['/hrms/training', ['view_staff', 'manage_roles']],
  ['/hrms/hr-admin', 'manage_roles'],
  ['/hrms/assets', ['view_staff', 'manage_roles']],
  ['/hrms/documents', 'view_staff'],
  ['/hrms/company-policy', POLICY_LIBRARY],
  ['/hrms/meetings', 'view_staff'],
  ['/hrms/calendar', 'view_staff'],
  ['/hrms/employees', 'view_staff'],
  ['/hrms', 'view_staff'],
  ['/company-policy', POLICY_LIBRARY],

  // Organization
  ['/organization', 'view_staff'],

  // Common audit reports (spec §9)
  ['/audit-reports', ['view_audit_reports', 'view_financial_audit']],

  // Administration
  ['/administration/users', 'menu_admin'],
  ['/administration/roles', 'menu_admin'],
  ['/administration/custom-fields', ['view_custom_fields', 'manage_custom_fields', 'menu_admin']],
  ['/administration/settings', 'menu_admin'],
  ['/administration/support-tickets', ['view_support_tickets', 'manage_support_tickets']],
  ['/administration', 'menu_admin'],
  // Outgoing webhooks: admin data (the API answers 403 to anyone else).
  ['/settings/webhooks', ['manage_webhooks', 'manage_company_profile', 'menu_admin']],
  ['/settings', 'menu_admin'],
];

// The module section a URL belongs to, and the `menu_*` id that opens it (the
// `menu` key of that section in Sidebar's NAV).
const MODULE_MENUS = [
  ['/crm', 'menu_crm'],
  ['/pms', 'menu_pms'],
  ['/sales', 'menu_sales'],
  ['/purchase', 'menu_purchase'],
  ['/inventory', 'menu_inventory'],
  ['/accounts', 'menu_accounts'],
  ['/hrms', 'menu_hrms'],
  ['/company-policy', 'menu_hrms'],
  ['/organization', 'menu_organization'],
  ['/administration', 'menu_admin'],
];

// Self-service pages whose detail views (`/customer/projects/:id`) are
// self-service too.
const SELF_SERVICE_PREFIXES = ['/customer/projects', '/customer/estimates', '/pms/tracking'];

// A record's own page opens for anyone assigned to it, module access or not;
// the server answers 404 for records the user is not on. The lists
// (All Projects, Leads, Deals, ...) stay behind their permissions.
const ASSIGNED_RECORD_PREFIXES = [
  '/pms/projects/',
  '/crm/leads/',
  '/crm/projects/',
  '/crm/contracts/',
  '/crm/tasks/allocation/',
];
// Pages under /crm/leads/ that are not a lead.
const LEAD_TOOL_PAGES = new Set([
  'forms', 'tasks-master', 'task-form', 'stage-tasks', 'form-builder', 'create-form',
]);

function isAssignedRecordPath(path) {
  const prefix = ASSIGNED_RECORD_PREFIXES.find((p) => path.startsWith(p));
  if (!prefix) return false;
  const rest = path.slice(prefix.length);
  if (!rest || rest.includes('/')) return false;
  return !(prefix === '/crm/leads/' && LEAD_TOOL_PAGES.has(rest));
}

const SELF_SERVICE_ROUTES = new Set([
  '/employee/portal',
  '/customer/projects',
  '/customer/estimates',
]);

// SaaS subscription plan feature gating (longest matching prefix wins).
const ROUTE_FEATURES = [
  ['/crm/dashboard', 'leads_deals'],
  ['/crm/reports', 'reports_export'],
  ['/crm/leads/forms', 'public_forms'],
  ['/crm/leads/form-builder', 'public_forms'],
  ['/crm/leads/create-form', 'public_forms'],
  ['/crm/leads/tasks-master', 'stage_tasks'],
  ['/crm/leads/stage-tasks', 'stage_tasks'],
  ['/crm/stage-tasks', 'stage_tasks'],
  ['/crm/leads', 'leads_deals'],
  ['/crm/tasks/calling-pools', 'calling_pools'],
  ['/crm/tasks/calling-report', 'calling_pools'],
  ['/crm/tasks/allocation', 'team_allocations'],
  ['/crm/tasks', 'tasks_reminders'],
  ['/crm/calendar', 'calendar_meetings'],
  ['/crm/chat', 'live_chat'],
  ['/crm/user-allocation', 'user_locations'],
  ['/crm/deals', 'leads_deals'],
  ['/crm/contracts', 'contracts'],
  ['/crm/projects', 'projects'],
  ['/crm/system-setup', 'crm_setup'],
  ['/crm/greetings', 'greeting_templates'],
  ['/crm/integrations', 'webhooks'],
  ['/parties', 'parties_products'],
  ['/products', 'parties_products'],
  ['/staff', 'administration'],
  ['/administration/users', 'administration'],
  ['/administration/roles', 'administration'],
  ['/administration/clients', 'administration'],
  ['/administration/custom-fields', 'custom_fields'],
  ['/administration/settings', 'administration'],
  ['/administration/support-tickets', 'support_tickets'],
  ['/administration', 'administration'],
  ['/hrms/attendance', 'hrms_attendance'],
  ['/hrms/leave', 'hrms_leave'],
  ['/hrms', 'hrms_attendance'],
  ['/settings/webhooks', 'webhooks'],
];

const ADMIN_ONLY_PREFIXES = ['/administration', '/settings'];

export function isTenantAdmin(currentUser) {
  if (!currentUser) return false;
  if (currentUser.isSuperuser || currentUser.isAdmin) return true;
  const roleCode = String(currentUser?.role?.code || '').toUpperCase();
  const roleName = String(currentUser?.role?.name || currentUser?.role || '').toLowerCase();
  return (
    roleCode === 'AD' ||
    roleCode === 'FC' ||
    roleName === 'admin' ||
    roleName === 'administrator' ||
    roleName.includes('founder') ||
    roleName.includes('chairman')
  );
}

function isAdminOnlyPath(path) {
  if (!path) return false;
  return ADMIN_ONLY_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

export function routeFeature(path) {
  if (!path) return null;
  let best = null;
  for (const [prefix, featureKey] of ROUTE_FEATURES) {
    const matches = path === prefix || path.startsWith(`${prefix}/`);
    if (matches && (!best || prefix.length > best[0].length)) best = [prefix, featureKey];
  }
  return best ? best[1] : null;
}

export function hasPlanFeature(featureKey, planFeatures = null) {
  if (!featureKey || !planFeatures || typeof planFeatures !== 'object') return true;
  return Boolean(planFeatures[featureKey]);
}

export function isFeatureEnabled(path, planFeatures = null) {
  if (!planFeatures || typeof planFeatures !== 'object') return true;
  const featureKey = routeFeature(path);
  if (!featureKey) return true;
  return hasPlanFeature(featureKey, planFeatures);
}

export function routePermission(path) {
  if (!path) return null;
  if (isAssignedRecordPath(path)) return null;
  let best = null;
  for (const [prefix, permission] of ROUTE_PERMISSIONS) {
    const matches = path === prefix || path.startsWith(`${prefix}/`);
    if (matches && (!best || prefix.length > best[0].length)) best = [prefix, permission];
  }
  return best ? best[1] : null;
}

export function canUse(permission, granted = []) {
  if (!permission) return true;
  const list = Array.isArray(granted) ? granted : (granted ? [granted] : []);
  const options = Array.isArray(permission) ? permission : [permission];
  return options.some((id) => list.includes(id) || list.includes('*'));
}

function moduleMenu(path) {
  const found = MODULE_MENUS.find(([prefix]) => path === prefix || path.startsWith(`${prefix}/`));
  return found ? found[1] : null;
}

function isSelfService(path) {
  return (
    SELF_SERVICE_ROUTES.has(path) ||
    SELF_SERVICE_PREFIXES.some((p) => path.startsWith(`${p}/`)) ||
    isAssignedRecordPath(path)
  );
}

/**
 * Determines whether a user has permissions to view and use the ERP dashboard.
 * The ERP dashboard aggregates Sales, Purchase, Inventory, Accounts, CRM, HRMS, and PMS.
 *
 * - Admin, Founder/Chairman, and superusers can always use the dashboard.
 * - Customers cannot use the ERP dashboard.
 * - Employees who have managerial or operational access (Sales, Purchase, Inventory, Accounts, CRM, HRMS, PMS, Admin) CAN use the dashboard.
 * - Employees who only have self-service access (leave, mark attendance, own payslip, my stage tasks) CANNOT use the dashboard.
 */
export function canUseDashboard(currentUser, granted = []) {
  if (!currentUser) return false;
  if (currentUser.isSuperuser || currentUser.isAdmin) return true;

  const roleName = String(currentUser?.role?.name || currentUser?.role || '').toLowerCase();
  const roleCode = String(currentUser?.role?.code || '').toUpperCase();
  if (
    roleCode === 'AD' ||
    roleCode === 'FC' ||
    roleName === 'admin' ||
    roleName === 'administrator' ||
    roleName.includes('founder') ||
    roleName.includes('chairman')
  ) {
    return true;
  }

  if (
    currentUser.isCustomer ||
    roleCode === 'CU' ||
    roleName === 'customer'
  ) {
    return false;
  }

  const permissions = Array.isArray(granted) ? granted : [];
  if (permissions.includes('*')) return true;

  const DASHBOARD_CAPABILITIES = [
    'menu_crm',
    'menu_sales',
    'menu_purchase',
    'menu_inventory',
    'menu_accounts',
    'menu_hrms',
    'menu_organization',
    'menu_admin',
    'menu_pms',
    'show_crm_dashboard',
    'show_hrm_dashboard',
    'show_account_dashboard',
    'view_sales',
    'view_purchase',
    'view_inventory',
    'view_lead',
    'view_projects',
    'view_bank_accounts',
    'view_ledger',
    'view_financial_reports',
    'view_staff',
    'view_team_attendance',
    'approve_leave',
    'generate_payroll',
    'approve_payroll',
    'manage_roles',
  ];

  return DASHBOARD_CAPABILITIES.some((perm) => permissions.includes(perm));
}

/**
 * Whether a page may be opened at all — the sidebar's rule applied to any URL,
 * so a page the menu hides cannot be reached by typing its address either:
 * the page's own permission, plus its module's `menu_*` unless it is a
 * self-service page.
 */
export function canOpenPath(path, granted = [], currentUser = null, planFeatures = null, allowedIntegrations = null) {
  const clean = String(path || '/').split(/[?#]/)[0].replace(/\/+$/, '') || '/';
  const list = Array.isArray(granted) ? granted : (granted ? [granted] : []);
  const isCustomer = Boolean(
    currentUser?.isCustomer ||
    currentUser?.role?.code === 'CU' ||
    String(currentUser?.role?.name || currentUser?.role || '').toLowerCase() === 'customer'
  );
  if (clean === '/crm/chat' && isCustomer) {
    return false;
  }
  if (
    (clean === '/crm/integrations' || clean.startsWith('/crm/integrations/')) &&
    Array.isArray(allowedIntegrations) &&
    allowedIntegrations.length === 0 &&
    !currentUser?.isSuperuser &&
    !canUse(['manage_integrations', 'manage_pipeline'], list)
  ) {
    return false;
  }
  if (!isFeatureEnabled(clean, planFeatures)) return false;
  if (isAdminOnlyPath(clean) && !isTenantAdmin(currentUser)) return false;
  if (currentUser?.isSuperuser || currentUser?.isAdmin) return true;
  if (clean === '/dashboard' && currentUser && !canUseDashboard(currentUser, list)) {
    return false;
  }
  const perm = routePermission(clean);
  if (perm) {
    return canUse(perm, list);
  }
  if (isSelfService(clean)) return true;
  const menu = moduleMenu(clean);
  return !menu || canUse(menu, list);
}

/** NAV filtered to what `granted` (the /auth/me permission ids) and `planFeatures` allow. */
export function filterNavByPermission(items, granted, currentUser, planFeatures = null, allowedIntegrations = null) {
  const isAdmin = isTenantAdmin(currentUser);
  const isPrivileged = Boolean(currentUser?.isSuperuser || currentUser?.isAdmin);
  function visit(item, inMenu) {
    if (item.children) {
      if (item.menu === 'menu_admin' && !isAdmin) return null;
      const children = item.children.map((child) => visit(child, true)).filter(Boolean);
      if (!children.length) return null;
      return { ...item, children };
    }
    if (
      item.to === '/crm/integrations' &&
      Array.isArray(allowedIntegrations) &&
      allowedIntegrations.length === 0 &&
      !currentUser?.isSuperuser &&
      !canUse(['manage_integrations', 'manage_pipeline'], granted)
    ) {
      return null;
    }
    if (!isFeatureEnabled(item.to, planFeatures)) return null;
    if (item.to === '/staff' && isAdmin) {
      // Admins already have Administration -> Users; non-admin staff need view_staff.
      return null;
    }
    if (isAdminOnlyPath(item.to) && !isAdmin) return null;
    if (isPrivileged) return item;
    if (item.to === '/dashboard' && currentUser && !canUseDashboard(currentUser, granted)) {
      return null;
    }
    if (!canUse(routePermission(item.to), granted)) return null;
    if (!inMenu && !SELF_SERVICE_ROUTES.has(item.to)) return null;
    return item;
  }
  return items.map((item) => visit(item, true)).filter(Boolean);
}
