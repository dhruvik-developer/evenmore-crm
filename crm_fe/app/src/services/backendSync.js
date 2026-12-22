/**
 * backendSync — the translation layer between ERPContext's in-memory state and
 * the Django API.
 *
 * Two directions, both defined once per entity in `RESOURCES` below:
 *
 *   pull  — GET the collection and reshape each row into the object the UI
 *           components already read (`invoice.customer`, `challan.items`, …).
 *   push  — POST/PATCH a record the UI just built, then hand back the server's
 *           copy so the caller can replace the optimistic one. The server owns
 *           ids, document numbers and every total (api.md §1.7, §5.7), so its
 *           answer always wins over the locally computed record.
 *
 * With no auth token the module is inert: every push resolves to `null` and the
 * app keeps behaving exactly as it did before it had a backend.
 */
import { api, ApiError, resolveFileUrl } from './api';
import { mapWithLimit, getAllPages } from './resourceSync';
import { getStoredToken } from '../utils/authUtils';
import { formatDateDDMMYYYY, toISODate } from '../utils/dateUtils';
import { sheetAutoDescription } from '../utils/salesLineMetal';

export { ApiError };

/** No token → no server. Pushes become no-ops rather than errors. */
export function isBackendEnabled() {
  return Boolean(getStoredToken());
}

// ── shared field mapping ─────────────────────────────────────────────────────

/** `DD/MM/YYYY`, `Today`, a Date or an ISO string → `YYYY-MM-DD` for the API. */
function isoOut(value) {
  if (!value) return undefined;
  const iso = toISODate(value);
  return iso || undefined;
}

/** `YYYY-MM-DD` → the `DD/MM/YYYY` the tables and print views render. */
function displayIn(value) {
  return value ? formatDateDDMMYYYY(value) : value;
}

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** Drop keys the API rejects rather than sending `undefined` through JSON. */
/** An optional number: undefined = not sent, '' / null = clear. */
function optNum(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  return num(value);
}

function compact(payload) {
  return Object.fromEntries(
    Object.entries(payload).filter(([, v]) => v !== undefined),
  );
}

/**
 * A document line as the server wants it. `itemId` is what ties the line to
 * stock; a line without one is a free-text charge and is sent as-is.
 */
function lineToApi(line, index) {
  return compact({
    id: (line.id && isServerId(line.id)) ? line.id : ((line.lineId && isServerId(line.lineId)) ? line.lineId : undefined),
    lineNo: line.lineNo ?? index + 1,
    itemId: line.itemId || line.inventoryItemId || undefined,
    sku: line.sku || line.itemSku || undefined,
    itemName: line.itemName || line.name || undefined,
    // Replaced: a sheet-metal line with no typed name is named from its spec.
    // description: line.description || line.name || line.itemName || '',
    description: line.description || line.name || line.itemName || sheetAutoDescription(line.sheetSpec || {}) || '',
    hsnCode: line.hsnCode || undefined,
    uom: line.uom || line.unit || undefined,
    qty: num(line.qty ?? line.quantity, 1),
    rate: num(line.rate ?? line.price),
    discount: num(line.discount ?? line.discountPercent),
    tax: line.tax !== undefined ? num(line.tax) : num(line.taxRate, 18),
    // Purchase return support
    purchaseBillLineId: serverRef(line.purchaseBillLineId || line.billLineId || (line.id && isServerId(line.id) ? line.id : undefined)),
    // Only what the line says came back. Defaulting to `qty` stamped every new
    // order line as fully returned (QA 2026-11-26); return documents set it
    // themselves, and the purchase-return API already falls back to `qty`.
    returnedQty: line.returnedQty !== undefined && line.returnedQty !== null ? num(line.returnedQty) : undefined,
    // BOM provenance: api.md §4.3 requires the server to persist and re-emit these.
    isBomGenerated: line.isBomGenerated ?? undefined,
    bomSourceItemId: line.bomSourceItemId || undefined,
    parentLineId: line.parentLineId || undefined,
    isBomPart: line.isBomPart ?? undefined,
    isUserModified: line.isUserModified ?? undefined,
    // Metal-industry detail on sales lines (ignored by purchase documents).
    lineKind: line.lineKind || undefined,
    materialGrade: line.materialGrade || undefined,
    specification: line.specification || undefined,
    unitWeight: line.unitWeight !== undefined && line.unitWeight !== null && line.unitWeight !== '' ? num(line.unitWeight) : undefined,
    // The sheet-metal calculator's inputs (material, form, size, pieces, basis).
    sheetSpec: line.sheetSpec && typeof line.sheetSpec === 'object' ? line.sheetSpec : undefined,
    // Quotation lines: the photo of a customised product. An id attaches it,
    // an explicit null removes it, absent keeps it (other documents ignore it).
    imageFileId: line.imageFileId === null ? null : (line.imageFileId || undefined),
    // Dispatch/sale screens keep the picked units in `selectedSerials`.
    serials: Array.isArray(line.serials) ? line.serials
      : (Array.isArray(line.selectedSerials) && line.selectedSerials.length ? line.selectedSerials : undefined),
    // V2 phase 5: the expense head of a manual / non-inventory purchase line.
    expenseAccountId: serverRef(line.expenseAccountId),
    // TDS spec Module 5: a purchase line kept out of the TDS base.
    tdsExempt: line.tdsExempt ? true : undefined,
    // TDS Phase 3: this line's own section on a multi-section bill.
    tdsSectionCode: line.tdsSectionCode !== undefined ? (line.tdsSectionCode || null) : undefined,
  });
}

/** V2 phase 5 -- purchase type header fields (absent = Inventory, as before). */
function purchaseTypeToApi(doc, typeKey) {
  return {
    [typeKey]: doc[typeKey] || undefined,
    purchaseSubType: doc.purchaseSubType || undefined,
    expenseCategoryId: serverRef(doc.expenseCategoryId),
  };
}

/**
 * A line with nothing on it: no inventory item and no text. The editors keep
 * one such placeholder row open, and it must never reach the server — a
 * service / custom line is identified by its description (the server requires
 * one when there is no item), so an empty row is simply not a line.
 */
function isBlankLine(line) {
  if (!line) return true;
  if (line.itemId || line.inventoryItemId) return false;
  const text = [line.description, line.name, line.itemName].some((v) => String(v ?? '').trim());
  return !text && !num(line.rate ?? line.price);
}

function lineFromApi(line) {
  return {
    ...line,
    // The editors read `name`/`amount`; the API calls them `itemName`/`amount`.
    name: line.itemName || line.description || '',
    quantity: line.qty,
    amount: line.amount,
  };
}

/**
 * Header fields every sales/purchase document shares (`DocumentSerializer`).
 * `partyField` is `partyId` on the sales side and `vendorId` on the purchase
 * side — api.md §6.2 names the same column differently there.
 */
function documentToApi(doc, { partyField = 'partyId', partyKeys = [], partial = false } = {}) {
  // A PATCH carries only what changed. Sending `lineItems: []` there would
  // replace — i.e. delete — every line of the draft (the server treats the list
  // as the full set), and defaulting `date` would silently re-date it.
  const lines = doc.lineItems || doc.items || (partial ? undefined : []);
  const partyId = partyKeys.map((k) => doc[k]).find(Boolean);
  const isOneTime = Boolean(
    doc.isOneTimeParty || (!partyId && (doc.partyName || doc.customerName || doc.customer || doc.name))
  );

  return compact({
    [partyField]: isOneTime ? undefined : partyId,
    isOneTimeParty: isOneTime ? true : (doc.isOneTimeParty !== undefined ? Boolean(doc.isOneTimeParty) : undefined),
    partyName: doc.partyName || doc.customerName || (isOneTime ? (doc.customer || doc.name) : undefined),
    partyType: doc.partyType || (isOneTime ? (doc.type || 'Walk-in') : undefined),
    partyPhone: doc.partyPhone || doc.phone || doc.customerPhone || doc.mobile || undefined,
    partyEmail: doc.partyEmail || doc.email || doc.customerEmail || undefined,
    partyGstin: doc.partyGstin || doc.party_gstin || doc.gstin || undefined,
    party_gstin: doc.partyGstin || doc.party_gstin || doc.gstin || undefined,
    billing_address: doc.billing_address || doc.billingAddress || undefined,
    shipping_address: doc.shipping_address || doc.shippingAddress || undefined,
    // Sales upgrade §5: the invoice address was edited by hand (orders,
    // challans, invoices; other documents ignore it).
    billingAddressManual: doc.billingAddressManual !== undefined ? Boolean(doc.billingAddressManual) : undefined,
    place_of_supply: stripStateCode(doc.place_of_supply || doc.placeOfSupply) || undefined,
    purchase_order: serverRef(doc.purchaseOrderId || doc.purchase_order || doc.purchaseOrder),
    purchaseOrderId: serverRef(doc.purchaseOrderId || doc.purchase_order || doc.purchaseOrder),
    purchase_bill: serverRef(doc.purchaseBillId || doc.billId || doc.purchase_bill),
    purchaseBillId: serverRef(doc.purchaseBillId || doc.billId || doc.purchase_bill),
    vendorBillNumber: doc.vendorBillNumber || doc.vendor_bill_number || doc.supplierInvoiceNumber || undefined,
    status: doc.status || undefined,
    date: isoOut(doc.date) || (partial ? undefined : isoOut('Today')),
    dueDate: isoOut(doc.dueDate),
    expectedDate: isoOut(doc.expectedDate || doc.deliveryDate),
    validUntil: isoOut(doc.validUntil || doc.validTill),
    notes: doc.notes || undefined,
    terms: doc.terms || doc.termsAndConditions || undefined,
    referenceNumber: doc.referenceNumber || doc.reference || undefined,
    location: doc.location || undefined,
    freightCharges: doc.freightCharges !== undefined ? num(doc.freightCharges) : undefined,
    otherCharges: doc.otherCharges !== undefined ? num(doc.otherCharges) : undefined,
    roundOff: doc.roundOff !== undefined ? num(doc.roundOff) : undefined,
    discountOverride: doc.discountTotal !== undefined ? num(doc.discountTotal) : undefined,
    // Replaced (quotation-first sales): the editor's empty placeholder row is
    // dropped rather than saved as a nameless ₹0 line.
    lineItems: lines ? lines.filter((line) => !isBlankLine(line)).map(lineToApi) : undefined,
  });
}

