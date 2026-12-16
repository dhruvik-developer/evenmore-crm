/**
 * Party master checks that mirror the server (apps/masters/party_validators.py,
 * BUG-086): a GSTIN must carry a real state code and a valid check digit, and a
 * phone without a `+` country code must be a 10-digit Indian number ('+91' is
 * the only accepted way to write the Indian country code).
 */
import { validateGSTIN, validatePhone } from './validators';

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const isGstStateCode = (code) => {
  const n = Number(code);
  return /^\d{2}$/.test(code) && ((n >= 1 && n <= 38) || n === 97 || n === 99);
};

/** The 15th GSTIN character for the first 14 (GSTN mod-36 checksum). */
export const gstinCheckDigit = (first14) => {
  let total = 0;
  for (let i = 0; i < first14.length; i += 1) {
    const value = GSTIN_CHARS.indexOf(first14[i]) * (i % 2 ? 2 : 1);
    total += Math.floor(value / 36) + (value % 36);
  }
  return GSTIN_CHARS[(36 - (total % 36)) % 36];
};

export const validatePartyGSTIN = (gstin) => {
  const base = validateGSTIN(gstin);
  if (!base.isValid) return base;
  const clean = String(gstin).trim().toUpperCase();
  if (!isGstStateCode(clean.slice(0, 2))) {
    return { isValid: false, message: `'${clean.slice(0, 2)}' is not a valid GST state code (first two digits of the GSTIN)` };
  }
  if (gstinCheckDigit(clean.slice(0, 14)) !== clean[14]) {
    return { isValid: false, message: "This GSTIN's check digit does not match — please re-check the number" };
  }
  return { isValid: true, cleanValue: clean };
};

const INDIAN_PHONE_MSG = "Enter a valid 10-digit Indian phone number (optionally with +91), or an international number starting with '+' and its country code";

export const validatePartyPhone = (phone, required = false) => {
  const base = validatePhone(phone, required);
  if (!base.isValid || !base.cleanValue) return base;
  const raw = base.cleanValue;
  const digits = raw.replace(/\D/g, '');
  let national = digits;
  if (raw.startsWith('+')) {
    if (!digits.startsWith('91')) return base; // international, already E.164-checked
    national = digits.slice(2);
  }
  // '91' is only a country code when written as '+91'; 91XXXXXXXXXX / 0XXXXXXXXXX are rejected.
  if (national.length !== 10 || /^[01]/.test(national) || /^(\d)\1{9}$/.test(national)) {
    return { isValid: false, message: INDIAN_PHONE_MSG };
  }
  return base;
};
