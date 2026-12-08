import React, { useEffect, useRef, useState } from 'react';
import { X, Printer, CheckCircle2, ShoppingCart, Truck, Download, Loader2 } from 'lucide-react';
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

export const PrintSalesOrderModal = ({ isOpen, onClose, order }) => {
    const { companyProfile, resolvePartyAddresses, formatCurrency } = useERP();
    const sheetRef = useRef(null);
    const [downloading, setDownloading] = useState(false);
    // Replaced: amounts printed with a hardcoded "$" on an INR workspace.
    const money = (value) => (formatCurrency ? formatCurrency(Number(value) || 0) : (Number(value) || 0).toFixed(2));
    const companyName = companyProfile?.name || '';
    const companyShort = companyInitial(companyName);
    // Owner decision 4: branch registration, else the company profile.
    const taxIds = resolvePrintTaxIdentity(order, companyProfile, { side: 'sales' });
    const gstin = taxIds.ours.gstin;
    const pan = taxIds.ours.pan;
    const companyAddress = taxIds.ours.address;
    const taxLine = joinNonEmpty([gstin && `GSTIN: ${gstin}`, pan && `PAN: ${pan}`]);
    const contactLine = joinNonEmpty([companyProfile?.email, companyProfile?.phone], ' | ');
    useEffect(() => {
        if (!isOpen) return;
        const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [isOpen, onClose]);

    if (!isOpen || !order) return null;

    const handlePrint = () => {
        window.print();
    };

    const handleDirectDownload = async () => {
        if (!sheetRef.current || downloading) return;
        setDownloading(true);
        try {
            await downloadElementAsPdf(sheetRef.current, `SalesOrder_${order.orderNumber || 'Document'}.pdf`);
        } finally {
            setDownloading(false);
        }
    };

    const items = order.items || [];
    const subtotal = items.reduce((sum, it) => {
        const rate = Number(it.rate || 0);
        const qty = Number(it.qty ?? it.orderedQty ?? 1) || 0;
        const disc = Number(it.discount || 0);
        return sum + (rate * qty * (1 - disc / 100));
    }, 0) || Number(order.subtotal || order.totalSalesValue || order.amount || 0);

    const rawTaxAmount = items.reduce((sum, it) => {
        const rate = Number(it.rate || 0);
        const qty = Number(it.qty ?? it.orderedQty ?? 1) || 0;
        const disc = Number(it.discount || 0);
        const tax = it.tax !== undefined && it.tax !== '' ? Number(it.tax) : 18;
        const lineNet = rate * qty * (1 - disc / 100);
        return sum + (lineNet * (tax / 100));
    }, 0);

    const totalSalesVal = Number(order.totalSalesValue || subtotal);
    const cashAmt = Number(order.cashAmount || 0);
    const formalBaseAmt = order.formalBaseAmount !== undefined
        ? Number(order.formalBaseAmount)
        : Math.max(0, Math.round((totalSalesVal - cashAmt) * 100) / 100);
    const scaleRatio = (totalSalesVal > 0 && formalBaseAmt > 0) ? (formalBaseAmt / totalSalesVal) : 0;

    // GST is applied strictly to formal invoice portion; cash receipt has NO GST
    const taxAmount = formalBaseAmt > 0 ? Math.round(rawTaxAmount * scaleRatio * 100) / 100 : 0;
    const formalInvoiceAmt = Math.round((formalBaseAmt + taxAmount) * 100) / 100;
    const grandTotal = Math.round((cashAmt + (formalBaseAmt > 0 ? formalInvoiceAmt : 0)) * 100) / 100;
    // Replaced (Sales upgrade §5): bill-to with full detail + the delivery address.
    // const customerAddress = addressLines(order.billingAddress
    //     || resolvePartyAddresses?.(order.customerId, order.customer)?.billing);
    const customerAddress = addressBlockLines(order.billingAddress
        || resolvePartyAddresses?.(order.customerId, order.customer)?.billing);
    const deliveryAddress = addressBlockLines(order.shippingAddress);

    return (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto print:p-0 print:static print:bg-white print:backdrop-blur-none">
            <div className="bg-white rounded-2xl border border-slate-300 shadow-2xl max-w-4xl w-full my-auto overflow-hidden flex flex-col print:border-none print:shadow-none print:w-full print:max-w-none print:rounded-none">
                {/* Top Control Bar (Screen Only) */}
                <div className="bg-[#1F2E4A] text-white px-4 sm:px-6 py-3 flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 lg:gap-0 no-print shrink-0">
                    <div className="flex items-center gap-2">
                        <ShoppingCart className="w-4 h-4 text-blue-300" />
                        <span className="font-bold text-sm tracking-tight">
                            Official Sales Order Confirmation — {order.orderNumber}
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

                {/* Printable Sales Order Document Sheet (A4 Proportion) */}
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
                                {contactLine && <p>Order Desk: {contactLine}</p>}
                            </div>
                        </div>
                        ) : <LetterpadBrand company={taxIds.company} contactLabel="Order Desk" />}

                        {/* Order Meta Block */}
                        <div className="text-right space-y-1">
                            <span className="inline-block px-3 py-1 bg-slate-900 text-white font-bold font-mono text-xs uppercase tracking-wider rounded">
                                SALES ORDER CONFIRMATION
                            </span>
                            <div className="pt-2 font-mono">
                                <p className="text-lg font-black text-slate-900">{order.orderNumber}</p>
                                <p className="text-xs text-slate-600">
                                    Order Date: <strong className="text-slate-900">{formatDateDDMMYYYY(order.date || 'today')}</strong>
                                </p>
                                <p className="text-xs text-slate-600">
                                    Stage / Status: <strong className="text-slate-900">{order.stage || order.status || 'Confirmed'}</strong>
                                </p>
                                <p className="text-xs text-blue-700 font-semibold">
                                    {/* Replaced: Ref Quote: {order.quoteRef || 'Direct Commercial Order'} */}
                                    Ref Quote: {order.quoteRef || order.quotationNumber || order.sourceQuotationNumber || 'Direct Commercial Order'}
                                    {order.referenceNumber && <span className="block">Customer Ref: {order.referenceNumber}</span>}
                                </p>
                            </div>

                            {/* Status Badge */}
                            <div className="pt-1">
                                {/* The badge said "Confirmed & committed" on drafts too. */}
                                {/^draft$/i.test(String(order.status || '')) ? (
                                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-700 bg-slate-50 border border-slate-400 px-3 py-0.5 rounded uppercase tracking-wider">
                                        DRAFT
                                    </span>
                                ) : /cancel/i.test(String(order.status || '')) ? (
                                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-rose-800 bg-rose-50 border border-rose-600 px-3 py-0.5 rounded uppercase tracking-wider">
                                        CANCELLED
                                    </span>
                                ) : (
                                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-600 px-3 py-0.5 rounded uppercase tracking-wider">
                                        <CheckCircle2 size={12} /> CONFIRMED & COMMITTED
                                    </span>
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Two-Column Parties Info */}
                    <div className="grid grid-cols-2 gap-6 bg-slate-50/80 p-4 rounded-xl border border-slate-200">
                        {/* Seller */}
                        <div className="space-y-1">
                            <span className="text-[11px] font-bold uppercase text-slate-400 tracking-wider">
                                FULFILLMENT & SELLER
                            </span>
                            <p className="text-sm font-bold text-slate-900">{companyName || '—'}</p>
                            {companyAddress && <p className="text-slate-600 text-[11px]">{companyAddress}</p>}
                            {order.stage && <p className="text-slate-500 text-[11px]">Order Stage: {order.stage}</p>}
                        </div>

                        {/* Buyer */}
                        <div className="space-y-1 border-l border-slate-200 pl-6">
                            <span className="text-[11px] font-bold uppercase text-slate-400 tracking-wider">
                                ORDERED BY (CLIENT ACCOUNT)
                            </span>
                            <p className="text-sm font-bold text-slate-900">{order.customer || '—'}</p>
                            <p className="text-slate-600 text-[11px]">GSTIN: {taxIds.party.label}</p>
                            {customerAddress.map((line, i) => (
                                <p key={i} className="text-slate-600 text-[11px]">{line}</p>
                            ))}
                            {deliveryAddress.length > 0 && (
                                <div className="pt-1.5">
                                    <span className="text-[11px] font-bold uppercase text-slate-400 tracking-wider">Ship To (Delivery Address)</span>
                                    {deliveryAddress.map((line, i) => (
                                        <p key={i} className="text-slate-600 text-[11px]">{line}</p>
                                    ))}
                                </div>
                            )}
                            {order.paymentTerms && <p className="text-slate-500 text-[11px]">Payment Terms: {order.paymentTerms}</p>}
                        </div>
                    </div>

                    {/* Itemized Commercial Table */}
                    <div className="space-y-2">
                        <table className="w-full text-left border-collapse text-xs">
                            <thead>
                                <tr className="border-y-2 border-slate-800 bg-slate-100 text-slate-700 font-bold uppercase tracking-wider text-[11px]">
                                    <th className="py-2.5 px-3 w-10 text-center">#</th>
                                    <th className="py-2.5 px-3">Committed Item & Description</th>
                                    <th className="py-2.5 px-3 text-center">Qty Ordered</th>
                                    <th className="py-2.5 px-3 text-right">Unit Rate</th>
                                    <th className="py-2.5 px-3 text-center">Disc %</th>
                                    <th className="py-2.5 px-3 text-center">GST %</th>
                                    <th className="py-2.5 px-3 text-right">Line Total</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-200">
                                {items.length === 0 ? (
                                    <tr>
                                        <td colSpan={7} className="py-4 px-3 text-center text-slate-400 italic">No line items.</td>
                                    </tr>
                                ) : (
                                    items.map((it, idx) => {
                                        const qty = Number(it.qty) || 1;
                                        const rate = Number(it.rate) || 0;
                                        const disc = Number(it.discount) || 0;
                                        const tax = Number(it.tax) || 0;
                                        const lineTotal = Number(it.amount) || (qty * rate * (1 - disc / 100) * (1 + tax / 100));
                                        return (
                                            <tr key={idx} className="hover:bg-slate-50/50">
                                                <td className="py-2.5 px-3 text-center font-mono text-slate-500">{idx + 1}</td>
                                                <td className="py-2.5 px-3">
                                                    <p className="font-bold text-slate-900">{it.name || it.description || it.itemSku || 'Commercial Item'}</p>
                                                    {it.itemSku && (
                                                        <p className="text-[11px] text-slate-500 font-mono">SKU: {it.itemSku}</p>
                                                    )}
                                                    {it.description && it.description !== it.name && <p className="text-[11px] text-slate-600">{it.description}</p>}
                                                    {lineSpecText(it) && <p className="text-[11px] text-slate-500">{lineSpecText(it)}</p>}
                                                </td>
                                                <td className="py-2.5 px-3 text-center font-mono font-semibold text-slate-800">{qty}{it.uom ? ` ${it.uom}` : ''}</td>
                                                {/* Replaced: <td ...>${rate.toFixed(2)}</td> */}
                                                <td className="py-2.5 px-3 text-right font-mono">{money(rate)}</td>
                                                <td className="py-2.5 px-3 text-center text-slate-500 font-mono">{disc}%</td>
                                                <td className="py-2.5 px-3 text-center text-slate-500 font-mono">{tax}%</td>
                                                <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900">
                                                    {/* Replaced: ${lineTotal.toFixed(2)} */}
                                                    {money(lineTotal)}
                                                </td>
                                            </tr>
                                        );
                                    })
                                )}
                            </tbody>
                        </table>
                    </div>

                    {/* Subtotals & Delivery Terms */}
                    <div className="flex items-start justify-between pt-3 border-t-2 border-slate-800">
                        {/* Fulfillment Instructions */}
                        <div className="max-w-xs space-y-1.5 bg-slate-50 p-3 rounded-lg border border-slate-200">
                            <span className="font-bold text-[11px] uppercase text-slate-600 tracking-wider flex items-center gap-1">
                                <Truck size={12} /> Fulfillment & Dispatch Notes
                            </span>
                            <p className="text-[11px] text-slate-600">1. Goods reserved and staged for delivery challan generation.</p>
                            <p className="text-[11px] text-slate-600">2. Official tax invoice will follow with the delivery consignment.</p>
                            {/* Hidden: Warranty Cards out of scope (Sweven spec).
                            <p className="text-[11px] text-slate-600">3. Warranty card registered upon dispatch clearance.</p> */}
                            {items.some((it) => Number(it.unitWeight) > 0) && (
                                <p className="text-[11px] text-slate-600">3. Total dispatch weight: {formatKg(items.reduce((acc, it) => acc + lineTotalWeight(it), 0))} (theoretical).</p>
                            )}
                        </div>

                        {/* Totals */}
                        <div className="w-72 space-y-1.5 font-mono text-xs text-right">
                            {formalBaseAmt > 0 && (
                                <div className="flex justify-between text-blue-700 pb-1 border-b border-slate-200">
                                    <span>Formal Invoice (Base + GST):</span>
                                    <span>{money(formalInvoiceAmt)}</span>
                                </div>
                            )}
                            {cashAmt > 0 && (
                                <div className="flex justify-between text-amber-700 pb-1 border-b border-slate-200 font-semibold">
                                    <span>Cash Receipt (0% GST):</span>
                                    <span>{money(cashAmt)}</span>
                                </div>
                            )}
                            <div className="flex justify-between text-slate-600">
                                <span>Order Net Subtotal:</span>
                                <span>{money(subtotal)}</span>
                            </div>
                            <div className="flex justify-between text-slate-600">
                                <span>Estimated GST {cashAmt > 0 ? '(on Formal Portion)' : ''}:</span>
                                <span>{money(taxAmount)}</span>
                            </div>
                            <div className="flex justify-between text-sm font-black text-slate-900 pt-2 border-t-2 border-slate-900 bg-slate-50 p-1.5 rounded">
                                <span>Grand Order Commitment:</span>
                                <span className="text-blue-900">{money(grandTotal)}</span>
                            </div>
                        </div>
                    </div>

                    {/* Authorization & Signatures */}
                    <div className="pt-8 border-t border-slate-300 grid grid-cols-2 gap-12 text-center text-xs">
                        <div className="space-y-8">
                            <div className="border-b border-slate-400 pb-1 h-12 flex items-end justify-center">
                                <span className="font-mono text-slate-400 text-[11px] italic">Client Authorization</span>
                            </div>
                            <div>
                                <p className="font-bold text-slate-900">Authorized Purchasing Manager</p>
                                <p className="text-[11px] text-slate-500">{order.customer}</p>
                            </div>
                        </div>

                        <div className="space-y-8">
                            <div className="border-b border-slate-400 pb-1 h-12 flex items-end justify-center">
                                <span className="font-mono text-slate-400 text-[11px] italic">Operations Approval</span>
                            </div>
                            <div>
                                <p className="font-bold text-slate-900">Director of Supply Chain & Operations</p>
                                {companyName && <p className="text-[11px] text-slate-500">{companyName}</p>}
                            </div>
                        </div>
                    </div>

                    {/* Footer Notice */}
                    <div className="text-center text-[11px] text-slate-400 pt-4 border-t border-slate-100">
                        Official Order Commitment Record.{contactLine ? ` For order inquiries or expediting, contact ${contactLine}.` : ''}
                    </div>
                    <LetterpadFooter company={companyProfile} />
                </div>
                </div>

                {/* Modal Footer (Screen Only) */}
                <div className="bg-slate-100 p-4 border-t border-slate-200 flex flex-wrap lg:flex-nowrap justify-between items-center gap-2 lg:gap-0 no-print shrink-0">
                    <span className="text-xs text-slate-500">
                        Press <strong>Ctrl+P</strong> or click <strong>Print</strong> to generate an official order confirmation PDF.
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
                            Print Official Order
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
};