/**
 * An id the server can resolve, or nothing. Links to documents that only exist
 * locally (`so-1758…`, or a document *number* some callers put in an id field)
 * would fail the whole write with a 400, so they are left off instead.
 */
function serverRef(value) {
  return isServerId(value) ? value : undefined;
}

/** A status the server's enum accepts, or nothing (the UI has a few of its own). */
function knownStatus(value, allowed) {
  return allowed.includes(value) ? value : undefined;
}

/** Copy `row[from]` onto `to` only when the server sent one, so a merge never blanks a local link. */
function linkIn(row, pairs) {
  const out = {};
  Object.entries(pairs).forEach(([to, from]) => {
    if (row[from]) out[to] = row[from];
  });
  return out;
}

/**
 * The inverse. Keeps the server's numbers (they are authoritative) and adds the
 * aliases the existing components read, so no view had to be rewritten.
 */
function documentFromApi(row, { numberField, partyLabel = 'customer' } = {}) {
  if (!row) return row;
  if (row.bill && typeof row.bill === 'object' && !row.id) {
    row = {
      ...row.bill,
      goodsReceipt: row.receipt,
      qcStatus: row.qcStatus || row.bill.qcStatus,
      varianceBreach: row.varianceBreach,
    };
  }
  const lines = (row.lineItems || []).map(lineFromApi);
  const total = num(row.total);
  const partyName = row.partyName || row.party_name || row.vendorName || '';
  const isOneTime = Boolean(row.isOneTimeParty || row.is_one_time_party || (!row.partyId && !row.vendorId && partyName));

  return {
    ...row,
    qcStatus: row.qcStatus || row.qc_status,
    qcNote: row.qcNote || row.qc_note,
    date: displayIn(row.date),
    dueDate: row.dueDate || undefined,
    isOneTimeParty: isOneTime,
    partyName,
    partyType: row.partyType || row.party_type || '',
    partyPhone: row.partyPhone || row.party_phone || '',
    partyEmail: row.partyEmail || row.party_email || '',
    partyGstin: row.partyGstin || row.party_gstin || '',
    billingAddress: row.billing_address || row.billingAddress || {},
    shippingAddress: row.shipping_address || row.shippingAddress || {},
    placeOfSupply: row.place_of_supply || row.placeOfSupply || '',
    [partyLabel]: partyName,
    [`${partyLabel}Id`]: isOneTime ? undefined : (row.partyId || row.vendorId || undefined),
    [`${partyLabel}Gstin`]: row.partyGstin || row.party_gstin || undefined,
    purchaseOrderId: row.purchaseOrderId || row.purchaseOrder || row.purchase_order || undefined,
    purchaseOrder: row.purchaseOrder || row.purchaseOrderId || row.purchase_order || undefined,
    purchase_order: row.purchase_order || row.purchaseOrderId || row.purchaseOrder || undefined,
    poRef: row.poRef || row.linkedPo || row.poNumber || row.purchaseOrderNumber || undefined,
    linkedPo: row.linkedPo || row.poRef || row.poNumber || row.purchaseOrderNumber || undefined,
    items: lines,
    lineItems: lines,
    // The UI's own names for the totals the server computed.
    discountTotal: num(row.totalDiscount),
    taxableAmount: num(row.taxableValue),
    tax: num(row.totalTax),
    total,
    grandTotal: total,
    amount: total,
    paidAmount: num(row.amountPaid ?? row.amount_paid),
    balanceDue: num(row.balanceDue ?? row.balance_due),
    status: row.displayStatus || row.status,
    finalized: Boolean(row.postedAt),
    ...(numberField ? { [numberField]: row[numberField] } : {}),
    _synced: true,
  };
}

/** A sales/purchase document resource, defined by the few things that differ. */
function documentResource(path, {
  partyField = 'partyId',
  partyKeys = ['partyId', 'customerId', 'vendorId', 'partyid'],
  partyLabel = 'customer',
  numberField,
} = {}) {
  return {
    path,
    toApi: (doc, opts = {}) => documentToApi(doc, { partyField, partyKeys, ...opts }),
    fromApi: (row) => documentFromApi(row, { numberField, partyLabel }),
  };
}

// Server enums (api.md Appendix A). Only these may be written as a status.
const ESTIMATE_STATUSES = ['Draft', 'Sent', 'Accepted', 'Rejected', 'Converted', 'Expired'];
const QUOTATION_STATUSES = ['Draft', 'Sent', 'Viewed', 'Accepted', 'Rejected', 'Expired', 'Confirmed', 'Converted', 'Invoiced', 'Cancelled'];
const ORDER_STAGES = ['Draft', 'Confirmed', 'Packing', 'Dispatched', 'Delivered', 'Invoiced', 'Cancelled'];
const PROFORMA_STATUSES = ['Draft', 'Sent', 'Accepted', 'Converted', 'Expired', 'Cancelled'];
const PO_STATUSES = ['Draft', 'Issued', 'Pending', 'Partially Received', 'Received', 'Partially Billed', 'Billed', 'Cancelled'];
/** Carrier progress after dispatch — `POST /sales/challans/{id}/track/`. */
export const CHALLAN_TRACK_STATUSES = ['Dispatched', 'In Transit', 'Out for Delivery', 'Delivered'];

// ── parties ─────────────────────────────────────────────────────────────────

function partyToApi(party) {
  return compact({
    // `code` is deliberately omitted: the server allocates CUST-/VEND- numbers
    // (api.md §1.7) and a client-invented one would collide.
    type: party.type || party.partyType || 'Customer',
    name: party.name,
    phone: party.phone || undefined,
    email: party.email || undefined,
    gstTreatment: party.gstTreatment || undefined,
    gstin: party.gstin || undefined,
    gstNotes: party.gstNotes || undefined,
    placeOfSupply: stripStateCode(party.placeOfSupply),
    tdsApplicable: party.tdsApplicable ?? undefined,
    tdsSection: party.tdsSection || undefined,
    tdsRate: party.tdsRate ? num(party.tdsRate) : undefined,
    // TDS spec Module 3: deductee profile (sent only when the form set it).
    pan: party.pan !== undefined ? (String(party.pan || '').trim().toUpperCase() || null) : undefined,
    entityConstitution: party.entityConstitution !== undefined ? (party.entityConstitution || null) : undefined,
    tdsMode: party.tdsMode || undefined,
    tdsExemptReason: party.tdsExemptReason !== undefined ? (party.tdsExemptReason || null) : undefined,
    tdsPayeeCategory: party.tdsPayeeCategory || undefined,
    tcsApplicable: party.tcsApplicable ?? undefined,
    tcsRate: party.tcsRate ? num(party.tcsRate) : undefined,
    creditLimit: party.creditLimit !== undefined ? num(party.creditLimit) : undefined,
    paymentTerms: party.paymentTerms || undefined,
    bankAccountNumber: party.bankAccountNumber || undefined,
    ifscCode: party.ifscCode || undefined,
    bankName: party.bankName || undefined,
    accountHolderName: party.accountHolderName || undefined,
    openingBalance: party.openingBalance !== undefined ? num(party.openingBalance) : (party.opening_balance !== undefined ? num(party.opening_balance) : undefined),
    balance: party.balance !== undefined ? num(party.balance) : undefined,
    billingAddress: party.billingAddress || undefined,
    shippingAddress: party.shippingAddress || undefined,
    ledgerAccountId: party.ledgerAccountId || (typeof party.ledgerAccount === 'string' && party.ledgerAccount.includes('-') && party.ledgerAccount.length === 36 ? party.ledgerAccount : undefined),
    pmsAdvancePaymentPercentage: party.pmsAdvancePaymentPercentage !== undefined ? num(party.pmsAdvancePaymentPercentage) : (party.pms_advance_payment_percentage !== undefined ? num(party.pms_advance_payment_percentage) : undefined),
    weightTolerancePct: party.weightTolerancePct !== undefined ? num(party.weightTolerancePct) : (party.weight_tolerance_pct !== undefined ? num(party.weight_tolerance_pct) : undefined),
    contacts: Array.isArray(party.contacts)
      ? party.contacts
          .filter((c) => c && typeof c === 'object' && String(c.name || '').trim().length > 0)
          .map((c) => ({
            id: c.id && String(c.id).startsWith('cnt-') ? undefined : c.id,
            name: String(c.name).trim(),
            role: c.role || undefined,
            phone: c.phone || undefined,
            email: c.email || undefined,
            is_primary: Boolean(c.is_primary || c.isPrimary),
          }))
      : undefined,
    status: party.status || 'Active',
    createPortalLogin: party.createPortalLogin !== undefined ? Boolean(party.createPortalLogin) : undefined,
    portalPassword: party.portalPassword ? String(party.portalPassword) : undefined,
    // Sales owner (Party.owner): sent only when the form carries it; null
    // clears it (the server decides who may change it).
    ownerId: party.ownerId !== undefined ? (party.ownerId || null) : undefined,
  });
}

