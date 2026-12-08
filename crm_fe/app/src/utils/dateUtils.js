// ── Evenmore ERP Universal Date Formatter ──────────────────────────────
export function formatDateDDMMYYYY(input) {
  if (!input) return '';
  
  if (input === 'Today' || input === 'today') {
    return getCurrentDateFormatted();
  }

  // Relative expressions like 'In 10 days', '30 Days from now', '2 months ago'
  if (/^(In\s+)?\d+\s*(day|month|week|year)s?\s*(from now|ago)?$/i.test(input)) {
    const iso = toISODate(input);
    return iso ? toDisplayDate(iso) : String(input);
  }

  // If already in DD-MM-YYYY format (e.g. 10-09-2026)
  if (/^\d{2}-\d{2}-\d{4}$/.test(input)) {
    return input;
  }

  // If in YYYY-MM-DD format (e.g. 2026-09-10)
  if (/^\d{4}-\d{2}-\d{2}$/.test(input)) {
    const [y, m, d] = input.split('-');
    return `${d}-${m}-${y}`;
  }

  // If string contains natural format like "Sep 10, 2026", "Oct 18, 2026"
  const parsed = new Date(input);
  if (!isNaN(parsed.getTime())) {
    const day = String(parsed.getDate()).padStart(2, '0');
    const month = String(parsed.getMonth() + 1).padStart(2, '0');
    const year = parsed.getFullYear();
    return `${day}-${month}-${year}`;
  }

  return String(input);
}

export function getCurrentDateFormatted() {
  const d = new Date();
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  return `${day}-${month}-${year}`;
}

// ── ISO (YYYY-MM-DD) date helpers for sorting, aging & overdue logic ────

/** Convert today to ISO YYYY-MM-DD (for <input type="date"> values). */
export function getCurrentISODate() {
  const d = new Date();
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  return `${year}-${month}-${day}`;
}

/** Return ISO date offset by `days` from `isoInput` (default today). */
export function addDaysISO(isoInput, days) {
  const base = toISODate(isoInput) || getCurrentISODate();
  const d = new Date(`${base}T00:00:00`);
  d.setDate(d.getDate() + days);
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  return `${year}-${month}-${day}`;
}

/**
 * Normalize any known date representation into ISO YYYY-MM-DD.
 * Handles: 'Today', ISO, DD-MM-YYYY, 'DD months ago', 'N Days from now',
 * natural strings like 'Sep 10, 2026' and Date objects.
 * Returns '' when unparseable.
 */
export function toISODate(input) {
  if (!input) return '';
  if (input instanceof Date && !isNaN(input.getTime())) {
    const day = String(input.getDate()).padStart(2, '0');
    const month = String(input.getMonth() + 1).padStart(2, '0');
    return `${input.getFullYear()}-${month}-${day}`;
  }
  const str = String(input).trim();
  if (!str) return '';
  if (str === 'Today' || str === 'today' || str === 'Today\'s date') return getCurrentISODate();

  // Already ISO
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;

  // DD-MM-YYYY (and DD/MM/YYYY)
  const ddmmyyyy = str.match(/^(\d{2})[\/\-.](\d{2})[\/\-.](\d{4})$/);
  if (ddmmyyyy) {
    const [, d, m, y] = ddmmyyyy;
    return `${y}-${m}-${d}`;
  }

  // Relative expressions: 'In 10 days', '30 Days from now', 'In 30 days', '10 days ago', '2 months ago'
  const rel = str.match(/^(?:In\s+)?(\d+)\s*(day|month|week|year)s?\s*(?:from now)?$/i) ||
              str.match(/^(\d+)\s*(day|month|week|year)s?\s*ago$/i);
  if (rel) {
    const [, num, unit, suffix] = rel;
    const n = parseInt(num, 10);
    const now = new Date();
    if (suffix === 'ago') now.setDate(now.getDate() - n);
    else if (unit.toLowerCase() === 'month') now.setMonth(now.getMonth() + n);
    else if (unit.toLowerCase() === 'year') now.setFullYear(now.getFullYear() + n);
    else if (unit.toLowerCase() === 'week') now.setDate(now.getDate() + (n * 7));
    else now.setDate(now.getDate() + n);
    const day = String(now.getDate()).padStart(2, '0');
    const month = String(now.getMonth() + 1).padStart(2, '0');
    return `${now.getFullYear()}-${month}-${day}`;
  }

  // DD/MM/YYYY with a time ('05/12/2026, 10:00 am'): day-first, never MM/DD.
  if (/^\d{1,2}[/.-]\d{1,2}[/.-]\d{4}[,\sT]/.test(str)) {
    const dmy = parseDateTime(str);
    return dmy ? toISODate(dmy) : '';
  }

  // Natural format: 'Sep 10, 2026', 'Oct 24, 2026'
  const parsed = new Date(str);
  if (!isNaN(parsed.getTime())) {
    const day = String(parsed.getDate()).padStart(2, '0');
    const month = String(parsed.getMonth() + 1).padStart(2, '0');
    return `${parsed.getFullYear()}-${month}-${day}`;
  }
  return '';
}

