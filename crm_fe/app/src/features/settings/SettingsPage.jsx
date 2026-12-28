import React, { useEffect, useState, useRef } from 'react';
import { Link } from 'react-router-dom';
import { useERP } from '../../context/ERPContext';
import { Button } from '../../components/ui/Button';
import { Building, ImagePlus, Trash2, Database, Save, Check, RotateCcw, AlertTriangle, MapPin, Phone, Hash, AlertCircle, Headphones, HelpCircle, ChevronRight, CreditCard } from 'lucide-react';
import RenewPlanModal from '../../components/common/RenewPlanModal';
import { validatePhone, validateGSTIN, validatePAN, validateEmail } from '../../utils/validators';
import { api } from '../../services/api';
import { uploadFileToBackend } from '../../services/fileUploadService';
import { CompanyAvatar } from '../../components/common/CompanyBrand';
import { useAppStore } from '../../stores/appStore';
import { canOpenPath } from '../../utils/navAccess';
import { currencyDisplayLabel } from '../../utils/currencyUtils';

/** Fiscal-year spans a company can pick; India's statutory year is April to March. */
const FISCAL_YEAR_OPTIONS = [
  { value: 'Apr - Mar', label: 'April – March (India)' },
  { value: 'Jan - Dec', label: 'January – December' },
  { value: 'Jul - Jun', label: 'July – June' },
  { value: 'Oct - Sep', label: 'October – September' },
];

// GST state / UT codes -- the first two digits of a GSTIN (mirrors apps/core/gst.py).
const GST_STATES = {
    'Jammu and Kashmir': '01', 'Himachal Pradesh': '02', 'Punjab': '03', 'Chandigarh': '04',
    'Uttarakhand': '05', 'Haryana': '06', 'Delhi': '07', 'Rajasthan': '08', 'Uttar Pradesh': '09',
    'Bihar': '10', 'Sikkim': '11', 'Arunachal Pradesh': '12', 'Nagaland': '13', 'Manipur': '14',
    'Mizoram': '15', 'Tripura': '16', 'Meghalaya': '17', 'Assam': '18', 'West Bengal': '19',
    'Jharkhand': '20', 'Odisha': '21', 'Chhattisgarh': '22', 'Madhya Pradesh': '23', 'Gujarat': '24',
    'Dadra and Nagar Haveli and Daman and Diu': '26', 'Maharashtra': '27', 'Karnataka': '29',
    'Goa': '30', 'Lakshadweep': '31', 'Kerala': '32', 'Tamil Nadu': '33', 'Puducherry': '34',
    'Andaman and Nicobar Islands': '35', 'Telangana': '36', 'Andhra Pradesh': '37', 'Ladakh': '38',
};