/** The UI writes `Maharashtra (27)`; the column holds the state name alone. */
function stripStateCode(value) {
  if (!value) return undefined;
  return String(value).replace(/\s*\(\d+\)\s*$/, '').trim() || undefined;
}

function partyFromApi(row) {
  const isVendor = row.type === 'Vendor';
  return {
    ...row,
    partyType: row.type,
    contactPerson: row.contacts?.[0]?.name || '',
    balance: num(row.balance),
    openingBalance: num(row.openingBalance ?? row.opening_balance ?? 0),
    availableCredit: num(
      row.availableCredit !== undefined && row.availableCredit !== null
        ? row.availableCredit
        : isVendor
        ? (num(row.balance) > 0 ? num(row.balance) : 0)
        : (num(row.balance) < 0 ? Math.abs(num(row.balance)) : 0)
    ),
    hasPortalLogin: Boolean(row.hasPortalLogin),
    portalEmail: row.portalEmail || '',
    portalUserId: row.portalUserId || null,
    _synced: true,
  };
}

/** `customers` and `vendors` are projections of the same table. */
function customerFromParty(row) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    contactPerson: row.contacts?.[0]?.name || '',
    balance: num(row.balance),
    openingBalance: num(row.openingBalance ?? row.opening_balance ?? 0),
    email: row.email || '',
    phone: row.phone || '',
    creditLimit: num(row.creditLimit),
    availableCredit: num(row.availableCredit ?? (num(row.balance) < 0 ? Math.abs(num(row.balance)) : 0)),
    status: row.status || 'Active',
    placeOfSupply: row.placeOfSupply,
    gstin: row.gstin,
    hasPortalLogin: Boolean(row.hasPortalLogin),
    portalEmail: row.portalEmail || '',
    portalUserId: row.portalUserId || null,
    ownerId: row.ownerId || null,
    ownerName: row.ownerName || '',
    _synced: true,
  };
}

function vendorFromParty(row) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    category: row.category || 'General',
    contactPerson: row.contacts?.[0]?.name || '',
    balance: num(row.balance),
    openingBalance: num(row.openingBalance ?? row.opening_balance ?? 0),
    availableCredit: num(
      row.availableCredit !== undefined && row.availableCredit !== null
        ? row.availableCredit
        : (num(row.balance) > 0 ? num(row.balance) : 0)
    ),
    weightTolerancePct: row.weightTolerancePct ?? row.weight_tolerance_pct ?? '1.50',
    email: row.email || '',
    phone: row.phone || '',
    paymentTerms: row.paymentTerms || 'Net 30',
    status: row.status || 'Active',
    gstin: row.gstin,
    hasPortalLogin: Boolean(row.hasPortalLogin),
    portalEmail: row.portalEmail || '',
    portalUserId: row.portalUserId || null,
    _synced: true,
  };
}

// ── the registry ────────────────────────────────────────────────────────────
//
// Key = the ERPContext state array it feeds. `path` is the collection;
// `pullPath` overrides it when the read uses a narrower endpoint.

