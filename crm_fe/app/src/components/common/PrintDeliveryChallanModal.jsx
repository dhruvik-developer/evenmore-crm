import React, { useEffect, useRef, useState } from 'react';
import { X, Printer, CheckCircle2, Truck, ShieldCheck, FileText, MapPin, Download, Loader2 } from 'lucide-react';
import { useERP } from '../../context/ERPContext';
import { addressBlockLines, companyInitial, joinNonEmpty } from './printLetterhead';
import { LetterpadBrand, LetterpadFooter } from './SalesLetterpad';
import { GstinNotSetNotice, resolvePrintTaxIdentity } from './printTaxIdentity';
import { lineSpecText, lineTotalWeight, formatKg } from '../../utils/salesLineMetal';
import { downloadElementAsPdf } from '../../services/exportUtils';
import { formatDateDDMMYYYY } from '../../utils/dateUtils';

// Letterpad (documents/sewen letter pad.pdf). The previous letterhead block is
// kept below, switched off -- flip this to restore it.
const USE_LEGACY_LETTERHEAD = false;

export const PrintDeliveryChallanModal = ({ isOpen, onClose, challan }) => {
    const { companyProfile, resolvePartyAddresses, salesOrders = [], invoices = [], items: masterItems = [], formatCurrency } = useERP();
    const sheetRef = useRef(null);
    const [downloading, setDownloading] = useState(false);
    const companyName = companyProfile?.name || '';
    const companyShort = companyInitial(companyName);
    // Owner decision 4: branch registration, else the company profile.
    const taxIds = resolvePrintTaxIdentity(challan, companyProfile, { side: 'sales' });
    const gstin = taxIds.ours.gstin;
    const pan = taxIds.ours.pan;
    const companyAddress = taxIds.ours.address;
    const phone = companyProfile?.phone || '';
    const taxLine = joinNonEmpty([gstin && `GSTIN: ${gstin}`, pan && `PAN: ${pan}`, phone && `Logistics Desk: ${phone}`]);
    useEffect(() => {
        if (!isOpen) return;
        const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [isOpen, onClose]);

    if (!isOpen || !challan) return null;

    const handlePrint = () => {
        window.print();
    };

    const handleDirectDownload = async () => {
        if (!sheetRef.current || downloading) return;
        setDownloading(true);
        try {
            await downloadElementAsPdf(sheetRef.current, `DeliveryChallan_${challan.challanNumber || 'Document'}.pdf`);
        } finally {
            setDownloading(false);
        }
    };

    const linkedOrder = salesOrders.find(
        (o) => (challan.salesOrderId && String(o.id) === String(challan.salesOrderId)) ||
               (challan.salesOrder && String(o.id) === String(challan.salesOrder)) ||
               (challan.sourceSalesOrderId && String(o.id) === String(challan.sourceSalesOrderId)) ||
               (challan.salesOrderNumber && String(o.orderNumber) === String(challan.salesOrderNumber)) ||
               (challan.linkedSo && (String(o.orderNumber) === String(challan.linkedSo) || String(o.id) === String(challan.linkedSo))) ||
               (challan.soRef && (String(o.orderNumber) === String(challan.soRef) || String(o.id) === String(challan.soRef)))
    );

    const linkedInv = invoices.find(
        (i) => (challan.id && (String(i.deliveryChallanId || i.deliveryChallan || '') === String(challan.id))) ||
               (challan.challanNumber && (i.deliveryChallanNumber === challan.challanNumber || i.deliveryChallan === challan.challanNumber)) ||
               (challan.salesInvoiceId && String(i.id) === String(challan.salesInvoiceId)) ||
               (challan.invoiceNumber && i.invoiceNumber === challan.invoiceNumber) ||
               (linkedOrder && (
                   (i.salesOrderId && String(i.salesOrderId) === String(linkedOrder.id)) ||
                   (i.salesOrder && String(i.salesOrder) === String(linkedOrder.id)) ||
                   (linkedOrder.orderNumber && (i.linkedSo === linkedOrder.orderNumber || i.salesOrderNumber === linkedOrder.orderNumber))
               ))
    );

    const formalInvoiceAmt = Number(
        linkedInv && (linkedInv.formalInvoiceAmount !== undefined || linkedInv.formal_invoice_amount !== undefined || linkedInv.total !== undefined)
            ? (linkedInv.formalInvoiceAmount ?? linkedInv.formal_invoice_amount ?? linkedInv.total)
            : (challan.formalInvoiceAmount ?? challan.formal_invoice_amount ?? linkedOrder?.formalInvoiceAmount ?? linkedOrder?.formal_invoice_amount ?? challan.amount ?? challan.total ?? 0)
    );

    const orderTotalSalesVal = Number(
        linkedOrder?.totalSalesValue ?? linkedOrder?.total_sales_value ?? linkedOrder?.total ?? linkedOrder?.subtotal ?? linkedOrder?.amount ?? challan.total ?? challan.amount ?? 0
    );
    const orderCashAmt = Number(
        linkedOrder?.cashAmount ?? linkedOrder?.cash_amount ?? challan.cashAmount ?? challan.cash_amount ?? 0
    );
    const orderFormalBase = linkedOrder?.formalBaseAmount !== undefined
        ? Number(linkedOrder.formalBaseAmount)
        : linkedOrder?.formal_base_amount !== undefined
            ? Number(linkedOrder.formal_base_amount)
            : (orderCashAmt > 0 && orderTotalSalesVal > 0)
                ? Math.max(0, orderTotalSalesVal - orderCashAmt)
                : (formalInvoiceAmt > 0 && orderTotalSalesVal > 0 && formalInvoiceAmt < orderTotalSalesVal)
                    ? Math.round((formalInvoiceAmt / 1.18) * 100) / 100
                    : orderTotalSalesVal;

    const formalScaleRatio = (orderTotalSalesVal > 0 && orderFormalBase > 0 && orderFormalBase < orderTotalSalesVal)
        ? (orderFormalBase / orderTotalSalesVal)
        : (formalInvoiceAmt > 0 && orderTotalSalesVal > 0 && formalInvoiceAmt < orderTotalSalesVal)
            ? (formalInvoiceAmt / orderTotalSalesVal)
            : (orderFormalBase === 0 ? 0 : 1);

    const items = challan.items || challan.lineItems || [];
    const totalUnits = items.reduce((sum, it) => sum + (Number(it.qty || it.dispatchedQty || it.quantity) || 1), 0);
    const soRef = challan.soRef || challan.salesOrderRef || challan.salesOrderNumber || challan.linkedSo || '';
    // Replaced (Sales upgrade §5): ship-to with full detail + the invoice address.
    // const consigneeAddress = addressLines(challan.shippingAddress
    //     || resolvePartyAddresses?.(challan.customerId, challan.customer)?.shipping);
    const consigneeAddress = addressBlockLines(challan.shippingAddress
        || resolvePartyAddresses?.(challan.customerId, challan.customer)?.shipping);
    const invoiceAddress = addressBlockLines(challan.billingAddress);

    const manifestLine = (it) => {
        const qty = Number(it.qty || it.dispatchedQty || it.quantity || 1);
        const invLine = (linkedInv?.items || linkedInv?.lineItems || linkedInv?.lines || []).find((ii) =>
            (it.itemId && (String(ii.itemId) === String(it.itemId) || String(ii.id) === String(it.id))) ||
            (it.itemSku && String(ii.itemSku || '').toLowerCase() === String(it.itemSku).toLowerCase()) ||
            (it.sku && (String(ii.sku || '').toLowerCase() === String(it.sku).toLowerCase() || String(ii.itemSku || '').toLowerCase() === String(it.sku).toLowerCase())) ||
            (it.name && String(ii.name || '').toLowerCase() === String(it.name).toLowerCase()) ||
            (it.itemName && (String(ii.itemName || '').toLowerCase() === String(it.itemName).toLowerCase() || String(ii.name || '').toLowerCase() === String(it.itemName).toLowerCase()))
        );
        const orderLine = (linkedOrder?.items || linkedOrder?.lineItems || []).find((oi) =>
            (it.itemId && (String(oi.itemId) === String(it.itemId) || String(oi.id) === String(it.salesOrderLineId || it.id))) ||
            (it.itemSku && String(oi.itemSku || '').toLowerCase() === String(it.itemSku).toLowerCase()) ||
            (it.sku && (String(oi.sku || '').toLowerCase() === String(it.sku).toLowerCase() || String(oi.itemSku || '').toLowerCase() === String(it.sku).toLowerCase())) ||
            (it.name && String(oi.name || '').toLowerCase() === String(it.name).toLowerCase()) ||
            (it.itemName && (String(oi.itemName || '').toLowerCase() === String(it.itemName).toLowerCase() || String(oi.name || '').toLowerCase() === String(it.itemName).toLowerCase()))
        );
        const discPct = Number(it.discount || invLine?.discount || orderLine?.discount || 0);
        const taxRate = Number(it.tax !== undefined ? it.tax : (it.tax_pct !== undefined ? it.tax_pct : (invLine?.tax ?? invLine?.tax_pct ?? orderLine?.tax ?? orderLine?.tax_pct ?? 18)));

        let base;
        if (it.formalAmount !== undefined && it.formalAmount !== null && it.formalAmount !== '') {
            base = Number(it.formalAmount);
        } else if (invLine && invLine.amount !== undefined && Number(invLine.amount) > 0) {
            // Already formal taxable base amount from the linked formal invoice
            base = Number(invLine.amount);
        } else if (invLine && invLine.formalAmount !== undefined && invLine.formalAmount !== null && invLine.formalAmount !== '') {
            base = Number(invLine.formalAmount);
        } else if (orderLine && orderLine.formalAmount !== undefined && orderLine.formalAmount !== null && orderLine.formalAmount !== '') {
            base = Number(orderLine.formalAmount);
        } else if (invLine && invLine.rate !== undefined && Number(invLine.rate) > 0) {
            // Rate from formal invoice is already the formal rate
            base = qty * Number(invLine.rate) * (1 - discPct / 100);
        } else if (it.originalRate !== undefined && Number(it.rate) < Number(it.originalRate)) {
            base = qty * Number(it.rate) * (1 - discPct / 100);
        } else if (orderLine && orderLine.originalRate !== undefined && Number(orderLine.rate) < Number(orderLine.originalRate)) {
            base = qty * Number(orderLine.rate) * (1 - discPct / 100);
        } else if (formalScaleRatio > 0 && formalScaleRatio < 1) {
            const rawRate = Number(orderLine?.rate ?? it.rate ?? 0);
            base = qty * rawRate * (1 - discPct / 100) * formalScaleRatio;
        } else {
            const rawRate = Number(it.rate ?? orderLine?.rate ?? 0);
            base = qty * rawRate * (1 - discPct / 100);
        }

        base = Math.round(base * 100) / 100;
        const gst = Math.round(base * taxRate) / 100;
        const total = Math.round((base + gst) * 100) / 100;

        return { qty, origRate: qty > 0 ? Math.round((base / qty) * 100) / 100 : 0, discPct, taxRate, base, gst, total };
    };

    const manifestLines = items.map(manifestLine);
    const manifestTotals = manifestLines.reduce(
        (acc, l) => ({ base: acc.base + l.base, gst: acc.gst + l.gst, total: acc.total + l.total }),
        { base: 0, gst: 0, total: 0 }
    );
    const displayFinalTotal = manifestTotals.total > 0 ? manifestTotals.total : formalInvoiceAmt;

    return (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto print:p-0 print:static print:bg-white print:backdrop-blur-none">
            <div className="bg-white rounded-2xl border border-slate-300 shadow-2xl max-w-4xl w-full my-auto overflow-hidden flex flex-col print:border-none print:shadow-none print:w-full print:max-w-none print:rounded-none">
                {/* Top Control Bar (Screen Only) */}
                <div className="bg-[#1F2E4A] text-white px-4 sm:px-6 py-3 flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 lg:gap-0 no-print shrink-0">
                    <div className="flex items-center gap-2">
                        <Truck className="w-4 h-4 text-blue-300" />
                        <span className="font-bold text-sm tracking-tight">
                            Official Delivery Challan & Waybill — {challan.challanNumber}
                        </span>
                    </div>
                    <div className="flex items-center gap-2">
                        <button
                            onClick={handlePrint}
                            className="px-4 py-2 bg-primary hover:bg-primary-dark text-white rounded-xl font-semibold text-xs flex items-center gap-1.5 transition-all active:scale-[0.99] cursor-pointer shadow-2xs"
                        >
                            <Printer size={14} />
                            Print
                        </button>
                        <button
                            onClick={onClose}
                            className="p-1.5 text-slate-300 hover:text-white rounded-lg hover:bg-white/10 transition cursor-pointer"
                            title="Close Preview"
                        >
                            <X size={18} />
                        </button>
                    </div>
                </div>

                <GstinNotSetNotice identity={taxIds} />

                {/* Printable Challan Sheet (A4 Proportion) */}
                <div className="overflow-x-auto p-2 sm:p-6 lg:p-0 print:p-0 print:overflow-visible">
                <div ref={sheetRef} className="p-8 sm:p-12 min-w-[720px] lg:min-w-0 print:min-w-0 text-slate-800 bg-white font-sans text-xs space-y-6 printable-document">
                    {/* Header / Letterhead */}
                    <div className="flex items-start justify-between border-b-2 border-slate-900 pb-6">
                        {USE_LEGACY_LETTERHEAD ? (
                        <div className="space-y-1">
                            <div className="flex items-center gap-2.5">
                                {companyShort && (
                                    <div className="w-9 h-9 rounded-lg bg-[#1F2E4A] text-white flex items-center justify-center font-bold text-lg font-mono">
                                        {companyShort}
                                    </div>
                                )}
                                <div>
                                    <h1 className="text-xl font-extrabold text-[#1F2E4A] tracking-tight uppercase">
                                        {companyName}
                                    </h1>
                                </div>
                            </div>
                            <div className="text-[11px] text-slate-500 space-y-0.5 pt-2">
                                {companyAddress && <p>{companyAddress}</p>}
                                {taxLine && <p>{taxLine}</p>}
                            </div>
                        </div>
                        ) : <LetterpadBrand company={taxIds.company} contactLabel="Dispatch" />}

                        {/* Challan Meta Block */}
                        <div className="text-right space-y-1">
                            <span className="inline-block px-3 py-1 bg-slate-900 text-white font-bold font-mono text-xs uppercase tracking-wider rounded">
                                DELIVERY CHALLAN & WAYBILL
                            </span>
                            <div className="pt-2 font-mono">
                                <p className="text-lg font-black text-slate-900">{challan.challanNumber}</p>
                                <p className="text-xs text-slate-600">
                                    Dispatch Date: <strong className="text-slate-900">{formatDateDDMMYYYY(challan.date || 'today')}</strong>
                                </p>
                                {soRef && (
                                    <p className="text-xs text-slate-600">
                                        Linked Sales Order: <strong className="text-slate-900">{soRef}</strong>
                                    </p>
                                )}
                                {challan.lrNumber && (
                                    <p className="text-xs text-blue-700 font-semibold">
                                        Waybill / LR #: {challan.lrNumber}
                                    </p>
                                )}
                                {(linkedInv?.invoiceNumber || challan.invoiceNumber) && (
                                    <p className="text-xs text-slate-600">
                                        Linked Tax Invoice: <strong className="text-blue-900">{linkedInv?.invoiceNumber || challan.invoiceNumber}</strong>
                                    </p>
                                )}
                                {displayFinalTotal > 0 && (
                                    <div className="mt-2 pt-1.5 border-t border-slate-300">
                                        <p className="text-[11px] text-slate-600 uppercase tracking-wider font-sans font-bold">
                                            Invoice Amount
                                        </p>
                                        <p className="text-base font-black text-blue-900">
                                            {formatCurrency ? formatCurrency(displayFinalTotal) : `₹${displayFinalTotal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
                                        </p>
                                    </div>
                                )}
                            </div>

                            {/* Status Badge */}
                            <div className="pt-1">
                                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-600 px-3 py-0.5 rounded uppercase tracking-wider">
                                    <CheckCircle2 size={12} /> {challan.status || 'DISPATCHED'}
                                </span>
                            </div>
                        </div>
                    </div>

                    {/* Two-Column Logistics Dispatch Parties Info */}
                    <div className="grid grid-cols-2 gap-6 bg-slate-50/80 p-4 rounded-xl border border-slate-200">
                        {/* Shipper */}
                        <div className="space-y-1">
                            <span className="text-[11px] font-bold uppercase text-slate-400 tracking-wider">
                                SHIPPER / DISPATCH FROM
                            </span>
                            <p className="text-sm font-bold text-slate-900">{companyName || '—'}</p>
                            {companyAddress && <p className="text-slate-600 text-[11px]">{companyAddress}</p>}
                        </div>

                        {/* Consignee */}
                        <div className="space-y-1 border-l border-slate-200 pl-6">
                            <span className="text-[11px] font-bold uppercase text-slate-400 tracking-wider">
                                CONSIGNEE / SHIP TO
                            </span>
                            <p className="text-sm font-bold text-slate-900">{challan.customer || '—'}</p>
                            <p className="text-slate-600 text-[11px]">GSTIN: {taxIds.party.label}</p>
                            {consigneeAddress.map((line, i) => (
                                <p key={i} className="text-slate-600 text-[11px]">{line}</p>
                            ))}
                            {invoiceAddress.length > 0 && (
                                <div className="pt-1.5">
                                    <span className="text-[11px] font-bold uppercase text-slate-400 tracking-wider">Bill To (Invoice Address)</span>
                                    {invoiceAddress.map((line, i) => (
                                        <p key={i} className="text-slate-600 text-[11px]">{line}</p>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Transporter & Transit Details Grid */}
                    <div className="grid grid-cols-4 gap-3 bg-slate-100/70 p-3 rounded-lg border border-slate-200 text-[11px]">
                        <div>
                            <span className="text-[11px] font-bold uppercase text-slate-400 block">Transporter / Fleet</span>
                            <strong className="text-slate-900">{challan.transporter || '—'}</strong>
                        </div>
                        <div>
                            <span className="text-[11px] font-bold uppercase text-slate-400 block">Vehicle / Container #</span>
                            <strong className="font-mono text-slate-900">{challan.vehicleNumber || challan.vehicleNo || '—'}</strong>
                        </div>
                        <div>
                            <span className="text-[11px] font-bold uppercase text-slate-400 block">Driver Name</span>
                            <strong className="text-slate-900">{challan.driverName || '—'}</strong>
                        </div>
                        <div>
                            <span className="text-[11px] font-bold uppercase text-slate-400 block">Driver Contact</span>
                            <strong className="font-mono text-slate-900">{challan.driverPhone || '—'}</strong>
                        </div>
                    </div>

                    {/* Weighbridge (sheet-metal dispatch is by weight): gross − tare = net, vs theoretical. */}
                    {(challan.weighbridgeSlip || Number(challan.grossWeight) > 0 || Number(challan.netWeight) > 0) && (() => {
                        const gross = Number(challan.grossWeight) || 0;
                        const tare = Number(challan.tareWeight) || 0;
                        const net = Number(challan.netWeight) || (gross && tare ? gross - tare : 0);
                        const theoretical = items.reduce((acc, it) => acc + lineTotalWeight(it), 0);
                        const variation = net > 0 && theoretical > 0 ? ((net - theoretical) / theoretical) * 100 : null;
                        return (
                            <div className="grid grid-cols-5 gap-3 bg-slate-50 p-3 rounded-lg border border-slate-200 text-[11px]">
                                <div>
                                    <span className="text-[11px] font-bold uppercase text-slate-400 block">Weighbridge Slip #</span>
                                    <strong className="font-mono text-slate-900">{challan.weighbridgeSlip || '—'}</strong>
                                </div>
                                <div>
                                    <span className="text-[11px] font-bold uppercase text-slate-400 block">Gross</span>
                                    <strong className="font-mono text-slate-900">{gross ? formatKg(gross) : '—'}</strong>
                                </div>
                                <div>
                                    <span className="text-[11px] font-bold uppercase text-slate-400 block">Tare</span>
                                    <strong className="font-mono text-slate-900">{tare ? formatKg(tare) : '—'}</strong>
                                </div>
                                <div>
                                    <span className="text-[11px] font-bold uppercase text-slate-400 block">Net Weight</span>
                                    <strong className="font-mono text-slate-900">{net ? formatKg(net) : '—'}</strong>
                                </div>
                                <div>
                                    <span className="text-[11px] font-bold uppercase text-slate-400 block">Theoretical</span>
                                    <strong className="font-mono text-slate-900">{theoretical ? formatKg(theoretical) : '—'}</strong>
                                    {variation !== null && <span className="block text-[11px] text-slate-500">{variation > 0 ? '+' : ''}{variation.toFixed(2)}% variation</span>}
                                </div>
                            </div>
                        );
                    })()}

                    {/* Itemized Commercial Table */}
                    <div className="space-y-2">
                        <table className="w-full text-left border-collapse text-xs print:text-[10px] print:[&_th]:px-1.5 print:[&_td]:px-1.5">
                            <thead>
                                <tr className="border-y-2 border-slate-800 bg-slate-100 text-slate-700 font-bold uppercase tracking-wider text-[11px]">
                                    <th className="py-2.5 px-3 w-10 text-center">#</th>
                                    <th className="py-2.5 px-3">Item Description & Specification</th>
                                    <th className="py-2.5 px-3 text-center">Serial / Batch #</th>
                                    <th className="py-2.5 px-3 text-center">Quantity</th>
                                    <th className="py-2.5 px-3 text-right">Rate</th>
                                    <th className="py-2.5 px-3 text-center">Tax %</th>
                                    <th className="py-2.5 px-3 text-right">Taxable Amount</th>
                                    <th className="py-2.5 px-3 text-right">GST</th>
                                    <th className="py-2.5 px-3 text-right">Invoice Amount</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-200">
                                {items.length === 0 ? (
                                    <tr>
                                        <td colSpan={9} className="py-4 px-3 text-center text-slate-400 italic">No line items on this challan.</td>
                                    </tr>
                                ) : (
                                    items.map((it, idx) => {
                                        const { qty, origRate, discPct, taxRate, base, gst, total } = manifestLines[idx] || manifestLine(it);
                                        const unitRate = qty > 0 ? Math.round((base / qty) * 100) / 100 : origRate;

                                        return (
                                            <tr key={idx} className="hover:bg-slate-50/50">
                                                <td className="py-2.5 px-3 text-center font-mono text-slate-500">{idx + 1}</td>
                                                <td className="py-2.5 px-3">
                                                    <p className="font-bold text-slate-900">{it.name || it.description || it.itemSku || it.itemName || 'Commercial Item'}</p>
                                                    {(it.itemSku || it.sku) && (
                                                        <p className="text-[11px] text-slate-500 font-mono">SKU: {it.itemSku || it.sku}</p>
                                                    )}
                                                    {(it.hsn || it.hsnCode) && <p className="text-[11px] text-slate-400 font-mono">HSN: {it.hsn || it.hsnCode}</p>}
                                                    {lineSpecText(it) && <p className="text-[11px] text-slate-500">{lineSpecText(it)}</p>}
                                                </td>
                                                <td className="py-2.5 px-3 text-center font-mono text-slate-600">
                                                    {it.serialNumber || '—'}
                                                </td>
                                                <td className="py-2.5 px-3 text-center font-mono font-bold text-slate-900">
                                                    {(() => {
                                                        const mi = (masterItems || []).find((m) =>
                                                            (it.itemId && String(m.id) === String(it.itemId)) ||
                                                            (it.itemSku && m.sku?.toLowerCase() === String(it.itemSku).toLowerCase()) ||
                                                            (it.sku && m.sku?.toLowerCase() === String(it.sku).toLowerCase())
                                                        );
                                                        const unitLabel = it.uom || it.unit || mi?.salesUnit || mi?.uom || '';
                                                        return <>{qty}{unitLabel ? ` ${unitLabel}` : ''}</>;
                                                    })()}
                                                    {Number(it.unitWeight) > 0 && <span className="block text-[11px] font-normal text-slate-500">{formatKg(lineTotalWeight({ ...it, qty }))}</span>}
                                                </td>
                                                <td className="py-2.5 px-3 text-right font-mono text-slate-700">
                                                    {formatCurrency ? formatCurrency(unitRate) : `₹${unitRate.toFixed(2)}`}
                                                </td>
                                                <td className="py-2.5 px-3 text-center font-mono text-slate-600">
                                                    {taxRate}%
                                                </td>
                                                <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-800">
                                                    {formatCurrency ? formatCurrency(base) : `₹${base.toFixed(2)}`}
                                                </td>
                                                <td className="py-2.5 px-3 text-right font-mono text-slate-600">
                                                    {formatCurrency ? formatCurrency(gst) : `₹${gst.toFixed(2)}`}
                                                </td>
                                                <td className="py-2.5 px-3 text-right font-mono font-black text-blue-900">
                                                    {formatCurrency ? formatCurrency(total) : `₹${total.toFixed(2)}`}
                                                </td>
                                            </tr>
                                        );
                                    })
                                )}
                            </tbody>
                        </table>
                    </div>

                    {/* Summary of Packages & Invoicing */}
                    <div className="flex flex-wrap items-center justify-between p-3.5 bg-slate-50 rounded-xl border border-slate-200 text-xs gap-3">
                        <div className="flex items-center gap-4 text-slate-600">
                            <div>
                                Total Physical Units: <strong className="text-slate-900 font-mono font-bold">{totalUnits}{items.length === 1 && (items[0].uom || items[0].unit) ? ` ${items[0].uom || items[0].unit}` : ''}</strong>
                            </div>
                            {items.some((it) => Number(it.unitWeight) > 0) && (
                                <div>
                                    Total Weight: <strong className="text-slate-900 font-mono font-bold">{formatKg(items.reduce((acc, it) => acc + lineTotalWeight({ ...it, qty: it.qty || it.dispatchedQty || it.quantity || 1 }), 0))}</strong>
                                </div>
                            )}
                        </div>
                        <div className="text-slate-700 font-mono text-xs flex flex-wrap items-center gap-2">
                            <span>Taxable Amount: <strong className="text-slate-900 font-bold">{formatCurrency ? formatCurrency(manifestTotals.base) : `₹${manifestTotals.base.toFixed(2)}`}</strong></span>
                            <span className="text-slate-400 font-sans">+</span>
                            <span>GST Amount: <strong className="text-slate-900 font-bold">{formatCurrency ? formatCurrency(manifestTotals.gst) : `₹${manifestTotals.gst.toFixed(2)}`}</strong></span>
                            <span className="text-slate-400 font-sans">=</span>
                            <span className="bg-blue-50 border border-blue-200 px-2.5 py-1 rounded-md">
                                Invoice Amount: <strong className="text-blue-900 font-black text-sm">{formatCurrency ? formatCurrency(displayFinalTotal) : `₹${displayFinalTotal.toFixed(2)}`}</strong>
                            </span>
                        </div>
                    </div>

                    {/* Dual Signatures & POD (Proof of Delivery) */}
                    <div className="pt-8 border-t border-slate-300 grid grid-cols-2 gap-12 text-center text-xs">
                        <div className="space-y-8">
                            <div className="border-b border-slate-400 pb-1 h-12 flex items-end justify-center">
                                <span className="font-mono text-slate-400 text-[11px] italic">Driver & Transporter Handover</span>
                            </div>
                            <div>
                                <p className="font-bold text-slate-900">Logistics Carrier Driver</p>
                                <p className="text-[11px] text-slate-500">Sign upon Safe Physical Handover</p>
                            </div>
                        </div>

                        <div className="space-y-8">
                            <div className="border-b border-slate-400 pb-1 h-12 flex items-end justify-center">
                                <span className="font-mono text-slate-400 text-[11px] italic">Consignee Receiving Stamp & Signature</span>
                            </div>
                            <div>
                                <p className="font-bold text-slate-900">Authorized Consignee Receiver</p>
                                <p className="text-[11px] text-slate-500">Sign & Date on Physical Goods Receipt</p>
                            </div>
                        </div>
                    </div>

                    {/* Footer Notice */}
                    <div className="text-center text-[11px] text-slate-400 pt-4 border-t border-slate-100">
                        Official Goods In-Transit Waybill & Delivery Challan with formal product details. Non-cash consignment document.
                    </div>
                    <LetterpadFooter company={companyProfile} />
                </div>
                </div>

                {/* Modal Footer (Screen Only) */}
                <div className="bg-slate-100 p-4 border-t border-slate-200 flex flex-wrap lg:flex-nowrap justify-between items-center gap-2 lg:gap-0 no-print shrink-0">
                    <span className="text-xs text-slate-500">
                        Press <strong>Ctrl+P</strong> or click <strong>Print</strong> to generate an official delivery challan & waybill PDF.
                    </span>
                    <div className="flex items-center gap-2">
                        <button
                            onClick={onClose}
                            className="px-4 py-2 border border-border bg-card hover:bg-card-hover text-text rounded-xl font-semibold text-xs cursor-pointer transition"
                        >
                            Close
                        </button>
                        <button
                            onClick={handlePrint}
                            className="px-4 py-2 bg-primary hover:bg-primary-dark text-white rounded-xl font-semibold text-xs flex items-center gap-1.5 transition-all active:scale-[0.99] cursor-pointer shadow-2xs"
                        >
                            <Printer size={14} />
                            Print Official Challan
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
};