/** Convert an ISO (or any) date into DD-MM-YYYY for display. */
export function toDisplayDate(input) {
  const iso = toISODate(input);
  if (!iso) return String(input || '');
  const [y, m, d] = iso.split('-');
  return `${d}-${m}-${y}`;
}

/** Whole days between two dates (b - a). Uses ISO strings; safe for aging buckets. */
export function daysBetween(a, b) {
  const aIso = toISODate(a);
  const bIso = toISODate(b);
  if (!aIso || !bIso) return null;
  const msA = new Date(`${aIso}T00:00:00`).getTime();
  const msB = new Date(`${bIso}T00:00:00`).getTime();
  return Math.round((msB - msA) / 86400000);
}

// ── Shared display formatters (BUG-088 / BUG-090) ─────────────────────
// The app shows dates as DD-MM-YYYY (formatDateDDMMYYYY above, used across
// Sales, Purchase and Accounts). These two are the one place screens turn an
// API value -- a date, or a timestamp such as
// "2026-11-03T10:40:11.119087+05:30" -- into text: never a raw ISO string,
// never "Invalid Date".

/**
 * Parse a date or timestamp into a Date, or null. Trims sub-millisecond
 * digits first (the API sends microseconds, which some browsers refuse).
 */
export function parseDateTime(input) {
  if (input == null || input === '') return null;
  if (input instanceof Date) return isNaN(input.getTime()) ? null : input;
  if (typeof input === 'number') {
    const d = new Date(input);
    return isNaN(d.getTime()) ? null : d;
  }
  const str = String(input).trim();
  if (!str) return null;
  // DD/MM/YYYY[, h:mm [am|pm]] (what the task form stores in `extra.dueAt`).
  // `new Date()` reads it month-first, so 05/12/2026 became 12 May.
  const dmy = str.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[,\sT]+(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]m)?)?$/i);
  if (dmy) {
    const [, dd, mo, yyyy, hh, mi, mer] = dmy;
    let hour = hh == null ? 0 : Number(hh);
    if (mer) {
      const pm = mer.toLowerCase() === 'pm';
      if (pm && hour < 12) hour += 12;
      if (!pm && hour === 12) hour = 0;
    }
    const d = new Date(Number(yyyy), Number(mo) - 1, Number(dd), hour, mi == null ? 0 : Number(mi));
    // Reject overflow such as 31/02 or month 13 rather than rolling over.
    if (d.getDate() !== Number(dd) || d.getMonth() !== Number(mo) - 1) return null;
    return d;
  }
  // A bare date is a calendar day, not midnight UTC.
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    const d = new Date(`${str}T00:00:00`);
    return isNaN(d.getTime()) ? null : d;
  }
  if (!/T|\d:\d/.test(str)) {
    const iso = toISODate(str);
    return iso ? new Date(`${iso}T00:00:00`) : null;
  }
  const d = new Date(str.replace(/(\.\d{3})\d+/, '$1'));
  return isNaN(d.getTime()) ? null : d;
}

/** `DD-MM-YYYY`, or `fallback` when the value is missing or unreadable. */
export function formatDisplayDate(input, fallback = '—') {
  const d = parseDateTime(input);
  if (!d) return fallback;
  return toDisplayDate(d);
}

/** `DD-MM-YYYY, HH:MM` (local time); a bare date prints as the date alone. */
export function formatDisplayDateTime(input, fallback = '—') {
  const d = parseDateTime(input);
  if (!d) return fallback;
  const str = typeof input === 'string' ? input.trim() : '';
  const hasTime = !str || /T|\d:\d/.test(str);
  if (!hasTime) return toDisplayDate(d);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${toDisplayDate(d)}, ${hh}:${mm}`;
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * `DD Mon YYYY, HH:MM` for a timestamp, in IST (the API sends ISO strings with
 * an offset; the old timeline printed them raw). Text that is not a date --
 * "Just now" -- is returned unchanged; a bare date prints without a time.
 */
export function formatActivityTime(input, fallback = '') {
  if (input == null || input === '') return fallback;
  const str = typeof input === 'string' ? input.trim() : '';
  if (str && !/\d/.test(str)) return str;
  const d = parseDateTime(input);
  if (!d) return str || fallback;
  const bare = /^\d{4}-\d{2}-\d{2}$/.test(str);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', day: '2-digit', month: 'numeric', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).reduce((acc, p) => ({ ...acc, [p.type]: p.value }), {});
  const date = `${parts.day} ${MONTHS_SHORT[Number(parts.month) - 1]} ${parts.year}`;
  return bare ? date : `${date}, ${parts.hour}:${parts.minute}`;
}
