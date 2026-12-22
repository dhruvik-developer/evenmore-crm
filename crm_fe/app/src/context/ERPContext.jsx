import React, { createContext, useContext, useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { AnimatePresence } from 'motion/react';
import { appAlert, appConfirm } from '../components/ui/useAsyncConfirm';
import { useAppStore } from '../stores/appStore';
import { canOpenPath, canUse } from '../utils/navAccess';
import { publishEstimates } from '../services/estimateStore';
import { formatDateDDMMYYYY, formatDisplayDateTime, getCurrentDateFormatted, getCurrentISODate, addDaysISO, toISODate, toDisplayDate } from '../utils/dateUtils';
import { formatCurrency as formatCurrencyUtil, getCurrencySymbol, getCurrencyConfig, CURRENCY_CONFIGS, DEFAULT_RATES, fetchLiveExchangeRates, setBaseCurrency, currencyDisplayLabel } from '../utils/currencyUtils';
import { calculateWarrantyCoverageStatus } from '../utils/warrantyUtils';
import { isQuotationConvertible } from '../utils/quotationDocument';
import { invoiceBaseOf, splitTotalOf } from '../utils/salesSplit';
import { isVoidPayment, hasServerNumber, openAdvanceOf } from '../utils/paymentStatus';
import { emitCrmEvent, CRM_EVENT_TYPES } from '../services/crmEventNotifications';
import {
    isBackendEnabled,
    pullAll,
    pullResource,
    PULL_ORDER,
    pushCreate,
    pushUpdate,
    pushDelete,
    pushAction,
    pushConvert,
    pullCompanyProfile,
    pushCompanyProfile,
    resetTenantData,
    isServerId,
    describeError,
    CHALLAN_TRACK_STATUSES,
} from '../services/backendSync';
import { api } from '../services/api';
import { ToastBanner } from '../components/ui/Toast';
import { inventoryService } from '../services/domainServices';
// ── [PHASE-2E.1] steel-category → HSN default map (Sweven fabrication master) ──
//   Falls back to 7216 (angles/shapes/sections) unless the category matches a known steel family.
/** The company profile before (or after) a session has read it. */
const EMPTY_COMPANY_PROFILE = Object.freeze({
    name: '',
    legalName: '',
    gstin: '',
    pan: '',
    address: '',
    addressParts: {},
    state: '',
    stateCode: '',
    phone: '',
    email: '',
});

function mapCategoryToHSN(category) {
    const cat = String(category || '').toLowerCase();
    if (cat.includes('angle') || cat.includes('channel') || cat.includes('section') || cat.includes('beam')) return '7216.32';
    if (cat.includes('pipe') || cat.includes('tube') || cat.includes('hollow')) return '7306.30';
    if (cat.includes('sheet') || cat.includes('coil') || cat.includes('plate') || cat.includes('flat')) return '7208.10';
    if (cat.includes('bar') || cat.includes('rod') || cat.includes('round')) return '7214.10';
    if (cat.includes('wire')) return '7217.10';
    if (cat.includes('table') || cat.includes('furniture')) return '9403.20';
    if (cat.includes('fastener') || cat.includes('bolt') || cat.includes('nut') || cat.includes('screw')) return '7318.15';
    if (cat.includes('fabrication') || cat.includes('fabricated')) return '7308.90';
    return '7216.99';
}

/**
 * Maps each collection to the application route that gates its permission.
 * If a user cannot open the corresponding section, requestCollection will not
 * dispatch network calls for that collection.
 */
const COLLECTION_ROUTE_MAP = {
    // Sales
    estimates: '/sales/estimates',
    salesOrders: '/sales/orders',
    quotations: '/sales/quotations',
    proformaInvoices: '/sales/proforma',
    deliveryChallans: '/sales/delivery',
    invoices: '/sales/invoices',
    paymentIns: '/sales/invoices',
    cashPaymentReceipts: '/sales/invoices',
    salesReturns: '/sales/returns',

    // Purchase
    purchaseOrders: '/purchase/orders',
    purchaseBills: '/purchase/bills',
    paymentOuts: '/purchase/bills',
    purchaseReturns: '/purchase/returns',
    expenses: '/expenses',

    // Inventory / Product Inventory
    items: '/products',
    categories: '/products',
    stockPositions: '/inventory/stock',
    transfers: '/inventory/transfers',
    locations: '/inventory/locations',
    // faultyParts: '/inventory/faulty-parts', // Hidden: Faulty Parts out of scope
    monthEndAudits: '/inventory/audits',
    inventoryMovements: '/inventory/stock',

    // Accounts
    bankAccounts: '/accounts/cash-bank',
    chartOfAccounts: '/accounts/general-ledger',
    journalEntries: '/accounts/general-ledger',
    budgets: '/accounts/reports',

    // Parties
    parties: '/parties',
    customers: '/parties/customers',
    vendors: '/parties/vendors',
};

/**
 * Collections with no screen of their own in COLLECTION_ROUTE_MAP (they are
 * read from other screens: a project's inventory tab, item forms, the sidebar
 * badge), gated on the permission their endpoint asks for. Without this they
 * were requested for every role, and a role without inventory access (Project
 * Manager, Quality Head, ...) got a 403 for each.
 */
const COLLECTION_READ_PERMISSIONS = {
    zoneRequests: 'view_inventory',
    valuationItems: 'view_inventory',
    itemTypes: ['view_inventory', 'view_masters'],
    materialGrades: ['view_inventory', 'view_masters'],
    units: ['view_inventory', 'view_masters'],
};

/**
 * The collections the server owns, and how long a failed pull is left alone
 * before a read may ask for it again.
 */
const LAZY_COLLECTION_KEYS = new Set(PULL_ORDER);
const RESOURCE_RETRY_MS = 15000;

/**
 * The value `useERP()` hands out: the context object, with a read of a
 * server-owned collection also asking for that collection.
 *
 * This is the whole of the lazy loading contract. A screen that renders
 * invoices destructures `invoices` and the request goes out; a screen that does
 * not, never pays for them. Nothing in the reading component changes — the
 * value arrives as an ordinary state update once the server answers, exactly as
 * it did when every collection was pulled at boot.
 */
function lazyCollectionView(value, request) {
    return new Proxy(value, {
        get(target, key, receiver) {
            if (typeof key === 'string' && LAZY_COLLECTION_KEYS.has(key)) request(key);
            return Reflect.get(target, key, receiver);
        },
    });
}

const ERPContext = createContext(null);
/**
 * Whether collections this screen asked for are still on their way. KPI cards
 * read it so a direct load shows a placeholder instead of a misleading 0 until
 * the data arrives (BUG-022). `null` outside the provider.
 */
const ERPHydrationContext = createContext(null);
const normalizeProformaInvoices = (pis) => {
    if (!Array.isArray(pis)) return [];
    return pis.map((pi) => {
        let paymentTerms = pi.paymentTerms;
        let paymentSchedule = pi.paymentSchedule;
        if (Array.isArray(paymentTerms)) {
            if (!paymentSchedule || paymentSchedule.length === 0) {
                paymentSchedule = paymentTerms.map((t) => ({
                    milestone: t.milestone || t.name || 'Payment Milestone',
                    pct: t.percentage ?? t.pct ?? 0,
                    amount: t.amount,
                    due: t.due || t.milestone || 'Standard Terms',
                }));
            }
            paymentTerms = paymentTerms
                .map((t) => (typeof t === 'string' ? t : `${t.percentage || t.pct || ''}% ${t.name || t.milestone || ''}`.trim()))
                .filter(Boolean)
                .join(' • ') || 'Custom Milestone Schedule';
        } else if (paymentTerms && typeof paymentTerms === 'object') {
            paymentTerms = paymentTerms.name || paymentTerms.milestone || 'Custom Terms';
        }
        return {
            ...pi,
            paymentTerms: paymentTerms || '50% Advance • 50% Before Dispatch',
            paymentSchedule: paymentSchedule || [],
        };
    });
};

export const ERPProvider = ({ children, }) => {
    const [estimates, setEstimates] = useState([]);
    const [faultyParts, setFaultyParts] = useState([]);
    const [invoices, setInvoices] = useState([]);
    const [proformaInvoices, setProformaInvoices] = useState(() => normalizeProformaInvoices([]));
    const [zoneRequests, setZoneRequests] = useState([]);
    const [customers, setCustomers] = useState([]);
    const [vendors, setVendors] = useState([]);
    const [parties, setParties] = useState([]);
    const [units, setUnits] = useState([]);
    const [categoryParts, setCategoryParts] = useState([]);
    const [itemParts, setItemParts] = useState([]);
    const [items, setItems] = useState([]);
    const [categories, setCategories] = useState([]);
    const [itemTypes, setItemTypes] = useState([]);
    const [materialGrades, setMaterialGrades] = useState([]);
    const [quotations, setQuotations] = useState([]);
    const [salesOrders, setSalesOrders] = useState([]);
    const [deliveryChallans, setDeliveryChallans] = useState([]);
    const [paymentIns, setPaymentIns] = useState([]);
    const [cashPaymentReceipts, setCashPaymentReceipts] = useState([]);
    const [salesReturns, setSalesReturns] = useState([]);
    const [purchaseOrders, setPurchaseOrders] = useState([]);
    const [purchaseBills, setPurchaseBills] = useState([]);
    const [paymentOuts, setPaymentOuts] = useState([]);
    const [purchaseReturns, setPurchaseReturns] = useState([]);
    const [expenses, setExpenses] = useState([]);
    const [locations, setLocations] = useState([]);
    const [transfers, setTransfers] = useState([]);
    const [serviceUsages, setServiceUsages] = useState([]);
    const [valuationItems, setValuationItems] = useState([]);
    const [monthEndAudits, setMonthEndAudits] = useState([]);
    const [bankAccounts, setBankAccounts] = useState([]);
    const [journalEntries, setJournalEntries] = useState([]);
    const [chartOfAccounts, setChartOfAccounts] = useState([]);
    const [budgets, setBudgets] = useState([]);
    // ── [PHASE-2C] QC quality standards master (steel: dimensional + weight + surface checks)
    const [qualityStandards, setQualityStandards] = useState([]);
    const [inventoryMovements, setInventoryMovements] = useState([]);
    const [warranties, setWarranties] = useState([]);
    const [currency, setCurrencyState] = useState(() => {
        return localStorage.getItem('evenmore_currency') || 'INR (₹)';
    });
    // Filled from /settings/company-profile/ once signed in; empty until then.
    const [companyProfile, setCompanyProfileState] = useState(EMPTY_COMPANY_PROFILE);
    // Whether this session's profile has been read (a sign-in without a page
    // reload has to read it then -- the mount-time read had no session).
    const companyProfileLoadedRef = useRef(false);
    const [liveRates, setLiveRates] = useState(DEFAULT_RATES);
    const [toastMessage, setToastMessage] = useState(null);
    const [toastType, setToastType] = useState(null);



    // ── Live backend synchronization ────────────────────────────────────
    //
    // A collection is pulled the first time something reads it, not when the
    // app boots: `useERP()` hands out a view that turns a read of `invoices`
    // into a request for invoices (see `lazyCollectionView`). Opening a screen
    // therefore costs the collections that screen shows, and the thirty
    // requests the app used to fire before the first paint are gone.
    //
    // A collection the server could not answer for is skipped rather than
    // blanked, so a partial outage degrades to stale data instead of an empty
    // screen, and the failure is retried the next time something reads it.
    const syncSettersRef = useRef(null);
    syncSettersRef.current = {
        itemTypes: setItemTypes,
        categories: setCategories,
        materialGrades: setMaterialGrades,
        units: setUnits,
        locations: setLocations,
        items: setItems,
        parties: setParties,
        customers: setCustomers,
        vendors: setVendors,
        estimates: setEstimates,
        quotations: setQuotations,
        salesOrders: setSalesOrders,
        proformaInvoices: setProformaInvoices,
        deliveryChallans: setDeliveryChallans,
        invoices: setInvoices,
        paymentIns: setPaymentIns,
        cashPaymentReceipts: setCashPaymentReceipts,
        salesReturns: setSalesReturns,
        purchaseOrders: setPurchaseOrders,
        purchaseBills: setPurchaseBills,
        paymentOuts: setPaymentOuts,
        purchaseReturns: setPurchaseReturns,
        expenses: setExpenses,
        // Registry entries that used to be pulled and then thrown away for want
        // of a setter. They now feed the screens that read them, on demand.
        transfers: setTransfers,
        serviceUsages: setServiceUsages,
        valuationItems: setValuationItems,
        monthEndAudits: setMonthEndAudits,
        inventoryMovements: setInventoryMovements,
        faultyParts: setFaultyParts,
        zoneRequests: setZoneRequests,
        bankAccounts: setBankAccounts,
        journalEntries: setJournalEntries,
        chartOfAccounts: setChartOfAccounts,
        budgets: setBudgets,
    };

    const [backendStatus, setBackendStatus] = useState({ connected: false, loading: false, lastSyncAt: null });
    const refreshInFlight = useRef(null);
    // What each key has been through: loaded once, in flight now, queued for the
    // next batch, or failed at a moment recent enough that reading it again
    // should not hammer the server.
    const loadedKeysRef = useRef(new Set());
    const inFlightKeysRef = useRef(new Set());
    const queuedKeysRef = useRef(new Set());
    const failedKeysRef = useRef(new Map());
    const flushHandleRef = useRef(null);
    // Queued keys are added during render (a read asks for its collection),
    // so this is checked when a card renders rather than held in state; the
    // `loading` flag re-renders the cards when a batch starts and ends.
    const hydrationValue = useMemo(() => ({
        loading: backendStatus.loading,
        pending: () => queuedKeysRef.current.size > 0 || inFlightKeysRef.current.size > 0,
    }), [backendStatus.loading]);

    /** Pull `keys` together and hand each collection to its setter. */
    const loadKeys = useCallback(async (keys) => {
        if (!keys.length) return {};
        keys.forEach((key) => inFlightKeysRef.current.add(key));
        setBackendStatus((prev) => (prev.loading ? prev : { ...prev, loading: true }));
        // `pullAll` keeps a few requests in flight at a time and leaves out
        // whatever the server did not answer for.
        const collections = await pullAll(keys);
        keys.forEach((key) => {
            inFlightKeysRef.current.delete(key);
            if (key in collections) {
                loadedKeysRef.current.add(key);
                failedKeysRef.current.delete(key);
                syncSettersRef.current[key]?.(collections[key]);
            } else {
                failedKeysRef.current.set(key, Date.now());
            }
        });
        const answered = Object.keys(collections).length > 0;
        setBackendStatus((prev) => ({
            connected: prev.connected || answered,
            loading: inFlightKeysRef.current.size > 0,
            lastSyncAt: answered ? new Date().toISOString() : prev.lastSyncAt,
        }));
        return collections;
    }, []);

    /**
     * Ask for a collection. This runs from the read itself, so it must be cheap,
     * must never touch state synchronously (a read happens during render) and
     * must collapse the twenty reads one page makes into a single batch.
     */
    /**
     * Whether the signed-in user may read `key` at all — the section that shows
     * it has to be one they can open. Anything else would only come back 403.
     */
    const canReadCollection = useCallback((key) => {
        const appState = useAppStore.getState();
        const currentUser = appState.currentUser;
        if (!currentUser) return false;
        const isCustomer = Boolean(
            currentUser?.isCustomer ||
            currentUser?.role?.code === 'CU' ||
            String(currentUser?.role?.name || currentUser?.role || '').toLowerCase() === 'customer'
        );
        if (isCustomer) return false;
        const granted = appState.permissions || [];
        const requiredPermission = COLLECTION_READ_PERMISSIONS[key];
        if (requiredPermission && !(currentUser.isSuperuser || currentUser.isAdmin)
            && !canUse(requiredPermission, granted)) return false;
        const requiredRoute = COLLECTION_ROUTE_MAP[key];
        return !requiredRoute || canOpenPath(requiredRoute, granted, currentUser, appState.planFeatures);
    }, []);

    const canOverrideCreditLimit = useCallback(() => {
        const appState = useAppStore.getState();
        const user = appState.currentUser;
        if (!user) return false;
        if (user.isSuperuser && !user.roleId) {
            return true;
        }
        if (typeof appState.hasPermission === 'function' && appState.hasPermission('override_credit_limit')) {
            return true;
        }
        const granted = appState.permissions || [];
        return granted.includes('override_credit_limit');
    }, []);

    /**
     * After the server refuses with CREDIT_LIMIT_EXCEEDED: `null` when `err` is
     * not a credit-limit refusal, else a Promise of `true` when an authorised
     * user explicitly chose to override, `false` otherwise (declined, or not
     * authorised).
     */
    const creditLimitPrompt = (err, what) => {
        const code = err?.payload?.code || err?.code || err?.payload?.error?.code;
        const msg = err?.payload?.message || err?.message || 'Customer credit limit exceeded.';
        if (code !== 'CREDIT_LIMIT_EXCEEDED' && !String(msg).toLowerCase().includes('credit limit')) return null;
        const serverSays = err?.payload?.payload?.canOverride;
        const allowed = typeof serverSays === 'boolean' ? serverSays : canOverrideCreditLimit();
        if (!allowed) {
            appAlert({ title: 'Credit limit exceeded', message: `${msg}\n\nYou are not authorised to override the credit limit. Ask an authorised user to approve it.` });
            return Promise.resolve(false);
        }
        return appConfirm({
            title: 'Credit limit exceeded',
            message: `${msg}\n\nOverride the credit limit and ${what}? This override is recorded against your user.`,
            confirmLabel: 'Override',
            danger: true,
        });
    };

    const requestCollection = useCallback((key) => {
        if (!isBackendEnabled()) return;
        if (!canReadCollection(key)) return;
        if (!syncSettersRef.current[key]) return;
        if (loadedKeysRef.current.has(key)
            || inFlightKeysRef.current.has(key)
            || queuedKeysRef.current.has(key)) return;
        const failedAt = failedKeysRef.current.get(key);
        if (failedAt && Date.now() - failedAt < RESOURCE_RETRY_MS) return;

        queuedKeysRef.current.add(key);
        if (flushHandleRef.current) return;
        // Out of the render pass, and late enough for the rest of this page's
        // components to add their own keys to the same batch.
        flushHandleRef.current = setTimeout(() => {
            flushHandleRef.current = null;
            const batch = [...queuedKeysRef.current];
            queuedKeysRef.current.clear();
            loadKeys(batch);
        }, 0);
    }, [loadKeys, canReadCollection]);

    /**
     * Re-read the stock collections a server-side posting changed (e.g. a PMS
     * project issuing its components or receiving finished goods), so
     * `calculateItemStock` and the stock ledger reflect the new movements.
     * Only collections already on screen are re-read.
     */
    const reloadStockCollections = useCallback(() => {
        const keys = ['inventoryMovements', 'items', 'zoneRequests']
            .filter((key) => loadedKeysRef.current.has(key) && canReadCollection(key));
        keys.forEach((key) => loadedKeysRef.current.delete(key));
        return keys.length ? loadKeys(keys) : Promise.resolve({});
    }, [loadKeys, canReadCollection]);

    /**
     * Every collection the registry covers, whether or not a screen has read it.
     *
     * Lazy loading means "what is in memory" is "what has been looked at", which
     * is right for a screen and wrong for a backup: the two callers below have
     * to see the whole database, so they pull the rest first.
     */
    const loadAllCollections = useCallback(async () => {
        if (!isBackendEnabled()) return {};
        const missing = Object.keys(syncSettersRef.current)
            .filter((key) => !loadedKeysRef.current.has(key) && canReadCollection(key));
        return missing.length ? loadKeys(missing) : {};
    }, [loadKeys, canReadCollection]);

    /** The tenant's currency and letterhead — one request, needed everywhere. */
    const loadCompanyProfile = useCallback(async () => {
        const profile = await pullCompanyProfile();
        if (!profile) return null;
        companyProfileLoadedRef.current = true;
        setCompanyProfileState((prev) => {
            const merged = { ...prev, ...profile };
            try {
                localStorage.setItem('evenmore_company_profile', JSON.stringify(merged));
            } catch (e) {}
            return merged;
        });
        // Amounts arrive already denominated in this currency, so it is the
        // base every conversion is measured from (api.md §1.6).
        setBaseCurrency(profile.currency);
        // Display in the tenant's own currency too: a stale 'INR (₹)' left in
        // localStorage (another tenant, or the default) would otherwise show
        // ₹ to a USD tenant and convert its amounts.
        if (profile.currency) {
            const label = currencyDisplayLabel(profile.currency);
            setCurrencyState(label);
            try {
                localStorage.setItem('evenmore_currency', label);
            } catch (e) {}
        }
        setBackendStatus((prev) => (prev.connected ? prev : { ...prev, connected: true }));
        return profile;
    }, []);

    /**
     * Re-read everything this tab has on screen — the "Sync now" affordance.
     * Collections nobody has looked at stay unloaded, and only what the
     * signed-in user may read is asked for.
     */
    const refreshFromBackend = useCallback(async () => {
        if (!isBackendEnabled()) {
            setBackendStatus({ connected: false, loading: false, lastSyncAt: null });
            return null;
        }
        // A second caller joins the read already running rather than starting
        // another round. Mounting twice, a sign-in in another tab and a manual
        // refresh can all arrive together.
        if (refreshInFlight.current) return refreshInFlight.current;
        const run = (async () => {
            const keys = [...new Set([
                ...loadedKeysRef.current,
                ...inFlightKeysRef.current,
                ...failedKeysRef.current.keys(),
            ])].filter(canReadCollection);
            loadedKeysRef.current.clear();
            failedKeysRef.current.clear();
            const [collections] = await Promise.all([
                keys.length ? loadKeys(keys) : Promise.resolve({}),
                loadCompanyProfile(),
            ]);
            return collections;
        })();

        refreshInFlight.current = run;
        try {
            return await run;
        } finally {
            refreshInFlight.current = null;
        }
    }, [loadKeys, loadCompanyProfile, canReadCollection]);

    /** Forget every collection — nothing here may outlive the session that read it. */
    const clearCollections = useCallback(() => {
        Object.values(syncSettersRef.current).forEach((set) => set([]));
        loadedKeysRef.current.clear();
        failedKeysRef.current.clear();
        queuedKeysRef.current.clear();
    }, []);

    useEffect(() => {
        // On mount only the company profile is read: currency formatting and the
        // letterhead are needed on every screen, and it is a single request.
        // Every collection waits to be asked for.
        if (isBackendEnabled()) {
            loadCompanyProfile();
            fetchLiveExchangeRates();
        }

        // Signing out empties the tab, so the next person to sign in here never
        // sees (or re-pulls) the previous user's data. A sign-in needs nothing
        // from here: SessionGate remounts this provider for the new user, and
        // their screens ask for exactly what they may read. (This used to
        // re-pull the previous user's collections on `evenmore:authorized` — a
        // burst of 403s for a smaller role — and on every `storage` event, which
        // fires for any localStorage write in another tab.)
        //
        // The provider is NOT remounted on a sign-in in the same tab, though:
        // the mount-time profile read above ran with no session, so without
        // this the Settings form, the incomplete-profile banner and every
        // letterhead stayed empty until a reload (QA 2026-11-26). The profile
        // of the previous tenant is dropped on sign-out for the same reason.
        const onSignedOut = () => {
            clearCollections();
            companyProfileLoadedRef.current = false;
            setCompanyProfileState(EMPTY_COMPANY_PROFILE);
        };
        const onAuthorized = () => {
            if (!companyProfileLoadedRef.current && isBackendEnabled()) loadCompanyProfile();
            if (isBackendEnabled()) fetchLiveExchangeRates();
        };
        window.addEventListener('evenmore:unauthorized', onSignedOut);
        window.addEventListener('evenmore:authorized', onAuthorized);
        return () => {
            if (flushHandleRef.current) clearTimeout(flushHandleRef.current);
            window.removeEventListener('evenmore:unauthorized', onSignedOut);
            window.removeEventListener('evenmore:authorized', onAuthorized);
        };
    }, [loadCompanyProfile, clearCollections]);

    const setCurrency = (newCurr) => {
        setCurrencyState(newCurr);
        try {
            localStorage.setItem('evenmore_currency', newCurr);
        } catch (e) {}
        showToast(`System base currency updated to ${newCurr}`);
    };

    /**
     * Save the company profile. Resolves once the server has accepted it and
     * rejects with the ApiError (field_errors for GSTIN / state / PAN) when it
     * has not, in which case the screen goes back to what the server holds.
     */
    const setCompanyProfile = async (profile) => {
        const next = { ...companyProfile, ...profile };
        setCompanyProfileState(next);
        if (!isBackendEnabled()) return next;
        // When updating only the logo (upload/remove), send just logoFileId so
        // unrelated incomplete profile fields cannot block the logo change.
        const isLogoOnly = profile && Object.keys(profile).length === 1 && 'logoFileId' in profile;
        try {
            await pushCompanyProfile(isLogoOnly ? profile : next);
        } finally {
            // Refresh isComplete / missingFields, or roll back a rejected save.
            await loadCompanyProfile();
        }
        return next;
    };

    const formatCurrency = (amount, opts = {}) => {
        return formatCurrencyUtil(amount, currency, { ...opts, customRates: liveRates });
    };

    const currencySymbol = getCurrencySymbol(currency);

    // Nothing is cached in the browser: every collection above is the server's,
    // re-read by `refreshFromBackend()` and kept current by the persist helpers.
    const showToast = (msg, opts = {}) => {
        setToastType(opts?.type || null);
        setToastMessage(msg);
        setTimeout(() => {
            setToastMessage((prev) => (prev === msg ? null : prev));
        }, 3500);
    };

    // ── Write-through persistence ───────────────────────────────────────────
    //
    // The `add*` / `update*` functions below stay synchronous: callers rely on
    // getting the new record back immediately, and the forms are built around
    // that. So a write is applied to local state first and pushed in the
    // background; when the server answers, its copy replaces the optimistic one
    // in place. That matters beyond the id — the server allocates the document
    // number and recomputes every total (api.md §1.7, §5.7), so the row the user
    // ends up looking at is the row that is actually in the database.
    //
    // Without a session these are no-ops and the app behaves exactly as it did
    // before, on local state alone.

    /** Swap an optimistic record for the server's, matching on the local id. */
    const reconcile = (setter, localId, serverRecord) => {
        setter((prev) => (
            // The server may answer with a record the list already holds (an
            // idempotent convert returning the order's existing draft): merge
            // into that row and drop the optimistic one instead of duplicating.
            serverRecord?.id && String(serverRecord.id) !== String(localId)
                && prev.some((row) => String(row.id) === String(serverRecord.id))
                ? prev
                    .filter((row) => String(row.id) !== String(localId))
                    .map((row) => (String(row.id) === String(serverRecord.id) ? { ...row, ...serverRecord, _synced: true } : row))
                : prev.map((row) => (
            row.id === localId || String(row.id) === String(localId) ? {
                ...row,
                ...serverRecord,
                salesOrderNumber: serverRecord.salesOrderNumber || row.salesOrderNumber,
                linkedSo: serverRecord.linkedSo || row.linkedSo,
                _synced: true,
            } : row
        ))));
    };

    /** Remove an optimistic row the server refused to store. */
    const dropUnsaved = (setter, localId) => {
        setter((prev) => prev.filter((row) => String(row.id) !== String(localId)));
    };

    /** Flag the row so the UI can show it never reached the database. */
    const markSyncFailure = (setter, localId, err) => {
        setter((prev) => prev.map((row) => (
            row.id === localId || String(row.id) === String(localId) ? { ...row, _synced: false, _syncError: describeError(err) } : row
        )));
    };

    /**
     * Persist a newly created record.
     *
     * @param key      resource name in `backendSync.RESOURCES`
     * @param record   the record already pushed into local state
     * @param setter   that collection's `setState`
     * @param options  `also` — extra collections holding the same record under
     *                 the same local id (a party is mirrored into `customers`
     *                 or `vendors`), reconciled with the same server row.
     */
    const persistCreate = (key, record, setter, { also = [], onServer, onError } = {}) => {
        if (!isBackendEnabled() || !record?.id) return record;
        pushCreate(key, record)
            .then((serverRecord) => {
                if (!serverRecord) return;
                reconcile(setter, record.id, serverRecord);
                also.forEach(({ setter: otherSetter, map }) => {
                    reconcile(otherSetter, record.id, map ? map(serverRecord) : serverRecord);
                });
                onServer?.(serverRecord);
            })
            .catch((err) => {
                console.warn(`[ERP] could not save ${key}:`, err);
                // Never keep a record the server refused: it looked saved but
                // was not (QA 2026-11-26). Drop it and reload server state so
                // any local side effects (balances, stock) are undone too.
                dropUnsaved(setter, record.id);
                also.forEach(({ setter: otherSetter }) => dropUnsaved(otherSetter, record.id));
                showToast(`Not saved — ${describeError(err)}`);
                onError?.(err, describeError(err));
                refreshFromBackend();
            });
        return record;
    };

    /**
     * Persist a field update. Skipped for records that only ever existed
     * locally (a non-UUID id would 404).
     */
    const persistUpdate = (key, id, updates, setter, { also = [] } = {}) => {
        if (!isBackendEnabled() || !isServerId(id)) return Promise.resolve();
        return pushUpdate(key, id, updates)
            .then((serverRecord) => {
                if (serverRecord && setter) reconcile(setter, id, serverRecord);
                also.forEach(({ setter: otherSetter, map }) => {
                    if (serverRecord && otherSetter) reconcile(otherSetter, id, map ? map(serverRecord) : serverRecord);
                });
                return serverRecord;
            })
            .catch((err) => {
                console.warn(`[ERP] could not update ${key}:`, err);
                if (setter) markSyncFailure(setter, id, err);
                showToast(`Change not saved to server — ${describeError(err)}`);
                throw err;
            });
    };

    const persistDelete = (key, id) => {
        if (!isBackendEnabled() || !isServerId(id)) return Promise.resolve();
        return pushDelete(key, id).catch((err) => {
            console.warn(`[ERP] could not delete ${key}:`, err);
            showToast(`Delete not saved to server — ${describeError(err)}`);
            throw err;
        });
    };

    /**
     * Persist a state change that the server models as an action rather than a
     * field edit (`/cancel/`, `/track/`, …) — posted documents are read-only
     * there, so a PATCH would be refused.
     */
    const persistAction = (key, id, action, data, setter, what, { also = [] } = {}) => {
        if (!isBackendEnabled() || !isServerId(id)) return Promise.resolve();
        return pushAction(key, id, action, data)
            .then((serverRecord) => {
                if (serverRecord && setter) reconcile(setter, id, serverRecord);
                also.forEach(({ setter: otherSetter, map }) => {
                    if (serverRecord && otherSetter) reconcile(otherSetter, id, map ? map(serverRecord) : serverRecord);
                });
                return serverRecord;
            })
            .catch((err) => {
                console.warn(`[ERP] ${key} ${action} failed:`, err);
                showToast(`${what} not saved to server — ${describeError(err)}`);
                throw err;
            });
    };

    /**
     * Persist a record through a server workflow instead of a plain create — a
     * pipeline conversion, or create-then-dispatch. `run` makes the calls and
     * resolves to the server's copy of the row held locally under `localId`.
     */
    const persistVia = (setter, localId, what, run) => {
        if (!isBackendEnabled()) return;
        run()
            .then((serverRecord) => {
                if (serverRecord) reconcile(setter, localId, serverRecord);
            })
            .catch((err) => {
                console.warn(`[ERP] could not save ${what}:`, err);
                dropUnsaved(setter, localId);
                showToast(`${what} not saved — ${describeError(err)}`);
                refreshFromBackend();
            });
    };

    /**
     * Order lines to hand to `/sales/orders/{id}/convert-to-*`, or `null` when
     * the order or any line exists only locally — the server can then only be
     * given a plain create, without the line-level link that tracks fulfilment.
     */
    const orderConversionLines = (order, lines, basis = 'dispatch') => {
        if (!order || !isServerId(order.id)) return null;
        const orderLines = new Map((order.items || order.lineItems || []).map((l) => [String(l.id), l]));
        if (!(lines || []).every((l) => isServerId(l.id) && orderLines.has(String(l.id)))) return null;
        const picked = (lines || []).map((l) => {
            // Never ask for more than the order still has open — the server
            // refuses over-dispatch / over-invoicing and would reject the lot.
            const src = orderLines.get(String(l.id));
            const ordered = Number(src.orderedQty ?? src.qty) || 0;
            const done = Number(basis === 'invoice' ? src.invoicedQty : src.deliveredQty) || 0;
            const qty = Math.min(Number(l.qty) || 0, Math.max(0, ordered - done));
            const serials = l.selectedSerials || l.serialNumbers || (l.serialNumber ? [l.serialNumber] : []);
            return { lineId: l.id, qty, ...(serials.length ? { serials: serials.slice(0, qty) } : {}) };
        }).filter((l) => l.qty > 0);
        return picked.length ? picked : null;
    };

    /**
     * Erase this tenant's business data on the server and start the app over
     * on the empty database. A full reload is what guarantees no screen or
     * module store is still holding rows that no longer exist.
     */
    const resetBusinessData = async () => {
        if (!isBackendEnabled()) {
            showToast('Sign in to reset data.');
            return false;
        }
        try {
            await resetTenantData();
        } catch (err) {
            console.error('Failed to reset data:', err);
            showToast(`Could not reset data — ${describeError(err)}`);
            return false;
        }
        showToast('All business data erased. Reloading…');
        setTimeout(() => window.location.reload(), 800);
        return true;
    };

    // ---------------- DOMAIN QUERIES ----------------
    const getItemMovements = (itemIdOrSku) => {
        return inventoryMovements.filter((m) => m.itemId === itemIdOrSku || m.itemSku?.toLowerCase() === itemIdOrSku.toLowerCase());
    };
    const calculateItemStock = (itemIdOrSku, locationId = null) => {
        // The movement ledger is a lazy collection, loaded when a screen reads
        // it; this helper reads it from the closure, so ask for it here (Stock
        // Position showed opening = on hand and inward/outward 0 without it).
        requestCollection('inventoryMovements');
        const item = items.find((i) => i.id === itemIdOrSku || i.sku?.toLowerCase() === itemIdOrSku.toLowerCase());
        const targetId = item?.id || itemIdOrSku;
        const targetSku = item?.sku || itemIdOrSku;
        // Sum all movements for this item (optionally filtered by location)
        const targetLoc = locationId ? locations.find(l => l.id === locationId) : null;
        const locName = targetLoc?.name || locationId;
        const moves = inventoryMovements.filter((m) => {
            const matchesItem = m.itemId === targetId || (m.itemSku && String(m.itemSku ?? '').toLowerCase() === targetSku.toLowerCase());
            if (!matchesItem) return false;
            if (locationId) {
                return m.locationId === locationId || m.location === locationId || m.locationName === locName || m.location === locName;
            }
            return true;
        });
        let netMovementQty = 0;
        let openingStock = 0;
        let totalInward = 0;
        let totalOutward = 0;
        moves.forEach((m) => {
            // [PHASE-2A] For weight-based items (steel by kg) prefer the weighed quantity —
            //   stock on hand then reflects actual kg received on the weighbridge.
            let qty = 0;
            if (item?.isWeightItem && m.weighedQty !== undefined && m.weighedQty !== null) {
                qty = Number(m.weighedQty) || 0;
            } else {
                qty = Number(m.quantity) || 0;
            }
            netMovementQty += qty;

            const isOpening = m.type === 'OPENING_STOCK' || (m.type === 'ADJUSTMENT' && String(m.notes || '').toLowerCase().includes('opening'));
            if (isOpening) {
                openingStock += qty;
            } else if (qty > 0) {
                totalInward += qty;
            } else if (qty < 0) {
                totalOutward += Math.abs(qty);
            }
        });
        // Count damaged parts
        const damagedMoves = moves.filter((m) => m.type === 'FAULTY');
        const totalDamaged = damagedMoves.reduce((acc, m) => acc + Math.abs(m.quantity), 0);
        // V2 Phase 7: REWORK_OUT moves stock out of on-hand into In Rework;
        // REWORK_IN brings it back (rejected qty then leaves again as SCRAP).
        const inRework = Math.max(0, moves.reduce((acc, m) => {
            if (m.type === 'REWORK_OUT') return acc + Math.abs(Number(m.quantity) || 0);
            if (m.type === 'REWORK_IN') return acc - Math.abs(Number(m.quantity) || 0);
            return acc;
        }, 0));
        // Sum open reservations from Sales Orders in 'Confirmed' / 'Packing' / 'Dispatched' (Draft orders do not reserve stock)
        let reservedQty = 0;
        salesOrders.forEach((so) => {
            const stage = so.stage || so.status;
            if (stage && stage !== 'Draft' && stage !== 'Delivered' && stage !== 'Invoiced' && stage !== 'Cancelled') {
                if (so.items && Array.isArray(so.items)) {
                    so.items.forEach((line) => {
                        const lineMatches = (line.itemId && String(line.itemId) === String(targetId)) ||
                            (line.itemSku && targetSku && String(line.itemSku).toLowerCase() === String(targetSku).toLowerCase()) ||
                            (line.sku && targetSku && String(line.sku).toLowerCase() === String(targetSku).toLowerCase()) ||
                            (line.name && item?.name && String(line.name).trim().toLowerCase() === String(item?.name).trim().toLowerCase());
                        if (lineMatches) {
                            const openLineQty = Math.max(0, (Number(line.qty) || 0) - (Number(line.dispatchedQty || line.deliveredQty || 0)));
                            reservedQty += openLineQty;
                        }
                    });
                }
            }
        });
        const hasOpeningMove = moves.some((m) => m.type === 'OPENING_STOCK' || (m.type === 'ADJUSTMENT' && String(m.notes || '').toLowerCase().includes('opening')));
        const isItemDefaultLoc = !locationId || (item && (
            item.defaultLocationId === locationId ||
            item.locationId === locationId ||
            item.location === locationId ||
            item.location === locName
        ));
        const itemOnHand = Number(item?.onHandQty ?? item?.availableQty ?? item?.stock ?? item?.onHand ?? 0);
        const baseStock = (!hasOpeningMove && item && isItemDefaultLoc)
            ? (itemOnHand - totalInward + totalOutward)
            : 0;
        const onHand = moves.length > 0 ? (openingStock + baseStock + totalInward - totalOutward) : (isItemDefaultLoc ? itemOnHand : 0);
        if (moves.length === 0 && onHand > 0) {
            openingStock = onHand;
        }
        const available = Math.max(0, onHand - reservedQty);
        return {
            onHand,
            reserved: reservedQty,
            damaged: totalDamaged,
            inRework,
            available,
            openingStock,
            totalInward,
            totalOutward,
        };
    };
    const checkInventoryAvailability = (lineItems, sourceSoId = null) => {
        if (items.length === 0 && typeof requestCollection === 'function') {
            requestCollection('items');
        }
        const missing = [];
        (lineItems || []).forEach((line) => {
            const targetSku = line.sku || line.itemSku;
            const targetName = (line.name || line.description || '').trim().toLowerCase();
            const item = items.find((i) =>
                (line.itemId && String(i.id) === String(line.itemId)) ||
                (targetSku && String(i.sku || '').toLowerCase() === String(targetSku).toLowerCase()) ||
                (targetName && String(i.name || '').trim().toLowerCase() === targetName)
            );
            const isService = item?.itemKind === 'Service' || item?.type === 'Service' || line.itemKind === 'Service';
            if (isService) return;

            const targetId = item?.id || line.itemId || targetSku;
            if (!targetId && !targetName) return;

            const stock = calculateItemStock(targetId);
            let ownSoReserved = 0;
            if (sourceSoId) {
                const so = salesOrders.find((o) => String(o.id) === String(sourceSoId) || String(o.orderNumber) === String(sourceSoId));
                const stage = so?.stage || so?.status;
                if (so && stage !== 'Delivered' && stage !== 'Invoiced' && stage !== 'Cancelled' && stage !== 'Draft') {
                    const soLine = (so.items || so.lineItems || []).find((l) =>
                        (l.id && (String(l.id) === String(line.id) || String(l.id) === String(line.salesOrderLineId))) ||
                        (l.itemId && String(l.itemId) === String(targetId)) ||
                        (l.sku && targetSku && String(l.sku).toLowerCase() === String(targetSku).toLowerCase()) ||
                        (l.itemSku && targetSku && String(l.itemSku).toLowerCase() === String(targetSku).toLowerCase()) ||
                        (l.name && targetName && String(l.name).trim().toLowerCase() === targetName) ||
                        (l.description && targetName && String(l.description).trim().toLowerCase() === targetName)
                    );
                    if (soLine) {
                        const ord = Number(soLine.orderedQty ?? soLine.qty ?? 0);
                        const del = Number(soLine.deliveredQty ?? soLine.dispatchedQty ?? 0);
                        ownSoReserved = Math.max(0, ord - del);
                    }
                }
            }
            const onHand = Number(stock.onHand || item?.onHandQty || item?.stock || 0);
            const available = Math.max(0, Number(stock.available || item?.availableQty || 0) + ownSoReserved);
            const reqQty = Number(line.qty ?? line.dispatchedQty ?? line.orderedQty ?? 1);
            if (reqQty > 0 && (onHand <= 0 || available < reqQty)) {
                missing.push({
                    itemId: targetId,
                    name: item?.name || line.name || line.description || targetSku || 'Item',
                    sku: item?.sku || targetSku || '',
                    available: Math.max(0, Math.min(onHand, available)),
                    onHand,
                    required: reqQty,
                    deficit: Math.max(0, reqQty - Math.max(0, Math.min(onHand, available))),
                });
            }
        });
        return missing;
    };
    const getCustomerLedger = (customerIdOrName) => {
        const cust = customers.find((c) => c.id === customerIdOrName || String(c.name ?? '').toLowerCase() === customerIdOrName.toLowerCase());
        const custName = cust?.name || customerIdOrName;
        const entries = [];
        // 1. Invoices (Debit - increases customer balance / AR)
        invoices.forEach((inv) => {
            if (inv.status === 'Draft' || inv.status === 'Cancelled' || inv.finalized === false) return;
            if (inv.customer?.toLowerCase() === custName.toLowerCase() || (cust && inv.customerId === cust.id)) {
                entries.push({
                    id: `led-inv-${inv.id}`,
                    date: inv.date,
                    type: 'Sales Invoice',
                    reference: inv.invoiceNumber,
                    description: `Invoice ${inv.invoiceNumber} - ${inv.items?.[0]?.description || 'General Merchandise'}`,
                    debit: inv.total,
                    credit: 0,
                    balance: 0,
                });
            }
        });
        // 2. Payments (Credit - decreases AR)
        paymentIns.forEach((p) => {
            if (p.status === 'Cancelled' || p.status === 'Voided') return;
            if (p.customer?.toLowerCase() === custName.toLowerCase() || (cust && p.customerId === cust.id)) {
                const isWithoutBill = p.paymentType === 'WITHOUT_BILL';
                entries.push({
                    id: `led-pay-${p.id}`,
                    date: p.date,
                    type: isWithoutBill ? 'Cash Receipt' : 'With-Bill Pay',
                    reference: isWithoutBill
                        ? (p.cashReceipt?.receiptNumber || p.receiptNumber || '')
                        : (p.paymentNumber || p.receiptNumber || ''),
                    description: isWithoutBill
                        ? `Cash Receipt (Without Bill) - ${p.description || p.reference || 'Cash Settlement'}`
                        : `Settlement against ${p.invoiceNumber || 'Invoice'} via ${p.mode || 'Bank'} (${p.reference || 'Ref'})`,
                    debit: 0,
                    credit: Number(p.amount) || 0,
                    balance: 0,
                });
            }
        });
        // Also capture any cashPaymentReceipts not already represented in paymentIns
        cashPaymentReceipts.forEach((r) => {
            if (r.status === 'CANCELLED' || r.status === 'VOIDED') return;
            const alreadyIn = paymentIns.some((p) => p.receiptNumber === r.receiptNumber || p.id === r.paymentId);
            if (!alreadyIn && (r.customer?.toLowerCase() === custName.toLowerCase() || (cust && r.customerId === cust.id))) {
                entries.push({
                    id: `led-cpr-${r.id}`,
                    date: r.date,
                    type: 'Cash Receipt',
                    reference: r.receiptNumber || '',
                    description: `Cash Receipt (Without Bill) - ${r.description || r.referenceNumber || 'Cash Settlement'}`,
                    debit: 0,
                    credit: Number(r.amount) || 0,
                    balance: 0,
                });
            }
        });
        // 3. Sales Returns / Credit Notes (Credit - decreases AR)
        salesReturns.forEach((sr) => {
            if (sr.status === 'Cancelled' || sr.status === 'Voided') return;
            if (sr.customer?.toLowerCase() === custName.toLowerCase() || (cust && sr.customerId === cust.id)) {
                entries.push({
                    id: `led-sr-${sr.id}`,
                    date: sr.date,
                    type: 'Credit Note',
                    reference: sr.returnNumber,
                    description: `Credit Note for Return against ${sr.invoiceRef || 'Invoice'}: ${sr.reason}`,
                    debit: 0,
                    credit: sr.amount,
                    balance: 0,
                });
            }
        });
        // Sort entries chronologically
        entries.sort((a, b) => (a.date > b.date ? 1 : -1));
        // Calculate running balance starting from opening balance
        let runningBalance = -Math.abs(Number(cust?.openingBalance || cust?.opening_balance || 0));
        return entries.map((entry) => {
            runningBalance += entry.debit - entry.credit;
            return {
                ...entry,
                balance: runningBalance,
            };
        });
    };
    const getVendorLedger = (vendorIdOrName) => {
        const vend = vendors.find((v) => v.id === vendorIdOrName || String(v.name ?? '').toLowerCase() === vendorIdOrName.toLowerCase());
        const vendName = vend?.name || vendorIdOrName;
        const entries = [];
        // 1. Purchase Bills (Credit - increases AP liability)
        purchaseBills.forEach((b) => {
            if (b.status === 'Draft' || b.status === 'Cancelled') return;
            if (b.vendor?.toLowerCase() === vendName.toLowerCase() || (vend && b.vendorId === vend.id)) {
                entries.push({
                    id: `led-bill-${b.id}`,
                    date: b.date || b.billDate,
                    type: 'Vendor Bill',
                    reference: b.billNumber,
                    description: `Bill ${b.billNumber} from ${b.vendor}`,
                    debit: 0,
                    credit: b.total || b.amount,
                    balance: 0,
                });
            }
        });
        // 2. Payments (Debit - decreases AP liability)
        paymentOuts.forEach((p) => {
            if (p.status === 'Cancelled' || p.status === 'Voided') return;
            if (p.vendor?.toLowerCase() === vendName.toLowerCase() || (vend && p.vendorId === vend.id)) {
                entries.push({
                    id: `led-pout-${p.id}`,
                    date: p.date,
                    type: 'Payment Out',
                    reference: p.voucherNumber,
                    description: `Disbursement via ${p.mode || 'ACH'} (${p.reference || 'Ref'})`,
                    debit: p.amount,
                    credit: 0,
                    balance: 0,
                });
            }
        });
        // 3. Purchase Returns / Debit Notes (Debit - decreases AP liability)
        purchaseReturns.forEach((pr) => {
            if (pr.status === 'Cancelled' || pr.status === 'Voided') return;
            if (pr.vendor?.toLowerCase() === vendName.toLowerCase() || (vend && pr.vendorId === vend.id)) {
                entries.push({
                    id: `led-pr-${pr.id}`,
                    date: pr.date,
                    type: 'Debit Note',
                    reference: pr.debitNoteNumber,
                    description: `Debit Note for Supplier Return: ${pr.reason}`,
                    debit: pr.amount,
                    credit: 0,
                    balance: 0,
                });
            }
        });
        // Sort chronologically
        entries.sort((a, b) => (a.date > b.date ? 1 : -1));
        // Calculate running balance (Liability = Credit - Debit) starting from opening advance (-liability)
        let runningBalance = -Math.abs(Number(vend?.openingBalance || vend?.opening_balance || 0));
        return entries.map((entry) => {
            runningBalance += entry.credit - entry.debit;
            return {
                ...entry,
                balance: runningBalance,
            };
        });
    };
    const getInvoiceOutstanding = (invoiceIdOrNum) => {
        if (!invoiceIdOrNum) return { total: 0, taxableAmount: 0, gst: 0, paid: 0, paidAgainstInvoice: 0, withoutBillCash: 0, totalReceived: 0, balanceDue: 0, outstanding: 0, status: 'Unpaid' };
        const query = String(invoiceIdOrNum).toLowerCase();
        const inv = invoices.find((i) => i?.id === invoiceIdOrNum || (i?.invoiceNumber && String(i.invoiceNumber ?? '').toLowerCase() === query));
        if (!inv)
            return { total: 0, taxableAmount: 0, gst: 0, paid: 0, paidAgainstInvoice: 0, withoutBillCash: 0, totalReceived: 0, balanceDue: 0, outstanding: 0, status: 'Unpaid' };
        
        const isCancelledStatus = (st) => {
            const s = String(st || '').toUpperCase();
            return s === 'CANCELLED' || s === 'VOIDED';
        };

        // All with-bill payments targeting this invoice
        const allWithBillForInv = paymentIns.filter((p) => 
            p.paymentType !== 'WITHOUT_BILL' &&
            (p.invoiceId === inv.id || (p.invoiceNumber && inv.invoiceNumber && String(p.invoiceNumber ?? '').toLowerCase() === String(inv.invoiceNumber ?? '').toLowerCase()) ||
             (Array.isArray(p.allocations) && p.allocations.some(a => (a.invoiceId === inv.id || a.documentId === inv.id))))
        );

        // Only active (non-cancelled / non-voided) payments
        const activeWithBillPayments = allWithBillForInv.filter((p) => !isCancelledStatus(p.status));

        const summedFromPayments = activeWithBillPayments.reduce((acc, p) => {
            if (Array.isArray(p.allocations) && p.allocations.length > 0) {
                const matchedAlloc = p.allocations.find(a => a.invoiceId === inv.id || a.documentId === inv.id);
                if (matchedAlloc) {
                    return acc + (Number(matchedAlloc.amount) || 0);
                }
            }
            if (p.invoiceId === inv.id || (p.invoiceNumber && inv.invoiceNumber && String(p.invoiceNumber ?? '').toLowerCase() === String(inv.invoiceNumber ?? '').toLowerCase())) {
                return acc + (Number(p.amount) || 0);
            }
            return acc;
        }, 0);

        let paidAgainstInvoice;
        if (allWithBillForInv.length > 0) {
            // When payment records exist for this invoice, the sum of active payments is authoritative.
            paidAgainstInvoice = summedFromPayments;
        } else {
            // Fallback when payments were not tracked in paymentIns
            paidAgainstInvoice = Number(inv.amount_paid ?? inv.paidAmount ?? inv.amountPaid ?? 0);
        }

        // Active Without-Bill cash received for this invoice
        const activeCashReceipts = cashPaymentReceipts.filter((r) => 
            !isCancelledStatus(r.status) &&
            (r.invoiceId === inv.id || (r.invoiceNumber && inv.invoiceNumber && String(r.invoiceNumber).toLowerCase() === String(inv.invoiceNumber).toLowerCase()) ||
             (r.description && (r.description.includes(inv.id) || (inv.invoiceNumber && r.description.includes(inv.invoiceNumber)))))
        );
        const activeWithoutBillPayments = paymentIns.filter((p) => 
            !isCancelledStatus(p.status) && 
            p.paymentType === 'WITHOUT_BILL' &&
            (p.invoiceId === inv.id || (p.invoiceNumber && inv.invoiceNumber && String(p.invoiceNumber ?? '').toLowerCase() === String(inv.invoiceNumber ?? '').toLowerCase()))
        );
        const withoutBillCash = activeCashReceipts.length > 0 
            ? activeCashReceipts.reduce((acc, r) => acc + (Number(r.amount) || 0), 0)
            : activeWithoutBillPayments.reduce((acc, p) => acc + (Number(p.amount) || 0), 0);

        const total = Number(inv.total || inv.grandTotal || 0);
        const taxableAmount = Number(inv.taxableValue || inv.taxable_value || inv.subtotal || 0);
        const gst = Number(inv.totalTax || inv.total_tax || ((inv.cgst || 0) + (inv.sgst || 0) + (inv.igst || 0)) || Math.max(0, total - taxableAmount));
        
        // Active credit allocations on this invoice
        let appliedCredit = 0;
        if (Array.isArray(inv.creditAllocations) && inv.creditAllocations.length > 0) {
            appliedCredit = inv.creditAllocations
                .filter((c) => {
                    if (c.deleted_at || c.deletedAt) return false;
                    if (c.paymentId || c.payment) {
                        const pId = c.paymentId || c.payment;
                        const p = paymentIns.find((item) => item.id === pId);
                        if (p && isCancelledStatus(p.status)) return false;
                    }
                    if (c.sourceReference || c.source_reference) {
                        const ref = c.sourceReference || c.source_reference;
                        const r = cashPaymentReceipts.find((item) => item.receiptNumber === ref || item.referenceNumber === ref);
                        if (r && isCancelledStatus(r.status)) return false;
                    }
                    return true;
                })
                .reduce((s, c) => s + Number(c.allocatedAmount || c.allocated_amount || 0), 0);
        } else {
            appliedCredit = Number(inv.appliedCredit ?? inv.creditApplied ?? 0);
        }

        // Cash receipts settle the invoice's cash portion, never the GST invoice;
        // only cash applied as a credit allocation reduces the GST due.
        const effectiveCreditOrCash = appliedCredit;
        const totalSettled = paidAgainstInvoice + effectiveCreditOrCash;
        const balanceDue = Math.max(0, Math.round((total - totalSettled) * 100) / 100);
        const outstanding = balanceDue;
        const totalReceived = paidAgainstInvoice + withoutBillCash;

        let status = 'Unpaid';
        if (balanceDue <= 0.01) {
            status = 'Paid';
        }
        else if (totalSettled > 0) {
            status = 'Partially Paid';
        }
        else {
            status = inv.status === 'Overdue' ? 'Overdue' : (inv.status === 'Draft' ? 'Draft' : 'Unpaid');
        }

        const cashAmt = inv.cashAmount !== undefined ? Number(inv.cashAmount) : withoutBillCash;
        const formalAmt = inv.formalInvoiceAmount !== undefined ? Number(inv.formalInvoiceAmount) : total;
        // The split is pre-GST: base + cash = total sales value; GST rides on the base only.
        const formalBase = invoiceBaseOf(inv);
        const totalSales = splitTotalOf({ ...inv, cashAmount: cashAmt });
        const totalAlloc = Math.round((formalBase + cashAmt) * 100) / 100;
        const remaining = Math.max(0, Math.round((totalSales - totalAlloc) * 100) / 100);

        // The server derives these; locally, cash beyond the cash portion was
        // applied as credit, so it is capped at the cash amount.
        const cashCollected = inv.cashCollected !== undefined
            ? Number(inv.cashCollected)
            : Math.min(Number(inv.cashAmount) || 0, withoutBillCash);
        const cashDue = isCancelledStatus(inv.status)
            ? 0
            : (inv.cashDue !== undefined
                ? Number(inv.cashDue)
                : Math.max(0, Math.round(((Number(inv.cashAmount) || 0) - cashCollected) * 100) / 100));

        return {
            total, 
            taxableAmount, 
            gst, 
            paid: paidAgainstInvoice, 
            paidAgainstInvoice, 
            appliedCredit: effectiveCreditOrCash,
            creditApplied: effectiveCreditOrCash,
            withoutBillCash, 
            totalReceived, 
            balanceDue, 
            remainingDue: balanceDue,
            outstanding, 
            status,
            totalSalesValue: totalSales,
            formalInvoiceAmount: formalAmt,
            formalBaseAmount: formalBase,
            cashAmount: cashAmt,
            totalAllocated: totalAlloc,
            remaining,
            cashCollected,
            cashDue,
        };
    };
    const getBillOutstanding = (billIdOrNum) => {
        if (!billIdOrNum) return { total: 0, paid: 0, balanceDue: 0, status: 'Unpaid' };
        const query = String(billIdOrNum).toLowerCase();
        const bill = purchaseBills.find((b) => b?.id === billIdOrNum || (b?.billNumber && String(b.billNumber ?? '').toLowerCase() === query));
        if (!bill)
            return { total: 0, paid: 0, balanceDue: 0, status: 'Unpaid' };
        const total = Number(bill.total || bill.amount || 0);
        const hasTds = Number(bill.tdsAmount) > 0;
        const netPayable = hasTds ? Number(bill.netPayable ?? (total - Number(bill.tdsNetAmount || 0))) : total;
        const statusFor = (balanceDue, paid) => {
            if (balanceDue <= 0.01) return 'Paid';
            if (paid > 0) return 'Partially Paid';
            return bill.status === 'Overdue' ? 'Overdue' : 'Unpaid';
        };
        const shape = (paid, balanceDue) => {
            const status = statusFor(balanceDue, paid);
            // TDS spec Module 6: a bill carrying TDS also reports its net payable.
            return hasTds
                ? { total, paid, balanceDue, status, netPayable, tdsAmount: Number(bill.tdsAmount) }
                : { total, paid, balanceDue, status };
        };
        // Owner decision 2 (2026-12-01): a bill the server has computed uses the
        // server's figures -- amount paid and balance due exclude cancelled
        // payments and reversed allocations, and are net of TDS. (Optimistic
        // local updates write the same two fields until the next refresh.)
        if (bill._synced && hasServerNumber(bill.balanceDue) && hasServerNumber(bill.paidAmount ?? bill.amountPaid)) {
            const paid = Math.round(Number(bill.paidAmount ?? bill.amountPaid) * 100) / 100;
            const balanceDue = Math.max(0, Math.round(Number(bill.balanceDue) * 100) / 100);
            return shape(paid, balanceDue);
        }
        // Fallback for a bill the server has not computed yet (an unsynced local
        // bill): the client sum of its payments, never counting a cancelled one.
        const billNumLower = bill.billNumber ? String(bill.billNumber ?? '').toLowerCase() : '';
        const relatedPayments = paymentOuts.filter((p) => !isVoidPayment(p) && (
            (bill.id && (p.billId === bill.id || p.linkedBillId === bill.id)) ||
            (billNumLower && p.billNumber && String(p.billNumber).toLowerCase() === billNumLower) ||
            (p.allocations && p.allocations.some(a => a.document_id === bill.id || a.documentId === bill.id))
        ));
        const serverPaid = Number(bill.paidAmount ?? bill.amountPaid ?? 0);
        const paymentsPaid = relatedPayments.reduce((acc, p) => acc + (Number(p.amount) || 0), 0);
        if (hasTds) {
            const tdsPaid = Math.max(serverPaid, paymentsPaid);
            return shape(tdsPaid, Math.max(0, Math.round((netPayable - tdsPaid) * 100) / 100));
        }
        const derivedPaidFromBalance = (bill.balanceDue !== undefined && bill.balanceDue !== null && Number(bill.balanceDue) < total)
            ? Math.max(0, total - Number(bill.balanceDue))
            : 0;
        const paid = Math.max(serverPaid, paymentsPaid, derivedPaidFromBalance);
        return shape(paid, Math.max(0, Math.round((total - paid) * 100) / 100));
    };
    // ---------------- INVENTORY MOVEMENT ENGINE ----------------
    const recordMovement = (mov) => {
        const newMovement = {
            id: mov.id || `mov-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            itemId: mov.itemId,
            itemSku: mov.itemSku,
            itemName: mov.itemName,
            locationId: mov.locationId || 'loc-1',
            locationName: mov.locationName || '',
            type: mov.type,
            quantity: mov.quantity,
            unitCost: mov.unitCost || 0,
            referenceType: mov.referenceType,
            referenceId: mov.referenceId,
            referenceNumber: mov.referenceNumber,
            sourceDocumentType: mov.sourceDocumentType || mov.referenceType,
            sourceDocumentId: mov.sourceDocumentId || mov.referenceId,
            originalMovementId: mov.originalMovementId || null,
            reversalMovementId: mov.reversalMovementId || null,
            batchNumber: mov.batchNumber || null,
            serials: Array.isArray(mov.serials) ? mov.serials : (mov.selectedSerials || []),
            uom: mov.uom || '',
            date: mov.date || getCurrentDateFormatted(),
            notes: mov.notes || '',
        };
        setInventoryMovements((prev) => [newMovement, ...prev]);
        // Also update physical availableQty in InventoryItem state
        setItems((prev) => prev.map((item) => {
            if (item.id === newMovement.itemId || (newMovement.itemSku && item.sku?.toLowerCase() === newMovement.itemSku?.toLowerCase())) {
                const currentAvail = Number(item.availableQty ?? item.stock ?? item.onHand ?? item.onHandQty ?? 0) || 0;
                const newAvailable = Math.max(0, currentAvail + Number(newMovement.quantity || 0));
                let newStatus = item.status;
                const rLevel = Number(item.reorderLevel ?? item.reorder_level ?? 5) || 5;
                if (newAvailable <= rLevel / 2) {
                    newStatus = 'Critical';
                }
                else if (newAvailable <= rLevel) {
                    newStatus = 'Low Stock';
                }
                else {
                    newStatus = 'Optimal';
                }
                return {
                    ...item,
                    availableQty: newAvailable,
                    stock: newAvailable,
                    onHand: newAvailable,
                    onHandQty: newAvailable,
                    status: newStatus,
                };
            }
            return item;
        }));
        return newMovement;
    };
    // ---------------- ACTIONS & TRANSACTIONS ----------------
    const addFaultyPart = (newPart) => {
        const part = {
            id: `fp-${Date.now()}`,
            rmaNumber: newPart.rmaNumber ||
                `RMA-2026-${Math.floor(1000 + Math.random() * 9000)}`,
            date: newPart.date || getCurrentDateFormatted(),
            product: newPart.product || 'Unknown Hardware Item',
            sku: newPart.sku || '',
            serialNumber: newPart.serialNumber || '',
            qty: newPart.qty || 1,
            vendor: newPart.vendor || '',
            status: 'Reported',
            notes: newPart.notes || '',
            initiatedBy: newPart.initiatedBy || '',
            timeline: [
                {
                    id: 'tl-1',
                    title: 'Fault Reported',
                    timestamp: `${newPart.date || getCurrentDateFormatted()} • Just now`,
                    description: newPart.notes || '',
                    status: 'completed',
                },
                {
                    id: 'tl-2',
                    title: 'Ship to Vendor',
                    timestamp: 'Pending Action',
                    status: 'current',
                    actionLabel: 'Mark as Shipped',
                    actionType: 'ship',
                },
                {
                    id: 'tl-3',
                    title: 'Vendor Assessment',
                    status: 'future',
                },
                {
                    id: 'tl-4',
                    title: 'Replacement / Credit',
                    status: 'future',
                },
            ],
        };
        setFaultyParts((prev) => [part, ...prev]);
        // Record FAULTY movement (removes from active stock)
        const targetItem = items.find((i) => i.sku?.toLowerCase() === part.sku?.toLowerCase() || i.name === part.product);
        if (targetItem) {
            recordMovement({
                itemId: targetItem.id,
                itemSku: targetItem.sku,
                itemName: targetItem.name,
                type: 'FAULTY',
                quantity: -part.qty,
                unitCost: targetItem.costPrice,
                referenceType: 'FaultyPart',
                referenceId: part.id,
                referenceNumber: part.rmaNumber,
                notes: `RMA Defect: ${part.notes}`,
            });
        }
        showToast(`RMA case ${part.rmaNumber} initiated.`);
        return part;
    };
    const updateFaultyPartStatus = (id, newStatus) => {
        setFaultyParts((prev) => prev.map((p) => {
            if (p.id !== id)
                return p;
            return {
                ...p,
                status: newStatus,
            };
        }));
    };
    const updateFaultyPartNotes = (id, newNotes) => {
        setFaultyParts((prev) => prev.map((p) => {
            if (p.id !== id)
                return p;
            return {
                ...p,
                notes: newNotes,
            };
        }));
    };

    // ── ADDRESS SNAPSHOT HELPERS ──────────────────────────────────────────────
    const createAddressSnapshot = (addr) => {
        if (!addr) return null;
        if (typeof addr === 'string') return { line1: addr, line2: '', city: '', state: '', pincode: '', country: 'India' };
        // Sales upgrade §5: delivery-address detail (contact, company, mobile,
        // GSTIN, the saved address it came from) is kept when present.
        const extras = {};
        ['contactPerson', 'companyName', 'mobile', 'gstin', 'label', 'partyAddressId'].forEach((key) => {
            if (addr[key]) extras[key] = addr[key];
        });
        return {
            line1: addr.line1 || '',
            line2: addr.line2 || '',
            city: addr.city || '',
            state: addr.state || '',
            pincode: addr.pincode || '',
            country: addr.country || 'India',
            ...extras,
        };
    };

    const resolvePartyAddresses = (customerId, customerName) => {
        const cust = customers.find((c) => (customerId && c.id === customerId) || (customerName && c.name?.toLowerCase() === customerName?.toLowerCase()));
        const party = parties.find((p) => (customerId && p.id === customerId) || (customerName && p.name?.toLowerCase() === customerName?.toLowerCase()));
        const billing = createAddressSnapshot(party?.billingAddress || cust?.billingAddress || cust?.address || null);
        const shipping = createAddressSnapshot(party?.shippingAddress || cust?.shippingAddress || party?.billingAddress || cust?.billingAddress || cust?.address || null);
        return { billing, shipping };
    };

    const resolveVendorPartyAddresses = (vendorId, vendorName) => {
        const ven = vendors.find((v) => (vendorId && v.id === vendorId) || (vendorName && v.name?.toLowerCase() === vendorName?.toLowerCase()));
        const party = parties.find((p) => (vendorId && p.id === vendorId) || (vendorName && p.name?.toLowerCase() === vendorName?.toLowerCase()));
        const billing = createAddressSnapshot(party?.billingAddress || ven?.billingAddress || ven?.address || null);
        const shipping = createAddressSnapshot(party?.shippingAddress || ven?.shippingAddress || party?.billingAddress || ven?.billingAddress || ven?.address || null);
        return { billing, shipping };
    };

    // Calculate party balance dynamically:
    // For vendors: + unapplied advances (PO & vendor advances) - open due bills + debit notes
    // When bills are due and exceed advances, balance is negative (in minus)
    const getPartyCalculatedBalance = useCallback((party) => {
        if (!party) return 0;
        if (party.balance !== undefined && party.balance !== null) {
            return Number(party.balance);
        }
        if (party.type === 'Customer') {
            return party.balance ?? 0;
        }
        const match = (doc) => {
            if (!doc) return false;
            const docVendId = doc.vendorId || doc.partyId;
            if (docVendId && (docVendId === party.id || docVendId === party.code)) return true;
            const docVendName = doc.vendor || doc.partyName || doc.name;
            if (docVendName && String(docVendName).toLowerCase() === String(party.name || '').toLowerCase()) return true;
            return false;
        };
        // Owner decision 2: the open advance is the server's unallocated amount
        // of each live payment (it already nets Settle Bills allocations), and
        // a cancelled payment counts for nothing.
        const openAdvance = paymentOuts
            .filter((p) => match(p))
            .reduce((s, p) => s + openAdvanceOf(p), 0);

        const openBillsDue = purchaseBills
            .filter((b) => b.status !== 'Cancelled' && b.status !== 'Paid' && match(b))
            .reduce((s, b) => {
                const due = b.balanceDue !== undefined && b.balanceDue !== null
                    ? Number(b.balanceDue)
                    : Math.max(0, (Number(b.total) || Number(b.amount) || 0) - (Number(b.paidAmount) || Number(b.amountPaid) || 0));
                return s + (due || 0);
            }, 0);

        const debitNotes = purchaseReturns
            .filter((pr) => pr.status !== 'Cancelled' && match(pr))
            .reduce((s, pr) => s + (Number(pr.amount) || Number(pr.total) || 0), 0);

        const opening = Number(party.openingBalance || party.opening_balance || 0);
        if (openAdvance > 0 || openBillsDue > 0 || debitNotes > 0 || opening !== 0) {
            return Math.round((Math.abs(opening) - openBillsDue + openAdvance + debitNotes) * 100) / 100;
        }
        return party.balance ?? 0;
    }, [paymentOuts, purchaseBills, purchaseReturns]);

    // Live financial summary for Customer 360 & Parties page
    const getPartyFinancialSummary = useCallback((partyIdOrName) => {
        if (!partyIdOrName) return null;
        const party = parties.find((p) => p.id === partyIdOrName || p.code === partyIdOrName || String(p.name || '').toLowerCase() === String(partyIdOrName).toLowerCase());
        const match = (doc) => {
            if (!doc) return false;
            const docId = doc.customerId || doc.partyId || doc.vendorId;
            if (docId && (docId === partyIdOrName || (party && (docId === party.id || docId === party.code)))) return true;
            const docName = doc.customer || doc.partyName || doc.vendor || doc.name;
            if (docName && (String(docName).toLowerCase() === String(partyIdOrName).toLowerCase() || (party && String(docName).toLowerCase() === String(party.name || '').toLowerCase()))) return true;
            return false;
        };

        const isVendor = party?.type === 'Vendor';

        if (isVendor) {
            // Server figures (owner decision 2): each live payment's unallocated
            // amount; cancelled payments and advance applications count 0.
            const openAdvance = paymentOuts
                .filter((p) => match(p))
                .reduce((s, p) => s + openAdvanceOf(p), 0);

            const openBillsDue = purchaseBills
                .filter((b) => b.status !== 'Cancelled' && b.status !== 'Paid' && match(b))
                .reduce((s, b) => {
                    const due = b.balanceDue !== undefined && b.balanceDue !== null
                        ? Number(b.balanceDue)
                        : Math.max(0, (Number(b.total) || Number(b.amount) || 0) - (Number(b.paidAmount) || Number(b.amountPaid) || 0));
                    return s + (due || 0);
                }, 0);

            const totalPaidOut = paymentOuts
                .filter((p) => !isVoidPayment(p) && !p.advanceApplied && p.mode !== 'Advance Adjustment' && match(p))
                .reduce((s, p) => s + (Number(p.amount) || 0), 0);

            const openingAdvance = Math.max(0, Math.abs(Number(party?.openingBalance || party?.opening_balance || 0)));
            const totalOutstandingDue = openBillsDue;
            const totalAdvance = openAdvance + openingAdvance;

            return {
                partyId: party?.id || partyIdOrName,
                partyName: party?.name || partyIdOrName,
                balance: party?.balance || 0,
                formalAmountReceived: totalPaidOut,
                cashAmountReceived: 0,
                totalReceived: totalPaidOut,
                outstandingDue: totalOutstandingDue,
                availableCredit: totalAdvance,
            };
        }

        const formalAmountReceived = paymentIns
            .filter((p) => p.status !== 'Cancelled' && p.paymentType === 'WITH_BILL' && match(p))
            .reduce((s, p) => s + (Number(p.amount) || 0), 0);

        const cashAmountReceived = cashPaymentReceipts
            .filter((c) => c.status !== 'CANCELLED' && c.status !== 'VOIDED' && match(c))
            .reduce((s, c) => s + (Number(c.amount) || 0), 0)
            + paymentIns
                .filter((p) => p.status !== 'Cancelled' && p.paymentType === 'WITHOUT_BILL' && match(p) && !p.receiptNumber)
                .reduce((s, p) => s + (Number(p.amount) || 0), 0);

        const totalReceived = formalAmountReceived + cashAmountReceived;

        const partyInvoices = invoices.filter((i) => i.status !== 'Cancelled' && i.status !== 'Draft' && match(i));
        // Opening balance is credited to company account as advance, so opening receivable is 0
        const openingReceivable = 0;
        const invoiceDue = partyInvoices.reduce((s, inv) => {
            const due = inv.balanceDue !== undefined && inv.balanceDue !== null
                ? Number(inv.balanceDue)
                : Math.max(0, (Number(inv.total) || Number(inv.amount) || 0) - (Number(inv.paidAmount) || Number(inv.amountPaid) || 0) - (Number(inv.appliedCredit) || 0));
            return s + due;
        }, 0);
        const outstandingDue = openingReceivable + invoiceDue;

        const availableCredit = party?.availableCredit !== undefined && Number(party.availableCredit) > 0
            ? Number(party.availableCredit)
            : Math.max(0, -(Number(party?.balance) || 0));

        return {
            partyId: party?.id || partyIdOrName,
            partyName: party?.name || partyIdOrName,
            balance: party?.balance || 0,
            formalAmountReceived,
            cashAmountReceived,
            totalReceived,
            outstandingDue,
            availableCredit,
        };
    }, [parties, paymentIns, cashPaymentReceipts, invoices, paymentOuts, purchaseBills]);

    const syncVendorBalance = (vendorId, vendorName, deltaAmount) => {
        if (!deltaAmount) return;
        setVendors((prev) => prev.map((v) => {
            const match = (vendorId && (v.id === vendorId || v.code === vendorId)) || (vendorName && v.name?.toLowerCase() === vendorName?.toLowerCase());
            return match ? { ...v, balance: Math.round(((v.balance || 0) + deltaAmount) * 100) / 100 } : v;
        }));
        setParties((prev) => prev.map((p) => {
            const match = (vendorId && (p.id === vendorId || p.code === vendorId)) || (vendorName && p.name?.toLowerCase() === vendorName?.toLowerCase());
            return match ? { ...p, balance: Math.round(((p.balance || 0) + deltaAmount) * 100) / 100 } : p;
        }));
    };

    /**
     * @param opts.persist  false when the caller persists through a server
     *                      conversion instead (convert-to-invoice), so the
     *                      invoice is not also created a second time.
     */
    const createInvoice = (newInvoice, { persist = true } = {}) => {
        const invItems = newInvoice.items && newInvoice.items.length > 0
            ? newInvoice.items
            : [
                {
                    id: `item-${Date.now()}`,
                    description: 'Standard Order Merchandise',
                    qty: 1,
                    rate: newInvoice.subtotal || newInvoice.total || 0,
                    amount: newInvoice.subtotal || newInvoice.total || 0,
                },
            ];

        // Dynamic tax calculation
        let subtotal = 0;
        let discountTotal = Number(newInvoice.discountTotal || 0);
        let totalTax = 0;

        invItems.forEach((it) => {
            const lineSub = Number(it.rate || 0) * Number(it.qty || 1);
            const lineDisc = Number(it.discount || it.discountPercent || 0);
            const discAmt = (lineSub * lineDisc) / 100;
            const taxable = Math.max(0, lineSub - discAmt);
            const taxRate = it.tax !== undefined ? Number(it.tax) : (it.taxRate !== undefined ? Number(it.taxRate) : 18);
            const lineTax = Math.round(taxable * (taxRate / 100) * 100) / 100;
            subtotal += lineSub;
            if (lineDisc > 0 && !newInvoice.discountTotal) {
                discountTotal += discAmt;
            }
            totalTax += lineTax;
        });

        if (newInvoice.subtotal !== undefined) subtotal = Number(newInvoice.subtotal);
        const taxableAmount = Math.max(0, subtotal - discountTotal);

        // Find customer / party place of supply to determine GST split
        const cust = customers.find((c) => c.id === newInvoice.customerId || c.name?.toLowerCase() === newInvoice.customer?.toLowerCase());
        const party = parties.find((p) => p.id === newInvoice.customerId || p.name?.toLowerCase() === newInvoice.customer?.toLowerCase());
        const homeState = String(companyProfile?.state || '').trim().toLowerCase();
        const homeStateCode = String(companyProfile?.stateCode || '').trim() || String(companyProfile?.gstin || '').slice(0, 2);
        const pos = party?.placeOfSupply || cust?.placeOfSupply || (homeState ? companyProfile.state : 'Maharashtra (27)');
        const posLower = String(pos).toLowerCase();
        const isInterState = homeState || homeStateCode
            ? !(homeState && posLower.includes(homeState)) && !(homeStateCode && posLower.includes(homeStateCode))
            : !posLower.includes('maharashtra') && !pos.includes('27');

        let cgst = 0;
        let sgst = 0;
        let igst = 0;
        if (newInvoice.cgst !== undefined || newInvoice.sgst !== undefined || newInvoice.igst !== undefined) {
            cgst = Number(newInvoice.cgst || 0);
            sgst = Number(newInvoice.sgst || 0);
            igst = Number(newInvoice.igst || 0);
            totalTax = cgst + sgst + igst;
        } else if (isInterState) {
            igst = totalTax;
        } else {
            cgst = Math.round((totalTax / 2) * 100) / 100;
            sgst = Math.round((totalTax - cgst) * 100) / 100;
        }

        const otherCharges = Number(newInvoice.otherCharges || 0);
        const roundOff = Number(newInvoice.roundOff || 0);
        const calculatedGrandTotal = Math.round((taxableAmount + totalTax + otherCharges + roundOff) * 100) / 100;
        const total = Number(newInvoice.grandTotal || newInvoice.total) || calculatedGrandTotal;

        const defaultAddresses = resolvePartyAddresses(newInvoice.customerId, newInvoice.customer);
        const billingAddress = createAddressSnapshot(newInvoice.billingAddress) || defaultAddresses.billing;
        const shippingAddress = createAddressSnapshot(newInvoice.shippingAddress) || defaultAddresses.shipping;

        const isDraft = newInvoice.status === 'Draft' || newInvoice.isDraft === true || newInvoice.finalized === false;
        const isPaid = newInvoice.status === 'Paid';
        const isFinalized = !isDraft;

        // Connect party/customer eligible available credit
        const partyCredit = Number(newInvoice.appliedCredit ?? (isFinalized ? (party?.availableCredit || cust?.availableCredit || 0) : 0));
        const directPaid = isPaid ? total : Number(newInvoice.paidAmount || newInvoice.amountPaid || 0);
        const appliedCredit = Math.min(Math.max(0, total - directPaid), partyCredit);
        const balanceDue = isPaid ? 0 : Math.max(0, Math.round((total - directPaid - appliedCredit) * 100) / 100);
        const finalStatus = isDraft ? 'Draft' : (isPaid || balanceDue <= 0.01) ? 'Paid' : (appliedCredit > 0 || directPaid > 0) ? 'Partially Paid' : (newInvoice.status || 'Unpaid');

        const invoice = {
            id: newInvoice.id || `inv-${Date.now()}`,
            invoiceNumber: isDraft ? (newInvoice.invoiceNumber || null) : (newInvoice.invoiceNumber || `INV-2026-${String(invoices.length + 101).padStart(3, '0')}`),
            customerId: newInvoice.customerId || cust?.id,
            customer: newInvoice.customer || cust?.name || '',
            billingAddress,
            shippingAddress,
            linkedSo: newInvoice.linkedSo || newInvoice.salesOrderId,
            salesOrderId: newInvoice.salesOrderId || newInvoice.linkedSo,
            proformaInvoiceId: newInvoice.proformaInvoiceId,
            linkedPi: newInvoice.linkedPi,
            date: formatDateDDMMYYYY(newInvoice.date || 'Today'),
            dueDate: newInvoice.dueDate || addDaysISO(getCurrentISODate(), 30),
            status: finalStatus,
            finalized: isFinalized,
            items: invItems,
            lineItems: invItems,
            subtotal,
            discountTotal,
            taxableAmount,
            cgst,
            sgst,
            igst,
            tax: totalTax,
            // [PHASE-2E.1] GST party metadata — powers intra/inter-state split on printed invoices
            customerGstin: newInvoice.customerGstin || cust?.gstin || party?.gstin || 'URP / Unregistered',
            placeOfSupply: newInvoice.placeOfSupply || pos,
            placeOfSupplyState: newInvoice.placeOfSupplyState || String(pos).match(/(\d{2})/)?.[1] || '',
            otherCharges,
            roundOff,
            total,
            grandTotal: total,
            amount: total,
            paidAmount: directPaid,
            amountPaid: directPaid,
            appliedCredit,
            creditApplied: appliedCredit,
            balanceDue,
            remainingDue: balanceDue,
            totalSalesValue: newInvoice.totalSalesValue !== undefined ? Number(newInvoice.totalSalesValue) : (newInvoice.formalInvoiceAmount !== undefined ? (Number(newInvoice.formalInvoiceAmount) + (Number(newInvoice.cashAmount) || 0)) : total),
            formalInvoiceAmount: newInvoice.formalInvoiceAmount !== undefined ? Number(newInvoice.formalInvoiceAmount) : total,
            // Pre-GST split base; the server prefers it over the GST-inclusive amount.
            ...(newInvoice.formalBaseAmount !== undefined ? { formalBaseAmount: Number(newInvoice.formalBaseAmount) } : {}),
            cashAmount: Number(newInvoice.cashAmount) || 0,
            totalAllocated:(newInvoice.formalInvoiceAmount !== undefined ? Number(newInvoice.formalInvoiceAmount) : total) + (Number(newInvoice.cashAmount) || 0),
            remainingAmount: Math.max(0, (newInvoice.totalSalesValue !== undefined ? Number(newInvoice.totalSalesValue) : total) - ((newInvoice.formalInvoiceAmount !== undefined ? Number(newInvoice.formalInvoiceAmount) : total) + (Number(newInvoice.cashAmount) || 0))),
            revisions: newInvoice.revisions || [],
            cashReceipt: newInvoice.cashReceipt || null,
            notes: newInvoice.notes || 'Sales Invoice',
            dispatchedViaChallan: Boolean(newInvoice.dispatchedViaChallan),
            // Never implied by the user's permission: an override is only sent
            // after the user explicitly confirms it (see creditLimitPrompt).
            overrideCreditLimit: newInvoice.overrideCreditLimit === true,
        };

        setInvoices((prev) => [invoice, ...prev]);

        // If finalized, post financial records and inventory
        if (isFinalized) {
            // Inventory Safe Handling (Case A, B, C):
            const soId = invoice.salesOrderId || invoice.linkedSo;
            const hasChallan = Boolean(
                invoice.dispatchedViaChallan ||
                (soId && deliveryChallans.some((dc) => dc.salesOrderId === soId || dc.salesOrderNumber === soId || dc.linkedSo === soId))
            );

            if (!hasChallan) {
                // Direct Invoice: Deduct inventory stock
                invItems.forEach((line) => {
                    const targetSku = line.sku || line.itemSku;
                    const item = items.find((i) => i.id === line.itemId || (targetSku && i.sku?.toLowerCase() === targetSku.toLowerCase()));
                    if (item || line.itemId) {
                        recordMovement({
                            itemId: item?.id || line.itemId || `itm-${Date.now()}`,
                            itemSku: item?.sku || targetSku || 'GEN-SKU',
                            itemName: item?.name || line.name || line.description,
                            type: 'SALE',
                            quantity: -(Number(line.qty) || 1),
                            unitCost: item?.costPrice || line.rate || 0,
                            referenceType: 'SalesInvoice',
                            referenceId: invoice.id,
                            referenceNumber: invoice.invoiceNumber,
                            notes: `Direct sale to ${invoice.customer} per ${invoice.invoiceNumber}`,
                        });
                    }
                });
            }

            // Update customer outstanding balance and available credit
            if (invoice.customer || invoice.customerId) {
                setCustomers((prev) => prev.map((c) => {
                    const isTarget = String(c.name ?? '').toLowerCase() === String(invoice.customer ?? '').toLowerCase() || (invoice.customerId && c.id === invoice.customerId);
                    if (!isTarget) return c;
                    const currentCredit = Number(c.availableCredit || 0);
                    return {
                        ...c,
                        balance: c.balance + invoice.total,
                        availableCredit: Math.max(0, Math.round((currentCredit - appliedCredit) * 100) / 100),
                    };
                }));
                setParties((prev) => prev.map((p) => {
                    const isTarget = String(p.name ?? '').toLowerCase() === String(invoice.customer ?? '').toLowerCase() || (invoice.customerId && p.id === invoice.customerId);
                    if (!isTarget) return p;
                    const currentCredit = Number(p.availableCredit || 0);
                    return {
                        ...p,
                        balance: p.balance + invoice.total,
                        availableCredit: Math.max(0, Math.round((currentCredit - appliedCredit) * 100) / 100),
                    };
                }));
            }

            // Auto-create Journal Entry for Revenue & AR
            const je = {
                id: `je-${Date.now()}`,
                entryNumber: `JE-2026-${String(journalEntries.length + 81).padStart(3, '0')}`,
                date: invoice.date,
                description: `Sales Invoice - ${invoice.customer}`,
                reference: invoice.invoiceNumber,
                debitAccount: '1210 - Accounts Receivable',
                creditAccount: '4010 - Sales Revenue',
                amount: invoice.total,
                status: 'Posted',
            };
            setJournalEntries((prev) => [je, ...prev]);
            showToast(`Invoice ${invoice.invoiceNumber} created and finalized.`);
        } else {
            showToast(invoice.invoiceNumber ? `Draft Invoice ${invoice.invoiceNumber} saved.` : 'Draft invoice saved (numbered when finalized).');
        }

        // The local posting above keeps the screen responsive; the server does
        // the same work authoritatively — allocates INV-…, recomputes the
        // totals, posts the SALE movements and the Dr Debtors / Cr Sales entry —
        // and its reply replaces the optimistic row.
        if (persist) persistCreate('invoices', invoice, setInvoices);

        return invoice;
    };

    const updateDraftInvoice = (invoiceId, updates) => {
        const target = invoices.find((i) => i.id === invoiceId);
        if (!target) return undefined;
        if (target.status === 'Cancelled') {
            showToast('Cannot edit a cancelled invoice.');
            return undefined;
        }
        if (target.finalized) {
            showToast(`Cannot edit finalized invoice ${target.invoiceNumber}.`);
            return target;
        }

        let updatedInv = null;
        setInvoices((prev) => prev.map((inv) => {
            if (inv.id !== invoiceId) return inv;
            if (inv.finalized) return inv;

            const invItems = updates.items || updates.lineItems || inv.items || [];
            let subtotal = 0;
            let discountTotal = Number(updates.discountTotal !== undefined ? updates.discountTotal : (inv.discountTotal || 0));
            let totalTax = 0;

            invItems.forEach((it) => {
                const lineSub = Number(it.rate || 0) * Number(it.qty || 1);
                const lineDisc = Number(it.discount || it.discountPercent || 0);
                const discAmt = (lineSub * lineDisc) / 100;
                const taxable = Math.max(0, lineSub - discAmt);
                const taxRate = it.tax !== undefined ? Number(it.tax) : (it.taxRate !== undefined ? Number(it.taxRate) : 18);
                const lineTax = Math.round(taxable * (taxRate / 100) * 100) / 100;
                subtotal += lineSub;
                if (lineDisc > 0 && updates.discountTotal === undefined) {
                    discountTotal += discAmt;
                }
                totalTax += lineTax;
            });

            if (updates.subtotal !== undefined) subtotal = Number(updates.subtotal);
            const taxableAmount = Math.max(0, subtotal - discountTotal);

            const cust = customers.find((c) => c.id === (updates.customerId || inv.customerId) || c.name?.toLowerCase() === (updates.customer || inv.customer)?.toLowerCase());
            const party = parties.find((p) => p.id === (updates.customerId || inv.customerId) || p.name?.toLowerCase() === (updates.customer || inv.customer)?.toLowerCase());
            const homeState = String(companyProfile?.state || '').trim().toLowerCase();
            const homeStateCode = String(companyProfile?.stateCode || '').trim() || String(companyProfile?.gstin || '').slice(0, 2);
            const pos = party?.placeOfSupply || cust?.placeOfSupply || (homeState ? companyProfile.state : 'Maharashtra (27)');
            const posLower = String(pos).toLowerCase();
            const isInterState = homeState || homeStateCode
                ? !(homeState && posLower.includes(homeState)) && !(homeStateCode && posLower.includes(homeStateCode))
                : !posLower.includes('maharashtra') && !pos.includes('27');

            let cgst = 0;
            let sgst = 0;
            let igst = 0;
            if (updates.cgst !== undefined || updates.sgst !== undefined || updates.igst !== undefined) {
                cgst = Number(updates.cgst || 0);
                sgst = Number(updates.sgst || 0);
                igst = Number(updates.igst || 0);
                totalTax = cgst + sgst + igst;
            } else if (isInterState) {
                igst = totalTax;
            } else {
                cgst = Math.round((totalTax / 2) * 100) / 100;
                sgst = Math.round((totalTax - cgst) * 100) / 100;
            }

            const otherCharges = Number(updates.otherCharges !== undefined ? updates.otherCharges : (inv.otherCharges || 0));
            const roundOff = Number(updates.roundOff !== undefined ? updates.roundOff : (inv.roundOff || 0));
            const calculatedGrandTotal = Math.round((taxableAmount + totalTax + otherCharges + roundOff) * 100) / 100;
            const total = Number(updates.grandTotal || updates.total) || calculatedGrandTotal;

            updatedInv = {
                ...inv,
                ...updates,
                items: invItems,
                lineItems: invItems,
                subtotal,
                discountTotal,
                taxableAmount,
                cgst,
                sgst,
                igst,
                tax: totalTax,
                otherCharges,
                roundOff,
                total,
                grandTotal: total,
                amount: total,
                balanceDue: total,
                totalSalesValue: updates.totalSalesValue !== undefined ? Number(updates.totalSalesValue) : inv.totalSalesValue,
                formalInvoiceAmount: updates.formalInvoiceAmount !== undefined ? Number(updates.formalInvoiceAmount) : (updates.total !== undefined ? Number(updates.total) : inv.formalInvoiceAmount),
                cashAmount: updates.cashAmount !== undefined ? Number(updates.cashAmount) : inv.cashAmount,
                billingAddress: updates.billingAddress ? createAddressSnapshot(updates.billingAddress) : inv.billingAddress,
                shippingAddress: updates.shippingAddress ? createAddressSnapshot(updates.shippingAddress) : inv.shippingAddress,
            };
            return updatedInv;
        }));
        if (updatedInv) {
            showToast(`Draft Invoice ${updatedInv.invoiceNumber} updated.`);
            persistUpdate('invoices', invoiceId, updates, setInvoices);
            const newFormalAmount = updatedInv.formalInvoiceAmount !== undefined ? updatedInv.formalInvoiceAmount : updatedInv.total;
            if (newFormalAmount !== undefined) {
                setDeliveryChallans((prevChallans) => prevChallans.map((dc) => {
                    const isLinked = (updatedInv.deliveryChallanId && dc.id === updatedInv.deliveryChallanId)
                        || (updatedInv.challanNumber && dc.challanNumber === updatedInv.challanNumber)
                        || (dc.salesInvoiceId && dc.salesInvoiceId === updatedInv.id)
                        || (dc.invoiceNumber && dc.invoiceNumber === updatedInv.invoiceNumber)
                        || (updatedInv.salesOrderId && dc.salesOrderId === updatedInv.salesOrderId)
                        || (updatedInv.linkedSo && (dc.salesOrderNumber === updatedInv.linkedSo || dc.linkedSo === updatedInv.linkedSo));
                    if (isLinked) {
                        return {
                            ...dc,
                            formalInvoiceAmount: newFormalAmount,
                            salesInvoiceId: updatedInv.id || dc.salesInvoiceId,
                            invoiceNumber: updatedInv.invoiceNumber || dc.invoiceNumber,
                        };
                    }
                    return dc;
                }));
            }
        }
        return updatedInv;
    };

    const finalizeInvoice = (invoiceId, options = {}) => {
        const target = invoices.find((i) => i.id === invoiceId);
        if (!target) return undefined;
        if (target.status === 'Cancelled') {
            showToast('Cannot finalize a cancelled invoice.');
            return undefined;
        }
        if (target.finalized) {
            showToast(`Invoice ${target.invoiceNumber} is already finalized.`);
            return target;
        }

        const lines = target.items || target.lineItems || [];
        if (lines.length === 0) {
            showToast('Cannot finalize invoice without line items. Add at least one item first.');
            return undefined;
        }

        // Inventory Safe Handling (Case A, B, C):
        const soId = target.salesOrderId || target.linkedSo;
        const hasChallan = Boolean(
            target.dispatchedViaChallan ||
            (soId && deliveryChallans.some((dc) => (dc.salesOrderId === soId || dc.salesOrderNumber === soId || dc.linkedSo === soId) && dc.status !== 'Cancelled'))
        );

        // Alert when finalizing bill if no inventory present
        if (!hasChallan) {
            const missing = checkInventoryAvailability(lines, soId);
            if (missing.length > 0) {
                const missingDetails = missing.map(m => `"${m.name}" (Required: ${m.required}, Available: ${m.available})`).join(', ');
                const alertMsg = `Cannot finalize bill: No inventory present for ${missingDetails}. Please replenish warehouse inventory before finalizing.`;
                showToast(alertMsg);
                return { success: false, error: 'INSUFFICIENT_STOCK', message: alertMsg, missingItems: missing };
            }
        }

        // Built from `target` synchronously: a value assigned inside the
        // setInvoices updater is only set when React runs it eagerly, which it
        // does not when updates are already queued -- e.g. the credit-limit
        // override re-call below -- so that re-call silently did nothing.
        const allocatedNumber = target.invoiceNumber || `INV-2026-${String(invoices.filter((i) => i.finalized).length + 101).padStart(3, '0')}`;
        const finalized = {
            ...target,
            invoiceNumber: allocatedNumber,
            status: target.status === 'Draft' ? 'Unpaid' : target.status,
            finalized: true,
        };
        setInvoices((prev) => prev.map((inv) => {
            if (inv.id !== invoiceId) return inv;
            if (inv.finalized) return inv; // Idempotent
            return { ...inv, invoiceNumber: allocatedNumber, status: inv.status === 'Draft' ? 'Unpaid' : inv.status, finalized: true };
        }));

        if (!hasChallan) {
            // Direct Invoice: Deduct inventory stock
            (finalized.items || []).forEach((line) => {
                const targetSku = line.sku || line.itemSku;
                const item = items.find((i) => i.id === line.itemId || (targetSku && i.sku?.toLowerCase() === targetSku.toLowerCase()));
                if (item || line.itemId) {
                    recordMovement({
                        itemId: item?.id || line.itemId || `itm-${Date.now()}`,
                        itemSku: item?.sku || targetSku || 'GEN-SKU',
                        itemName: item?.name || line.name || line.description,
                        type: 'SALE',
                        quantity: -(Number(line.qty) || 1),
                        unitCost: item?.costPrice || line.rate || 0,
                        referenceType: 'SalesInvoice',
                        referenceId: finalized.id,
                        referenceNumber: finalized.invoiceNumber,
                        notes: `Direct sale to ${finalized.customer} per ${finalized.invoiceNumber}`,
                    });
                }
            });
        }

        // Update customer outstanding balance
        if (finalized.customer) {
            setCustomers((prev) => prev.map((c) => String(c.name ?? '').toLowerCase() === String(finalized.customer ?? '').toLowerCase() || (finalized.customerId && c.id === finalized.customerId)
                ? { ...c, balance: c.balance + finalized.total }
                : c));
        }

        // Auto-create Journal Entry for Revenue & AR
        const je = {
            id: `je-${Date.now()}`,
            entryNumber: `JE-2026-${String(journalEntries.length + 81).padStart(3, '0')}`,
            date: finalized.date,
            description: `Sales Invoice - ${finalized.customer}`,
            reference: finalized.invoiceNumber,
            debitAccount: '1210 - Accounts Receivable',
            creditAccount: '4010 - Sales Revenue',
            amount: finalized.total,
            status: 'Posted',
        };
        setJournalEntries((prev) => [je, ...prev]);

        // Credit limit is enforced unless the user explicitly overrides it
        // after the server refuses (creditLimitPrompt below).
        const finalizeOptions = {
            overrideCreditLimit: false,
            ...options,
        };

        if (isBackendEnabled() && isServerId(invoiceId)) {
            pushAction('invoices', invoiceId, 'finalize', finalizeOptions)
                .then((serverRecord) => {
                    if (serverRecord) reconcile(setInvoices, invoiceId, serverRecord);
                })
                .catch(async (err) => {
                    console.warn('[ERP] could not finalize invoice on server:', err);
                    const errCode = err?.code || err?.payload?.code || err?.payload?.error?.code;
                    const errMsg = err?.message || err?.payload?.message || '';
                    if (errCode === 'ALREADY_FINALIZED' || errMsg.toLowerCase().includes('already been finalized')) {
                        // Already finalized on server - update UI to finalized and fetch fresh records
                        setInvoices((prev) => prev.map((inv) => (inv.id === invoiceId ? {
                            ...inv,
                            finalized: true,
                            status: inv.status === 'Draft' ? 'Unpaid' : inv.status,
                        } : inv)));
                        pullResource('invoices').then((fresh) => {
                            if (Array.isArray(fresh) && fresh.length > 0) setInvoices(fresh);
                        }).catch(() => {});
                        return;
                    }
                    setInvoices((prev) => prev.map((inv) => (inv.id === invoiceId ? target : inv)));
                    // The optimistic journal entry / order updates above never
                    // happened on the server: reload so they disappear too.
                    refreshFromBackend();
                    if (errCode === 'COMPANY_PROFILE_INCOMPLETE') {
                        // Actionable and blocking: a dialog, not a passing toast.
                        const alertMsg = `Invoice not finalized: ${errMsg || 'set the company state in Settings → Company Profile first.'}`;
                        appAlert({ title: 'Invoice not finalized', message: alertMsg });
                        return;
                    }
                    if (errCode === 'INSUFFICIENT_STOCK' || errMsg.toLowerCase().includes('not enough stock') || errMsg.toLowerCase().includes('insufficient stock')) {
                        const alertMsg = `Cannot finalize bill: ${errMsg || 'No inventory present for one or more items.'}`;
                        appAlert({ title: 'Invoice not finalized', message: alertMsg });
                        return;
                    }
                    const override = await creditLimitPrompt(err, 'finalize this invoice');
                    if (override === true) {
                        finalizeInvoice(invoiceId, { overrideCreditLimit: true });
                        return;
                    }
                    if (override === false) return;
                    showToast(`Could not finalize invoice on server: ${describeError(err)}`);
                });
        }

        // Update linked SO line items invoicedQty and stage upon finalization
        if (soId) {
            setSalesOrders((prev) => prev.map((o) => {
                if (o.id === soId || o.orderNumber === soId) {
                    const lines = finalized.items || finalized.lineItems || [];
                    const updatedItems = (o.items || []).map((line) => {
                        const matchedInvLine = lines.find((il) => il.salesOrderLineId === line.id || il.itemId === line.itemId || il.sku === line.sku);
                        const invoicedNow = matchedInvLine ? (Number(matchedInvLine.qty) || 0) : (Number(line.qty || line.orderedQty) || 1);
                        return {
                            ...line,
                            invoicedQty: (line.invoicedQty || 0) + invoicedNow,
                        };
                    });
                    const stillOpen = updatedItems.some((l) => (Number(l.qty ?? l.orderedQty) || 1) - (Number(l.invoicedQty) || 0) > 0.001);
                    return {
                        ...o,
                        stage: stillOpen ? 'Partially Invoiced' : 'Invoiced',
                        status: stillOpen ? 'Partially Invoiced' : 'Invoiced',
                        items: updatedItems,
                        lineItems: updatedItems,
                    };
                }
                return o;
            }));
        }

        showToast(`Invoice ${finalized.invoiceNumber} finalized and posted to General Ledger.`);
        return finalized;
    };

    const cancelSalesInvoice = (invoiceId, reason = 'Cancelled by user') => {
        const inv = invoices.find((i) => i.id === invoiceId);
        if (!inv) return { success: false, reason: 'not_found', message: 'Invoice not found.' };
        if (inv.status === 'Cancelled') return { success: true, message: 'Already cancelled.' };

        // Guard against cancelling invoice with recorded payments
        const paid = Number(inv.paidAmount || inv.amountPaid || 0);
        if (paid > 0) {
            return {
                success: false,
                reason: 'has_payments',
                message: `Cannot cancel invoice with received payments (${formatCurrency(paid)}). Please reverse payments first.`,
            };
        }

        // If invoice was finalized / posted, reverse GL, AR balance, and stock movement (if direct)
        if (inv.finalized !== false && inv.status !== 'Draft') {
            // Reversal of customer balance
            if (inv.customer) {
                setCustomers((prev) => prev.map((c) => String(c.name ?? '').toLowerCase() === String(inv.customer ?? '').toLowerCase() || (inv.customerId && c.id === inv.customerId)
                    ? { ...c, balance: Math.max(0, c.balance - inv.total) }
                    : c));
            }

            // Auto-create Reversal Journal Entry
            const jeReversal = {
                id: `je-${Date.now()}`,
                entryNumber: `JE-2026-${String(journalEntries.length + 82).padStart(3, '0')}`,
                date: getCurrentDateFormatted(),
                description: `Invoice Cancellation Reversal - ${inv.invoiceNumber} (${inv.customer})`,
                reference: `REV-${inv.invoiceNumber}`,
                debitAccount: '4010 - Sales Revenue',
                creditAccount: '1210 - Accounts Receivable',
                amount: inv.total,
                status: 'Posted',
            };
            setJournalEntries((prev) => [jeReversal, ...prev]);

            // Reversal of physical stock movement if Direct Invoice (Case B/C without DC)
            const soId = inv.salesOrderId || inv.linkedSo;
            const hasChallan = Boolean(
                inv.dispatchedViaChallan ||
                (soId && deliveryChallans.some((dc) => dc.salesOrderId === soId || dc.salesOrderNumber === soId || dc.linkedSo === soId))
            );

            if (!hasChallan && inv.items) {
                inv.items.forEach((line) => {
                    const targetSku = line.sku || line.itemSku;
                    const item = items.find((i) => i.id === line.itemId || (targetSku && i.sku?.toLowerCase() === targetSku.toLowerCase()));
                    const revQty = Number(line.qty) || 1;
                    recordMovement({
                        itemId: item?.id || line.itemId || `itm-${Date.now()}`,
                        itemSku: item?.sku || targetSku || 'GEN-SKU',
                        itemName: item?.name || line.name || line.description,
                        type: 'SALE_REVERSAL',
                        quantity: revQty,
                        unitCost: item?.costPrice || line.rate || 0,
                        referenceType: 'SalesInvoiceCancellation',
                        referenceId: inv.id,
                        referenceNumber: inv.invoiceNumber,
                        notes: `Stock reversal on Invoice ${inv.invoiceNumber} cancellation`,
                    });
                });
            }
        }

        setInvoices((prev) => prev.map((i) => i.id === invoiceId ? { ...i, status: 'Cancelled' } : i));

        if (isBackendEnabled() && isServerId(invoiceId)) {
            pushAction('invoices', invoiceId, 'cancel', { reason })
                .then((serverRecord) => {
                    if (serverRecord) reconcile(setInvoices, invoiceId, serverRecord);
                })
                .catch((err) => {
                    console.warn('[ERP] could not cancel invoice on server:', err);
                    showToast(`Invoice not cancelled — ${describeError(err)}`);
                    refreshFromBackend();
                });
        }

        showToast(`Invoice ${inv.invoiceNumber} cancelled.`);
        return { success: true, message: `Invoice ${inv.invoiceNumber} cancelled.` };
    };

    const updateSalesAllocation = async (invoiceId, { formalInvoiceAmount, formalBaseAmount, cashAmount, totalSalesValue, reason } = {}) => {
        const inv = invoices.find((i) => i.id === invoiceId);
        if (!inv) return null;

        if (isBackendEnabled() && isServerId(invoiceId)) {
            try {
                const serverRecord = await pushAction('invoices', invoiceId, 'allocate-split', {
                    formalInvoiceAmount,
                    formalBaseAmount,
                    cashAmount,
                    totalSalesValue,
                    reason,
                });
                if (serverRecord) {
                    reconcile(setInvoices, invoiceId, serverRecord);
                    refreshFromBackend();
                    showToast('Sales allocation split updated successfully.');
                    return serverRecord;
                }
            } catch (err) {
                console.error('[ERP] allocate-split failed:', err);
                showToast(`Failed to update allocation: ${describeError(err)}`);
                throw err;
            }
        }

        // Offline fallback: GST scales with the base the same way the server does.
        const oldBase = Number(inv.formalBaseAmount ?? inv.taxableAmount ?? inv.taxableValue ?? inv.subtotal ?? 0);
        const oldTax = Number(inv.totalTax ?? inv.tax ?? 0);
        const base = formalBaseAmount !== undefined ? Number(formalBaseAmount) : null;
        const formal = base !== null
            ? Math.round((base + (oldBase > 0 ? oldTax * (base / oldBase) : 0)) * 100) / 100
            : (formalInvoiceAmount !== undefined ? Number(formalInvoiceAmount) : (Number(inv.formalInvoiceAmount) || Number(inv.total) || 0));
        const cash = cashAmount !== undefined ? Number(cashAmount) : (Number(inv.cashAmount) || 0);
        const total = totalSalesValue !== undefined ? Number(totalSalesValue) : ((base ?? formal) + cash);

        let updated = null;
        setInvoices((prev) => prev.map((item) => {
            if (item.id !== invoiceId) return item;
            const cashCollected = Number(item.cashCollected) || 0;
            updated = {
                ...item,
                totalSalesValue: total,
                formalInvoiceAmount: formal,
                ...(base !== null ? { formalBaseAmount: base } : {}),
                cashAmount: cash,
                cashDue: Math.max(0, Math.round((cash - cashCollected) * 100) / 100),
                total: formal,
                grandTotal: formal,
                balanceDue: Math.max(0, formal - (item.paidAmount || 0) - (Number(item.appliedCredit) || 0)),
            };
            return updated;
        }));
        showToast('Sales allocation split updated locally.');
        if (updated) {
            const newFormalAmount = updated.formalInvoiceAmount !== undefined ? updated.formalInvoiceAmount : updated.total;
            if (newFormalAmount !== undefined) {
                setDeliveryChallans((prevChallans) => prevChallans.map((dc) => {
                    const isLinked = (updated.deliveryChallanId && dc.id === updated.deliveryChallanId)
                        || (updated.challanNumber && dc.challanNumber === updated.challanNumber)
                        || (dc.salesInvoiceId && dc.salesInvoiceId === updated.id)
                        || (dc.invoiceNumber && dc.invoiceNumber === updated.invoiceNumber)
                        || (updated.salesOrderId && dc.salesOrderId === updated.salesOrderId)
                        || (updated.linkedSo && (dc.salesOrderNumber === updated.linkedSo || dc.linkedSo === updated.linkedSo));
                    if (isLinked) {
                        return {
                            ...dc,
                            formalInvoiceAmount: newFormalAmount,
                            salesInvoiceId: updated.id || dc.salesInvoiceId,
                            invoiceNumber: updated.invoiceNumber || dc.invoiceNumber,
                        };
                    }
                    return dc;
                }));
            }
        }
        return updated;
    };

    const updateInvoiceStatus = (id, newStatus) => {
        setInvoices((prev) => prev.map((inv) => (inv.id === id ? { ...inv, status: newStatus } : inv)));
        showToast(`Invoice status updated to ${newStatus}.`);
    };

    // ── PROFORMA INVOICES ACTIONS ──────────────────────────────────────────────
    const addProformaInvoice = (pi) => {
        const rawSubtotal = Number(pi.subtotal) || (pi.items ? pi.items.reduce((sum, it) => sum + (Number(it.rate || 0) * Number(it.qty || 1)), 0) : 0) || 0;
        const rawDiscountTotal = Number(pi.discountTotal) || 0;
        const rawTaxableAmount = Math.max(0, rawSubtotal - rawDiscountTotal);
        const rawCgst = pi.cgst !== undefined ? Number(pi.cgst) : Math.round(rawTaxableAmount * 0.09 * 100) / 100;
        const rawSgst = pi.sgst !== undefined ? Number(pi.sgst) : Math.round(rawTaxableAmount * 0.09 * 100) / 100;
        const rawIgst = Number(pi.igst) || 0;
        const otherCharges = Number(pi.otherCharges) || 0;
        const roundOff = Number(pi.roundOff) || 0;
        const rawGrandTotal = Number(pi.grandTotal || pi.total) || Math.round((rawTaxableAmount + rawCgst + rawSgst + rawIgst + otherCharges + roundOff) * 100) / 100;

        const totalSalesVal = Number(pi.totalSalesValue !== undefined ? pi.totalSalesValue : rawGrandTotal);
        const formalInvoiceAmt = Number(pi.formalInvoiceAmount !== undefined ? pi.formalInvoiceAmount : (pi.cashAmount !== undefined ? Math.max(0, totalSalesVal - Number(pi.cashAmount)) : totalSalesVal));
        const cashAmt = Number(pi.cashAmount !== undefined ? pi.cashAmount : Math.max(0, totalSalesVal - formalInvoiceAmt));

        // GST is applied strictly to formal invoice amount; cash receipt has NO GST
        const scaleRatio = (totalSalesVal > 0 && formalInvoiceAmt > 0 && formalInvoiceAmt < totalSalesVal) ? (formalInvoiceAmt / totalSalesVal) : 1;
        const subtotal = Math.round(rawSubtotal * scaleRatio * 100) / 100;
        const discountTotal = Math.round(rawDiscountTotal * scaleRatio * 100) / 100;
        const taxableAmount = Math.round(rawTaxableAmount * scaleRatio * 100) / 100;
        const cgst = Math.round(rawCgst * scaleRatio * 100) / 100;
        const sgst = Math.round(rawSgst * scaleRatio * 100) / 100;
        const igst = Math.round(rawIgst * scaleRatio * 100) / 100;
        const grandTotal = formalInvoiceAmt > 0 ? formalInvoiceAmt : rawGrandTotal;

        const nextNumber = pi.proformaNumber || `PI-2026-${String(proformaInvoices.length + 5).padStart(3, '0')}`;
        const newPI = {
            id: pi.id || `pi-${Date.now()}`,
            proformaNumber: nextNumber,
            customerId: pi.customerId,
            customer: pi.customer || '',
            customerContact: pi.customerContact || '',
            billingAddress: pi.billingAddress || null,
            shippingAddress: pi.shippingAddress || null,
            salesOrderId: pi.salesOrderId || null,
            linkedSo: pi.linkedSo || null,
            quotationId: pi.quotationId || null,
            linkedQuote: pi.linkedQuote || null,
            date: formatDateDDMMYYYY(pi.date || 'Today'),
            validUntil: formatDateDDMMYYYY(pi.validUntil || 'In 30 days'),
            status: pi.status || 'Draft',
            paymentTerms: pi.paymentTerms || '50% Advance • 50% Before Dispatch',
            paymentSchedule: pi.paymentSchedule || [
                { milestone: 'Advance Booking Deposit', pct: 50, amount: grandTotal * 0.5, due: 'Upon Acceptance' },
                { milestone: 'Pre-Dispatch Balance', pct: 50, amount: grandTotal * 0.5, due: 'Before Dispatch' },
            ],
            items: (pi.items && pi.items.length > 0 ? pi.items : [
                {
                    id: `li-pi-${Date.now()}`,
                    description: 'Standard Commercial Quotation Package',
                    qty: 1,
                    unit: 'Unit',
                    rate: subtotal,
                    unitPrice: subtotal,
                    discount: 0,
                    tax: 18,
                    taxAmount: Math.round(subtotal * 0.18 * 100) / 100,
                    amount: Math.round(subtotal * 1.18 * 100) / 100,
                },
            ]).map((it) => {
                const origRate = Number(it.rate ?? it.unitPrice ?? 0);
                const uRate = scaleRatio < 1 ? Math.round(origRate * scaleRatio * 100) / 100 : origRate;
                const uTax = Number(it.tax ?? it.taxRate ?? 18);
                const uQty = Number(it.qty || 1);
                const uTaxAmt = Math.round(uRate * uQty * (uTax / 100) * 100) / 100;
                const uAmt = Math.round((uRate * uQty + uTaxAmt) * 100) / 100;
                const resolvedItemId = it.itemId || it.inventoryItemId || undefined;
                return {
                    ...it,
                    itemId: resolvedItemId,
                    inventoryItemId: resolvedItemId,
                    rate: uRate,
                    unitPrice: uRate,
                    originalRate: origRate,
                    tax: uTax,
                    taxRate: uTax,
                    taxAmount: uTaxAmt,
                    amount: uAmt,
                    lineTotal: it.lineTotal !== undefined ? (scaleRatio < 1 ? uAmt : Number(it.lineTotal)) : uAmt,
                };
            }),
            subtotal,
            discountTotal,
            taxableAmount,
            cgst,
            sgst,
            igst,
            tax: cgst + sgst + igst,
            // [PHASE-2E.1] GST party metadata for proforma print (intra/inter-state split)
            customerGstin: pi.customerGstin || pi.gstin || 'URP / Unregistered',
            placeOfSupply: pi.placeOfSupply || 'Maharashtra (27)',
            placeOfSupplyState: pi.placeOfSupplyState || String(pi.placeOfSupply || 'Maharashtra (27)').match(/(\d{2})/)?.[1] || '',
            otherCharges,
            roundOff,
            grandTotal,
            total: grandTotal,
            totalSalesValue: totalSalesVal,
            formalInvoiceAmount: formalInvoiceAmt,
            cashAmount: cashAmt,
            notes: pi.notes || 'Commercial Proforma Invoice.',
            termsAndConditions: pi.termsAndConditions || '',
        };

        // If formal invoice creation requested, spawn linked Sales Invoice
        if (pi.createInvoiceNow && formalInvoiceAmt > 0) {
            const invoiceItems = (newPI.items && newPI.items.length > 0 ? newPI.items : [
                {
                    id: `li-inv-${Date.now()}`,
                    description: `Formal Invoice for PI ${newPI.proformaNumber}`,
                    qty: 1,
                    unit: 'Unit',
                    rate: formalInvoiceAmt,
                    amount: formalInvoiceAmt,
                }
            ]).map(it => ({
                ...it,
                rate: (it.rate || it.amount) ? (Number(it.rate || it.amount) * (formalInvoiceAmt / (totalSalesVal || 1))) : formalInvoiceAmt,
                amount: it.amount ? (Number(it.amount) * (formalInvoiceAmt / (totalSalesVal || 1))) : formalInvoiceAmt,
            }));

            const invoicePayload = {
                customerId: pi.customerId,
                customer: pi.customer || '',
                billingAddress: newPI.billingAddress,
                shippingAddress: newPI.shippingAddress,
                proformaInvoiceId: newPI.id,
                linkedPi: newPI.proformaNumber,
                date: newPI.date,
                dueDate: pi.invoiceDueDate || addDaysISO(getCurrentISODate(), 30),
                status: pi.invoiceStatus || 'Draft',
                finalized: pi.invoiceStatus === 'Finalized',
                items: invoiceItems,
                lineItems: invoiceItems,
                total: formalInvoiceAmt,
                grandTotal: formalInvoiceAmt,
                amount: formalInvoiceAmt,
                totalSalesValue: totalSalesVal,
                formalInvoiceAmount: formalInvoiceAmt,
                cashAmount: cashAmt,
                notes: `Formal Tax Invoice generated directly with Proforma Invoice ${newPI.proformaNumber}.`,
            };

            const createdInv = createInvoice(invoicePayload);
            if (createdInv) {
                newPI.invoiceId = createdInv.id;
                newPI.invoiceNumber = createdInv.invoiceNumber;
            }
        }

        // Record the Cash Receipt only when the user ticked "Record Receipt"
        // (cash actually received now); otherwise it stays a cash due.
        if (pi.createCashReceiptNow && cashAmt > 0) {
            const createdCash = addPaymentIn({
                customerId: pi.customerId,
                customer: pi.customer || '',
                amount: cashAmt,
                mode: pi.cashMode || 'Cash',
                paymentType: 'WITHOUT_BILL',
                proformaInvoiceId: newPI.id,
                proformaInvoiceNumber: newPI.proformaNumber,
                reference: pi.cashRef || `CASH-${newPI.proformaNumber}`,
                notes: `Cash receipt allocated with Proforma Invoice ${newPI.proformaNumber}`,
            });
            if (createdCash) {
                newPI.cashReceiptId = createdCash.id;
                newPI.cashReceiptNumber = createdCash.receiptNumber || createdCash.paymentNumber;
            }
        }

        const normalizedPI = normalizeProformaInvoices([newPI])[0];
        setProformaInvoices((prev) => [normalizedPI, ...prev]);
        showToast(`Proforma Invoice ${normalizedPI.proformaNumber} created with split allocation.`);
        persistCreate('proformaInvoices', normalizedPI, setProformaInvoices);
        return normalizedPI;
    };

    const updateProformaInvoice = (id, updates) => {
        setProformaInvoices((prev) => prev.map((pi) => {
            if (pi.id !== id) return pi;
            const merged = { ...pi, ...updates };
            return normalizeProformaInvoices([merged])[0];
        }));
        persistUpdate('proformaInvoices', id, updates, setProformaInvoices);
        showToast(`Proforma Invoice updated.`);
    };

    const updateProformaInvoiceAllocation = async (proformaId, { formalInvoiceAmount, cashAmount, totalSalesValue, reason } = {}) => {
        const pi = proformaInvoices.find((p) => p.id === proformaId);
        if (!pi) return null;

        const formal = formalInvoiceAmount !== undefined ? Number(formalInvoiceAmount) : (Number(pi.formalInvoiceAmount) || 0);
        const cash = cashAmount !== undefined ? Number(cashAmount) : (Number(pi.cashAmount) || 0);
        const total = totalSalesValue !== undefined ? Number(totalSalesValue) : (Number(pi.totalSalesValue) || Number(pi.grandTotal || pi.total) || (formal + cash));

        if (isBackendEnabled() && isServerId(proformaId)) {
            try {
                const serverRecord = await pushAction('proformaInvoices', proformaId, 'allocate-split', {
                    formalInvoiceAmount: formal,
                    cashAmount: cash,
                    totalSalesValue: total,
                    reason,
                });
                if (serverRecord) {
                    reconcile(setProformaInvoices, proformaId, serverRecord);
                    refreshFromBackend();
                    showToast('Proforma invoice split updated successfully.');
                    return serverRecord;
                }
            } catch (err) {
                console.error('[ERP] proformaInvoices allocate-split failed:', err);
            }
        }

        let updated = null;
        setProformaInvoices((prev) => prev.map((item) => {
            if (item.id !== proformaId) return item;
            const origTotal = Number(item.totalSalesValue || item.grandTotal || item.total || total);
            const scale = (origTotal > 0 && formal > 0 && formal < origTotal) ? (formal / origTotal) : 1;
            const scaledSubtotal = Math.round((Number(item.subtotal) || 0) * scale * 100) / 100;
            const scaledTaxable = Math.round((Number(item.taxableAmount) || 0) * scale * 100) / 100;
            const scaledCgst = Math.round((Number(item.cgst) || 0) * scale * 100) / 100;
            const scaledSgst = Math.round((Number(item.sgst) || 0) * scale * 100) / 100;
            const scaledIgst = Math.round((Number(item.igst) || 0) * scale * 100) / 100;
            const scaledItems = (item.items || []).map((line) => {
                const origRate = Number(line.originalRate || line.rate || 0);
                const sRate = scale < 1 ? Math.round(origRate * scale * 100) / 100 : origRate;
                const qty = Number(line.qty || 1);
                const tRate = Number(line.tax || line.taxRate || 18);
                const tAmt = Math.round(sRate * qty * (tRate / 100) * 100) / 100;
                return {
                    ...line,
                    originalRate: origRate,
                    rate: sRate,
                    unitPrice: sRate,
                    taxAmount: tAmt,
                    amount: Math.round((sRate * qty + tAmt) * 100) / 100,
                    lineTotal: Math.round((sRate * qty + tAmt) * 100) / 100,
                };
            });
            updated = {
                ...item,
                totalSalesValue: total,
                formalInvoiceAmount: formal,
                cashAmount: cash,
                subtotal: scaledSubtotal || item.subtotal,
                taxableAmount: scaledTaxable || item.taxableAmount,
                cgst: scaledCgst,
                sgst: scaledSgst,
                igst: scaledIgst,
                tax: scaledCgst + scaledSgst + scaledIgst,
                grandTotal: formal > 0 ? formal : item.grandTotal,
                total: formal > 0 ? formal : item.total,
                items: scaledItems.length > 0 ? scaledItems : item.items,
            };
            return updated;
        }));
        showToast('Proforma invoice split updated locally.');
        return updated;
    };

    const updateProformaInvoiceStatus = (id, status) => {
        setProformaInvoices((prev) => prev.map((pi) => (pi.id === id ? { ...pi, status } : pi)));
        persistUpdate('proformaInvoices', id, { status }, setProformaInvoices);
        showToast(`Proforma status updated to ${status}.`);
    };

    const deleteProformaInvoice = (id) => {
        setProformaInvoices((prev) => prev.filter((pi) => pi.id !== id));
        persistDelete('proformaInvoices', id);
        showToast(`Proforma Invoice deleted.`);
    };

    /** Merge the server's challans for one proforma into the challan list. */
    const refreshProformaChallans = async (proformaId) => {
        const rows = await pullResource('deliveryChallans', { proformaInvoiceId: proformaId });
        if (!rows || rows.length === 0) return;
        setDeliveryChallans((prev) => {
            const byId = new Map(rows.map((row) => [String(row.id), row]));
            const merged = prev.map((dc) => (byId.has(String(dc.id)) ? { ...dc, ...byId.get(String(dc.id)) } : dc));
            const fresh = rows.filter((row) => !prev.some((dc) => String(dc.id) === String(row.id)));
            return [...fresh, ...merged];
        });
    };
    const convertProformaToInvoice = (proformaId, invoiceOverrides = {}) => {
        const pi = proformaInvoices.find((p) => p.id === proformaId);
        if (!pi) return undefined;

        const targetItems = invoiceOverrides.items || pi.items || [];
        if (!targetItems || targetItems.length === 0 || !targetItems.some(it => it.itemId || (it.name && it.name.trim()) || (it.description && it.description.trim()))) {
            showToast('Cannot generate Invoice: Proforma Invoice has no products.');
            return undefined;
        }
        const rawSubtotal = invoiceOverrides.subtotal ?? (targetItems.reduce((sum, item) => sum + (Number(item.rate ?? item.unitPrice ?? 0) * Number(item.qty || 1)), 0) || pi.subtotal || 0);
        const rawTax = invoiceOverrides.tax ?? (pi.cgst + pi.sgst + pi.igst || Math.round(rawSubtotal * 0.18 * 100) / 100);
        const rawTotal = invoiceOverrides.total ?? Math.round((rawSubtotal + rawTax) * 100) / 100;

        const totalPiVal = Number(pi.totalSalesValue || pi.grandTotal || pi.total || rawTotal);
        const formalAmt = Number(pi.formalInvoiceAmount !== undefined ? pi.formalInvoiceAmount : (totalPiVal || rawTotal));
        const cashAmt = Number(pi.cashAmount || 0);

        // GST is applied strictly to formal invoice amount; cash receipt has NO GST
        const scaleRatio = (totalPiVal > 0 && formalAmt > 0 && formalAmt < totalPiVal) ? (formalAmt / totalPiVal) : 1;
        const subtotal = Math.round(rawSubtotal * scaleRatio * 100) / 100;
        const tax = Math.round(rawTax * scaleRatio * 100) / 100;
        const grandTotal = formalAmt > 0 ? formalAmt : rawTotal;

        const scaledItems = targetItems.map((line) => {
            const unitRate = Number(line.rate ?? line.unitPrice ?? 0);
            const scaledRate = scaleRatio < 1 ? Math.round(unitRate * scaleRatio * 100) / 100 : unitRate;
            const qty = Number(line.qty || 1);
            return {
                ...line,
                rate: scaledRate,
                unitPrice: scaledRate,
                originalRate: unitRate,
                amount: Math.round(scaledRate * qty * 100) / 100,
            };
        });

        const nextInvNumber = `INV-2026-${String(invoices.length + 101).padStart(3, '0')}`;

        const newInvoice = {
            id: `inv-${Date.now()}`,
            invoiceNumber: nextInvNumber,
            customerId: pi.customerId,
            customer: pi.customer,
            billingAddress: createAddressSnapshot(pi.billingAddress),
            shippingAddress: createAddressSnapshot(pi.shippingAddress),
            salesOrderId: pi.salesOrderId,
            linkedSo: pi.linkedSo || (pi.salesOrderId ? (salesOrders.find((so) => so.id === pi.salesOrderId)?.orderNumber || '') : 'Direct Proforma'),
            proformaInvoiceId: pi.id,
            linkedPi: pi.proformaNumber,
            date: getCurrentDateFormatted(),
            dueDate: addDaysISO(getCurrentISODate(), 30),
            status: 'Draft',
            finalized: false,
            items: scaledItems,
            lineItems: scaledItems,
            subtotal,
            tax,
            total: grandTotal,
            grandTotal,
            amount: grandTotal,
            totalSalesValue: totalPiVal,
            formalInvoiceAmount: formalAmt,
            cashAmount: cashAmt,
            paidAmount: 0,
            balanceDue: grandTotal,
            notes: invoiceOverrides.notes || `Draft Sales Invoice generated against Proforma ${pi.proformaNumber}. ${pi.notes || ''}`,
            paymentTerms: pi.paymentTerms || 'Net 30',
        };

        // The cash portion becomes a cash due once the invoice is finalized;
        // it is recorded only when actually collected.

        const localInvoice = createInvoice(newInvoice, { persist: false });
        if (isServerId(pi.id)) {
            // The server clones the proforma into a linked Draft invoice and
            // marks the proforma Converted; lines edited on the way in replace
            // the cloned ones while the invoice is still a draft.
            persistVia(setInvoices, newInvoice.id, `Invoice from ${pi.proformaNumber}`, async () => {
                const created = await pushConvert('proformaInvoices', pi.id, 'convert-to-invoice', 'invoices');
                // The conversion also opens a Draft delivery challan for the
                // proforma: show it on /sales/delivery-challans without a reload.
                if (created) refreshProformaChallans(pi.id);
                if (!created || !invoiceOverrides.items) return created;
                return (await pushUpdate('invoices', created.id, { lineItems: targetItems })) || created;
            });
        } else {
            persistCreate('invoices', localInvoice, setInvoices);
        }

        // Update Proforma status to Converted
        setProformaInvoices((prev) => prev.map((p) => (p.id === proformaId ? {
            ...p,
            status: 'Converted',
            convertedInvoiceId: newInvoice.id,
            convertedInvoiceNumber: newInvoice.invoiceNumber,
        } : p)));

        showToast(`Proforma ${pi.proformaNumber} converted to Draft Invoice ${newInvoice.invoiceNumber}!`);
        return newInvoice;
    };
    const addZoneRequest = (newReq, { onServer: onReqServer, onError: onReqError } = {}) => {
        const req = {
            id: newReq.id || `req-${Date.now()}`,
            requestNumber: newReq.requestNumber ||
                `#REQ-${Math.floor(8000 + Math.random() * 900)}`,
            requestType: newReq.requestType || (newReq.itemId ? 'Part' : 'Category'),
            requestedBy: newReq.requestedBy || '',
            avatarInitials: newReq.avatarInitials || String(newReq.requestedBy || '').split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 2).toUpperCase(),
            product: newReq.product || '',
            sku: newReq.sku || '',
            itemId: newReq.itemId || '',
            category: newReq.category || '',
            categoryId: newReq.categoryId || '',
            projectId: newReq.projectId || null,
            projectCode: newReq.projectCode || '',
            projectName: newReq.projectName || '',
            stageId: newReq.stageId || null,
            stageName: newReq.stageName || '',
            qty: Number(newReq.qty ?? newReq.quantity ?? 1),
            uom: newReq.uom || 'Pcs',
            zone: newReq.zone || (newReq.projectCode ? `Project ${newReq.projectCode}` : 'Zone A'),
            targetSector: newReq.targetSector || newReq.zone || (newReq.projectCode ? `Project: ${newReq.projectCode}` : 'Zone A (Main)'),
            date: newReq.date || getCurrentDateFormatted(),
            submittedAt: newReq.submittedAt || 'Submitted just now',
            status: 'Requested',
            notes: newReq.notes || '',
            priority: newReq.priority || 'Normal',
            warehouseStock: newReq.warehouseStock ?? 0,
            managerSignoffNeeded: true,
            customPartName: newReq.customPartName || undefined,
        };
        setZoneRequests((prev) => [req, ...prev]);
        if (isBackendEnabled()) {
            persistCreate('zoneRequests', req, setZoneRequests, {
                onServer: (serverReq) => {
                    showToast(`Material request ${serverReq?.requestNumber || ''} queued.`.replace('  ', ' '));
                    onReqServer?.(serverReq);
                },
                onError: onReqError,
            });
        } else {
            showToast(`Material request ${req.requestNumber} queued.`);
            onReqServer?.(req);
        }
        return req;
    };
    const updateZoneRequestStatus = (id, newStatus, reason = '') => {
        setZoneRequests((prev) => prev.map((r) => {
            if (r.id !== id && r.requestNumber !== id)
                return r;

            // When approving or fulfilling, decrease stock from inventory if not already deducted
            if ((newStatus === 'Approved' || newStatus === 'Fulfilled') && r.status !== 'Approved' && r.status !== 'Fulfilled') {
                const targetItem = items.find((i) =>
                    (r.itemId && i.id === r.itemId) ||
                    (r.sku && i.sku?.toLowerCase() === r.sku?.toLowerCase()) ||
                    (r.product && i.name?.toLowerCase() === r.product?.toLowerCase())
                );
                if (targetItem) {
                    recordMovement({
                        itemId: targetItem.id,
                        itemSku: targetItem.sku,
                        itemName: targetItem.name,
                        type: 'ZONE_ISSUE',
                        quantity: -Number(r.qty || 1),
                        unitCost: targetItem.costPrice || 0,
                        referenceType: 'ZoneRequest',
                        referenceId: r.id,
                        referenceNumber: r.requestNumber,
                        notes: `Material request approved${r.projectCode ? ` for project ${r.projectCode}` : ''}`,
                    });
                }
            }

            return {
                ...r,
                status: newStatus,
                rejectReason: newStatus === 'Rejected' ? (reason || r.rejectReason || 'Declined by reviewer') : r.rejectReason,
            };
        }));

        persistUpdate('zoneRequests', id, { status: newStatus, reject_reason: reason }, setZoneRequests);

        if (newStatus === 'Approved') {
            showToast(`Request approved & stock decreased from inventory.`);
        } else if (newStatus === 'Rejected') {
            showToast(`Request rejected.`);
        } else if (newStatus === 'Fulfilled') {
            showToast(`Request fulfilled.`);
        }
    };
    const updateZoneRequest = updateZoneRequestStatus;
    const addInventoryItem = (item) => {
        const isService = item.itemKind === 'Service';
        const isSerial = item.trackingMode === 'Serial';
        const serials = Array.isArray(item.serialNumbers) ? item.serialNumbers : [];
        const calculatedQty = isService ? 0 : (isSerial ? serials.length : (item.availableQty ?? 10));
        const newItem = {
            // Keep every field the form sent (item type, grade, location,
            // metal dimensions...): the create payload is built from this
            // record, and these used to be dropped here (E2E 2026-11-26).
            ...item,
            id: item.id || `itm-${Date.now()}`,
            sku: item.sku || `ITM-${Math.floor(1000 + Math.random() * 9000)}`,
            name: item.name || 'New Hardware Item',
            category: item.category || 'General',
            categoryId: item.categoryId || undefined,
            itemKind: item.itemKind || 'Standalone',
            vendor: item.vendor || '',
            description: item.description || '',
            lifecycleStatus: item.lifecycleStatus || 'Active',
            uom: item.uom || 'Unit',
            purchaseUnit: item.purchaseUnit || item.uom || 'Unit',
            salesUnit: item.salesUnit || item.uom || 'Unit',
            unitConversionFactor: Number(item.unitConversionFactor) || 1,
            // ── [PHASE-2A] Weight-based item fields (Sweven steel: bought/sold by weight) ──
            // isWeightItem marks steel/profiles that are weighed at intake instead of counted;
            // theoreticalWeight = expected kg per unit; tolerancePct = allowed variance %
            //   before a receipt auto-flags 'Pending Approval' (default ±2%).
            isWeightItem: Boolean(item.isWeightItem),
            theoreticalWeight: Number(item.theoreticalWeight) || 0,
            tolerancePct: item.tolerancePct !== undefined && item.tolerancePct !== '' ? Number(item.tolerancePct) : 2,
            weightUnit: item.weightUnit || 'kg',
            trackingMode: isService ? 'None' : (item.trackingMode || 'Quantity'),
            serialNumbers: serials,
            batchNumber: item.batchNumber || undefined,
            lotNumber: item.lotNumber || undefined,
            manufactureDate: item.manufactureDate || undefined,
            expiryDate: item.expiryDate || undefined,
            taxRate: Number(item.taxRate !== undefined ? item.taxRate : 18),
            // ── [PHASE-2E.1] GST compliance: HSN (goods) / SAC (services) code per item ──
            //   Shown on tax invoices & proformas; defaults per steel category.
            hsnCode: item.hsnCode || (item.itemKind === 'Service' ? item.sacCode || '' : mapCategoryToHSN(item.category)),
            sacCode: item.sacCode || '',
            warrantyApplicable: Boolean(item.warrantyApplicable),
            warrantyPeriod: item.warrantyPeriod !== undefined ? Number(item.warrantyPeriod) : 1,
            warrantyUnit: item.warrantyUnit || 'Years',
            warrantyStartEvent: item.warrantyStartEvent || 'Delivery',
            manufacturerWarrantyPeriod: item.manufacturerWarrantyPeriod !== undefined ? Number(item.manufacturerWarrantyPeriod) : undefined,
            manufacturerWarrantyUnit: item.manufacturerWarrantyUnit || undefined,
            availableQty: calculatedQty,
            reservedQty: item.reservedQty ?? 0,
            reorderLevel: item.reorderLevel ?? 5,
            costPrice: item.costPrice ?? 50,
            sellingPrice: item.sellingPrice ?? 90,
            location: item.location || '',
            status: isService ? 'Optimal' : (calculatedQty <= (item.reorderLevel ?? 5) / 2 ? 'Critical' : calculatedQty <= (item.reorderLevel ?? 5) ? 'Low Stock' : 'Optimal'),
            image: item.image || item.imageUrl || '',
            imageUrl: item.imageUrl || item.image || '',
            imageFileId: item.imageFileId || undefined,
            customFieldValues: item.customFieldValues || {},
        };
        setItems((prev) => [newItem, ...prev]);
        // Record initial movement seed for physical items
        if (!isService && newItem.availableQty > 0) {
            recordMovement({
                itemId: newItem.id,
                itemSku: newItem.sku,
                itemName: newItem.name,
                type: 'ADJUSTMENT',
                quantity: newItem.availableQty,
                unitCost: newItem.costPrice,
                referenceType: 'StockAdjustment',
                referenceId: `init-${newItem.id}`,
                referenceNumber: 'INITIAL-STOCK',
                serials: newItem.serialNumbers,
                notes: `Initial master catalog stock intake${newItem.batchNumber ? ` (Batch: ${newItem.batchNumber})` : ''}`,
            });
        }
        showToast(`SKU ${newItem.sku} added to Master.`);
        // Opening stock rides along on the create; after that `availableQty`
        // comes off the movement ledger and is never written directly.
        persistCreate('items', newItem, setItems, {
            onServer: (serverItem) => {
                // The BOM was keyed to the local id; move it to the server id.
                if (!serverItem?.id || serverItem.id === newItem.id) return;
                setItemParts((prev) => prev.map((p) => (p.parentItemId === newItem.id ? { ...p, parentItemId: serverItem.id } : p)));
                if (Array.isArray(item.bomLines) && item.bomLines.length > 0) {
                    syncItemBomToServer(serverItem.id, item.bomLines);
                }
            },
        });
        return newItem;
    };
    const updateInventoryItem = (id, updates) => {
        setItems((prev) => prev.map((item) => {
            if (item.id !== id && item.sku !== id)
                return item;
            const isService = updates.itemKind ? updates.itemKind === 'Service' : item.itemKind === 'Service';
            const isSerial = updates.trackingMode ? updates.trackingMode === 'Serial' : item.trackingMode === 'Serial';
            const serials = updates.serialNumbers !== undefined ? (Array.isArray(updates.serialNumbers) ? updates.serialNumbers : []) : (item.serialNumbers || []);
            const updatedAvailableQty = isService ? 0 : (isSerial ? serials.length : (updates.availableQty !== undefined ? updates.availableQty : item.availableQty));
            const reorderLvl = updates.reorderLevel !== undefined ? updates.reorderLevel : item.reorderLevel;
            const computedStatus = isService
                ? 'Optimal'
                : updatedAvailableQty <= reorderLvl / 2
                ? 'Critical'
                : updatedAvailableQty <= reorderLvl
                ? 'Low Stock'
                : 'Optimal';
            const updated = {
                ...item,
                ...updates,
                serialNumbers: serials,
                availableQty: updatedAvailableQty,
                status: computedStatus,
            };
            return updated;
        }));
        // Resolves { ok, error } and never rejects: a refused PATCH (e.g. an
        // Item Type that does not match the category) must surface in the
        // form, not as an uncaught ApiError. persistUpdate already toasts it.
        return persistUpdate('items', id, updates, setItems)
            .then(() => {
                showToast(`Item updated successfully.`);
                return { ok: true };
            })
            .catch((error) => ({ ok: false, error }));
    };
    const deleteInventoryItem = async (id) => {
        try {
            await persistDelete('items', id, setItems);
            setItems((prev) => prev.filter((item) => item.id !== id && item.sku !== id));
            showToast('Item archived successfully.');
            return true;
        } catch (err) {
            showToast(err?.message || 'Could not archive item.');
            throw err;
        }
    };
    const addSerialNumbers = (itemId, serials) => {
        if (!Array.isArray(serials) || serials.length === 0) return;
        setItems((prev) => prev.map((item) => {
            if (item.id === itemId || item.sku?.toLowerCase() === itemId?.toLowerCase()) {
                const current = item.serialNumbers || [];
                const updated = Array.from(new Set([...current, ...serials.filter(Boolean)]));
                return {
                    ...item,
                    trackingMode: 'Serial',
                    serialNumbers: updated,
                    availableQty: updated.length,
                };
            }
            return item;
        }));
    };
    const removeSerialNumbers = (itemId, serialsToRemove) => {
        if (!Array.isArray(serialsToRemove) || serialsToRemove.length === 0) return;
        const removeSet = new Set(serialsToRemove.map((s) => String(s).trim().toLowerCase()));
        setItems((prev) => prev.map((item) => {
            if (item.id === itemId || item.sku?.toLowerCase() === itemId?.toLowerCase()) {
                const current = item.serialNumbers || [];
                const updated = current.filter((s) => !removeSet.has(String(s).trim().toLowerCase()));
                return {
                    ...item,
                    serialNumbers: updated,
                    availableQty: updated.length,
                };
            }
            return item;
        }));
    };
    /** The `customers` row for a party the server just returned. */
    const partyAsCustomer = (party) => ({
        id: party.id,
        code: party.code,
        name: party.name,
        contactPerson: party.contacts?.[0]?.name || '',
        email: party.email || '',
        phone: party.phone || '',
        balance: Number(party.balance) || 0,
        creditLimit: Number(party.creditLimit) || 0,
        availableCredit: Number(party.availableCredit ?? (Number(party.balance) < 0 ? Math.abs(Number(party.balance)) : 0)),
        status: party.status || 'Active',
        ownerId: party.ownerId || null,
        ownerName: party.ownerName || '',
    });

    /** The `vendors` row for the same. */
    const partyAsVendor = (party) => ({
        id: party.id,
        code: party.code,
        name: party.name,
        contactPerson: party.contacts?.[0]?.name || '',
        email: party.email || '',
        phone: party.phone || '',
        balance: Number(party.balance) || 0,
        paymentTerms: party.paymentTerms || 'Net 30',
        pmsAdvancePaymentPercentage: party.pmsAdvancePaymentPercentage !== undefined ? Number(party.pmsAdvancePaymentPercentage) : (party.pms_advance_payment_percentage !== undefined ? Number(party.pms_advance_payment_percentage) : 0),
        pms_advance_payment_percentage: party.pms_advance_payment_percentage !== undefined ? Number(party.pms_advance_payment_percentage) : (party.pmsAdvancePaymentPercentage !== undefined ? Number(party.pmsAdvancePaymentPercentage) : 0),
        status: party.status || 'Active',
    });

    const addParty = (p) => {
        const newParty = {
            id: p.id || `pty-${Date.now()}`,
            code: p.code || `PARTY-${String(parties.length + 1).padStart(3, '0')}`,
            type: p.type || 'Customer',
            name: p.name || 'New Enterprise Partner',
            phone: p.phone || '',
            email: p.email || '',
            gstTreatment: p.gstTreatment || 'Registered Business',
            gstin: p.gstin || '',
            placeOfSupply: p.placeOfSupply || 'Maharashtra (27)',
            gstNotes: p.gstNotes || '',
            tdsApplicable: p.tdsApplicable ?? false,
            tdsSection: p.tdsSection || '',
            tdsRate: p.tdsRate ?? 0,
            tcsApplicable: p.tcsApplicable ?? false,
            tcsRate: p.tcsRate ?? 0,
            ledgerAccount: p.ledgerAccount || (p.type === 'Vendor' ? '2010 - Accounts Payable' : '1210 - Accounts Receivable'),
            creditLimit: p.creditLimit ?? (p.type === 'Vendor' ? 0 : 50000),
            paymentTerms: p.paymentTerms || 'Net 30',
            pmsAdvancePaymentPercentage: p.pmsAdvancePaymentPercentage !== undefined ? Number(p.pmsAdvancePaymentPercentage) : (p.pms_advance_payment_percentage !== undefined ? Number(p.pms_advance_payment_percentage) : 0),
            pms_advance_payment_percentage: p.pms_advance_payment_percentage !== undefined ? Number(p.pms_advance_payment_percentage) : (p.pmsAdvancePaymentPercentage !== undefined ? Number(p.pmsAdvancePaymentPercentage) : 0),
            bankAccountNumber: p.bankAccountNumber || '',
            ifscCode: p.ifscCode || '',
            bankName: p.bankName || '',
            accountHolderName: p.accountHolderName || '',
            openingBalance: p.openingBalance !== undefined && p.openingBalance !== '' ? Math.abs(Number(p.openingBalance)) : 0,
            balance: p.balance !== undefined && p.balance !== ''
                ? Number(p.balance)
                : (p.openingBalance
                    ? (p.type === 'Vendor' ? Math.abs(Number(p.openingBalance)) : -Math.abs(Number(p.openingBalance)))
                    : 0),
            billingAddress: p.billingAddress || { line1: '', line2: '', city: '', state: '', pincode: '' },
            shippingAddress: p.shippingAddress || { line1: '', line2: '', city: '', state: '', pincode: '' },
            contacts: p.contacts && p.contacts.length > 0 ? p.contacts : [
                { id: `cnt-${Date.now()}`, name: p.name || 'Primary POC', role: 'Business Executive', phone: p.phone || '', email: p.email || '' },
            ],
            status: p.status || 'Active',
            createPortalLogin: p.createPortalLogin !== undefined ? Boolean(p.createPortalLogin) : undefined,
            hasPortalLogin: p.createPortalLogin !== undefined ? Boolean(p.createPortalLogin) : Boolean(p.hasPortalLogin),
            portalEmail: p.createPortalLogin ? (p.email || '') : (p.portalEmail || ''),
            portalPassword: p.portalPassword ? String(p.portalPassword) : undefined,
            // Sales owner; null lets the server default it (a sales person's own).
            ownerId: p.ownerId || null,
            ownerName: p.ownerName || '',
        };
        setParties((prev) => [newParty, ...prev]);
        // Also sync into customers / vendors state for backward compatibility.
        // `persist: false` on both: this party is a single row server-side and
        // is posted once, below, not once per projection.
        if (newParty.type === 'Customer' || newParty.type === 'Both') {
            addCustomer({
                id: newParty.id,
                code: newParty.code,
                name: newParty.name,
                contactPerson: newParty.contacts[0]?.name ?? '',
                email: newParty.email,
                phone: newParty.phone,
                balance: newParty.balance,
                creditLimit: newParty.creditLimit ?? 50000,
                pmsAdvancePaymentPercentage: newParty.pmsAdvancePaymentPercentage,
                pms_advance_payment_percentage: newParty.pmsAdvancePaymentPercentage,
                status: newParty.status || 'Active',
                ownerId: newParty.ownerId,
                ownerName: newParty.ownerName,
            }, { persist: false });
        }
        if (newParty.type === 'Vendor' || newParty.type === 'Both') {
            addVendor({
                id: newParty.id,
                code: newParty.code,
                name: newParty.name,
                category: 'General',
                contactPerson: newParty.contacts[0]?.name ?? '',
                email: newParty.email,
                phone: newParty.phone,
                balance: newParty.balance,
                paymentTerms: newParty.paymentTerms ?? 'Net 30',
                status: newParty.status === 'Active' ? 'Active' : 'Inactive',
            }, { persist: false });
        }
        if (newParty.createPortalLogin && newParty.email) {
            showToast(`Party ${newParty.name} registered. Customer portal login access emailed to ${newParty.email}.`);
        } else {
            showToast(`Party ${newParty.name} (${newParty.type}) registered.`);
        }
        // The server allocates the CUST-/VEND- code, so the row the user sees
        // after the round trip carries the real one.
        persistCreate('parties', newParty, setParties, {
            also: [
                { setter: setCustomers, map: partyAsCustomer },
                { setter: setVendors, map: partyAsVendor },
            ],
        });
        return newParty;
    };
    const updateParty = (id, updates) => {
        const targetBal = updates.balance !== undefined && updates.balance !== ''
            ? Number(updates.balance)
            : undefined;

        const applyUpdate = (p) => {
            if (p.id !== id && p.code !== id) return p;
            const oldOpening = Number(p.openingBalance ?? p.opening_balance ?? 0);
            const newOpening = updates.openingBalance !== undefined && updates.openingBalance !== ''
                ? Number(updates.openingBalance)
                : oldOpening;
            const diff = newOpening - oldOpening;
            const resolvedBalance = targetBal !== undefined
                ? targetBal
                : (updates.openingBalance !== undefined
                    ? ((p.type === 'Vendor' || updates.type === 'Vendor') ? Math.abs(newOpening) : -Math.abs(newOpening))
                    : (Number(p.balance) || 0));

            return {
                ...p,
                ...updates,
                hasPortalLogin: updates.createPortalLogin !== undefined ? Boolean(updates.createPortalLogin) : (updates.hasPortalLogin ?? p.hasPortalLogin),
                portalEmail: updates.createPortalLogin ? (updates.email || updates.portalEmail || p.portalEmail || p.email) : (updates.portalEmail ?? p.portalEmail),
                openingBalance: newOpening,
                balance: resolvedBalance,
            };
        };

        // Send the owner only when it changed: a stale owner (since
        // deactivated) would otherwise fail validation for unrelated edits.
        const currentParty = parties.find((p) => p.id === id || p.code === id);
        const serverUpdates = { ...updates };
        if (currentParty && String(serverUpdates.ownerId ?? '') === String(currentParty.ownerId ?? '')) {
            delete serverUpdates.ownerId;
        }

        setParties((prev) => prev.map(applyUpdate));
        setCustomers((prev) => prev.map(applyUpdate));
        setVendors((prev) => prev.map(applyUpdate));
        persistUpdate('parties', id, serverUpdates, setParties, {
            also: [
                { setter: setCustomers, map: partyAsCustomer },
                { setter: setVendors, map: partyAsVendor },
            ],
        });
        if ((updates.createPortalLogin || updates.portalPassword) && (updates.email || updates.portalEmail)) {
            showToast(`Party updated. Customer portal credentials emailed to ${updates.email || updates.portalEmail}.`);
        } else {
            showToast(`Party updated.`);
        }
    };
    const addUnit = (u) => {
        const newUnit = {
            id: u.id || `uom-${Date.now()}`,
            code: u.code || 'unit',
            label: u.label || u.code || 'Unit',
        };
        setUnits((prev) => [...prev, newUnit]);
        showToast(`Unit ${newUnit.label} added.`);
        persistCreate('units', newUnit, setUnits);
        return newUnit;
    };
    const addCategoryPart = (part) => {
        const newPart = {
            id: part.id || `cp-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            categoryId: part.categoryId,
            itemId: part.itemId,
            defaultQty: Number(part.defaultQty) || 1,
        };
        setCategoryParts((prev) => [...prev, newPart]);
        showToast(`Sub-part linked to category BOM.`);
        return newPart;
    };
    const removeCategoryPart = (id) => {
        setCategoryParts((prev) => prev.filter((p) => p.id !== id));
        showToast(`Sub-part removed from category BOM.`);
    };
    const addItemPart = (part) => {
        const newItemPart = {
            id: part.id || `ip-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            parentItemId: part.parentItemId || '',
            partItemId: part.partItemId || '',
            requiredQty: Number(part.requiredQty) || 1,
        };
        setItemParts((prev) => [...prev, newItemPart]);
        showToast(`BOM part linked to machine.`);
        return newItemPart;
    };
    const updateItemPart = (id, updates) => {
        setItemParts((prev) => prev.map((p) => (p.id === id ? { ...p, ...updates } : p)));
        showToast(`Machine BOM part updated.`);
    };
    const removeItemPart = (id) => {
        setItemParts((prev) => prev.filter((p) => p.id !== id));
        showToast(`Machine BOM part removed.`);
    };
    /**
     * Make the server's BOM (`/inventory/items/{id}/parts/`) match `partsList`.
     * The BOM used to live only in this browser's localStorage, so it never
     * reached the database or another device (E2E 2026-11-26).
     */
    const syncItemBomToServer = async (serverItemId, partsList) => {
        if (!isBackendEnabled() || !isServerId(serverItemId)) return;
        const wanted = new Map();
        (partsList || []).forEach((p) => {
            const partId = p.partItemId || p.itemId;
            if (isServerId(partId) && partId !== serverItemId) {
                wanted.set(String(partId), Number(p.requiredQty || p.qty || p.defaultQty) || 1);
            }
        });
        try {
            const res = await api.get(`/inventory/items/${serverItemId}/parts/`);
            const current = Array.isArray(res) ? res : (res?.data || res?.results || []);
            for (const line of current) {
                const partId = String(line.partItemId);
                const qty = Number(line.requiredQty ?? line.required_qty) || 0;
                if (!wanted.has(partId)) {
                    await api.delete(`/inventory/items/${serverItemId}/parts/${line.id}/`);
                } else {
                    if (Math.abs(qty - wanted.get(partId)) > 0.0001) {
                        await api.patch(`/inventory/items/${serverItemId}/parts/${line.id}/`, { requiredQty: wanted.get(partId) });
                    }
                    wanted.delete(partId);
                }
            }
            for (const [partItemId, requiredQty] of wanted) {
                await api.post(`/inventory/items/${serverItemId}/parts/`, { partItemId, requiredQty });
            }
        } catch (err) {
            console.warn('[ERP] could not save BOM:', err);
            showToast(`BOM not saved — ${describeError(err)}`);
        }
    };
    const setItemPartsForParent = (parentItemId, partsList) => {
        if (!parentItemId) return;
        syncItemBomToServer(parentItemId, partsList);
        setItemParts((prev) => {
            const filtered = prev.filter((p) => p.parentItemId !== parentItemId);
            const newEntries = (partsList || []).map((p, idx) => ({
                id: p.id || `ip-${Date.now()}-${idx}-${Math.floor(Math.random() * 1000)}`,
                parentItemId,
                partItemId: p.partItemId || p.itemId,
                requiredQty: Number(p.requiredQty || p.qty || p.defaultQty) || 1,
            })).filter(p => p.partItemId);
            const updated = [...filtered, ...newEntries];
            try {
                localStorage.setItem('evenmore_item_parts', JSON.stringify(updated));
            } catch (err) {
                console.warn('Failed storing itemParts:', err);
            }
            return updated;
        });
    };
    const setCategoryPartsForCategory = (categoryId, partsList) => {
        if (!categoryId) return;
        setCategoryParts((prev) => {
            const filtered = prev.filter((p) => p.categoryId !== categoryId);
            const newEntries = (partsList || []).map((p, idx) => ({
                id: p.id || `cp-${Date.now()}-${idx}-${Math.floor(Math.random() * 1000)}`,
                categoryId,
                itemId: p.partItemId || p.itemId,
                defaultQty: Number(p.requiredQty || p.qty || p.defaultQty) || 1,
            })).filter(p => p.itemId);
            const updated = [...filtered, ...newEntries];
            try {
                localStorage.setItem('evenmore_category_parts', JSON.stringify(updated));
            } catch (err) {
                console.warn('Failed storing categoryParts:', err);
            }
            return updated;
        });
    };

    useEffect(() => {
        try {
            localStorage.setItem('evenmore_category_parts', JSON.stringify(categoryParts));
        } catch (e) {}
    }, [categoryParts]);

    useEffect(() => {
        try {
            localStorage.setItem('evenmore_item_parts', JSON.stringify(itemParts));
        } catch (e) {}
    }, [itemParts]);

    // Derived compatibility helpers with live calculated vendor balances
    const resolvedParties = useMemo(() => {
        return parties.map((p) => {
            if (p.balance !== undefined && p.balance !== null) {
                return p;
            }
            if (p.type === 'Vendor' || p.type === 'Both') {
                const calcBal = getPartyCalculatedBalance(p);
                return { ...p, balance: calcBal };
            }
            return p;
        });
    }, [parties, getPartyCalculatedBalance]);

    const resolvedVendors = useMemo(() => {
        return vendors.map((v) => {
            if (v.balance !== undefined && v.balance !== null) {
                return v;
            }
            const calcBal = getPartyCalculatedBalance(v);
            return { ...v, balance: calcBal };
        });
    }, [vendors, getPartyCalculatedBalance]);

    const customersFromParties = parties
        .filter((p) => p.type === 'Customer' || p.type === 'Both')
        .map((p) => ({
            id: p.id,
            code: p.code,
            name: p.name,
            contactPerson: p.contacts?.[0]?.name ?? '',
            email: p.email,
            phone: p.phone,
            balance: p.balance,
            creditLimit: p.creditLimit ?? 0,
            availableCredit: Number(p.availableCredit ?? (Number(p.balance) < 0 ? Math.abs(Number(p.balance)) : 0)),
            status: p.status || 'Active',
        }));

    const vendorsFromParties = resolvedParties
        .filter((p) => p.type === 'Vendor' || p.type === 'Both')
        .map((p) => ({
            id: p.id,
            code: p.code,
            name: p.name,
            category: 'General',
            contactPerson: p.contacts?.[0]?.name ?? '',
            email: p.email,
            phone: p.phone,
            balance: p.balance,
            paymentTerms: p.paymentTerms ?? 'Net 30',
            status: p.status || 'Active',
        }));
    const adjustItemStock = (idOrSku, adjustment, isAbsolute = false, reason = 'Manual Stock Adjustment') => {
        const targetItem = items.find((i) => i.id === idOrSku || i.sku?.toLowerCase() === idOrSku?.toLowerCase());
        if (!targetItem)
            return;
        const diff = isAbsolute ? adjustment - targetItem.availableQty : adjustment;
        if (diff === 0)
            return;
        recordMovement({
            itemId: targetItem.id,
            itemSku: targetItem.sku,
            itemName: targetItem.name,
            type: 'ADJUSTMENT',
            quantity: diff,
            unitCost: targetItem.costPrice,
            referenceType: 'StockAdjustment',
            referenceId: `adj-${Date.now()}`,
            referenceNumber: `ADJ-${Math.floor(1000 + Math.random() * 9000)}`,
            notes: reason,
        });
        if (isBackendEnabled() && isServerId(targetItem.id)) {
            inventoryService.adjustStock({
                itemId: targetItem.id,
                quantity: diff,
                isAbsolute: false,
                notes: reason,
            }).catch((err) => {
                console.warn('[ERPContext] adjustStock backend sync error:', err);
            });
        }
        showToast(`Stock for ${targetItem.sku} adjusted by ${diff > 0 ? '+' : ''}${diff} units.`);
    };
    const addCustomer = (cust, { persist = true } = {}) => {
        const newCust = {
            id: cust.id || `cust-${Date.now()}`,
            code: cust.code || `CUST-${String(customers.length + 1).padStart(3, '0')}`,
            name: cust.name || 'New Client Account',
            contactPerson: cust.contactPerson || '',
            email: cust.email || '',
            phone: cust.phone || '',
            balance: cust.balance ?? 0,
            creditLimit: cust.creditLimit ?? 25000,
            pmsAdvancePaymentPercentage: cust.pmsAdvancePaymentPercentage !== undefined ? Number(cust.pmsAdvancePaymentPercentage) : (cust.pms_advance_payment_percentage !== undefined ? Number(cust.pms_advance_payment_percentage) : 0),
            pms_advance_payment_percentage: cust.pms_advance_payment_percentage !== undefined ? Number(cust.pms_advance_payment_percentage) : (cust.pmsAdvancePaymentPercentage !== undefined ? Number(cust.pmsAdvancePaymentPercentage) : 0),
            status: cust.status || 'Active',
            ownerId: cust.ownerId || null,
            ownerName: cust.ownerName || '',
        };
        setCustomers((prev) => {
            const exists = prev.some(c => c.id === newCust.id || c.code === newCust.code);
            return exists ? prev.map(c => c.id === newCust.id ? { ...c, ...newCust } : c) : [newCust, ...prev];
        });

        // Synchronize automatically with Parties
        setParties((prev) => {
            const exists = prev.some(p => p.id === newCust.id || p.code === newCust.code || (p.name && String(p.name ?? '').toLowerCase() === String(newCust.name ?? '').toLowerCase()));
            if (exists) {
                return prev.map(p => (p.id === newCust.id || p.code === newCust.code || (p.name && String(p.name ?? '').toLowerCase() === String(newCust.name ?? '').toLowerCase())) ? {
                    ...p,
                    name: newCust.name,
                    email: newCust.email || p.email,
                    phone: newCust.phone || p.phone,
                    balance: newCust.balance ?? p.balance,
                    creditLimit: newCust.creditLimit ?? p.creditLimit,
                    pmsAdvancePaymentPercentage: newCust.pmsAdvancePaymentPercentage ?? p.pmsAdvancePaymentPercentage,
                    pms_advance_payment_percentage: newCust.pmsAdvancePaymentPercentage ?? p.pms_advance_payment_percentage,
                } : p);
            }
            const newParty = {
                id: newCust.id,
                code: newCust.code,
                name: newCust.name,
                type: 'Customer',
                partyType: 'Customer',
                contactPerson: newCust.contactPerson,
                email: newCust.email,
                phone: newCust.phone,
                balance: newCust.balance ?? 0,
                creditLimit: newCust.creditLimit ?? 25000,
                pmsAdvancePaymentPercentage: newCust.pmsAdvancePaymentPercentage ?? 0,
                pms_advance_payment_percentage: newCust.pmsAdvancePaymentPercentage ?? 0,
                status: newCust.status || 'Active',
                ownerId: newCust.ownerId,
                ownerName: newCust.ownerName,
                billingAddress: { line1: '', city: '', state: '', pincode: '' },
                shippingAddress: { line1: '', city: '', state: '', pincode: '' },
                contacts: [{ id: `cnt-${Date.now()}`, name: newCust.contactPerson || newCust.name, role: 'Primary Contact', phone: newCust.phone, email: newCust.email }],
            };
            return [newParty, ...prev];
        });

        showToast(`Customer ${newCust.name} created and synced to Parties.`);
        // `persist: false` when called from addParty, which posts the party itself.
        if (persist) {
            persistCreate('parties', { ...newCust, type: 'Customer' }, setParties, {
                also: [{ setter: setCustomers, map: partyAsCustomer }],
            });
        }
        return newCust;
    };
    const updateCustomer = (id, updates) => {
        setCustomers((prev) => prev.map((c) => (c.id === id ? { ...c, ...updates } : c)));
        const targetBal = updates.balance !== undefined && updates.balance !== ''
            ? Number(updates.balance)
            : undefined;

        const applyUpdate = (p) => {
            if (p.id !== id && p.code !== id) return p;
            const oldOpening = Number(p.openingBalance ?? p.opening_balance ?? 0);
            const newOpening = updates.openingBalance !== undefined && updates.openingBalance !== ''
                ? Number(updates.openingBalance)
                : oldOpening;
            const diff = newOpening - oldOpening;
            const resolvedBalance = targetBal !== undefined
                ? targetBal
                : (updates.openingBalance !== undefined
                    ? -Math.abs(newOpening)
                    : (Number(p.balance) || 0));

            return {
                ...p,
                ...updates,
                openingBalance: newOpening,
                balance: resolvedBalance,
            };
        };

        setParties((prev) => prev.map(applyUpdate));
        setCustomers((prev) => prev.map(applyUpdate));
        setVendors((prev) => prev.map(applyUpdate));
        persistUpdate('customers', id, updates, setCustomers);
    };
    const addVendor = (ven, { persist = true } = {}) => {
        const newVendor = {
            id: ven.id || `ven-${Date.now()}`,
            code: ven.code || `VEND-${String(vendors.length + 1).padStart(3, '0')}`,
            name: ven.name || 'New Supplier Entity',
            category: ven.category || 'Direct Hardware',
            contactPerson: ven.contactPerson || '',
            email: ven.email || '',
            phone: ven.phone || '',
            balance: ven.balance ?? 0,
            paymentTerms: ven.paymentTerms || 'Net 30',
            status: ven.status || 'Active',
        };
        setVendors((prev) => {
            const exists = prev.some(v => v.id === newVendor.id || v.code === newVendor.code);
            return exists ? prev.map(v => v.id === newVendor.id ? { ...v, ...newVendor } : v) : [newVendor, ...prev];
        });

        // Synchronize automatically with Parties
        setParties((prev) => {
            const exists = prev.some(p => p.id === newVendor.id || p.code === newVendor.code || (p.name && String(p.name ?? '').toLowerCase() === String(newVendor.name ?? '').toLowerCase()));
            if (exists) {
                return prev.map(p => (p.id === newVendor.id || p.code === newVendor.code || (p.name && String(p.name ?? '').toLowerCase() === String(newVendor.name ?? '').toLowerCase())) ? {
                    ...p,
                    name: newVendor.name,
                    email: newVendor.email || p.email,
                    phone: newVendor.phone || p.phone,
                    balance: newVendor.balance ?? p.balance,
                    paymentTerms: newVendor.paymentTerms ?? p.paymentTerms,
                } : p);
            }
            const newParty = {
                id: newVendor.id,
                code: newVendor.code,
                name: newVendor.name,
                type: 'Vendor',
                partyType: 'Vendor',
                category: newVendor.category,
                contactPerson: newVendor.contactPerson,
                email: newVendor.email,
                phone: newVendor.phone,
                balance: newVendor.balance ?? 0,
                paymentTerms: newVendor.paymentTerms || 'Net 30',
                status: newVendor.status || 'Active',
                billingAddress: { line1: '', city: '', state: '', pincode: '' },
                shippingAddress: { line1: '', city: '', state: '', pincode: '' },
                contacts: [{ id: `cnt-${Date.now()}`, name: newVendor.contactPerson || newVendor.name, role: 'Sales Contact', phone: newVendor.phone, email: newVendor.email }],
            };
            return [newParty, ...prev];
        });

        showToast(`Vendor ${newVendor.name} added and synced to Parties.`);
        if (persist) {
            persistCreate('parties', { ...newVendor, type: 'Vendor' }, setParties, {
                also: [{ setter: setVendors, map: partyAsVendor }],
            });
        }
        return newVendor;
    };
    const updateVendor = (id, updates) => {
        setVendors((prev) => prev.map((v) => (v.id === id ? { ...v, ...updates } : v)));
        const targetBal = updates.balance !== undefined && updates.balance !== ''
            ? Number(updates.balance)
            : undefined;

        const applyUpdate = (p) => {
            if (p.id !== id && p.code !== id) return p;
            const oldOpening = Number(p.openingBalance ?? p.opening_balance ?? 0);
            const newOpening = updates.openingBalance !== undefined && updates.openingBalance !== ''
                ? Number(updates.openingBalance)
                : oldOpening;
            const diff = newOpening - oldOpening;
            const resolvedBalance = targetBal !== undefined
                ? targetBal
                : (updates.openingBalance !== undefined
                    ? Math.abs(newOpening)
                    : (Number(p.balance) || 0));

            return {
                ...p,
                ...updates,
                openingBalance: newOpening,
                balance: resolvedBalance,
            };
        };

        setParties((prev) => prev.map(applyUpdate));
        setCustomers((prev) => prev.map(applyUpdate));
        setVendors((prev) => prev.map(applyUpdate));
        persistUpdate('vendors', id, updates, setVendors);
    };
    const addCategory = (cat) => {
        const newCat = {
            id: cat.id || `cat-${Date.now()}`,
            name: cat.name || 'Hardware Category',
            code: (cat.code || 'GEN').toUpperCase(),
            itemTypeId: cat.itemTypeId || '',
            itemType: cat.itemType || '',
            defaultUnitId: cat.defaultUnitId || '',
            defaultUnit: cat.defaultUnit || '',
            defaultUom: cat.defaultUom || '',
            isActive: cat.isActive !== undefined ? Boolean(cat.isActive) : true,
            itemCount: 0,
            totalValuation: 0,
            leadTimeDays: cat.leadTimeDays ?? 7,
            hasSubParts: cat.hasSubParts ?? false,
            description: cat.description || '',
            customFields: cat.customFields || [],
            sizes: Array.isArray(cat.sizes) ? cat.sizes : [],
            dimensionType: cat.dimensionType || '',
            dimensionSpec: cat.dimensionSpec || {},
        };
        setCategories((prev) => [...prev, newCat]);
        showToast(`Category ${newCat.name} registered.`);
        persistCreate('categories', newCat, setCategories);
        return newCat;
    };
    const updateCategory = (id, updates) => {
        setCategories((prev) => prev.map((c) => (c.id === id ? { ...c, ...updates } : c)));
        persistUpdate('categories', id, updates, setCategories);
        showToast(`Category updated.`);
    };
    const deleteCategory = async (id) => {
        try {
            await persistDelete('categories', id);
            setCategories((prev) => prev.filter((c) => c.id !== id));
            showToast('Category deleted.');
            return true;
        } catch (err) {
            const msg = err?.message || 'Could not delete category.';
            showToast(msg);
            throw err;
        }
    };
    const toggleCategoryActive = async (id, currentStatus) => {
        const newStatus = !currentStatus;
        setCategories((prev) => prev.map((c) => (c.id === id ? { ...c, isActive: newStatus } : c)));
        try {
            const action = newStatus ? 'activate' : 'deactivate';
            await pushAction('categories', id, action);
            showToast(`Category ${newStatus ? 'activated' : 'deactivated'}.`);
        } catch (err) {
            persistUpdate('categories', id, { isActive: newStatus }, setCategories);
            showToast(`Category ${newStatus ? 'activated' : 'deactivated'}.`);
        }
    };

    // ── ITEM TYPE ACTIONS ──────────────────────────────────────────────
    const addItemType = (itemType) => {
        const newType = {
            id: itemType.id || `it-${Date.now()}`,
            name: itemType.name || '',
            code: (itemType.code || 'TYPE').toUpperCase(),
            description: itemType.description || '',
            shapeProfile: itemType.shapeProfile || '',
            dimensionSchema: itemType.dimensionSchema || {},
            isActive: itemType.isActive !== undefined ? Boolean(itemType.isActive) : true,
        };
        setItemTypes((prev) => [...prev, newType]);
        showToast(`Item Type ${newType.name} registered.`);
        persistCreate('itemTypes', newType, setItemTypes);
        return newType;
    };
    const updateItemType = (id, updates) => {
        setItemTypes((prev) => prev.map((t) => (t.id === id ? { ...t, ...updates } : t)));
        persistUpdate('itemTypes', id, updates, setItemTypes);
        showToast(`Item Type updated.`);
    };
    const deleteItemType = async (id) => {
        try {
            await persistDelete('itemTypes', id);
            setItemTypes((prev) => prev.filter((t) => t.id !== id));
            showToast('Item Type deleted.');
            return true;
        } catch (err) {
            const msg = err?.message || 'Could not delete item type.';
            showToast(msg);
            throw err;
        }
    };
    const toggleItemTypeActive = async (id, currentStatus) => {
        const newStatus = !currentStatus;
        setItemTypes((prev) => prev.map((t) => (t.id === id ? { ...t, isActive: newStatus } : t)));
        try {
            const action = newStatus ? 'activate' : 'deactivate';
            await pushAction('itemTypes', id, action);
            showToast(`Item Type ${newStatus ? 'activated' : 'deactivated'}.`);
        } catch (err) {
            persistUpdate('itemTypes', id, { isActive: newStatus }, setItemTypes);
            showToast(`Item Type ${newStatus ? 'activated' : 'deactivated'}.`);
        }
    };

    // ── MATERIAL GRADE ACTIONS ─────────────────────────────────────────
    const addMaterialGrade = (grade) => {
        const newGrade = {
            id: grade.id || `grd-${Date.now()}`,
            name: grade.name || '',
            code: (grade.code || 'GRD').toUpperCase(),
            materialCategoryId: grade.materialCategoryId || '',
            materialCategory: grade.materialCategory || '',
            family: grade.family || '',
            density: grade.density !== undefined ? Number(grade.density) : 7.85,
            isActive: grade.isActive !== undefined ? Boolean(grade.isActive) : true,
        };
        setMaterialGrades((prev) => [...prev, newGrade]);
        showToast(`Material Grade ${newGrade.name} registered.`);
        persistCreate('materialGrades', newGrade, setMaterialGrades);
        return newGrade;
    };
    const updateMaterialGrade = (id, updates) => {
        setMaterialGrades((prev) => prev.map((g) => (g.id === id ? { ...g, ...updates } : g)));
        persistUpdate('materialGrades', id, updates, setMaterialGrades);
        showToast(`Material Grade updated.`);
    };
    const deleteMaterialGrade = async (id) => {
        try {
            await persistDelete('materialGrades', id);
            setMaterialGrades((prev) => prev.filter((g) => g.id !== id));
            showToast('Material Grade deleted.');
            return true;
        } catch (err) {
            const msg = err?.message || 'Could not delete material grade.';
            showToast(msg);
            throw err;
        }
    };
    const toggleMaterialGradeActive = async (id, currentStatus) => {
        const newStatus = !currentStatus;
        setMaterialGrades((prev) => prev.map((g) => (g.id === id ? { ...g, isActive: newStatus } : g)));
        try {
            const action = newStatus ? 'activate' : 'deactivate';
            await pushAction('materialGrades', id, action);
            showToast(`Material Grade ${newStatus ? 'activated' : 'deactivated'}.`);
        } catch (err) {
            persistUpdate('materialGrades', id, { isActive: newStatus }, setMaterialGrades);
            showToast(`Material Grade ${newStatus ? 'activated' : 'deactivated'}.`);
        }
    };
    // ── ESTIMATES ACTIONS ──────────────────────────────────────────────
    // The CRM screens read estimates through `services/estimateStore`.
    useEffect(() => {
        publishEstimates(estimates, {
            addEstimate,
            updateEstimate,
            requestEstimates: () => requestCollection('estimates'),
        });
    }, [estimates]);

    const addEstimate = (est) => {
        const estAmount = est.amount ||
            (est.items ? est.items.reduce((acc, it) => acc + (it.amount || it.qty * it.rate), 0) : 0) || 0;
        const defaultAddresses = resolvePartyAddresses(est.customerId, est.customer);
        const newEst = {
            id: est.id || `est-${Date.now()}`,
            estimateNumber: est.estimateNumber || est.quotationNumber || est.quoteNumber || `QUO-2026-${String(estimates.length + 1).padStart(4, '0')}`,
            customerId: est.customerId,
            customer: est.customer || '',
            leadId: est.leadId || '',
            leadName: est.leadName || '',
            isOneTimeParty: Boolean(est.isOneTimeParty),
            partyName: est.partyName || est.customer || '',
            partyType: est.partyType || undefined,
            partyPhone: est.partyPhone || undefined,
            partyEmail: est.partyEmail || undefined,
            partyGstin: est.partyGstin || undefined,
            placeOfSupply: est.placeOfSupply || undefined,
            billingAddress: createAddressSnapshot(est.billingAddress) || defaultAddresses.billing,
            shippingAddress: createAddressSnapshot(est.shippingAddress) || defaultAddresses.shipping,
            date: formatDateDDMMYYYY(est.date || 'Today'),
            validUntil: est.validUntil || '15 Days',
            amount: estAmount,
            status: est.status || 'Draft',
            items: est.items || [],
            notes: est.notes || 'Preliminary cost estimate',
        };
        setEstimates((prev) => [newEst, ...prev]);
        showToast(`Estimate ${newEst.estimateNumber} created.`);
        persistCreate('estimates', newEst, setEstimates);
        return newEst;
    };
    const updateEstimate = (id, updates) => {
        setEstimates((prev) => prev.map((e) => (e.id === id ? {
            ...e,
            ...updates,
            billingAddress: updates.billingAddress ? createAddressSnapshot(updates.billingAddress) : e.billingAddress,
            shippingAddress: updates.shippingAddress ? createAddressSnapshot(updates.shippingAddress) : e.shippingAddress,
        } : e)));
        // 'Converted' is set by the server's convert-to-quotation (see
        // addQuotation); sending it here too would race that conversion.
        const { status, ...rest } = updates || {};
        const toPersist = status === 'Converted' ? rest : updates;
        if (Object.keys(toPersist || {}).length) persistUpdate('estimates', id, toPersist, setEstimates);
        showToast(`Estimate updated.`);
    };
    const deleteEstimate = (id) => {
        setEstimates((prev) => prev.filter((e) => e.id !== id));
        persistDelete('estimates', id);
        showToast(`Estimate deleted.`);
    };
    const convertEstimateToQuotation = (estimateId) => {
        const est = estimates.find((e) => e.id === estimateId);
        if (!est) return undefined;
        if (est.status === 'Converted') {
            showToast(`Estimate ${est.estimateNumber} has already been converted.`);
            return undefined;
        }
        setEstimates((prev) => prev.map((e) => (e.id === estimateId ? { ...e, status: 'Converted' } : e)));
        const newQuote = {
            customerId: est.customerId,
            customer: est.customer,
            leadId: est.leadId || '',
            leadName: est.leadName || '',
            billingAddress: createAddressSnapshot(est.billingAddress),
            shippingAddress: createAddressSnapshot(est.shippingAddress),
            date: getCurrentDateFormatted(),
            validUntil: 'In 30 days',
            amount: est.amount,
            status: 'Draft',
            items: est.items || [],
            sourceEstimateId: est.id,
            sourceEstimateNumber: est.estimateNumber,
            notes: `Converted from Estimate ${est.estimateNumber}. ${est.notes || ''}`,
        };
        const created = addQuotation(newQuote);
        showToast(`Estimate ${est.estimateNumber} converted to Quotation ${created.quoteNumber}!`);
        return created;
    };

    const convertEstimateToSalesOrder = async (estimateId) => {
        const est = estimates.find((e) => e.id === estimateId);
        if (!est) return undefined;
        if (est.status === 'Converted') {
            showToast(`Estimate ${est.estimateNumber} has already been converted.`);
            return undefined;
        }

        const defaultAddresses = resolvePartyAddresses(est.customerId, est.customer);
        const orderItems = (est.items || []).map((it, idx) => ({
            ...it,
            id: it.id || `item-${Date.now()}-${idx}`,
            orderedQty: Number(it.qty || it.orderedQty || 1),
            qty: Number(it.qty || it.orderedQty || 1),
            deliveredQty: 0,
            invoicedQty: 0,
            remainingQty: Number(it.qty || it.orderedQty || 1),
            rate: Number(it.rate || 0),
            amount: Number(it.amount || ((it.qty || 1) * (it.rate || 0))),
        }));

        const newOrder = {
            id: `so-${Date.now()}`,
            orderNumber: `SO-2026-${String(salesOrders.length + 101).padStart(4, '0')}`,
            estimateRef: est.estimateNumber,
            sourceEstimateId: est.id,
            sourceEstimateNumber: est.estimateNumber,
            isOneTimeParty: Boolean(est.isOneTimeParty),
            customerId: est.isOneTimeParty ? '' : (est.customerId || ''),
            customer: est.customer || est.partyName || '',
            partyName: est.partyName || est.customer || '',
            partyType: est.partyType || (est.isOneTimeParty ? 'Walk-in' : 'Customer'),
            partyPhone: est.partyPhone || '',
            partyEmail: est.partyEmail || '',
            partyGstin: est.partyGstin || '',
            placeOfSupply: est.placeOfSupply || '',
            billingAddress: createAddressSnapshot(est.billingAddress) || defaultAddresses.billing,
            shippingAddress: createAddressSnapshot(est.shippingAddress) || defaultAddresses.shipping,
            leadId: est.leadId || '',
            leadName: est.leadName || '',
            date: formatDateDDMMYYYY(est.date || 'Today'),
            deliveryDate: '',
            amount: est.amount,
            totalSalesValue: est.amount,
            formalInvoiceAmount: est.amount,
            cashAmount: 0,
            stage: 'Draft',
            status: 'Draft',
            paymentStatus: 'Unpaid',
            items: orderItems,
            lineItems: orderItems,
            notes: est.notes || '',
        };

        setEstimates((prev) => prev.map((e) => (e.id === estimateId ? { ...e, status: 'Converted' } : e)));
        setSalesOrders((prev) => {
            if (prev.some((o) => (newOrder.id && o.id === newOrder.id) || (newOrder.orderNumber && o.orderNumber === newOrder.orderNumber))) {
                return prev;
            }
            return [newOrder, ...prev];
        });

        if (isServerId(est.id)) {
            persistVia(setSalesOrders, newOrder.id, `Sales order from ${est.estimateNumber}`, async () => {
                const created = await pushConvert('estimates', est.id, 'convert-to-order', 'salesOrders');
                return created;
            });
        } else {
            persistCreate('salesOrders', newOrder, setSalesOrders);
        }

        if (est.leadId) {
            try {
                emitCrmEvent({
                    type: CRM_EVENT_TYPES.LEAD_CONVERTED || 'LEAD_CONVERTED',
                    leadId: est.leadId,
                    title: `Estimate ${est.estimateNumber} converted to Sales Order ${newOrder.orderNumber}`,
                    color: '#10b981',
                });
            } catch (_) {}
        }

        showToast(`Estimate ${est.estimateNumber} converted to Sales Order ${newOrder.orderNumber}!`);
        return newOrder;
    };

    const addQuotation = (quote) => {
        let subtotal = 0;
        let discountTotal = 0;
        let totalTax = 0;
        const processedItems = (quote.items || []).map((it) => {
            const qty = Number(it.qty || 1);
            const rate = Number(it.rate || 0);
            const lineSub = qty * rate;
            const discPct = Number(it.discount ?? it.discount_pct ?? 0);
            const discAmt = Math.round(lineSub * (discPct / 100) * 100) / 100;
            const taxable = Math.max(0, lineSub - discAmt);
            const taxPct = Number(it.tax ?? it.tax_pct ?? it.taxRate ?? 18);
            const taxAmt = Math.round(taxable * (taxPct / 100) * 100) / 100;
            subtotal += lineSub;
            discountTotal += discAmt;
            totalTax += taxAmt;
            return {
                ...it,
                qty,
                rate,
                discount: discPct,
                discountAmount: discAmt,
                tax: taxPct,
                taxAmount: taxAmt,
                amount: Math.round((taxable + taxAmt) * 100) / 100,
            };
        });
        const freightVal = Number(quote.freightCharges ?? quote.freight ?? 0);
        const taxableAmount = Math.max(0, subtotal - discountTotal);
        const calculatedTotal = Math.round((taxableAmount + totalTax + freightVal) * 100) / 100;
        const totalAmount = quote.total != null ? Number(quote.total) : (quote.amount != null ? Number(quote.amount) : calculatedTotal);
        const defaultAddresses = resolvePartyAddresses(quote.customerId, quote.customer);
        const newQ = {
            id: quote.id || `q-${Date.now()}`,
            quoteNumber: quote.quoteNumber || quote.quotationNumber || `QUO-2026-${String(quotations.length + 91).padStart(4, '0')}`,
            dealId: quote.dealId,
            dealReference: quote.dealReference,
            terms: quote.terms,
            termsAndConditions: quote.termsAndConditions,
            // Quotation-first commercial header (printed on the quotation PDF).
            referenceNumber: quote.referenceNumber || '',
            salesperson: quote.salesperson || '',
            paymentTerms: quote.paymentTerms || '',
            deliveryTerms: quote.deliveryTerms || '',
            authorizedPerson: quote.authorizedPerson || '',
            freight: freightVal,
            freightCharges: freightVal,
            subtotal: Math.round(subtotal * 100) / 100,
            totalDiscount: Math.round(discountTotal * 100) / 100,
            taxableValue: Math.round(taxableAmount * 100) / 100,
            totalTax: Math.round(totalTax * 100) / 100,
            total: totalAmount,
            amount: totalAmount,
            sourceEstimateId: quote.sourceEstimateId,
            sourceEstimateNumber: quote.sourceEstimateNumber,
            customerId: quote.customerId,
            customer: quote.customer || '',
            billingAddress: createAddressSnapshot(quote.billingAddress) || defaultAddresses.billing,
            shippingAddress: createAddressSnapshot(quote.shippingAddress) || defaultAddresses.shipping,
            date: formatDateDDMMYYYY(quote.date || 'Today'),
            leadId: quote.leadId || '',
            leadName: quote.leadName || '',
            validUntil: quote.validUntil || 'In 30 days',
            status: quote.status || 'Draft',
            items: processedItems,
            notes: quote.notes || '',
        };
        setQuotations((prev) => [newQ, ...prev]);
        showToast(`Quotation ${newQ.quoteNumber} issued.`);
        if (isServerId(newQ.sourceEstimateId)) {
            // From an estimate: the server's conversion clones it, links the two
            // and marks the estimate Converted (api.md §5.2) in one step.
            persistVia(setQuotations, newQ.id, `Quotation from ${newQ.sourceEstimateNumber || 'estimate'}`,
                () => pushConvert('estimates', newQ.sourceEstimateId, 'convert-to-quotation', 'quotations'));
        } else {
            persistCreate('quotations', newQ, setQuotations);
        }
        return newQ;
    };
    const recordQuotationActivity = (id, type) => {
        const event = { id: crypto.randomUUID(), type, quotationId: id, timestamp: new Date().toISOString() };
        setQuotations(prev => prev.map(q => q.id === id ? { ...q, activity: [...(q.activity || []), event] } : q));
    };
    const syncQuotationShare = (id, share) => {
        const current = quotations.find((q) => String(q.id) === String(id));
        const viewedNow = [...(current?.activity || []), ...(share.events || [])].some((event) => event.type === 'Quotation Viewed');
        const nextStatus = current && ['Draft', 'Sent', 'Viewed'].includes(current.status)
            ? (share.decision || (viewedNow ? 'Viewed' : current.status))
            : current?.status;
        setQuotations(prev => prev.map(q => {
            if (q.id !== id) return q;
            const events = new Map([...(q.activity || []), ...(share.events || [])].map(event => [event.id, event]));
            const activity = [...events.values()].sort((a, b) => String(a.timestamp ?? '').localeCompare(String(b.timestamp ?? '')));
            const viewed = activity.some(event => event.type === 'Quotation Viewed');
            return { ...q, share: { token: share.token, url: share.url, expiresAt: share.expiresAt, allowDownload: share.allowDownload, allowAcceptance: share.allowAcceptance, localOnly: share.localOnly }, activity,
                status: ['Draft', 'Sent', 'Viewed'].includes(q.status) ? (share.decision || (viewed ? 'Viewed' : q.status)) : q.status };
        }));
        if (current && current.status !== 'Viewed' && nextStatus === 'Viewed') {
            emitCrmEvent({
                type: CRM_EVENT_TYPES.QUOTATION_VIEWED,
                entityType: 'quotation',
                entityId: id,
                payload: {
                    quoteRef: current.quoteNumber,
                    customerId: current.customerId,
                    customerName: current.customer,
                    dealId: current.dealId,
                    path: current.dealId ? `/crm/deals?deal=${encodeURIComponent(current.dealId)}` : '/crm/quotations',
                },
            });
        }
    };
    const convertQuotationToDeliveryChallan = (id) => {
        const quote = quotations.find(q => q.id === id);
        if (!quote) return;
        const existing = deliveryChallans.find(dc => dc.sourceQuotationId === id);
        if (existing) return existing;
        if (['Rejected', 'Expired'].includes(quote.status) || !quote.items?.length) {
            showToast('An active quotation with line items is required.');
            return;
        }
        const challan = addDeliveryChallan({
            sourceQuotationId: quote.id, sourceQuotationNumber: quote.quoteNumber,
            customerId: quote.customerId, customer: quote.customer,
            billingAddress: quote.billingAddress, shippingAddress: quote.shippingAddress,
            leadId: quote.leadId, dealId: quote.dealId, status: 'Draft',
            date: getCurrentDateFormatted(), dispatchDate: '', transporter: '', vehicleNo: '',
            items: quote.items.map(item => ({ ...item })),
        });
        setQuotations(prev => prev.map(q => q.id === id ? { ...q, deliveryChallanId: challan.id,
            activity: [...(q.activity || []), { id: crypto.randomUUID(), type: `Delivery challan ${challan.challanNumber} created`, quotationId: id, timestamp: new Date().toISOString() }] } : q));
        // addDeliveryChallan keeps drafts local; this one is a real document.
        if (isServerId(quote.id)) {
            persistVia(setDeliveryChallans, challan.id, `Challan from ${quote.quoteNumber}`,
                () => pushConvert('quotations', quote.id, 'convert-to-challan', 'deliveryChallans'));
        } else {
            persistCreate('deliveryChallans', challan, setDeliveryChallans);
        }
        return challan;
    };
    const updateQuotation = (id, updates) => {
        setQuotations((prev) => prev.map((q) => (q.id === id ? {
            ...q,
            ...updates,
            billingAddress: updates.billingAddress ? createAddressSnapshot(updates.billingAddress) : q.billingAddress,
            shippingAddress: updates.shippingAddress ? createAddressSnapshot(updates.shippingAddress) : q.shippingAddress,
        } : q)));
        const { status, ...rest } = updates || {};
        const toPersist = status === 'Converted' || status === 'Confirmed' ? rest : updates;
        if (Object.keys(toPersist || {}).length) persistUpdate('quotations', id, toPersist, setQuotations);
        showToast('Quotation updated.');
    };
    const updateQuotationStatus = (id, status) => {
        const target = quotations.find((q) => String(q.id) === String(id));
        setQuotations((prev) => prev.map((q) => (q.id === id ? { ...q, status } : q)));
        persistUpdate('quotations', id, { status }, setQuotations);
        if (target && target.status !== 'Sent' && status === 'Sent') {
            emitCrmEvent({
                type: CRM_EVENT_TYPES.QUOTATION_SENT,
                entityType: 'quotation',
                entityId: id,
                payload: {
                    quoteRef: target.quoteNumber,
                    customerId: target.customerId,
                    customerName: target.customer,
                    path: target.dealId ? `/crm/deals?deal=${encodeURIComponent(target.dealId)}` : '/crm/quotations',
                },
            });
        }
    };
    // Customer approval (quotation-first sales). Recorded through the server's
    // /accept/, /reject/ and /cancel/ actions: past Sent a quotation is no
    // longer a draft, so a status PATCH would be refused.
    const decideQuotation = (id, action, status, label, reason) => {
        const quote = quotations.find((q) => q.id === id);
        if (!quote) return;
        setQuotations((prev) => prev.map((q) => (q.id === id ? {
            ...q,
            status,
            activity: [...(q.activity || []), { id: crypto.randomUUID(), type: label, quotationId: id, timestamp: new Date().toISOString() }],
        } : q)));
        persistAction('quotations', id, action, reason ? { reason } : {}, setQuotations, `Quotation ${quote.quoteNumber} ${status.toLowerCase()}`);
        showToast(`Quotation ${quote.quoteNumber} marked ${status}.`);
    };
    const approveQuotation = (id) => decideQuotation(id, 'accept', 'Accepted', 'Quotation Accepted');
    const rejectQuotation = (id, reason) => decideQuotation(id, 'reject', 'Rejected', 'Quotation Rejected', reason);
    const cancelQuotation = (id, reason) => decideQuotation(id, 'cancel', 'Cancelled', 'Quotation Cancelled', reason);
    const convertQuotationToSalesOrder = (quoteId, lineMappings = null) => {
        const quote = quotations.find((q) => q.id === quoteId);
        if (!quote)
            return undefined;
        // Quotation-first sales: only a live offer becomes an order (the server
        // refuses these too, with 409).
        if (!isQuotationConvertible(quote)) {
            showToast(`Quotation ${quote.quoteNumber} is ${quote.status} and cannot be converted.`);
            return undefined;
        }
        // Local only: the server's convert-to-order below moves the quotation on
        // itself (to Converted, which reads back as 'Confirmed'); a PATCH racing
        // it would be refused once the quotation is no longer a draft.
        setQuotations((prev) => prev.map((q) => (q.id === quoteId ? { ...q, status: 'Confirmed' } : q)));

        const mappingsMap = {};
        if (Array.isArray(lineMappings)) {
            lineMappings.forEach((lm) => {
                if (lm.lineId) mappingsMap[lm.lineId] = lm;
            });
        } else if (lineMappings && typeof lineMappings === 'object') {
            Object.assign(mappingsMap, lineMappings);
        }

        const orderItems = quote.items && quote.items.length > 0 ? quote.items.map((line, idx) => {
            const mapped = mappingsMap[line.id] || mappingsMap[idx + 1] || mappingsMap[idx];
            let matchedItem = null;
            if (mapped?.itemId && mapped.itemId !== 'custom') {
                matchedItem = items.find((i) => i.id === mapped.itemId || i.sku === mapped.itemId);
            }
            const finalItemId = matchedItem ? matchedItem.id : (mapped?.itemId === 'custom' ? '' : (line.itemId || ''));
            const finalSku = matchedItem ? matchedItem.sku : (mapped?.itemId === 'custom' ? '' : (line.sku || line.itemSku || ''));
            const finalName = matchedItem ? matchedItem.name : (line.name || line.description || `Deliverable Item ${idx + 1}`);
            const finalUom = matchedItem ? (matchedItem.uom || line.uom) : (line.uom || line.unit || undefined);
            const finalQty = mapped?.qty ? Number(mapped.qty) : (Number(line.qty) || 1);

            return {
                id: line.id || `item-${Date.now()}-${idx}`,
                itemId: finalItemId,
                sku: finalSku,
                itemSku: finalSku,
                name: finalName,
                description: finalName,
                orderedQty: finalQty,
                qty: finalQty,
                deliveredQty: 0,
                invoicedQty: 0,
                remainingQty: finalQty,
                rate: Number(line.rate) || 0,
                discount: Number(line.discount) || 0,
                tax: line.tax !== undefined && line.tax !== null && line.tax !== '' ? Number(line.tax) || 0 : 18,
                uom: finalUom,
                hsnCode: matchedItem?.hsnCode || line.hsnCode || undefined,
                lineKind: mapped?.lineKind || line.lineKind || (matchedItem?.itemType || undefined),
                materialGrade: mapped?.materialGrade || line.materialGrade || (matchedItem?.grade || matchedItem?.metalGrade || undefined),
                specification: mapped?.specification || line.specification || (matchedItem?.specification || matchedItem?.dimensions || undefined),
                unitWeight: line.unitWeight || matchedItem?.theoreticalWeight || undefined,
                sheetSpec: line.sheetSpec,
                amount: Number(line.amount) || (finalQty * (Number(line.rate) || 0)),
            };
        }) : [
            {
                id: `item-${Date.now()}`,
                description: `Deliverables per ${quote.quoteNumber}`,
                orderedQty: 1,
                qty: 1,
                deliveredQty: 0,
                invoicedQty: 0,
                remainingQty: 1,
                rate: quote.amount,
                amount: quote.amount,
            },
        ];
        const newOrder = {
            id: `so-${Date.now()}`,
            orderNumber: `SO-2026-${String(salesOrders.length + 101).padStart(4, '0')}`,
            quotationId: quote.id,
            quotationNumber: quote.quoteNumber,
            sourceQuotationId: quote.id,
            sourceQuotationNumber: quote.quoteNumber,
            referenceNumber: quote.referenceNumber || undefined,
            dealId: quote.dealId,
            dealReference: quote.dealReference,
            terms: quote.terms,
            termsAndConditions: quote.termsAndConditions,
            freight: quote.freight,
            sourceEstimateId: quote.sourceEstimateId,
            customerId: quote.isOneTimeParty ? '' : quote.customerId,
            customer: quote.customer || quote.partyName,
            isOneTimeParty: Boolean(quote.isOneTimeParty),
            partyName: quote.partyName || quote.customer,
            partyType: quote.partyType,
            partyPhone: quote.partyPhone,
            partyEmail: quote.partyEmail,
            partyGstin: quote.partyGstin,
            placeOfSupply: quote.placeOfSupply,
            billingAddress: createAddressSnapshot(quote.billingAddress),
            shippingAddress: createAddressSnapshot(quote.shippingAddress),
            date: getCurrentDateFormatted(),
            deliveryDate: 'In 14 days',
            amount: quote.amount,
            stage: 'Confirmed',
            status: 'Confirmed',
            paymentStatus: 'Unpaid',
            items: orderItems,
            lineItems: orderItems,
        };
        setSalesOrders((prev) => [newOrder, ...prev]);
        if (isServerId(quote.id)) {
            persistVia(setSalesOrders, newOrder.id, `Sales order from ${quote.quoteNumber}`, async () => {
                const convertPayload = lineMappings ? { lines: Array.isArray(lineMappings) ? lineMappings : Object.values(lineMappings) } : {};
                const created = await pushConvert('quotations', quote.id, 'convert-to-order', 'salesOrders', convertPayload);
                // The server opens it as a Draft; the UI confirms on conversion.
                return created && ((await pushUpdate('salesOrders', created.id, { stage: 'Confirmed' })) || created);
            });
        }
 else {
            persistCreate('salesOrders', newOrder, setSalesOrders);
        }
        showToast(`Quote ${quote.quoteNumber} converted to Sales Order ${newOrder.orderNumber}!`);
        return newOrder;
    };
    const addSalesOrder = (order) => {
        const baseGoodsVal = Number(order.totalSalesValue !== undefined ? order.totalSalesValue : (order.subtotal !== undefined ? order.subtotal : 0)) ||
            (order.items ? order.items.reduce((acc, it) => {
                const qty = Number(it.qty ?? it.orderedQty ?? 1) || 0;
                const rate = Number(it.rate || 0);
                const disc = Number(it.discount || 0);
                return acc + (qty * rate * (1 - disc / 100));
            }, 0) : 0);

        const cashAmt = order.cashAmount !== undefined ? Number(order.cashAmount) : 0;
        const rawTax = (order.items || []).reduce((acc, it) => {
            const qty = Number(it.qty ?? it.orderedQty ?? 1) || 0;
            const rate = Number(it.rate || 0);
            const disc = Number(it.discount || 0);
            const taxRate = it.tax !== undefined && it.tax !== '' ? Number(it.tax) : 18;
            return acc + (qty * rate * (1 - disc / 100) * (taxRate / 100));
        }, 0);

        const formalBaseAmt = order.formalBaseAmount !== undefined
            ? Number(order.formalBaseAmount)
            : Math.max(0, Math.round((baseGoodsVal - cashAmt) * 100) / 100);

        const scaleRatio = baseGoodsVal > 0 && formalBaseAmt > 0 ? (formalBaseAmt / baseGoodsVal) : 0;
        const formalTax = formalBaseAmt > 0 ? Math.round(rawTax * scaleRatio * 100) / 100 : 0;
        const formalInvoiceTotal = order.formalInvoiceAmount !== undefined && Number(order.formalInvoiceAmount) > 0
            ? Number(order.formalInvoiceAmount)
            : Math.round((formalBaseAmt + formalTax) * 100) / 100;

        // When 100% cash receipt (formal = 0): no GST is involved, final bill is exactly cashAmt.
        // When split: GST is strictly applicable only to the formal invoice portion.
        const finalOrderAmt = order.amount !== undefined && Number(order.amount) > 0
            ? Number(order.amount)
            : Math.round((cashAmt + (formalBaseAmt > 0 ? formalInvoiceTotal : 0)) * 100) / 100;

        const defaultAddresses = resolvePartyAddresses(order.customerId, order.customer);
        const formattedItems = (order.items || []).map((line, idx) => ({
            ...line,
            id: line.id || `item-${Date.now()}-${idx}`,
            orderedQty: Number(line.orderedQty ?? line.qty ?? 1),
            qty: Number(line.qty ?? line.orderedQty ?? 1),
            deliveredQty: Number(line.deliveredQty ?? 0),
            invoicedQty: Number(line.invoicedQty ?? 0),
            remainingQty: Math.max(0, Number(line.orderedQty ?? line.qty ?? 1) - Number(line.deliveredQty ?? 0)),
            rate: Number(line.rate ?? 0),
            amount: Number(line.amount ?? (Number(line.qty ?? 1) * Number(line.rate ?? 0))),
        }));
        const newOrder = {
            id: order.id || `so-${Date.now()}`,
            orderNumber: order.orderNumber ||
                `SO-2026-${String(salesOrders.length + 101).padStart(4, '0')}`,
            quotationId: order.quotationId,
            quotationNumber: order.quotationNumber,
            sourceQuotationId: order.sourceQuotationId || order.quotationId,
            sourceQuotationNumber: order.sourceQuotationNumber || order.quotationNumber,
            sourceEstimateId: order.sourceEstimateId,
            sourceEstimateNumber: order.sourceEstimateNumber,
            customerId: order.customerId,
            customer: order.customer || '',
            billingAddress: createAddressSnapshot(order.billingAddress) || defaultAddresses.billing,
            shippingAddress: createAddressSnapshot(order.shippingAddress) || defaultAddresses.shipping,
            billingAddressManual: Boolean(order.billingAddressManual),
            date: formatDateDDMMYYYY(order.date || 'Today'),
            deliveryDate: order.deliveryDate || addDaysISO(getCurrentISODate(), 10),
            amount: finalOrderAmt,
            total: finalOrderAmt,
            grandTotal: finalOrderAmt,
            subtotal: baseGoodsVal,
            taxableAmount: formalBaseAmt,
            totalSalesValue: baseGoodsVal,
            formalBaseAmount: formalBaseAmt,
            formalInvoiceAmount: formalBaseAmt > 0 ? formalInvoiceTotal : 0,
            cashAmount: cashAmt,
            taxAmount: formalTax,
            totalTax: formalTax,
            tax: formalTax,
            stage: order.stage || 'Draft',
            status: order.stage || 'Draft',
            paymentStatus: (formalBaseAmt > 0 || cashAmt > 0) ? (cashAmt >= finalOrderAmt ? 'Paid' : 'Partial') : (order.paymentStatus || 'Unpaid'),
            items: formattedItems,
            lineItems: formattedItems,
            notes: order.notes || '',
        };

        // If formal base amount > 0, generate the linked Sales Invoice with scaled rates & GST
        let localInvoice = null;
        if (order.createInvoiceNow && formalBaseAmt > 0) {
            const invoiceItems = formattedItems.map((line) => {
                const originalRate = Number(line.rate || 0);
                const scaledRate = scaleRatio < 1 ? Math.round(originalRate * scaleRatio * 100) / 100 : originalRate;
                const qty = Number(line.qty || line.orderedQty || 1);
                const disc = Number(line.discount || 0);
                const netAmount = Math.round(scaledRate * qty * (1 - disc / 100) * 100) / 100;
                return {
                    ...line,
                    rate: scaledRate,
                    originalRate,
                    amount: netAmount,
                };
            });

            // Local placeholder only (persist: false). The server copy is made
            // by `/orders/{id}/convert-to-invoice/` once the order exists there,
            // so the invoice is linked to the order (header and lines) and its
            // notes cite the order's real, server-allocated number.
            localInvoice = createInvoice({
                customerId: order.customerId,
                customer: order.customer || '',
                billingAddress: newOrder.billingAddress,
                shippingAddress: newOrder.shippingAddress,
                salesOrderId: newOrder.id,
                date: newOrder.date,
                dueDate: order.invoiceDueDate || addDaysISO(getCurrentISODate(), 30),
                status: 'Draft',
                finalized: false,
                items: invoiceItems,
                lineItems: invoiceItems,
                subtotal: formalBaseAmt,
                taxableAmount: formalBaseAmt,
                totalTax: formalTax,
                tax: formalTax,
                total: formalInvoiceTotal,
                grandTotal: formalInvoiceTotal,
                amount: formalInvoiceTotal,
                totalSalesValue: baseGoodsVal,
                formalInvoiceAmount: formalInvoiceTotal,
                formalBaseAmount: formalBaseAmt,
                cashAmount: cashAmt,
                notes: 'Formal Tax Invoice generated directly with the Sales Order.',
            }, { persist: false });
            if (localInvoice) newOrder.invoiceId = localInvoice.id;
        }

        const recordCashReceipt = (salesOrderId, salesOrderNumber) => {
            // Record the Cash Receipt only when the user ticked "Record Receipt"
            // (cash actually received now); otherwise it stays a cash due.
            if (!(order.createCashReceiptNow && cashAmt > 0)) return;
            const createdCash = addPaymentIn({
                customerId: order.customerId,
                customer: order.customer || '',
                amount: cashAmt,
                mode: order.cashMode || 'Cash',
                paymentType: 'WITHOUT_BILL',
                salesOrderId,
                salesOrderNumber,
                reference: order.cashRef || `CASH-${salesOrderNumber || ''}`,
                notes: `Cash receipt allocated with Sales Order ${salesOrderNumber || ''}`.trim(),
            });
            if (createdCash) {
                setSalesOrders((prev) => prev.map((o) => (o.id === salesOrderId ? {
                    ...o,
                    cashReceiptId: createdCash.id,
                    cashReceiptNumber: createdCash.receiptNumber || createdCash.paymentNumber,
                } : o)));
            }
        };

        // Everything that hangs off the order (draft invoice, cash receipt) is
        // created against the server's copy -- real id, real SO number.
        const afterOrderSaved = (serverOrder) => {
            const soId = serverOrder?.id || newOrder.id;
            const soNumber = serverOrder?.orderNumber || newOrder.orderNumber;
            if (localInvoice) {
                setInvoices((prev) => prev.map((inv) => (inv.id === localInvoice.id
                    ? { ...inv, salesOrderId: soId, linkedSo: soNumber, salesOrderNumber: soNumber }
                    : inv)));
                if (isServerId(soId)) {
                    persistVia(setInvoices, localInvoice.id, `Draft invoice for ${soNumber}`, async () => {
                        const draft = await pushConvert('salesOrders', soId, 'convert-to-invoice', 'invoices', {
                            notes: `Formal Tax Invoice generated directly with Sales Order ${soNumber}.`,
                        });
                        if (draft) {
                            setSalesOrders((prev) => prev.map((o) => (o.id === soId ? {
                                ...o,
                                invoiceId: draft.id,
                                invoiceNumber: draft.invoiceNumber,
                                invoice: { id: draft.id, invoiceNumber: draft.invoiceNumber, total: draft.total, status: draft.status },
                            } : o)));
                        }
                        return draft;
                    });
                }
            }
            recordCashReceipt(soId, soNumber);
            if (serverOrder?.orderNumber) {
                showToast(`Sales Order ${serverOrder.orderNumber} saved${localInvoice ? ' with its draft invoice' : ''}.`);
            }
        };

        setSalesOrders((prev) => {
            if (prev.some((o) => (newOrder.id && o.id === newOrder.id) || (newOrder.orderNumber && o.orderNumber === newOrder.orderNumber))) {
                return prev;
            }
            return [newOrder, ...prev];
        });
        if (!isServerId(newOrder.id) && isBackendEnabled()) {
            showToast('Saving sales order…');
            persistCreate('salesOrders', newOrder, setSalesOrders, { onServer: afterOrderSaved });
        } else {
            showToast(`Sales Order ${newOrder.orderNumber} created.`);
            afterOrderSaved(isServerId(newOrder.id) ? newOrder : null);
        }
        return newOrder;
    };

    const updateSalesOrderAllocation = async (orderId, { formalInvoiceAmount, formalBaseAmount, cashAmount, totalSalesValue, freightCharges, amount, totalTax, reason } = {}) => {
        const order = salesOrders.find((o) => o.id === orderId);
        if (!order) return null;

        const orderLines = order.items || order.lineItems || [];
        const baseGoodsVal = totalSalesValue !== undefined
            ? Number(totalSalesValue)
            : (Number(order.totalSalesValue) || (orderLines.length > 0
                ? orderLines.reduce((acc, it) => acc + (Number(it.qty ?? it.orderedQty ?? 1) * Number(it.rate || 0) * (1 - Number(it.discount || 0) / 100)), 0)
                : Number(order.amount || 0)));

        const cash = cashAmount !== undefined ? Number(cashAmount) : (Number(order.cashAmount) || 0);
        const formalBase = formalBaseAmount !== undefined
            ? Number(formalBaseAmount)
            : Math.max(0, Math.round((baseGoodsVal - cash) * 100) / 100);

        const rawTax = orderLines.reduce((acc, it) => {
            const qty = Number(it.qty ?? it.orderedQty ?? 1) || 0;
            const rate = Number(it.rate || 0);
            const disc = Number(it.discount || 0);
            const taxRate = it.tax !== undefined && it.tax !== '' ? Number(it.tax) : 18;
            return acc + (qty * rate * (1 - disc / 100) * (taxRate / 100));
        }, 0);

        const ratio = baseGoodsVal > 0 && formalBase > 0 ? (formalBase / baseGoodsVal) : 0;
        const calculatedTax = formalBase > 0 ? Math.round(rawTax * ratio * 100) / 100 : 0;
        const formal = formalInvoiceAmount !== undefined && Number(formalInvoiceAmount) > 0
            ? Number(formalInvoiceAmount)
            : Math.round((formalBase + calculatedTax) * 100) / 100;

        // Transport / freight is billed outside the goods split.
        const freight = freightCharges !== undefined
            ? Math.max(0, Number(freightCharges) || 0)
            : (Number(order.freightCharges) || 0);
        const finalBill = amount !== undefined && Number(amount) > 0
            ? Number(amount)
            : Math.round((cash + (formalBase > 0 ? formal : 0) + freight) * 100) / 100;

        if (isBackendEnabled() && isServerId(orderId)) {
            try {
                const serverRecord = await pushAction('salesOrders', orderId, 'allocate-split', {
                    formalInvoiceAmount: formal,
                    formalBaseAmount: formalBase,
                    cashAmount: cash,
                    totalSalesValue: baseGoodsVal,
                    freightCharges: freight,
                    amount: finalBill,
                    total: finalBill,
                    reason,
                });
                if (serverRecord) {
                    reconcile(setSalesOrders, orderId, serverRecord);
                    refreshFromBackend();
                    showToast('Sales order split updated successfully.');
                    return serverRecord;
                }
            } catch (err) {
                console.error('[ERP] salesOrders allocate-split failed:', err);
            }
        }

        let updated = null;
        setSalesOrders((prev) => prev.map((item) => {
            if (item.id !== orderId) return item;
            updated = {
                ...item,
                amount: finalBill,
                total: finalBill,
                grandTotal: finalBill,
                totalSalesValue: baseGoodsVal,
                formalBaseAmount: formalBase,
                formalInvoiceAmount: formalBase > 0 ? formal : 0,
                cashAmount: cash,
                freightCharges: freight,
                taxAmount: calculatedTax,
                totalTax: calculatedTax,
                tax: calculatedTax,
            };
            return updated;
        }));
        showToast('Sales order split updated.');
        return updated;
    };
    const updateSalesOrderStage = async (id, stage, options = {}) => {
        const previousOrder = salesOrders.find((o) => o.id === id);
        const previousStage = previousOrder?.stage;
        const previousStatus = previousOrder?.status;

        // Block dispatching order if inventory is not present
        if (stage === 'Dispatched' || stage === 'Delivered') {
            const hasExistingShippedChallan = deliveryChallans.some((dc) => (dc.salesOrderId === id || dc.salesOrderNumber === previousOrder?.orderNumber || dc.linkedSo === previousOrder?.orderNumber) && dc.status !== 'Cancelled' && dc.status !== 'Draft');
            if (!hasExistingShippedChallan) {
                const missing = checkInventoryAvailability(previousOrder?.items || previousOrder?.lineItems || [], id);
                if (missing.length > 0) {
                    const missingDetails = missing.map(m => `"${m.name}" (Required: ${m.required}, Available: ${m.available})`).join(', ');
                    const alertMsg = `Cannot dispatch order: No inventory present for ${missingDetails}. Please replenish warehouse inventory before dispatching.`;
                    showToast(alertMsg);
                    return { success: false, error: 'INSUFFICIENT_STOCK', message: alertMsg, missingItems: missing };
                }
            }
        }

        setSalesOrders((prev) => prev.map((o) => (o.id === id ? { ...o, stage, status: stage } : o)));

        if (!isBackendEnabled() || !isServerId(id)) return { success: true };
        try {
            // No implicit override: the page re-sends with
            // `overrideCreditLimit: true` only after an explicit confirmation.
            const updates = {
                stage,
                ...options,
            };
            const serverRecord = await pushUpdate('salesOrders', id, updates);
            if (serverRecord) reconcile(setSalesOrders, id, serverRecord);
            return { success: true, record: serverRecord };
        } catch (err) {
            console.warn('[ERP] could not update salesOrders:', err);
            if (previousOrder) {
                setSalesOrders((prev) => prev.map((o) => (o.id === id ? { ...o, stage: previousStage, status: previousStatus } : o)));
            }
            markSyncFailure(setSalesOrders, id, err);
            showToast(`Change not saved to server — ${describeError(err)}`);
            return { success: false, error: err };
        }
    };
    const cancelSalesOrder = (orderId, reason = 'Cancelled by user') => {
        const order = salesOrders.find((o) => o.id === orderId);
        if (!order) return { success: false, message: 'Order not found.' };
        if (order.stage === 'Cancelled' || order.status === 'Cancelled') {
            return { success: true, message: 'Already cancelled.' };
        }
        setSalesOrders((prev) => prev.map((o) => (o.id === orderId ? { ...o, stage: 'Cancelled', status: 'Cancelled' } : o)));
        persistAction('salesOrders', orderId, 'cancel', { reason }, setSalesOrders, `Cancellation of ${order.orderNumber}`);
        showToast(`Sales Order ${order.orderNumber} cancelled.`);
        return { success: true, message: `Sales Order ${order.orderNumber} cancelled.` };
    };
    const convertSalesOrderToChallan = (orderId) => {
        const order = salesOrders.find((o) => o.id === orderId);
        if (!order)
            return undefined;
        if (order.stage === 'Cancelled') {
            showToast(`Cannot create Challan from Cancelled Sales Order.`);
            return undefined;
        }
        // ── [PHASE-2C] QC gate — never dispatch unchecked steel ──
        // Lines still to dispatch that trace back to a Pending/Rejected/Rework inbound
        //   receipt are held until QC clears (updateQCStatus → 'Approved').
        const inboundHold = (order.items || []).filter((line) =>
            Number(line.remainingQty ?? (Number(line.orderedQty ?? line.qty ?? 0) - Number(line.deliveredQty || 0))) > 0 &&
            getItemQCBlock(line.itemId || line.itemSku || line.sku)
        );
        if (inboundHold.length > 0) {
            showToast(`Dispatch blocked — QC pending/rejected for: ${inboundHold.map((l) => l.name || l.description || 'item').join(', ')}. Approve inbound QC before dispatch.`);
            return undefined;
        }

        // Inventory availability check: cannot dispatch order if inventory not present
        const missing = checkInventoryAvailability(order.items || order.lineItems || [], order.id);
        if (missing.length > 0) {
            const missingDetails = missing.map(m => `"${m.name}" (Required: ${m.required}, Available: ${m.available})`).join(', ');
            const alertMsg = `Cannot dispatch order: No inventory present for ${missingDetails}. Please replenish warehouse inventory before dispatching.`;
            showToast(alertMsg);
            return undefined;
        }
        
        // Prepare line items for delivery (dispatch remaining quantities)
        const dispatchLines = (order.items || []).map((line) => {
            const ordQty = Number(line.orderedQty ?? line.qty ?? 1);
            const delQty = Number(line.deliveredQty ?? 0);
            const remQty = Math.max(0, ordQty - delQty);
            return {
                ...line,
                qty: remQty > 0 ? remQty : ordQty,
                dispatchedQty: remQty > 0 ? remQty : ordQty,
            };
        });

        const newChallan = {
            id: `dc-${Date.now()}`,
            challanNumber: `DC-2026-${String(deliveryChallans.length + 80).padStart(3, '0')}`,
            salesOrderId: order.id,
            salesOrderNumber: order.orderNumber,
            sourceSalesOrderId: order.id,
            sourceSalesOrderNumber: order.orderNumber,
            linkedSo: order.orderNumber,
            customerId: order.customerId,
            customer: order.customer,
            billingAddress: createAddressSnapshot(order.billingAddress),
            shippingAddress: createAddressSnapshot(order.shippingAddress),
            date: getCurrentDateFormatted(),
            dispatchDate: getCurrentDateFormatted(),
            transporter: '',
            vehicleNo: '',
            status: 'Draft',
            items: dispatchLines,
            lineItems: dispatchLines,
        };

        return addDeliveryChallan(newChallan);
    };
    const convertSalesOrderToInvoice = (orderId, options = {}) => {
        const order = salesOrders.find((o) => o.id === orderId);
        if (!order)
            return undefined;
        if (order.stage === 'Cancelled') {
            showToast(`Cannot create Invoice from Cancelled Sales Order.`);
            return undefined;
        }

        // ── [PHASE-2B] Double-billing guard: only invoice REMAINING qty per line ──
        // Previously this built invoices from full ordered qty every time (line qty was
        //   copied 1:1) with no deliveredQty/invoicedQty check and no block on an already
        //   fully-invoiced SO. Now each line invoices (ordered − invoiced) and a fully
        //   invoiced order is blocked — the mirror of PO→GRN→Bill integrity.
        const srcLines = (order.items && order.items.length > 0)
            ? order.items
            : (order.lineItems && order.lineItems.length > 0)
                ? order.lineItems
                : [];
        if (srcLines.length === 0 || !srcLines.some(it => it.itemId || (it.name && it.name.trim()) || (it.description && it.description.trim()))) {
            showToast('Cannot generate Invoice: Sales Order has no products.');
            return undefined;
        }
        const totalOrderedQty = srcLines.reduce((s, l) => s + (Number(l.orderedQty ?? l.qty) || 0), 0);
        const totalInvoicedQty = srcLines.reduce((s, l) => s + (Number(l.invoicedQty) || 0), 0);
        const fullyInvoiced = totalOrderedQty > 0 && totalInvoicedQty >= totalOrderedQty - 0.001;
        if (fullyInvoiced && srcLines.length > 0) {
            showToast(`Sales Order ${order.orderNumber} is already fully invoiced (${totalInvoicedQty}/${totalOrderedQty} qty).`);
            return undefined;
        }

        // One open draft per order: reuse the draft created with the order
        // (or by an earlier click) instead of opening a second one.
        const existingDraft = invoices.find((inv) => (
            (inv.salesOrderId === order.id || (order.orderNumber && inv.linkedSo === order.orderNumber))
            && inv.status === 'Draft' && !inv.finalized
        ));
        if (existingDraft) {
            showToast(`A draft invoice already exists for ${order.orderNumber}. Review and finalize it in Sales Invoices.`);
            return existingDraft;
        }

        const totalSalesVal = Number(order.totalSalesValue || order.subtotal || order.amount || 0);
        const cashAmt = Number(order.cashAmount !== undefined ? order.cashAmount : (order.cashReceipt?.amount ?? 0));
        const formalBaseAmt = order.formalBaseAmount !== undefined
            ? Number(order.formalBaseAmount)
            : Math.max(0, Math.round((totalSalesVal - cashAmt) * 100) / 100);

        // GST is applied strictly to formal invoice amount; cash receipt has NO GST
        const scaleRatio = (totalSalesVal > 0 && formalBaseAmt > 0 && formalBaseAmt < totalSalesVal) ? (formalBaseAmt / totalSalesVal) : (formalBaseAmt === 0 ? 0 : 1);
        const formalAmt = Number(order.formalInvoiceAmount !== undefined ? order.formalInvoiceAmount : (order.invoice?.total ?? 0));

        const sourceLines = (order.items && order.items.length > 0)
            ? order.items
            : (order.lineItems && order.lineItems.length > 0)
                ? order.lineItems
                : [];
        const itemsList = sourceLines.length > 0
            ? sourceLines.map((line, idx) => {
                const orderedQty = Number(line.qty || line.orderedQty || 1);
                const alreadyInvoiced = Number(line.invoicedQty) || 0;
                const remainingQty = Math.max(0, orderedQty - alreadyInvoiced);
                const origRate = Number(line.rate || 0);
                const scaledRate = scaleRatio < 1 ? Math.round(origRate * scaleRatio * 100) / 100 : origRate;
                const lineSub = (remainingQty || 1) * scaledRate;
                const discPct = Number(line.discount || line.discountPercent || 0);
                const discAmt = (lineSub * discPct) / 100;
                const taxable = lineSub - discAmt;
                const lineTaxRate = line.tax !== undefined ? Number(line.tax) : (line.taxRate !== undefined ? Number(line.taxRate) : 18);
                const lineTax = Math.round(taxable * (lineTaxRate / 100) * 100) / 100;

                return {
                    id: line.id || `item-${Date.now()}-${idx}`,
                    itemId: line.itemId || '',
                    sku: line.sku || line.itemSku || '',
                    itemSku: line.sku || line.itemSku || '',
                    name: line.name || line.description || `Deliverable Item ${idx + 1}`,
                    description: line.name || line.description || `Deliverable Item ${idx + 1}`,
                    // [PHASE-2B] qty now reflects remaining (ordered − invoiced); old code used full qty
                    qty: remainingQty || 1,
                    orderedQty,
                    alreadyInvoicedQty: alreadyInvoiced,
                    rate: scaledRate,
                    unitPrice: scaledRate,
                    originalRate: origRate,
                    discount: discPct,
                    tax: lineTaxRate,
                    taxAmount: lineTax,
                    amount: Math.round((taxable + lineTax) * 100) / 100,
                    // Unit, HSN/SAC and metal-industry detail travel to the invoice.
                    uom: line.uom || undefined, hsnCode: line.hsnCode || undefined,
                    lineKind: line.lineKind, materialGrade: line.materialGrade,
                    specification: line.specification, unitWeight: line.unitWeight,
                    sheetSpec: line.sheetSpec,
                };
            })
            : [
                {
                    id: `item-${Date.now()}`,
                    description: `Fulfillment of ${order.orderNumber}`,
                    name: `Fulfillment of ${order.orderNumber}`,
                    qty: 1,
                    rate: formalAmt > 0 ? formalAmt : (order.amount ?? 0),
                    unitPrice: formalAmt > 0 ? formalAmt : (order.amount ?? 0),
                    originalRate: order.amount ?? 0,
                    discount: 0,
                    tax: 18,
                    amount: formalAmt > 0 ? formalAmt : (order.amount ?? 0),
                },
            ];

        // Check if Delivery Challan exists for this SO
        const hasChallan = Boolean(
            options.dispatchedViaChallan ||
            deliveryChallans.some((dc) => dc.salesOrderId === order.id || dc.salesOrderNumber === order.orderNumber || dc.linkedSo === order.orderNumber)
        );

        const newInvoice = {
            id: `inv-${Date.now()}`,
            invoiceNumber: null,
            salesOrderId: order.id,
            customerId: order.isOneTimeParty ? '' : order.customerId,
            customer: order.customer || order.partyName,
            isOneTimeParty: Boolean(order.isOneTimeParty),
            partyName: order.partyName || order.customer,
            partyType: order.partyType,
            partyPhone: order.partyPhone,
            partyEmail: order.partyEmail,
            partyGstin: order.partyGstin,
            placeOfSupply: order.placeOfSupply,
            billingAddress: createAddressSnapshot(order.billingAddress),
            shippingAddress: createAddressSnapshot(order.shippingAddress),
            linkedSo: order.orderNumber,
            date: getCurrentDateFormatted(),
            dueDate: addDaysISO(getCurrentISODate(), 30),
            status: 'Draft',
            finalized: false,
            isDraft: true,
            items: itemsList,
            lineItems: itemsList,
            total: formalAmt > 0 ? formalAmt : undefined,
            grandTotal: formalAmt > 0 ? formalAmt : undefined,
            amount: formalAmt > 0 ? formalAmt : undefined,
            totalSalesValue: totalSalesVal,
            formalInvoiceAmount: formalAmt,
            cashAmount: cashAmt,
            notes: `Draft invoice generated for Sales Order ${order.orderNumber}.`,
            dispatchedViaChallan: hasChallan,
        };

        // The cash portion is not recorded as received here: once the invoice
        // is finalized it shows as a cash due under Payment In -> Cash Receipts.

        const createdInvoice = createInvoice(newInvoice, { persist: false });
        const conversionLines = orderConversionLines(order, itemsList, 'invoice');
        if (conversionLines) {
            // Line-linked on the server as a Draft so the user can review and manually finalize it
            persistVia(setInvoices, createdInvoice.id, `Draft invoice for ${order.orderNumber}`, async () => {
                const draft = await pushConvert('salesOrders', order.id, 'convert-to-invoice', 'invoices', { lines: conversionLines });
                return draft;
            });
        } else {
            persistCreate('invoices', createdInvoice, setInvoices);
        }

        showToast(`Draft invoice created for ${order.orderNumber}. You can review and click Finalize in Sales Invoices.`);
        return createdInvoice;
    };
    const convertSalesOrderToChallanAndInvoice = (orderId) => {
        const order = salesOrders.find((o) => o.id === orderId);
        if (!order) return undefined;
        if (order.stage === 'Cancelled') {
            showToast('Cannot convert Cancelled Sales Order.');
            return undefined;
        }

        // Inventory check before issuing challan/dispatch
        const missing = checkInventoryAvailability(order.items || order.lineItems || [], order.id);
        if (missing.length > 0) {
            const missingDetails = missing.map(m => `"${m.name}" (Required: ${m.required}, Available: ${m.available})`).join(', ');
            const alertMsg = `Cannot dispatch order: No inventory present for ${missingDetails}. Please replenish warehouse inventory before dispatching.`;
            showToast(alertMsg);
            return undefined;
        }

        const hasChallan = deliveryChallans.some((dc) => (dc.salesOrderId === order.id || dc.salesOrderNumber === order.orderNumber || dc.linkedSo === order.orderNumber) && dc.status !== 'Cancelled');
        const hasInvoice = invoices.some((inv) => (inv.salesOrderId === order.id || inv.linkedSo === order.orderNumber) && inv.status !== 'Cancelled');
        if (hasChallan && hasInvoice) {
            showToast(`Order ${order.orderNumber} already has both Delivery Challan and Sales Invoice created.`);
            return undefined;
        }
        const challan = !hasChallan ? convertSalesOrderToChallan(orderId) : undefined;
        const invoice = !hasInvoice ? convertSalesOrderToInvoice(orderId, { dispatchedViaChallan: true }) : undefined;
        if (challan || invoice) {
            setSalesOrders((prev) => prev.map((o) => (o.id === orderId ? { ...o, stage: 'Invoiced', status: 'Invoiced' } : o)));
            // No local placeholder numbers here: the server allocates DC-/INV-
            // numbers and the lists show them once saved.
            const parts = [];
            if (challan) parts.push(isServerId(challan.id) && challan.challanNumber ? `Challan ${challan.challanNumber}` : 'Draft Delivery Challan');
            if (invoice) parts.push('Draft Invoice');
            showToast(`Order ${order.orderNumber}: ${parts.join(' & ')} created.`);
        }
        return { challan, invoice };
    };
    const addDeliveryChallan = (challan) => {
        const previous = challan.id ? deliveryChallans.find(dc => dc.id === challan.id) : null;
        if (previous && previous.status !== 'Draft') return previous;

        const challanItems = challan.items || challan.lineItems || [];
        const defaultAddresses = resolvePartyAddresses(challan.customerId, challan.customer);
        const newChallan = {
            id: challan.id || `dc-${Date.now()}`,
            challanNumber: challan.challanNumber ||
                `DC-2026-${String(deliveryChallans.length + 80).padStart(3, '0')}`,
            salesOrderId: challan.salesOrderId,
            sourceSalesOrderId: challan.salesOrderId,
            sourceQuotationId: challan.sourceQuotationId,
            sourceQuotationNumber: challan.sourceQuotationNumber,
            leadId: challan.leadId,
            dealId: challan.dealId,
            salesOrderNumber: challan.salesOrderNumber || challan.linkedSo || '',
            linkedSo: challan.salesOrderNumber || challan.linkedSo || '',
            // Proforma / Sales Invoice origin (no sales order).
            proformaInvoiceId: challan.proformaInvoiceId,
            proformaNumber: challan.proformaNumber,
            salesInvoiceId: challan.salesInvoiceId,
            invoiceNumber: challan.invoiceNumber,
            customerId: challan.isOneTimeParty ? '' : challan.customerId,
            customer: challan.customer || challan.partyName || '',
            isOneTimeParty: Boolean(challan.isOneTimeParty),
            partyName: challan.partyName || challan.customer || '',
            partyType: challan.partyType,
            partyPhone: challan.partyPhone,
            partyEmail: challan.partyEmail,
            partyGstin: challan.partyGstin,
            placeOfSupply: challan.placeOfSupply,
            billingAddress: createAddressSnapshot(challan.billingAddress) || defaultAddresses.billing,
            shippingAddress: createAddressSnapshot(challan.shippingAddress) || defaultAddresses.shipping,
            date: challan.date || getCurrentISODate(),
            dispatchDate: challan.dispatchDate || getCurrentISODate(),
            transporter: challan.transporter || '',
            vehicleNo: challan.vehicleNo || '',
            // Weighbridge (sheet-metal dispatch); net is gross − tare.
            weighbridgeSlip: challan.weighbridgeSlip || '',
            grossWeight: challan.grossWeight,
            tareWeight: challan.tareWeight,
            netWeight: challan.grossWeight !== undefined && challan.tareWeight !== undefined
                ? Number(challan.grossWeight) - Number(challan.tareWeight) : challan.netWeight,
            status: challan.status || 'In Transit',
            items: challanItems,
            lineItems: challanItems,
        };

        // Non-draft challan dispatches goods immediately -> check inventory availability
        if (newChallan.status !== 'Draft') {
            const missing = checkInventoryAvailability(challanItems, newChallan.salesOrderId);
            if (missing.length > 0) {
                const missingDetails = missing.map(m => `"${m.name}" (Required: ${m.required}, Available: ${m.available})`).join(', ');
                const alertMsg = `Cannot dispatch order or goods: No inventory present for ${missingDetails}. Dispatch blocked.`;
                showToast(alertMsg);
                return { success: false, error: 'INSUFFICIENT_STOCK', message: alertMsg, missingItems: missing };
            }
        }

        setDeliveryChallans((prev) => previous ? prev.map(dc => dc.id === newChallan.id ? newChallan : dc) : [newChallan, ...prev]);

        // Draft quotation/order conversions reserve no stock and have no fulfillment effects until dispatched.
        if (newChallan.status === 'Draft') {
            showToast(previous || isServerId(newChallan.id) ? `Draft delivery challan ${newChallan.challanNumber} saved.` : 'Draft delivery challan created.');
            const order = salesOrders.find((o) => o.id === newChallan.salesOrderId);
            const conversionLines = !previous && orderConversionLines(order, newChallan.items);
            if (conversionLines) {
                persistVia(setDeliveryChallans, newChallan.id, `Draft challan for ${order?.orderNumber || newChallan.challanNumber}`, async () => {
                    const draft = await pushConvert('salesOrders', order.id, 'convert-to-challan', 'deliveryChallans', { lines: conversionLines });
                    return draft;
                });
            } else if (!previous) {
                persistCreate('deliveryChallans', newChallan, setDeliveryChallans);
            }
            return newChallan;
        }

        // Record SALE movement and handle serial numbers
        if (newChallan.items && newChallan.items.length > 0) {
            newChallan.items.forEach((line) => {
                const targetSku = line.sku || line.itemSku;
                const item = items.find((i) => i.id === line.itemId || (targetSku && i.sku?.toLowerCase() === targetSku.toLowerCase()));
                const dispatchQty = Number(line.qty || line.dispatchedQty) || 1;
                recordMovement({
                    itemId: item?.id || line.itemId || `itm-${Date.now()}`,
                    itemSku: item?.sku || targetSku || 'GEN-SKU',
                    itemName: item?.name || line.name || line.description,
                    type: 'SALE',
                    quantity: -dispatchQty,
                    unitCost: item?.costPrice || line.rate || 0,
                    referenceType: 'DeliveryChallan',
                    referenceId: newChallan.id,
                    referenceNumber: newChallan.challanNumber,
                    notes: `Dispatched to ${newChallan.customer} via ${newChallan.challanNumber}`,
                });

                // Serial numbers removal
                const serialsToDispatch = line.selectedSerials || line.serialNumbers || (line.serialNumber ? [line.serialNumber] : []);
                if (serialsToDispatch.length > 0 && item) {
                    removeSerialNumbers(item.id, serialsToDispatch);
                }
            });
        }

        // Update linked Sales Order line fulfillment (deliveredQty, remainingQty, stage)
        const linkedSoId = newChallan.salesOrderId;
        const linkedSoNum = newChallan.salesOrderNumber || newChallan.linkedSo;
        if (linkedSoId || linkedSoNum) {
            setSalesOrders((prev) => prev.map((order) => {
                if (order.id !== linkedSoId && order.orderNumber !== linkedSoNum) return order;

                let allDelivered = true;
                let anyDelivered = false;

                const updatedLines = (order.items || []).map((soLine) => {
                    const matchedChallanLine = newChallan.items.find((cl) => 
                        (cl.id && cl.id === soLine.id) ||
                        (cl.itemId && cl.itemId === soLine.itemId) ||
                        (cl.itemSku && cl.itemSku === soLine.itemSku) ||
                        (cl.sku && cl.sku === soLine.sku) ||
                        (cl.description && cl.description === soLine.description)
                    );

                    const dispatchedThisTime = matchedChallanLine ? Number(matchedChallanLine.qty || matchedChallanLine.dispatchedQty || 0) : 0;
                    const prevDelivered = Number(soLine.deliveredQty || 0);
                    const totalDelivered = prevDelivered + dispatchedThisTime;
                    const totalOrdered = Number(soLine.orderedQty ?? soLine.qty ?? 1);
                    const remaining = Math.max(0, totalOrdered - totalDelivered);

                    if (totalDelivered > 0) anyDelivered = true;
                    if (totalDelivered < totalOrdered) allDelivered = false;

                    return {
                        ...soLine,
                        deliveredQty: totalDelivered,
                        remainingQty: remaining,
                    };
                });

                const newStage = allDelivered ? 'Delivered' : anyDelivered ? 'Partially Dispatched' : order.stage;

                return {
                    ...order,
                    items: updatedLines,
                    lineItems: updatedLines,
                    stage: order.stage === 'Invoiced' ? 'Invoiced' : newStage,
                    status: order.stage === 'Invoiced' ? 'Invoiced' : newStage,
                };
            }));
        }

        showToast(`Delivery Challan ${newChallan.challanNumber} issued.`);
        // Server side a challan is created as a Draft and only `/dispatch/`
        // posts its stock (and bumps the order's dispatchedQty); a create alone
        // would leave it a Draft that reads back over the local 'In Transit'.
        persistVia(setDeliveryChallans, newChallan.id, `Challan ${newChallan.challanNumber}`, async () => {
            const transport = {
                transporter: newChallan.transporter,
                vehicleNo: newChallan.vehicleNo,
                dispatchDate: newChallan.dispatchDate,
                weighbridgeSlip: newChallan.weighbridgeSlip,
                grossWeight: newChallan.grossWeight,
                tareWeight: newChallan.tareWeight,
            };
            let serverId;
            const order = salesOrders.find((o) => o.id === newChallan.salesOrderId);
            const conversionLines = !previous && orderConversionLines(order, newChallan.items);
            if (previous && isServerId(previous.id)) {
                // A server draft (e.g. from a quotation): bring it up to date first.
                await pushUpdate('deliveryChallans', previous.id, { ...transport, lineItems: newChallan.items });
                serverId = previous.id;
            } else if (conversionLines) {
                // Line-linked to the order, so its fulfilment is tracked server side.
                const draft = await pushConvert('salesOrders', order.id, 'convert-to-challan', 'deliveryChallans', { lines: conversionLines });
                serverId = draft?.id;
                if (serverId) await pushUpdate('deliveryChallans', serverId, transport);
            } else {
                serverId = (await pushCreate('deliveryChallans', newChallan))?.id;
            }
            if (!serverId) return null;
            const dispatched = await pushAction('deliveryChallans', serverId, 'dispatch');
            const onward = CHALLAN_TRACK_STATUSES.includes(newChallan.status) && newChallan.status !== 'Dispatched';
            return (onward && (await pushAction('deliveryChallans', serverId, 'track', { status: newChallan.status }))) || dispatched;
        });
        return newChallan;
    };
    const updateDeliveryChallanStatus = (id, status) => {
        const targetChallan = deliveryChallans.find(c => c.id === id);
        if (!targetChallan) return;
        if (targetChallan.status === 'Draft') {
            if (status === 'In Transit' || status === 'Dispatched') {
                const missing = checkInventoryAvailability(targetChallan.items || targetChallan.lineItems || [], targetChallan.salesOrderId);
                if (missing.length > 0) {
                    const missingDetails = missing.map(m => `"${m.name}" (Required: ${m.required}, Available: ${m.available})`).join(', ');
                    const alertMsg = `Cannot dispatch order or goods: No inventory present for ${missingDetails}. Dispatch blocked.`;
                    showToast(alertMsg);
                    return { success: false, error: 'INSUFFICIENT_STOCK', message: alertMsg, missingItems: missing };
                }
            } else {
                showToast('This challan is a draft. Dispatch must be prepared before delivery can be recorded.');
                return;
            }
        }
        setDeliveryChallans((prev) => prev.map((c) => {
            if (c.id !== id)
                return c;
            if (status === 'Delivered') {
                const soNum = c.salesOrderNumber || c.linkedSo;
                if (soNum) {
                    setSalesOrders((orders) => orders.map((o) => o.orderNumber === soNum && o.stage !== 'Invoiced'
                        ? { ...o, stage: 'Delivered', status: 'Delivered' }
                        : o));
                }
            }
            return { ...c, status };
        }));
        if (CHALLAN_TRACK_STATUSES.includes(status)) {
            persistAction('deliveryChallans', id, 'track', { status }, setDeliveryChallans, `Challan status ${status}`);
        }
        showToast(`Challan updated to ${status}.`);
    };
    const cancelDeliveryChallan = (challanId, reason = 'Cancelled by user') => {
        const challan = deliveryChallans.find((c) => c.id === challanId);
        if (!challan) return { success: false, message: 'Challan not found.' };
        if (challan.status === 'Cancelled') return { success: true, message: 'Already cancelled.' };

        // Server side this reverses the SALE movements, returns the serials and
        // releases the order's dispatchedQty — the same work done locally below.
        persistAction('deliveryChallans', challanId, 'cancel', { reason }, setDeliveryChallans, `Cancellation of ${challan.challanNumber}`);

        if (challan.status === 'Draft') {
            setDeliveryChallans(prev => prev.map(c => c.id === challanId ? { ...c, status: 'Cancelled' } : c));
            showToast('Draft challan cancelled.');
            return { success: true, message: 'Draft challan cancelled.' };
        }

        // 1. Reverse stock movements and restore serial numbers
        if (challan.items && challan.items.length > 0) {
            challan.items.forEach((line) => {
                const targetSku = line.sku || line.itemSku;
                const item = items.find((i) => i.id === line.itemId || (targetSku && i.sku?.toLowerCase() === targetSku.toLowerCase()));
                const dispatchQty = Number(line.qty || line.dispatchedQty) || 1;
                recordMovement({
                    itemId: item?.id || line.itemId || `itm-${Date.now()}`,
                    itemSku: item?.sku || targetSku || 'GEN-SKU',
                    itemName: item?.name || line.name || line.description,
                    type: 'SALE_REVERSAL',
                    quantity: dispatchQty,
                    unitCost: item?.costPrice || line.rate || 0,
                    referenceType: 'DeliveryChallanCancellation',
                    referenceId: challan.id,
                    referenceNumber: challan.challanNumber,
                    notes: `Reversal on Delivery Challan ${challan.challanNumber} cancellation`,
                });

                // Restore serial numbers
                const serialsToRestore = line.selectedSerials || line.serialNumbers || (line.serialNumber ? [line.serialNumber] : []);
                if (serialsToRestore.length > 0 && item) {
                    addSerialNumbers(item.id, serialsToRestore);
                }
            });
        }

        // 2. Update linked Sales Order fulfillment lines
        const linkedSoId = challan.salesOrderId;
        const linkedSoNum = challan.salesOrderNumber || challan.linkedSo;
        if (linkedSoId || linkedSoNum) {
            setSalesOrders((prev) => prev.map((order) => {
                if (order.id !== linkedSoId && order.orderNumber !== linkedSoNum) return order;

                let anyDelivered = false;
                const updatedLines = (order.items || []).map((soLine) => {
                    const matchedChallanLine = (challan.items || []).find((cl) =>
                        (cl.id && cl.id === soLine.id) ||
                        (cl.itemId && cl.itemId === soLine.itemId) ||
                        (cl.itemSku && cl.itemSku === soLine.itemSku) ||
                        (cl.sku && cl.sku === soLine.sku) ||
                        (cl.description && cl.description === soLine.description)
                    );
                    const dispatchedThisTime = matchedChallanLine ? Number(matchedChallanLine.qty || matchedChallanLine.dispatchedQty || 0) : 0;
                    const prevDelivered = Number(soLine.deliveredQty || 0);
                    const totalDelivered = Math.max(0, prevDelivered - dispatchedThisTime);
                    const totalOrdered = Number(soLine.orderedQty ?? soLine.qty ?? 1);
                    const remaining = Math.max(0, totalOrdered - totalDelivered);

                    if (totalDelivered > 0) anyDelivered = true;

                    return {
                        ...soLine,
                        deliveredQty: totalDelivered,
                        remainingQty: remaining,
                    };
                });

                const newStage = anyDelivered ? 'Partially Dispatched' : 'Confirmed';

                return {
                    ...order,
                    items: updatedLines,
                    lineItems: updatedLines,
                    stage: order.stage === 'Invoiced' ? 'Invoiced' : newStage,
                    status: order.stage === 'Invoiced' ? 'Invoiced' : newStage,
                };
            }));
        }

        // 3. Mark Challan as Cancelled
        setDeliveryChallans((prev) => prev.map((c) => c.id === challanId ? { ...c, status: 'Cancelled' } : c));

        // 4. Update linked Warranty Cards to Cancelled
        setWarranties((prev) => prev.map((w) => {
            if (w.deliveryChallanId === challanId || w.challanNumber === challan.challanNumber) {
                return {
                    ...w,
                    documentStatus: 'Cancelled',
                    coverageStatus: 'Cancelled',
                };
            }
            return w;
        }));

        showToast(`Delivery Challan ${challan.challanNumber} cancelled and stock reversed.`);
        return { success: true, message: `Challan ${challan.challanNumber} cancelled.` };
    };
    const addPaymentIn = (pay) => {
        const payAmt = Number(pay.amount) || 0;
        if (payAmt <= 0) {
            showToast('Payment amount must be greater than zero.');
            return null;
        }

        const isWithoutBill = pay.paymentType === 'WITHOUT_BILL';

        let targetInv = null;
        if (pay.invoiceId || pay.invoiceNumber) {
            targetInv = invoices.find((i) => i.id === pay.invoiceId || i.invoiceNumber === pay.invoiceNumber);
            if (targetInv && !isWithoutBill) {
                if (targetInv.status === 'Cancelled') {
                    showToast('Cannot record payment against a cancelled invoice.');
                    return null;
                }
                if (targetInv.status === 'Draft' || targetInv.finalized === false) {
                    showToast('Cannot record payment against a draft invoice. Please finalize the invoice first.');
                    return null;
                }
                const outBal = targetInv.balanceDue !== undefined 
                    ? Number(targetInv.balanceDue) 
                    : Math.max(0, Number(targetInv.total ?? targetInv.amount ?? 0) - Number(targetInv.paidAmount ?? targetInv.amountPaid ?? 0) - Number(targetInv.appliedCredit ?? targetInv.creditApplied ?? 0));
                if (outBal <= 0.01) {
                    showToast('Invoice is already fully settled.');
                    return null;
                }
                if (payAmt > outBal + 0.01) {
                    showToast(`Payment amount (${formatCurrency(payAmt)}) exceeds remaining invoice balance (${formatCurrency(outBal)}).`);
                    return null;
                }
            }
        }

        const custName = pay.customer || targetInv?.customer || 'Walk-in Customer';
        const custId = pay.customerId || targetInv?.customerId;

        if (isWithoutBill) {
            // WITHOUT BILL / CASH RECEIPT FLOW
            const cprNum = pay.receiptNumber || `CPR-2026-${String(cashPaymentReceipts.length + paymentIns.length + 1).padStart(4, '0')}`;
            const payNum = pay.paymentNumber || `PAY-IN-2026-${String(paymentIns.length + 90).padStart(3, '0')}`;

            const newCashReceipt = {
                id: pay.id || `cpr-${Date.now()}`,
                receiptNumber: cprNum,
                customerId: custId,
                customer: custName,
                invoiceId: targetInv?.id || pay.invoiceId || null,
                invoiceNumber: targetInv?.invoiceNumber || pay.invoiceNumber || null,
                salesOrderId: pay.salesOrderId || null,
                salesOrderNumber: pay.salesOrderNumber || null,
                date: pay.date || getCurrentDateFormatted(),
                amount: payAmt,
                paymentMode: pay.mode || 'Cash',
                referenceNumber: pay.reference || cprNum,
                description: pay.description || 'Without-Bill Cash Payment',
                notes: pay.notes || '',
                status: 'RECEIVED',
                createdBy: 'Admin',
                createdAt: new Date().toISOString(),
            };

            const newPay = {
                id: pay.id || `pay-${Date.now()}`,
                paymentNumber: payNum,
                receiptNumber: cprNum,
                paymentType: 'WITHOUT_BILL',
                customerId: custId,
                customer: custName,
                invoiceId: targetInv?.id || pay.invoiceId || null,
                invoiceNumber: targetInv?.invoiceNumber || pay.invoiceNumber || null,
                salesOrderId: pay.salesOrderId || null,
                salesOrderNumber: pay.salesOrderNumber || null,
                date: pay.date || getCurrentDateFormatted(),
                mode: pay.mode || 'Cash',
                amount: payAmt,
                reference: pay.reference || cprNum,
                description: pay.description || 'Without-Bill Cash Payment',
                notes: pay.notes || '',
                status: 'Paid',
                cashReceipt: newCashReceipt,
            };

            setCashPaymentReceipts((prev) => [newCashReceipt, ...prev]);
            setPaymentIns((prev) => [newPay, ...prev]);

            if (pay.salesOrderId || pay.salesOrderNumber) {
                setSalesOrders((prev) => prev.map((so) => {
                    if (so.id === pay.salesOrderId || so.orderNumber === pay.salesOrderNumber) {
                        const currentCashPaid = Number(so.cashPaidAmount || 0) + payAmt;
                        return {
                            ...so,
                            cashReceiptId: newPay.id,
                            cashReceiptNumber: cprNum,
                            cashPaidAmount: currentCashPaid,
                            cashReceipt: newCashReceipt,
                        };
                    }
                    return so;
                }));
            }

            // If linked to an invoice, the cash first settles the invoice's cash due;
            // only the excess is applied as credit against the GST invoice (as on the server).
            if (targetInv) {
                const targetCashDue = getInvoiceOutstanding(targetInv.id).cashDue || 0;
                const toCashDue = Math.min(payAmt, targetCashDue);
                const excessCredit = Math.round((payAmt - toCashDue) * 100) / 100;
                setInvoices((prev) => prev.map((inv) => {
                    if (inv.id === targetInv.id || inv.invoiceNumber === targetInv.invoiceNumber) {
                        const currentCredit = Number(inv.appliedCredit ?? inv.creditApplied ?? 0);
                        const updatedCredit = currentCredit + excessCredit;
                        const cashCollected = (Number(inv.cashCollected) || 0) + toCashDue;
                        const paid = Number(inv.paidAmount ?? inv.amountPaid ?? 0);
                        const total = Number(inv.total ?? inv.amount ?? inv.grandTotal ?? 0);
                        const remainingDue = Math.max(0, Math.round((total - paid - updatedCredit) * 100) / 100);
                        const isFull = remainingDue <= 0.01;
                        const derivedStatus = isFull ? 'Paid' : (paid > 0 || updatedCredit > 0) ? 'Partially Paid' : (inv.status === 'Draft' ? 'Draft' : 'Unpaid');
                        return {
                            ...inv,
                            appliedCredit: updatedCredit,
                            creditApplied: updatedCredit,
                            balanceDue: remainingDue,
                            remainingDue: remainingDue,
                            cashCollected,
                            cashDue: Math.max(0, Math.round((targetCashDue - toCashDue) * 100) / 100),
                            status: derivedStatus,
                        };
                    }
                    return inv;
                }));
            }

            // Adjust customer and party balance
            if (custName || custId) {
                setCustomers((prev) => prev.map((c) => {
                    const match = (custId && c.id === custId) || String(c.name ?? '').toLowerCase() === String(custName ?? '').toLowerCase();
                    if (!match) return c;
                    const oldBal = Number(c.balance || 0);
                    const newBal = oldBal - payAmt;
                    const extraAdvance = Math.max(0, payAmt - Math.max(0, oldBal));
                    return {
                        ...c,
                        balance: newBal,
                        availableCredit: Math.max(0, Number(c.availableCredit || 0) + extraAdvance),
                    };
                }));
                setParties((prev) => prev.map((p) => {
                    const match = (custId && (p.id === custId || p.code === custId)) || String(p.name ?? '').toLowerCase() === String(custName ?? '').toLowerCase();
                    if (!match) return p;
                    const oldBal = Number(p.balance || 0);
                    const newBal = oldBal - payAmt;
                    const extraAdvance = Math.max(0, payAmt - Math.max(0, oldBal));
                    return {
                        ...p,
                        balance: newBal,
                        availableCredit: Math.max(0, Number(p.availableCredit || 0) + extraAdvance),
                    };
                }));
            }

            // Adjust cash/bank
            setBankAccounts((prev) => prev.map((acc, idx) => idx === 0 ? { ...acc, balance: (acc.balance || 0) + payAmt } : acc));

            // Auto-create Journal Entry
            const newJe = {
                id: `je-${Date.now()}`,
                entryNumber: `JE-2026-${String(journalEntries.length + 85).padStart(3, '0')}`,
                date: newPay.date,
                description: `Cash Receipt (Without Bill) from ${custName}: ${pay.description || 'Direct Settlement'}`,
                reference: cprNum,
                debitAccount: '1010 - Cash & Bank',
                creditAccount: '1210 - Accounts Receivable',
                amount: payAmt,
                status: 'Posted',
            };
            setJournalEntries((prev) => [newJe, ...prev]);
            showToast(`Recorded Without-Bill Cash Receipt ${cprNum} of ${formatCurrency(payAmt)}`);

            // Persisting paymentIns with paymentType="WITHOUT_BILL" creates the cash receipt atomically on the server
            if (!pay.skipSync) {
                persistCreate('paymentIns', newPay, setPaymentIns, {
                    onServer: (serverRecord) => {
                        if (serverRecord?.cashReceipt) {
                            reconcile(setCashPaymentReceipts, newCashReceipt.id, serverRecord.cashReceipt);
                        }
                    },
                });
            }
            return newPay;
        }

        // WITH-BILL FLOW
        const payNum = pay.paymentNumber || `PAY-IN-2026-${String(paymentIns.length + 90).padStart(3, '0')}`;
        const defBank = bankAccounts.find(b => b.isDefault || b.default) || bankAccounts[0];
        const selectedBankId = pay.bankAccountId || defBank?.id;
        const newPay = {
            id: pay.id || `pay-${Date.now()}`,
            receiptNumber: pay.receiptNumber || payNum,
            paymentNumber: payNum,
            paymentType: 'WITH_BILL',
            customerId: custId,
            customer: custName,
            invoiceId: targetInv?.id || pay.invoiceId,
            invoiceNumber: targetInv?.invoiceNumber || pay.invoiceNumber || '',
            date: pay.date || getCurrentDateFormatted(),
            mode: pay.mode || 'Bank Transfer',
            bankAccountId: isServerId(selectedBankId) ? selectedBankId : undefined,
            amount: payAmt,
            reference: pay.reference || '',
            description: pay.description || '',
            notes: pay.notes || '',
            status: 'Paid',
        };
        setPaymentIns((prev) => [newPay, ...prev]);

        // Update invoice payment tracking and dynamic status
        if (newPay.invoiceNumber || newPay.invoiceId) {
            setInvoices((prev) => prev.map((inv) => {
                if (inv.invoiceNumber === newPay.invoiceNumber || (newPay.invoiceId && inv.id === newPay.invoiceId)) {
                    const currentPaid = Number(inv.amountPaid ?? inv.paidAmount ?? 0);
                    const updatedPaid = currentPaid + payAmt;
                    const totalInvoice = Number(inv.total ?? inv.amount ?? 0);
                    const appliedCredit = Number(inv.appliedCredit ?? inv.creditApplied ?? 0);
                    const remainingDue = Math.max(0, Math.round((totalInvoice - updatedPaid - appliedCredit) * 100) / 100);
                    const isFull = remainingDue <= 0.01;
                    const derivedStatus = isFull ? 'Paid' : (updatedPaid > 0 || appliedCredit > 0) ? 'Partially Paid' : (inv.status === 'Draft' ? 'Draft' : 'Unpaid');
                    return {
                        ...inv,
                        paidAmount: updatedPaid,
                        amountPaid: updatedPaid,
                        balanceDue: remainingDue,
                        remainingDue: remainingDue,
                        status: derivedStatus,
                    };
                }
                return inv;
            }));
        }

        // Adjust customer and party balance
        if (custName || custId) {
            setCustomers((prev) => prev.map((c) => {
                const match = (custId && c.id === custId) || String(c.name ?? '').toLowerCase() === String(custName ?? '').toLowerCase();
                if (!match) return c;
                const oldBal = Number(c.balance || 0);
                const newBal = oldBal - payAmt;
                const extraAdvance = Math.max(0, payAmt - Math.max(0, oldBal));
                return {
                    ...c,
                    balance: newBal,
                    availableCredit: Math.max(0, Number(c.availableCredit || 0) + extraAdvance),
                };
            }));
            setParties((prev) => prev.map((p) => {
                const match = (custId && (p.id === custId || p.code === custId)) || String(p.name ?? '').toLowerCase() === String(custName ?? '').toLowerCase();
                if (!match) return p;
                const oldBal = Number(p.balance || 0);
                const newBal = oldBal - payAmt;
                const extraAdvance = Math.max(0, payAmt - Math.max(0, oldBal));
                return {
                    ...p,
                    balance: newBal,
                    availableCredit: Math.max(0, Number(p.availableCredit || 0) + extraAdvance),
                };
            }));
        }

        // Add to Operating Bank Account
        setBankAccounts((prev) => prev.map((acc, idx) => idx === 0 ? { ...acc, balance: (acc.balance || 0) + payAmt } : acc));

        // Auto-create Journal Entry
        const newJe = {
            id: `je-${Date.now()}`,
            entryNumber: `JE-2026-${String(journalEntries.length + 85).padStart(3, '0')}`,
            date: newPay.date,
            description: `Payment Received from ${custName} against ${newPay.invoiceNumber || 'Account'}`,
            reference: newPay.receiptNumber,
            debitAccount: '1010 - Cash & Bank',
            creditAccount: '1210 - Accounts Receivable',
            amount: payAmt,
            status: 'Posted',
        };
        setJournalEntries((prev) => [newJe, ...prev]);
        showToast(`Recorded receipt of ${formatCurrency(payAmt)} from ${custName}`);
        if (!pay.skipSync) {
            persistCreate('paymentIns', newPay, setPaymentIns);
        }
        return newPay;
    };

    const cancelPaymentIn = (payId, reason = 'Cancelled by user') => {
        const targetPay = paymentIns.find((p) => p.id === payId || p.paymentNumber === payId || p.receiptNumber === payId);
        if (!targetPay) return null;

        const updatedPay = {
            ...targetPay,
            status: 'Cancelled',
            cancelledAt: new Date().toISOString(),
            cancelledBy: 'Admin',
            cancellationReason: reason,
        };

        setPaymentIns((prev) => prev.map((p) =>
            (p.id === targetPay.id || p.paymentNumber === targetPay.paymentNumber || p.receiptNumber === targetPay.receiptNumber)
                ? updatedPay
                : p
        ));

        const payAmt = Number(targetPay.amount) || 0;

        // Restore customer / party balance
        if (targetPay.customer || targetPay.customerId) {
            setCustomers((prev) => prev.map((c) =>
                String(c.name ?? '').toLowerCase() === String(targetPay.customer ?? '').toLowerCase() ||
                (targetPay.customerId && c.id === targetPay.customerId)
                    ? { ...c, balance: (c.balance || 0) + payAmt }
                    : c
            ));
            setParties((prev) => prev.map((p) =>
                String(p.name ?? '').toLowerCase() === String(targetPay.customer ?? '').toLowerCase() ||
                (targetPay.customerId && (p.id === targetPay.customerId || p.code === targetPay.customerId))
                    ? { ...p, balance: (p.balance || 0) + payAmt }
                    : p
            ));
        }

        // Also cancel linked cash receipt if present
        if (targetPay.cashReceipt || targetPay.paymentType === 'WITHOUT_BILL') {
            setCashPaymentReceipts((prev) => prev.map((r) =>
                (r.receiptNumber === targetPay.receiptNumber || r.paymentId === targetPay.id || (targetPay.cashReceipt && r.id === targetPay.cashReceipt.id))
                    ? { ...r, status: 'CANCELLED', cancellationReason: reason, cancelledAt: new Date().toISOString() }
                    : r
            ));
        }

        // Restore invoice outstanding (Both With-Bill & Without-Bill)
        // Identify all affected invoice IDs / numbers
        const affectedInvoiceKeys = new Set();
        if (targetPay.invoiceId) affectedInvoiceKeys.add(String(targetPay.invoiceId));
        if (targetPay.invoiceNumber) affectedInvoiceKeys.add(String(targetPay.invoiceNumber));
        if (targetPay.cashReceipt?.invoiceId) affectedInvoiceKeys.add(String(targetPay.cashReceipt.invoiceId));
        if (targetPay.cashReceipt?.invoiceNumber) affectedInvoiceKeys.add(String(targetPay.cashReceipt.invoiceNumber));
        if (Array.isArray(targetPay.allocations)) {
            targetPay.allocations.forEach((a) => {
                if (a.invoiceId) affectedInvoiceKeys.add(String(a.invoiceId));
                if (a.documentId) affectedInvoiceKeys.add(String(a.documentId));
            });
        }

        if (affectedInvoiceKeys.size > 0) {
            setInvoices((prev) => prev.map((inv) => {
                const matches = affectedInvoiceKeys.has(String(inv.id)) || affectedInvoiceKeys.has(String(inv.invoiceNumber));
                if (!matches) return inv;

                // Determine allocation amount for this specific invoice
                let allocToDeduct = payAmt;
                if (Array.isArray(targetPay.allocations) && targetPay.allocations.length > 0) {
                    const matchedAlloc = targetPay.allocations.find((a) => String(a.invoiceId) === String(inv.id) || String(a.documentId) === String(inv.id));
                    if (matchedAlloc) {
                        allocToDeduct = Number(matchedAlloc.amount) || payAmt;
                    }
                }

                const currentCredit = Number(inv.appliedCredit ?? inv.creditApplied ?? 0);
                const currentPaid = Number(inv.amountPaid ?? inv.paidAmount ?? inv.amount_paid ?? 0);

                let updatedCredit = currentCredit;
                let updatedPaid = currentPaid;

                if (targetPay.paymentType === 'WITHOUT_BILL') {
                    // CPR: primarily stored in appliedCredit
                    if (currentCredit >= allocToDeduct) {
                        updatedCredit = Math.max(0, currentCredit - allocToDeduct);
                    } else {
                        const rem = allocToDeduct - currentCredit;
                        updatedCredit = 0;
                        updatedPaid = Math.max(0, currentPaid - rem);
                    }
                } else {
                    // With-Bill: primarily stored in paidAmount
                    if (currentPaid >= allocToDeduct) {
                        updatedPaid = Math.max(0, currentPaid - allocToDeduct);
                    } else {
                        const rem = allocToDeduct - currentPaid;
                        updatedPaid = 0;
                        updatedCredit = Math.max(0, currentCredit - rem);
                    }
                }

                // Remove cancelled credit allocations
                let updatedCreditAllocations = inv.creditAllocations;
                if (Array.isArray(inv.creditAllocations)) {
                    updatedCreditAllocations = inv.creditAllocations.filter((c) =>
                        c.paymentId !== targetPay.id &&
                        c.payment !== targetPay.id &&
                        c.sourceReference !== targetPay.receiptNumber &&
                        c.sourceReference !== targetPay.paymentNumber
                    );
                }

                const totalInvoice = Number(inv.total ?? inv.grandTotal ?? inv.amount ?? 0);
                const remainingDue = Math.max(0, Math.round((totalInvoice - updatedPaid - updatedCredit) * 100) / 100);
                const isFull = remainingDue <= 0.01;
                const derivedStatus = isFull ? 'Paid' : (updatedPaid > 0 || updatedCredit > 0) ? 'Partially Paid' : (inv.status === 'Draft' ? 'Draft' : 'Unpaid');

                return {
                    ...inv,
                    paidAmount: updatedPaid,
                    amountPaid: updatedPaid,
                    amount_paid: updatedPaid,
                    appliedCredit: updatedCredit,
                    creditApplied: updatedCredit,
                    credit_applied: updatedCredit,
                    creditAllocations: updatedCreditAllocations,
                    balanceDue: remainingDue,
                    remainingDue: remainingDue,
                    balance_due: remainingDue,
                    status: derivedStatus,
                };
            }));
        }

        // Restore sales order cash amount if applicable
        if (targetPay.salesOrderId || targetPay.salesOrderNumber) {
            setSalesOrders((prev) => prev.map((so) => {
                if (so.id === targetPay.salesOrderId || so.orderNumber === targetPay.salesOrderNumber) {
                    return {
                        ...so,
                        cashPaidAmount: Math.max(0, Number(so.cashPaidAmount || 0) - payAmt),
                    };
                }
                return so;
            }));
        }

        showToast(`Payment ${targetPay.receiptNumber || targetPay.paymentNumber} cancelled. Invoice balance updated.`);
        if (isBackendEnabled() && isServerId(targetPay.id)) {
            pushAction('paymentIns', targetPay.id, 'cancel', { reason })
                .then((serverRecord) => {
                    if (serverRecord) reconcile(setPaymentIns, targetPay.id, serverRecord);
                    refreshFromBackend?.();
                })
                .catch((err) => {
                    console.warn('[ERP] cancel payment failed on server:', err);
                    persistUpdate('paymentIns', targetPay.id, updatedPay, setPaymentIns);
                });
        } else {
            persistUpdate('paymentIns', targetPay.id, updatedPay, setPaymentIns);
        }

        return updatedPay;
    };

    const cancelCashPaymentReceipt = (receiptId, reason = 'Cancelled by user') => {
        const targetReceipt = cashPaymentReceipts.find((r) => r.id === receiptId || r.receiptNumber === receiptId);
        if (!targetReceipt) return null;

        const updatedReceipt = {
            ...targetReceipt,
            status: 'CANCELLED',
            cancelledAt: new Date().toISOString(),
            cancelledBy: 'Admin',
            cancellationReason: reason,
        };

        setCashPaymentReceipts((prev) => prev.map((r) =>
            (r.id === targetReceipt.id || r.receiptNumber === targetReceipt.receiptNumber)
                ? updatedReceipt
                : r
        ));

        const amt = Number(targetReceipt.amount) || 0;

        // Restore customer / party balance
        if (targetReceipt.customer || targetReceipt.customerId) {
            setCustomers((prev) => prev.map((c) =>
                String(c.name ?? '').toLowerCase() === String(targetReceipt.customer ?? '').toLowerCase() ||
                (targetReceipt.customerId && c.id === targetReceipt.customerId)
                    ? { ...c, balance: (c.balance || 0) + amt }
                    : c
            ));
            setParties((prev) => prev.map((p) =>
                String(p.name ?? '').toLowerCase() === String(targetReceipt.customer ?? '').toLowerCase() ||
                (targetReceipt.customerId && (p.id === targetReceipt.customerId || p.code === targetReceipt.customerId))
                    ? { ...p, balance: (p.balance || 0) + amt }
                    : p
            ));
        }

        // Cancel linked paymentIn
        setPaymentIns((prev) => prev.map((p) =>
            (p.receiptNumber === targetReceipt.receiptNumber || p.id === targetReceipt.paymentId)
                ? { ...p, status: 'Cancelled', cancellationReason: reason, cancelledAt: new Date().toISOString() }
                : p
        ));

        // Restore invoice outstanding
        const affectedInvoiceKeys = new Set();
        if (targetReceipt.invoiceId) affectedInvoiceKeys.add(String(targetReceipt.invoiceId));
        if (targetReceipt.invoiceNumber) affectedInvoiceKeys.add(String(targetReceipt.invoiceNumber));

        // Also check if description matches any invoice id/number
        invoices.forEach((inv) => {
            if (targetReceipt.description && (targetReceipt.description.includes(inv.id) || (inv.invoiceNumber && targetReceipt.description.includes(inv.invoiceNumber)))) {
                affectedInvoiceKeys.add(String(inv.id));
            }
        });

        if (affectedInvoiceKeys.size > 0) {
            setInvoices((prev) => prev.map((inv) => {
                const matches = affectedInvoiceKeys.has(String(inv.id)) || affectedInvoiceKeys.has(String(inv.invoiceNumber));
                if (!matches) return inv;

                const currentCredit = Number(inv.appliedCredit ?? inv.creditApplied ?? 0);
                const currentPaid = Number(inv.amountPaid ?? inv.paidAmount ?? inv.amount_paid ?? 0);

                let updatedCredit = currentCredit;
                let updatedPaid = currentPaid;

                if (currentCredit >= amt) {
                    updatedCredit = Math.max(0, currentCredit - amt);
                } else {
                    const rem = amt - currentCredit;
                    updatedCredit = 0;
                    updatedPaid = Math.max(0, currentPaid - rem);
                }

                let updatedCreditAllocations = inv.creditAllocations;
                if (Array.isArray(inv.creditAllocations)) {
                    updatedCreditAllocations = inv.creditAllocations.filter((c) =>
                        c.sourceReference !== targetReceipt.receiptNumber &&
                        c.paymentId !== targetReceipt.paymentId
                    );
                }

                const totalInvoice = Number(inv.total ?? inv.grandTotal ?? inv.amount ?? 0);
                const remainingDue = Math.max(0, Math.round((totalInvoice - updatedPaid - updatedCredit) * 100) / 100);
                const isFull = remainingDue <= 0.01;
                const derivedStatus = isFull ? 'Paid' : (updatedPaid > 0 || updatedCredit > 0) ? 'Partially Paid' : (inv.status === 'Draft' ? 'Draft' : 'Unpaid');

                return {
                    ...inv,
                    appliedCredit: updatedCredit,
                    creditApplied: updatedCredit,
                    credit_applied: updatedCredit,
                    paidAmount: updatedPaid,
                    amountPaid: updatedPaid,
                    amount_paid: updatedPaid,
                    creditAllocations: updatedCreditAllocations,
                    balanceDue: remainingDue,
                    remainingDue: remainingDue,
                    balance_due: remainingDue,
                    status: derivedStatus,
                };
            }));
        }

        // Restore sales order cash amount if applicable
        if (targetReceipt.salesOrderId || targetReceipt.salesOrderNumber) {
            setSalesOrders((prev) => prev.map((so) => {
                if (so.id === targetReceipt.salesOrderId || so.orderNumber === targetReceipt.salesOrderNumber) {
                    return {
                        ...so,
                        cashPaidAmount: Math.max(0, Number(so.cashPaidAmount || 0) - amt),
                    };
                }
                return so;
            }));
        }

        showToast(`Cash Receipt ${targetReceipt.receiptNumber} cancelled. Invoice balance updated.`);
        if (isBackendEnabled() && isServerId(targetReceipt.id)) {
            pushAction('cashPaymentReceipts', targetReceipt.id, 'cancel', { reason })
                .then((serverRecord) => {
                    if (serverRecord) reconcile(setCashPaymentReceipts, targetReceipt.id, serverRecord);
                    refreshFromBackend?.();
                })
                .catch((err) => {
                    console.warn('[ERP] cancel cash receipt failed on server:', err);
                    persistUpdate('cashPaymentReceipts', targetReceipt.id, updatedReceipt, setCashPaymentReceipts);
                });
        } else {
            persistUpdate('cashPaymentReceipts', targetReceipt.id, updatedReceipt, setCashPaymentReceipts);
        }

        return updatedReceipt;
    };

    const voidCashPaymentReceipt = (receiptId, reason = 'Voided by user') => {
        const targetReceipt = cashPaymentReceipts.find((r) => r.id === receiptId || r.receiptNumber === receiptId);
        if (!targetReceipt) return null;

        const updatedReceipt = {
            ...targetReceipt,
            status: 'VOIDED',
            cancelledAt: new Date().toISOString(),
            cancelledBy: 'Admin',
            cancellationReason: reason,
        };

        setCashPaymentReceipts((prev) => prev.map((r) =>
            (r.id === targetReceipt.id || r.receiptNumber === targetReceipt.receiptNumber)
                ? updatedReceipt
                : r
        ));

        const amt = Number(targetReceipt.amount) || 0;

        // Restore customer / party balance
        if (targetReceipt.customer || targetReceipt.customerId) {
            setCustomers((prev) => prev.map((c) =>
                String(c.name ?? '').toLowerCase() === String(targetReceipt.customer ?? '').toLowerCase() ||
                (targetReceipt.customerId && c.id === targetReceipt.customerId)
                    ? { ...c, balance: (c.balance || 0) + amt }
                    : c
            ));
            setParties((prev) => prev.map((p) =>
                String(p.name ?? '').toLowerCase() === String(targetReceipt.customer ?? '').toLowerCase() ||
                (targetReceipt.customerId && (p.id === targetReceipt.customerId || p.code === targetReceipt.customerId))
                    ? { ...p, balance: (p.balance || 0) + amt }
                    : p
            ));
        }

        // Cancel linked paymentIn
        setPaymentIns((prev) => prev.map((p) =>
            (p.receiptNumber === targetReceipt.receiptNumber || p.id === targetReceipt.paymentId)
                ? { ...p, status: 'Cancelled', cancellationReason: reason, cancelledAt: new Date().toISOString() }
                : p
        ));

        // Restore invoice outstanding
        const affectedInvoiceKeys = new Set();
        if (targetReceipt.invoiceId) affectedInvoiceKeys.add(String(targetReceipt.invoiceId));
        if (targetReceipt.invoiceNumber) affectedInvoiceKeys.add(String(targetReceipt.invoiceNumber));

        invoices.forEach((inv) => {
            if (targetReceipt.description && (targetReceipt.description.includes(inv.id) || (inv.invoiceNumber && targetReceipt.description.includes(inv.invoiceNumber)))) {
                affectedInvoiceKeys.add(String(inv.id));
            }
        });

        if (affectedInvoiceKeys.size > 0) {
            setInvoices((prev) => prev.map((inv) => {
                const matches = affectedInvoiceKeys.has(String(inv.id)) || affectedInvoiceKeys.has(String(inv.invoiceNumber));
                if (!matches) return inv;

                const currentCredit = Number(inv.appliedCredit ?? inv.creditApplied ?? 0);
                const currentPaid = Number(inv.amountPaid ?? inv.paidAmount ?? inv.amount_paid ?? 0);

                let updatedCredit = currentCredit;
                let updatedPaid = currentPaid;

                if (currentCredit >= amt) {
                    updatedCredit = Math.max(0, currentCredit - amt);
                } else {
                    const rem = amt - currentCredit;
                    updatedCredit = 0;
                    updatedPaid = Math.max(0, currentPaid - rem);
                }

                let updatedCreditAllocations = inv.creditAllocations;
                if (Array.isArray(inv.creditAllocations)) {
                    updatedCreditAllocations = inv.creditAllocations.filter((c) =>
                        c.sourceReference !== targetReceipt.receiptNumber &&
                        c.paymentId !== targetReceipt.paymentId
                    );
                }

                const totalInvoice = Number(inv.total ?? inv.grandTotal ?? inv.amount ?? 0);
                const remainingDue = Math.max(0, Math.round((totalInvoice - updatedPaid - updatedCredit) * 100) / 100);
                const isFull = remainingDue <= 0.01;
                const derivedStatus = isFull ? 'Paid' : (updatedPaid > 0 || updatedCredit > 0) ? 'Partially Paid' : (inv.status === 'Draft' ? 'Draft' : 'Unpaid');

                return {
                    ...inv,
                    appliedCredit: updatedCredit,
                    creditApplied: updatedCredit,
                    credit_applied: updatedCredit,
                    paidAmount: updatedPaid,
                    amountPaid: updatedPaid,
                    amount_paid: updatedPaid,
                    creditAllocations: updatedCreditAllocations,
                    balanceDue: remainingDue,
                    remainingDue: remainingDue,
                    balance_due: remainingDue,
                    status: derivedStatus,
                };
            }));
        }

        // Restore sales order cash amount if applicable
        if (targetReceipt.salesOrderId || targetReceipt.salesOrderNumber) {
            setSalesOrders((prev) => prev.map((so) => {
                if (so.id === targetReceipt.salesOrderId || so.orderNumber === targetReceipt.salesOrderNumber) {
                    return {
                        ...so,
                        cashPaidAmount: Math.max(0, Number(so.cashPaidAmount || 0) - amt),
                    };
                }
                return so;
            }));
        }

        showToast(`Cash Receipt ${targetReceipt.receiptNumber} voided. Invoice balance updated.`);
        if (isBackendEnabled() && isServerId(targetReceipt.id)) {
            pushAction('cashPaymentReceipts', targetReceipt.id, 'void', { reason })
                .then((serverRecord) => {
                    if (serverRecord) reconcile(setCashPaymentReceipts, targetReceipt.id, serverRecord);
                    refreshFromBackend?.();
                })
                .catch((err) => {
                    console.warn('[ERP] void cash receipt failed on server:', err);
                    persistUpdate('cashPaymentReceipts', targetReceipt.id, updatedReceipt, setCashPaymentReceipts);
                });
        } else {
            persistUpdate('cashPaymentReceipts', targetReceipt.id, updatedReceipt, setCashPaymentReceipts);
        }

        return updatedReceipt;
    };

    const updateCashPaymentReceipt = (receiptId, updates) => {
        let updated = null;
        setCashPaymentReceipts((prev) => prev.map((r) => {
            if (r.id === receiptId || r.receiptNumber === receiptId) {
                updated = { ...r, ...updates, updatedAt: new Date().toISOString() };
                return updated;
            }
            return r;
        }));
        if (updated) {
            showToast(`Cash Receipt ${updated.receiptNumber} updated.`);
            persistUpdate('cashPaymentReceipts', updated.id, updated, setCashPaymentReceipts);
        }
        return updated;
    };

    const allocateCashReceiptToInvoice = async (receiptId, invoiceId, amount = null) => {
        const receipt = cashPaymentReceipts.find((r) => r.id === receiptId || r.receiptNumber === receiptId);
        if (!receipt) {
            showToast('Cash receipt not found.');
            return null;
        }
        if (receipt.status === 'CANCELLED' || receipt.status === 'VOIDED') {
            showToast('Cannot allocate a cancelled or voided receipt.');
            return null;
        }
        if (receipt.invoiceId) {
            showToast('Cash receipt is already allocated to an invoice.');
            return null;
        }

        const inv = invoices.find((i) => i.id === invoiceId || i.invoiceNumber === invoiceId);
        if (!inv) {
            showToast('Target invoice not found.');
            return null;
        }
        if (inv.status === 'Cancelled' || inv.status === 'Draft' || inv.finalized === false) {
            showToast('Cannot allocate to draft or cancelled invoice.');
            return null;
        }

        // Validate party match
        const receiptCust = receipt.customer || receipt.partyName || '';
        const invCust = inv.customer || inv.partyName || '';
        if (receipt.customerId && inv.customerId && receipt.customerId !== inv.customerId) {
            showToast('Cannot allocate cash receipt to another customer’s invoice.');
            return null;
        }

        const out = getInvoiceOutstanding(inv.id);
        if (out.balanceDue <= 0.01) {
            showToast('Target invoice has zero remaining balance due.');
            return null;
        }

        const allocAmt = amount ? Math.min(Number(amount), receipt.amount, out.balanceDue) : Math.min(receipt.amount, out.balanceDue);
        if (allocAmt <= 0) {
            showToast('Invalid allocation amount.');
            return null;
        }

        // Update local cash receipt
        setCashPaymentReceipts((prev) => prev.map((r) =>
            r.id === receipt.id || r.receiptNumber === receipt.receiptNumber
                ? { ...r, invoiceId: inv.id, invoiceNumber: inv.invoiceNumber }
                : r
        ));

        // Update local paymentIn
        setPaymentIns((prev) => prev.map((p) =>
            p.receiptNumber === receipt.receiptNumber || p.id === receipt.paymentId
                ? { ...p, invoiceId: inv.id, invoiceNumber: inv.invoiceNumber }
                : p
        ));

        // Update local invoice
        setInvoices((prev) => prev.map((item) => {
            if (item.id === inv.id || item.invoiceNumber === inv.invoiceNumber) {
                const currentCredit = Number(item.appliedCredit ?? item.creditApplied ?? 0);
                const updatedCredit = currentCredit + allocAmt;
                const currentPaid = Number(item.amountPaid ?? item.paidAmount ?? 0);
                const totalInvoice = Number(item.total ?? item.amount ?? 0);
                const remainingDue = Math.max(0, Math.round((totalInvoice - currentPaid - updatedCredit) * 100) / 100);
                const isFull = remainingDue <= 0.01;
                const derivedStatus = isFull ? 'Paid' : (currentPaid > 0 || updatedCredit > 0) ? 'Partially Paid' : (item.status === 'Draft' ? 'Draft' : 'Unpaid');
                return {
                    ...item,
                    appliedCredit: updatedCredit,
                    creditApplied: updatedCredit,
                    balanceDue: remainingDue,
                    remainingDue: remainingDue,
                    status: derivedStatus,
                };
            }
            return item;
        }));

        showToast(`Allocated ${formatCurrency(allocAmt)} to invoice ${inv.invoiceNumber}.`);

        if (isBackendEnabled() && isServerId(receipt.id)) {
            try {
                const serverRecord = await pushAction('cashPaymentReceipts', receipt.id, 'allocate-invoice', {
                    invoice_id: inv.id,
                    amount: allocAmt,
                });
                if (serverRecord) {
                    reconcile(setCashPaymentReceipts, receipt.id, serverRecord);
                }
                refreshFromBackend();
            } catch (err) {
                console.warn('[ERP] allocate cash receipt failed on server:', err);
                showToast(`Allocation not saved — ${describeError(err)}`);
                refreshFromBackend();
                return false;
            }
        }
        return true;
    };

    /**
     * Record an advance (credit) amount received from a party. The amount stays
     * unallocated so it can later be applied to invoices from Payment In.
     */
    const recordPartyFunds = async ({
        partyId,
        partyName,
        partyType,
        amount = 0,
        mode = 'Bank Transfer',
        reference = '',
        date,
        description = '',
        notes = '',
    } = {}) => {
        const numAmount = Number(amount) || 0;
        if (numAmount <= 0) {
            showToast('Advance amount must be greater than zero.');
            return null;
        }

        const effectiveDate = date || getCurrentISODate();
        const matchesParty = (p) =>
            p.id === partyId ||
            (p.code && p.code === partyId) ||
            (partyName && String(p.name || '').toLowerCase() === String(partyName).toLowerCase());

        const targetParty = parties.find(matchesParty) || vendors.find(matchesParty) || customers.find(matchesParty);
        const isVendor = partyType === 'Vendor' || targetParty?.type === 'Vendor';

        const narrative = description || (isVendor ? 'Advance payment disbursed to vendor' : 'Advance credit received');

        if (isVendor) {
            const prevAdv = Number(targetParty?.availableCredit || (getVendorAdvanceBalance ? getVendorAdvanceBalance(partyId, partyName) : 0));

            const created = addPaymentOut({
                vendorId: partyId,
                vendor: partyName || targetParty?.name || '',
                amount: numAmount,
                mode: mode || 'Bank Transfer',
                paymentType: 'Advance',
                reference: reference || `ADV-${Date.now()}`,
                date: effectiveDate,
                description: narrative,
                notes: notes || '',
                skipSync: true,
            });
            if (!created) return null;

            let serverRes = null;
            if (isBackendEnabled() && partyId) {
                try {
                    serverRes = await api.post(`/parties/${partyId}/record-funds/`, {
                        formalAmount: String(numAmount),
                        cashAmount: '0',
                        formalMode: mode,
                        formalReference: reference || '',
                        paymentDate: toISODate(effectiveDate) || effectiveDate,
                        invoiceId: null,
                        billId: null,
                        fundType: 'vendor',
                        autoAllocate: false,
                        description: narrative,
                        notes,
                    });
                    if (serverRes?.formalPayment) {
                        reconcile(setPaymentOuts, created.id, serverRes.formalPayment);
                    }
                } catch (err) {
                    console.warn('[ERP] could not record vendor advance on server:', err);
                    showToast(`Advance not saved — ${describeError(err)}`);
                    refreshFromBackend();
                    return null;
                }
            }

            const currentBal = Number(targetParty?.balance ?? 0);
            const calculatedNewBal = Math.round((currentBal + numAmount) * 100) / 100;
            const finalBal = serverRes?.currentBalance !== undefined ? Number(serverRes.currentBalance) : calculatedNewBal;
            const finalAdv = serverRes?.availableCredit !== undefined
                ? Number(serverRes.availableCredit)
                : Math.round((prevAdv + numAmount) * 100) / 100;

            const applyTotals = (p) => (matchesParty(p)
                ? { ...p, balance: finalBal, availableCredit: finalAdv }
                : p);
            setParties((prev) => prev.map(applyTotals));
            setVendors((prev) => prev.map(applyTotals));

            showToast(`Recorded vendor advance of ${formatCurrency(numAmount)} to ${partyName || 'vendor'}.`);

            return {
                partyId,
                partyName,
                partyType: 'Vendor',
                currentBalance: finalBal,
                balance: finalBal,
                availableCredit: finalAdv,
                remainingDue: serverRes?.remainingDue,
                payment: created,
                totalRecorded: numAmount,
                server: serverRes,
            };
        }

        // CUSTOMER FLOW
        const prevCredit = Number((parties.find(matchesParty) || customers.find(matchesParty))?.availableCredit || 0);

        const created = addPaymentIn({
            customerId: partyId,
            customer: partyName || '',
            amount: numAmount,
            mode: mode || 'Bank Transfer',
            paymentType: 'WITH_BILL',
            reference: reference || `ADV-${Date.now()}`,
            date: effectiveDate,
            description: narrative,
            notes: notes || '',
            skipSync: true,
        });
        if (!created) return null;

        let serverRes = null;
        if (isBackendEnabled() && partyId) {
            try {
                // No invoice and no auto-allocation: the server keeps it as unused advance credit.
                serverRes = await api.post(`/parties/${partyId}/record-funds/`, {
                    formalAmount: String(numAmount),
                    cashAmount: '0',
                    formalMode: mode,
                    formalReference: reference || '',
                    paymentDate: toISODate(effectiveDate) || effectiveDate,
                    invoiceId: null,
                    fundType: 'customer',
                    autoAllocate: false,
                    description: narrative,
                    notes,
                });
                if (serverRes?.formalPayment) {
                    reconcile(setPaymentIns, created.id, serverRes.formalPayment);
                }
            } catch (err) {
                console.warn('[ERP] could not record advance credit on server:', err);
                showToast(`Advance not saved — ${describeError(err)}`);
                refreshFromBackend();
                return null;
            }
        }

        // addPaymentIn already moved the balance locally; the whole amount is advance credit.
        const finalBal = serverRes?.currentBalance !== undefined ? Number(serverRes.currentBalance) : undefined;
        const finalCredit = serverRes?.availableCredit !== undefined
            ? Number(serverRes.availableCredit)
            : Math.round((prevCredit + numAmount) * 100) / 100;
        const applyTotals = (p) => (matchesParty(p)
            ? { ...p, ...(finalBal !== undefined ? { balance: finalBal } : {}), availableCredit: finalCredit }
            : p);
        setParties((prev) => prev.map(applyTotals));
        setCustomers((prev) => prev.map(applyTotals));

        showToast(`Recorded advance credit of ${formatCurrency(numAmount)} for ${partyName || 'party'}.`);

        return {
            partyId,
            partyName,
            partyType: 'Customer',
            currentBalance: finalBal,
            balance: finalBal,
            availableCredit: finalCredit,
            remainingDue: serverRes?.remainingDue,
            payment: created,
            totalRecorded: numAmount,
            server: serverRes,
        };
    };

    const applyAdvanceToInvoice = async (invoiceId, amount) => {
        const inv = invoices.find((i) => i.id === invoiceId || i.invoiceNumber === invoiceId);
        if (!inv) {
            showToast('Invoice not found.');
            return null;
        }
        if (inv.status === 'Cancelled' || inv.status === 'Draft' || inv.finalized === false) {
            showToast('Advance credit can only be applied to a finalized, active invoice.');
            return null;
        }

        const custId = inv.customerId || inv.partyId;
        const custName = inv.customer || inv.partyName || '';
        const matchesParty = (p) =>
            (custId && (p.id === custId || p.code === custId)) ||
            (custName && String(p.name || '').toLowerCase() === String(custName).toLowerCase());
        const party = parties.find(matchesParty) || customers.find(matchesParty);
        const available = Math.max(
            0,
            Number(party?.availableCredit || 0),
            Number(party?.balance) < 0 ? Math.abs(Number(party.balance)) : 0
        );
        const out = getInvoiceOutstanding(inv.id);
        const take = Math.round(Math.min(Number(amount) || 0, out.balanceDue, available) * 100) / 100;
        if (take <= 0) {
            showToast('No advance credit available to apply to this invoice.');
            return null;
        }

        if (isBackendEnabled() && isServerId(inv.id)) {
            try {
                const serverRecord = await pushAction('invoices', inv.id, 'apply-credit', { amount: take });
                if (serverRecord) reconcile(setInvoices, inv.id, serverRecord);
                await refreshFromBackend();
                showToast(`Applied ${formatCurrency(take)} advance credit to ${inv.invoiceNumber}.`);
                return { invoiceId: inv.id, applied: take, invoice: serverRecord };
            } catch (err) {
                console.error('[ERP] apply-credit failed:', err);
                showToast(`Could not apply advance credit — ${describeError(err)}`);
                throw err;
            }
        }

        setInvoices((prev) => prev.map((item) => {
            if (item.id !== inv.id) return item;
            const updatedCredit = Number(item.appliedCredit ?? item.creditApplied ?? 0) + take;
            const paid = Number(item.amountPaid ?? item.paidAmount ?? 0);
            const total = Number(item.total ?? item.amount ?? 0);
            const remainingDue = Math.max(0, Math.round((total - paid - updatedCredit) * 100) / 100);
            return {
                ...item,
                appliedCredit: updatedCredit,
                creditApplied: updatedCredit,
                balanceDue: remainingDue,
                remainingDue,
                status: remainingDue <= 0.01 ? 'Paid' : 'Partially Paid',
            };
        }));
        const reduceCredit = (p) => (matchesParty(p)
            ? { ...p, availableCredit: Math.max(0, Math.round((Number(p.availableCredit || 0) - take) * 100) / 100) }
            : p);
        setParties((prev) => prev.map(reduceCredit));
        setCustomers((prev) => prev.map(reduceCredit));

        showToast(`Applied ${formatCurrency(take)} advance credit to ${inv.invoiceNumber}.`);
        return { invoiceId: inv.id, applied: take };
    };

    const addSalesReturn = (ret) => {
        const inv = invoices.find((i) => i.id === ret.invoiceId || i.invoiceNumber === ret.invoiceRef);
        if (inv) {
            if (inv.status === 'Cancelled') {
                showToast('Cannot create Sales Return against a cancelled invoice.');
                return null;
            }
            if (inv.status === 'Draft' || inv.finalized === false) {
                showToast('Cannot create Sales Return against a draft invoice. Please finalize the invoice first.');
                return null;
            }
        }

        // Find previously returned serials across all active returns for this invoice
        const previouslyReturnedSerials = salesReturns
            .filter((sr) => (sr.invoiceId === ret.invoiceId || sr.invoiceRef === ret.invoiceRef) && sr.status !== 'Cancelled')
            .flatMap((sr) => (sr.items || []).flatMap((it) => it.selectedSerials || []));

        const returnLines = (ret.items || ret.lineItems || []).map((line, idx) => {
            const invoicedQty = Number(line.invoicedQty ?? (inv?.items?.find((it) => (it.itemId && it.itemId === line.itemId) || (it.sku && it.sku === line.sku) || it.description === line.description)?.qty) ?? 1);
            
            // Calculate previously returned for this item on active returns
            const prevReturned = salesReturns
                .filter((sr) => (sr.invoiceId === ret.invoiceId || sr.invoiceRef === ret.invoiceRef) && sr.status !== 'Cancelled')
                .reduce((sum, sr) => {
                    const match = (sr.items || []).find((it) => (it.itemId && it.itemId === line.itemId) || (it.sku && it.sku === line.sku) || it.description === line.description);
                    return sum + Number(match?.qty || 0);
                }, 0);
            
            const returnableQty = Math.max(0, invoicedQty - prevReturned);
            const requestedQty = Math.max(0, Number(line.qty || 0));
            const qty = Math.min(requestedQty, returnableQty); // Over-return guard
            const condition = line.condition || ret.condition || 'Good';
            const rate = Number(line.rate || 0);
            const tax = Number(line.tax !== undefined ? line.tax : 18);
            const amount = Number(line.amount || Math.round(qty * rate * (1 + tax / 100) * 100) / 100);

            // Filter out serials that were already returned
            const validSerials = (line.selectedSerials || []).filter((s) => !previouslyReturnedSerials.includes(s));

            return {
                ...line,
                id: line.id || `sr-item-${Date.now()}-${idx}`,
                invoicedQty,
                previouslyReturnedQty: prevReturned,
                returnableQty,
                qty,
                condition,
                rate,
                tax,
                amount,
                selectedSerials: validSerials,
            };
        }).filter((l) => l.qty > 0);

        if (returnLines.length === 0) {
            showToast(`Cannot create return with 0 returnable quantity.`);
            return null;
        }

        const totalAmount = returnLines.reduce((sum, it) => sum + it.amount, 0);
        const defaultAddresses = resolvePartyAddresses(ret.customerId || inv?.customerId, ret.customer || inv?.customer);

        const newRet = {
            id: ret.id || `sr-${Date.now()}`,
            returnNumber: ret.returnNumber || `SR-2026-${String(salesReturns.length + 13).padStart(3, '0')}`,
            customerId: ret.customerId || inv?.customerId,
            customer: ret.customer || inv?.customer || '',
            billingAddress: createAddressSnapshot(ret.billingAddress) || defaultAddresses.billing,
            shippingAddress: createAddressSnapshot(ret.shippingAddress) || defaultAddresses.shipping,
            invoiceId: ret.invoiceId || inv?.id,
            invoiceRef: ret.invoiceRef || inv?.invoiceNumber || '',
            date: ret.date || getCurrentDateFormatted(),
            amount: totalAmount,
            reason: ret.reason || 'Customer Return',
            restocked: ret.restocked ?? true,
            status: ret.status || 'Approved',
            items: returnLines,
            lineItems: returnLines,
        };

        setSalesReturns((prev) => [newRet, ...prev]);

        // Process inventory according to condition
        returnLines.forEach((line) => {
            const targetSku = line.sku || line.itemSku;
            const item = items.find((i) => i.id === line.itemId || (targetSku && i.sku?.toLowerCase() === targetSku.toLowerCase()));
            
            if (line.condition === 'Good' && newRet.restocked) {
                // Return to available inventory
                recordMovement({
                    itemId: item?.id || line.itemId || `itm-${Date.now()}`,
                    itemSku: item?.sku || targetSku || 'GEN-SKU',
                    itemName: item?.name || line.name || line.description,
                    type: 'SALES_RETURN',
                    quantity: line.qty,
                    unitCost: item?.costPrice || line.rate || 0,
                    referenceType: 'SalesReturn',
                    referenceId: newRet.id,
                    referenceNumber: newRet.returnNumber,
                    serials: line.selectedSerials,
                    notes: `Restocked (${line.condition}) per ${newRet.returnNumber}: ${newRet.reason}`,
                });

                // Restore serials if Good & restocked
                if (line.selectedSerials && line.selectedSerials.length > 0 && item) {
                    addSerialNumbers(item.id, line.selectedSerials);
                }
            } else {
                // Damaged or Scrap: Record quarantine return without increasing sellable stock
                recordMovement({
                    itemId: item?.id || line.itemId || `itm-${Date.now()}`,
                    itemSku: item?.sku || targetSku || 'GEN-SKU',
                    itemName: item?.name || line.name || line.description,
                    type: line.condition === 'Scrap' ? 'SCRAP_RETURN' : 'DAMAGED_RETURN',
                    quantity: 0, // Sellable stock unchanged
                    unitCost: item?.costPrice || line.rate || 0,
                    referenceType: 'SalesReturn',
                    referenceId: newRet.id,
                    referenceNumber: newRet.returnNumber,
                    serials: line.selectedSerials,
                    notes: `Quarantined/Inspection return (${line.condition}, Qty: ${line.qty}) per ${newRet.returnNumber}`,
                });
            }
        });

        // Reduce customer receivable balance
        if (newRet.customer) {
            setCustomers((prev) => prev.map((c) => String(c.name ?? '').toLowerCase() === newRet.customer?.toLowerCase() || (newRet.customerId && c.id === newRet.customerId)
                ? { ...c, balance: Math.max(0, c.balance - totalAmount) }
                : c));
        }

        // Auto-create Journal Entry (Sales Returns & Allowances / AR)
        const newJe = {
            id: `je-${Date.now()}`,
            entryNumber: `JE-2026-${String(journalEntries.length + 86).padStart(3, '0')}`,
            date: newRet.date,
            description: `Sales Return / Credit Note - ${newRet.customer}`,
            reference: newRet.returnNumber,
            debitAccount: '4090 - Sales Returns & Allowances',
            creditAccount: '1210 - Accounts Receivable',
            amount: totalAmount,
            status: 'Posted',
        };
        setJournalEntries((prev) => [newJe, ...prev]);
        showToast(`Credit Note ${newRet.returnNumber} issued for ${formatCurrency(totalAmount)}.`);
        persistCreate('salesReturns', newRet, setSalesReturns);
        return newRet;
    };

    const cancelSalesReturn = (returnId, reason = 'Cancelled by user') => {
        const sr = salesReturns.find((r) => r.id === returnId);
        if (!sr) return { success: false, message: 'Return not found.' };
        if (sr.status === 'Cancelled') return { success: true, message: 'Already cancelled.' };
        persistAction('salesReturns', returnId, 'cancel', { reason }, setSalesReturns, `Cancellation of ${sr.returnNumber}`);

        // 1. Reverse inventory movements for Good/restocked items
        (sr.items || []).forEach((line) => {
            if (line.condition === 'Good' && sr.restocked) {
                const targetSku = line.sku || line.itemSku;
                const item = items.find((i) => i.id === line.itemId || (targetSku && i.sku?.toLowerCase() === targetSku.toLowerCase()));
                recordMovement({
                    itemId: item?.id || line.itemId || `itm-${Date.now()}`,
                    itemSku: item?.sku || targetSku || 'GEN-SKU',
                    itemName: item?.name || line.name || line.description,
                    type: 'RETURN_CANCELLATION',
                    quantity: -line.qty,
                    unitCost: item?.costPrice || line.rate || 0,
                    referenceType: 'SalesReturnCancellation',
                    referenceId: sr.id,
                    referenceNumber: sr.returnNumber,
                    notes: `Reversal of restock on Sales Return ${sr.returnNumber} cancellation`,
                });

                if (line.selectedSerials && line.selectedSerials.length > 0 && item) {
                    removeSerialNumbers(item.id, line.selectedSerials);
                }
            }
        });

        // 2. Reverse customer receivable balance adjustment
        if (sr.customer) {
            setCustomers((prev) => prev.map((c) => String(c.name ?? '').toLowerCase() === String(sr.customer ?? '').toLowerCase() || (sr.customerId && c.id === sr.customerId)
                ? { ...c, balance: c.balance + sr.amount }
                : c));
        }

        // 3. Reversal Journal Entry
        const jeReversal = {
            id: `je-${Date.now()}`,
            entryNumber: `JE-2026-${String(journalEntries.length + 87).padStart(3, '0')}`,
            date: getCurrentDateFormatted(),
            description: `Sales Return Cancellation Reversal - ${sr.returnNumber} (${sr.customer})`,
            reference: `REV-${sr.returnNumber}`,
            debitAccount: '1210 - Accounts Receivable',
            creditAccount: '4090 - Sales Returns & Allowances',
            amount: sr.amount,
            status: 'Posted',
        };
        setJournalEntries((prev) => [jeReversal, ...prev]);

        // 4. Mark status as Cancelled
        setSalesReturns((prev) => prev.map((r) => r.id === returnId ? { ...r, status: 'Cancelled' } : r));
        showToast(`Sales Return ${sr.returnNumber} cancelled.`);
        return { success: true, message: `Sales Return ${sr.returnNumber} cancelled.` };
    };
    const addPurchaseOrder = (po, { onServer: onPoServer } = {}) => {
        const poLines = po.items || po.lineItems || [];
        const poAmt = po.amount ||
            (poLines.length > 0 ? poLines.reduce((acc, it) => acc + (it.amount || it.qty * it.rate), 0) : 0) || 0;
        const defaultAddresses = resolveVendorPartyAddresses(po.vendorId, po.vendor);
        const newPo = {
            id: po.id || `po-${Date.now()}`,
            poNumber: po.poNumber ||
                `PO-2026-${String(purchaseOrders.length + 201).padStart(4, '0')}`,
            vendorId: po.vendorId,
            vendor: po.vendor || '',
            billingAddress: createAddressSnapshot(po.billingAddress) || defaultAddresses.billing,
            shippingAddress: createAddressSnapshot(po.shippingAddress) || defaultAddresses.shipping,
            date: formatDateDDMMYYYY(po.date || 'Today'),
            expectedDate: po.expectedDate || addDaysISO(getCurrentISODate(), 10),
            amount: poAmt,
            total: poAmt,
            status: po.status || 'Draft',
            items: poLines,
            lineItems: poLines,
            notes: po.notes || '',
            // V2 phase 5: inventory vs expense / non-inventory PO.
            poType: po.poType || undefined,
            purchaseSubType: po.purchaseSubType || undefined,
            expenseCategoryId: po.expenseCategoryId || undefined,
        };
        setPurchaseOrders((prev) => [newPo, ...prev]);
        // The server numbers the PO; the local placeholder number is never the
        // one it gets, so name it only once the server has answered.
        if (isBackendEnabled()) {
            showToast('Saving purchase order…');
            persistCreate('purchaseOrders', newPo, setPurchaseOrders, {
                onServer: (serverPo) => {
                    showToast(`Purchase Order ${serverPo?.poNumber || ''} saved.`.replace('  ', ' '));
                    onPoServer?.(serverPo);
                },
            });
        } else {
            showToast(`Purchase Order ${newPo.poNumber} saved.`);
            onPoServer?.(newPo);
        }
        return newPo;
    };
    const updatePurchaseOrderStatus = (id, status) => {
        const po = purchaseOrders.find((p) => p.id === id);
        if (!po) return;
        if (po.status === 'Cancelled' && status !== 'Cancelled') {
            showToast('Cannot modify a cancelled Purchase Order.');
            return;
        }

        // PO issuance communicates procurement commitments to the vendor;
        // physical inventory replenishment occurs on dock verification via Goods Receipt (GRN) or bill receipt.
        setPurchaseOrders((prev) => prev.map((p) => (p.id === id ? { ...p, status } : p)));
        persistUpdate('purchaseOrders', id, { status }, setPurchaseOrders);
        showToast(status === 'Issued' ? `PO ${po.poNumber} issued to vendor successfully.` : `PO updated to ${status}.`);
    };
    const updatePurchaseOrder = (id, updates) => {
        const po = purchaseOrders.find((p) => p.id === id);
        if (!po) return null;
        if (po.status === 'Cancelled') {
            showToast('Cannot modify a cancelled Purchase Order.');
            return null;
        }
        const poLines = updates.items || updates.lineItems || po.items || [];
        const poAmt = updates.amount || updates.total ||
            (poLines.length > 0 ? poLines.reduce((acc, it) => acc + (it.amount || it.qty * it.rate), 0) : 0) || po.amount;
        const updated = {
            ...po,
            ...updates,
            amount: poAmt,
            total: poAmt,
            items: poLines,
            lineItems: poLines,
        };
        setPurchaseOrders((prev) => prev.map((p) => (p.id === id ? updated : p)));
        persistUpdate('purchaseOrders', id, updates, setPurchaseOrders);
        showToast(`Purchase Order ${po.poNumber} updated successfully.`);
        return updated;
    };
    const getPoBilledStatus = (poId) => {
        const emptyStatus = { status: 'Draft', totalOrderedQty: 0, totalBilledQty: 0, totalRemainingQty: 0, lines: [], activeBills: [] };
        // A missing id must never match: `undefined === undefined` would tie
        // the PO to every bill (or every id-less PO) and show it as Billed.
        if (poId == null || poId === '') return emptyStatus;
        const po = typeof poId === 'object'
            ? poId
            : (purchaseOrders || []).find((p) => (p.id != null && p.id === poId) || (p.poNumber && p.poNumber === poId));
        if (!po) return emptyStatus;

        const poIdKey = po.id;
        const activeBills = (purchaseBills || []).filter((b) => b && b.status !== 'Cancelled' && (
            (poIdKey != null && (b.purchaseOrderId === poIdKey || b.purchaseOrder === poIdKey || b.purchase_order === poIdKey)) ||
            (po.poNumber && (b.poRef === po.poNumber || b.linkedPo === po.poNumber))
        ));
        const poLines = po.items || po.lineItems || [];

        let totalOrderedQty = 0;
        let totalBilledQty = 0;

        const lines = poLines.map((line) => {
            const orderedQty = Number(line.qty || 0);
            totalOrderedQty += orderedQty;
            const lineSku = line.sku || line.itemSku;
            const billedQty = activeBills.reduce((sum, bill) => {
                const bLines = bill.items || bill.lineItems || [];
                const lineMatches = bLines.filter((it) =>
                    (line.itemId && (it.itemId === line.itemId || it.item_id === line.itemId)) ||
                    (lineSku && (it.sku === lineSku || it.itemSku === lineSku)) ||
                    (it.name && line.name && it.name === line.name) ||
                    (it.description && line.description && it.description === line.description)
                );
                return sum + lineMatches.reduce((s, m) => s + Number(m.qty || 0), 0);
            }, 0);
            totalBilledQty += billedQty;
            const remainingQty = Math.max(0, orderedQty - billedQty);
            return {
                ...line,
                orderedQty,
                billedQty,
                remainingQty,
            };
        });

        const totalRemainingQty = Math.max(0, totalOrderedQty - totalBilledQty);
        let dynamicStatus = po.status || 'Issued';
        if (po.status === 'Cancelled') {
            dynamicStatus = 'Cancelled';
        } else if (po.status === 'Draft') {
            // A Draft PO has not been issued, so nothing can be billed against it.
            dynamicStatus = 'Draft';
        } else if (totalOrderedQty > 0 && totalBilledQty >= totalOrderedQty) {
            dynamicStatus = 'Billed';
        } else if (totalBilledQty > 0) {
            dynamicStatus = 'Partially Billed';
        }

        return {
            status: dynamicStatus,
            totalOrderedQty,
            totalBilledQty,
            totalRemainingQty,
            lines,
            activeBills,
        };
    };
    const cancelPurchaseOrder = (poId, reason = '') => {
        const po = purchaseOrders.find((p) => p.id === poId);
        if (!po) return { success: false, message: 'Purchase Order not found.' };
        if (po.status === 'Cancelled') return { success: true, message: 'Already cancelled.' };

        const activeBill = purchaseBills.find((b) => (b.purchaseOrderId === poId || b.purchaseOrder === poId || b.purchase_order === poId || (po.poNumber && (b.poRef === po.poNumber || b.linkedPo === po.poNumber))) && b.status !== 'Cancelled');
        if (activeBill) {
            showToast(`Cannot cancel PO: active Bill ${activeBill.billNumber} exists. Cancel the bill first.`);
            return { success: false, message: `Active bill ${activeBill.billNumber} exists.` };
        }

        // Issuing a PO never put goods in stock, so cancelling it takes none
        // out (a local "stock reversed" adjustment used to be recorded here).
        // The server's cancel action records the reason and the audit entry.
        setPurchaseOrders((prev) => prev.map((p) => p.id === poId ? { ...p, status: 'Cancelled' } : p));
        if (isBackendEnabled() && isServerId(poId)) {
            pushAction('purchaseOrders', poId, 'cancel', { reason: reason || '' })
                .then((serverRecord) => { if (serverRecord) reconcile(setPurchaseOrders, poId, serverRecord); })
                .catch((err) => {
                    console.warn('[ERP] could not cancel purchase order on server:', err);
                    showToast(`Purchase Order not cancelled — ${describeError(err)}`);
                    refreshFromBackend();
                });
        }
        showToast(`Purchase Order ${po.poNumber} cancelled.`);
        return { success: true, message: `Purchase Order ${po.poNumber} cancelled.` };
    };
    const deletePurchaseOrder = (id) => {
        const po = purchaseOrders.find((p) => p.id === id);
        if (!po) return;
        if (po.status !== 'Draft') {
            showToast(`Only Draft Purchase Orders can be deleted.`);
            return;
        }
        setPurchaseOrders((prev) => prev.filter((p) => p.id !== id));
        persistDelete('purchaseOrders', id);
        showToast(`Draft Purchase Order ${po.poNumber || ''} deleted.`);
    };
    const convertPurchaseOrderToBill = async (poId) => {
        const po = purchaseOrders.find((p) => p.id === poId);
        if (!po)
            return undefined;
        if (po.status === 'Cancelled') {
            showToast('Cannot convert a cancelled Purchase Order.');
            return undefined;
        }
        
        const poStatusInfo = getPoBilledStatus(po.id);
        if (poStatusInfo.totalRemainingQty <= 0 && poStatusInfo.totalOrderedQty > 0) {
            showToast(`Purchase Order ${po.poNumber} is already fully billed.`);
            return poStatusInfo.activeBills[0];
        }

        // Bill only remaining quantities, preserving item metadata and tax configuration
        const billLines = poStatusInfo.lines
            .filter((l) => l.remainingQty > 0)
            .map((l) => {
                const poLineObj = (po.items || po.lineItems || []).find((it) => (it.id && it.id === l.lineId) || (it.sku && it.sku === l.sku)) || {};
                const rate = Number(l.rate || poLineObj.rate || 0);
                const discount = Number(poLineObj.discount || 0);
                const tax = poLineObj.tax !== undefined ? Number(poLineObj.tax) : 18;
                const gross = l.remainingQty * rate;
                const afterDisc = gross * (1 - discount / 100);
                const lineTotal = Math.round(afterDisc * (1 + tax / 100) * 100) / 100;
                return {
                    ...poLineObj,
                    ...l,
                    qty: l.remainingQty,
                    rate,
                    discount,
                    tax,
                    amount: lineTotal > 0 ? lineTotal : Math.round(afterDisc * 100) / 100,
                };
            });

        const billAmt = billLines.reduce((sum, it) => sum + (it.amount || it.qty * (it.rate || 0)), 0) || (po.amount ?? 0);
        const defaultAddresses = resolveVendorPartyAddresses(po.vendorId, po.vendor);
        const newBill = {
            id: `pb-${Date.now()}`,
            billNumber: `PB-2026-${String(purchaseBills.length + 16).padStart(3, '0')}`,
            purchaseOrderId: po.id,
            purchaseOrder: po.id,
            purchase_order: po.id,
            poRef: po.poNumber,
            linkedPo: po.poNumber,
            vendorId: po.vendorId,
            vendor: po.vendor,
            billingAddress: createAddressSnapshot(po.billingAddress) || defaultAddresses.billing,
            shippingAddress: createAddressSnapshot(po.shippingAddress) || defaultAddresses.shipping,
            billDate: getCurrentDateFormatted(),
            date: getCurrentDateFormatted(),
            dueDate: addDaysISO(getCurrentISODate(), 30),
            amount: billAmt,
            total: billAmt,
            paidAmount: 0,
            amountPaid: 0,
            balanceDue: billAmt,
            status: 'Unpaid',
            // ── [PHASE-2B] PO→Bill conversion no longer auto-receives stock ──
            // Old code: goodsReceived: true, — stock increased automatically at bill time.
            // Goods are now received through the standalone Goods Receipt (GRN) page.
            goodsReceived: false,
            items: billLines,
            lineItems: billLines,
        };
        setPurchaseBills((prev) => [newBill, ...prev]);

        // Update PO status to Partially Billed or Billed
        const willBeFullyBilled = poStatusInfo.totalRemainingQty <= billLines.reduce((s, it) => s + it.qty, 0);
        const targetPoStatus = willBeFullyBilled ? 'Billed' : 'Partially Billed';
        setPurchaseOrders((prev) => prev.map((p) => p.id === poId ? { ...p, status: targetPoStatus } : p));

        // Increase vendor AP liability across vendors and parties (bills due decrease balance into negative)
        syncVendorBalance(po.vendorId, po.vendor, -billAmt);
        // Auto-create Journal Entry (Inventory Asset / Accounts Payable)
        const newJe = {
            id: `je-${Date.now()}`,
            entryNumber: `JE-2026-${String(journalEntries.length + 87).padStart(3, '0')}`,
            date: getCurrentDateFormatted(),
            description: `Purchase Bill Intake - ${po.vendor} (${po.poNumber})`,
            reference: newBill.billNumber,
            debitAccount: '1410 - Inventory Asset',
            creditAccount: '2010 - Accounts Payable',
            amount: billAmt,
            status: 'Posted',
        };
        setJournalEntries((prev) => [newJe, ...prev]);

        if (isServerId(po.id)) {
            persistVia(setPurchaseBills, newBill.id, `Bill from ${po.poNumber}`, async () => {
                // Send the due date shown on the bill; the server left bills
                // raised from a PO without one (never Overdue, always "current").
                const created = await pushConvert('purchaseOrders', po.id, 'convert-to-bill', 'purchaseBills', { dueDate: newBill.dueDate });
                if (created) {
                    setPurchaseOrders((prev) => prev.map((p) => p.id === poId ? { ...p, status: targetPoStatus } : p));
                    showToast(`Purchase Bill ${created.billNumber || ''} created from ${po.poNumber}`.replace('  ', ' '));
                    return created;
                }
                const saved = (await pushCreate('purchaseBills', newBill, setPurchaseBills)) || newBill;
                showToast(`Purchase Bill ${saved.billNumber || ''} created from ${po.poNumber}`.replace('  ', ' '));
                return saved;
            });
        } else {
            persistCreate('purchaseBills', newBill, setPurchaseBills);
        }

        if (newBill.goodsReceived === true && billLines.length > 0) {
            billLines.forEach((line) => {
                const targetSku = line.sku || line.itemSku;
                const item = items.find((i) => i.id === line.itemId || (targetSku && i.sku?.toLowerCase() === targetSku.toLowerCase()));
                if (item && item.trackingMode === 'Serial') {
                    const serials = line.selectedSerials || line.serialNumbers || (line.serialNumber ? [line.serialNumber] : []);
                    if (serials.length > 0) {
                        addSerialNumbers(item.id, serials);
                    }
                }
                recordMovement({
                    itemId: item?.id || line.itemId || `itm-${Date.now()}`,
                    itemSku: item?.sku || targetSku || 'GEN-SKU',
                    itemName: item?.name || line.name || line.description,
                    type: 'PURCHASE',
                    quantity: line.qty || 1,
                    unitCost: line.rate || item?.costPrice || 0,
                    referenceType: 'PurchaseBill',
                    referenceId: newBill.id,
                    referenceNumber: newBill.billNumber,
                    serials: line.selectedSerials || line.serialNumbers || (line.serialNumber ? [line.serialNumber] : []),
                    notes: `Goods received via ${newBill.billNumber}`,
                });
            });
        }
        showToast(isServerId(po.id) && isBackendEnabled()
            ? `Creating the bill from ${po.poNumber}…`
            : `Purchase Bill ${newBill.billNumber} created from ${po.poNumber}`);
        return newBill;
    };
    const addPurchaseBill = (bill) => {
        const billLines = bill.items || bill.lineItems || [];
        const billAmt = bill.total || bill.amount ||
            (billLines.length > 0 ? billLines.reduce((acc, it) => acc + (it.amount || it.qty * it.rate), 0) : 0) || 0;
        const defaultAddresses = resolveVendorPartyAddresses(bill.vendorId, bill.vendor);
        const newBill = {
            id: bill.id || `pb-${Date.now()}`,
            billNumber: bill.billNumber ||
                `PB-2026-${String(purchaseBills.length + 16).padStart(3, '0')}`,
            purchaseOrderId: bill.purchaseOrderId || bill.purchaseOrder || bill.purchase_order,
            purchaseOrder: bill.purchaseOrder || bill.purchaseOrderId || bill.purchase_order,
            purchase_order: bill.purchase_order || bill.purchaseOrderId || bill.purchaseOrder,
            poRef: bill.poRef || '',
            linkedPo: bill.linkedPo || bill.poRef || '',
            // The supplier's own invoice number from the bill form.
            vendorBillNumber: bill.vendorBillNumber || undefined,
            vendorId: bill.vendorId,
            vendor: bill.vendor || '',
            billingAddress: createAddressSnapshot(bill.billingAddress) || defaultAddresses.billing,
            shippingAddress: createAddressSnapshot(bill.shippingAddress) || defaultAddresses.shipping,
            billDate: bill.billDate || getCurrentDateFormatted(),
            date: bill.date || getCurrentDateFormatted(),
            dueDate: bill.dueDate || addDaysISO(getCurrentISODate(), 30),
            amount: billAmt,
            total: billAmt,
            paidAmount: bill.paidAmount || bill.amountPaid || 0,
            amountPaid: bill.amountPaid || bill.paidAmount || 0,
            balanceDue: Math.max(0, billAmt - (bill.paidAmount || bill.amountPaid || 0)),
            status: bill.status || 'Unpaid',
            // ── [PHASE-2B] New bills are NOT auto-received: stock moves only on GRN ──
            // Old code: goodsReceived: true, — every new bill immediately increased stock.
            // Post-GRN-split a bill can exist with goodsReceived=false and stock only
            //   changes when GoodsReceiptPage / receivePurchaseBillGoods marks it received.
            goodsReceived: bill.goodsReceived !== undefined ? !!bill.goodsReceived : false,
            items: billLines,
            lineItems: billLines,
            notes: bill.notes || '',
        };
        setPurchaseBills((prev) => [newBill, ...prev]);

        // If linked to a PO, update PO status in local state to Partially Billed or Billed.
        // Server derives PO billed coverage dynamically from linked bills (api.md §6.2),
        // so no direct PATCH on purchaseOrders is needed.
        if (newBill.purchaseOrderId || newBill.poRef || newBill.linkedPo) {
            const targetPo = purchaseOrders.find((p) => p.id === newBill.purchaseOrderId || p.id === newBill.purchaseOrder || p.id === newBill.purchase_order || p.poNumber === newBill.poRef || p.poNumber === newBill.linkedPo);
            if (targetPo && targetPo.status !== 'Cancelled') {
                const poStatusInfo = getPoBilledStatus(targetPo.id);
                const currentBilledQty = poStatusInfo.totalBilledQty + billLines.reduce((s, it) => s + Number(it.qty || 0), 0);
                const isFullyBilled = poStatusInfo.totalOrderedQty > 0 && currentBilledQty >= poStatusInfo.totalOrderedQty;
                const nextStatus = isFullyBilled ? 'Billed' : 'Partially Billed';
                setPurchaseOrders((prev) => prev.map((p) => p.id === targetPo.id ? { ...p, status: nextStatus } : p));
            }
        }

        // Bill is due: reduce vendor balance (shows in minus when bill is due)
        syncVendorBalance(newBill.vendorId, newBill.vendor, -billAmt);
        // Auto-create Journal Entry
        const newJe = {
            id: `je-${Date.now()}`,
            entryNumber: `JE-2026-${String(journalEntries.length + 87).padStart(3, '0')}`,
            date: newBill.billDate,
            description: `Vendor Bill Intake - ${newBill.vendor}`,
            reference: newBill.billNumber,
            debitAccount: '1410 - Inventory Asset',
            creditAccount: '2010 - Accounts Payable',
            amount: billAmt,
            status: 'Posted',
        };
        setJournalEntries((prev) => [newJe, ...prev]);
        // ── [PHASE-2B] Auto-stock on bill creation replaced by GRN-gated stock entry ──
        // Old code auto-recorded PURCHASE movements for every bill line here
        //   (noted below). Now movement happens ONLY when the bill was already
        //   received (goodsReceived === true — e.g. legacy / pre-received bills);
        //   otherwise stock enters via GoodsReceiptPage → receivePurchaseBillGoods.
        // if (billLines.length > 0) {
        //     billLines.forEach((line) => {
        //         const targetSku = line.sku || line.itemSku;
        //         const item = items.find((i) => i.id === line.itemId || (targetSku && i.sku?.toLowerCase() === targetSku.toLowerCase()));
        //         if (item && item.trackingMode === 'Serial') {
        //             const serials = line.selectedSerials || line.serialNumbers || (line.serialNumber ? [line.serialNumber] : []);
        //             if (serials.length > 0) {
        //                 addSerialNumbers(item.id, serials);
        //             }
        //         }
        //         recordMovement({
        //             itemId: item?.id || line.itemId || `itm-${Date.now()}`,
        //             itemSku: item?.sku || targetSku || 'GEN-SKU',
        //             itemName: item?.name || line.name || line.description,
        //             type: 'PURCHASE',
        //             quantity: line.qty || 1,
        //             unitCost: line.rate || item?.costPrice || 0,
        //             referenceType: 'PurchaseBill',
        //             referenceId: newBill.id,
        //             referenceNumber: newBill.billNumber,
        //             serials: line.selectedSerials || line.serialNumbers || (line.serialNumber ? [line.serialNumber] : []),
        //             notes: `Goods intake via ${newBill.billNumber}`,
        //         });
        //     });
        // }
        if (newBill.goodsReceived === true && billLines.length > 0) {
            billLines.forEach((line) => {
                const targetSku = line.sku || line.itemSku;
                const item = items.find((i) => i.id === line.itemId || (targetSku && i.sku?.toLowerCase() === targetSku.toLowerCase()));
                if (item && item.trackingMode === 'Serial') {
                    const serials = line.selectedSerials || line.serialNumbers || (line.serialNumber ? [line.serialNumber] : []);
                    if (serials.length > 0) {
                        addSerialNumbers(item.id, serials);
                    }
                }
                recordMovement({
                    itemId: item?.id || line.itemId || `itm-${Date.now()}`,
                    itemSku: item?.sku || targetSku || 'GEN-SKU',
                    itemName: item?.name || line.name || line.description,
                    type: 'PURCHASE',
                    quantity: line.qty || 1,
                    unitCost: line.rate || item?.costPrice || 0,
                    referenceType: 'PurchaseBill',
                    referenceId: newBill.id,
                    referenceNumber: newBill.billNumber,
                    serials: line.selectedSerials || line.serialNumbers || (line.serialNumber ? [line.serialNumber] : []),
                    notes: `Goods intake via ${newBill.billNumber}`,
                });
            });
        }
        if (isBackendEnabled()) {
            // Named once the server has numbered it (BILL-…), not by the local placeholder.
            showToast('Saving vendor bill…');
            persistCreate('purchaseBills', newBill, setPurchaseBills, {
                onServer: (serverBill) => showToast(`Vendor Bill ${serverBill?.billNumber || ''} recorded.`.replace('  ', ' ')),
            });
        } else {
            showToast(`Vendor Bill ${newBill.billNumber} recorded.`);
        }
        return newBill;
    };
    const cancelPurchaseBill = (billId, reason = '') => {
        const bill = purchaseBills.find((b) => b.id === billId);
        if (!bill) return { success: false, reason: 'not_found', message: 'Bill not found.' };
        if (bill.status === 'Cancelled') return { success: true, message: 'Already cancelled.' };

        const paid = Number(bill.paidAmount || bill.amountPaid || 0);
        if (paid > 0) {
            showToast(`Cannot cancel bill with recorded disbursements (${formatCurrency(paid)}). Please reverse payments first.`);
            return {
                success: false,
                reason: 'has_payments',
                message: `Cannot cancel bill with recorded disbursements (${formatCurrency(paid)}). Please reverse payments first.`,
            };
        }

        // Reverse inventory movements and deregister serials if goods were received
        if (bill.goodsReceived !== false && bill.items && bill.items.length > 0) {
            bill.items.forEach((line) => {
                const targetSku = line.sku || line.itemSku;
                const item = items.find((i) => i.id === line.itemId || (targetSku && i.sku?.toLowerCase() === targetSku.toLowerCase()));
                const revQty = Number(line.qty) || 1;
                if (item && item.trackingMode === 'Serial') {
                    const serials = line.selectedSerials || line.serialNumbers || (line.serialNumber ? [line.serialNumber] : []);
                    if (serials.length > 0) {
                        removeSerialNumbers(item.id, serials);
                    }
                }
                recordMovement({
                    itemId: item?.id || line.itemId || `itm-${Date.now()}`,
                    itemSku: item?.sku || targetSku || 'GEN-SKU',
                    itemName: item?.name || line.name || line.description,
                    type: 'PURCHASE_REVERSAL',
                    quantity: -revQty,
                    unitCost: line.rate || item?.costPrice || 0,
                    referenceType: 'PurchaseBillCancellation',
                    referenceId: bill.id,
                    referenceNumber: bill.billNumber,
                    serials: line.selectedSerials || line.serialNumbers || (line.serialNumber ? [line.serialNumber] : []),
                    notes: `Stock reversal on Purchase Bill ${bill.billNumber} cancellation`,
                });
            });
        }

        // Reversing due bill restores vendor balance
        syncVendorBalance(bill.vendorId, bill.vendor, (bill.total || bill.amount || 0));

        // Auto-create Journal Entry reversal
        const jeReversal = {
            id: `je-${Date.now()}`,
            entryNumber: `JE-2026-${String(journalEntries.length + 88).padStart(3, '0')}`,
            date: getCurrentDateFormatted(),
            description: `Purchase Bill Cancellation Reversal - ${bill.billNumber} (${bill.vendor})`,
            reference: `REV-${bill.billNumber}`,
            debitAccount: '2010 - Accounts Payable',
            creditAccount: '1410 - Inventory Asset',
            amount: bill.total || bill.amount || 0,
            status: 'Posted',
        };
        setJournalEntries((prev) => [jeReversal, ...prev]);

        // Re-evaluate linked PO status
        if (bill.purchaseOrderId || bill.poRef || bill.linkedPo) {
            const targetPo = purchaseOrders.find((po) => po.id === bill.purchaseOrderId || po.poNumber === bill.poRef || po.poNumber === bill.linkedPo);
            if (targetPo && targetPo.status !== 'Cancelled') {
                const remainingActiveBills = purchaseBills.filter((b) => b.id !== billId && (b.purchaseOrderId === targetPo.id || b.poRef === targetPo.poNumber || b.linkedPo === targetPo.poNumber) && b.status !== 'Cancelled');
                const poLines = targetPo.items || targetPo.lineItems || [];
                const totalOrdered = poLines.reduce((s, it) => s + Number(it.qty || 0), 0);
                const totalBilled = poLines.reduce((sum, line) => {
                    const lSku = line.sku || line.itemSku;
                    const bQty = remainingActiveBills.reduce((bsum, b) => {
                        const m = (b.items || []).find((it) => (line.itemId && it.itemId === line.itemId) || (lSku && (it.sku === lSku || it.itemSku === lSku)));
                        return bsum + Number(m?.qty || 0);
                    }, 0);
                    return sum + bQty;
                }, 0);

                let newPoStatus = 'Issued';
                if (totalOrdered > 0 && totalBilled >= totalOrdered) {
                    newPoStatus = 'Billed';
                } else if (totalBilled > 0) {
                    newPoStatus = 'Partially Billed';
                }
                setPurchaseOrders((prev) => prev.map((p) => p.id === targetPo.id ? { ...p, status: newPoStatus } : p));
            }
        }

        setPurchaseBills((prev) => prev.map((b) => b.id === billId ? { ...b, status: 'Cancelled' } : b));
        if (isBackendEnabled() && isServerId(billId)) {
            pushAction('purchaseBills', billId, 'cancel', { reason: reason || 'User cancelled bill' })
                .then(() => refreshFromBackend())
                .catch((err) => {
                    // The server refused (e.g. a debit note exists): undo the
                    // local cancellation instead of showing a bill that is not.
                    console.warn('[ERPContext] cancelPurchaseBill backend error:', err);
                    showToast(`Purchase Bill not cancelled — ${describeError(err)}`);
                    refreshFromBackend();
                });
        }
        showToast(`Purchase Bill ${bill.billNumber} cancelled.`);
        return { success: true, message: `Purchase Bill ${bill.billNumber} cancelled.` };
    };
    const receivePurchaseBillGoods = async (billId, receivedOverrides = null, qcStatus = 'Approved', locationId = null, receiptExtras = {}) => {
        const bill = purchaseBills.find((b) => b.id === billId);
        if (!bill)
            return null;
        if (bill.goodsReceived) {
            showToast('Goods have already been received for this bill.');
            return null;
        }
        if (bill.status === 'Cancelled') {
            showToast('Cannot receive goods for a cancelled bill.');
            return null;
        }
        const billLines = bill.items || bill.lineItems || [];
        if (billLines.length === 0) {
            showToast('This bill has no items to receive.');
            return null;
        }

        // ── [PHASE-2A] Weight-variation tracking (Sweven steel) ──
        const MATCH = (line, o) =>
            (o.lineId && o.lineId === (line.id || line.lineId)) ||
            (o.lineIndex !== undefined && Number(o.lineIndex) === billLines.indexOf(line)) ||
            (o.sku && String(o.sku).toLowerCase() === String(line.sku || line.itemSku || '').toLowerCase());
        const findOverride = (line) => Array.isArray(receivedOverrides) ? receivedOverrides.find((o) => MATCH(line, o)) : null;
        const weightMeta = {};
        let autoFlagPending = false;
        billLines.forEach((line, idx) => {
            const override = findOverride(line);
            const targetSku = line.sku || line.itemSku;
            const item = items.find((i) => i.id === line.itemId || (targetSku && i.sku?.toLowerCase() === targetSku.toLowerCase()));
            const isWeightItem = Boolean(line.isWeightItem) || Boolean(item?.isWeightItem);
            const tolerancePct = line.tolerancePct !== undefined ? Number(line.tolerancePct) : (item?.tolerancePct !== undefined ? Number(item.tolerancePct) : 2);
            const theoreticalWeight = Number(line.theoreticalWeight ?? item?.theoreticalWeight ?? 0) || 0;
            const orderedQty = Number(line.qty || line.orderedQty || 1);
            const receivedQty = override && Number(override.receivedQty) >= 0 ? Number(override.receivedQty) : orderedQty;
            let receivedWeight, variationPct = null;
            if (isWeightItem && theoreticalWeight > 0) {
                receivedWeight = override && Number(override.receivedWeight) > 0
                    ? Number(override.receivedWeight)
                    : (Number(line.receivedWeight) > 0 ? Number(line.receivedWeight) : theoreticalWeight * receivedQty);
                const expectedWeight = theoreticalWeight * orderedQty;
                variationPct = expectedWeight > 0 ? ((receivedWeight - expectedWeight) / expectedWeight) * 100 : 0;
                // Tolerance exceeded → auto QC Pending Approval (variances need manual approval)
                if (Math.abs(variationPct) > tolerancePct) autoFlagPending = true;
            }
            weightMeta[line.id || `line-${idx}`] = {
                isWeightItem,
                tolerancePct,
                theoreticalWeight,
                orderedQty,
                receivedQty,
                receivedWeight,
                variationPct,
            };
            if (item && item.trackingMode === 'Serial') {
                const serials = line.selectedSerials || line.serialNumbers || (line.serialNumber ? [line.serialNumber] : []);
                if (serials.length > 0) {
                    addSerialNumbers(item.id, serials);
                }
            }
            const targetLoc = (locationId && isServerId(locationId)) ? locationId : (item?.defaultLocationId || (locations[0]?.id || 'loc-1'));
            const targetLocName = locations.find(l => l.id === targetLoc)?.name || 'Central Warehouse';
            recordMovement({
                itemId: item?.id || line.itemId || `itm-${Date.now()}`,
                itemSku: item?.sku || targetSku || 'GEN-SKU',
                itemName: item?.name || line.name || line.description,
                type: 'PURCHASE',
                quantity: receivedQty,
                uom: line.uom || item?.uom || 'Nos',
                locationId: targetLoc,
                locationName: targetLocName,
                unitCost: line.rate || item?.costPrice || 0,
                // [PHASE-2A] capture weighed quantity for stock valuation on weight items
                weighedQty: isWeightItem && receivedWeight ? receivedWeight : undefined,
                referenceType: 'PurchaseBill',
                referenceId: bill.id,
                referenceNumber: bill.billNumber,
                sourceDocumentType: 'GoodsReceipt',
                sourceDocumentId: bill.id,
                serials: line.selectedSerials || line.serialNumbers || (line.serialNumber ? [line.serialNumber] : []),
                notes: isWeightItem && variationPct !== null
                    ? `Weighed receipt for ${bill.billNumber} (${receivedWeight} ${line.weightUnit || item?.weightUnit || 'kg'}, var ${variationPct.toFixed(2)}%)`
                    : `Manual goods receipt for bill ${bill.billNumber}`,
            });
        });
        const finalQcStatus = autoFlagPending ? 'Pending Approval' : qcStatus;
        const updatedLine = (line, idx) => {
            const override = findOverride(line);
            const receivedQty = override && Number(override.receivedQty) >= 0 ? Number(override.receivedQty) : Number(line.qty || 1);
            const meta = weightMeta[line.id || `line-${idx}`] || {};
            return {
                ...line,
                qty: receivedQty,
                receivedQty,
                isWeightItem: meta.isWeightItem ?? Boolean(line.isWeightItem),
                theoreticalWeight: meta.theoreticalWeight ?? line.theoreticalWeight,
                tolerancePct: meta.tolerancePct ?? line.tolerancePct,
                receivedWeight: meta.receivedWeight ?? line.receivedWeight,
                variationPct: meta.variationPct !== null && meta.variationPct !== undefined ? Number(meta.variationPct.toFixed(2)) : undefined,
            };
        };
        // ── [PHASE-2A] bill at received weight: recompute line amounts + bill total when
        //   the bill contains at least one weight item (steel billed by weighed kg).
        const hasWeightLine = billLines.some((l) => weightMeta[l.id || `line-${billLines.indexOf(l)}`]?.isWeightItem);
        const recomputedLines = billLines.map(updatedLine);
        let recomputedTotal = null;
        if (hasWeightLine) {
            const sumLines = recomputedLines.reduce((s, line) => {
                const qty = Number(line.qty || 0);
                const rate = Number(line.rate || 0);
                const disc = Number(line.discount || 0);
                const tax = Number(line.tax !== undefined ? line.tax : 18);
                const gross = qty * rate;
                const afterDisc = gross * (1 - disc / 100);
                const amount = Math.round(afterDisc * (1 + tax / 100) * 100) / 100;
                return s + amount;
            }, 0);
            const otherFees = (Number(bill.freight || bill.freightCharges) || 0) + (Number(bill.otherCharges) || 0);
            recomputedTotal = Math.round((sumLines + otherFees) * 100) / 100;
        }

        // Local optimistic state update
        setPurchaseBills((prev) => prev.map((b) => b.id === billId ? {
            ...b,
            goodsReceived: true,
            qcStatus: finalQcStatus, // [PHASE-2C] approved / pending / rejected captured on the receipt
            receivedDate: getCurrentISODate(),
            items: recomputedLines,
            lineItems: recomputedLines,
            // [PHASE-2A] bill revalued at the weighed quantity (kg) when weight lines exist
            ...(recomputedTotal !== null ? {
                total: recomputedTotal,
                amount: recomputedTotal,
                balanceDue: Math.max(0, recomputedTotal - (Number(b.paidAmount ?? b.amountPaid) || 0)),
            } : {}),
        } : b));

        // Push to server when backend is active
        if (isBackendEnabled() && isServerId(billId)) {
            try {
                const payloadLines = (receivedOverrides || billLines).map((o, idx) => ({
                    lineId: isServerId(o.id || o.lineId) ? (o.id || o.lineId) : undefined,
                    lineIndex: o.lineIndex !== undefined ? o.lineIndex : idx,
                    sku: o.sku || o.itemSku,
                    receivedQty: Number(o.receivedQty ?? o.qty ?? 0),
                    receivedWeight: o.receivedWeight ? Number(o.receivedWeight) : undefined,
                    // QC-rejected units entered on the GRN screen (were dropped).
                    rejectedQty: Number(o.rejectedQty) > 0 ? Number(o.rejectedQty) : undefined,
                    // V2 phase 5: what the vendor billed for this receipt (only when entered).
                    billedUom: o.billedUom || undefined,
                    billedQty: Number(o.billedQty) > 0 ? Number(o.billedQty) : undefined,
                    billedRate: o.billedRate !== undefined && o.billedRate !== '' ? Number(o.billedRate) : undefined,
                    billAmount: o.billAmount !== undefined && o.billAmount !== '' ? Number(o.billAmount) : undefined,
                    // Owner decision 3: whether that amount already includes GST.
                    billedAmountTaxMode: o.billedAmountTaxMode || undefined,
                }));
                const serverLocation = isServerId(locationId) ? locationId : undefined;
                const serverRecord = await pushAction('purchaseBills', billId, 'receive-goods', {
                    lines: payloadLines,
                    qcStatus: finalQcStatus,
                    locationId: serverLocation,
                    ...(Number(receiptExtras?.landedCharges) > 0 ? { landedCharges: Number(receiptExtras.landedCharges) } : {}),
                });
                if (serverRecord) {
                    reconcile(setPurchaseBills, billId, serverRecord);
                    refreshFromBackend();
                }
            } catch (err) {
                console.error('[ERP] receivePurchaseBillGoods server failed:', err);
                showToast(`Failed to record goods receipt on server: ${describeError(err)}`);
                throw err;
            }
        }

        showToast(
            autoFlagPending
                ? `Goods received with weight variance beyond tolerance — QC set to Pending Approval for ${bill.billNumber}.`
                : `Stock received and added to inventory from bill ${bill.billNumber}`
        );
        return { success: true };
    };
    const updatePurchaseBillStatus = (id, status) => {
        setPurchaseBills((prev) => prev.map((b) => (b.id === id ? { ...b, status } : b)));
        showToast(`Vendor bill marked as ${status}.`);
    };
    const addPaymentOut = (pay) => {
        const payAmt = Number(pay.amount) || 0;
        // ── [PHASE-2D] Payment classification: Advance (against PO, no bill yet) vs Final/Bill ──
        // Old code always treated the disbursement as a bill settlement. Sweven releases
        //   advances to suppliers (steel on credit) which later adjust against the bill.
        const paymentType = pay.paymentType || (pay.billId || pay.billNumber ? 'Final' : 'Advance');
        const isAdvance = paymentType === 'Advance';
        let targetBill = null;
        if (pay.billId || pay.billNumber) {
            targetBill = purchaseBills.find((b) => (pay.billId && b.id === pay.billId) || (pay.billNumber && b.billNumber === pay.billNumber));
            if (targetBill) {
                if (targetBill.status === 'Cancelled') {
                    showToast('Cannot record payment against a cancelled bill.');
                    return null;
                }
                if (targetBill.status === 'Paid' || (targetBill.balanceDue !== undefined && targetBill.balanceDue <= 0.01)) {
                    showToast('Bill is already fully settled.');
                    return null;
                }
                const remainingBal = targetBill.balanceDue !== undefined ? targetBill.balanceDue : Math.max(0, (targetBill.total || targetBill.amount || 0) - (targetBill.paidAmount || targetBill.amountPaid || 0));
                if (!isAdvance && payAmt > remainingBal + 0.01) {
                    showToast(`Disbursement amount (${formatCurrency(payAmt)}) exceeds remaining bill balance (${formatCurrency(remainingBal)}).`);
                    return null;
                }
            }
        }

        const targetPo = pay.poNumber && purchaseOrders.find((p) => p.poNumber === pay.poNumber || p.id === pay.poId) || (pay.poId && purchaseOrders.find((p) => p.id === pay.poId));

        const newPay = {
            id: pay.id || `pout-${Date.now()}`,
            voucherNumber: pay.voucherNumber ||
                `VOU-2026-${String(paymentOuts.length + 93).padStart(3, '0')}`,
            vendorId: pay.vendorId || targetBill?.vendorId,
            vendor: pay.vendor || targetBill?.vendor || '',
            billId: isAdvance ? undefined : (pay.billId || targetBill?.id),
            billNumber: isAdvance ? undefined : (pay.billNumber || targetBill?.billNumber || ''),
            // [PHASE-2D] link advances to the purchase order they fund
            poId: pay.poId || targetPo?.id,
            poNumber: pay.poNumber || targetPo?.poNumber,
            paymentType,
            advanceApplied: Boolean(pay.advanceApplied),
            date: pay.date || getCurrentDateFormatted(),
            mode: pay.mode || 'ACH',
            amount: payAmt,
            bankAccountId: pay.bankAccountId || (pay.mode !== 'Cash' ? (bankAccounts.find((a) => a.isDefault)?.id || bankAccounts[0]?.id) : undefined),
            reference: pay.reference || '',
            chequeNumber: pay.chequeNumber || undefined,
            chequeDate: pay.chequeDate || undefined,
            bankName: pay.bankName || undefined,
            bankDetails: pay.bankDetails || undefined,
            upiId: pay.upiId || undefined,
            // TDS spec Module 6: carried to the server only; it computes the TDS.
            tds: pay.tds && pay.tds.apply ? pay.tds : undefined,
            status: 'Paid',
        };
        setPaymentOuts((prev) => [newPay, ...prev]);
        // Update vendor bill payment tracking and dynamic status (skipped for pure advances)
        if (!isAdvance && (newPay.billNumber || newPay.billId)) {
            setPurchaseBills((prev) => prev.map((b) => {
                if (b.billNumber === newPay.billNumber || (newPay.billId && b.id === newPay.billId)) {
                    const currentPaid = Number(b.amountPaid ?? b.paidAmount ?? 0);
                    const updatedPaid = currentPaid + payAmt;
                    const totalBill = Number(b.total || b.amount || 0);
                    const isFull = updatedPaid >= (totalBill - 0.01);
                    const derivedStatus = updatedPaid <= 0 ? 'Unpaid' : isFull ? 'Paid' : 'Partially Paid';
                    return {
                        ...b,
                        paidAmount: updatedPaid,
                        amountPaid: updatedPaid,
                        balanceDue: Math.max(0, totalBill - updatedPaid),
                        status: derivedStatus,
                    };
                }
                return b;
            }));
        }
        // Update vendor balance:
        // Advances increase vendor asset balance (+payAmt).
        // Bill payments settle bill liability (+payAmt towards 0).
        // Advance applications against bills do not change net balance.
        if (!newPay.advanceApplied) {
            syncVendorBalance(newPay.vendorId, newPay.vendor, payAmt);
        }
        // Deduct from Operating Bank Account (advance-applied adjustments already drew cash earlier)
        if (!newPay.advanceApplied && newPay.mode !== 'Cash') {
            const targetAccId = newPay.bankAccountId;
            setBankAccounts((prev) => prev.map((acc, idx) => {
                const isTarget = targetAccId ? acc.id === targetAccId : idx === 0;
                return isTarget ? { ...acc, balance: Math.max(0, (acc.balance || 0) - payAmt) } : acc;
            }));
        }
        // Auto-create Journal Entry
        const newJe = {
            id: `je-${Date.now()}`,
            entryNumber: `JE-2026-${String(journalEntries.length + 88).padStart(3, '0')}`,
            date: newPay.date,
            description: isAdvance
                ? `Advance to Vendor ${newPay.vendor}${newPay.poNumber ? ` against ${newPay.poNumber}` : ''}`
                : newPay.advanceApplied
                    ? `Advance adjustment applied to bill ${newPay.billNumber} (${newPay.vendor})`
                    : `Disbursement to Vendor ${newPay.vendor}`,
            reference: newPay.voucherNumber || 'VOU-PAID',
            // [PHASE-2D] advance sits in a Vendor Advances asset account until a bill is adjusted
            debitAccount: isAdvance ? '1025 - Vendor Advances' : newPay.advanceApplied ? '2010 - Accounts Payable' : '2010 - Accounts Payable',
            creditAccount: isAdvance ? '1010 - Cash & Bank' : newPay.advanceApplied ? '1025 - Vendor Advances' : '1010 - Cash & Bank',
            amount: payAmt,
            status: 'Posted',
        };
        setJournalEntries((prev) => [newJe, ...prev]);
        if (isAdvance) {
            showToast(`Advance of ${formatCurrency(payAmt)} released to ${newPay.vendor}${newPay.poNumber ? ` for ${newPay.poNumber}` : ''}`);
        } else if (newPay.advanceApplied) {
            showToast(`Advance of ${formatCurrency(payAmt)} applied to bill ${newPay.billNumber}`);
        } else {
            showToast(`Disbursed ${formatCurrency(payAmt)} to ${newPay.vendor}`);
        }
        if (!pay.skipSync) {
            persistCreate('paymentOuts', newPay, setPaymentOuts, {
                onServer: (serverRecord) => {
                    const vendId = serverRecord?.vendorId || serverRecord?.partyId || newPay.vendorId || newPay.partyId;
                    if (vendId && isServerId(vendId)) {
                        api.get(`/masters/parties/${vendId}/`).then((pRes) => {
                            const pData = pRes?.data || pRes;
                            if (pData?.balance !== undefined) {
                                setParties((prev) => prev.map((p) => p.id === vendId ? { ...p, balance: Number(pData.balance) } : p));
                                setVendors((prev) => prev.map((v) => v.id === vendId ? { ...v, balance: Number(pData.balance) } : v));
                            }
                        }).catch(() => {});
                    }
                }
            });
        }
        return newPay;
    };
    // ── [PHASE-2D] Vendor / PO advance balance ──
    // Advance balance = sum of 'Advance' paymentOuts − advance-applied adjustments for a vendor.
    const getVendorAdvanceBalance = (vendorIdOrName, vendorName) => {
        const vId = vendorIdOrName;
        const vName = vendorName || (typeof vendorIdOrName === 'string' ? vendorIdOrName : '');

        const targetParty = parties.find((p) =>
            (vId && (p.id === vId || p.code === vId)) ||
            (vName && p.name?.toLowerCase() === String(vName).toLowerCase()) ||
            (vId && p.name?.toLowerCase() === String(vId).toLowerCase())
        );
        const targetVendor = vendors.find((v) =>
            (vId && (v.id === vId || v.code === vId)) ||
            (vName && v.name?.toLowerCase() === String(vName).toLowerCase()) ||
            (vId && v.name?.toLowerCase() === String(vId).toLowerCase())
        );

        // Party/Vendor availableCredit from backend
        const partyCredit = Number(targetParty?.availableCredit ?? targetVendor?.availableCredit ?? 0);

        const matchVendor = (p) => {
            if (!vId && !vName) return false;
            if (vId && (p.vendorId === vId || p.partyId === vId)) return true;
            if (vId && p.vendor?.toLowerCase() === String(vId).toLowerCase()) return true;
            if (vName && p.vendor?.toLowerCase() === String(vName).toLowerCase()) return true;
            if (targetParty && (p.vendorId === targetParty.id || p.vendor?.toLowerCase() === targetParty.name?.toLowerCase())) return true;
            return false;
        };

        // Owner decision 2: a cancelled payment is never an open advance, and a
        // payment's open part is the server's unallocated amount when it sent
        // one (it already nets allocations, so nothing is subtracted twice).
        // Only a local, never-synced advance falls back to its whole amount.
        const livePayments = paymentOuts.filter((p) => !isVoidPayment(p) && matchVendor(p));
        const netFromPayments = livePayments.reduce((s, p) => {
            if (p.mode === 'Advance Adjustment') return s;
            if (hasServerNumber(p.unallocatedAmount)) return s + Math.max(0, Number(p.unallocatedAmount));
            if (p.paymentType === 'Advance' && !p.advanceApplied) return s + (Number(p.amount) || 0);
            return s;
        }, 0);

        const openingAdvance = Math.max(0, Math.abs(Number(targetParty?.openingBalance || targetParty?.opening_balance || 0)));
        return Math.max(0, Math.max(partyCredit, netFromPayments + openingAdvance));
    };

    // Apply an existing advance against a vendor bill (no new cash flow).
    const applyVendorAdvanceToBill = async (billId, amount) => {
        const bill = purchaseBills.find((b) => b.id === billId);
        if (!bill) {
            showToast('Bill not found.');
            return null;
        }
        const advance = getVendorAdvanceBalance(bill.vendorId, bill.vendor);
        if (advance <= 0) {
            showToast(`No unapplied advance balance for ${bill.vendor}.`);
            return null;
        }
        const outstanding = getBillOutstanding(bill.id);
        const billDue = outstanding.balanceDue > 0 ? outstanding.balanceDue : Number(bill.total || bill.amount || 0);
        const applyAmt = Math.min(Number(amount) || advance, advance, billDue);
        if (applyAmt <= 0) {
            showToast('No outstanding balance on this bill to adjust.');
            return null;
        }

        // Adjust existing advance vouchers in paymentOuts state for this vendor
        // (Do NOT call addPaymentOut - an advance adjustment settles existing advance without creating duplicate vouchers)
        let remainingToApply = applyAmt;
        setPaymentOuts((prev) => prev.map((p) => {
            const matchesVendor = (bill.vendorId && (p.vendorId === bill.vendorId || p.partyId === bill.vendorId)) ||
                (bill.vendor && p.vendor?.toLowerCase() === bill.vendor?.toLowerCase());
            if (!matchesVendor || remainingToApply <= 0) return p;
            const unalloc = Number(p.unallocatedAmount !== undefined ? p.unallocatedAmount : (p.paymentType === 'Advance' ? p.amount : 0));
            if (unalloc <= 0) return p;
            const take = Math.min(unalloc, remainingToApply);
            remainingToApply -= take;
            const newAllocated = (Number(p.allocatedAmount) || 0) + take;
            const newUnallocated = Math.max(0, unalloc - take);
            return {
                ...p,
                allocatedAmount: newAllocated,
                unallocatedAmount: newUnallocated,
                billId: bill.id,
                billNumber: bill.billNumber,
                paymentType: newUnallocated > 0 ? 'Advance' : 'Final',
                advanceApplied: true,
            };
        }));

        // Deduct from purchase bill due immediately
        setPurchaseBills((prev) => prev.map((b) => {
            if (b.id === bill.id || b.billNumber === bill.billNumber) {
                const currentPaid = Number(b.amountPaid ?? b.paidAmount ?? 0);
                const updatedPaid = currentPaid + applyAmt;
                const totalBill = Number(b.total || b.amount || 0);
                const isFull = updatedPaid >= (totalBill - 0.01);
                const derivedStatus = isFull ? 'Paid' : 'Partially Paid';
                return {
                    ...b,
                    paidAmount: updatedPaid,
                    amountPaid: updatedPaid,
                    balanceDue: Math.max(0, totalBill - updatedPaid),
                    status: derivedStatus,
                };
            }
            return b;
        }));

        // Deduct from party & vendor availableCredit
        setParties((prev) => prev.map((p) => {
            const match = (bill.vendorId && p.id === bill.vendorId) || (bill.vendor && p.name?.toLowerCase() === bill.vendor.toLowerCase());
            return match ? { ...p, availableCredit: Math.max(0, (Number(p.availableCredit) || 0) - applyAmt) } : p;
        }));
        setVendors((prev) => prev.map((v) => {
            const match = (bill.vendorId && v.id === bill.vendorId) || (bill.vendor && v.name?.toLowerCase() === bill.vendor.toLowerCase());
            return match ? { ...v, availableCredit: Math.max(0, (Number(v.availableCredit) || 0) - applyAmt) } : v;
        }));

        // Auto-create Journal Entry for non-cash advance adjustment
        const newJe = {
            id: `je-${Date.now()}`,
            entryNumber: `JE-2026-${String(journalEntries.length + 88).padStart(3, '0')}`,
            date: getCurrentDateFormatted(),
            description: `Advance adjustment applied to bill ${bill.billNumber} (${bill.vendor})`,
            reference: `ADJ-${bill.billNumber}`,
            debitAccount: '2010 - Accounts Payable',
            creditAccount: '1025 - Vendor Advances',
            amount: applyAmt,
            status: 'Posted',
        };
        setJournalEntries((prev) => [newJe, ...prev]);

        showToast(`Advance of ${formatCurrency(applyAmt)} applied to bill ${bill.billNumber}`);

        // Persist to backend if enabled and server id
        if (isBackendEnabled() && isServerId(bill.id)) {
            try {
                const res = await api.post(`/purchase/bills/${bill.id}/apply-advance/`, {
                    amount: String(applyAmt),
                });
                const serverBill = res?.data || res;
                if (serverBill && serverBill.id) {
                    setPurchaseBills((prev) => prev.map((b) => b.id === bill.id ? {
                        ...b,
                        paidAmount: Number(serverBill.amountPaid ?? serverBill.amount_paid ?? (b.paidAmount + applyAmt)),
                        amountPaid: Number(serverBill.amountPaid ?? serverBill.amount_paid ?? (b.amountPaid + applyAmt)),
                        balanceDue: Number(serverBill.balanceDue ?? serverBill.balance_due ?? Math.max(0, b.balanceDue - applyAmt)),
                        status: serverBill.status || b.status,
                    } : b));
                }
                const vId = bill.vendorId;
                if (vId && isServerId(vId)) {
                    api.get(`/purchase/vendors/${vId}/advance-balance/`).then((advRes) => {
                        const newAdv = Number(advRes?.data?.advanceBalance ?? advRes?.advanceBalance ?? 0);
                        setParties((prev) => prev.map((p) => p.id === vId ? { ...p, availableCredit: newAdv } : p));
                        setVendors((prev) => prev.map((v) => v.id === vId ? { ...v, availableCredit: newAdv } : v));
                    }).catch(() => {});
                    api.get(`/masters/parties/${vId}/`).then((pRes) => {
                        const pData = pRes?.data || pRes;
                        if (pData?.balance !== undefined) {
                            setParties((prev) => prev.map((p) => p.id === vId ? { ...p, balance: Number(pData.balance) } : p));
                            setVendors((prev) => prev.map((v) => v.id === vId ? { ...v, balance: Number(pData.balance) } : v));
                        }
                    }).catch(() => {});
                }
                refreshFromBackend();
            } catch (err) {
                console.error('[ERP] error applying advance on backend:', err);
            }
        }

        return true;
    };
    // ── [PHASE-2C] QC review, approval & rework of received goods ──
    // qcStatus lives on the purchase bill receipt: 'Approved' (stock usable),
    //   'Pending Approval' (auto-flagged on weight variance / manual hold),
    //   'Rejected' (raise purchase return / debit note), 'Rework' (sent back, re-receive).
    const updateQCStatus = async (billId, newStatus, qcNote = '') => {
        const bill = purchaseBills.find((b) => b.id === billId);
        if (!bill) {
            showToast('Bill not found.');
            return null;
        }
        if (bill.status === 'Cancelled') {
            showToast('Cannot QC a cancelled bill.');
            return null;
        }
        setPurchaseBills((prev) => prev.map((b) => b.id === billId ? {
            ...b,
            qcStatus: newStatus,
            qcNote: qcNote || b.qcNote,
            qcUpdatedAt: getCurrentISODate(),
        } : b));
        const hintMap = {
            'Approved': 'approved for inventory',
            'Pending Approval': 'held for inspection',
            'Rejected': 'rejected - raise a purchase return / debit note',
            'Rework': 'sent back for rework - goods will be re-received',
        };
        showToast(`QC set to ${newStatus} — ${bill.billNumber} ${hintMap[newStatus] || ''}`);

        if (isBackendEnabled() && isServerId(billId)) {
            try {
                const serverRecord = await pushAction('purchaseBills', billId, 'qc', {
                    status: newStatus,
                    note: qcNote || bill.qcNote || '',
                });
                if (serverRecord) {
                    reconcile(setPurchaseBills, billId, serverRecord);
                    refreshFromBackend();
                }
            } catch (err) {
                console.error('[ERP] updateQCStatus server failed:', err);
                showToast(`Failed to update QC status on server: ${err.message || err}`);
            }
        }
        return { ...bill, qcStatus: newStatus };
    };
    // QC gate for outbound dispatch: blocks selling any item whose latest inbound
    //   stock is still pending / rejected / rework. Sweven never ships unchecked steel.
    const getItemQCBlock = (itemIdOrSku) => {
        if (!itemIdOrSku) return false;
        const target = String(itemIdOrSku).toLowerCase();
        const lineHas = (line) =>
            (line.itemId && String(line.itemId).toLowerCase() === target) ||
            (line.itemSku && String(line.itemSku).toLowerCase() === target) ||
            (line.sku && String(line.sku).toLowerCase() === target);
        return (purchaseBills || []).some((b) =>
            b.goodsReceived === true &&
            (b.qcStatus === 'Pending Approval' || b.qcStatus === 'Rejected' || b.qcStatus === 'Rework') &&
            (b.items || b.lineItems || []).some(lineHas)
        );
    };
    const addQualityStandard = (std) => {
        const newStd = {
            id: std.id || `qs-${Date.now()}`,
            name: std.name || 'New QC Standard',
            category: std.category || 'General',
            checks: Array.isArray(std.checks) ? std.checks : [],
            tolerancePct: std.tolerancePct !== undefined ? Number(std.tolerancePct) : 2,
            active: std.active !== false,
        };
        setQualityStandards((prev) => [newStd, ...prev]);
        showToast(`Quality standard "${newStd.name}" added.`);
        return newStd;
    };
    const updateQualityStandard = (id, updates) => {
        setQualityStandards((prev) => prev.map((s) => s.id === id ? { ...s, ...updates } : s));
        showToast('Quality standard updated.');
    };
    // ── [PHASE-2E] Chart of Accounts: derive balances from journal entries ──
    // Account balances are computed on-the-fly from posted journal entries (no separate ledger).
    // Assets (bank, AR, inventory, advances): Dr positive, Cr reduces. Liabilities/AP: Cr positive, Dr reduces.
    const getAccountBalances = () => {
        const balances = {};
        const posted = journalEntries.filter((e) => e.status === 'Posted');
        posted.forEach((e) => {
            const dr = e.debitAccount || 'Unmapped';
            const cr = e.creditAccount || 'Unmapped';
            balances[dr] = (balances[dr] || 0) + (Number(e.amount) || 0);
            balances[cr] = (balances[cr] || 0) - (Number(e.amount) || 0);
        });
        // Merge in live bank account balances so the COA reflects treasury
        (bankAccounts || []).forEach((a) => {
            const key = `1010 - Cash & Bank (${a.bankName || a.accountName || 'Operating'})`;
            balances[key] = Number(a.balance) || 0;
        });
        return balances;
    };
    // ── [PHASE-2E] Inter-bank transfer (no net AP/AR change, just treasury reshuffling) ──
    const addInterbankTransfer = async (transfer) => {
        const amt = Number(transfer.amount) || 0;
        if (amt <= 0) { showToast('Transfer amount must be > 0.'); return null; }
        const fromIdx = bankAccounts.findIndex((a) => a.id === transfer.fromAccountId);
        const toIdx = bankAccounts.findIndex((a) => a.id === transfer.toAccountId);
        if (fromIdx < 0 || toIdx < 0) { showToast('Select valid source and destination accounts.'); return null; }
        if (fromIdx === toIdx) { showToast('Source and destination accounts must differ.'); return null; }
        if (bankAccounts[fromIdx].balance < amt + 0.01) {
            showToast(`Insufficient balance in ${bankAccounts[fromIdx].bankName}.`);
            return null;
        }
        setBankAccounts((prev) => prev.map((a, idx) => {
            if (idx === fromIdx) return { ...a, balance: Math.round((a.balance - amt) * 100) / 100 };
            if (idx === toIdx) return { ...a, balance: Math.round((a.balance + amt) * 100) / 100 };
            return a;
        }));
        const trNum = transfer.transferNumber || `TR-2026-${String((undefined?.length || 0) + 30 + transfers.length).padStart(3, '0')}`;
        const newTr = {
            id: `tr-${Date.now()}`,
            transferNumber: trNum,
            date: transfer.date || getCurrentDateFormatted(),
            fromAccount: bankAccounts[fromIdx]?.bankName || 'Operating',
            toAccount: bankAccounts[toIdx]?.bankName || 'Savings',
            fromAccountId: transfer.fromAccountId,
            toAccountId: transfer.toAccountId,
            amount: amt,
            reference: transfer.reference || '',
            status: 'Completed',
        };
        setTransfers((prev) => [newTr, ...prev]);
        setJournalEntries((prev) => [{
            id: `je-${Date.now()}`,
            entryNumber: `JE-2026-${String(prev.length + 90).padStart(3, '0')}`,
            date: newTr.date,
            description: `Inter-bank transfer ${bankAccounts[fromIdx]?.bankName} → ${bankAccounts[toIdx]?.bankName}`,
            reference: trNum,
            debitAccount: `1010 - Cash & Bank (${bankAccounts[toIdx]?.bankName || 'Target'})`,
            creditAccount: `1010 - Cash & Bank (${bankAccounts[fromIdx]?.bankName || 'Source'})`,
            amount: amt,
            status: 'Posted',
        }, ...prev]);

        try {
            await api.post('/accounts/transfers/', {
                fromAccountId: transfer.fromAccountId,
                toAccountId: transfer.toAccountId,
                amount: amt,
                date: toISODate(transfer.date || newTr.date) || getCurrentISODate(),
                reference: transfer.reference || trNum,
                notes: transfer.notes || `Inter-bank transfer ${bankAccounts[fromIdx]?.bankName} → ${bankAccounts[toIdx]?.bankName}`,
            });
        } catch (err) {
            console.warn('[ERP] Could not persist interbank transfer to server:', err);
        }

        showToast(`Inter-bank transfer ${trNum}: ${formatCurrency(amt)} moved from ${bankAccounts[fromIdx]?.bankName} to ${bankAccounts[toIdx]?.bankName}.`);
        return newTr;
    };
    // ── [PHASE-2E] Budgets master: planned amounts by account/category ──
    const addBudget = (b) => {
        const newB = { id: b.id || `bud-${Date.now()}`, name: b.name || 'New Budget', category: b.category || 'General', annualAmount: Number(b.annualAmount || b.amount) || 0, amount: Number(b.amount || b.annualAmount) || 0, account: b.account || '5xxx - Expense', active: b.active !== false };
        setBudgets((prev) => [newB, ...prev]);
        persistCreate('budgets', newB, setBudgets);
        showToast(`Budget "${newB.name}" created.`);
        return newB;
    };
    const updateBudget = (id, updates) => {
        setBudgets((prev) => prev.map((b) => b.id === id ? { ...b, ...updates } : b));
    };
    const addPurchaseReturn = (ret) => {
        const bill = purchaseBills.find((b) => b.id === ret.billId || b.billNumber === ret.billRef);
        if (bill && bill.status === 'Cancelled') {
            showToast('Cannot create Purchase Return against a cancelled bill.');
            return null;
        }

        // Calculate line items with validation against previous returns
        const prevReturns = purchaseReturns.filter((pr) => (pr.billId === ret.billId || pr.billRef === ret.billRef) && pr.status !== 'Cancelled');
        
        let returnLines = [];
        if (ret.items && ret.items.length > 0) {
            returnLines = ret.items.map((line, idx) => {
                const billedQty = Number(line.billedQty ?? (bill?.items?.find((it) => (it.itemId && it.itemId === line.itemId) || (it.sku && it.sku === line.sku))?.qty) ?? line.qty ?? 1);
                const prevReturned = prevReturns.reduce((sum, pr) => {
                    const match = (pr.items || []).find((it) => (it.itemId && it.itemId === line.itemId) || (it.sku && it.sku === line.sku));
                    return sum + Number(match?.qty || 0);
                }, 0);
                const returnableQty = Math.max(0, billedQty - prevReturned);
                const requestedQty = Math.max(0, Number(line.qty || 0));
                const qty = Math.min(requestedQty, returnableQty);
                const condition = line.condition || ret.condition || 'Good';
                const rate = Number(line.rate || 0);
                const amount = Number(line.amount || Math.round(qty * rate * 100) / 100);

                return {
                    ...line,
                    id: line.id || `prt-item-${Date.now()}-${idx}`,
                    billedQty,
                    previouslyReturnedQty: prevReturned,
                    returnableQty,
                    qty,
                    condition,
                    rate,
                    amount,
                };
            }).filter((l) => l.qty > 0);
        }

        const calculatedTotal = returnLines.reduce((sum, it) => sum + it.amount, 0);
        const retAmt = calculatedTotal > 0 ? calculatedTotal : (ret.amount ?? 0);
        const defaultAddresses = resolveVendorPartyAddresses(ret.vendorId || bill?.vendorId, ret.vendor || bill?.vendor);

        const newDebit = {
            id: ret.id || `prt-${Date.now()}`,
            debitNoteNumber: ret.debitNoteNumber ||
                `DN-2026-${String(purchaseReturns.length + 10).padStart(3, '0')}`,
            vendorId: ret.vendorId || bill?.vendorId,
            vendor: ret.vendor || bill?.vendor || '',
            billingAddress: createAddressSnapshot(ret.billingAddress) || defaultAddresses.billing,
            shippingAddress: createAddressSnapshot(ret.shippingAddress) || defaultAddresses.shipping,
            billId: ret.billId || bill?.id,
            billRef: ret.billRef || bill?.billNumber || '',
            date: ret.date || getCurrentDateFormatted(),
            amount: retAmt,
            reason: ret.reason || 'Damaged goods on intake inspection',
            status: ret.status || 'Pending Credit',
            items: returnLines.length > 0 ? returnLines : (ret.items || []),
        };
        setPurchaseReturns((prev) => [newDebit, ...prev]);

        // Record movements: Good condition removes sellable inventory; Damaged/Scrap recorded without affecting sellable
        if (newDebit.items && newDebit.items.length > 0) {
            newDebit.items.forEach((line) => {
                const targetSku = line.sku || line.itemSku;
                const item = items.find((i) => i.id === line.itemId || (targetSku && i.sku?.toLowerCase() === targetSku.toLowerCase()));
                const isGood = line.condition === 'Good';
                if (isGood && item && item.trackingMode === 'Serial') {
                    const serials = line.selectedSerials || line.serialNumbers || (line.serialNumber ? [line.serialNumber] : []);
                    if (serials.length > 0) {
                        removeSerialNumbers(item.id, serials);
                    }
                }
                recordMovement({
                    itemId: item?.id || line.itemId || `itm-${Date.now()}`,
                    itemSku: item?.sku || targetSku || 'GEN-SKU',
                    itemName: item?.name || line.name || line.description,
                    type: isGood ? 'PURCHASE_RETURN' : (line.condition === 'Scrap' ? 'SCRAP_RETURN' : 'DAMAGED_RETURN'),
                    quantity: isGood ? -(line.qty || 1) : 0,
                    // [PHASE-2A] weight-item returns reduce stock by the actual weighed kg returned
                    weighedQty: (isGood && item?.isWeightItem && Number(line.returnedWeight) > 0) ? -Number(line.returnedWeight) : undefined,
                    unitCost: item?.costPrice || line.rate || 0,
                    referenceType: 'PurchaseReturn',
                    referenceId: newDebit.id,
                    referenceNumber: newDebit.debitNoteNumber,
                    serials: line.selectedSerials || line.serialNumbers || (line.serialNumber ? [line.serialNumber] : []),
                    notes: `Returned to ${newDebit.vendor} (${line.condition || 'Good'}): ${newDebit.reason}` + (item?.isWeightItem && Number(line.returnedWeight) > 0 ? ` (${line.returnedWeight} kg weighed)` : ''),
                });
            });
        }
        else if (newDebit.itemSku || newDebit.itemId) {
            const targetItem = items.find((i) => (newDebit.itemId && i.id === newDebit.itemId) || (newDebit.itemSku && i.sku?.toLowerCase() === String(newDebit.itemSku ?? '').toLowerCase()));
            if (targetItem) {
                recordMovement({
                    itemId: targetItem.id,
                    itemSku: targetItem.sku,
                    itemName: targetItem.name,
                    type: 'PURCHASE_RETURN',
                    quantity: -(newDebit.qty || 1),
                    unitCost: targetItem.costPrice,
                    referenceType: 'PurchaseReturn',
                    referenceId: newDebit.id,
                    referenceNumber: newDebit.debitNoteNumber,
                    notes: `Returned to ${newDebit.vendor}: ${newDebit.reason}`,
                });
            }
        }
        // Reduce vendor liability / increase advance asset across vendors and parties
        syncVendorBalance(newDebit.vendorId, newDebit.vendor, retAmt);
        // Auto-create Journal Entry
        const newJe = {
            id: `je-${Date.now()}`,
            entryNumber: `JE-2026-${String(journalEntries.length + 89).padStart(3, '0')}`,
            date: newDebit.date,
            description: `Purchase Return / Debit Note - ${newDebit.vendor}`,
            reference: newDebit.debitNoteNumber,
            debitAccount: '2010 - Accounts Payable',
            creditAccount: '1410 - Inventory Asset',
            amount: retAmt,
            status: 'Posted',
        };
        setJournalEntries((prev) => [newJe, ...prev]);
        showToast(`Debit Note ${newDebit.debitNoteNumber} issued.`);
        persistCreate('purchaseReturns', newDebit, setPurchaseReturns);
        return newDebit;
    };
    const cancelPurchaseReturn = (returnId, reason) => {
        const pr = purchaseReturns.find((r) => r.id === returnId);
        if (!pr) return { success: false, message: 'Return not found.' };
        if (pr.status === 'Cancelled') return { success: true, message: 'Already cancelled.' };
        const cancelReason = String(reason || '').trim();
        if (!cancelReason) return { success: false, message: 'A reason is required to cancel this debit note.' };

        // 1. Reverse inventory movements for Good condition items (restore stock & serials)
        (pr.items || []).forEach((line) => {
            if (line.condition === 'Good') {
                const targetSku = line.sku || line.itemSku;
                const item = items.find((i) => i.id === line.itemId || (targetSku && i.sku?.toLowerCase() === targetSku.toLowerCase()));
                if (item && item.trackingMode === 'Serial') {
                    const serials = line.selectedSerials || line.serialNumbers || (line.serialNumber ? [line.serialNumber] : []);
                    if (serials.length > 0) {
                        addSerialNumbers(item.id, serials);
                    }
                }
                recordMovement({
                    itemId: item?.id || line.itemId || `itm-${Date.now()}`,
                    itemSku: item?.sku || targetSku || 'GEN-SKU',
                    itemName: item?.name || line.name || line.description,
                    type: 'PURCHASE_REVERSAL',
                    quantity: Number(line.qty) || 1,
                    unitCost: item?.costPrice || line.rate || 0,
                    referenceType: 'PurchaseReturnCancellation',
                    referenceId: pr.id,
                    referenceNumber: pr.debitNoteNumber,
                    serials: line.selectedSerials || line.serialNumbers || (line.serialNumber ? [line.serialNumber] : []),
                    notes: `Reversal of return on Debit Note ${pr.debitNoteNumber} cancellation`,
                });
            }
        });

        // 2. Reverse vendor balance credit across vendors and parties
        syncVendorBalance(pr.vendorId, pr.vendor, -pr.amount);

        // 3. Reversal Journal Entry
        const jeReversal = {
            id: `je-${Date.now()}`,
            entryNumber: `JE-2026-${String(journalEntries.length + 90).padStart(3, '0')}`,
            date: getCurrentDateFormatted(),
            description: `Purchase Return Cancellation Reversal - ${pr.debitNoteNumber} (${pr.vendor})`,
            reference: `REV-${pr.debitNoteNumber}`,
            debitAccount: '1410 - Inventory Asset',
            creditAccount: '2010 - Accounts Payable',
            amount: pr.amount,
            status: 'Posted',
        };
        setJournalEntries((prev) => [jeReversal, ...prev]);

        // 4. Mark status as Cancelled
        setPurchaseReturns((prev) => prev.map((r) => r.id === returnId ? { ...r, status: 'Cancelled' } : r));
        if (isBackendEnabled() && isServerId(returnId)) {
            const previousStatus = pr.status;
            pushAction('purchaseReturns', returnId, 'cancel', { reason: cancelReason }).catch((err) => {
                console.warn('[ERPContext] cancelPurchaseReturn backend error:', err);
                setPurchaseReturns((prev) => prev.map((r) => r.id === returnId ? { ...r, status: previousStatus } : r));
                showToast(`Could not cancel Debit Note ${pr.debitNoteNumber}: ${err?.message || 'server error'}`);
            });
        }
        showToast(`Debit Note ${pr.debitNoteNumber} cancelled.`);
        return { success: true, message: `Debit Note ${pr.debitNoteNumber} cancelled.` };
    };
    const updatePurchaseReturnStatus = (id, status) => {
        setPurchaseReturns((prev) => prev.map((r) => (r.id === id ? { ...r, status } : r)));
        persistUpdate('purchaseReturns', id, { status }, setPurchaseReturns);
        showToast(status === 'Settled' ? 'Supplier credit acknowledged / marked as Settled.' : `Debit Note status updated to ${status}.`);
    };
    const addExpense = (exp) => {
        const newExp = {
            id: exp.id || `exp-${Date.now()}`,
            expenseNumber: exp.expenseNumber ||
                `EXP-2026-${String(expenses.length + 119).padStart(3, '0')}`,
            category: exp.category || 'Logistics',
            date: exp.date || getCurrentDateFormatted(),
            payee: exp.payee || '',
            amount: exp.amount ?? 0,
            paidVia: exp.paidVia || 'Corporate Card',
            taxDeductible: exp.taxDeductible ?? true,
        };
        setExpenses((prev) => [newExp, ...prev]);
        // Deduct from Operating Bank Account
        setBankAccounts((prev) => prev.map((acc, idx) => idx === 0
            ? { ...acc, balance: Math.max(0, acc.balance - (newExp.amount || 0)) }
            : acc));
        // Auto-create Journal Entry
        const newJe = {
            id: `je-${Date.now()}`,
            entryNumber: `JE-2026-${String(journalEntries.length + 90).padStart(3, '0')}`,
            date: newExp.date,
            description: `Expense: ${newExp.category} - ${newExp.payee}`,
            reference: newExp.expenseNumber,
            debitAccount: '5020 - Logistics & Operating Expense',
            creditAccount: '1010 - Cash & Bank',
            amount: newExp.amount,
            status: 'Posted',
        };
        setJournalEntries((prev) => [newJe, ...prev]);
        showToast(`Expense voucher ${newExp.expenseNumber} recorded.`);
        persistCreate('expenses', newExp, setExpenses);
        return newExp;
    };
    const addLocation = (loc) => {
        const newLoc = {
            id: loc.id || `loc-${Date.now()}`,
            code: loc.code || `LOC-${String(locations.length + 1).padStart(2, '0')}`,
            name: loc.name || 'New Facility Zone',
            type: loc.type || 'Warehouse',
            capacityPct: loc.capacityPct ?? 15,
            totalSkus: 0,
            manager: loc.manager || '',
            // Owner decision 4: optional branch GST registration.
            gstin: loc.gstin || undefined,
            state: loc.state || undefined,
        };
        setLocations((prev) => [...prev, newLoc]);
        showToast(`Location ${newLoc.name} established.`);
        persistCreate('locations', newLoc, setLocations);
        return newLoc;
    };
    const updateLocation = (id, updates) => {
        setLocations((prev) => prev.map((loc) => (loc.id === id ? { ...loc, ...updates } : loc)));
        showToast('Location updated successfully.');
        persistUpdate('locations', id, updates, setLocations);
    };
    const deleteLocation = (id) => {
        setLocations((prev) => prev.filter((loc) => loc.id !== id));
        showToast('Location removed.');
        persistDelete('locations', id, setLocations);
    };
    const addTransfer = (tr) => {
        const newTr = {
            id: tr.id || `tr-${Date.now()}`,
            transferNumber: tr.transferNumber || `TR-${Math.floor(9900 + Math.random() * 90)}`,
            sourceLocationId: tr.sourceLocationId,
            sourceLocation: tr.sourceLocation || '',
            destLocationId: tr.destLocationId,
            destLocation: tr.destLocation || '',
            date: tr.date || getCurrentDateFormatted(),
            itemsCount: tr.itemsCount ?? 1,
            status: tr.status || 'In Transit',
            shippedBy: tr.shippedBy || '',
            items: tr.items || [],
        };
        setTransfers((prev) => [newTr, ...prev]);
        // Record TRANSFER_OUT and TRANSFER_IN movements
        if (newTr.items && newTr.items.length > 0) {
            newTr.items.forEach((line) => {
                const item = items.find((i) => i.id === line.itemId || i.sku?.toLowerCase() === line.itemSku?.toLowerCase());
                // Transfer Out
                recordMovement({
                    itemId: item?.id || line.itemId || `itm-${Date.now()}`,
                    itemSku: item?.sku || line.itemSku || 'GEN-SKU',
                    itemName: item?.name || line.description,
                    locationId: newTr.sourceLocationId || 'loc-1',
                    locationName: newTr.sourceLocation,
                    type: 'TRANSFER_OUT',
                    quantity: -line.qty,
                    unitCost: item?.costPrice || line.rate,
                    referenceType: 'StockTransfer',
                    referenceId: newTr.id,
                    referenceNumber: newTr.transferNumber,
                    notes: `Transfer OUT to ${newTr.destLocation}`,
                });
                // Transfer In
                recordMovement({
                    itemId: item?.id || line.itemId || `itm-${Date.now()}`,
                    itemSku: item?.sku || line.itemSku || 'GEN-SKU',
                    itemName: item?.name || line.description,
                    locationId: newTr.destLocationId || 'loc-2',
                    locationName: newTr.destLocation,
                    type: 'TRANSFER_IN',
                    quantity: line.qty,
                    unitCost: item?.costPrice || line.rate,
                    referenceType: 'StockTransfer',
                    referenceId: newTr.id,
                    referenceNumber: newTr.transferNumber,
                    notes: `Transfer IN from ${newTr.sourceLocation}`,
                });
            });
        }
        // The server numbers the transfer (TR-YYYY-NNNN); the local placeholder
        // is never the one it keeps, so name it only once the server answers.
        if (isBackendEnabled()) {
            showToast('Saving transfer manifest…');
            persistCreate('transfers', newTr, setTransfers, {
                onServer: (serverTr) => showToast(`Transfer manifest ${serverTr?.transferNumber || ''} created.`.replace('  ', ' ')),
            });
        } else {
            showToast(`Transfer manifest ${newTr.transferNumber} created.`);
        }
        return newTr;
    };
    const updateTransferStatus = async (id, status) => {
        setTransfers((prev) => prev.map((t) => (t.id === id ? { ...t, status } : t)));
        if (isBackendEnabled() && isServerId(id)) {
            try {
                if (status === 'Received') {
                    const tr = (transfers || []).find((t) => t.id === id);
                    if (tr?.status === 'Requested') {
                        try {
                            await inventoryService.dispatchTransfer(id);
                        } catch (e) {
                            // If backend already auto-dispatches on receive, proceed
                        }
                    }
                    await inventoryService.receiveTransfer(id);
                } else if (status === 'In Transit') {
                    await inventoryService.dispatchTransfer(id);
                } else if (status === 'Cancelled') {
                    await inventoryService.cancelTransfer(id);
                } else {
                    await persistUpdate('transfers', id, { status }, setTransfers);
                }
            } catch (err) {
                console.warn('[ERP] transfer action error, attempting fallback update:', err);
                try {
                    await persistUpdate('transfers', id, { status }, setTransfers);
                } catch (fallbackErr) {
                    console.error('[ERP] could not update transfers:', fallbackErr);
                    showToast(`Could not update transfer: ${describeError(fallbackErr || err)}`);
                    return;
                }
            }
        }
        showToast(`Stock transfer marked as ${status}.`);
    };
    const addServiceUsage = (usage) => {
        const newUsage = {
            id: usage.id || `su-${Date.now()}`,
            ticketNumber: usage.ticketNumber || `TKT-${Math.floor(9000 + Math.random() * 900)}`,
            technician: usage.technician || '',
            itemId: usage.itemId,
            sku: usage.sku || '',
            qtyUsed: usage.qtyUsed ?? 1,
            date: usage.date || getCurrentDateFormatted(),
            purpose: usage.purpose || '',
        };
        setServiceUsages((prev) => [newUsage, ...prev]);
        // Record SERVICE_USAGE movement
        const targetItem = items.find((i) => i.id === newUsage.itemId || i.sku?.toLowerCase() === newUsage.sku?.toLowerCase());
        if (targetItem) {
            recordMovement({
                itemId: targetItem.id,
                itemSku: targetItem.sku,
                itemName: targetItem.name,
                type: 'SERVICE_USAGE',
                quantity: -newUsage.qtyUsed,
                unitCost: targetItem.costPrice,
                referenceType: 'ServiceUsage',
                referenceId: newUsage.id,
                referenceNumber: newUsage.ticketNumber,
                notes: `Technician: ${newUsage.technician} - ${newUsage.purpose}`,
            });
        }
        showToast(`Consumed ${newUsage.qtyUsed}x ${newUsage.sku} on ${newUsage.ticketNumber}`);
        return newUsage;
    };
    const addBankAccount = (acc) => {
        const newAcc = {
            id: acc.id || `ba-${Date.now()}`,
            accountName: acc.accountName || acc.name || 'Operating Account',
            name: acc.name || acc.accountName || 'Operating Account',
            bankName: acc.bankName || 'Commercial Bank',
            accountNumber: acc.accountNumber || '',
            ifsc: acc.ifsc || '',
            branch: acc.branch || '',
            balance: acc.balance ?? (acc.openingBalance ?? 0),
            openingBalance: acc.openingBalance ?? (acc.balance ?? 0),
            currency: acc.currency || 'INR',
            isActive: acc.isActive ?? true,
        };
        setBankAccounts((prev) => [...prev, newAcc]);
        persistCreate('bankAccounts', newAcc, setBankAccounts);
        showToast(`Bank Account ${newAcc.bankName} added.`);
        return newAcc;
    };
    const addJournalEntry = (entry) => {
        const newEntry = {
            id: entry.id || `je-${Date.now()}`,
            entryNumber: entry.entryNumber || `JE-2026-${String(journalEntries.length + 81).padStart(3, '0')}`,
            date: entry.date || getCurrentDateFormatted(),
            description: entry.description || 'General Ledger Adjusting Entry',
            narration: entry.narration || entry.description || 'General Ledger Adjusting Entry',
            reference: entry.reference || 'MANUAL-ADJ',
            debitAccount: entry.debitAccount || '1010 - Cash & Bank',
            creditAccount: entry.creditAccount || '4010 - Sales Revenue',
            amount: entry.amount ?? 0,
            status: 'Posted',
        };
        setJournalEntries((prev) => [newEntry, ...prev]);
        persistCreate('journalEntries', newEntry, setJournalEntries);
        showToast(`Journal entry ${newEntry.entryNumber} posted to GL.`);
        return newEntry;
    };
    const addWarrantyCard = (cardData) => {
        const nextNum = `WC-2026-${String(warranties.length + 100).padStart(5, '0')}`;
        const newCard = {
            id: cardData.id || `wc-${Date.now()}`,
            cardNumber: cardData.cardNumber || nextNum,
            createdAt: new Date().toISOString().split('T')[0],
            generatedAt: cardData.documentStatus === 'Generated' ? new Date().toISOString().split('T')[0] : undefined,
            documentStatus: cardData.documentStatus || 'Generated',
            ...cardData,
        };
        // Compute coverage status dynamically if not set
        if (!newCard.coverageStatus || newCard.coverageStatus === 'Active' || newCard.coverageStatus === 'Pending Activation') {
            newCard.coverageStatus = calculateWarrantyCoverageStatus(newCard.startDate, newCard.expiryDate, newCard.documentStatus);
        }
        setWarranties((prev) => [newCard, ...prev]);
        persistCreate('warranties', newCard, setWarranties);
        showToast(`Warranty Card ${newCard.cardNumber} saved.`);
        return newCard;
    };

    const updateWarrantyCard = (id, updates) => {
        setWarranties((prev) => prev.map((w) => {
            if (w.id !== id && w.cardNumber !== id) return w;
            const updated = { ...w, ...updates };
            if (updates.startDate || updates.expiryDate || updates.documentStatus) {
                updated.coverageStatus = calculateWarrantyCoverageStatus(
                    updated.startDate,
                    updated.expiryDate,
                    updated.documentStatus || w.documentStatus
                );
            }
            return updated;
        }));
        persistUpdate('warranties', id, updates, setWarranties);
        showToast('Warranty Card updated successfully.');
    };

    const cancelWarrantyCard = (id, reason = '') => {
        const updates = {
            documentStatus: 'Cancelled',
            coverageStatus: 'Cancelled',
            cancellationReason: reason,
        };
        setWarranties((prev) => prev.map((w) => {
            if (w.id !== id && w.cardNumber !== id) return w;
            return {
                ...w,
                ...updates,
            };
        }));
        persistUpdate('warranties', id, updates, setWarranties);
        showToast('Warranty Card marked as Void / Cancelled.');
    };

    const voidWarrantyCard = (id, reason = '') => {
        cancelWarrantyCard(id, reason);
    };

    const suspendWarrantyCard = (id, reason = '') => {
        const updates = {
            coverageStatus: 'Suspended',
            documentStatus: 'Suspended',
            suspendReason: reason || 'Temporarily suspended on hold',
        };
        setWarranties((prev) => prev.map((w) => {
            if (w.id !== id && w.cardNumber !== id) return w;
            return {
                ...w,
                ...updates,
            };
        }));
        persistUpdate('warranties', id, updates, setWarranties);
        showToast('Warranty coverage paused / suspended.');
    };

    const resumeWarrantyCard = (id) => {
        const updates = {
            documentStatus: 'Generated',
            suspendReason: undefined,
        };
        setWarranties((prev) => prev.map((w) => {
            if (w.id !== id && w.cardNumber !== id) return w;
            const updated = {
                ...w,
                ...updates,
            };
            updated.coverageStatus = calculateWarrantyCoverageStatus(updated.startDate, updated.expiryDate, updated.documentStatus);
            return updated;
        }));
        persistUpdate('warranties', id, updates, setWarranties);
        showToast('Warranty coverage resumed to Active.');
    };

    const deleteWarrantyCard = (id) => {
        setWarranties((prev) => prev.filter((w) => w.id !== id && w.cardNumber !== id));
        persistDelete('warranties', id);
        showToast('Warranty draft deleted.');
    };

    const getWarrantyByChallanId = (challanId) => {
        return warranties.find((w) => (w.deliveryChallanId === challanId || w.challanNumber === challanId) && w.documentStatus !== 'Cancelled');
    };

    const getWarrantyBySerial = (serialNumber) => {
        if (!serialNumber) return null;
        const sNorm = String(serialNumber).trim().toLowerCase();
        return warranties.find((w) => {
            if (w.documentStatus === 'Cancelled') return false;
            const matchesItem = (w.items || []).some((it) => {
                if (Array.isArray(it.serialNumbers) && it.serialNumbers.some((s) => String(s).trim().toLowerCase() === sNorm)) return true;
                if (it.serialNumber && String(it.serialNumber).trim().toLowerCase() === sNorm) return true;
                if (it.components && it.components.some((c) => c.serialNumber && String(c.serialNumber).trim().toLowerCase() === sNorm)) return true;
                return false;
            });
            return matchesItem;
        });
    };

    const exportDatabaseSnapshot = async () => {
        try {
            // A backup is of the database, not of the screens this session
            // happened to open, so anything still unloaded is pulled first.
            const pulled = await loadAllCollections();
            const all = (key, inMemory) => pulled[key] || inMemory;
            const snapshot = {
                metadata: {
                    appName: 'Evenmore ERP',
                    version: '2.0.0',
                    exportedAt: new Date().toISOString(),
                    exportedDateFormatted: formatDisplayDateTime(new Date()),
                },
                data: {
                    parties: all('parties', parties),
                    customers: all('customers', customers),
                    vendors: all('vendors', vendors),
                    items: all('items', items),
                    categories: all('categories', categories),
                    units: all('units', units),
                    categoryParts,
                    itemParts,
                    estimates: all('estimates', estimates),
                    quotations: all('quotations', quotations),
                    salesOrders: all('salesOrders', salesOrders),
                    proformaInvoices: all('proformaInvoices', proformaInvoices),
                    deliveryChallans: all('deliveryChallans', deliveryChallans),
                    invoices: all('invoices', invoices),
                    warranties,
                    paymentIns: all('paymentIns', paymentIns),
                    salesReturns: all('salesReturns', salesReturns),
                    purchaseOrders: all('purchaseOrders', purchaseOrders),
                    purchaseBills: all('purchaseBills', purchaseBills),
                    purchaseReturns: all('purchaseReturns', purchaseReturns),
                    paymentOuts: all('paymentOuts', paymentOuts),
                    expenses: all('expenses', expenses),
                    locations: all('locations', locations),
                    transfers: all('transfers', transfers),
                    serviceUsages: all('serviceUsages', serviceUsages),
                    valuationItems: all('valuationItems', valuationItems),
                    monthEndAudits: all('monthEndAudits', monthEndAudits),
                    bankAccounts: all('bankAccounts', bankAccounts),
                    journalEntries: all('journalEntries', journalEntries),
                    inventoryMovements: all('inventoryMovements', inventoryMovements),
                    faultyParts: all('faultyParts', faultyParts),
                    zoneRequests: all('zoneRequests', zoneRequests),
                },
            };

            const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(snapshot, null, 2));
            const downloadAnchor = document.createElement('a');
            const dateStr = new Date().toISOString().split('T')[0];
            downloadAnchor.setAttribute('href', dataStr);
            downloadAnchor.setAttribute('download', `evenmore-erp-backup-${dateStr}.json`);
            document.body.appendChild(downloadAnchor);
            downloadAnchor.click();
            downloadAnchor.remove();

            showToast('ERP Database snapshot downloaded successfully.');
            return true;
        } catch (err) {
            console.error('Failed to export database snapshot:', err);
            showToast('Failed to export database snapshot.');
            return false;
        }
    };

    const importDatabaseSnapshot = (importedData) => {
        try {
            const payload = importedData?.data ? importedData.data : importedData;
            if (!payload || typeof payload !== 'object') {
                showToast('Invalid JSON backup file format.');
                return false;
            }

            if (Array.isArray(payload.parties)) setParties(payload.parties);
            if (Array.isArray(payload.customers)) setCustomers(payload.customers);
            if (Array.isArray(payload.vendors)) setVendors(payload.vendors);
            if (Array.isArray(payload.items)) setItems(payload.items);
            if (Array.isArray(payload.categories)) setCategories(payload.categories);
            if (Array.isArray(payload.units)) setUnits(payload.units);
            if (Array.isArray(payload.categoryParts)) setCategoryParts(payload.categoryParts);
            if (Array.isArray(payload.itemParts)) setItemParts(payload.itemParts);
            if (Array.isArray(payload.estimates)) setEstimates(payload.estimates);
            if (Array.isArray(payload.quotations)) setQuotations(payload.quotations);
            if (Array.isArray(payload.salesOrders)) setSalesOrders(payload.salesOrders);
            if (Array.isArray(payload.proformaInvoices)) setProformaInvoices(payload.proformaInvoices);
            if (Array.isArray(payload.deliveryChallans)) setDeliveryChallans(payload.deliveryChallans);
            if (Array.isArray(payload.invoices)) setInvoices(payload.invoices);
            if (Array.isArray(payload.warranties)) setWarranties(payload.warranties);
            if (Array.isArray(payload.paymentIns)) setPaymentIns(payload.paymentIns);
            if (Array.isArray(payload.salesReturns)) setSalesReturns(payload.salesReturns);
            if (Array.isArray(payload.purchaseOrders)) setPurchaseOrders(payload.purchaseOrders);
            if (Array.isArray(payload.purchaseBills)) setPurchaseBills(payload.purchaseBills);
            if (Array.isArray(payload.purchaseReturns)) setPurchaseReturns(payload.purchaseReturns);
            if (Array.isArray(payload.paymentOuts)) setPaymentOuts(payload.paymentOuts);
            if (Array.isArray(payload.expenses)) setExpenses(payload.expenses);
            if (Array.isArray(payload.locations)) setLocations(payload.locations);
            if (Array.isArray(payload.transfers)) setTransfers(payload.transfers);
            if (Array.isArray(payload.serviceUsages)) setServiceUsages(payload.serviceUsages);
            if (Array.isArray(payload.valuationItems)) setValuationItems(payload.valuationItems);
            if (Array.isArray(payload.monthEndAudits)) setMonthEndAudits(payload.monthEndAudits);
            if (Array.isArray(payload.bankAccounts)) setBankAccounts(payload.bankAccounts);
            if (Array.isArray(payload.journalEntries)) setJournalEntries(payload.journalEntries);
            if (Array.isArray(payload.inventoryMovements)) setInventoryMovements(payload.inventoryMovements);
            if (Array.isArray(payload.faultyParts)) setFaultyParts(payload.faultyParts);
            if (Array.isArray(payload.zoneRequests)) setZoneRequests(payload.zoneRequests);

            showToast('ERP Database restored successfully from backup.');
            return true;
        } catch (err) {
            console.error('Failed to restore database snapshot:', err);
            showToast('Error restoring database snapshot.');
            return false;
        }
    };

    /**
     * Re-read every collection from the server, discarding anything this tab
     * was holding. There is no local factory set to fall back to any more.
     */
    const resetDatabaseToDefaults = async () => {
        try {
            await Promise.all([refreshFromBackend(), loadAllCollections()]);
            showToast('Reloaded every collection from the server.');
            return true;
        } catch (err) {
            console.error('Failed to reset data:', err);
            showToast('Could not reload from the server.');
            return false;
        }
    };

    return (<ERPContext.Provider value={lazyCollectionView({
            // Backend session state: `connected` once a pull has succeeded,
            // plus a manual re-pull for the "Sync now" affordance.
            backendStatus,
            refreshFromBackend,
            warranties,
            addWarrantyCard,
            updateWarrantyCard,
            cancelWarrantyCard,
            voidWarrantyCard,
            suspendWarrantyCard,
            resumeWarrantyCard,
            deleteWarrantyCard,
            getWarrantyByChallanId,
            getWarrantyBySerial,
            faultyParts,
            invoices,
            zoneRequests,
            customers,
            vendors: resolvedVendors,
            parties: resolvedParties,
            getPartyCalculatedBalance,
            getPartyFinancialSummary,
            addParty,
            updateParty,
            units,
            addUnit,
            categoryParts,
            addCategoryPart,
            removeCategoryPart,
            itemParts,
            addItemPart,
            updateItemPart,
            removeItemPart,

            setItemPartsForParent,

            setCategoryPartsForCategory,
            customersFromParties,
            vendorsFromParties,
            addSerialNumbers,
            removeSerialNumbers,
            items,
            categories,
            addCategory,
            updateCategory,
            deleteCategory,
            toggleCategoryActive,
            itemTypes,
            addItemType,
            updateItemType,
            deleteItemType,
            toggleItemTypeActive,
            materialGrades,
            addMaterialGrade,
            updateMaterialGrade,
            deleteMaterialGrade,
            toggleMaterialGradeActive,
            estimates,
            addEstimate,
            updateEstimate,
            deleteEstimate,
            convertEstimateToQuotation,
            convertEstimateToSalesOrder,
            quotations,
            salesOrders,
            proformaInvoices,
            addProformaInvoice,
            updateProformaInvoice,
            updateProformaInvoiceAllocation,
            updateProformaInvoiceStatus,
            convertProformaToInvoice,
            deleteProformaInvoice,
            deliveryChallans,
            paymentIns,
            cashPaymentReceipts,
            salesReturns,
            purchaseOrders,
            purchaseBills,
            paymentOuts,
            purchaseReturns,
            expenses,
            locations,
            transfers,
            serviceUsages,
            valuationItems,
            monthEndAudits,
            bankAccounts,
            journalEntries,
            chartOfAccounts,
            setChartOfAccounts,
            inventoryMovements,
            currency,
            setCurrency,
            formatCurrency,
            currencySymbol,
            companyProfile,
            setCompanyProfile,
            formatDateDDMMYYYY,
            getCurrentDateFormatted,
            getCurrentISODate,
            addDaysISO,
            toastMessage,
            showToast,
            calculateItemStock,
            reloadStockCollections,
            checkInventoryAvailability,
            getItemMovements,
            getCustomerLedger,
            getVendorLedger,
            getInvoiceOutstanding,
            getBillOutstanding,
            recordMovement,
            addFaultyPart,
            updateFaultyPartStatus,
            updateFaultyPartNotes,
            createAddressSnapshot,
            resolvePartyAddresses,
            resolveVendorPartyAddresses,
            syncVendorBalance,
            createInvoice,
            updateDraftInvoice,
            finalizeInvoice,
            canOverrideCreditLimit,
            creditLimitPrompt,
            cancelSalesInvoice,
            updateSalesAllocation,
            updateInvoiceStatus,
            addZoneRequest,
            updateZoneRequest,
            updateZoneRequestStatus,
            addInventoryItem,
            updateInventoryItem,
            deleteInventoryItem,
            adjustItemStock,
            setParties,
            setCustomers,
            setVendors,
            addCustomer,
            updateCustomer,
            addVendor,
            updateVendor,
            addQuotation,
            updateQuotation,
            updateQuotationStatus,
            recordQuotationActivity,
            syncQuotationShare,
            convertQuotationToDeliveryChallan,
            convertQuotationToSalesOrder,
            approveQuotation,
            rejectQuotation,
            cancelQuotation,
            addSalesOrder,
            updateSalesOrderAllocation,
            updateSalesOrderStage,
            cancelSalesOrder,
            convertSalesOrderToInvoice,
            convertSalesOrderToChallan,
            convertSalesOrderToChallanAndInvoice,
            addDeliveryChallan,
            updateDeliveryChallanStatus,
            cancelDeliveryChallan,
            addPaymentIn,
            recordPartyFunds,
            applyAdvanceToInvoice,
            cancelPaymentIn,
            cancelCashPaymentReceipt,
            voidCashPaymentReceipt,
            updateCashPaymentReceipt,
            allocateCashReceiptToInvoice,
            addSalesReturn,
            cancelSalesReturn,
            addPurchaseOrder,
            updatePurchaseOrder,
            updatePurchaseOrderStatus,
            cancelPurchaseOrder,
            deletePurchaseOrder,
            getPoBilledStatus,
            convertPurchaseOrderToBill,
            addPurchaseBill,
            cancelPurchaseBill,
            updatePurchaseBillStatus,
            receivePurchaseBillGoods,
            addPaymentOut,
            // [PHASE-2D] advance-vs-final payment support, PO-linked advances & advance adjustment
            getVendorAdvanceBalance,
            applyVendorAdvanceToBill,
            // [PHASE-2C] QC status control, dispatch gate & quality standards master
            qualityStandards,
            addQualityStandard,
            updateQualityStandard,
            updateQCStatus,
            getItemQCBlock,
            // [PHASE-2E] COA balances, inter-bank transfer & budgets
            getAccountBalances,
            addInterbankTransfer,
            budgets,
            addBudget,
            updateBudget,
            addPurchaseReturn,
            cancelPurchaseReturn,
            updatePurchaseReturnStatus,
            addExpense,
            addLocation,
            updateLocation,
            deleteLocation,
            addTransfer,
            updateTransferStatus,
            addServiceUsage,
            addBankAccount,
            addJournalEntry,
            resetBusinessData,
            exportDatabaseSnapshot,
            importDatabaseSnapshot,
            resetDatabaseToDefaults,
        }, requestCollection)}>
      <ERPHydrationContext.Provider value={hydrationValue}>
        {children}
      </ERPHydrationContext.Provider>
      {/* Global Toast Banner */}
      <AnimatePresence mode="wait">
        {toastMessage && <ToastBanner key={toastMessage} message={toastMessage} type={toastType} />}
      </AnimatePresence>
    </ERPContext.Provider>);
};
/** True while a collection read on this screen has not arrived yet. */
export const useCollectionsHydrating = () => {
    const hydration = useContext(ERPHydrationContext);
    return Boolean(hydration && (hydration.loading || hydration.pending()));
};

const EMPTY_ERP_FALLBACK = Object.freeze({
    customers: [],
    vendors: [],
    parties: [],
    items: [],
    invoices: [],
    quotations: [],
    salesOrders: [],
    purchaseOrders: [],
    purchaseBills: [],
    deliveryChallans: [],
    companyProfile: EMPTY_COMPANY_PROFILE,
    currency: 'INR',
    bankAccounts: [],
    locations: [],
    formatCurrency: (v) => `₹${(Number(v) || 0).toLocaleString('en-IN')}`,
    formatDateDDMMYYYY: (v) => (v ? String(v) : ''),
    showToast: () => {},
});

export const useERP = () => {
    const context = useContext(ERPContext);
    if (!context) {
        console.warn('[ERPContext] useERP called outside ERPProvider; returning safe fallback');
        return EMPTY_ERP_FALLBACK;
    }
    return context;
};
