import React, { lazy, Suspense } from 'react';
import { createBrowserRouter, RouterProvider, Navigate, useRouteError } from 'react-router-dom';
import MainLayout from '../components/layout/MainLayout';
import RequireAuth from './RequireAuth';
import { ErrorBoundary } from '../components/ui/ErrorBoundary';
import { PageLoadingSkeleton } from '../components/common/PageLoadingSkeleton';
import AppSplash from '../components/common/AppSplash';

import { useAppStore } from '../stores/appStore';
import { canUseDashboard, canOpenPath } from '../utils/navAccess';

// ── CRM (Lazy Loaded) ───────────────────────────────────────
const LeadsPage = lazy(() => import('../features/crm/leads/LeadsPage'));
const LeadDetailPage = lazy(() => import('../features/crm/leads/LeadDetailPage'));
const LeadFormBuilderPage = lazy(() => import('../features/crm/leads/LeadFormBuilderPage'));
const LeadFormsPage = lazy(() => import('../features/crm/leads/LeadFormsPage'));
const DynamicLeadFormPage = lazy(() => import('../features/crm/leads/DynamicLeadFormPage'));
const TasksPage = lazy(() => import('../features/crm/tasks/TasksPage'));
const CalendarPage = lazy(() => import('../features/crm/calendar/CalendarPage'));
const TaskAllocationPage = lazy(() => import('../features/crm/tasks/allocation/TaskAllocationPage'));
const TaskAllocationDetailPage = lazy(() => import('../features/crm/tasks/allocation/TaskAllocationDetailPage'));
const CallingPoolsPage = lazy(() => import('../features/crm/tasks/allocation/CallingPoolsPage'));
const CallingReportPage = lazy(() => import('../features/crm/reports/CallingReportPage'));
const MasterTasksPage = lazy(() => import('../features/crm/tasks/MasterTasksPage'));
const StageTasksPage = lazy(() => import('../features/crm/tasks/StageTasksPage'));
const CRMDashboard = lazy(() => import('../features/crm/dashboard/CRMDashboard'));
const ContractsPage = lazy(() => import('../features/crm/contracts/ContractsPage'));
const ContractDetailPage = lazy(() => import('../features/crm/contracts/ContractDetailPage'));
const ProjectDetailPage = lazy(() => import('../features/crm/projects/ProjectDetailPage'));
const DealsPage = lazy(() => import('../features/crm/deals/DealsPage'));
const UserAllocationPage = lazy(() => import('../features/crm/allocation/UserAllocationPage'));
const CRMReportsPage = lazy(() => import('../features/crm/reports/CRMReportsPage'));
const TenantIntegrationsPage = lazy(() => import('../features/crm/integrations/TenantIntegrationsPage'));
const LiveChatPage = lazy(() => import('../features/crm/chat/LiveChatPage'));
const GreetingTemplatesPage = lazy(() => import('../features/crm/greetings/GreetingTemplatesPage'));

// ── HRMS (Lazy Loaded) ──────────────────────────────────────
const DailyAttendancePage = lazy(() => import('../features/hrms/DailyAttendancePage'));
const AttendanceReportPage = lazy(() => import('../features/hrms/AttendanceReportPage'));
const LeavePage = lazy(() => import('../features/hrms/LeavePage'));

// ── Parties & Product Inventory (Lazy Loaded) ───────────────
const PartiesPage = lazy(() => import('../features/parties/PartiesPage'));
const ProductsPage = lazy(() => import('../features/products/ProductsPage').then(m => ({ default: m.ProductsPage })));

// ── ERP — Settings & Notifications (Lazy Loaded) ──────────────
const SettingsPage = lazy(() => import('../features/settings/SettingsPage').then(m => ({ default: m.SettingsPage })));
const WebhooksPage = lazy(() => import('../features/settings/WebhooksPage'));
const NotificationsPage = lazy(() => import('../features/notifications/NotificationsPage'));

// ── Administration (Lazy Loaded) ──────────────────────────────
const UsersPage = lazy(() => import('../features/administration/UsersPage'));
const RolesPage = lazy(() => import('../features/administration/RolesPage'));
const DepartmentsPage = lazy(() => import('../features/administration/DepartmentsPage'));
const ClientsPage = lazy(() => import('../features/administration/ClientsPage'));
const CustomFieldsPage = lazy(() => import('../features/administration/CustomFieldsPage'));
const SupportTicketsPage = lazy(() => import('../features/administration/SupportTicketsPage'));

