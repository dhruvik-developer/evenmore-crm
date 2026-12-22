import React, { useEffect, useMemo, useState } from 'react';
import { useERP } from '../../context/ERPContext';
import { resolveFileUrl } from '../../services/api';

/**
 * Client (tenant) branding.
 *
 * Evenmore is the author of the app and keeps its own brand in the shell;
 * this is the *client's* identity — the company the signed-in user works for —
 * taken from the tenant's Company Profile (Settings → Company Profile):
 * trade name (display name), legal name and logo.
 *
 * The last profile seen is cached in localStorage ('evenmore_company_profile'
 * by ERPContext), so the login page can greet a returning user with their
 * company before they sign in.
 */

const CACHE_KEY = 'evenmore_company_profile';

export function readCachedCompanyProfile() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** Two-letter initials, skipping legal suffixes ("Sweven Fabricators Pvt. Ltd." → "SF"). */
export function companyInitials(name) {
  const words = String(name || '')
    .replace(/[^\p{L}\p{N}\s&]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w && !/^(pvt|private|ltd|limited|llp|inc|co|the|&)$/i.test(w));
  if (!words.length) return '?';
  return (words[0][0] + (words[1]?.[0] || '')).toUpperCase();
}

// Initials badge in the Evenmore brand blue, so a client without a logo still
// sits comfortably next to the Evenmore mark (no clashing random colours).
const BADGE_BACKGROUND = 'linear-gradient(135deg, #2f7bff 0%, #1456d9 100%)';

/** The signed-in tenant's display identity. */
export function useCompanyBrand() {
  const erp = useERP() || {};
  const profile = erp.companyProfile;
  return useMemo(() => {
    const p = profile && (profile.name || profile.legalName) ? profile : readCachedCompanyProfile() || {};
    const name = (p.tradeName || p.name || p.legalName || '').trim();
    const legalName = (p.legalName || '').trim();
    return { name, legalName, logo: p.logo || '', gstin: p.gstin || '' };
  }, [profile]);
}

/** Logo when uploaded, otherwise an initials badge — never a broken image. */
export function CompanyAvatar({ name, logo, size = 32, className = '', rounded = 'rounded-lg' }) {
  const resolvedLogo = useMemo(() => resolveFileUrl(logo || ''), [logo]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [resolvedLogo]);

  const dim = { width: size, height: size };
  if (resolvedLogo && !failed) {
    return (
      <span
        className={`inline-flex items-center justify-center shrink-0 overflow-hidden bg-white ring-1 ring-black/5 ${rounded} ${className}`}
        style={dim}
      >
        <img
          src={resolvedLogo}
          alt=""
          className="block max-w-full max-h-full object-contain"
          onError={() => setFailed(true)}
        />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className={`inline-flex items-center justify-center shrink-0 font-bold text-white select-none ${rounded} ${className}`}
      style={{ ...dim, background: BADGE_BACKGROUND, fontSize: Math.max(11, Math.round(size * 0.4)) }}
    >
      {companyInitials(name)}
    </span>
  );
}

export default CompanyAvatar;
