import React from 'react';
import { ChevronRight } from 'lucide-react';
import { useLocation, Link } from 'react-router-dom';
import { toTitleCase, safeString } from '../../utils/stringUtils';
import { PageInfoButton } from './PageInfoButton';

// Path segments that are acronyms, and record ids, read badly through
// toTitleCase ("Pms", "Qc Reports", a raw UUID) in the auto breadcrumb.
const CRUMB_ACRONYMS = { pms: 'PMS', crm: 'CRM', hrms: 'HRMS', qc: 'QC', tds: 'TDS', kpi: 'KPI', gst: 'GST' };
const ID_SEGMENT = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
function crumbLabel(part) {
  if (ID_SEGMENT.test(part)) return 'Details';
  return part
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => CRUMB_ACRONYMS[w.toLowerCase()] || toTitleCase(w, w))
    .join(' ');
}
// Routes whose address differs from the menu name, so the trail matches the sidebar.
const PATH_LABELS = {
  '/sales/estimates': 'Quotations',
  '/sales/orders': 'Sales Orders',
  '/sales/proforma': 'Proforma Invoices',
  '/sales/invoices': 'Sales Invoices',
  '/sales/delivery': 'Delivery Challans',
  '/sales/returns': 'Sales Returns',
  '/sales/payments': 'Payment In',
  '/sales/whatsapp-templates': 'WhatsApp Templates',
  '/crm/quotations': 'Quotations',
  '/crm/customers': 'Customers',
};

export function PageHeader({ title, subtitle, breadcrumb, guide, actions }) {
  const location = useLocation();

  const pathname = safeString(location?.pathname, '/');
  const pathParts = pathname.split('/').filter(Boolean);
  const isDashboardOnly =
    pathParts.length === 0 ||
    (pathParts.length === 1 && pathParts[0].toLowerCase() === 'dashboard');

  const dashboardPath = pathname.startsWith('/superadmin') ? '/superadmin/dashboard' : '/crm/dashboard';
  const NON_LINK_PATHS = new Set(['/hrms', '/crm/projects']);

  const defaultBreadcrumbs = isDashboardOnly
    ? [{ label: 'Dashboard', path: dashboardPath, isCurrent: true }]
    : [
        { label: 'Dashboard', path: dashboardPath },
        ...(pathParts[0]?.toLowerCase() === 'dashboard' ? pathParts.slice(1) : pathParts).map((part, index, arr) => {
          const path = `/${pathParts.slice(0, (pathParts[0]?.toLowerCase() === 'dashboard' ? index + 2 : index + 1)).join('/')}`;
          return {
            label: PATH_LABELS[path] || crumbLabel(part),
            path: NON_LINK_PATHS.has(path) ? null : path,
            isCurrent: index === arr.length - 1,
          };
        }),
      ];

  const activeBreadcrumb = breadcrumb || defaultBreadcrumbs;

  return (
    <div className="flex flex-col gap-2 pb-2">
      {/* Breadcrumb Path */}
      {activeBreadcrumb && activeBreadcrumb.length > 0 && (
        <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-xs text-muted font-medium overflow-x-auto lg:overflow-visible whitespace-nowrap lg:whitespace-normal scrollbar-none">
          {activeBreadcrumb.map((bc, idx) => {
            const isLast = idx === activeBreadcrumb.length - 1;
            const label = safeString(bc?.label || bc?.name, 'Section');
            const targetPath = bc?.path || bc?.to || '#';
            return (
              <React.Fragment key={idx}>
                {idx > 0 && <ChevronRight size={12} className="text-muted shrink-0 lg:shrink" aria-hidden="true" />}
                {isLast ? (
                  <span className="text-text-secondary font-semibold" aria-current="page">{label}</span>
                ) : targetPath && targetPath !== '#' ? (
                  <Link
                    to={targetPath}
                    className="text-primary hover:underline transition-colors"
                  >
                    {label}
                  </Link>
                ) : (
                  <span>{label}</span>
                )}
              </React.Fragment>
            );
          })}
        </nav>
      )}

      {/* Main Header Row */}
      {/* Below md the actions wrap under the title, so header buttons are
          never pushed off-screen; from md they sit on the right and wrap
          within their own column if there are many. */}
      <div className="page-header-row flex flex-col md:flex-row md:items-center justify-between gap-3 md:gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2.5 min-w-0">
            <h2 className="text-xl sm:text-2xl font-extrabold text-text tracking-tight break-words min-w-0">{title}</h2>
            <PageInfoButton guide={guide} title={title} />
          </div>
          {subtitle && <p className="text-[13px] text-muted mt-1 max-w-3xl">{subtitle}</p>}
        </div>

        {actions && (
          <div className="page-header-actions flex flex-wrap items-center gap-2 w-full md:w-auto md:max-w-[65%] md:justify-end">
            {actions}
          </div>
        )}
      </div>
    </div>
  );
}

export default PageHeader;