export const RESOURCES = {
  parties: {
    path: '/parties/',
    toApi: partyToApi,
    fromApi: partyFromApi,
  },
  customers: {
    path: '/parties/',
    pullPath: '/parties/customers/',
    toApi: (c) => partyToApi({ ...c, type: c.type || 'Customer' }),
    fromApi: customerFromParty,
  },
  vendors: {
    path: '/parties/',
    pullPath: '/parties/vendors/',
    toApi: (v) => partyToApi({ ...v, type: 'Vendor' }),
    fromApi: vendorFromParty,
  },
  categories: {
    path: '/inventory/categories/',
    toApi: (cat) => compact({
      name: cat.name,
      code: cat.code || undefined,
      itemTypeId: cat.itemTypeId || undefined,
      defaultUnitId: cat.defaultUnitId || undefined,
      defaultUom: cat.defaultUom || undefined,
      kind: cat.kind || (cat.hasSubParts ? 'machine' : 'stock'),
      description: cat.description || undefined,
      hasSubParts: cat.hasSubParts ?? undefined,
      leadTimeDays: cat.leadTimeDays !== undefined ? num(cat.leadTimeDays) : undefined,
      defaultHsnCode: cat.defaultHsnCode || undefined,
      isActive: cat.isActive !== undefined ? Boolean(cat.isActive) : undefined,
      customFields: cat.customFields?.length ? cat.customFields : undefined,
      sizes: Array.isArray(cat.sizes) ? cat.sizes : undefined,
    }),
    fromApi: (row) => ({
      ...row,
      itemTypeId: row.itemTypeId || row.item_type_id || '',
      itemType: row.itemType || row.item_type || '',
      defaultUnitId: row.defaultUnitId || row.default_unit_id || '',
      defaultUnit: row.defaultUnit || row.default_unit || '',
      defaultUom: row.defaultUom || row.default_uom || '',
      sizes: Array.isArray(row.sizes) ? row.sizes : [],
      isActive: row.isActive !== undefined ? Boolean(row.isActive) : (row.is_active !== undefined ? Boolean(row.is_active) : true),
      _synced: true,
    }),
  },
  itemTypes: {
    path: '/inventory/item-types/',
    toApi: (it) => compact({
      name: it.name,
      code: it.code || undefined,
      description: it.description || undefined,
      shapeProfile: it.shapeProfile || it.shape_profile || undefined,
      dimensionSchema: it.dimensionSchema || it.dimension_schema || undefined,
      isActive: it.isActive !== undefined ? Boolean(it.isActive) : undefined,
    }),
    fromApi: (row) => ({
      ...row,
      shapeProfile: row.shapeProfile || row.shape_profile || '',
      dimensionSchema: row.dimensionSchema || row.dimension_schema || {},
      isActive: row.isActive !== undefined ? Boolean(row.isActive) : (row.is_active !== undefined ? Boolean(row.is_active) : true),
      _synced: true,
    }),
  },
  materialGrades: {
    path: '/inventory/material-grades/',
    toApi: (mg) => compact({
      name: mg.name,
      code: mg.code || undefined,
      materialCategoryId: mg.materialCategoryId || mg.categoryId || undefined,
      family: mg.family || undefined,
      density: mg.density !== undefined ? num(mg.density) : undefined,
      isActive: mg.isActive !== undefined ? Boolean(mg.isActive) : undefined,
    }),
    fromApi: (row) => ({
      ...row,
      materialCategoryId: row.materialCategoryId || row.material_category_id || '',
      materialCategory: row.materialCategory || row.material_category || '',
      isActive: row.isActive !== undefined ? Boolean(row.isActive) : (row.is_active !== undefined ? Boolean(row.is_active) : true),
      _synced: true,
    }),
  },
  units: {
    path: '/inventory/units/',
    toApi: (u) => compact({ code: u.code, label: u.label || u.code }),
    fromApi: (row) => ({ ...row, _synced: true }),
  },
  locations: {
    path: '/inventory/locations/',
    toApi: (loc) => compact({
      name: loc.name,
      code: loc.code || undefined,
      type: loc.type || undefined,
      address: loc.address || undefined,
      // Owner decision 4: branch GST registration ('' clears it).
      gstin: loc.gstin !== undefined ? (loc.gstin || null) : undefined,
      state: loc.state !== undefined ? (loc.state || null) : undefined,
      // Zone manager / officer, free text ('' clears it).
      manager: loc.manager !== undefined ? (loc.manager || null) : undefined,
    }),
    fromApi: (row) => ({
      ...row,
      manager: row.manager || '',
      capacityPct: row.capacityPct ?? 0,
      _synced: true,
    }),
  },
  items: {
    path: '/inventory/items/',
    toApi: (item) => compact({
      sku: item.sku,
      name: item.name,
      description: item.description || undefined,
      categoryId: item.categoryId || undefined,
      itemTypeId: item.itemTypeId || undefined,
      gradeId: item.gradeId || undefined,
      itemKind: item.itemKind || 'Standalone',
      uom: item.uom || 'Unit',
      purchaseUnit: item.purchaseUnit || undefined,
      salesUnit: item.salesUnit || undefined,
      unitConversionFactor: num(item.unitConversionFactor, 1),
      // Standard measurement of ONE purchase unit + MOQ ('' / null clears).
      measureLength: optNum(item.measureLength),
      measureWidth: optNum(item.measureWidth),
      measureHeight: optNum(item.measureHeight),
      measureUnit: item.measureUnit !== undefined ? (item.measureUnit || null) : undefined,
      measureQtyPerUnit: optNum(item.measureQtyPerUnit),
      moq: item.moq !== undefined ? num(item.moq) : undefined,
      // Opening stock only — after creation this is derived from movements
      // (api.md §4.2), so updates never send it.
      availableQty: item.availableQty !== undefined ? num(item.availableQty) : undefined,
      reorderLevel: item.reorderLevel !== undefined ? num(item.reorderLevel) : undefined,
      locationId: item.locationId || undefined,
      lifecycleStatus: item.lifecycleStatus || 'Active',
      costPrice: num(item.costPrice),
      sellingPrice: num(item.sellingPrice),
      hsnCode: item.hsnCode || undefined,
      trackingMode: item.trackingMode || 'Quantity',
      serialNumbers: item.serialNumbers?.length ? item.serialNumbers : undefined,
      isWeightItem: item.isWeightItem ?? undefined,
      theoreticalWeight: item.theoreticalWeight ? num(item.theoreticalWeight) : undefined,
      weightUnit: item.weightUnit || undefined,
      tolerancePct: item.tolerancePct !== undefined ? num(item.tolerancePct) : undefined,
      metalGrade: item.metalGrade || undefined,
      hasSheetSpec: item.hasSheetSpec ?? undefined,
      sheetThickness: item.sheetThickness ? num(item.sheetThickness) : undefined,
      sheetThicknessUnit: item.sheetThicknessUnit || undefined,
      sheetHeight: item.sheetHeight ? num(item.sheetHeight) : undefined,
      sheetHeightUnit: item.sheetHeightUnit || undefined,
      sheetWidth: item.sheetWidth ? num(item.sheetWidth) : undefined,
      sheetWidthUnit: item.sheetWidthUnit || undefined,
      sheetLength: item.sheetLength ? num(item.sheetLength) : undefined,
      sheetLengthUnit: item.sheetLengthUnit || undefined,
      sheetWeightKg: item.sheetWeightKg ? num(item.sheetWeightKg) : undefined,
      dimensionUnit: item.dimensionUnit || undefined,
      hasTubeSpec: item.hasTubeSpec ?? undefined,
      tubeProfile: item.tubeProfile || undefined,
      outerDiameter: item.outerDiameter ? num(item.outerDiameter) : undefined,
      outerWidth: item.outerWidth ? num(item.outerWidth) : undefined,
      outerHeight: item.outerHeight ? num(item.outerHeight) : undefined,
      wallThickness: item.wallThickness ? num(item.wallThickness) : undefined,
      tubeLength: item.tubeLength ? num(item.tubeLength) : undefined,
      weightPerMeter: item.weightPerMeter ? num(item.weightPerMeter) : undefined,
      weightPerPiece: item.weightPerPiece ? num(item.weightPerPiece) : undefined,
      diameter: item.diameter ? num(item.diameter) : undefined,
      innerDiameter: item.innerDiameter ? num(item.innerDiameter) : undefined,
      finishCoating: item.finishCoating || undefined,
      legA: item.legA ? num(item.legA) : undefined,
      legB: item.legB ? num(item.legB) : undefined,
      webThickness: item.webThickness ? num(item.webThickness) : undefined,
      flangeThickness: item.flangeThickness ? num(item.flangeThickness) : undefined,
      // V2 Phase 2 photo contract: an id changes the photo, an explicit
      // null removes it, anything else (undefined / '' from a full-row
      // spread) retains it. image/imageUrl are server-derived and are never
      // sent, so a base64 preview can never reach the row.
      imageFileId: item.imageFileId === null ? null : (item.imageFileId || undefined),
      customFieldValues: item.customFieldValues || undefined,
    }),
    // `availableQty` / `status` come off the movement ledger, so the row the
    // server returns is the only correct one.
    fromApi: (row) => ({
      ...row,
      image: row.image || row.imageUrl || '',
      imageUrl: row.imageUrl || row.image || '',
      imageFileId: row.imageFileId || '',
      itemTypeId: row.itemTypeId || row.item_type_id || '',
      itemType: row.itemType || row.item_type || '',
      gradeId: row.gradeId || row.grade_id || '',
      gradeName: row.gradeName || row.grade_name || '',
      vendor: row.vendor || '',
      metalGrade: row.metalGrade || row.metal_grade || '',
      hasSheetSpec: Boolean(row.hasSheetSpec || row.has_sheet_spec),
      sheetThickness: row.sheetThickness ?? row.sheet_thickness ?? '',
      sheetThicknessUnit: row.sheetThicknessUnit || row.sheet_thickness_unit || 'mm',
      sheetHeight: row.sheetHeight ?? row.sheet_height ?? '',
      sheetHeightUnit: row.sheetHeightUnit || row.sheet_height_unit || 'mm',
      sheetWidth: row.sheetWidth ?? row.sheet_width ?? '',
      sheetWidthUnit: row.sheetWidthUnit || row.sheet_width_unit || 'mm',
      sheetLength: row.sheetLength ?? row.sheet_length ?? '',
      sheetLengthUnit: row.sheetLengthUnit || row.sheet_length_unit || 'mm',
      sheetWeightKg: row.sheetWeightKg ?? row.sheet_weight_kg ?? '',
      hasTubeSpec: Boolean(row.hasTubeSpec || row.has_tube_spec),
      tubeProfile: row.tubeProfile || row.tube_profile || '',
      outerDiameter: row.outerDiameter ?? row.outer_diameter ?? '',
      outerWidth: row.outerWidth ?? row.outer_width ?? '',
      outerHeight: row.outerHeight ?? row.outer_height ?? '',
      wallThickness: row.wallThickness ?? row.wall_thickness ?? '',
      tubeLength: row.tubeLength ?? row.tube_length ?? '',
      weightPerMeter: row.weightPerMeter ?? row.weight_per_meter ?? '',
      weightPerPiece: row.weightPerPiece ?? row.weight_per_piece ?? '',
      diameter: row.diameter ?? '',
      innerDiameter: row.innerDiameter ?? row.inner_diameter ?? '',
      finishCoating: row.finishCoating || row.finish_coating || '',
      legA: row.legA ?? row.leg_a ?? '',
      legB: row.legB ?? row.leg_b ?? '',
      webThickness: row.webThickness ?? row.web_thickness ?? '',
      flangeThickness: row.flangeThickness ?? row.flange_thickness ?? '',
      theoreticalWeight: row.theoreticalWeight ?? row.theoretical_weight ?? '',
      _synced: true,
    }),
    // Derived columns are rejected on update (api.md §4.2).
    omitOnUpdate: ['availableQty', 'serialNumbers'],
  },

  // Sales pipeline (api.md §5)
  estimates: (() => {
    const base = documentResource('/sales/estimates/', { numberField: 'estimateNumber' });
    return {
      ...base,
      toApi: (doc, opts) => compact({
        ...base.toApi(doc, opts),
        status: knownStatus(doc.status, ESTIMATE_STATUSES),
        crmLead: serverRef(doc.leadId),
      }),
      fromApi: (row) => ({
        ...base.fromApi(row),
        ...linkIn(row, { leadId: 'crmLead' }),
        leadName: row.leadName || undefined,
      }),
    };
  })(),
  quotations: (() => {
    const base = documentResource('/sales/quotations/', { numberField: 'quotationNumber' });
    return {
      ...base,
      toApi: (doc, opts) => compact({
        ...base.toApi(doc, opts),
        status: knownStatus(doc.status, QUOTATION_STATUSES),
        estimate: serverRef(doc.sourceEstimateId),
        crmLead: serverRef(doc.leadId),
        // Quotation-first commercial header (printed on the quotation PDF).
        salesperson: doc.salesperson || undefined,
        paymentTerms: doc.paymentTerms || undefined,
        deliveryTerms: doc.deliveryTerms || undefined,
        authorizedPerson: doc.authorizedPerson || undefined,
      }),
      fromApi: (row) => {
        const mapped = base.fromApi(row);
        return {
          ...mapped,
          // The screens number quotations as `quoteNumber`.
          quoteNumber: row.quotationNumber,
          // A quotation the server converted to an order is the UI's 'Confirmed'.
          status: mapped.status === 'Converted' ? 'Confirmed' : mapped.status,
          ...linkIn(row, { sourceEstimateId: 'estimate', leadId: 'crmLead' }),
          leadName: row.leadName || undefined,
        };
      },
    };
  })(),
  salesOrders: (() => {
    const base = documentResource('/sales/orders/', { numberField: 'orderNumber' });
    return {
      ...base,
      toApi: (doc, opts) => compact({
        ...base.toApi(doc, opts),
        stage: knownStatus(doc.stage, ORDER_STAGES),
        quotation: serverRef(doc.quotationId || doc.sourceQuotationId),
        totalSalesValue: doc.totalSalesValue !== undefined ? num(doc.totalSalesValue) : undefined,
        formalInvoiceAmount: doc.formalInvoiceAmount !== undefined ? num(doc.formalInvoiceAmount) : undefined,
        cashAmount: doc.cashAmount !== undefined ? num(doc.cashAmount) : undefined,
        overrideCreditLimit: doc.overrideCreditLimit !== undefined ? Boolean(doc.overrideCreditLimit) : undefined,
      }),
      fromApi: (row) => ({
        ...base.fromApi(row),
        totalSalesValue: row.totalSalesValue !== undefined ? num(row.totalSalesValue) : undefined,
        formalInvoiceAmount: row.formalInvoiceAmount !== undefined ? num(row.formalInvoiceAmount) : undefined,
        cashAmount: row.cashAmount !== undefined ? num(row.cashAmount) : undefined,
        invoice: row.invoice,
        cashReceipt: row.cashReceipt,
        ...linkIn(row, { quotationId: 'quotation', sourceQuotationId: 'quotation' }),
        ...(() => {
          // Fulfilment as the order screens read it; the server tracks it per
          // line as dispatchedQty / invoicedQty (bumped by challans and invoices).
          const lines = (row.lineItems || []).map((line) => {
            const mapped = lineFromApi(line);
            const ordered = num(line.qty);
            const delivered = num(line.dispatchedQty);
            return {
              ...mapped,
              orderedQty: ordered,
              deliveredQty: delivered,
              invoicedQty: num(line.invoicedQty),
              remainingQty: Math.max(0, ordered - delivered),
            };
          });
          return { items: lines, lineItems: lines };
        })(),
      }),
    };
  })(),
  proformaInvoices: (() => {
    // The API names it `proformaNumber`; some screens still read `piNumber`.
    const base = documentResource('/sales/proforma-invoices/', { numberField: 'proformaNumber' });
    return {
      ...base,
      toApi: (doc, opts) => compact({
        ...base.toApi(doc, opts),
        status: knownStatus(doc.status, PROFORMA_STATUSES),
        salesOrder: serverRef(doc.salesOrderId || doc.salesOrder),
        salesOrderId: serverRef(doc.salesOrderId || doc.salesOrder),
        totalSalesValue: doc.totalSalesValue !== undefined ? num(doc.totalSalesValue) : undefined,
        formalInvoiceAmount: doc.formalInvoiceAmount !== undefined ? num(doc.formalInvoiceAmount) : undefined,
        cashAmount: doc.cashAmount !== undefined ? num(doc.cashAmount) : undefined,
      }),
      fromApi: (row) => ({
        ...base.fromApi(row),
        totalSalesValue: row.totalSalesValue !== undefined ? num(row.totalSalesValue) : undefined,
        formalInvoiceAmount: row.formalInvoiceAmount !== undefined ? num(row.formalInvoiceAmount) : undefined,
        cashAmount: row.cashAmount !== undefined ? num(row.cashAmount) : undefined,
        invoice: row.invoice,
        cashReceipt: row.cashReceipt,
        piNumber: row.proformaNumber,
        ...linkIn(row, { salesOrderId: 'salesOrder' }),
      }),
    };
  })(),
  deliveryChallans: (() => {
    const base = documentResource('/sales/challans/', { numberField: 'challanNumber' });
    return {
      ...base,
      // No `status` here: a challan leaves Draft only through `/dispatch/`
      // (which posts the stock) and moves on through `/track/`.
      toApi: (doc, opts) => {
        const payload = compact({
          ...base.toApi(doc, opts),
          salesOrder: serverRef(doc.salesOrderId || doc.sourceSalesOrderId),
          quotation: serverRef(doc.sourceQuotationId),
          crmLead: serverRef(doc.leadId),
          // Proforma / Sales Invoice origin (a challan with no sales order).
          // The invoice link is read on create only: it is the invoice's own
          // `deliveryChallan` on the server.
          proformaInvoiceId: serverRef(doc.proformaInvoiceId),
          salesInvoiceId: serverRef(doc.salesInvoiceId),
          dispatchDate: isoOut(doc.dispatchDate),
          transporter: doc.transporter || undefined,
          vehicleNumber: doc.vehicleNo || doc.vehicleNumber || undefined,
          lrNumber: doc.lrNumber || undefined,
          // Weighbridge; the server derives net = gross − tare.
          weighbridgeSlip: doc.weighbridgeSlip || undefined,
          grossWeight: doc.grossWeight !== undefined && doc.grossWeight !== '' ? num(doc.grossWeight) : undefined,
          tareWeight: doc.tareWeight !== undefined && doc.tareWeight !== '' ? num(doc.tareWeight) : undefined,
        });
        delete payload.status;
        return payload;
      },
      fromApi: (row) => ({
        ...base.fromApi(row),
        salesOrderNumber: row.salesOrderNumber || row.sales_order_number || undefined,
        linkedSo: row.salesOrderNumber || row.sales_order_number || undefined,
        formalInvoiceAmount: row.formalInvoiceAmount !== undefined
          ? num(row.formalInvoiceAmount)
          : (row.formal_invoice_amount !== undefined ? num(row.formal_invoice_amount) : undefined),
        ...linkIn(row, {
          vehicleNo: 'vehicleNumber',
          salesOrderId: 'salesOrder',
          sourceSalesOrderId: 'salesOrder',
          sourceQuotationId: 'quotation',
          leadId: 'crmLead',
        }),
        leadName: row.leadName || undefined,
        proformaInvoiceId: row.proformaInvoiceId || undefined,
        proformaNumber: row.proformaNumber || undefined,
        salesInvoiceId: row.salesInvoiceId || undefined,
        invoiceNumber: row.invoiceNumber || undefined,
      }),
    };
  })(),
  invoices: (() => {
    const base = documentResource('/sales/invoices/', { numberField: 'invoiceNumber' });
    return {
      ...base,
      // api.md §5.7: an invoice posts as a Draft unless the create says
      // otherwise. The UI decides that up front, so carry the flag through —
      // finalizing is what allocates the number and posts stock and ledger.
      toApi: (doc, opts) => compact({
        ...base.toApi(doc, opts),
        salesOrderId: serverRef(doc.salesOrderId || doc.salesOrder),
        deliveryChallanId: serverRef(doc.deliveryChallanId || doc.deliveryChallan),
        proformaInvoiceId: serverRef(doc.proformaInvoiceId || doc.proformaInvoice),
        totalSalesValue: doc.totalSalesValue !== undefined ? num(doc.totalSalesValue) : undefined,
        formalInvoiceAmount: doc.formalInvoiceAmount !== undefined ? num(doc.formalInvoiceAmount) : undefined,
        // Pre-GST split, same as the sales order. The server prefers it over
        // the GST-inclusive formalInvoiceAmount when both are sent.
        formalBaseAmount: doc.formalBaseAmount !== undefined ? num(doc.formalBaseAmount) : undefined,
        cashAmount: doc.cashAmount !== undefined ? num(doc.cashAmount) : undefined,
        finalize: doc.finalized === true || (doc.status && doc.status !== 'Draft'),
        overrideCreditLimit: doc.overrideCreditLimit !== undefined ? Boolean(doc.overrideCreditLimit) : undefined,
      }),
      fromApi: (row) => ({
        ...base.fromApi(row),
        ...linkIn(row, {
          salesOrderId: 'salesOrderId',
          deliveryChallanId: 'deliveryChallanId',
          proformaInvoiceId: 'proformaInvoiceId',
        }),
        totalSalesValue: row.totalSalesValue !== undefined ? num(row.totalSalesValue) : undefined,
        formalInvoiceAmount: row.formalInvoiceAmount !== undefined ? num(row.formalInvoiceAmount) : undefined,
        formalBaseAmount: row.formalBaseAmount !== undefined ? num(row.formalBaseAmount) : undefined,
        cashAmount: row.cashAmount !== undefined ? num(row.cashAmount) : 0,
        cashCollected: row.cashCollected !== undefined ? num(row.cashCollected) : undefined,
        cashDue: row.cashDue !== undefined ? num(row.cashDue) : undefined,
        totalAllocated: row.totalAllocated !== undefined ? num(row.totalAllocated) : undefined,
        remainingAmount: row.remainingAmount !== undefined ? num(row.remainingAmount) : 0,
        revisions: row.revisions || [],
        cashReceipt: row.cashReceipt || null,
      }),
    };
  })(),
  salesReturns: (() => {
    const base = documentResource('/sales/returns/', { numberField: 'returnNumber' });
    return {
      ...base,
      toApi: (r, opts) => {
        const lines = r.lineItems || r.items;
        return compact({
          ...base.toApi(r, opts),
          // The UI calls an issued credit note "Approved"; the server's states are
          // Draft / Posted / Cancelled, and cancelling has its own endpoint.
          status: ['Approved', 'Posted'].includes(r.status) ? 'Posted' : undefined,
          // Each return line must point at the invoice line it reverses and say
          // how much comes back -- the server rejects the return without them.
          lineItems: lines
            ? lines.filter((line) => !isBlankLine(line)).map((line, index) => compact({
              ...lineToApi(line, index),
              salesInvoiceLineId: line.salesInvoiceLineId || undefined,
              returnedQty: num(line.returnedQty ?? line.qty),
            }))
            : undefined,
          salesInvoiceId: r.salesInvoiceId || r.invoiceId || r.invoice_id || undefined,
          reason: r.reason || undefined,
        });
      },
      fromApi: (row) => ({
        ...base.fromApi(row),
        creditNoteNumber: row.credit_note_number || row.creditNoteNumber,
        invoiceId: row.salesInvoiceId || row.sales_invoice,
        salesInvoiceId: row.salesInvoiceId || row.sales_invoice,
        // The credit note's target invoice, shown in the returns register.
        invoiceRef: row.salesInvoiceNumber || undefined,
        // A split-revision credit note: value only, no goods move.
        isSplitAdjustment: Boolean(row.isSplitAdjustment),
        // The server restocks every returned stock line on posting.
        restocked: !row.isSplitAdjustment,
        reason: row.reason,
      }),
    };
  })(),
  // Hidden: Warranty Cards out of scope; backend route commented out -- restore by uncommenting this entry.
  // warranties: {
  //   path: '/sales/warranties/',
  //   toApi: (w) => compact({
  //     customerId: w.customerId || w.partyId || undefined,
  //     contact_person: w.contactPerson || w.contact_person || undefined,
  //     delivery_challan: w.deliveryChallanId || w.delivery_challan || undefined,
  //     sales_invoice: w.salesInvoiceId || w.sales_invoice || undefined,
  //     sales_order: w.salesOrderId || w.sales_order || undefined,
  //     delivery_date: isoOut(w.deliveryDate || w.delivery_date),
  //     delivery_location: w.deliveryLocation || w.delivery_location || undefined,
  //     warranty_period: num(w.warrantyPeriod ?? w.warranty_period, 12),
  //     warranty_unit: w.warrantyUnit || w.warranty_unit || 'Months',
  //     warranty_start_event: w.warrantyStartEvent || w.warranty_start_event || 'dispatch',
  //     start_date: isoOut(w.startDate || w.start_date),
  //     expiry_date: isoOut(w.expiryDate || w.expiry_date),
  //     expiring_soon_days: num(w.expiringSoonDays ?? w.expiring_soon_days, 30),
  //     document_status: w.documentStatus || w.document_status || 'Generated',
  //     suspended_reason: w.suspendedReason || w.suspendReason || w.suspended_reason || undefined,
  //     cancelled_reason: w.cancelledReason || w.cancellationReason || w.cancelled_reason || undefined,
  //     void_reason: w.voidReason || w.void_reason || undefined,
  //     terms: w.terms || undefined,
  //     notes: w.notes || undefined,
  //     items: (w.items || []).map((it) => compact({
  //       itemId: it.itemId || it.inventoryItemId || undefined,
  //       sku: it.sku || undefined,
  //       item_name: it.itemName || it.name || it.item_name || undefined,
  //       qty: num(it.qty ?? it.quantity, 1),
  //       serials: Array.isArray(it.serials) ? it.serials : (Array.isArray(it.serialNumbers) ? it.serialNumbers : (it.serialNumber ? [it.serialNumber] : undefined)),
  //     })),
  //   }),
  //   fromApi: (row) => ({
  //     ...row,
  //     cardNumber: row.card_number || row.cardNumber,
  //     customer: row.customerName || row.customer,
  //     customerId: row.customerId,
  //     deliveryChallanId: row.delivery_challan,
  //     salesInvoiceId: row.sales_invoice,
  //     salesOrderId: row.sales_order,
  //     deliveryDate: displayIn(row.delivery_date),
  //     startDate: displayIn(row.start_date),
  //     expiryDate: displayIn(row.expiry_date),
  //     warrantyPeriod: row.warranty_period,
  //     warrantyUnit: row.warranty_unit,
  //     documentStatus: row.document_status || 'Generated',
  //     coverageStatus: row.coverageStatus,
  //     items: (row.items || []).map((it) => ({
  //       ...it,
  //       name: it.item_name || it.name || '',
  //       quantity: it.qty,
  //     })),
  //     _synced: true,
  //   }),
  // },

  // Purchase pipeline (api.md §6) — same documents, `vendorId` on the wire.
  purchaseOrders: (() => {
    const base = documentResource('/purchase/orders/', {
      partyField: 'vendorId', partyLabel: 'vendor', numberField: 'poNumber',
    });
    return {
      ...base,
      toApi: (doc, opts) => compact({
        ...base.toApi(doc, opts),
        status: doc.status ? knownStatus(doc.status, PO_STATUSES) : undefined,
        ...purchaseTypeToApi(doc, 'poType'),
      }),
    };
  })(),
  purchaseBills: (() => {
    const base = documentResource('/purchase/bills/', {
      partyField: 'vendorId', partyLabel: 'vendor', numberField: 'billNumber',
    });
    return {
      ...base,
      toApi: (doc, opts) => compact({
        ...base.toApi(doc, opts),
        ...purchaseTypeToApi(doc, 'billType'),
        // TDS spec Module 5: a transaction override chosen on the bill form
        // (override_tds only; the server checks and audits it).
        tdsOverrideSection: doc.tdsOverrideSection || undefined,
        tdsOverrideRate: doc.tdsOverrideRate !== undefined && doc.tdsOverrideRate !== '' && doc.tdsOverrideRate !== null ? num(doc.tdsOverrideRate) : undefined,
        tdsOverrideSkip: doc.tdsOverrideSkip ? true : undefined,
        tdsOverrideReason: doc.tdsOverrideReason || undefined,
      }),
    };
  })(),
  purchaseReturns: documentResource('/purchase/returns/', {
    partyField: 'vendorId', partyLabel: 'vendor', numberField: 'returnNumber',
  }),

  paymentIns: {
    path: '/sales/payments/',
    toApi: (p) => {
      let mode = p.mode || 'Cash';
      const mLow = String(mode).toLowerCase();
      if (mLow.includes('wire') || mLow.includes('bank') || mLow.includes('transfer')) mode = 'Bank';
      else if (mLow.includes('upi')) mode = 'UPI';
      else if (mLow.includes('cheque') || mLow.includes('check')) mode = 'Cheque';
      else if (mLow.includes('card')) mode = 'Card';
      else if (mLow.includes('cash')) mode = 'Cash';

      return compact({
        customerId: serverRef(p.customerId || p.partyId),
        date: isoOut(p.date) || isoOut('Today'),
        amount: num(p.amount),
        mode,
        paymentType: p.paymentType || 'WITH_BILL',
        bankAccountId: p.bankAccountId || undefined,
        referenceNumber: p.reference || p.referenceNumber || undefined,
        description: p.description || undefined,
        notes: p.notes || undefined,
        invoiceId: serverRef(p.invoiceId || p.linkedInvoiceId),
        salesOrderId: serverRef(p.salesOrderId || p.linkedSalesOrderId),
        proformaInvoiceId: serverRef(p.proformaInvoiceId || p.linkedProformaInvoiceId),
      });
    },
    fromApi: (row) => ({
      ...row,
      date: displayIn(row.date),
      customer: row.customerName,
      reference: row.referenceNumber,
      paymentType: row.paymentType || 'WITH_BILL',
      invoiceId: row.invoiceId,
      salesOrderId: row.salesOrderId,
      salesOrderNumber: row.salesOrderNumber,
      proformaInvoiceId: row.proformaInvoiceId,
      proformaInvoiceNumber: row.proformaInvoiceNumber,
      _synced: true,
    }),
  },
  cashPaymentReceipts: {
    path: '/sales/cash-receipts/',
    toApi: (r) => compact({
      customerId: r.customerId || r.partyId,
      date: isoOut(r.date) || isoOut('Today'),
      amount: num(r.amount),
      paymentMode: r.paymentMode || r.mode || 'Cash',
      referenceNumber: r.referenceNumber || r.reference || undefined,
      description: r.description || undefined,
      notes: r.notes || undefined,
      invoiceId: r.invoiceId || undefined,
    }),
    fromApi: (row) => ({
      ...row,
      date: displayIn(row.date),
      customer: row.customerName,
      reference: row.referenceNumber,
      paymentMode: row.paymentMode || 'Cash',
      invoiceId: row.invoiceId || row.invoice || undefined,
      invoiceNumber: row.invoiceNumber || row.invoice_number || undefined,
      _synced: true,
    }),
  },
  paymentOuts: {
    path: '/purchase/payments/',
    toApi: (p) => compact({
      vendorId: serverRef(p.vendorId || p.partyId),
      date: isoOut(p.date) || isoOut('Today'),
      amount: num(p.amount),
      mode: p.mode || 'Bank Wire',
      bankAccountId: p.bankAccountId || undefined,
      reference_number: p.reference || p.referenceNumber || undefined,
      referenceNumber: p.reference || p.referenceNumber || undefined,
      notes: p.notes || undefined,
      billId: serverRef(p.billId || p.linkedBillId),
      bill_id: serverRef(p.billId || p.linkedBillId),
      poId: serverRef(p.poId || p.purchaseOrderId),
      paymentType: p.paymentType || undefined,
      // Instrument details (cheque / UPI / bank) for the payment voucher.
      chequeNumber: p.chequeNumber || undefined,
      chequeDate: isoOut(p.chequeDate),
      bankName: p.bankName || undefined,
      bankDetails: p.bankDetails || undefined,
      upiId: p.upiId || undefined,
      // TDS spec Module 6: deduct TDS on this payment / advance.
      tds: p.tds && p.tds.apply ? p.tds : undefined,
    }),
    fromApi: (row) => {
      const allocatedAmt = num(row.allocatedAmount ?? row.allocated_amount);
      const unallocatedAmt = num(row.unallocatedAmount ?? row.unallocated_amount);
      const isAdvance = row.paymentType === 'Advance' || (unallocatedAmt > 0 && allocatedAmt === 0 && !row.billId && !row.billNumber);
      return {
        ...row,
        date: displayIn(row.date),
        vendor: row.vendorName || row.vendor || '',
        vendorId: row.vendorId || row.partyId || undefined,
        reference: row.referenceNumber || row.reference_number || row.reference || '',
        referenceNumber: row.referenceNumber || row.reference_number || row.reference || '',
        paymentNumber: row.paymentNumber || row.payment_number || row.voucherNumber || undefined,
        voucherNumber: row.paymentNumber || row.payment_number || row.voucherNumber || row.id,
        amount: num(row.amount),
        allocatedAmount: allocatedAmt,
        unallocatedAmount: unallocatedAmt,
        billId: row.billId || row.bill_id || undefined,
        billNumber: row.billNumber || row.bill_number || undefined,
        poNumber: row.poNumber || row.po_number || undefined,
        paymentType: isAdvance ? 'Advance' : (row.advanceApplied ? 'Adv. Applied' : (row.paymentType || 'Final')),
        advanceApplied: Boolean(row.advanceApplied),
        _synced: true,
      };
    },
  },
  expenses: {
    path: '/purchase/expenses/',
    toApi: (e) => compact({
      date: isoOut(e.date) || isoOut('Today'),
      categoryId: e.categoryId || undefined,
      category: e.category || undefined,
      vendorId: e.vendorId || undefined,
      amount: num(e.amount),
      taxAmount: e.taxAmount !== undefined ? num(e.taxAmount) : undefined,
      paymentMode: e.paymentMode || e.paidVia || e.mode || undefined,
      bankAccountId: e.bankAccountId || undefined,
      description: e.description || e.notes || undefined,
      referenceNumber: e.reference || e.referenceNumber || undefined,
      // Free-text payee: the server links it to a matching party or keeps it on the notes.
      payee: e.payee || undefined,
      attachmentIds: e.attachmentIds && e.attachmentIds.length ? e.attachmentIds : undefined,
      status: e.status === 'Draft' ? 'Draft' : undefined,
      submitForApproval: e.submitForApproval ? true : undefined,
    }),
    fromApi: (row) => ({
      ...row,
      expenseNumber: row.expense_number || row.expenseNumber || row.id,
      category: row.categoryName || row.category || 'General',
      payee: row.vendorName || row.partyName || row.payee || '',
      paidVia: row.payment_mode || row.paymentMode || row.paidVia || 'Corporate Card',
      date: displayIn(row.date || row.expense_date),
      amount: num(row.amount),
      _synced: true,
    }),
  },

  // ── the rest of the ERP state, which the registry used not to cover ───────

  transfers: {
    path: '/inventory/transfers/',
    toApi: (t) => compact({
      sourceLocationId: t.sourceLocationId || t.fromLocationId || t.sourceLocation || t.fromLocation || undefined,
      destLocationId: t.destLocationId || t.toLocationId || t.destLocation || t.toLocation || undefined,
      fromLocationId: t.sourceLocationId || t.fromLocationId || t.sourceLocation || t.fromLocation || undefined,
      toLocationId: t.destLocationId || t.toLocationId || t.destLocation || t.toLocation || undefined,
      date: isoOut(t.date),
      notes: t.notes || undefined,
      status: t.status || undefined,
      // "Dispatched Operator" -- the BY column of the transfer log (HIGH-07).
      shippedBy: t.shippedBy || undefined,
      items: (t.items || t.lineItems) ? (t.items || t.lineItems).map(lineToApi) : undefined,
      lineItems: (t.items || t.lineItems) ? (t.items || t.lineItems).map(lineToApi) : undefined,
    }),
    fromApi: (row) => ({
      ...row,
      date: displayIn(row.date),
      sourceLocationId: row.sourceLocationId,
      destLocationId: row.destLocationId,
      sourceLocation: row.sourceLocation || row.from_location?.name,
      destLocation: row.destLocation || row.to_location?.name,
      items: row.items || [],
      _synced: true,
    }),
  },

  // Hidden: Service Usage out of scope; backend route commented out -- restore by uncommenting this entry.
  // serviceUsages: {
  //   path: '/inventory/service-usage/',
  //   toApi: (u) => compact({
  //     itemId: u.itemId || undefined,
  //     date: isoOut(u.date),
  //     quantity: num(u.quantity ?? u.qty),
  //     reference: u.reference || undefined,
  //     notes: u.notes || undefined,
  //   }),
  //   fromApi: (row) => ({ ...row, date: displayIn(row.date), _synced: true }),
  // },

  // WAC valuation rows (GET /inventory/valuation/). The layer-wise ageing
  // screen reads its cost layers straight from /inventory/valuation/layers/.
  valuationItems: {
    path: '/inventory/valuation/',
    fromApi: (row) => ({ ...row, _synced: true }),
  },

  monthEndAudits: {
    path: '/inventory/audits/',
    toApi: (a) => compact({
      period: a.period || undefined,
      locationId: a.locationId || undefined,
      status: a.status || undefined,
      notes: a.notes || undefined,
    }),
    fromApi: (row) => ({ ...row, _synced: true }),
  },

  inventoryMovements: {
    path: '/inventory/movements/',
    fromApi: (row) => ({ ...row, date: displayIn(row.date), _synced: true }),
  },

  // Hidden: Faulty Parts out of scope; backend route commented out -- restore by uncommenting this entry.
  // faultyParts: {
  //   path: '/inventory/faulty-parts/',
  //   toApi: (f) => compact({
  //     itemId: f.itemId || undefined,
  //     quantity: num(f.quantity ?? f.qty),
  //     reason: f.reason || undefined,
  //     status: f.status || undefined,
  //     reportedOn: isoOut(f.reportedOn || f.date),
  //   }),
  //   fromApi: (row) => ({ ...row, reportedOn: displayIn(row.reportedOn), _synced: true }),
  // },

  zoneRequests: {
    path: '/inventory/zone-requests/',
    toApi: (z) => compact({
      projectId: z.projectId || undefined,
      stageId: z.stageId || undefined,
      itemTypeId: z.itemTypeId || undefined,
      categoryId: z.categoryId || undefined,
      itemId: z.itemId || undefined,
      qty: num(z.qty ?? z.quantity),
      quantity: num(z.qty ?? z.quantity),
      zoneLocationId: z.zoneLocationId || z.locationId || undefined,
      target_sector: z.targetSector || z.zone || undefined,
      status: z.status || undefined,
      notes: z.notes || undefined,
      reject_reason: z.rejectReason || z.reject_reason || undefined,
      // HIGH-08: a spare part that is not in the catalog travels as its own
      // fields; the server no longer maps it onto some catalog item.
      customPartName: (!z.itemId && z.customPartName) ? z.customPartName : undefined,
      customQty: (!z.itemId && z.customPartName) ? num(z.qty ?? z.quantity) : undefined,
      customUom: (!z.itemId && z.customPartName) ? (z.uom || undefined) : undefined,
      lines: z.lines || (z.itemId ? [{ itemId: z.itemId, qty: num(z.qty ?? z.quantity) }] : undefined),
    }),
    fromApi: (row) => {
      const line = row.lines?.[0];
      const requestedAt = row.requestedAt || row.requested_at || row.createdAt || row.created_at;
      const categoryName = row.categoryName || row.category;
      const isCustom = !line?.itemId && !row.itemId && Boolean(row.customPartName);
      const isCatReq = !isCustom && !line?.itemId && !row.itemId && Boolean(categoryName);
      return {
        ...row,
        requestNumber: row.request_number || row.requestNumber,
        requestType: row.requestType || (isCatReq ? 'Category' : 'Part'),
        requestedBy: row.requestedBy || row.requested_by_name || 'System User',
        avatarInitials: (row.requestedBy || row.requested_by_name || 'SU')
          .split(' ')
          .filter(Boolean)
          .map((n) => n[0])
          .join('')
          .substring(0, 2)
          .toUpperCase(),
        product: line?.product || row.product || (isCustom ? row.customPartName : (isCatReq ? `${categoryName} (Category Requisition)` : 'Part Item')),
        sku: line?.sku || row.sku || (isCatReq ? 'CAT-REQ' : (isCustom ? 'SPARE-REQ' : '')),
        itemId: line?.itemId || row.itemId || '',
        qty: Number(line?.qty ?? row.qty ?? row.customQty ?? 1),
        uom: row.uom || row.customUom || 'Pcs',
        warehouseStock: Number(line?.warehouseStock ?? row.warehouseStock ?? 0),
        zone: row.zone || 'Central Warehouse',
        projectId: row.projectId || row.project,
        projectCode: row.projectCode,
        projectName: row.projectName,
        stageId: row.stageId || row.project_stage,
        stageName: row.stageName,
        itemTypeId: row.itemTypeId || row.item_type || '',
        itemTypeName: row.itemTypeName || '',
        categoryId: row.categoryId || row.category,
        category: categoryName || 'General',
        rejectReason: row.rejectReason || row.reject_reason || '',
        // BUG-093: the API is camelCase (`requestedAt`), so reading
        // `requested_at` always missed and every row said "Submitted recently".
        date: displayIn(row.date) || displayIn(requestedAt) || '',
        submittedAt: requestedAt
          ? `${formatDateDDMMYYYY(requestedAt)}, ${new Date(requestedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`
          : (displayIn(row.date) || ''),
        _synced: true,
      };
    },
  },

  bankAccounts: {
    path: '/accounts/bank-accounts/',
    toApi: (b) => compact({
      name: b.name || b.accountName,
      accountNumber: b.accountNumber || undefined,
      bankName: b.bankName || undefined,
      ifsc: b.ifsc || undefined,
      branch: b.branch || undefined,
      openingBalance: b.openingBalance !== undefined ? num(b.openingBalance) : undefined,
      isActive: b.isActive ?? undefined,
    }),
    fromApi: (row) => ({ ...row, _synced: true }),
  },

  journalEntries: {
    path: '/accounts/journal/',
    toApi: (j) => compact({
      entry_date: isoOut(j.date || j.entry_date || j.entryDate),
      date: isoOut(j.date || j.entry_date || j.entryDate),
      reference: j.reference || undefined,
      narration: j.narration || j.description || undefined,
      lines: j.lines || undefined,
      debitAccount: j.debitAccount || undefined,
      creditAccount: j.creditAccount || undefined,
      amount: j.amount !== undefined ? num(j.amount) : undefined,
      status: j.status || undefined,
    }),
    fromApi: (row) => ({
      ...row,
      entry_date: row.entry_date,
      date: displayIn(row.entry_date || row.date),
      _synced: true,
    }),
  },

  chartOfAccounts: {
    path: '/accounts/chart-of-accounts/',
    toApi: (a) => compact({
      code: a.code,
      name: a.name,
      type: a.type || undefined,
      parentId: a.parentId || undefined,
      isActive: a.isActive ?? undefined,
    }),
    fromApi: (row) => ({ ...row, _synced: true }),
  },

  bankTransfers: {
    path: '/accounts/transfers/',
    toApi: (t) => compact({
      fromAccountId: t.fromAccountId || t.fromAccount || undefined,
      toAccountId: t.toAccountId || t.toAccount || undefined,
      amount: t.amount !== undefined ? num(t.amount) : undefined,
      date: isoOut(t.date),
      reference: t.reference || undefined,
      notes: t.notes || undefined,
    }),
    fromApi: (row) => ({ ...row, date: displayIn(row.date), _synced: true }),
  },

  budgets: {
    path: '/accounts/budgets/',
    toApi: (b) => compact({
      accountId: b.accountId || b.account || undefined,
      category: b.category || undefined,
      departmentName: b.departmentName || b.department_name || b.department || undefined,
      periodStart: isoOut(b.periodStart || b.period_start || b.startDate),
      periodEnd: isoOut(b.periodEnd || b.period_end || b.endDate),
      amount: b.amount !== undefined ? num(b.amount) : undefined,
      alertThresholdPct: b.alertThresholdPct !== undefined ? num(b.alertThresholdPct) : (b.alert_threshold_pct !== undefined ? num(b.alert_threshold_pct) : undefined),
      notes: b.notes || undefined,
    }),
    fromApi: (row) => ({
      ...row,
      periodStart: displayIn(row.periodStart || row.period_start),
      periodEnd: displayIn(row.periodEnd || row.period_end),
      _synced: true,
    }),
  },
};

