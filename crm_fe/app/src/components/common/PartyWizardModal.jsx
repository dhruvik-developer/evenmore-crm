import React, { useState, useEffect } from 'react';
import {
    X,
    ChevronRight,
    ChevronLeft,
    CheckCircle2,
    User,
    Building2,
    ReceiptIndianRupee as Receipt,
    MapPin,
    Plus,
    Trash2,
    ShieldCheck,
    Hash,
    Phone,
    Mail,
    Check,
    AlertCircle
} from 'lucide-react';
import { validateEmail, validatePincode } from '../../utils/validators';
import { validatePartyGSTIN, validatePartyPhone } from '../../utils/partyValidators';
import { useERP } from '../../context/ERPContext';
import { PartyOwnerSelect } from './PartyOwnerFields';
import { usePartyOwnerOptions } from '../../services/partyOwners';
import { GST_STATE_CODES, EXPORT_PLACE_OF_SUPPLY, gstStateCode, placeOfSupplyFromCode, placeOfSupplyLabel } from '../../utils/gstStates';

const STEPS = [
    { id: 1, label: 'Basic Info', sublabel: 'Identity & Contact', icon: User },
    { id: 2, label: 'GST & Tax', sublabel: 'GSTIN & PAN', icon: Receipt },
    { id: 3, label: 'Addresses & POC', sublabel: 'Locations & Contacts', icon: MapPin },
];

// New customers default to the company's own state (no hard-coded Maharashtra:
// it made every customer of a Gujarat company inter-state / IGST).
const getInitialFormData = (party, homeState = '') => {
    const homePlace = placeOfSupplyLabel(homeState);
    const homeStateName = homePlace ? String(homeState).trim() : '';
    if (!party) {
        return {
            // The server allocates the CUST- code on save (BUG-087).
            code: '',
            type: 'Customer',
            name: '',
            phone: '',
            email: '',
            status: 'Active',
            // Sales owner (Party.owner); empty -> the server assigns a sales
            // person's own new customer to them.
            ownerId: null,
            ownerName: '',
            gstTreatment: 'Registered Business',
            gstin: '',
            pan: '',
            placeOfSupply: homePlace,
            gstNotes: '',
            billingAddress: {
                line1: '',
                line2: '',
                city: '',
                state: homeStateName,
                pincode: '',
            },
            shippingAddress: {
                line1: '',
                line2: '',
                city: '',
                state: homeStateName,
                pincode: '',
            },
            contacts: [
                { id: 'cnt-1', name: '', role: 'Primary POC', phone: '', email: '' },
            ],
        };
    }

    const partyName = party.name || party.companyName || party.company || '';
    const derivedPan = party.pan || (party.gstin && party.gstin.length >= 12 ? party.gstin.substring(2, 12) : '');

    return {
        id: party.id,
        code: party.code || '',
        type: party.type || 'Customer',
        name: partyName,
        phone: party.phone || '',
        email: party.email || '',
        status: party.status || 'Active',
        ownerId: party.ownerId || null,
        ownerName: party.ownerName || '',
        gstTreatment: party.gstTreatment || 'Registered Business',
        gstin: party.gstin || '',
        pan: derivedPan,
        // "Gujarat" / "24" -> "Gujarat (24)" so the stored value matches an option.
        placeOfSupply: (party.placeOfSupply && placeOfSupplyFromCode(gstStateCode(party.placeOfSupply)))
            || party.placeOfSupply || homePlace,
        gstNotes: party.gstNotes || '',
        billingAddress: party.billingAddress ? {
            line1: party.billingAddress.line1 || '',
            line2: party.billingAddress.line2 || '',
            city: party.billingAddress.city || '',
            state: party.billingAddress.state || homeStateName,
            pincode: party.billingAddress.pincode || '',
        } : {
            line1: '',
            line2: '',
            city: '',
            state: homeStateName,
            pincode: '',
        },
        shippingAddress: party.shippingAddress ? {
            line1: party.shippingAddress.line1 || '',
            line2: party.shippingAddress.line2 || '',
            city: party.shippingAddress.city || '',
            state: party.shippingAddress.state || homeStateName,
            pincode: party.shippingAddress.pincode || '',
        } : {
            line1: '',
            line2: '',
            city: '',
            state: homeStateName,
            pincode: '',
        },
        contacts: Array.isArray(party.contacts) && party.contacts.length > 0 ? party.contacts : [
            { id: 'cnt-1', name: '', role: 'Primary POC', phone: '', email: '' },
        ],
    };
};

