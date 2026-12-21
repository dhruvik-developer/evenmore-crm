// ── Universal Currency & Live Market Exchange Utilities for Evenmore ERP ─────

import { api, getAuthToken } from '../services/api';

export const DEFAULT_RATES = {
  USD: 1.0,
  EUR: 0.92,
  GBP: 0.79,
  INR: 83.5,
  CAD: 1.36,
  AUD: 1.52,
  JPY: 154.2,
  AED: 3.6725
};

export const CURRENCY_CONFIGS = {
  USD: { symbol: '$', rate: 1.0, label: 'USD ($) - United States Dollar', locale: 'en-US', code: 'USD' },
  EUR: { symbol: '€', rate: 0.92, label: 'EUR (€) - Euro', locale: 'de-DE', code: 'EUR' },
  GBP: { symbol: '£', rate: 0.79, label: 'GBP (£) - British Pound', locale: 'en-GB', code: 'GBP' },
  INR: { symbol: '₹', rate: 83.5, label: 'INR (₹) - Indian Rupee', locale: 'en-IN', code: 'INR' },
  CAD: { symbol: 'CA$', rate: 1.36, label: 'CAD ($) - Canadian Dollar', locale: 'en-CA', code: 'CAD' },
  AUD: { symbol: 'AU$', rate: 1.52, label: 'AUD ($) - Australian Dollar', locale: 'en-AU', code: 'AUD' },
  JPY: { symbol: '¥', rate: 154.2, label: 'JPY (¥) - Japanese Yen', locale: 'ja-JP', code: 'JPY' },
  AED: { symbol: 'AED', rate: 3.6725, label: 'AED (د.إ) - UAE Dirham', locale: 'en-AE', code: 'AED' }
};

const LIVE_RATES_STORAGE_KEY = 'evenmore_live_rates';
const LIVE_RATES_TTL_MS = 15 * 60 * 1000;
let liveRatesCache = null;
let liveRatesFetchedAt = 0;
let inFlightRatesPromise = null;

function applyLiveRates(rates) {
  const merged = { ...DEFAULT_RATES };
  if (rates && typeof rates === 'object') {
    for (const code of Object.keys(CURRENCY_CONFIGS)) {
      const value = Number(rates[code]);
      if (Number.isFinite(value) && value > 0) {
        CURRENCY_CONFIGS[code].rate = value;
        merged[code] = value;
      }
    }
  }
  return merged;
}

function currentConfiguredRates() {
  const rates = {};
  for (const code of Object.keys(CURRENCY_CONFIGS)) {
    rates[code] = CURRENCY_CONFIGS[code].rate;
  }
  return rates;
}

/**
 * Fetch live USD-quoted exchange rates from the backend (`/settings/exchange-rates/`).
 * Falls back to cached/default rates when unauthenticated or if the provider is unreachable.
 */
export async function fetchLiveExchangeRates({ force = false } = {}) {
  const now = Date.now();
  if (!force && liveRatesCache && now - liveRatesFetchedAt < LIVE_RATES_TTL_MS) {
    return liveRatesCache;
  }
  if (!getAuthToken()) {
    return currentConfiguredRates();
  }
  if (!force && inFlightRatesPromise) {
    return inFlightRatesPromise;
  }

  const run = (async () => {
    try {
      const data = await api.get('/settings/exchange-rates/');
      const rates = data?.rates;
      if (rates && typeof rates === 'object' && Object.keys(rates).length > 0 && !data.stale) {
        const merged = applyLiveRates(rates);
        liveRatesCache = merged;
        liveRatesFetchedAt = Date.now();
        try {
          localStorage.setItem(LIVE_RATES_STORAGE_KEY, JSON.stringify(merged));
        } catch (e) {}
        return merged;
      }
    } catch (e) {
      // Fall back to cached or baseline rates when offline/unavailable.
    }
    return currentConfiguredRates();
  })();

  inFlightRatesPromise = run;
  try {
    return await run;
  } finally {
    if (inFlightRatesPromise === run) {
      inFlightRatesPromise = null;
    }
  }
}

// Load cached live rates on bootstrap
try {
  const cached = localStorage.getItem(LIVE_RATES_STORAGE_KEY);
  if (cached) {
    applyLiveRates(JSON.parse(cached));
  }
} catch (e) {}

// ── Base currency ────────────────────────────────────────────────────────────
//
// The rate tables below are quoted against USD, which was right while every
// amount came from USD-denominated mock data. Amounts now come from the API,
// and api.md §1.6 is explicit that money arrives as a plain number already in
// the tenant's own currency — so converting it against USD would multiply every
// figure on screen by the USD→INR rate. `baseCurrency` is that tenant currency;
// conversions are `target / base`, which makes the common case (display the
// tenant's own currency) exactly 1.
let baseCurrency = 'INR';

/**
 * The display-currency string the app stores (`'INR (₹)'`, `'USD ($)'` ...)
 * for a tenant currency code.
 */
export function currencyDisplayLabel(code) {
  const key = String(code || '').toUpperCase().slice(0, 3);
  const config = CURRENCY_CONFIGS[key] || CURRENCY_CONFIGS.INR;
  return `${config.code} (${config.symbol})`;
}