export const SettingsPage = () => {
    const hasPermissionFn = useAppStore((st) => st.hasPermission);
    const currentUser = useAppStore((st) => st.currentUser);
    const tenantSubscription = useAppStore((st) => st.tenantSubscription);
    const permissions = useAppStore((st) => st.permissions) || [];
    const planFeatures = useAppStore((st) => st.planFeatures);
    const canOpenSupportTickets = canOpenPath('/administration/support-tickets', permissions, currentUser, planFeatures);
    const canSeeTds = ['view_tds', 'manage_tds_settings', 'manage_financial_year'].some((code) => hasPermissionFn?.(code));
    const [settingsTab, setSettingsTab] = useState('general');
    const [showRenewModal, setShowRenewModal] = useState(false);
    const {
        resetBusinessData,
        exportDatabaseSnapshot,
        importDatabaseSnapshot,
        currency: globalCurrency,
        setCurrency: setGlobalCurrency,
        companyProfile,
        setCompanyProfile,
        showToast,
    } = useERP();
    const [saved, setSaved] = useState(false);
    const [companyName, setCompanyName] = useState(companyProfile?.legalName || companyProfile?.name || '');
    // Client branding shown in the app shell (sidebar, topbar, tab title, login).
    const [displayName, setDisplayName] = useState(companyProfile?.tradeName || '');
    const [logoBusy, setLogoBusy] = useState(false);
    const logoInputRef = useRef(null);
    const [gstin, setGstin] = useState(companyProfile?.gstin || '');
    const [pan, setPan] = useState(companyProfile?.pan || '');
    const [address, setAddress] = useState(companyProfile?.address || '');
    const [phone, setPhone] = useState(companyProfile?.phone || '');
    const [companyEmail, setCompanyEmail] = useState(companyProfile?.email || '');
    const [companyState, setCompanyState] = useState(companyProfile?.state || '');
    const [currency, setCurrency] = useState(globalCurrency || 'INR (₹)');
    const [fiscalYear, setFiscalYear] = useState('Apr - Mar');

    // Dynamic IT Helpdesk & Floating Support info configured from System Settings
    const [helpdeskTitle, setHelpdeskTitle] = useState(() => {
        try {
            const stored = JSON.parse(localStorage.getItem('evenmore_it_helpdesk') || '{}');
            return stored.title ?? 'Help & Support';
        } catch (e) {
            return 'Help & Support';
        }
    });
    const [helpdeskEmail, setHelpdeskEmail] = useState(() => {
        try {
            const stored = JSON.parse(localStorage.getItem('evenmore_it_helpdesk') || '{}');
            return stored.email ?? 'support@evenmore.io';
        } catch (e) {
            return 'support@evenmore.io';
        }
    });
    const [helpdeskPhone, setHelpdeskPhone] = useState(() => {
        try {
            const stored = JSON.parse(localStorage.getItem('evenmore_it_helpdesk') || '{}');
            return stored.phone ?? '+91 800 425 9000';
        } catch (e) {
            return '+91 800 425 9000';
        }
    });
    const [helpdeskHours, setHelpdeskHours] = useState(() => {
        try {
            const stored = JSON.parse(localStorage.getItem('evenmore_it_helpdesk') || '{}');
            return stored.hours ?? 'Mon–Sat, 9 AM – 7 PM IST';
        } catch (e) {
            return 'Mon–Sat, 9 AM – 7 PM IST';
        }
    });
    const [helpdeskDescription, setHelpdeskDescription] = useState(() => {
        try {
            const stored = JSON.parse(localStorage.getItem('evenmore_it_helpdesk') || '{}');
            return stored.description ?? 'Support team online';
        } catch (e) {
            return 'Support team online';
        }
    });
    const [helpdeskSlaNote, setHelpdeskSlaNote] = useState(() => {
        try {
            const stored = JSON.parse(localStorage.getItem('evenmore_it_helpdesk') || '{}');
            return stored.slaNote ?? 'Evenmore Cloud SLA';
        } catch (e) {
            return 'Evenmore Cloud SLA';
        }
    });
    const [showConfirmReset, setShowConfirmReset] = useState(false);
    const [resetting, setResetting] = useState(false);
    const [errors, setErrors] = useState({});
    const [submitAttempted, setSubmitAttempted] = useState(false);

    const inputRefs = {
        companyName: useRef(null),
        fiscalYear: useRef(null),
        gstin: useRef(null),
        pan: useRef(null),
        phone: useRef(null),
        email: useRef(null),
        address: useRef(null),
    };

    // The profile arrives from the server after mount; show it once it does.
    useEffect(() => {
        if (companyProfile) {
            setCompanyName(companyProfile.legalName || companyProfile.name || '');
            setDisplayName(companyProfile.tradeName || '');
            const currentGstin = companyProfile.gstin || '';
            setGstin(currentGstin);
            // If pan is missing but gstin exists, derive it
            setPan(companyProfile.pan || (currentGstin.length >= 12 ? currentGstin.substring(2, 12) : ''));
            setAddress(companyProfile.address || '');
            setPhone(companyProfile.phone || '');
            setCompanyEmail(companyProfile.email || '');
            setCompanyState(companyProfile.state || '');
            if (companyProfile.currency) {
                // Keep the tenant's currency; saving settings writes it back.
                setCurrency(currencyDisplayLabel(companyProfile.currency));
            }
        }
    }, [companyProfile]);

    useEffect(() => {
        let cancelled = false;
        api.get('/settings/helpdesk/')
            .then((data) => {
                if (!cancelled && data && typeof data === 'object') {
                    if (data.title !== undefined) setHelpdeskTitle(data.title);
                    if (data.email !== undefined) setHelpdeskEmail(data.email);
                    if (data.phone !== undefined) setHelpdeskPhone(data.phone);
                    if (data.hours !== undefined) setHelpdeskHours(data.hours);
                    if (data.description !== undefined) setHelpdeskDescription(data.description);
                    if (data.slaNote !== undefined) setHelpdeskSlaNote(data.slaNote);
                    try {
                        localStorage.setItem('evenmore_it_helpdesk', JSON.stringify(data));
                    } catch (e) {}
                }
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, []);

    const validateForm = (values) => {
        const errs = {};

        // 1. Company Legal Entity (Mandatory)
        if (!values.companyName || !values.companyName.trim()) {
            errs.companyName = 'Company Legal Entity name is required.';
        } else if (values.companyName.trim().length < 2) {
            errs.companyName = 'Company name must be at least 2 characters.';
        }

        // 2. Fiscal Year (Mandatory)
        if (!values.fiscalYear || !values.fiscalYear.trim()) {
            errs.fiscalYear = 'Choose the fiscal year.';
        }

        // 3. GSTIN (Tax Registration) (Optional, but if entered, must be valid 15-char GSTIN)
        const cleanGstin = values.gstin ? values.gstin.trim().toUpperCase() : '';
        if (cleanGstin) {
            const gstinRes = validateGSTIN(cleanGstin);
            if (!gstinRes.isValid) {
                errs.gstin = gstinRes.message;
            }
        }

        // 3b. State -- decides CGST+SGST vs IGST; required with a GSTIN and
        // must be the state the GSTIN is registered in.
        if (cleanGstin && !values.state) {
            errs.state = 'State is required when a GSTIN is set.';
        } else if (cleanGstin && values.state && GST_STATES[values.state]
            && cleanGstin.substring(0, 2) !== GST_STATES[values.state]) {
            errs.gstin = `This GSTIN is registered in state code ${cleanGstin.substring(0, 2)}, not ${values.state} (${GST_STATES[values.state]}).`;
        }

        // 4. PAN (Optional, but if entered, must be valid 10-char PAN and match GSTIN)
        const cleanPan = values.pan ? values.pan.trim().toUpperCase() : '';
        if (cleanPan) {
            const panRes = validatePAN(cleanPan);
            if (!panRes.isValid) {
                errs.pan = panRes.message;
            } else if (cleanGstin && cleanGstin.length >= 12) {
                const gstinPan = cleanGstin.substring(2, 12);
                if (cleanPan !== gstinPan) {
                    errs.pan = `PAN (${cleanPan}) does not match the PAN embedded in GSTIN (${gstinPan}).`;
                }
            }
        }

        // 5. Business Phone (Optional, but if entered, must be valid)
        const cleanPhone = values.phone ? values.phone.trim() : '';
        if (cleanPhone) {
            const phoneRes = validatePhone(cleanPhone, false);
            if (!phoneRes.isValid) {
                errs.phone = phoneRes.message;
            }
        }

        // 6. Company Email (Optional, used as sender / reply-to for outgoing emails)
        const cleanEmail = values.email ? values.email.trim() : '';
        if (cleanEmail) {
            const emailRes = validateEmail(cleanEmail, false);
            if (!emailRes.isValid) {
                errs.email = emailRes.message;
            }
        }

        return errs;
    };

    const handleGstinChange = (e) => {
        const val = e.target.value.toUpperCase();
        setGstin(val);
        if (errors.gstin) {
            setErrors((prev) => ({ ...prev, gstin: undefined }));
        }
        // Auto-fill PAN from GSTIN if PAN is empty or was previously derived
        if (val.length >= 12) {
            const derivedPan = val.substring(2, 12);
            if (!pan || pan === gstin.substring(2, 12)) {
                setPan(derivedPan);
                if (errors.pan) {
                    setErrors((prev) => ({ ...prev, pan: undefined }));
                }
            }
        }
    };

    const handleSave = async (e) => {
        e.preventDefault();
        setSubmitAttempted(true);
        const formErrors = validateForm({ companyName, fiscalYear, gstin, pan, phone, email: companyEmail, state: companyState });
        setErrors(formErrors);
        if (Object.keys(formErrors).length > 0) {
            showToast(Object.values(formErrors)[0], 'error');
            return;
        }
        if (phone?.trim()) {
            const phoneRes = validatePhone(phone, false);
            if (!phoneRes.isValid) {
                showToast(phoneRes.message, 'error');
                return;
            }
        }
        setGlobalCurrency(currency);
        const helpdeskPayload = {
            title: helpdeskTitle.trim() || 'Help & Support',
            email: helpdeskEmail.trim() || 'support@evenmore.io',
            phone: helpdeskPhone.trim() || '+91 800 425 9000',
            hours: helpdeskHours.trim() || 'Mon–Sat, 9 AM – 7 PM IST',
            description: helpdeskDescription.trim() || 'Support team online',
            slaNote: helpdeskSlaNote.trim() || 'Evenmore Cloud SLA',
        };
        try {
            localStorage.setItem('evenmore_it_helpdesk', JSON.stringify(helpdeskPayload));
            window.dispatchEvent(new Event('helpdesk_settings_updated'));
        } catch (err) {}
        api.put('/settings/helpdesk/', helpdeskPayload).catch(() => {});

        if (typeof setCompanyProfile === 'function') {
            try {
                await setCompanyProfile({
                    name: displayName.trim() || companyName.trim(),
                    legalName: companyName.trim(),
                    tradeName: displayName.trim() || companyName.trim(),
                    gstin: gstin.trim().toUpperCase(),
                    pan: pan.trim().toUpperCase(),
                    state: companyState,
                    address: address.trim(),
                    phone: phone.trim(),
                    email: companyEmail.trim(),
                    currency,
                });
            } catch (err) {
                // The server's checks (GSTIN format, GSTIN vs state, PAN) win.
                const fieldErrors = err?.payload?.field_errors || {};
                const mapped = {};
                Object.entries(fieldErrors).forEach(([key, msgs]) => {
                    const field = key === 'legal_name' ? 'companyName' : key;
                    mapped[field] = Array.isArray(msgs) ? msgs[0] : String(msgs);
                });
                setErrors(mapped);
                showToast(Object.values(mapped)[0] || err?.message || 'Could not save the company profile.', 'error');
                return;
            }
        }
        setSubmitAttempted(false);
        setSaved(true);
        showToast('Configuration saved successfully');
        setTimeout(() => setSaved(false), 3000);
    };

    const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
    const handleLogoPick = async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        if (!LOGO_TYPES.includes(file.type)) {
            showToast('Upload the logo as a PNG, JPG or WebP image.', 'error');
            return;
        }
        if (file.size > 2 * 1024 * 1024) {
            showToast('The logo must be 2 MB or smaller.', 'error');
            return;
        }
        setLogoBusy(true);
        try {
            const fileId = await uploadFileToBackend(file, file.name, 'company_logo');
            await setCompanyProfile({ logoFileId: fileId });
            showToast('Company logo updated');
        } catch (err) {
            showToast(err?.message || 'Could not upload the logo.', 'error');
        } finally {
            setLogoBusy(false);
        }
    };
    const handleLogoRemove = async () => {
        setLogoBusy(true);
        try {
            await setCompanyProfile({ logoFileId: null });
            showToast('Company logo removed');
        } catch (err) {
            showToast(err?.message || 'Could not remove the logo.', 'error');
        } finally {
            setLogoBusy(false);
        }
    };

    const handleResetData = async () => {
        setResetting(true);
        const ok = await resetBusinessData();
        if (!ok) setResetting(false);
        setShowConfirmReset(false);
    };

    return (<div className="w-full space-y-4">
      {/* Breadcrumb Navigation */}
      <div className="flex items-center gap-1.5 text-xs text-muted">
        <Link to="/crm/dashboard" className="hover:text-blue-600 transition-colors">
          Dashboard
        </Link>
        <ChevronRight size={13} className="text-slate-400" />
        <span className="text-slate-600 font-medium">Administration</span>
        <ChevronRight size={13} className="text-slate-400" />
        <span className="text-slate-900 font-semibold">System Settings</span>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-text tracking-tight">System & Organization Settings</h2>
          <p className="text-xs text-muted mt-1">
            Configure company legal entity parameters, fiscal calendars, and help &amp; support desk settings.
          </p>
        </div>
      </div>

      <div className="space-y-6">

      <form onSubmit={handleSave} className="space-y-6" noValidate>
        <div className="bg-card border border-border rounded-xl p-5 shadow-xs">
          <div className="flex items-center gap-2 pb-3 border-b border-border mb-4">
            <Building className="text-primary" size={18}/>
            <h3 className="font-bold text-sm text-primary">Company Profile & Taxation</h3>
          </div>
          {companyProfile?.isComplete === false && (
            <div role="alert" className="mb-4 p-3 bg-amber-50 border border-amber-200 rounded-lg flex items-start gap-2.5 text-amber-800 text-xs">
              <AlertTriangle size={16} className="shrink-0 mt-0.5 text-amber-600" />
              <div>
                <p className="font-semibold">Company profile is incomplete — GST on invoices cannot be determined reliably.</p>
                <ul className="list-disc ml-4 mt-1 space-y-0.5">
                  {Object.values(companyProfile.missingFields || {}).map((msg) => (
                    <li key={msg}>{msg}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}
          {/* Client branding: shown across the app next to the Evenmore brand. */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-4 p-4 mb-5 rounded-xl border border-border bg-soft/60">
            <CompanyAvatar name={displayName || companyName} logo={companyProfile?.logo} size={56} rounded="rounded-xl" />
            <div className="flex-1 min-w-0">
              <p className="text-[13px] font-semibold text-text">Company logo &amp; display name</p>
              <p className="text-xs text-muted mt-0.5">
                Shown to everyone in this workspace — sidebar, top bar, browser tab, sign-in page and printed documents.
                PNG, JPG or WebP, up to 2 MB; a square or wide logo on a transparent background works best.
              </p>
              <div className="flex flex-wrap items-center gap-2 mt-2.5">
                <input
                  ref={logoInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="sr-only"
                  aria-label="Upload company logo"
                  onChange={handleLogoPick}
                />
                <Button type="button" size="sm" variant="outline" icon={ImagePlus} disabled={logoBusy} onClick={() => logoInputRef.current?.click()}>
                  {logoBusy ? 'Uploading…' : companyProfile?.logo ? 'Change logo' : 'Upload logo'}
                </Button>
                {companyProfile?.logo && (
                  <Button type="button" size="sm" variant="ghost" icon={Trash2} disabled={logoBusy} onClick={handleLogoRemove}>
                    Remove
                  </Button>
                )}
              </div>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-x-5 gap-y-4 text-xs">
            <div className="md:col-span-2">
              <label htmlFor="company-display-name" className="block text-xs font-semibold text-text mb-1.5">
                Display name <span className="font-normal text-muted">(shown in the app — defaults to the legal name)</span>
              </label>
              <input
                id="company-display-name"
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder={companyName || 'e.g. Company Name'}
                maxLength={60}
                className="w-full h-9 px-3 border rounded-lg text-[13px] transition-colors border-border bg-soft text-text focus:outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/15 focus:bg-card"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-text mb-1.5">
                Company Legal Entity <span className="text-rose-500 font-bold">*</span>
              </label>
              <input
                ref={inputRefs.companyName}
                type="text"
                value={companyName}
                onChange={(e) => {
                  setCompanyName(e.target.value);
                  if (errors.companyName) setErrors((prev) => ({ ...prev, companyName: undefined }));
                }}
                placeholder="e.g. Company Legal Name Pvt. Ltd."
                className={`w-full h-9 px-3 border rounded-lg text-[13px] transition-colors ${
                  errors.companyName
                    ? 'border-rose-400 bg-rose-50/30 text-slate-900 focus:outline-none focus:border-rose-500 focus:ring-1 focus:ring-rose-400'
                    : 'border-border bg-soft text-text focus:outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/15 focus:bg-card'
                }`}
              />
              {errors.companyName && (
                <p className="text-[11px] text-rose-600 font-medium mt-1 flex items-center gap-1">
                  <AlertCircle size={12} className="shrink-0" />
                  {errors.companyName}
                </p>
              )}
            </div>
            {/* Base Currency (Preset to INR only)
            <div>
              <label className="block text-xs font-semibold text-text mb-1.5">
                Base Currency <span className="text-rose-500 font-bold">*</span>
              </label>
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="w-full p-2 border border-[#CED4DA] rounded bg-[#F8F9FA] focus:outline-none focus:border-[#1F2E4A] focus:bg-white"
              >
                <option value="INR (₹)">INR (₹) - Indian Rupee</option>
                <option value="USD ($)">USD ($) - United States Dollar</option>
                <option value="EUR (€)">EUR (€) - Euro</option>
                <option value="GBP (£)">GBP (£) - British Pound</option>
              </select>
            </div>
            */}
            <div>
              <label className="block text-xs font-semibold text-text mb-1.5">
                Fiscal Year <span className="text-rose-500 font-bold">*</span>
              </label>
              {/* A fixed choice of fiscal-year spans, not free text (BUG-059). */}
              <select
                ref={inputRefs.fiscalYear}
                value={fiscalYear}
                onChange={(e) => {
                  setFiscalYear(e.target.value);
                  if (errors.fiscalYear) setErrors((prev) => ({ ...prev, fiscalYear: undefined }));
                }}
                className={`w-full h-9 px-3 border rounded-lg text-[13px] transition-colors ${
                  errors.fiscalYear
                    ? 'border-rose-400 bg-rose-50/30 text-slate-900 focus:outline-none focus:border-rose-500 focus:ring-1 focus:ring-rose-400'
                    : 'border-border bg-soft text-text focus:outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/15 focus:bg-card'
                }`}
              >
                {FISCAL_YEAR_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
              {errors.fiscalYear && (
                <p className="text-[11px] text-rose-600 font-medium mt-1 flex items-center gap-1">
                  <AlertCircle size={12} className="shrink-0" />
                  {errors.fiscalYear}
                </p>
              )}
            </div>
            <div>
              <label className="block text-xs font-semibold text-text mb-1.5">GSTIN (Tax Registration)</label>
              <input
                ref={inputRefs.gstin}
                type="text"
                maxLength={15}
                value={gstin}
                onChange={handleGstinChange}
                placeholder="e.g. 24AAACS1234F1Z1"
                className={`w-full h-9 px-3 border rounded-lg text-[13px] uppercase font-mono placeholder:normal-case placeholder:font-sans transition-colors ${
                  errors.gstin
                    ? 'border-rose-400 bg-rose-50/30 text-slate-900 focus:outline-none focus:border-rose-500 focus:ring-1 focus:ring-rose-400'
                    : 'border-border bg-soft text-text focus:outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/15 focus:bg-card'
                }`}
              />
              {errors.gstin && (
                <p className="text-[11px] text-rose-600 font-medium mt-1 flex items-center gap-1">
                  <AlertCircle size={12} className="shrink-0" />
                  {errors.gstin}
                </p>
              )}
            </div>
            <div>
              <label className="block text-xs font-semibold text-text mb-1.5">PAN</label>
              <input
                ref={inputRefs.pan}
                type="text"
                maxLength={10}
                value={pan}
                onChange={(e) => {
                  setPan(e.target.value.toUpperCase());
                  if (errors.pan) setErrors((prev) => ({ ...prev, pan: undefined }));
                }}
                placeholder="e.g. AABCU8912E"
                className={`w-full h-9 px-3 border rounded-lg text-[13px] uppercase font-mono placeholder:normal-case placeholder:font-sans transition-colors ${
                  errors.pan
                    ? 'border-rose-400 bg-rose-50/30 text-slate-900 focus:outline-none focus:border-rose-500 focus:ring-1 focus:ring-rose-400'
                    : 'border-border bg-soft text-text focus:outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/15 focus:bg-card'
                }`}
              />
              {errors.pan && (
                <p className="text-[11px] text-rose-600 font-medium mt-1 flex items-center gap-1">
                  <AlertCircle size={12} className="shrink-0" />
                  {errors.pan}
                </p>
              )}
            </div>
            <div>
              <label className="block text-xs font-semibold text-text mb-1.5">
                State (GST Registration) {gstin.trim() && <span className="text-rose-500 font-bold">*</span>}
              </label>
              <select
                value={companyState}
                onChange={(e) => {
                  setCompanyState(e.target.value);
                  if (errors.state || errors.gstin) setErrors((prev) => ({ ...prev, state: undefined, gstin: undefined }));
                }}
                className={`w-full h-9 px-3 border rounded-lg text-[13px] transition-colors ${
                  errors.state
                    ? 'border-rose-400 bg-rose-50/30 text-slate-900 focus:outline-none focus:border-rose-500 focus:ring-1 focus:ring-rose-400'
                    : 'border-border bg-soft text-text focus:outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/15 focus:bg-card'
                }`}
              >
                <option value="">Select state…</option>
                {Object.entries(GST_STATES).map(([name, code]) => (
                  <option key={code} value={name}>{name} ({code})</option>
                ))}
              </select>
              {errors.state && (
                <p className="text-[11px] text-rose-600 font-medium mt-1 flex items-center gap-1">
                  <AlertCircle size={12} className="shrink-0" />
                  {errors.state}
                </p>
              )}
            </div>
            <div>
              <label className="block text-xs font-semibold text-text mb-1.5">Business Phone</label>
              <input
                ref={inputRefs.phone}
                type="text"
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                  if (errors.phone) setErrors((prev) => ({ ...prev, phone: undefined }));
                }}
                placeholder="e.g. +91 22 4000 0000"
                className={`w-full h-9 px-3 border rounded-lg text-[13px] transition-colors ${
                  errors.phone
                    ? 'border-rose-400 bg-rose-50/30 text-slate-900 focus:outline-none focus:border-rose-500 focus:ring-1 focus:ring-rose-400'
                    : 'border-border bg-soft text-text focus:outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/15 focus:bg-card'
                }`}
              />
              {errors.phone && (
                <p className="text-[11px] text-rose-600 font-medium mt-1 flex items-center gap-1">
                  <AlertCircle size={12} className="shrink-0" />
                  {errors.phone}
                </p>
              )}
            </div>
            <div>
              <label className="block text-xs font-semibold text-text mb-1.5">Company Email (Sender Email)</label>
              <input
                ref={inputRefs.email}
                type="email"
                value={companyEmail}
                onChange={(e) => {
                  setCompanyEmail(e.target.value);
                  if (errors.email) setErrors((prev) => ({ ...prev, email: undefined }));
                }}
                placeholder="e.g. info@yourcompany.com"
                className={`w-full h-9 px-3 border rounded-lg text-[13px] transition-colors ${
                  errors.email
                    ? 'border-rose-400 bg-rose-50/30 text-slate-900 focus:outline-none focus:border-rose-500 focus:ring-1 focus:ring-rose-400'
                    : 'border-border bg-soft text-text focus:outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/15 focus:bg-card'
                }`}
              />
              {errors.email ? (
                <p className="text-[11px] text-rose-600 font-medium mt-1 flex items-center gap-1">
                  <AlertCircle size={12} className="shrink-0" />
                  {errors.email}
                </p>
              ) : (
                <p className="text-[11px] text-muted mt-1">
                  Outgoing company emails are sent from this address (with Reply-To set to it).
                </p>
              )}
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-text mb-1.5">Registered Address</label>
              <textarea
                ref={inputRefs.address}
                value={address}
                onChange={(e) => {
                  setAddress(e.target.value);
                  if (errors.address) setErrors((prev) => ({ ...prev, address: undefined }));
                }}
                rows={2}
                placeholder="Line 1, Line 2, City, State, PIN"
                className={`w-full px-3 py-2 border rounded-lg text-[13px] transition-colors ${
                  errors.address
                    ? 'border-rose-400 bg-rose-50/30 text-slate-900 focus:outline-none focus:border-rose-500 focus:ring-1 focus:ring-rose-400'
                    : 'border-border bg-soft text-text focus:outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/15 focus:bg-card'
                }`}
              />
              {errors.address && (
                <p className="text-[11px] text-rose-600 font-medium mt-1 flex items-center gap-1">
                  <AlertCircle size={12} className="shrink-0" />
                  {errors.address}
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Billing & Plan Section */}
        <div className="bg-card border border-border rounded-xl p-5 shadow-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-border mb-4">
            <div className="flex items-center gap-2">
              <CreditCard className="text-primary" size={18} />
              <div>
                <h3 className="font-bold text-sm text-primary">Billing &amp; Subscription Plan</h3>
                <p className="text-[11px] text-muted mt-0.5">
                  View your active plan, seat allowance, and submit renewal or upgrade requests.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowRenewModal(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-primary text-white hover:bg-primary-dark transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <CreditCard size={14} />
              Upgrade / Renew Plan
            </button>
          </div>
          {tenantSubscription ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="p-3 rounded-lg bg-soft border border-border">
                <div className="text-[11px] font-semibold text-muted uppercase tracking-wide">Current Plan</div>
                <div className="text-sm font-bold text-text mt-1">{tenantSubscription.planName || tenantSubscription.plan || 'Standard'}</div>
              </div>
              <div className="p-3 rounded-lg bg-soft border border-border">
                <div className="text-[11px] font-semibold text-muted uppercase tracking-wide">Staff Seats</div>
                <div className="text-sm font-bold text-text mt-1">
                  {tenantSubscription.activeUsers ?? 0} / {tenantSubscription.totalAllowedUsers || tenantSubscription.maxUsers || '∞'}
                </div>
                {tenantSubscription.extraUsers > 0 && (
                  <div className="text-[11px] text-muted mt-0.5">
                    {tenantSubscription.maxUsers} included + {tenantSubscription.extraUsers} extra
                  </div>
                )}
              </div>
              <div className="p-3 rounded-lg bg-soft border border-border">
                <div className="text-[11px] font-semibold text-muted uppercase tracking-wide">Status</div>
                <div className="mt-1">
                  <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold ${
                    tenantSubscription.isExpired
                      ? 'bg-rose-500/10 text-rose-600'
                      : 'bg-emerald-500/10 text-emerald-600'
                  }`}>
                    {tenantSubscription.isExpired ? 'Expired' : (tenantSubscription.status || 'Active')}
                  </span>
                </div>
              </div>
              <div className="p-3 rounded-lg bg-soft border border-border">
                <div className="text-[11px] font-semibold text-muted uppercase tracking-wide">Renewal</div>
                <div className="text-sm font-bold text-text mt-1">
                  {typeof tenantSubscription.daysRemaining === 'number'
                    ? tenantSubscription.daysRemaining <= 0
                      ? 'Due now'
                      : `${tenantSubscription.daysRemaining} days left`
                    : '—'}
                </div>
              </div>
            </div>
          ) : (
            <p className="text-xs text-muted">
              Subscription details are unavailable for this session. Use <strong>Upgrade / Renew Plan</strong> to request plan changes or additional seats.
            </p>
          )}
        </div>

        {/* Helpdesk & Support Desk Configuration Section */}
        <div className="bg-card border border-border rounded-xl p-5 shadow-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-border mb-4">
            <div className="flex items-center gap-2">
              <Headphones className="text-primary" size={18}/>
              <div>
                <h3 className="font-bold text-sm text-primary">Help & Support Desk Configuration</h3>
                <p className="text-[11px] text-muted mt-0.5">
                  The information configured here is displayed dynamically in the bottom-right floating Help &amp; Support desk and the login page helpdesk modal.
                </p>
              </div>
            </div>
            {canOpenSupportTickets && (
              <Link
                to="/administration/support-tickets"
                className="inline-flex h-8 items-center gap-1.5 px-3 text-xs font-semibold rounded-lg bg-[var(--primary-subtle)] text-[var(--primary-dark)] hover:bg-blue-100 border border-blue-200 transition shrink-0 self-start sm:self-auto"
              >
                <Headphones size={13} />
                <span>View &amp; Manage Support Tickets</span>
              </Link>
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-x-5 gap-y-4 text-xs">
            <div>
              <label className="block text-xs font-semibold text-text mb-1.5">Help & Support Title</label>
              <input
                type="text"
                value={helpdeskTitle}
                onChange={(e) => setHelpdeskTitle(e.target.value)}
                placeholder="e.g. Help & Support"
                className="w-full h-9 px-3 border rounded-lg text-[13px] transition-colors border-border bg-soft text-text focus:outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/15 focus:bg-card"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-text mb-1.5">Email Desk</label>
              <input
                type="email"
                value={helpdeskEmail}
                onChange={(e) => setHelpdeskEmail(e.target.value)}
                placeholder="e.g. support@company.com"
                className="w-full h-9 px-3 border rounded-lg text-[13px] transition-colors border-border bg-soft text-text focus:outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/15 focus:bg-card"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-text mb-1.5">Phone Direct / Contact</label>
              <input
                type="text"
                value={helpdeskPhone}
                onChange={(e) => setHelpdeskPhone(e.target.value)}
                placeholder="e.g. +91 800 425 9000"
                className="w-full h-9 px-3 border rounded-lg text-[13px] transition-colors border-border bg-soft text-text focus:outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/15 focus:bg-card"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-text mb-1.5">Operating Schedule / Hours</label>
              <input
                type="text"
                value={helpdeskHours}
                onChange={(e) => setHelpdeskHours(e.target.value)}
                placeholder="e.g. Mon–Sat, 9 AM – 7 PM IST"
                className="w-full h-9 px-3 border rounded-lg text-[13px] transition-colors border-border bg-soft text-text focus:outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/15 focus:bg-card"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-text mb-1.5">Support Status / Guidance Note</label>
              <input
                type="text"
                value={helpdeskDescription}
                onChange={(e) => setHelpdeskDescription(e.target.value)}
                placeholder="e.g. Support team online"
                className="w-full h-9 px-3 border rounded-lg text-[13px] transition-colors border-border bg-soft text-text focus:outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/15 focus:bg-card"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-text mb-1.5">SLA / Terms Note</label>
              <input
                type="text"
                value={helpdeskSlaNote}
                onChange={(e) => setHelpdeskSlaNote(e.target.value)}
                placeholder="e.g. Standard Support SLA"
                className="w-full h-9 px-3 border rounded-lg text-[13px] transition-colors border-border bg-soft text-text focus:outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/15 focus:bg-card"
              />
            </div>
          </div>
        </div>

        {submitAttempted && Object.keys(errors).length > 0 && (
          <div className="p-3 bg-rose-50 border border-rose-200 rounded-lg flex items-center gap-2.5 text-rose-700 text-xs animate-in fade-in">
            <AlertCircle size={16} className="shrink-0 text-rose-600" />
            <span className="font-medium">Please correct the highlighted validation errors above before saving preferences.</span>
          </div>
        )}

        <div className="flex flex-wrap lg:flex-nowrap items-center justify-between gap-3 lg:gap-0 pt-2">
          {saved ? (<span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-3 py-1.5 rounded">
              <Check size={14}/> Configuration saved successfully
            </span>) : (<span />)}
          <Button icon={Save} type="submit">
            Save Preferences
          </Button>
        </div>
      </form>

      {/* ERP Database Backup & Portability Section (Commented Out)
      <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-xs space-y-4">
        <div className="flex items-center gap-2 pb-3 border-b border-slate-200 text-[#1F2E4A]">
          <Database size={18}/>
          <h3 className="font-bold text-sm">ERP Database Backup & Portability</h3>
        </div>
        
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          // Export / Backup
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-2.5">
            <div>
              <p className="font-bold text-slate-900">Export Complete Database Snapshot</p>
              <p className="text-slate-500 text-[11px] mt-0.5">
                Download a JSON snapshot containing all customers, vendors, inventory items, orders, invoices, and accounting journals.
              </p>
            </div>
            <button
              type="button"
              onClick={exportDatabaseSnapshot}
              className="px-3.5 py-2 bg-primary hover:bg-primary-hover text-white font-semibold rounded-lg flex items-center gap-1.5 cursor-pointer shadow-xs transition-colors"
            >
              <Database size={14} /> Download Backup (.json)
            </button>
          </div>

          // Import / Restore
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-2.5">
            <div>
              <p className="font-bold text-slate-900">Restore Database from Backup</p>
              <p className="text-slate-500 text-[11px] mt-0.5">
                Upload a previously saved `.json` database snapshot to restore your full ERP state.
              </p>
            </div>
            <label className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-semibold rounded-lg cursor-pointer shadow-xs transition-colors">
              <RotateCcw size={14} /> Upload & Restore Snapshot
              <input
                type="file"
                accept=".json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    const reader = new FileReader();
                    reader.onload = (event) => {
                      try {
                        const parsed = JSON.parse(event.target?.result);
                        importDatabaseSnapshot(parsed);
                      } catch (err) {
                        showToast('Failed to parse uploaded JSON file.', 'error');
                      }
                    };
                    reader.readAsText(file);
                    e.target.value = '';
                  }
                }}
              />
            </label>
          </div>
        </div>

        // Reset data
        <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs">
          <div>
            <p className="font-semibold text-rose-800">Reset Data</p>
            <p className="text-slate-500 text-[11px]">
              Permanently erase all business data (customers, vendors, items, orders, invoices, accounts and module records) and start with an empty database. Download a backup first if you may need it.
            </p>
          </div>
          {!showConfirmReset ? (
            <button
              type="button"
              onClick={() => setShowConfirmReset(true)}
              className="px-3.5 py-1.5 text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 hover:bg-rose-100 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5"/> Reset Data
            </button>
          ) : (
            <div className="flex flex-wrap lg:flex-nowrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowConfirmReset(false)}
                disabled={resetting}
                className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleResetData}
                disabled={resetting}
                className="px-4 py-1.5 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-lg shadow-sm flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <AlertTriangle className="w-3.5 h-3.5"/> {resetting ? 'Erasing…' : 'Yes, Erase All Data'}
              </button>
            </div>
          )}
        </div>
      </div>
      */}
      <RenewPlanModal isOpen={showRenewModal} onClose={() => setShowRenewModal(false)} />
    </div>
    </div>);
};