export const PartyWizardModal = ({ isOpen, onClose, onSave, existingParty = null }) => {
    const [step, setStep] = useState(1);
    const [sameAsBilling, setSameAsBilling] = useState(true);
    const [errorMsg, setErrorMsg] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const { companyProfile } = useERP();
    const homeState = companyProfile?.state || '';
    const homeCode = gstStateCode(homeState);
    const [formData, setFormData] = useState(() => getInitialFormData(existingParty, homeState));
    const ownerOptions = usePartyOwnerOptions();
    // Phone fields the user has left (blur) or tried to submit -- inline errors show for these.
    const [phoneTouched, setPhoneTouched] = useState({});
    const touchPhone = (key) => setPhoneTouched((prev) => (prev[key] ? prev : { ...prev, [key]: true }));

    // BUG-086: a new or changed number must pass the strict Indian-number rule
    // (as the server enforces it); a number already on file is left alone.
    const corporatePhoneError = (() => {
        const value = String(formData.phone || '').trim();
        if (!value) return 'Corporate Phone number is required.';
        if (existingParty && value === String(existingParty.phone || '').trim()) return '';
        const res = validatePartyPhone(value);
        return res.isValid ? '' : res.message;
    })();
    const existingContactPhones = new Set(
        (Array.isArray(existingParty?.contacts) ? existingParty.contacts : [])
            .map((c) => String(c?.phone || '').trim())
            .filter(Boolean),
    );
    const contactPhoneError = (phone) => {
        const value = String(phone || '').trim();
        if (!value || existingContactPhones.has(value)) return '';
        const res = validatePartyPhone(value);
        return res.isValid ? '' : res.message;
    };

    useEffect(() => {
        if (isOpen) {
            setStep(1);
            setErrorMsg('');
            setPhoneTouched({});
            setFormData(getInitialFormData(existingParty, homeState));
            if (existingParty?.shippingAddress && existingParty?.billingAddress) {
                const isIdentical =
                    existingParty.shippingAddress.line1 === existingParty.billingAddress.line1 &&
                    existingParty.shippingAddress.city === existingParty.billingAddress.city &&
                    existingParty.shippingAddress.pincode === existingParty.billingAddress.pincode;
                setSameAsBilling(isIdentical);
            } else {
                setSameAsBilling(true);
            }
        }
    // homeState is read when the wizard opens; it is not a reason to reset an open form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen, existingParty]);

    if (!isOpen) return null;

    const updateField = (field, value) => {
        setFormData((prev) => ({ ...prev, [field]: value }));
        setErrorMsg('');
    };

    const handleGstinChange = (val) => {
        const uppercaseVal = val.toUpperCase();
        const updates = { gstin: uppercaseVal };
        if (uppercaseVal.length >= 12 && (!formData.pan || formData.pan === formData.gstin?.substring(2, 12))) {
            updates.pan = uppercaseVal.substring(2, 12);
        }
        // The first two digits of a GSTIN are the registered state's code.
        const gstinPlace = uppercaseVal.length >= 2 ? placeOfSupplyFromCode(uppercaseVal.substring(0, 2)) : '';
        if (gstinPlace) updates.placeOfSupply = gstinPlace;
        setFormData((prev) => ({ ...prev, ...updates }));
        setErrorMsg('');
    };

    const updateBillingAddress = (field, value) => {
        setFormData((prev) => {
            const updatedBilling = { ...prev.billingAddress, [field]: value };
            return {
                ...prev,
                billingAddress: updatedBilling,
                shippingAddress: sameAsBilling ? { ...updatedBilling } : prev.shippingAddress,
            };
        });
        setErrorMsg('');
    };

    const updateShippingAddress = (field, value) => {
        setFormData((prev) => ({
            ...prev,
            shippingAddress: { ...prev.shippingAddress, [field]: value },
        }));
    };

    const handleAddContact = () => {
        setFormData((prev) => ({
            ...prev,
            contacts: [
                ...prev.contacts,
                { id: `cnt-${Date.now()}`, name: '', role: 'Accounts POC', phone: '', email: '' },
            ],
        }));
    };

    const handleRemoveContact = (id) => {
        if (formData.contacts.length <= 1) return;
        setFormData((prev) => ({
            ...prev,
            contacts: prev.contacts.filter((c) => c.id !== id),
        }));
    };

    const handleUpdateContact = (id, field, value) => {
        setFormData((prev) => ({
            ...prev,
            contacts: prev.contacts.map((c) => (c.id === id ? { ...c, [field]: value } : c)),
        }));
    };

    const validateStep = (currentStep) => {
        if (currentStep === 1) {
            if (!formData.name || !formData.name.trim()) {
                setErrorMsg('Legal Company / Trade Entity Name is required to proceed.');
                return false;
            }
            if (corporatePhoneError) {
                touchPhone('corporate');
                setErrorMsg(corporatePhoneError);
                return false;
            }
            if (!formData.email || !formData.email.trim()) {
                setErrorMsg('Official Billing / Accounts Email is required to proceed.');
                return false;
            }
            const emailRes = validateEmail(formData.email);
            if (!emailRes.isValid) {
                setErrorMsg(emailRes.message);
                return false;
            }
        }
        if (currentStep === 2) {
            if (formData.gstTreatment === 'Registered Business') {
                if (!formData.gstin || formData.gstin.trim().length < 5) {
                    setErrorMsg('A valid 15-character GSTIN is required for Registered Business entities.');
                    return false;
                }
            }
            // BUG-086: a GSTIN that is entered must be a real one (state code +
            // check digit) -- an unchanged number already on file is left alone.
            if (formData.gstin && formData.gstin.trim()
                && formData.gstin.trim().toUpperCase() !== String(existingParty?.gstin || '').toUpperCase()) {
                const gstRes = validatePartyGSTIN(formData.gstin);
                if (!gstRes.isValid) {
                    setErrorMsg(gstRes.message);
                    return false;
                }
            }
            const pan = String(formData.pan || '').trim().toUpperCase();
            if (pan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) {
                setErrorMsg('Enter a valid 10-character PAN (5 letters, 4 digits, 1 letter), or leave it blank.');
                return false;
            }
        }
        if (currentStep === 3) {
            if (formData.billingAddress?.pincode) {
                const pinRes = validatePincode(formData.billingAddress.pincode);
                if (!pinRes.isValid) {
                    setErrorMsg(`Billing Address: ${pinRes.message}`);
                    return false;
                }
            }
            if (!sameAsBilling && formData.shippingAddress?.pincode) {
                const pinRes = validatePincode(formData.shippingAddress.pincode);
                if (!pinRes.isValid) {
                    setErrorMsg(`Shipping Address: ${pinRes.message}`);
                    return false;
                }
            }
            if (Array.isArray(formData.contacts)) {
                for (let i = 0; i < formData.contacts.length; i++) {
                    const c = formData.contacts[i];
                    const label = c.name || `POC #${i + 1}`;
                    if (c.email) {
                        const emailRes = validateEmail(c.email);
                        if (!emailRes.isValid) {
                            setErrorMsg(`Contact (${label}): ${emailRes.message}`);
                            return false;
                        }
                    }
                    // BUG-086: any newly added or modified POC phone gets the strict
                    // rule, even on an existing party.
                    const pocPhoneError = contactPhoneError(c.phone);
                    if (pocPhoneError) {
                        touchPhone(`contact-${c.id}`);
                        setErrorMsg(`Contact (${label}): ${pocPhoneError}`);
                        return false;
                    }
                }
            }
        }
        return true;
    };

    const handleNext = () => {
        if (validateStep(step)) {
            setStep((prev) => Math.min(3, prev + 1));
        }
    };

    const handleBack = () => {
        setErrorMsg('');
        setStep((prev) => Math.max(1, prev - 1));
    };

    const handleSubmit = async (e) => {
        if (e && e.preventDefault) e.preventDefault();
        for (let s = 1; s <= 3; s++) {
            if (!validateStep(s)) {
                setStep(s);
                return;
            }
        }

        const validContacts = (formData.contacts || [])
            .map((c) => ({
                ...c,
                name: (c.name || '').trim(),
                role: (c.role || '').trim(),
                phone: (c.phone || '').trim(),
                email: (c.email || '').trim(),
            }))
            .filter((c) => c.name.length > 0);

        const payload = {
            ...formData,
            type: 'Customer',
            contacts: validContacts.length > 0 ? validContacts : undefined,
            shippingAddress: sameAsBilling ? { ...formData.billingAddress } : formData.shippingAddress,
        };
        if (submitting) return;
        setSubmitting(true);
        try {
            await onSave(payload);
        } catch {
            // The page has shown why; keep the form open so it can be fixed.
            return;
        } finally {
            setSubmitting(false);
        }
        onClose();
    };

    const progressPercentage = Math.round((step / 3) * 100);

    return (
        <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-3 sm:p-4 animate-in fade-in duration-150"
            onClick={onClose}
        >
            <div
                role="dialog"
                aria-modal="true"
                className="bg-card border border-border text-text rounded-2xl shadow-2xl max-w-3xl w-full overflow-hidden flex flex-col max-h-[92vh] transition-all"
                onClick={(e) => e.stopPropagation()}
            >
                {/* Top Header: Soft Shiny Neutral Shade in Light Mode, Adaptive Card in Dark Mode */}
                <div className="bg-gradient-to-r from-slate-50 via-[#f0f5fc] to-slate-100/90 dark:from-card dark:via-card dark:to-card border-b border-slate-200/80 dark:border-border text-slate-800 dark:text-text p-5 sm:p-6 flex flex-col gap-3.5 backdrop-blur-md">
                    <div className="flex items-center justify-between">
                        <div className="flex items-center gap-3.5">
                            <div className="w-11 h-11 rounded-xl bg-white dark:bg-primary/10 border border-slate-200/80 dark:border-primary/20 text-blue-600 dark:text-primary flex items-center justify-center font-bold shrink-0 shadow-xs">
                                <Building2 size={22} />
                            </div>
                            <div>
                                <div className="flex items-center gap-2">
                                    <span className="text-[11px] font-mono tracking-wider uppercase text-blue-700 dark:text-primary font-bold px-2.5 py-0.5 rounded-full bg-blue-50 dark:bg-primary/10 border border-blue-200/60 dark:border-primary/20">
                                        Customer Registry
                                    </span>
                                    <span className="text-xs text-slate-500 dark:text-muted font-medium">
                                        Step {step} of 3
                                    </span>
                                </div>
                                <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-text tracking-tight mt-0.5">
                                    {existingParty ? `Edit Customer: ${existingParty.name}` : 'Add New Customer'}
                                </h2>
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={onClose}
                            className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-white/80 border border-transparent hover:border-slate-200 transition cursor-pointer dark:text-muted dark:hover:text-text dark:hover:bg-soft dark:hover:border-border"
                            title="Close modal"
                        >
                            <X size={18} />
                        </button>
                    </div>

                    {/* Progress Bar (Soft Shiny Gradient in Light Mode, Primary in Dark Mode) */}
                    <div className="w-full bg-slate-200/80 dark:bg-border/60 h-1.5 rounded-full overflow-hidden shadow-inner">
                        <div
                            className="h-full bg-gradient-to-r from-blue-500 via-indigo-500 to-blue-600 dark:bg-primary rounded-full transition-all duration-300 shadow-xs"
                            style={{ width: `${progressPercentage}%` }}
                        />
                    </div>
                </div>

                {/* Theme-Adaptive Stepper Navigation */}
                <div className="bg-card border-b border-border px-4 py-2.5 overflow-x-auto scrollbar-none">
                    <div className="flex items-center justify-between gap-1.5 min-w-[560px]">
                        {STEPS.map((s) => {
                            const Icon = s.icon;
                            const isActive = step === s.id;
                            const isCompleted = step > s.id;
                            return (
                                <button
                                    type="button"
                                    key={s.id}
                                    onClick={() => isCompleted && setStep(s.id)}
                                    disabled={!isCompleted && !isActive}
                                    className={`flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                                        isActive
                                            ? 'bg-primary/10 text-primary border border-primary/30 ring-1 ring-primary/20 font-bold'
                                            : isCompleted
                                            ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 hover:bg-emerald-500/15'
                                            : 'text-muted hover:text-text cursor-not-allowed opacity-50'
                                    }`}
                                >
                                    <div
                                        className={`w-5 h-5 rounded-lg flex items-center justify-center text-[11px] font-bold shrink-0 ${
                                            isActive
                                                ? 'bg-primary text-white shadow-xs'
                                                : isCompleted
                                                ? 'bg-emerald-600 text-white'
                                                : 'bg-soft text-muted'
                                        }`}
                                    >
                                        {isCompleted ? <Check size={11} strokeWidth={3} /> : s.id}
                                    </div>
                                    <div className="text-left">
                                        <div className="leading-tight">{s.label}</div>
                                        <div className={`text-[11px] font-normal ${isActive ? 'text-primary' : isCompleted ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted'}`}>
                                            {s.sublabel}
                                        </div>
                                    </div>
                                </button>
                            );
                        })}
                    </div>
                </div>

                {/* Error Banner */}
                {errorMsg && (
                    <div className="mx-4 sm:mx-6 mt-4 p-3 bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 rounded-xl text-xs font-medium flex items-center gap-2.5 animate-in fade-in duration-150">
                        <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                        <span>{errorMsg}</span>
                    </div>
                )}

                {/* Scrollable Step Content */}
                <div className="p-4 sm:p-6 overflow-y-auto flex-1 space-y-5 text-xs text-text">
                    {/* STEP 1: Basic Info */}
                    {step === 1 && (
                        <div className="space-y-5 animate-in fade-in duration-150">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                    <label className="block font-bold text-text mb-1.5">
                                        Customer Master Code
                                    </label>
                                    <div className="relative">
                                        <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-muted">
                                            <Hash size={14} />
                                        </div>
                                        <input
                                            type="text"
                                            value={formData.code || 'CUST-#### (assigned on save)'}
                                            readOnly
                                            aria-readonly="true"
                                            title="Customer codes are assigned automatically when the customer is saved."
                                            className={`w-full pl-9 pr-3 py-2.5 bg-soft border border-border rounded-xl font-mono text-xs font-bold outline-none cursor-default ${formData.code ? 'uppercase text-text' : 'text-muted'}`}
                                        />
                                    </div>
                                </div>

                                <div>
                                    <label className="block font-bold text-text mb-1.5">
                                        Lifecycle Status
                                    </label>
                                    <select
                                        value={formData.status}
                                        onChange={(e) => updateField('status', e.target.value)}
                                        className="w-full p-2.5 bg-soft border border-border rounded-xl text-xs font-semibold text-text focus:bg-card focus:border-primary focus:ring-2 focus:ring-primary/20 transition outline-none"
                                    >
                                        <option value="Active">🟢 Active (Operational)</option>
                                        <option value="On Hold">🟡 On Hold (Temporary Lock)</option>
                                        <option value="Inactive">⚪ Inactive (Dormant)</option>
                                    </select>
                                </div>
                            </div>

                            <div>
                                <label className="block font-bold text-text mb-1.5">
                                    Legal Company / Trade Entity Name <span className="text-rose-500">*</span>
                                </label>
                                <div className="relative">
                                    <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-muted">
                                        <Building2 size={16} />
                                    </div>
                                    <input
                                        required
                                        type="text"
                                        value={formData.name}
                                        onChange={(e) => updateField('name', e.target.value)}
                                        className="w-full pl-10 pr-3 py-2.5 bg-soft border border-border rounded-xl text-xs font-medium text-text focus:bg-card focus:border-primary focus:ring-2 focus:ring-primary/20 transition outline-none"
                                        placeholder="e.g. Acme Corporation Pvt Ltd / Reliance Heavy Engineering"
                                    />
                                </div>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                    <label className="block font-bold text-text mb-1.5">
                                        Corporate Phone <span className="text-rose-500">*</span>
                                    </label>
                                    <div className="relative">
                                        <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-muted">
                                            <Phone size={14} />
                                        </div>
                                        <input
                                            type="tel"
                                            required
                                            value={formData.phone}
                                            onChange={(e) => updateField('phone', e.target.value)}
                                            onBlur={() => touchPhone('corporate')}
                                            aria-invalid={Boolean(phoneTouched.corporate && corporatePhoneError)}
                                            className={`w-full pl-9 pr-3 py-2.5 bg-soft border rounded-xl text-xs font-medium text-text focus:bg-card focus:border-primary focus:ring-2 focus:ring-primary/20 transition outline-none ${
                                                phoneTouched.corporate && corporatePhoneError ? 'border-rose-400 ring-1 ring-rose-400' : 'border-border'
                                            }`}
                                            placeholder="+91 98765 43210"
                                        />
                                    </div>
                                    {phoneTouched.corporate && corporatePhoneError && (
                                        <p className="text-[11px] text-rose-500 mt-1">{corporatePhoneError}</p>
                                    )}
                                </div>

                                <div>
                                    <label className="block font-bold text-text mb-1.5">
                                        Official Billing / Accounts Email <span className="text-rose-500">*</span>
                                    </label>
                                    <div className="relative">
                                        <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-muted">
                                            <Mail size={14} />
                                        </div>
                                        <input
                                            type="email"
                                            required
                                            value={formData.email}
                                            onChange={(e) => updateField('email', e.target.value)}
                                            className="w-full pl-9 pr-3 py-2.5 bg-soft border border-border rounded-xl text-xs font-medium text-text focus:bg-card focus:border-primary focus:ring-2 focus:ring-primary/20 transition outline-none"
                                            placeholder="billing@partner.com"
                                        />
                                    </div>
                                </div>
                            </div>

                            {(formData.type === 'Customer' || formData.type === 'Both') && (
                                <PartyOwnerSelect
                                    value={formData.ownerId}
                                    ownerName={formData.ownerName}
                                    options={ownerOptions}
                                    isNew={!existingParty?.id}
                                    onChange={(ownerId, ownerName) => setFormData((prev) => ({ ...prev, ownerId, ownerName }))}
                                />
                            )}
                        </div>
                    )}

                    {/* STEP 2: GST & Tax */}
                    {step === 2 && (
                        <div className="space-y-4 animate-in fade-in duration-150">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                    <label className="block font-bold text-text mb-1.5">
                                        GST Registration Treatment <span className="text-rose-500">*</span>
                                    </label>
                                    <select
                                        value={formData.gstTreatment}
                                        onChange={(e) => updateField('gstTreatment', e.target.value)}
                                        className="w-full p-2.5 bg-soft border border-border rounded-xl text-xs font-semibold text-text focus:bg-card focus:border-primary focus:ring-2 focus:ring-primary/20 transition outline-none"
                                    >
                                        <option value="Registered Business">Registered Business (Regular / Composition)</option>
                                        <option value="Unregistered Business">Unregistered Business</option>
                                        <option value="Consumer">Consumer (B2C Retail)</option>
                                        <option value="Overseas">Overseas / Export Entity</option>
                                        <option value="SEZ">Special Economic Zone (SEZ Unit)</option>
                                        <option value="Deemed Export">Deemed Export</option>
                                    </select>
                                </div>

                                <div>
                                    <div className="flex items-center justify-between mb-1.5">
                                        <label className="block font-bold text-text">
                                            GSTIN Number {formData.gstTreatment === 'Registered Business' && <span className="text-rose-500">*</span>}
                                        </label>
                                        {formData.gstin && (
                                            <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-bold bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">
                                                Valid Structure
                                            </span>
                                        )}
                                    </div>
                                    <div className="relative">
                                        <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-muted">
                                            <Receipt size={14} />
                                        </div>
                                        <input
                                            type="text"
                                            value={formData.gstin}
                                            onChange={(e) => handleGstinChange(e.target.value)}
                                            className="w-full pl-9 pr-3 py-2.5 bg-soft border border-border rounded-xl text-xs font-mono uppercase font-bold text-text focus:bg-card focus:border-primary focus:ring-2 focus:ring-primary/20 transition outline-none disabled:opacity-50"
                                            placeholder="27AABCA1234F1Z5"
                                            maxLength={15}
                                            disabled={formData.gstTreatment !== 'Registered Business' && formData.gstTreatment !== 'SEZ'}
                                        />
                                    </div>
                                </div>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                    <label className="block font-bold text-text mb-1.5">
                                        Place of Supply (Tax Jurisdiction)
                                    </label>
                                    <select
                                        value={formData.placeOfSupply}
                                        onChange={(e) => updateField('placeOfSupply', e.target.value)}
                                        className="w-full p-2.5 bg-soft border border-border rounded-xl text-xs font-medium text-text focus:bg-card focus:border-primary focus:ring-2 focus:ring-primary/20 transition outline-none"
                                    >
                                        <option value="">Select state…</option>
                                        {Object.entries(GST_STATE_CODES).map(([name, code]) => (
                                            <option key={code} value={`${name} (${code})`}>
                                                {name} ({code}){homeCode ? (code === homeCode ? ' - Intra-State CGST+SGST' : ' - Inter-State IGST') : ''}
                                            </option>
                                        ))}
                                        <option value={EXPORT_PLACE_OF_SUPPLY}>{EXPORT_PLACE_OF_SUPPLY} - Export</option>
                                        {formData.placeOfSupply && formData.placeOfSupply !== EXPORT_PLACE_OF_SUPPLY
                                            && !gstStateCode(formData.placeOfSupply) && (
                                            <option value={formData.placeOfSupply}>{formData.placeOfSupply}</option>
                                        )}
                                    </select>
                                </div>

                                <div>
                                    <div className="flex items-center justify-between mb-1.5">
                                        <label className="block font-bold text-text">
                                            PAN (Permanent Account Number)
                                        </label>
                                        <span className="text-[11px] text-muted">10-Digit Entity PAN</span>
                                    </div>
                                    <div className="relative">
                                        <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-muted">
                                            <ShieldCheck size={14} />
                                        </div>
                                        <input
                                            type="text"
                                            value={formData.pan}
                                            onChange={(e) => updateField('pan', e.target.value.toUpperCase())}
                                            className="w-full pl-9 pr-3 py-2.5 bg-soft border border-border rounded-xl text-xs font-mono uppercase font-bold text-text focus:bg-card focus:border-primary focus:ring-2 focus:ring-primary/20 transition outline-none"
                                            placeholder="AABCA1234F"
                                            maxLength={10}
                                        />
                                    </div>
                                </div>
                            </div>

                            <div>
                                <label className="block font-bold text-text mb-1.5">
                                    GST / Statutory Invoicing Remarks & Notes
                                </label>
                                <textarea
                                    rows={3}
                                    value={formData.gstNotes}
                                    onChange={(e) => updateField('gstNotes', e.target.value)}
                                    className="w-full p-3 bg-soft border border-border rounded-xl text-xs text-text focus:bg-card focus:border-primary focus:ring-2 focus:ring-primary/20 transition outline-none resize-none"
                                    placeholder="LUT registration reference, HSN exemptions, zero-rated export declarations, or reverse charge applicability..."
                                />
                            </div>
                        </div>
                    )}

                    {/* STEP 3: Addresses & Contacts */}
                    {step === 3 && (
                        <div className="space-y-4 animate-in fade-in duration-150">
                            {/* Billing Address Card */}
                            <div className="bg-soft/50 border border-border p-4 rounded-2xl space-y-3">
                                <div className="flex items-center gap-2">
                                    <MapPin size={15} className="text-primary" />
                                    <span className="font-bold text-text text-xs uppercase tracking-wider">
                                        Billing Headquarters Address
                                    </span>
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <div className="col-span-full">
                                        <input
                                            type="text"
                                            value={formData.billingAddress.line1}
                                            onChange={(e) => updateBillingAddress('line1', e.target.value)}
                                            className="w-full p-2.5 bg-card border border-border rounded-xl text-xs font-medium text-text"
                                            placeholder="Address Line 1 (Street, Building, Unit / Floor)"
                                        />
                                    </div>
                                    <div>
                                        <input
                                            type="text"
                                            value={formData.billingAddress.city}
                                            onChange={(e) => updateBillingAddress('city', e.target.value)}
                                            className="w-full p-2.5 bg-card border border-border rounded-xl text-xs font-medium text-text"
                                            placeholder="City (e.g. Mumbai)"
                                        />
                                    </div>
                                    <div>
                                        <input
                                            type="text"
                                            inputMode="numeric"
                                            maxLength={6}
                                            value={formData.billingAddress.pincode}
                                            onChange={(e) => updateBillingAddress('pincode', e.target.value.replace(/\D/g, '').slice(0, 6))}
                                            className="w-full p-2.5 bg-card border border-border rounded-xl text-xs font-mono font-bold text-text"
                                            placeholder="Pincode / Postal Code"
                                        />
                                    </div>
                                </div>
                            </div>

                            {/* Shipping Address Card */}
                            <div className="bg-soft/50 border border-border p-4 rounded-2xl space-y-3">
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-2">
                                        <Building2 size={15} className="text-primary" />
                                        <span className="font-bold text-text text-xs uppercase tracking-wider">
                                            Shipping / Delivery Address
                                        </span>
                                    </div>
                                    <label className="flex items-center gap-2 font-bold text-text cursor-pointer bg-card px-3 py-1.5 rounded-xl border border-border shadow-2xs hover:bg-soft">
                                        <input
                                            type="checkbox"
                                            checked={sameAsBilling}
                                            onChange={(e) => {
                                                setSameAsBilling(e.target.checked);
                                                if (e.target.checked) {
                                                    setFormData((prev) => ({
                                                        ...prev,
                                                        shippingAddress: { ...prev.billingAddress },
                                                    }));
                                                }
                                            }}
                                            className="w-4 h-4 rounded text-primary focus:ring-primary cursor-pointer"
                                        />
                                        <span>Same as Billing</span>
                                    </label>
                                </div>

                                {!sameAsBilling && (
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-border animate-in fade-in duration-150">
                                        <div className="col-span-full">
                                            <input
                                                type="text"
                                                value={formData.shippingAddress.line1}
                                                onChange={(e) => updateShippingAddress('line1', e.target.value)}
                                                className="w-full p-2.5 bg-card border border-border rounded-xl text-xs font-medium text-text"
                                                placeholder="Shipping Address Line 1"
                                            />
                                        </div>
                                        <div>
                                            <input
                                                type="text"
                                                value={formData.shippingAddress.city}
                                                onChange={(e) => updateShippingAddress('city', e.target.value)}
                                                className="w-full p-2.5 bg-card border border-border rounded-xl text-xs font-medium text-text"
                                                placeholder="City"
                                            />
                                        </div>
                                        <div>
                                            <input
                                                type="text"
                                                inputMode="numeric"
                                                maxLength={6}
                                                value={formData.shippingAddress.pincode}
                                                onChange={(e) => updateShippingAddress('pincode', e.target.value.replace(/\D/g, '').slice(0, 6))}
                                                className="w-full p-2.5 bg-card border border-border rounded-xl text-xs font-mono font-bold text-text"
                                                placeholder="Pincode"
                                            />
                                        </div>
                                    </div>
                                )}
                            </div>

                            {/* Contacts Cards */}
                            <div className="space-y-3">
                                <div className="flex items-center justify-between">
                                    <span className="font-bold text-text text-xs">Persons of Contact (POC Directory)</span>
                                    <button
                                        type="button"
                                        onClick={handleAddContact}
                                        className="flex items-center gap-1.5 px-3 py-1.5 bg-primary/10 text-primary hover:bg-primary/20 rounded-xl font-bold text-xs border border-primary/20 transition cursor-pointer"
                                    >
                                        <Plus size={14} /> Add Contact Person
                                    </button>
                                </div>

                                <div className="space-y-2.5">
                                    {formData.contacts.map((contact, idx) => (
                                        <div key={contact.id} className="p-3.5 bg-card border border-border rounded-2xl space-y-2.5 shadow-2xs hover:border-primary/40 transition">
                                            <div className="flex items-center justify-between">
                                                <div className="flex items-center gap-2">
                                                    <div className="w-6 h-6 rounded-full bg-primary/10 text-primary font-bold text-[11px] flex items-center justify-center">
                                                        {idx + 1}
                                                    </div>
                                                    <span className="font-bold text-text text-xs">
                                                        {contact.name || `Contact Person #${idx + 1}`}
                                                    </span>
                                                </div>
                                                {formData.contacts.length > 1 && (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleRemoveContact(contact.id)}
                                                        className="text-rose-500 hover:text-rose-700 p-1.5 rounded-lg hover:bg-rose-500/10 transition cursor-pointer"
                                                        title="Remove contact"
                                                    >
                                                        <Trash2 size={14} />
                                                    </button>
                                                )}
                                            </div>
                                            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                                                <input
                                                    type="text"
                                                    value={contact.name}
                                                    onChange={(e) => handleUpdateContact(contact.id, 'name', e.target.value)}
                                                    className="p-2 bg-soft border border-border rounded-xl text-xs font-medium text-text focus:bg-card focus:border-primary"
                                                    placeholder="Full Name"
                                                />
                                                <input
                                                    type="text"
                                                    value={contact.role}
                                                    onChange={(e) => handleUpdateContact(contact.id, 'role', e.target.value)}
                                                    className="p-2 bg-soft border border-border rounded-xl text-xs font-medium text-text focus:bg-card focus:border-primary"
                                                    placeholder="Designation / Role"
                                                />
                                                <div>
                                                    <input
                                                        type="tel"
                                                        value={contact.phone}
                                                        onChange={(e) => handleUpdateContact(contact.id, 'phone', e.target.value)}
                                                        onBlur={() => touchPhone(`contact-${contact.id}`)}
                                                        aria-invalid={Boolean(phoneTouched[`contact-${contact.id}`] && contactPhoneError(contact.phone))}
                                                        className={`w-full p-2 bg-soft border rounded-xl text-xs font-medium text-text focus:bg-card focus:border-primary ${
                                                            phoneTouched[`contact-${contact.id}`] && contactPhoneError(contact.phone) ? 'border-rose-400 ring-1 ring-rose-400' : 'border-border'
                                                        }`}
                                                        placeholder="Direct Phone"
                                                    />
                                                    {phoneTouched[`contact-${contact.id}`] && contactPhoneError(contact.phone) && (
                                                        <p className="text-[11px] text-rose-500 mt-0.5">{contactPhoneError(contact.phone)}</p>
                                                    )}
                                                </div>
                                                <input
                                                    type="email"
                                                    value={contact.email}
                                                    onChange={(e) => handleUpdateContact(contact.id, 'email', e.target.value)}
                                                    className="p-2 bg-soft border border-border rounded-xl text-xs font-medium text-text focus:bg-card focus:border-primary"
                                                    placeholder="Email Address"
                                                />
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        </div>
                    )}
                </div>

                {/* Footer Navigation */}
                <div className="bg-soft/50 border-t border-border px-4 sm:px-6 py-4 flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 lg:gap-0">
                    <div>
                        {step > 1 ? (
                            <button
                                type="button"
                                onClick={handleBack}
                                className="flex items-center gap-1.5 px-4 py-2 bg-card border border-border hover:bg-soft text-text rounded-xl font-bold text-xs transition cursor-pointer shadow-2xs"
                            >
                                <ChevronLeft size={16} /> Back
                            </button>
                        ) : (
                            <div className="text-[11px] text-muted font-medium hidden sm:block">
                                Step 1 of 3 • Customer Profile Setup
                            </div>
                        )}
                    </div>
                    <div className="flex items-center gap-3">
                        <button
                            type="button"
                            onClick={onClose}
                            className="px-4 py-2 border border-border hover:bg-soft text-text rounded-xl font-bold text-xs transition cursor-pointer"
                        >
                            Cancel
                        </button>
                        {existingParty && step < 3 && (
                            <button
                                type="button"
                                onClick={handleSubmit}
                                disabled={submitting}
                                className="flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 disabled:cursor-not-allowed text-white rounded-xl font-bold text-xs transition cursor-pointer shadow-xs"
                            >
                                <CheckCircle2 size={16} />
                                <span>{submitting ? 'Saving...' : 'Save Changes'}</span>
                            </button>
                        )}
                        {step < 3 ? (
                            <button
                                type="button"
                                onClick={handleNext}
                                className="flex items-center gap-1.5 px-5 py-2 bg-primary hover:bg-primary-hover text-white rounded-xl font-bold text-xs transition cursor-pointer shadow-md shadow-primary/20"
                            >
                                <span>Continue to Step {step + 1}</span>
                                <ChevronRight size={16} />
                            </button>
                        ) : (
                            <button
                                type="button"
                                onClick={handleSubmit}
                                disabled={submitting}
                                className="flex items-center gap-2 px-6 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 disabled:cursor-not-allowed text-white rounded-xl font-bold text-xs transition cursor-pointer shadow-md shadow-emerald-600/20"
                            >
                                <CheckCircle2 size={16} />
                                <span>{submitting ? 'Saving...' : (existingParty ? 'Save & Update Customer' : 'Complete Registration')}</span>
                            </button>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default PartyWizardModal;