// ── SuperAdmin Portal (Lazy Loaded) ───────────────────────────
const SuperAdminLayout = lazy(() => import('../features/superadmin/SuperAdminLayout'));
const SuperAdminDashboardPage = lazy(() => import('../features/superadmin/SuperAdminDashboardPage'));
const SuperAdminTenantsPage = lazy(() => import('../features/superadmin/SuperAdminTenantsPage'));
const SuperAdminPlansPage = lazy(() => import('../features/superadmin/SuperAdminPlansPage'));
const SuperAdminSubscriptionHistoryPage = lazy(() => import('../features/superadmin/SuperAdminSubscriptionHistoryPage'));
const SuperAdminPricingCataloguePage = lazy(() => import('../features/superadmin/SuperAdminPricingCataloguePage'));
const SuperAdminIntegrationsPage = lazy(() => import('../features/superadmin/SuperAdminIntegrationsPage'));
const SuperAdminAccessControlPage = lazy(() =>
  import('../features/superadmin/SuperAdminDirectoryPages').then((m) => ({ default: m.SuperAdminAccessControlPage }))
);
const SuperAdminUsersPage = lazy(() =>
  import('../features/superadmin/SuperAdminDirectoryPages').then((m) => ({ default: m.SuperAdminUsersPage }))
);
const SuperAdminLeadsPage = lazy(() =>
  import('../features/superadmin/SuperAdminDirectoryPages').then((m) => ({ default: m.SuperAdminLeadsPage }))
);

function Page({ component: Component, ...rest }) {
  return (
    <ErrorBoundary>
      <Suspense fallback={<PageLoadingSkeleton />}>
        <Component {...rest} />
      </Suspense>
    </ErrorBoundary>
  );
}

/**
 * A screen outside the signed-in shell (sign-in, customer approval links).
 * While its code loads it shows a neutral splash, never the dashboard-shaped
 * skeleton: a signed-out visitor must not glimpse an app-like page (BUG-019).
 */
function PublicPage({ component: Component, ...rest }) {
  return (
    <ErrorBoundary>
      <Suspense fallback={<AppSplash />}>
        <Component {...rest} />
      </Suspense>
    </ErrorBoundary>
  );
}

function RootErrorBoundary() {
  const error = useRouteError();
  console.error('RootErrorBoundary caught error:', error);
  const errorMessage = error?.message || (typeof error === 'string' ? error : 'An unexpected error occurred while loading this view.');

  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#f8fafc', padding: 24 }}>
      <div style={{ background: '#fff', borderRadius: 12, padding: 32, maxWidth: 520, width: '100%', border: '1px solid #e2e8f0', boxShadow: '0 4px 12px rgba(0,0,0,0.05)', textAlign: 'center' }}>
        <h2 style={{ color: '#0f172a', fontSize: 20, fontWeight: 700, marginBottom: 8 }}>Application Encountered an Issue</h2>
        <p style={{ color: '#64748b', fontSize: 13, marginBottom: 16 }}>An unexpected error occurred while loading this view.</p>
        {errorMessage && (
          <div style={{ background: '#fef2f2', border: '1px solid #fee2e2', borderRadius: 8, padding: '10px 14px', marginBottom: 20, textAlign: 'left', color: '#b91c1c', fontSize: 12, fontFamily: 'monospace', wordBreak: 'break-word' }}>
            {errorMessage}
          </div>
        )}
        <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
          <button
            onClick={() => window.location.reload()}
            style={{ background: '#f1f5f9', color: '#334155', border: '1px solid #cbd5e1', borderRadius: 8, padding: '10px 18px', fontWeight: 600, cursor: 'pointer' }}
          >
            Reload Page
          </button>
          <button
            onClick={() => window.location.href = '/crm/dashboard'}
            style={{ background: '#1f6bff', color: '#fff', border: 'none', borderRadius: 8, padding: '10px 20px', fontWeight: 600, cursor: 'pointer' }}
          >
            Return to Dashboard
          </button>
        </div>
      </div>
    </div>
  );
}

const LoginPage = lazy(() => import('../features/auth/LoginPage'));

function RootRedirect() {
  const currentUser = useAppStore((s) => s.currentUser);
  if (currentUser?.isSuperuser) {
    return <Navigate to="/superadmin/dashboard" replace />;
  }
  return <Navigate to="/crm/dashboard" replace />;
}

/**
 * `/crm` — the CRM breadcrumb root (BUG-017). Lands on the CRM Dashboard, or
 * the first CRM screen this user may open, instead of a hard-coded page.
 */
