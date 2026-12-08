import React, { useState, useEffect } from 'react';
import {
    X,
    ChevronRight,
    ChevronLeft,
    CheckCircle2,
    User,
    Building2,
    ReceiptIndianRupee as Receipt,
    Percent,
    BookOpen,
    CreditCard,
    MapPin,
    Plus,
    Trash2,
    ShieldCheck,
    Hash,
    Phone,
    Mail,
    Check,
    Sparkles,
    AlertCircle,
    Copy
} from 'lucide-react';
import { validateEmail, validatePhone, validatePincode, validateAccountNumber, validateIFSC } from '../../utils/validators';
import { validatePartyGSTIN, validatePartyPhone } from '../../utils/partyValidators';
import { generateTempPassword } from '../../utils/authUtils';
import { copyToClipboard } from '../../utils/clipboard';
import { adminSync } from '../../services/adminSync';
import { partiesService } from '../../services/domainServices';
import { useERP } from '../../context/ERPContext';
import { useAppStore } from '../../stores/appStore';
import { PartyTdsFields } from './PartyTdsFields';
import { PartyOwnerSelect } from './PartyOwnerFields';
import { usePartyOwnerOptions } from '../../services/partyOwners';
import { GST_STATE_CODES, EXPORT_PLACE_OF_SUPPLY, gstStateCode, placeOfSupplyFromCode, placeOfSupplyLabel } from '../../utils/gstStates';

const STEPS = [
    { id: 1, label: 'Basic Info', sublabel: 'Identity & Type', icon: User },
    { id: 2, label: 'GST & Tax', sublabel: 'GSTIN & PAN', icon: Receipt },
    { id: 3, label: 'TDS / TCS', sublabel: 'Withholding Rules', icon: Percent },
    { id: 4, label: 'Ledger', sublabel: 'Chart of Accounts', icon: BookOpen },
    { id: 5, label: 'Payment & Bank', sublabel: 'Credit & Banking', icon: CreditCard },
    { id: 6, label: 'Addresses & POC', sublabel: 'Locations & Contacts', icon: MapPin },
];

const PARTY_TYPES = [
    {
        id: 'Customer',
        label: 'Customer',
        subtext: 'Client / Buyer for Sales Orders & Invoices',
        icon: User,
        activeClass: 'bg-blue-500/10 border-blue-500 text-blue-600 dark:text-blue-400 ring-2 ring-blue-500/20',
        activeIconClass: 'bg-blue-600 text-white',
    },
    {
        id: 'Vendor',
        label: 'Vendor',
        subtext: 'Supplier / Provider for Purchase Orders & Bills',
        icon: Building2,
        activeClass: 'bg-amber-500/10 border-amber-500 text-amber-600 dark:text-amber-400 ring-2 ring-amber-500/20',
        activeIconClass: 'bg-amber-600 text-white',
    },
    {
        id: 'Both',
        label: 'Dual Partner',
        subtext: 'Both Supplier & Buyer across ERP workflows',
        icon: Sparkles,
        activeClass: 'bg-purple-500/10 border-purple-500 text-purple-600 dark:text-purple-400 ring-2 ring-purple-500/20',
        activeIconClass: 'bg-purple-600 text-white',
    },
];

