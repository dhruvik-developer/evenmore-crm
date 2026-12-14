import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { canOpenPath } from '../../utils/navAccess';

/**
 * Breadcrumbs — the trail above a page title, drawn the same way as
 * PageHeader's: blue links, a chevron between, the current page in bold.
 *
 *   <Breadcrumbs items={[{ label: 'HRMS', path: '/hrms/dashboard' }, { label: 'Leave' }]} />
 *
 * "Dashboard" leads the trail. A crumb links only when it has a `path` the
 * user may open; otherwise it is plain text (a module name with no page of its
 * own must not link to a route that does not exist).
 */
export function Breadcrumbs({ items = [] }) {
  const permissions = useAppStore((s) => s.permissions) || [];
  const currentUser = useAppStore((s) => s.currentUser);
  const planFeatures = useAppStore((s) => s.planFeatures);
  const trail = [{ label: 'Dashboard', path: '/crm/dashboard' }, ...items];

  return (
    <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-xs text-muted font-medium overflow-x-auto whitespace-nowrap scrollbar-none pb-2">
      {trail.map((crumb, idx) => {
        const isLast = idx === trail.length - 1;
        const linkable = !isLast && crumb.path && canOpenPath(crumb.path, permissions, currentUser, planFeatures);
        return (
          <React.Fragment key={`${crumb.label}-${idx}`}>
            {idx > 0 && <ChevronRight size={12} className="text-muted shrink-0" aria-hidden="true" />}
            {isLast ? (
              <span className="text-text-secondary font-semibold" aria-current="page">{crumb.label}</span>
            ) : linkable ? (
              <Link to={crumb.path} className="text-primary hover:underline transition-colors">
                {crumb.label}
              </Link>
            ) : (
              <span>{crumb.label}</span>
            )}
          </React.Fragment>
        );
      })}
    </nav>
  );
}

const INVENTORY = { label: 'Inventory', path: '/inventory/items' };
const ORGANIZATION = { label: 'Organization', path: '/organization/org-chart' };
const HRMS = { label: 'HRMS', path: '/hrms/dashboard' };

/**
 * Screens whose own header carries no breadcrumb (BUG-084). The shell draws
 * the trail for them, so each page needs no change of its own.
 */
const ROUTE_TRAILS = {
  '/inventory/stock-position': [INVENTORY, { label: 'Stock Position' }],
  '/inventory/locations': [INVENTORY, { label: 'Locations' }],
  '/inventory/audit': [INVENTORY, { label: 'Month-End Audit' }],
  '/inventory/valuation': [INVENTORY, { label: 'Valuation & Ageing' }],
  '/inventory/raw-materials': [INVENTORY, { label: 'Raw Materials' }],
  '/inventory/parts': [INVENTORY, { label: 'Parts' }],
  '/inventory/in-house-parts': [INVENTORY, { label: 'In-House Parts' }],
  '/inventory/products': [INVENTORY, { label: 'Final Products' }],
  '/inventory/manufacturing': [INVENTORY, { label: 'Manufacturing' }],
  '/inventory/categories': [INVENTORY, { label: 'Categories' }],
  '/inventory/categories/machines': [INVENTORY, { label: 'Categories', path: '/inventory/categories' }, { label: 'Machines' }],
  '/inventory/categories/stock': [INVENTORY, { label: 'Categories', path: '/inventory/categories' }, { label: 'Stock' }],
  '/inventory/transfers': [INVENTORY, { label: 'Transfers' }],
  '/inventory/demo-units': [INVENTORY, { label: 'Demo Units' }],
  '/inventory/rework': [INVENTORY, { label: 'Rework' }],
  '/organization/org-chart': [ORGANIZATION, { label: 'Org Chart' }],
  '/organization/departments': [ORGANIZATION, { label: 'Departments' }],
  '/organization/designations': [ORGANIZATION, { label: 'Designations' }],
  '/organization/locations': [ORGANIZATION, { label: 'Locations' }],
  '/hrms/leave': [HRMS, { label: 'Leave' }],
  '/hrms/payroll': [HRMS, { label: 'Payroll' }],
  '/hrms/attendance/mark': [HRMS, { label: 'Attendance', path: '/hrms/attendance' }, { label: 'Mark Attendance' }],
  '/hrms/hr-admin': [HRMS, { label: 'HR Admin' }],
  '/hrms/assets': [HRMS, { label: 'Assets' }],
  '/hrms/documents': [HRMS, { label: 'Documents' }],
  '/hrms/calendar': [HRMS, { label: 'Calendar' }],
};

/** The trail for the current route, when it is one of ROUTE_TRAILS. */
export function RouteBreadcrumbs() {
  const { pathname } = useLocation();
  const permissions = useAppStore((s) => s.permissions) || [];
  const planFeatures = useAppStore((s) => s.planFeatures);
  const currentUser = useAppStore((s) => s.currentUser);
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (!canOpenPath(clean, permissions, currentUser, planFeatures)) return null;
  const items = ROUTE_TRAILS[clean];
  return items ? <Breadcrumbs items={items} /> : null;
}

export default Breadcrumbs;