/** Set from `companyProfile.currency` once the profile loads. */
export function setBaseCurrency(code) {
  const key = String(code || '').toUpperCase().slice(0, 3);
  if (CURRENCY_CONFIGS[key]) baseCurrency = key;
}

export function getBaseCurrency() {
  return baseCurrency;
}

// First paint, before the profile request returns: the tenant currency the
// last profile load stored (ERPContext keeps `evenmore_currency` in sync).
try {
  const stored = localStorage.getItem('evenmore_currency');
  if (stored) setBaseCurrency(stored);
} catch (e) {}

// ── Tenant-currency formatting ──────────────────────────────────────────────
//
// CRM amounts are stored in the tenant's own currency, so these format without
// converting. They read the base currency at call time, which lets
// module-level helpers (outside React) follow the signed-in tenant.

/** `{ symbol, locale, code }` of the signed-in tenant's currency. */
export function tenantCurrency() {
  return CURRENCY_CONFIGS[baseCurrency] || CURRENCY_CONFIGS.INR;
}

/** The tenant currency symbol: '₹', '$', '€' ... */
export function tenantCurrencySymbol() {
  return tenantCurrency().symbol;
}

/**
 * `₹ 1,23,456` / `$ 123,456.5` -- an amount in the tenant currency.
 * Options: `maxDecimals` (2), `minDecimals` (0), `space` between symbol and
 * number (true; always on for letter symbols like 'AED').
 */
export function formatTenantAmount(value, { maxDecimals = 2, minDecimals = 0, space = true } = {}) {
  const config = tenantCurrency();
  const num = Number(value) || 0;
  const formatted = Math.abs(num).toLocaleString(config.locale, {
    minimumFractionDigits: Math.min(minDecimals, maxDecimals),
    maximumFractionDigits: maxDecimals,
  });
  const gap = space || /[A-Za-z]$/.test(config.symbol) ? ' ' : '';
  return `${num < 0 ? '-' : ''}${config.symbol}${gap}${formatted}`;
}

/**
 * Short amounts for cards and chart labels: Cr / L for INR (Indian
 * grouping), B / M / K for every other currency.
 * Options: `space` between symbol and number (true), `lakhLabel` ('L' -> 2
 * decimals, e.g. 'Lakh' -> 1), `thousands` (also shorten >= 1,000 to 'k'),
 * `fullDecimals` (decimals for amounts printed in full, 0).
 */
export function formatTenantCompact(value, { space = true, lakhLabel = 'L', thousands = false, fullDecimals = 0 } = {}) {
  const config = tenantCurrency();
  const n = Number(value) || 0;
  const abs = Math.abs(n);
  const gap = space || /[A-Za-z]$/.test(config.symbol) ? ' ' : '';
  const sym = `${n < 0 ? '-' : ''}${config.symbol}${gap}`;
  if (config.code === 'INR') {
    if (abs >= 1e7) return `${sym}${(abs / 1e7).toFixed(2)} Cr`;
    if (abs >= 1e5) return `${sym}${(abs / 1e5).toFixed(lakhLabel === 'L' ? 2 : 1)} ${lakhLabel}`;
  } else {
    if (abs >= 1e9) return `${sym}${(abs / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${sym}${(abs / 1e6).toFixed(2)}M`;
    if (abs >= 1e5) return `${sym}${(abs / 1e3).toFixed(1)}K`;
  }
  if (thousands && abs >= 1e3) return `${sym}${(abs / 1e3).toFixed(1)}k`;
  return `${sym}${abs.toLocaleString(config.locale, { minimumFractionDigits: fullDecimals, maximumFractionDigits: fullDecimals })}`;
}

/** The rate for `code`, preferring a freshly fetched table. */
function rateFor(code, customRates) {
  return (customRates && customRates[code]) || CURRENCY_CONFIGS[code]?.rate || 1;
}

export function getCurrencyConfig(currencyStr = 'INR (₹)', customRates = null) {
  const str = String(currencyStr || baseCurrency).toUpperCase();
  let config = CURRENCY_CONFIGS.USD;

  if (str.includes('INR') || str.includes('₹') || str.includes('RUPEE')) {
    config = { ...CURRENCY_CONFIGS.INR };
    if (customRates?.INR) config.rate = customRates.INR;
  } else if (str.includes('EUR') || str.includes('€') || str.includes('EURO')) {
    config = { ...CURRENCY_CONFIGS.EUR };
    if (customRates?.EUR) config.rate = customRates.EUR;
  } else if (str.includes('GBP') || str.includes('£') || str.includes('POUND')) {
    config = { ...CURRENCY_CONFIGS.GBP };
    if (customRates?.GBP) config.rate = customRates.GBP;
  } else if (str.includes('CAD')) {
    config = { ...CURRENCY_CONFIGS.CAD };
    if (customRates?.CAD) config.rate = customRates.CAD;
  } else if (str.includes('AED') || str.includes('DIRHAM')) {
    config = { ...CURRENCY_CONFIGS.AED };
    if (customRates?.AED) config.rate = customRates.AED;
  }

  // Re-base: the stored amount is in `baseCurrency`, not USD.
  return { ...config, rate: config.rate / rateFor(baseCurrency, customRates) };
}