const CRM_HOME_CANDIDATES = [
  '/crm/dashboard',
  '/crm/leads',
  '/crm/deals',
  '/crm/tasks',
  '/crm/contracts',
  '/crm/reports',
  '/parties',
  '/products',
  '/staff',
];
function CrmHomeRedirect() {
  const currentUser = useAppStore((s) => s.currentUser);
  const permissions = useAppStore((s) => s.permissions) || [];
  const planFeatures = useAppStore((s) => s.planFeatures);
  const target =
    CRM_HOME_CANDIDATES.find((path) =>
      canOpenPath(path, permissions, currentUser, planFeatures)
    ) || '/staff';
  return <Navigate to={target} replace />;
}

function CustomerGuardedDashboard() {
  return <CrmHomeRedirect />;
}

function NotFoundPage() {
  return (
    <div style={{ minHeight: '60vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
      <div style={{ background: 'var(--card, #fff)', borderRadius: 12, padding: 32, maxWidth: 480, width: '100%', border: '1px solid var(--border, #e2e8f0)', textAlign: 'center' }}>
        <div style={{ fontSize: 48, fontWeight: 800, color: 'var(--primary, #1f6bff)', lineHeight: 1.1, marginBottom: 8 }}>404</div>
        <h1 style={{ fontSize: 20, fontWeight: 700, color: 'var(--text, #0f172a)', marginBottom: 8 }}>Page Not Found</h1>
        <p style={{ fontSize: 13, color: 'var(--muted, #64748b)', marginBottom: 20 }}>
          The page you are looking for does not exist or may have been moved.
        </p>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => window.history.back()}
            style={{ background: 'var(--soft, #f1f5f9)', color: 'var(--text, #334155)', border: '1px solid var(--border, #cbd5e1)', borderRadius: 8, padding: '9px 18px', fontWeight: 600, fontSize: 13, cursor: 'pointer' }}
          >
            Go Back
          </button>
          <a
            href="/crm/dashboard"
            style={{ background: 'var(--primary, #1f6bff)', color: '#fff', borderRadius: 8, padding: '9px 18px', fontWeight: 600, fontSize: 13, textDecoration: 'none' }}
          >
            Return to Dashboard
          </a>
        </div>
      </div>
    </div>
  );
}

const router = createBrowserRouter([
  // ── Authentication ────────────────────────────────────────
  {
    path: '/login',
    element: <PublicPage component={LoginPage} />,
    errorElement: <RootErrorBoundary />,
  },
  {
    path: '/forgot-password',
    element: <Navigate to="/login?action=forgot-password" replace />,
  },
  {
    path: '/reset-password',
    element: <Navigate to="/login?action=reset-password" replace />,
  },
  // ── Protected Application Shell (Guarded by RequireAuth) ─
  {
    element: <RequireAuth />,
    errorElement: <RootErrorBoundary />,
    children: [
      {
        path: '/',
        element: <MainLayout />,
        children: [
          // Root redirect
          { index: true, element: <RootRedirect /> },
          { path: 'notifications', element: <Page component={NotificationsPage} /> },

      // ── CRM ───────────────────────────────────────────────
      { path: 'crm', element: <CrmHomeRedirect /> },
      { path: 'crm/dashboard', element: <Page component={CRMDashboard} /> },
      { path: 'crm/leads', element: <Page component={LeadsPage} /> },
      { path: 'crm/leads/:id', element: <Page component={LeadDetailPage} /> },
      { path: 'crm/leads/forms', element: <Page component={LeadFormsPage} /> },
      { path: 'crm/leads/tasks-master', element: <Page component={MasterTasksPage} /> },
      { path: 'crm/leads/stage-tasks', element: <Page component={StageTasksPage} /> },
      { path: 'crm/leads/form-builder', element: <Page component={LeadFormBuilderPage} /> },
      { path: 'crm/leads/create-form', element: <Page component={DynamicLeadFormPage} /> },
      { path: 'crm/tasks', element: <Page component={TasksPage} /> },
      { path: 'crm/calendar', element: <Page component={CalendarPage} /> },
      { path: 'crm/tasks/allocation', element: <Page component={TaskAllocationPage} /> },
      { path: 'crm/tasks/allocation/:id', element: <Page component={TaskAllocationDetailPage} /> },
      { path: 'crm/tasks/calling-pools', element: <Page component={CallingPoolsPage} /> },
      { path: 'crm/tasks/calling-report', element: <Page component={CallingReportPage} /> },
      { path: 'crm/stage-tasks', element: <Page component={StageTasksPage} /> },
      { path: 'crm/contracts', element: <Page component={ContractsPage} /> },
      { path: 'crm/contracts/:id', element: <Page component={ContractDetailPage} /> },
      { path: 'crm/projects/:id', element: <Page component={ProjectDetailPage} /> },
      { path: 'crm/deals', element: <Page component={DealsPage} /> },
      { path: 'crm/user-allocation', element: <Page component={UserAllocationPage} /> },
      { path: 'crm/system-setup', element: <Navigate to="/crm/leads/stage-tasks?tab=stages" replace /> },
      { path: 'crm/reports', element: <Page component={CRMReportsPage} /> },
      { path: 'crm/integrations', element: <Page component={TenantIntegrationsPage} /> },
      { path: 'crm/chat', element: <Page component={LiveChatPage} /> },
      { path: 'crm/greetings', element: <Page component={GreetingTemplatesPage} /> },

      // ── Parties & Product Inventory ───────────────────────
      { path: 'parties', element: <Page component={PartiesPage} /> },
      { path: 'products', element: <Page component={ProductsPage} /> },

      // ── Staff Details & HRMS ──────────────────────────────
      { path: 'staff', element: <Page component={UsersPage} /> },
      { path: 'hrms', element: <Navigate to="/hrms/attendance/daily" replace /> },
      { path: 'hrms/dashboard', element: <Navigate to="/hrms/attendance/daily" replace /> },
      { path: 'hrms/attendance', element: <Navigate to="/hrms/attendance/daily" replace /> },
      { path: 'hrms/attendance/daily', element: <Page component={DailyAttendancePage} /> },
      { path: 'hrms/attendance/report', element: <Page component={AttendanceReportPage} /> },
      { path: 'hrms/leave', element: <Page component={LeavePage} /> },

      // ── Administration & Settings ─────────────────────────
      { path: 'administration', element: <Navigate to="/administration/users" replace /> },
      { path: 'administration/users', element: <Page component={UsersPage} /> },
      { path: 'administration/roles', element: <Page component={RolesPage} /> },
      { path: 'administration/departments', element: <Page component={DepartmentsPage} /> },
      { path: 'organization/departments', element: <Navigate to="/administration/departments" replace /> },
      { path: 'administration/clients', element: <Navigate to="/administration/users" replace /> },
      { path: 'administration/client', element: <Navigate to="/administration/users" replace /> },
      { path: 'administration/custom-fields', element: <Page component={CustomFieldsPage} /> },
      { path: 'administration/settings', element: <Page component={SettingsPage} /> },
      { path: 'administration/support-tickets', element: <Page component={SupportTicketsPage} /> },
      { path: 'support/tickets', element: <Navigate to="/administration/support-tickets" replace /> },
      { path: 'settings/webhooks', element: <Page component={WebhooksPage} /> },
      { path: 'administration/webhooks', element: <Navigate to="/settings/webhooks" replace /> },

      // ── Catch-all ─────────────────────────────────────────
      { path: '*', element: <NotFoundPage /> },
    ],
  },
      // ── SuperAdmin Portal Shell ─────────────────────────────
      {
        path: '/superadmin',
        element: (
          <Suspense fallback={<PageLoadingSkeleton />}>
            <SuperAdminLayout />
          </Suspense>
        ),
        children: [
          { index: true, element: <Navigate to="/superadmin/dashboard" replace /> },
          { path: 'dashboard', element: <Page component={SuperAdminDashboardPage} /> },
          { path: 'tenants', element: <Page component={SuperAdminTenantsPage} /> },
          { path: 'plans', element: <Page component={SuperAdminPlansPage} /> },
          { path: 'subscription-history', element: <Page component={SuperAdminSubscriptionHistoryPage} /> },
          { path: 'pricing-catalogue', element: <Page component={SuperAdminPricingCataloguePage} /> },
          { path: 'integrations', element: <Page component={SuperAdminIntegrationsPage} /> },
          { path: 'access-control', element: <Page component={SuperAdminAccessControlPage} /> },
          { path: 'users', element: <Page component={SuperAdminUsersPage} /> },
          { path: 'leads', element: <Page component={SuperAdminLeadsPage} /> },
        ],
      },
    ],
  },
]);

export default function AppRouter() {
  return <RouterProvider router={router} />;
}
