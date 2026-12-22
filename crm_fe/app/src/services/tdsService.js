/**
 * Static TDS constants used by the party wizard (CRM-only build).
 * Server-side /api/v1/tds/* endpoints are not part of this build.
 */
export const CONSTITUTIONS = ['Proprietorship', 'Individual', 'HUF', 'Partnership', 'LLP', 'Company', 'Other'];
export const FIRM_CONSTITUTIONS = ['Proprietorship', 'Partnership', 'LLP', 'Company', 'Other'];
export const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

export const TDS_MODES = [
  { value: 'firm_default', label: 'Firm default (section master)' },
  { value: 'custom', label: 'Custom rate' },
  { value: 'exempt', label: 'Exempt' },
];

export const RATE_BASIS_LABEL = {
  individual_huf: 'Individual / HUF rate',
  other: 'Others rate',
  party_custom: 'Party custom rate',
  override: 'Transaction override',
  no_pan_206aa: 'No PAN (Sec 206AA)',
  sec197: 'Sec 197 certificate',
  locked_snapshot: 'Rate frozen at first post',
  multi_section: 'Several sections (per line)',
};

export const SEVERITY_CLASS = {
  error: 'border-rose-300 bg-rose-50 text-rose-800 dark:bg-rose-500/10 dark:text-rose-300 dark:border-rose-500/30',
  warning: 'border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-500/10 dark:text-amber-300 dark:border-amber-500/30',
  info: 'border-sky-200 bg-sky-50 text-sky-800 dark:bg-sky-500/10 dark:text-sky-300 dark:border-sky-500/30',
};
