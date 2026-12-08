import React, { useState, useEffect } from 'react';
import { X, ArrowDownLeft, ArrowUpRight, AlertTriangle, Layers, Sliders, ShieldCheck, Award, QrCode, Eye, Package } from 'lucide-react';
import { useERP } from '../../context/ERPContext';
import { formatDisplayDate, formatWarrantyPeriod, getWarrantyStatusStyle } from '../../utils/warrantyUtils';
import { WarrantyCardModal } from './WarrantyCardModal';
import ImagePreviewModal from './ImagePreviewModal';
// Display unit without double-pluralizing ("Pcs" -> "Pcs", "Unit" -> "Units").
const pluralizeUom = (uom) => {
    if (!uom) return '';
    return /s$/i.test(uom) ? uom : `${uom}s`;
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// "SalesInvoice" / "sales_invoice" -> "Sales Invoice"
const humanizeDocType = (t) => String(t || '')
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
// Source / Reference cell: document label + human doc number; never a raw id.
const formatSourceRef = (m) => {
    const docType = humanizeDocType(m.sourceDocumentType || m.referenceType);
    const rawNo = m.referenceNumber || m.sourceDocumentNumber || '';
    const docNo = rawNo && !UUID_RE.test(String(rawNo)) ? rawNo : '';
    if (docType && docNo) return `${docType} ${docNo}`;
    return docNo || docType || '—';
};
export const ItemStockDetailModal = ({ item, isOpen, onClose, }) => {
    const { calculateItemStock, getItemMovements, adjustItemStock, formatCurrency, warranties = [], getWarrantyBySerial, showToast, locations = [] } = useERP();
    const [showAdjust, setShowAdjust] = useState(false);
    const [adjAmount, setAdjAmount] = useState(0);
    const [adjReason, setAdjReason] = useState('Cycle Count Verification');
    const [previewWarrantyCard, setPreviewWarrantyCard] = useState(null);
    const [previewImage, setPreviewImage] = useState(false);
    // UX only: Esc dismisses. Hooks before early return to keep order stable.
    useEffect(() => {
        if (!isOpen) return;
        const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [isOpen, onClose]);
    if (!isOpen)
        return null;
    const stock = calculateItemStock(item.id);
    const movements = getItemMovements(item.id);
    const locationRef = item.locationId || item.defaultLocationId;
    const primaryLocation = item.location
        || item.locationName
        || (locationRef ? locations.find((l) => l.id === locationRef)?.name : '')
        // No default set on the item: name the location its stock moves through most.
        || (() => {
            const counts = {};
            movements.forEach((m) => {
                const name = m.locationName || m.location;
                if (name) counts[name] = (counts[name] || 0) + 1;
            });
            return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
        })()
        || '—';
    const handleApplyAdjustment = (e) => {
        e.preventDefault();
        if (adjAmount === 0)
            return;
        if (stock.onHand + adjAmount < 0) {
            showToast?.(`Cannot adjust stock below zero. Current physical on-hand quantity is ${stock.onHand}.`);
            return;
        }
        adjustItemStock(item.id, adjAmount, false, adjReason);
        setShowAdjust(false);
        setAdjAmount(0);
    };
    const getMovementTypeBadge = (type, qty) => {
        switch (type) {
            case 'PURCHASE':
                return (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                        <ArrowDownLeft className="w-3 h-3"/> Purchase In (GRN)
                    </span>
                );
            case 'OPENING_STOCK':
                return (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded-full border border-emerald-300">
                        <ArrowDownLeft className="w-3 h-3"/> Opening Stock
                    </span>
                );
            case 'SALE':
                return (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 bg-blue-50 px-2 py-0.5 rounded-full border border-blue-200">
                        <ArrowUpRight className="w-3 h-3"/> Sales Dispatch (DC)
                    </span>
                );
            case 'SALES_RETURN':
                return (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-700 bg-teal-50 px-2 py-0.5 rounded-full border border-teal-200">
                        <ArrowDownLeft className="w-3 h-3"/> Customer Return
                    </span>
                );
            case 'RETURN_CANCELLATION':
                return (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-700 bg-rose-50 px-2 py-0.5 rounded-full border border-rose-200">
                        <ArrowUpRight className="w-3 h-3"/> Return Reversal
                    </span>
                );
            case 'PURCHASE_RETURN':
                return (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200">
                        <ArrowUpRight className="w-3 h-3"/> Vendor Return
                    </span>
                );
            case 'TRANSFER_IN':
            case 'TRANSFER_OUT':
                return (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-purple-700 bg-purple-50 px-2 py-0.5 rounded-full border border-purple-200">
                        <Layers className="w-3 h-3"/> {type.replace('_', ' ')}
                    </span>
                );
            case 'FAULTY':
            case 'SCRAP':
                return (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-700 bg-rose-50 px-2 py-0.5 rounded-full border border-rose-200">
                        <AlertTriangle className="w-3 h-3"/> {type === 'SCRAP' ? 'Scrap Write-off' : 'Faulty Defect'}
                    </span>
                );
            case 'PRODUCTION_ISSUE':
            case 'BOM_CONSUME':
                return (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-orange-700 bg-orange-50 px-2 py-0.5 rounded-full border border-orange-200">
                        Production Issue
                    </span>
                );
            case 'PRODUCTION_RETURN':
                return (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-sky-700 bg-sky-50 px-2 py-0.5 rounded-full border border-sky-200">
                        Production Return
                    </span>
                );
            case 'PRODUCTION_RECEIPT':
                return (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                        Finished Goods Receipt
                    </span>
                );
            case 'SERVICE_USAGE':
            case 'ZONE_ISSUE':
            case 'MATERIAL_ISSUE':
                return (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-orange-700 bg-orange-50 px-2 py-0.5 rounded-full border border-orange-200">
                        Internal Material Issue
                    </span>
                );
            case 'ADJUSTMENT':
                return (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded-full border border-indigo-200">
                        {qty > 0 ? '+ Stock Adj' : '- Stock Adj'}
                    </span>
                );
            default:
                return (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-700 bg-slate-100 px-2 py-0.5 rounded-full">
                        {qty > 0 ? '+' : ''}{type}
                    </span>
                );
        }
    };
    return (<div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-200" role="dialog" aria-modal="true" aria-label={`${item.name} stock detail`}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-4xl max-h-[95vh] sm:max-h-[90vh] flex flex-col overflow-hidden border border-slate-200" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4 bg-slate-50">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-14 h-14 rounded-xl border border-slate-200 bg-white flex items-center justify-center overflow-hidden shrink-0 shadow-xs">
              {(item.imageUrl || item.image) ? (
                <button
                  type="button"
                  onClick={() => setPreviewImage(true)}
                  className="w-full h-full cursor-zoom-in focus:outline-none focus:ring-2 focus:ring-primary/50"
                  title={`View ${item.name} image`}
                  aria-label={`View ${item.name} image`}
                >
                  <img
                    src={item.imageUrl || item.image}
                    alt={item.name}
                    className="w-full h-full object-cover"
                    onError={(e) => {
                      e.currentTarget.style.display = 'none';
                      e.currentTarget.parentElement.nextElementSibling?.classList.remove('hidden');
                    }}
                  />
                </button>
              ) : null}
              <div className={`w-full h-full flex items-center justify-center text-slate-400 ${(item.imageUrl || item.image) ? 'hidden' : ''}`}>
                <Package className="w-7 h-7 text-slate-400" />
              </div>
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap lg:flex-nowrap items-center gap-3">
                <h3 className="text-lg font-bold text-slate-900 truncate">{item.name}</h3>
                <span className="font-mono text-xs font-semibold bg-blue-100 text-blue-800 px-2 py-0.5 rounded">
                  {item.sku}
                </span>
                <span className="text-xs text-slate-500 bg-white border border-slate-200 px-2 py-0.5 rounded-full">
                  {item.category}
                </span>
                {item.trackingMode === 'Batch' && item.batchNumber && (
                  <span className="text-xs font-mono font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 rounded">
                    Batch: {item.batchNumber}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-1">
                {[
                    `Primary Location: ${primaryLocation}`,
                    item.uom ? `UOM: ${item.uom}` : null,
                    item.reorderLevel !== undefined && item.reorderLevel !== null && item.reorderLevel !== ''
                        ? `Reorder Threshold: ${item.reorderLevel} ${pluralizeUom(item.uom)}`.trim()
                        : null,
                    item.expiryDate ? `Expiry: ${item.expiryDate}` : null,
                ].filter(Boolean).join(' • ')}
              </p>
            </div>
          </div>
          <button onClick={onClose} className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-200 transition-colors cursor-pointer shrink-0" aria-label="Close stock detail">
            <X className="w-5 h-5"/>
          </button>
        </div>

        {/* Content Body */}
        <div className="p-4 sm:p-6 overflow-y-auto space-y-6 flex-1">
          {/* Stock Metrics Bar */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5">
              <span className="text-xs text-slate-500 font-medium">Physical On Hand</span>
              <p className="text-2xl font-bold font-mono text-slate-900 mt-1">
                {stock.onHand} <span className="text-xs font-normal text-slate-400">{pluralizeUom(item.uom)}</span>
              </p>
            </div>
            <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3.5">
              <span className="text-xs text-emerald-700 font-medium flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5"/> Available to Sell
              </span>
              <p className="text-2xl font-bold font-mono text-emerald-800 mt-1">
                {stock.available} <span className="text-xs font-normal text-emerald-600">{pluralizeUom(item.uom)}</span>
              </p>
            </div>
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5">
              <span className="text-xs text-amber-700 font-medium">SO Reserved</span>
              <p className="text-2xl font-bold font-mono text-amber-800 mt-1">
                {stock.reserved} <span className="text-xs font-normal text-amber-600">{pluralizeUom(item.uom)}</span>
              </p>
            </div>
            <div className="bg-rose-50 border border-rose-200 rounded-xl p-3.5">
              <span className="text-xs text-rose-700 font-medium">Defective / Damaged</span>
              <p className="text-2xl font-bold font-mono text-rose-800 mt-1">
                {stock.damaged} <span className="text-xs font-normal text-rose-600">{pluralizeUom(item.uom)}</span>
              </p>
            </div>
          </div>

          {/* Quick Stock Adjustment Trigger */}
          <div className="flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 lg:gap-0 bg-slate-50 p-4 rounded-xl border border-slate-200">
            <div>
              <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider">Physical Inventory Adjustment</h4>
              <p className="text-xs text-slate-500 mt-0.5">Need to record cycle count discrepancy or write-off?</p>
            </div>
            <button onClick={() => setShowAdjust(!showAdjust)} className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 rounded-lg shadow-sm transition-colors cursor-pointer">
              <Sliders className="w-3.5 h-3.5"/>
              {showAdjust ? 'Cancel Adjustment' : 'Adjust Stock Quantity'}
            </button>
          </div>

          {showAdjust && (<form onSubmit={handleApplyAdjustment} className="bg-blue-50/50 border border-blue-200 p-4 rounded-xl space-y-3 animate-in fade-in duration-150">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Quantity Delta (+ Add / - Subtract)
                  </label>
                  <input type="number" value={adjAmount} onChange={(e) => setAdjAmount(Number(e.target.value))} placeholder="e.g. +5 or -2" className="w-full text-xs font-mono font-semibold bg-white border border-slate-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 focus:outline-none" required/>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Adjustment Reason / Reference
                  </label>
                  <input type="text" value={adjReason} onChange={(e) => setAdjReason(e.target.value)} placeholder="Cycle count, damaged write-off..." className="w-full text-xs bg-white border border-slate-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 focus:outline-none" required/>
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setShowAdjust(false)} className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-200 rounded-lg cursor-pointer">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-sm cursor-pointer">
                  Confirm & Post to Ledger
                </button>
              </div>
            </form>)}

          {/* Warranty Policy & Physical Asset Registry Section */}
          <div className="bg-gradient-to-r from-emerald-50/60 to-teal-50/60 border border-emerald-200 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 lg:gap-0">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-emerald-600" />
                <div>
                  <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                    Equipment Warranty Policy & Asset Registry
                  </h4>
                  <p className="text-[11px] text-slate-500">
                    Product Master default coverage & active serial number registry
                  </p>
                </div>
              </div>
              <span className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${
                item.warrantyApplicable !== false
                  ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                  : 'bg-slate-100 text-slate-600 border-slate-200'
              }`}>
                {item.warrantyApplicable !== false ? 'Warranty Applicable' : 'No Warranty Policy'}
              </span>
            </div>

            {item.warrantyApplicable !== false ? (
              <div className="space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-white p-3 rounded-lg border border-emerald-100 text-xs">
                  <div>
                    <span className="text-[11px] text-slate-400 font-semibold uppercase">Standard Warranty</span>
                    <p className="font-bold text-emerald-700">{formatWarrantyPeriod(item.warrantyPeriod || 3, item.warrantyUnit || 'Years')}</p>
                  </div>
                  <div>
                    <span className="text-[11px] text-slate-400 font-semibold uppercase">Start Trigger</span>
                    <p className="font-medium text-slate-800">{item.warrantyStartEvent || 'Delivery (Challan Dispatch)'}</p>
                  </div>
                  <div>
                    <span className="text-[11px] text-slate-400 font-semibold uppercase">Manufacturer OEM</span>
                    <p className="font-medium text-slate-700">
                      {item.manufacturerWarrantyPeriod ? formatWarrantyPeriod(item.manufacturerWarrantyPeriod, item.manufacturerWarrantyUnit) : 'Included in Standard'}
                    </p>
                  </div>
                  <div>
                    <span className="text-[11px] text-slate-400 font-semibold uppercase">Coverage Type</span>
                    <p className="font-semibold text-blue-700">Company Customer Warranty</p>
                  </div>
                </div>

                {/* Serial Number Coverage Table */}
                {(item.trackingMode === 'Serial' || (item.serialNumbers && item.serialNumbers.length > 0)) && (
                  <div className="space-y-1.5 pt-1">
                    <span className="text-[11px] font-bold text-slate-600 uppercase tracking-wider block">
                      Physical Serial Numbers & Active Warranty Cards ({item.serialNumbers?.length || 0} units)
                    </span>
                    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
                      <table className="w-full min-w-[560px] lg:min-w-0 text-left text-xs">
                        <thead className="bg-slate-50 font-semibold text-slate-500 text-[11px] uppercase border-b border-slate-200">
                          <tr>
                            <th className="py-2 px-3">Serial #</th>
                            <th className="py-2 px-3">Warranty Card</th>
                            <th className="py-2 px-3">Customer / Consignee</th>
                            <th className="py-2 px-3">Coverage Status</th>
                            <th className="py-2 px-3 text-right">Validity</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {(item.serialNumbers || []).map((sn) => {
                            const wc = getWarrantyBySerial ? getWarrantyBySerial(sn) : null;
                            const statusStyle = wc ? getWarrantyStatusStyle(wc.coverageStatus) : null;
                            return (
                              <tr key={sn} className="hover:bg-slate-50/60">
                                <td className="py-2 px-3 font-mono font-bold text-slate-900 flex items-center gap-1">
                                  <QrCode size={11} className="text-blue-600" />
                                  {sn}
                                </td>
                                <td className="py-2 px-3">
                                  {wc ? (
                                    <button
                                      type="button"
                                      onClick={() => setPreviewWarrantyCard(wc)}
                                      className="font-mono text-[11px] font-bold text-emerald-700 hover:underline flex items-center gap-1 cursor-pointer"
                                    >
                                      <Award size={12} className="text-emerald-600" />
                                      {wc.cardNumber}
                                    </button>
                                  ) : (
                                    <span className="text-slate-400 font-mono text-[11px]">Unissued (In Warehouse)</span>
                                  )}
                                </td>
                                <td className="py-2 px-3 text-slate-700">
                                  {wc ? wc.customerName : <span className="text-slate-400 italic">Available Stock</span>}
                                </td>
                                <td className="py-2 px-3">
                                  {wc ? (
                                    <span className={`inline-block text-[11px] font-bold px-2 py-0.5 rounded-full border ${statusStyle.bg}`}>
                                      {statusStyle.label}
                                    </span>
                                  ) : (
                                    <span className="inline-block text-[11px] font-semibold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full">
                                      Not Activated
                                    </span>
                                  )}
                                </td>
                                <td className="py-2 px-3 text-right font-mono text-[11px] text-slate-600">
                                  {wc ? `${formatDisplayDate(wc.startDate)} — ${formatDisplayDate(wc.expiryDate)}` : `${item.warrantyPeriod || 3} ${item.warrantyUnit || 'Years'} (on dispatch)`}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-500 italic">
                Standard consumable / non-warranted item.
              </p>
            )}
          </div>

          {/* Movement Audit History Table */}
          <div className="space-y-3">
            <div className="flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 lg:gap-0">
              <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                Inventory Movement Audit Ledger ({movements.length} events)
              </h4>
              <span className="text-[11px] text-slate-400">Strict chronological order</span>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full min-w-[640px] lg:min-w-0 text-left text-xs text-slate-600">
                <thead className="bg-slate-50 uppercase font-semibold text-slate-500 tracking-wider border-b border-slate-200">
                  <tr>
                    <th className="py-2.5 px-3">Date</th>
                    <th className="py-2.5 px-3">Type</th>
                    <th className="py-2.5 px-3">Source / Reference</th>
                    <th className="py-2.5 px-3 text-right">Qty Change</th>
                    <th className="py-2.5 px-3">Warehouse / Location</th>
                    <th className="py-2.5 px-3 text-center">Status</th>
                    <th className="py-2.5 px-3">Details / Serials</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {movements.length === 0 ? (<tr>
                      <td colSpan={7} className="py-6 text-center text-slate-400">
                        No ledger movements recorded for this item yet.
                      </td>
                    </tr>) : (movements.map((m) => {
                      const isReversed = Boolean(m.isReversed || m.reversalMovementId || m.type === 'RETURN_CANCELLATION');
                      const sourceDoc = formatSourceRef(m);
                      return (
                        <tr key={m.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="py-2 px-3 text-slate-500 whitespace-nowrap">{m.date}</td>
                          <td className="py-2 px-3">{getMovementTypeBadge(m.type, m.quantity)}</td>
                          <td className="py-2 px-3 font-mono font-medium text-slate-800 text-[11px]">
                            {sourceDoc}
                          </td>
                          <td className={`py-2 px-3 text-right font-mono font-bold ${m.quantity > 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                            {m.quantity > 0 ? `+${m.quantity}` : m.quantity} <span className="text-[11px] font-normal text-slate-500">{m.uom || item.uom}</span>
                          </td>
                          <td className="py-2 px-3 text-slate-500 text-[11px]">{m.locationName || m.location || '—'}</td>
                          <td className="py-2 px-3 text-center">
                            <span className={`inline-block text-[11px] font-bold px-2 py-0.5 rounded-full ${
                              isReversed ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-800'
                            }`}>
                              {isReversed ? 'Reversed' : 'Posted'}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-slate-500 text-[11px] max-w-xs">
                            {m.serials && m.serials.length > 0 ? (
                              <span className="font-mono text-[11px] text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded border border-blue-200">
                                SN: {m.serials.join(', ')}
                              </span>
                            ) : m.notes || '-'}
                          </td>
                        </tr>
                      );
                    }))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-6 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 lg:gap-0">
          <div className="text-xs text-slate-500">
            Total Asset Value: <span className="font-mono font-bold text-slate-900">{formatCurrency(stock.onHand * (item.costPrice || item.unitCost || 0))}</span> (Cost: {formatCurrency(item.costPrice || item.unitCost || 0)} | Price: {formatCurrency(item.sellingPrice || 0)})
          </div>
          <button onClick={onClose} className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg shadow-sm transition-colors cursor-pointer">
            Close
          </button>
        </div>
      </div>

      {/* Customer Warranty Card Preview Modal */}
      {previewWarrantyCard && (
        <WarrantyCardModal
          isOpen={Boolean(previewWarrantyCard)}
          onClose={() => setPreviewWarrantyCard(null)}
          warrantyCard={previewWarrantyCard}
        />
      )}
      <ImagePreviewModal
        isOpen={previewImage}
        onClose={() => setPreviewImage(false)}
        src={item.imageUrl || item.image}
        title={item.name}
        subtitle={item.sku}
      />
    </div>);
};