// New parties default to the company's own state (no hard-coded Maharashtra:
// it made every party of a Gujarat company inter-state / IGST).
const getInitialFormData = (party, homeState = '') => {
    const homePlace = placeOfSupplyLabel(homeState);
    const homeStateName = homePlace ? String(homeState).trim() : '';
    if (!party) {
        return {
            // The server allocates the CUST-/VEND- code on save (BUG-087): a
            // client-side "PARTY-694" was shown here but never used.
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
            tdsApplicable: false,
            // TDS spec Module 3: no section is pre-selected (the old '194C'
            // default would have become every vendor's deduction section).
            tdsSection: '',
            tdsRate: '',
            tdsMode: 'firm_default',
            entityConstitution: '',
            tdsExemptReason: '',
            tdsPayeeCategory: 'any',
            tcsApplicable: false,
            tcsSection: '206C',
            tcsRate: 0.1,
            ledgerAccount: '1210 - Accounts Receivable',
            creditLimit: 50000,
            paymentTerms: 'Net 30',
            pmsAdvancePaymentPercentage: 0,
            bankName: '',
            bankAccountNumber: '',
            ifscCode: '',
            accountHolderName: '',
            openingBalance: '',
            balance: 0,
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
        tdsApplicable: party.tdsApplicable ?? false,
        tdsSection: party.tdsSection || '',
        tdsRate: party.tdsRate ?? '',
        tdsMode: party.tdsMode || 'firm_default',
        entityConstitution: party.entityConstitution || '',
        tdsExemptReason: party.tdsExemptReason || '',
        tdsPayeeCategory: party.tdsPayeeCategory || 'any',
        tcsApplicable: party.tcsApplicable ?? false,
        tcsSection: party.tcsSection || '206C',
        tcsRate: party.tcsRate ?? 0.1,
        ledgerAccount: party.ledgerAccount || (party.type === 'Vendor' ? '2010 - Accounts Payable' : '1210 - Accounts Receivable'),
        creditLimit: party.creditLimit ?? 50000,
        paymentTerms: party.paymentTerms || 'Net 30',
        pmsAdvancePaymentPercentage: party.pmsAdvancePaymentPercentage !== undefined && party.pmsAdvancePaymentPercentage !== null
            ? party.pmsAdvancePaymentPercentage
            : (party.pms_advance_payment_percentage ?? 0),
        bankName: party.bankName || '',
        bankAccountNumber: party.bankAccountNumber || '',
        ifscCode: party.ifscCode || '',
        accountHolderName: party.accountHolderName || partyName,
        openingBalance: party.openingBalance !== undefined && party.openingBalance !== null
            ? (Number(party.openingBalance) === 0 ? '' : Math.abs(Number(party.openingBalance)))
            : (party.opening_balance ? Math.abs(Number(party.opening_balance)) : ''),
        balance: party.balance ?? 0,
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
    const hasPermission = useAppStore((s) => s.hasPermission);
    const { companyProfile } = useERP();
    const homeState = companyProfile?.state || '';
    const homeCode = gstStateCode(homeState);
    const [formData, setFormData] = useState(() => getInitialFormData(existingParty, homeState));
    const [createPortalLogin, setCreatePortalLogin] = useState(false);
    const [portalPassword, setPortalPassword] = useState('');
    const [existingPortalUser, setExistingPortalUser] = useState(null);
    const [copiedPassword, setCopiedPassword] = useState(false);
    const ownerOptions = usePartyOwnerOptions();

    useEffect(() => {
        if (isOpen) {
            setStep(1);
            setErrorMsg('');
            setFormData(getInitialFormData(existingParty, homeState));
            setPortalPassword('');
            if (existingParty?.shippingAddress && existingParty?.billingAddress) {
                const isIdentical =
                    existingParty.shippingAddress.line1 === existingParty.billingAddress.line1 &&
                    existingParty.shippingAddress.city === existingParty.billingAddress.city &&
                    existingParty.shippingAddress.pincode === existingParty.billingAddress.pincode;
                setSameAsBilling(isIdentical);
            } else {
                setSameAsBilling(true);
            }

            if (existingParty?.id) {
                const hasLogin = Boolean(existingParty.hasPortalLogin || existingParty.has_portal_login);
                setCreatePortalLogin(hasLogin);
                // The user list is `view_staff`'s; without it the call only 403s.
                // `hasPortalLogin` above already covers the toggle in that case.
                const canReadUsers = typeof hasPermission === 'function' && hasPermission('view_staff');
                (canReadUsers ? adminSync.pull('users') : Promise.resolve(null)).then((users) => {
                    if (Array.isArray(users)) {
                        const found = users.find(
                            (u) => (u.partyId && (u.partyId === existingParty.id || u.partyId === existingParty.code)) ||
                                   (u.email && existingParty.email && u.email.toLowerCase() === existingParty.email.toLowerCase())
                        );
                        if (found) {
                            setExistingPortalUser(found);
                            setCreatePortalLogin(true);
                        }
                    }
                }).catch(() => {});
            } else {
                setCreatePortalLogin(false);
                setExistingPortalUser(null);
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
            if (!formData.type) {
                setErrorMsg('Entity Role (Customer / Vendor / Dual Partner) is required to proceed.');
                return false;
            }
            if (!formData.name || !formData.name.trim()) {
                setErrorMsg('Legal Company / Trade Entity Name is required to proceed.');
                return false;
            }
            if (!formData.phone || !formData.phone.trim()) {
                setErrorMsg('Corporate Phone number is required to proceed.');
                return false;
            }
            // BUG-086: strict Indian-number rule for a new or changed number, as
            // the server enforces it.
            const phoneUnchanged = existingParty && formData.phone.trim() === String(existingParty.phone || '').trim();
            const phoneRes = phoneUnchanged ? validatePhone(formData.phone) : validatePartyPhone(formData.phone);
            if (!phoneRes.isValid) {
                setErrorMsg(phoneRes.message);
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
            if (createPortalLogin) {
                if (portalPassword && portalPassword.trim().length < 6) {
                    setErrorMsg('Customer Portal Password must be at least 6 characters.');
                    return false;
                }
                if (!existingPortalUser && !existingParty?.hasPortalLogin && (!portalPassword || !portalPassword.trim())) {
                    setErrorMsg('Please enter or generate a Login Password for the Customer Portal.');
                    return false;
                }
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
        }
        if (currentStep === 3) {
            const pan = String(formData.pan || '').trim().toUpperCase();
            if (pan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) {
                setErrorMsg('Enter a valid 10-character PAN (5 letters, 4 digits, 1 letter), or leave it blank.');
                return false;
            }
            if (formData.tdsMode === 'custom' && (formData.tdsRate === '' || formData.tdsRate === null || formData.tdsRate === undefined)) {
                setErrorMsg('Enter the custom TDS rate.');
                return false;
            }
            if (formData.tdsMode === 'exempt' && !String(formData.tdsExemptReason || '').trim()) {
                setErrorMsg('Give the reason this party is exempt from TDS.');
                return false;
            }
        }
        if (currentStep === 5) {
            if (formData.bankAccountNumber) {
                const accRes = validateAccountNumber(formData.bankAccountNumber);
                if (!accRes.isValid) {
                    setErrorMsg(accRes.message);
                    return false;
                }
            }
            if (formData.ifscCode) {
                const ifscRes = validateIFSC(formData.ifscCode);
                if (!ifscRes.isValid) {
                    setErrorMsg(ifscRes.message);
                    return false;
                }
            }
        }
        if (currentStep === 6) {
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
                    if (c.phone) {
                        const phoneRes = existingParty ? validatePhone(c.phone) : validatePartyPhone(c.phone);
                        if (!phoneRes.isValid) {
                            setErrorMsg(`Contact (${label}): ${phoneRes.message}`);
                            return false;
                        }
                    }
                }
            }
        }
        return true;
    };

    const handleNext = () => {
        if (validateStep(step)) {
            setStep((prev) => Math.min(6, prev + 1));
        }
    };

    const handleBack = () => {
        setErrorMsg('');
        setStep((prev) => Math.max(1, prev - 1));
    };

    const handleSubmit = async (e) => {
        if (e && e.preventDefault) e.preventDefault();
        for (let s = 1; s <= 6; s++) {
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
            contacts: validContacts.length > 0 ? validContacts : undefined,
            createPortalLogin: Boolean(createPortalLogin),
            hasPortalLogin: Boolean(createPortalLogin),
            portalEmail: createPortalLogin ? (formData.email?.trim() || existingParty?.email) : undefined,
            portalPassword: portalPassword ? portalPassword.trim() : undefined,
            openingBalance: formData.openingBalance === '' ? 0 : Math.abs(Number(formData.openingBalance) || 0),
            balance: formData.balance !== '' && formData.balance !== undefined
                ? Number(formData.balance)
                : (formData.openingBalance === '' || Number(formData.openingBalance) === 0
                    ? 0
                    : (formData.type === 'Vendor'
                        ? Math.abs(Number(formData.openingBalance))
                        : -Math.abs(Number(formData.openingBalance)))),
            pmsAdvancePaymentPercentage: Number(formData.pmsAdvancePaymentPercentage) || 0,
            pms_advance_payment_percentage: Number(formData.pmsAdvancePaymentPercentage) || 0,
            shippingAddress: sameAsBilling ? { ...formData.billingAddress } : formData.shippingAddress,
        };
        onSave(payload);

        onClose();
    };

    const progressPercentage = Math.round((step / 6) * 100);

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
                                        Commercial Registry
                                    </span>
                                    <span className="text-xs text-slate-500 dark:text-muted font-medium">
                                        Step {step} of 6
                                    </span>
                                </div>
                                <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-text tracking-tight mt-0.5">
                                    {existingParty ? `Edit Commercial Party: ${existingParty.name}` : 'Register New Commercial Party'}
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
                            <div>
                                <label className="block font-bold text-text text-xs mb-2">
                                    Entity Role & Classification <span className="text-rose-500">*</span>
                                </label>
                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                    {PARTY_TYPES.map((pt) => {
                                        const Icon = pt.icon;
                                        const isSelected = formData.type === pt.id;
                                        return (
                                            <div
                                                key={pt.id}
                                                onClick={() => updateField('type', pt.id)}
                                                className={`p-3.5 rounded-xl border transition-all cursor-pointer flex flex-col justify-between ${
                                                    isSelected
                                                        ? pt.activeClass
                                                        : 'bg-card border-border hover:border-primary/40 hover:bg-soft/40'
                                                }`}
                                            >
                                                <div className="flex items-center justify-between mb-2">
                                                    <div className={`p-2 rounded-lg ${isSelected ? pt.activeIconClass : 'bg-soft text-muted'}`}>
                                                        <Icon size={16} />
                                                    </div>
                                                    {isSelected && (
                                                        <span className="w-5 h-5 rounded-full bg-primary text-white flex items-center justify-center shadow-xs">
                                                            <Check size={11} strokeWidth={3} />
                                                        </span>
                                                    )}
                                                </div>
                                                <div>
                                                    <div className="font-bold text-text text-xs">{pt.label}</div>
                                                    <div className="text-[11px] text-muted mt-0.5 leading-snug">{pt.subtext}</div>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                    <label className="block font-bold text-text mb-1.5">
                                        Partner Master Code
                                    </label>
                                    <div className="relative">
                                        <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-muted">
                                            <Hash size={14} />
                                        </div>
                                        {/* Read-only: the server owns the code and numbers it by
                                            party type (CUST- for customers / dual partners, VEND- for
                                            vendors), matching every existing record (BUG-087). */}
                                        <input
                                            type="text"
                                            value={formData.code || `${formData.type === 'Vendor' ? 'VEND' : 'CUST'}-#### (assigned on save)`}
                                            readOnly
                                            aria-readonly="true"
                                            title="Party codes are assigned automatically by type when the party is saved."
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
                                            type="text"
                                            required
                                            value={formData.phone}
                                            onChange={(e) => updateField('phone', e.target.value)}
                                            className="w-full pl-9 pr-3 py-2.5 bg-soft border border-border rounded-xl text-xs font-medium text-text focus:bg-card focus:border-primary focus:ring-2 focus:ring-primary/20 transition outline-none"
                                            placeholder="+91 98765 43210"
                                        />
                                    </div>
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

                            {/* Portal Login Credentials Section */}
                            {(formData.type === 'Customer' || formData.type === 'Both') && (
                                <div className="p-3.5 bg-blue-50/80 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-900/40 rounded-xl space-y-2">
                                    <label className="flex items-center gap-2 cursor-pointer font-bold text-text text-xs">
                                        <input
                                            type="checkbox"
                                            checked={createPortalLogin}
                                            onChange={(e) => {
                                                setCreatePortalLogin(e.target.checked);
                                                if (e.target.checked && !portalPassword && !existingPortalUser) {
                                                    setPortalPassword(generateTempPassword());
                                                }
                                            }}
                                            className="rounded text-primary focus:ring-primary w-4 h-4 cursor-pointer"
                                        />
                                        <span>{existingPortalUser || existingParty?.hasPortalLogin ? 'Customer Portal Login Active (Customer Tracking Access)' : 'Create Customer Portal Login (Customer Tracking Access)'}</span>
                                    </label>
                                    {createPortalLogin && (
                                        <div className="space-y-2 pt-1 text-xs">
                                            {existingPortalUser || existingParty?.hasPortalLogin ? (
                                                <div className="p-2 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/40 text-[11px] text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5 font-medium">
                                                    <CheckCircle2 size={14} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                                                    <span>Portal login active for <strong>{formData.email || existingParty?.email}</strong>. Enter a new password below to reset credentials, or leave blank to keep current password.</span>
                                                </div>
                                            ) : (
                                                <p className="text-[11px] text-primary leading-relaxed">
                                                    Automatically registers a Customer login account so this partner can track dynamic PMS project progress, milestones, and approve proofs.
                                                </p>
                                            )}
                                            <div>
                                                <label className="font-bold text-text block mb-1">
                                                    Login Password {existingPortalUser || existingParty?.hasPortalLogin ? '(leave blank to keep current)' : '*'} <span className="font-normal text-muted">(share with customer)</span>
                                                </label>
                                                <div className="flex items-center gap-2">
                                                    <input
                                                        type="text"
                                                        value={portalPassword}
                                                        onChange={(e) => setPortalPassword(e.target.value)}
                                                        className="flex-1 p-2 bg-card border border-border rounded-lg text-text font-mono text-xs outline-none focus:ring-1 focus:ring-primary"
                                                        placeholder={existingPortalUser || existingParty?.hasPortalLogin ? "Enter new password to update (or generate)" : "Enter or generate password"}
                                                    />
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setPortalPassword(generateTempPassword());
                                                            setCopiedPassword(false);
                                                        }}
                                                        className="px-3 py-2 bg-soft hover:bg-soft/80 border border-border rounded-lg font-bold text-text text-xs cursor-pointer shadow-xs"
                                                    >
                                                        Generate
                                                    </button>
                                                    {portalPassword && (
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                copyToClipboard(portalPassword);
                                                                setCopiedPassword(true);
                                                                setTimeout(() => setCopiedPassword(false), 2000);
                                                            }}
                                                            className="px-3 py-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-lg font-bold text-xs cursor-pointer shadow-xs flex items-center gap-1 transition"
                                                            title="Copy generated password to clipboard"
                                                        >
                                                            {copiedPassword ? <Check size={13} className="text-emerald-600" /> : <Copy size={13} />}
                                                            <span>{copiedPassword ? 'Copied' : 'Copy'}</span>
                                                        </button>
                                                    )}
                                                </div>
                                                <p className="text-[11px] text-muted leading-tight pt-0.5">
                                                    Saved passwords are encrypted for security and cannot be retrieved in plain text. Click <strong>Generate</strong> (or type a new one) to view, copy, or reset it.
                                                </p>
                                                <div className="flex items-center gap-1.5 text-[11px] text-blue-700 dark:text-blue-300 font-medium pt-1">
                                                    <Mail size={13} className="shrink-0 text-blue-600 dark:text-blue-400" />
                                                    <span>Customer portal access credentials will be automatically emailed to <strong>{formData.email || 'customer'}</strong> upon saving.</span>
                                                </div>
                                            </div>
                                        </div>
                                    )}
                                </div>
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

                    {/* STEP 3: TDS / TCS */}
                    {step === 3 && (
                        <div className="space-y-4 animate-in fade-in duration-150">
                            {/* TDS Card -- TDS spec Module 3 deductee profile */}
                            <PartyTdsFields
                                formData={formData}
                                updateField={updateField}
                                partyId={existingParty?.id && /^[0-9a-f-]{36}$/i.test(String(existingParty.id)) ? existingParty.id : null}
                            />

                            {/* TCS Card */}
                            <div className={`p-4.5 rounded-2xl border transition-all ${formData.tcsApplicable ? 'bg-primary/5 border-primary/40 ring-1 ring-primary/20' : 'bg-soft/40 border-border'}`}>
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-3">
                                        <div className={`w-9 h-9 rounded-xl flex items-center justify-center ${formData.tcsApplicable ? 'bg-primary text-white' : 'bg-soft text-muted border border-border'}`}>
                                            <Receipt size={18} />
                                        </div>
                                        <div>
                                            <span className="font-bold text-text text-xs block">TCS Collection Applicable</span>
                                            <p className="text-muted text-[11px]">Collect Tax at Source on outward commercial sales over thresholds</p>
                                        </div>
                                    </div>
                                    <label className="relative inline-flex items-center cursor-pointer">
                                        <input
                                            type="checkbox"
                                            checked={formData.tcsApplicable}
                                            onChange={(e) => updateField('tcsApplicable', e.target.checked)}
                                            className="sr-only peer"
                                        />
                                        <div className="w-11 h-6 bg-border peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-primary"></div>
                                    </label>
                                </div>

                                {formData.tcsApplicable && (
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3.5 mt-3.5 border-t border-border animate-in fade-in duration-150">
                                        <div>
                                            <label className="block font-bold text-text mb-1">TCS Section Code</label>
                                            <select
                                                value={formData.tcsSection}
                                                onChange={(e) => updateField('tcsSection', e.target.value)}
                                                className="w-full p-2.5 bg-card border border-border rounded-xl text-xs font-semibold text-text"
                                            >
                                                <option value="206C">206C - Collection on Sale of Goods (0.1%)</option>
                                                <option value="206C(1H)">206C(1H) - High Turnover Sales (0.1%)</option>
                                            </select>
                                        </div>
                                        <div>
                                            <label className="block font-bold text-text mb-1">TCS Rate (%)</label>
                                            <div className="relative">
                                                <input
                                                    type="number"
                                                    step="0.01"
                                                    value={formData.tcsRate}
                                                    onChange={(e) => updateField('tcsRate', parseFloat(e.target.value) || 0)}
                                                    className="w-full p-2.5 bg-card border border-border rounded-xl text-xs font-mono font-bold text-text"
                                                />
                                                <span className="absolute inset-y-0 right-0 pr-3 flex items-center text-muted font-bold">%</span>
                                            </div>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                    {/* STEP 4: Ledger */}
                    {step === 4 && (
                        <div className="space-y-4 animate-in fade-in duration-150">
                            <div className="p-4 bg-soft/50 border border-border rounded-2xl space-y-3">
                                <label className="block font-bold text-text text-xs">
                                    Primary Chart of Accounts Mapping <span className="text-rose-500">*</span>
                                </label>
                                <select
                                    value={formData.ledgerAccount}
                                    onChange={(e) => updateField('ledgerAccount', e.target.value)}
                                    className="w-full p-3 bg-card border border-border rounded-xl text-xs font-semibold text-text focus:ring-2 focus:ring-primary/20"
                                >
                                    <option value="1210 - Accounts Receivable">1210 - Accounts Receivable (Current Asset • Sundry Debtors)</option>
                                    <option value="2010 - Accounts Payable">2010 - Accounts Payable (Current Liability • Sundry Creditors)</option>
                                    <option value="1220 - Advance Payments to Suppliers">1220 - Advance Payments to Suppliers (Asset Deposit)</option>
                                    <option value="2020 - Client Advances & Deposits">2020 - Client Advances & Deposits (Liability Holding)</option>
                                </select>
                            </div>

                            <div className="p-4 bg-primary/5 border border-primary/20 text-text rounded-2xl flex items-start gap-3">
                                <div className="p-2 rounded-xl bg-primary text-white shrink-0 shadow-xs">
                                    <BookOpen size={16} />
                                </div>
                                <div className="space-y-1">
                                    <p className="font-bold text-xs text-primary">Real-Time Ledger Synchronization</p>
                                    <p className="text-[11px] text-muted leading-relaxed">
                                        All sales orders, invoices, purchase bills, debit/credit notes, and cash receipts posted for this commercial party will automatically reflect in real-time under this selected balance sheet ledger.
                                    </p>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* STEP 5: Payment & Bank */}
                    {step === 5 && (
                        <div className="space-y-4 animate-in fade-in duration-150">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                    <label className="block font-bold text-text mb-1.5">Approved Credit Limit</label>
                                    <div className="relative">
                                        <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-muted font-bold">
                                            ₹
                                        </div>
                                        <input
                                            type="number"
                                            value={formData.creditLimit}
                                            onChange={(e) => updateField('creditLimit', parseFloat(e.target.value) || 0)}
                                            className="w-full pl-8 pr-3 py-2.5 bg-soft border border-border rounded-xl text-xs font-mono font-bold text-text focus:bg-card focus:ring-2 focus:ring-primary/20"
                                        />
                                    </div>
                                </div>

                                <div>
                                    <label className="block font-bold text-text mb-1.5">Standard Payment Terms</label>
                                    <select
                                        value={formData.paymentTerms}
                                        onChange={(e) => updateField('paymentTerms', e.target.value)}
                                        className="w-full p-2.5 bg-soft border border-border rounded-xl text-xs font-semibold text-text focus:bg-card focus:ring-2 focus:ring-primary/20"
                                    >
                                        <option value="Immediate">Immediate / Advance Payment</option>
                                        <option value="Net 15">Net 15 Days</option>
                                        <option value="Net 30">Net 30 Days (Standard)</option>
                                        <option value="Net 45">Net 45 Days</option>
                                        <option value="Net 60">Net 60 Days</option>
                                    </select>
                                </div>
                            </div>

                            {/* PMS Project Advance Payment Setting for Customers */}
                            {(formData.type === 'Customer' || formData.type === 'Both') && (
                                <div className="p-4 bg-gradient-to-r from-violet-500/10 via-indigo-500/10 to-blue-500/10 border border-violet-200/80 dark:border-violet-800/40 rounded-2xl space-y-2.5">
                                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                        <div className="space-y-0.5">
                                            <label className="block font-bold text-text text-xs">
                                                PMS Project Required Advance (%)
                                            </label>
                                            <p className="text-[11px] text-muted leading-relaxed">
                                                Mandatory advance percentage (e.g. 10%, 20%) of sales order value required before converting order to a PMS project. Set to 0% for no advance requirement.
                                            </p>
                                        </div>
                                        <div className="relative w-full sm:w-36 shrink-0">
                                            <input
                                                type="number"
                                                min="0"
                                                max="100"
                                                step="1"
                                                value={formData.pmsAdvancePaymentPercentage ?? 0}
                                                onChange={(e) => updateField('pmsAdvancePaymentPercentage', Math.max(0, Math.min(100, parseFloat(e.target.value) || 0)))}
                                                className="w-full pr-8 pl-3 py-2 bg-card border border-border rounded-xl text-xs font-mono font-bold text-text focus:ring-2 focus:ring-primary/20 text-right shadow-2xs"
                                                placeholder="0"
                                            />
                                            <span className="absolute inset-y-0 right-0 pr-3 flex items-center text-muted font-bold text-xs pointer-events-none">%</span>
                                        </div>
                                    </div>
                                    {Number(formData.pmsAdvancePaymentPercentage) > 0 ? (
                                        <div className="text-[11px] font-semibold text-violet-700 dark:text-violet-300 flex items-center gap-1.5 pt-1 border-t border-violet-200/60 dark:border-violet-800/30">
                                            <CheckCircle2 size={13} className="shrink-0 text-violet-600" />
                                            <span>Sales Orders for this customer will require at least <strong>{formData.pmsAdvancePaymentPercentage}% advance payment</strong> before PMS Project can be initiated.</span>
                                        </div>
                                    ) : (
                                        <p className="text-[11px] text-muted pt-1 border-t border-border">
                                            0% set: Confirmed sales orders can be converted to PMS projects immediately without prior advance payment.
                                        </p>
                                    )}
                                </div>
                            )}

                            <div className="p-4 bg-soft/50 border border-border rounded-2xl space-y-3">
                                <span className="font-bold text-text text-xs uppercase tracking-wider block">
                                    Banking & Disbursement Details
                                </span>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <div>
                                        <label className="block font-semibold text-muted text-[11px] mb-1">Bank Name</label>
                                        <input
                                            type="text"
                                            value={formData.bankName}
                                            onChange={(e) => updateField('bankName', e.target.value)}
                                            className="w-full p-2.5 bg-card border border-border rounded-xl text-xs font-medium text-text"
                                            placeholder="e.g. HDFC Bank Ltd"
                                        />
                                    </div>
                                    <div>
                                        <label className="block font-semibold text-muted text-[11px] mb-1">Bank Account Number</label>
                                        <input
                                            type="text"
                                            inputMode="numeric"
                                            pattern="[0-9]*"
                                            maxLength={18}
                                            value={formData.bankAccountNumber}
                                            onChange={(e) => updateField('bankAccountNumber', e.target.value.replace(/\D/g, '').slice(0, 18))}
                                            className="w-full p-2.5 bg-card border border-border rounded-xl text-xs font-mono font-bold text-text"
                                            placeholder="992810029311"
                                        />
                                    </div>
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <div>
                                        <label className="block font-semibold text-muted text-[11px] mb-1">IFSC / Swift Routing Code</label>
                                        <input
                                            type="text"
                                            value={formData.ifscCode}
                                            onChange={(e) => updateField('ifscCode', e.target.value.toUpperCase())}
                                            className="w-full p-2.5 bg-card border border-border rounded-xl text-xs font-mono uppercase font-bold text-text"
                                            placeholder="HDFC0001245"
                                        />
                                    </div>
                                    <div>
                                        <label className="block font-semibold text-muted text-[11px] mb-1">
                                            Opening Advance Balance (₹) <span className="text-emerald-600 font-semibold">(Advance Funds / Credit)</span>
                                        </label>
                                        <input
                                            type="number"
                                            step="any"
                                            placeholder="0.00"
                                            value={formData.openingBalance ?? ''}
                                            onChange={(e) => {
                                                const val = e.target.value;
                                                const newOpening = val === '' ? 0 : Number(val);
                                                // Opening balance represents Opening Advance Balance:
                                                // Vendor advance is positive (+); Customer advance is negative (-)
                                                const advBal = newOpening !== 0
                                                    ? (formData.type === 'Vendor' ? Math.abs(newOpening) : -Math.abs(newOpening))
                                                    : 0;
                                                setFormData((prev) => ({
                                                    ...prev,
                                                    openingBalance: val,
                                                    balance: advBal,
                                                }));
                                            }}
                                            className="w-full p-2.5 bg-card border border-border rounded-xl text-xs font-mono font-bold text-text"
                                        />
                                        <p className="text-[11px] text-muted mt-1">
                                            {formData.type === 'Vendor'
                                                ? 'Opening advance paid to vendor (recorded as Advance Balance asset, not bill due).'
                                                : 'Opening advance received from customer (recorded as Customer Advance credit, not receivable).'}
                                        </p>
                                    </div>
                                    <div>
                                        <label className="block font-semibold text-muted text-[11px] mb-1">Current Balance (₹)</label>
                                        <input
                                            type="number"
                                            step="any"
                                            placeholder="0.00"
                                            value={formData.balance ?? ''}
                                            onChange={(e) => {
                                                const val = e.target.value;
                                                const newBal = val === '' ? 0 : Number(val);
                                                const oldBal = Number(formData.balance || 0);
                                                const diff = newBal - oldBal;
                                                setFormData((prev) => ({
                                                    ...prev,
                                                    balance: val,
                                                    openingBalance: Math.round(((Number(prev.openingBalance) || 0) + diff) * 100) / 100,
                                                }));
                                            }}
                                            className="w-full p-2.5 bg-card border border-border rounded-xl text-xs font-mono font-bold text-text"
                                        />
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* STEP 6: Addresses & Contacts */}
                    {step === 6 && (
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
                                                <input
                                                    type="text"
                                                    value={contact.phone}
                                                    onChange={(e) => handleUpdateContact(contact.id, 'phone', e.target.value)}
                                                    className="p-2 bg-soft border border-border rounded-xl text-xs font-medium text-text focus:bg-card focus:border-primary"
                                                    placeholder="Direct Phone"
                                                />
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
                                Step 1 of 6 • Commercial Profile Setup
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
                        {existingParty && step < 6 && (
                            <button
                                type="button"
                                onClick={handleSubmit}
                                className="flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-xs transition cursor-pointer shadow-xs"
                            >
                                <CheckCircle2 size={16} />
                                <span>Save Changes</span>
                            </button>
                        )}
                        {step < 6 ? (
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
                                className="flex items-center gap-2 px-6 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-xs transition cursor-pointer shadow-md shadow-emerald-600/20"
                            >
                                <CheckCircle2 size={16} />
                                <span>{existingParty ? 'Save & Update Party' : 'Complete Registration'}</span>
                            </button>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default PartyWizardModal;
