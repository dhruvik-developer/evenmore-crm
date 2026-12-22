import { formatCurrency } from './currencyUtils';

export function formatContractMoney(value, currency) {
  const activeCurrency = currency || (typeof localStorage !== 'undefined' && localStorage.getItem('evenmore_currency')) || 'INR (₹)';
  return formatCurrency(Number(value || 0), activeCurrency, { maximumFractionDigits: 2 });
}

export function formatContractDate(value) {
  if (!value) return '—';
  const parsed = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

