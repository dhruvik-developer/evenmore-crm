export const ROW_ICON_BTN =
  'p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors inline-flex items-center justify-center';

export const ROW_ICON_BTN_DANGER =
  'p-1.5 rounded-lg text-slate-500 hover:text-red-600 hover:bg-red-50 transition-colors inline-flex items-center justify-center';

export const ROW_ACTION_BTN =
  'px-2.5 py-1 rounded-lg text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 transition-colors inline-flex items-center gap-1';

export function filterTabClass(active) {
  return `px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
    active
      ? 'bg-primary text-white shadow-xs'
      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
  }`;
}
