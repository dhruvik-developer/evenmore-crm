export const LEAD_ORIGIN_OPTIONS = [
  { value: 'manual_form', label: 'Manual Form' },
  { value: 'meta_ads', label: 'Meta Ads' },
  { value: 'other', label: 'Other' },
];

export function getLeadOrigin(lead) {
  const rawOrigin = String(lead?.leadOrigin || '').trim().toLowerCase();
  const provider = String(lead?.sourceProvider || '').trim().toLowerCase();

  const key = rawOrigin || (provider === 'meta' ? 'meta_ads' : provider ? 'other' : 'manual_form');

  if (key === 'meta_ads') {
    return {
      key: 'meta_ads',
      label: lead?.leadOriginLabel || 'Meta Ads',
      badgeClass: 'bg-blue-50 text-blue-700 border border-blue-200',
    };
  }

  if (key === 'other') {
    const fallbackLabel = provider
      ? provider.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
      : 'Other';
    return {
      key: 'other',
      label: lead?.leadOriginLabel || fallbackLabel,
      badgeClass: 'bg-amber-50 text-amber-700 border border-amber-200',
    };
  }

  return {
    key: 'manual_form',
    label: lead?.leadOriginLabel || 'Manual Form',
    badgeClass: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
  };
}