export function getCurrencySymbol(currencyStr = 'INR (₹)') {
  return getCurrencyConfig(currencyStr).symbol;
}

export function formatCurrency(amount, currencyStr = 'INR (₹)', options = {}) {
  const num = typeof amount === 'number' ? amount : parseFloat(amount) || 0;
  const config = getCurrencyConfig(currencyStr, options.customRates);
  const converted = num * config.rate;
  
  const minDecimals = options.minDecimals !== undefined ? options.minDecimals : (options.noDecimals ? 0 : 2);
  const maxDecimals = options.maxDecimals !== undefined ? options.maxDecimals : (options.noDecimals ? 0 : 2);
  
  const isNegative = converted < 0;
  const absVal = Math.abs(converted);

  const formattedNumber = absVal.toLocaleString(config.locale, {
    minimumFractionDigits: minDecimals,
    maximumFractionDigits: maxDecimals
  });

  if (options.symbolSuffix) {
    return `${isNegative ? '-' : ''}${formattedNumber} ${config.symbol}`;
  }

  const gap = /[A-Za-z]$/.test(config.symbol) ? ' ' : '';
  return `${isNegative ? '-' : ''}${config.symbol}${gap}${formattedNumber}`;
}

// ── Explicit currency conversion (independent of the tenant base currency) ──
//
// Super Admin plan prices are stored with their own currency code (plans are
// INR-denominated by default), so these helpers convert between two explicit
// codes instead of re-basing against the tenant's currency.

/** Normalise 'USD', 'usd', 'USD ($)', '$' ... to a known 3-letter code (default INR). */
export function normalizeCurrencyCode(code, fallback = 'INR') {
  const str = String(code || '').trim().toUpperCase();
  if (!str) return fallback;
  if (CURRENCY_CONFIGS[str.slice(0, 3)]) return str.slice(0, 3);
  if (str.includes('₹') || str.includes('RUPEE')) return 'INR';
  if (str.includes('€')) return 'EUR';
  if (str.includes('£')) return 'GBP';
  if (str.includes('$')) return 'USD';
  return fallback;
}

/** Convert `amount` from one currency to another using the (USD-quoted) rate table. */
export function convertCurrencyAmount(amount, fromCode = 'INR', toCode = 'INR', customRates = null) {
  const num = typeof amount === 'number' ? amount : parseFloat(amount);
  if (!Number.isFinite(num)) return 0;
  const from = normalizeCurrencyCode(fromCode);
  const to = normalizeCurrencyCode(toCode);
  if (from === to) return num;
  return (num / rateFor(from, customRates)) * rateFor(to, customRates);
}

/** Round a converted amount sensibly for its currency (whole rupees/yen, cents otherwise). */
export function roundCurrencyAmount(amount, code = 'INR') {
  const num = Number(amount) || 0;
  const key = normalizeCurrencyCode(code);
  if (key === 'INR' || key === 'JPY') return Math.round(num);
  return Math.round(num * 100) / 100;
}

/**
 * Format an amount that is ALREADY in `code` (no conversion) with that
 * currency's symbol and locale, e.g. formatMoney(999, 'INR') -> '₹999',
 * formatMoney(11.96, 'USD') -> '$11.96', formatMoney(44, 'AED') -> 'AED 44'.
 */
export function formatMoney(amount, code = 'INR', options = {}) {
  const key = normalizeCurrencyCode(code);
  const config = CURRENCY_CONFIGS[key] || CURRENCY_CONFIGS.INR;
  const num = Number(amount) || 0;
  const wholeUnits = key === 'INR' || key === 'JPY';
  const maxDecimals = options.maxDecimals ?? (wholeUnits ? 0 : 2);
  const minDecimals = options.minDecimals ?? 0;
  const formatted = Math.abs(num).toLocaleString(config.locale, {
    minimumFractionDigits: Math.min(minDecimals, maxDecimals),
    maximumFractionDigits: maxDecimals,
  });
  const gap = /[A-Za-z]$/.test(config.symbol) ? ' ' : '';
  return `${num < 0 ? '-' : ''}${config.symbol}${gap}${formatted}`;
}

/** The display symbol for a currency code: '₹', '$', '€', '£', 'AED' ... */
export function currencySymbolFor(code = 'INR') {
  return (CURRENCY_CONFIGS[normalizeCurrencyCode(code)] || CURRENCY_CONFIGS.INR).symbol;
}

/** A short label such as '₹ INR', '$ USD' or 'AED' for form labels. */
export function currencyLabelFor(code = 'INR') {
  const key = normalizeCurrencyCode(code);
  const symbol = currencySymbolFor(key);
  return symbol === key ? key : `${symbol} ${key}`;
}

/** Convert an amount from `fromCode` into `toCode` and format it there. */
export function formatConvertedMoney(amount, fromCode = 'INR', toCode = 'INR', options = {}) {
  const converted = convertCurrencyAmount(amount, fromCode, toCode, options.customRates);
  return formatMoney(converted, toCode, options);
}