/** Every key the pull step knows how to load, in dependency order. */
export const PULL_ORDER = [
  'itemTypes', 'categories', 'materialGrades', 'units', 'items',
  'parties', 'customers', 'vendors',
];

// ── transport ───────────────────────────────────────────────────────────────


/** One key per create attempt; `randomUUID` needs a secure context. */
function newIdempotencyKey() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `idem-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/**
 * Load one collection. Returns `null` (not `[]`) when the read fails, so the
 * caller can tell "the server has nothing" from "the server did not answer"
 * and leave the existing rows alone in the second case.
 */
export async function pullResource(key, query = {}) {
  const resource = RESOURCES[key];
  if (!resource) return null;
  try {
    const rows = await getAllPages(resource.pullPath || resource.path, query);
    return rows.map(resource.fromApi || ((r) => r));
  } catch (err) {
    console.warn(`[backendSync] pull ${key} failed:`, err?.message || err);
    return null;
  }
}

/**
 * `GET /settings/company-profile/` — a single object, not a collection.
 *
 * Carries the tenant's currency, which decides how every amount on screen is
 * formatted (api.md §1.6), and the state that drives the CGST+SGST vs IGST
 * split on printed documents.
 */
export async function pullCompanyProfile() {
  if (!isBackendEnabled()) return null;
  try {
    const row = await api.get('/settings/company-profile/');
    if (!row) return null;
    const address = row.address || {};
    return {
      name: row.tradeName || row.legalName || '',
      legalName: row.legalName || '',
      // Display (brand) name shown in the app shell; falls back to the legal name.
      tradeName: row.tradeName || '',
      gstin: row.gstin || '',
      pan: row.pan || '',
      // The letterhead wants one line; the API stores the parts.
      address: [address.line1, address.line2, address.city, address.state, address.pincode]
        .filter(Boolean).join(', '),
      addressParts: address,
      state: row.state || address.state || '',
      stateCode: row.stateCode || '',
      phone: row.phone || '',
      email: row.email || '',
      currency: row.currency || 'INR',
      // The printed letterpad: logo, authorised signature and website.
      website: row.website || '',
      logo: resolveFileUrl(row.logo || ''),
      signature: resolveFileUrl(row.signature || ''),
      // What tax documents still need (state, GSTIN, PAN) -- drives the
      // "complete your company profile" warning.
      isComplete: row.isComplete !== false,
      missingFields: row.missingFields || {},
    };
  } catch (err) {
    console.warn('[backendSync] pull company profile failed:', err?.message || err);
    return null;
  }
}

/**
 * `POST /settings/reset-demo-data/` — erase this tenant's business data on the
 * server. Nothing is re-seeded: every screen starts empty afterwards.
 */

/**
 * `PATCH /settings/company-profile/` — persist company legal entity, GSTIN, PAN,
 * phone, and address to backend.
 */
export async function pushCompanyProfile(profile) {
  if (!isBackendEnabled() || !profile) return profile;
  try {
    const payload = {};
    if (profile.name || profile.legalName) {
      payload.legal_name = profile.legalName || profile.name;
      payload.trade_name = profile.tradeName || profile.name || profile.legalName;
    }
    // Client branding: the uploaded company logo (null removes it).
    if (profile.logoFileId !== undefined) payload.logoFileId = profile.logoFileId;
    if (profile.gstin !== undefined) payload.gstin = profile.gstin;
    if (profile.pan !== undefined) payload.pan = profile.pan;
    // The state decides CGST+SGST vs IGST on every document.
    if (profile.state !== undefined) payload.state = profile.state;
    if (profile.phone !== undefined) payload.phone = profile.phone;
    if (profile.email !== undefined) payload.email = profile.email;
    if (profile.currency) {
      const match = String(profile.currency).match(/^[A-Z]{3}/);
      payload.currency = match ? match[0] : String(profile.currency).slice(0, 3);
    }
    if (profile.address !== undefined) {
      payload.address = typeof profile.address === 'string'
        ? { line1: profile.address }
        : profile.address;
    }
    const row = await api.patch('/settings/company-profile/', payload);
    return row;
  } catch (err) {
    console.warn('[backendSync] push company profile failed:', err?.message || err);
    // The caller shows the server's field errors (invalid GSTIN, state
    // mismatch); swallowing them made a rejected save look successful.
    throw err;
  }
}

export async function resetTenantData() {
  // Development builds only: the server also refuses (404) outside a local
  // DEBUG + ALLOW_DEMO_RESET setup. Production bundles drop the call entirely.
  if (!import.meta.env.DEV) {
    throw new Error('Resetting data is not available.');
  }
  return api.post('/settings/reset-demo-data/');
}

/**
 * Load everything the registry covers. Failures are per-collection.
 *
 * Thirty collections sent at once is a burst no development server needs to
 * face, and the browser would queue most of them anyway, so this keeps a small
 * number in flight and works through the rest as they land.
 */
export async function pullAll(keys = PULL_ORDER) {
  const settled = await mapWithLimit(
    keys,
    async (key) => [key, await pullResource(key)],
  );
  return Object.fromEntries(settled.filter(([, rows]) => rows !== null));
}

/**
 * Create `record` on the server and return the server's version of it.
 *
 * Resolves to `null` when there is no session — the caller keeps its local
 * record and the app stays usable. A server *rejection* throws, because a
 * document the server refused must not look saved.
 */
export async function pushCreate(key, record, { idempotencyKey } = {}) {
  const resource = RESOURCES[key];
  if (!resource || !isBackendEnabled()) return null;
  // A fresh key per attempt. Its job is to make the client's own retry of a
  // timed-out POST safe (api.md §1.8), not to deduplicate two deliberate
  // creates — deriving it from the local id would reject a legitimate second
  // document whenever an id got reused (mock rows have fixed ones).
  const body = await api.post(resource.path, resource.toApi(record), {
    idempotencyKey: idempotencyKey || newIdempotencyKey(),
  });
  return resource.fromApi ? resource.fromApi(body) : body;
}

export async function pushUpdate(key, id, updates) {
  const resource = RESOURCES[key];
  if (!resource || !isBackendEnabled() || !isServerId(id)) return null;
  const payload = resource.toApi(updates, { partial: true });
  (resource.omitOnUpdate || []).forEach((field) => delete payload[field]);
  if (!payload || Object.keys(payload).length === 0) return null;
  const body = await api.patch(`${resource.path}${id}/`, payload);
  return resource.fromApi ? resource.fromApi(body) : body;
}

export async function pushDelete(key, id) {
  const resource = RESOURCES[key];
  if (!resource || !isBackendEnabled() || !isServerId(id)) return null;
  await api.delete(`${resource.path}${id}/`);
  return true;
}

export async function pushAction(key, id, action, data = {}) {
  const resource = RESOURCES[key];
  if (!resource || !isBackendEnabled() || !isServerId(id)) return null;
  const body = await api.post(`${resource.path}${id}/${action}/`, data);
  return resource.fromApi ? resource.fromApi(body) : body;
}

/**
 * Run a pipeline conversion on the server (`POST /sales/quotations/{id}/convert-to-order/`
 * and friends). The reply is the *new* document, so it is read with the target
 * collection's mapping. The server does the numbering, links the two documents
 * (header and, for orders, line by line) and moves the source on, in one
 * transaction — which is why this is used instead of creating the target anew.
 */
export async function pushConvert(sourceKey, id, action, targetKey, data = {}) {
  const source = RESOURCES[sourceKey];
  const target = RESOURCES[targetKey];
  if (!source || !target || !isBackendEnabled() || !isServerId(id)) return null;
  const body = await api.post(`${source.path}${id}/${action}/`, data);
  return target.fromApi ? target.fromApi(body) : body;
}

/**
 * Server ids are UUIDs. Anything else is a local `inv-1758…` placeholder that
 * was never persisted — updating or deleting it over HTTP would 404.
 */
export function isServerId(id) {
  return typeof id === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

/** A human-readable reason for a failed push, for the toast. */
export function describeError(err) {
  if (err instanceof ApiError) {
    const fieldErrors = err.payload?.field_errors;
    if (fieldErrors && typeof fieldErrors === 'object') {
      const [field, messages] = Object.entries(fieldErrors)[0] || [];
      if (field) return `${field}: ${[].concat(messages)[0]}`;
    }
    return err.message;
  }
  return err?.message || 'Could not reach the server';
}
