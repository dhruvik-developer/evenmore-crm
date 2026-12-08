import React, { useEffect, useRef, useState } from 'react';
import { X, Printer, CheckCircle2, ShieldCheck, FileText, Download, Loader2 } from 'lucide-react';
import { useERP } from '../../context/ERPContext';
import { companyInitial, joinNonEmpty } from './printLetterhead';
import { GstinNotSetNotice, resolvePrintTaxIdentity } from './printTaxIdentity';
import { downloadElementAsPdf } from '../../services/exportUtils';
import { formatDateDDMMYYYY } from '../../utils/dateUtils';
import { grnBilledLines, isInclusiveLine, billedModeText } from '../../utils/billedAmountMode';
export const PrintBillModal = ({ isOpen, onClose, bill, balanceDue = 0, }) => {
    const { companyProfile, formatCurrency } = useERP();
    const sheetRef = useRef(null);
    const [downloading, setDownloading] = useState(false);
    const money = (value) => (formatCurrency ? formatCurrency(Number(value) || 0) : `₹${(Number(value) || 0).toFixed(2)}`);
    const companyName = companyProfile?.name || '';
    // Owner decision 4: our (buyer) GSTIN is the receiving branch's, else the
    // company's; the vendor's comes from the bill snapshot / party master.
    const taxIds = resolvePrintTaxIdentity(bill, companyProfile, { side: 'purchase' });
    const companyAddress = taxIds.ours.address;
    const taxLine = joinNonEmpty([taxIds.ours.gstin && `GSTIN: ${taxIds.ours.gstin}`, taxIds.ours.pan && `PAN: ${taxIds.ours.pan}`]);
    const contactLine = joinNonEmpty([companyProfile?.email && `Email: ${companyProfile.email}`, companyProfile?.phone && `Tel: ${companyProfile.phone}`], ' | ');
    // UX only: Esc dismisses. No logic changes.
    useEffect(() => {
        if (!isOpen) return;
        const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [isOpen, onClose]);
    if (!isOpen || !bill)
        return null;
    const handlePrint = () => {
        window.print();
    };
    const handleDirectDownload = async () => {
        if (!sheetRef.current || downloading) return;
        setDownloading(true);
        try {
            await downloadElementAsPdf(sheetRef.current, `Bill_${bill.billNumber || 'Document'}.pdf`);
        } finally {
            setDownloading(false);
        }
    };
    const billItems = bill.items || bill.lineItems || [];
    // Owner decision 3: a GST-inclusive GRN line's GST is the server's remainder,
    // so such a bill prints the server's totals instead of re-deriving them.
    const hasInclusive = billItems.some(isInclusiveLine);
    const calculatedSubtotal = hasInclusive && bill.taxableAmount !== undefined
      ? Number(bill.taxableAmount) || 0
      : billItems.length > 0
      ? billItems.reduce((acc, it) => acc + (Number(it.qty) || 0) * (Number(it.rate) || 0) - (Number(it.discount) || 0), 0)
      : (bill.subtotal ?? bill.taxable_amount ?? (bill.total || bill.amount || 0));
    const calculatedTax = hasInclusive && bill.tax !== undefined
      ? Number(bill.tax) || 0
      : billItems.length > 0
      ? billItems.reduce((acc, it) => {
          const lineNet = (Number(it.qty) || 0) * (Number(it.rate) || 0) - (Number(it.discount) || 0);
          const taxPct = Number(it.tax ?? it.tax_rate ?? 0);
          return acc + (lineNet * taxPct / 100);
        }, 0)
      : (Number(bill.tax ?? bill.total_tax ?? (Number(bill.cgst || 0) + Number(bill.sgst || 0) + Number(bill.igst || 0))) || 0);
    const freightAmount = Number(bill.freight_charges || bill.freight || 0);
    const totalAmount = bill.total || bill.amount || (calculatedSubtotal + calculatedTax + freightAmount);
    const isPaid = (balanceDue <= 0.01) || bill.status === 'Paid';
    const paidAmount = isPaid ? totalAmount : Math.max(0, totalAmount - balanceDue);
    const poRef = bill.poRef || bill.linkedPo || '';
    return (<div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto print:p-0 print:static print:bg-white print:backdrop-blur-none">
      <div className="bg-white rounded-2xl border border-slate-300 shadow-2xl max-w-4xl w-full my-auto overflow-hidden flex flex-col print:border-none print:shadow-none print:w-full print:max-w-none print:rounded-none">
        {/* Top Control Bar (Screen Only) */}
        <div className="bg-[#1F2E4A] text-white px-4 sm:px-6 py-3 flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 lg:gap-0 no-print shrink-0">
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-blue-300"/>
            <span className="font-bold text-sm tracking-tight">
              Official Vendor Bill Document — {bill.billNumber}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={handlePrint} className="px-4 py-2 bg-primary hover:bg-primary-dark text-white rounded-xl font-semibold text-xs flex items-center gap-1.5 transition-all active:scale-[0.99] cursor-pointer shadow-2xs">
              <Printer size={14}/>
              Print
            </button>
            <button onClick={onClose} className="p-1.5 text-slate-300 hover:text-white rounded-lg hover:bg-white/10 transition cursor-pointer" title="Close Preview">
              <X size={18}/>
            </button>
          </div>
        </div>

        <GstinNotSetNotice identity={taxIds} />

        {/* Real Document Sheet (A4 Proportion) */}
        <div className="overflow-x-auto p-2 sm:p-6 lg:p-0 print:p-0 print:overflow-visible">
        <div ref={sheetRef} className="p-8 sm:p-12 min-w-[720px] lg:min-w-0 print:min-w-0 text-slate-800 bg-white font-sans text-xs space-y-6 printable-document">
          {/* Document Header / Company Letterhead */}
          <div className="flex items-start justify-between border-b-2 border-slate-900 pb-6">
            <div className="space-y-1">
              <div className="flex items-center gap-2.5">
                {companyName && (<div className="w-9 h-9 rounded-lg bg-[#1F2E4A] text-white flex items-center justify-center font-bold text-lg font-mono">
                  {companyInitial(companyName)}
                </div>)}
                <div>
                  <h1 className="text-xl font-extrabold text-[#1F2E4A] tracking-tight uppercase">
                    {companyName}
                  </h1>
                </div>
              </div>
              <div className="text-[11px] text-slate-500 space-y-0.5 pt-2">
                {companyAddress && <p>{companyAddress}</p>}
                {taxLine && <p>{taxLine}</p>}
                {contactLine && <p>{contactLine}</p>}
              </div>
            </div>

            {/* Document Meta Block */}
            <div className="text-right space-y-1">
              <span className="inline-block px-3 py-1 bg-slate-100 text-slate-800 font-bold font-mono text-xs uppercase tracking-wider rounded border border-slate-300">
                VENDOR PURCHASE BILL
              </span>
              <div className="pt-2 font-mono">
                <p className="text-lg font-black text-slate-900">{bill.billNumber}</p>
                <p className="text-xs text-slate-600">
                  Bill Date: <strong className="text-slate-900">{formatDateDDMMYYYY(bill.date || bill.billDate || 'today')}</strong>
                </p>
                <p className="text-xs text-slate-600">
                  Due Date: <strong className="text-slate-900">{bill.dueDate ? formatDateDDMMYYYY(bill.dueDate) : 'Net 30 Days'}</strong>
                </p>
                {poRef && (<p className="text-xs text-blue-700 font-semibold">
                  Matched PO: {poRef}
                </p>)}
              </div>

              {/* Status Stamp */}
              <div className="pt-1">
                {isPaid ? (<span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 bg-emerald-50 border-2 border-emerald-600 px-3 py-0.5 rounded uppercase tracking-wider">
                    <CheckCircle2 size={12}/> SETTLED & PAID
                  </span>) : (<span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-800 bg-amber-50 border-2 border-amber-600 px-3 py-0.5 rounded uppercase tracking-wider">
                    PAYMENT PENDING
                  </span>)}
              </div>
            </div>
          </div>

          {/* Two-Column Billing Parties Info */}
          <div className="grid grid-cols-2 gap-6 bg-slate-50/80 p-4 rounded-xl border border-slate-200">
            {/* Vendor Details */}
            <div className="space-y-1">
              <span className="text-[11px] font-bold uppercase text-slate-400 tracking-wider">
                SUPPLIER / VENDOR (BILLED BY)
              </span>
              <p className="text-sm font-bold text-slate-900">{bill.vendor}</p>
              <p className="text-slate-600 text-[11px]">GSTIN: {taxIds.party.label}</p>
              {bill.billingAddress && (bill.billingAddress.street || bill.billingAddress.city) ? (
                <div className="text-slate-600 text-[11px] leading-tight space-y-0.5 pt-0.5">
                  <p>{bill.billingAddress.street}</p>
                  <p>{bill.billingAddress.city}{bill.billingAddress.state ? `, ${bill.billingAddress.state}` : ''}{bill.billingAddress.pincode ? ` - ${bill.billingAddress.pincode}` : ''}</p>
                  <p>{bill.billingAddress.country || 'India'}</p>
                </div>
              ) : (
                bill.dueDate ? <p className="text-slate-500 text-[11px]">Payment Due: {formatDateDDMMYYYY(bill.dueDate)}</p> : null
              )}
            </div>

            {/* Buyer / Receiving Dock */}
            <div className="space-y-1 border-l border-slate-200 pl-6">
              <span className="text-[11px] font-bold uppercase text-slate-400 tracking-wider">
                CONSIGNEE / SHIP TO
              </span>
              <p className="text-sm font-bold text-slate-900">{companyName || '—'}</p>
              {taxIds.ours.gstin && <p className="text-slate-600 text-[11px]">GSTIN: {taxIds.ours.gstin}</p>}
              {bill.shippingAddress && (bill.shippingAddress.street || bill.shippingAddress.city) ? (
                <div className="text-slate-600 text-[11px] leading-tight space-y-0.5 pt-0.5">
                  <p>{bill.shippingAddress.street}</p>
                  <p>{bill.shippingAddress.city}{bill.shippingAddress.state ? `, ${bill.shippingAddress.state}` : ''}{bill.shippingAddress.pincode ? ` - ${bill.shippingAddress.pincode}` : ''}</p>
                  <p>{bill.shippingAddress.country || 'India'}</p>
                </div>
              ) : (
                companyAddress ? <p className="text-slate-600 text-[11px]">{companyAddress}</p> : null
              )}
            </div>
          </div>

          {/* Itemized Commercial Table */}
          <div className="space-y-2">
            <h3 className="font-bold text-xs uppercase tracking-wider text-slate-700">
              Intake Line Items & Valuation Breakdown
            </h3>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-y-2 border-slate-800 bg-slate-100 text-slate-700 font-bold uppercase tracking-wider text-[11px]">
                  <th className="py-2.5 px-3 w-10 text-center">#</th>
                  <th className="py-2.5 px-3">Item SKU & Description</th>
                  <th className="py-2.5 px-3 text-center">Qty Received</th>
                  <th className="py-2.5 px-3 text-right">Unit Rate</th>
                  <th className="py-2.5 px-3 text-center">Tax</th>
                  <th className="py-2.5 px-3 text-right">Total Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {(!bill.items || bill.items.length === 0) ? (<tr>
                    <td className="py-2.5 px-3 text-center font-mono">1</td>
                    <td className="py-2.5 px-3">
                      <p className="font-bold text-slate-900">{bill.description || 'Billed amount'}</p>
                    </td>
                    <td className="py-2.5 px-3 text-center font-mono font-semibold">1</td>
                    <td className="py-2.5 px-3 text-right font-mono">{money(totalAmount)}</td>
                    <td className="py-2.5 px-3 text-center text-slate-500">0%</td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900">
                      {money(totalAmount)}
                    </td>
                  </tr>) : ((bill?.items || []).map((it, idx) => (<tr key={idx} className="hover:bg-slate-50/50">
                      <td className="py-2.5 px-3 text-center font-mono text-slate-500">{idx + 1}</td>
                      <td className="py-2.5 px-3">
                        <p className="font-bold text-slate-900">{it.description || it.itemSku || 'Part Item'}</p>
                        {it.itemSku && <p className="text-[11px] text-slate-500 font-mono">SKU: {it.itemSku}</p>}
                        {grnBilledLines({ items: [it] }).length > 0 && <p className="text-[11px] text-blue-800" data-testid="print-billed-mode">{billedModeText(it, money)}</p>}
                      </td>
                      <td className="py-2.5 px-3 text-center font-mono font-semibold text-slate-800">{it.qty}</td>
                      <td className="py-2.5 px-3 text-right font-mono">{money(it.rate)}</td>
                      <td className="py-2.5 px-3 text-center text-slate-500 font-mono">{it.tax || 0}%</td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900">
                        {money(it.amount || (Number(it.qty) || 0) * (Number(it.rate) || 0))}
                      </td>
                    </tr>)))}
              </tbody>
            </table>
          </div>

          {/* Subtotals and Net Payable Summary */}
          <div className="flex items-start justify-between pt-3 border-t-2 border-slate-800">
            {/* 3-Way Match Audit Verification Note */}
            <div className="max-w-xs space-y-2 bg-slate-50 p-3 rounded-lg border border-slate-200">
              <span className="font-bold text-[11px] uppercase text-slate-600 flex items-center gap-1 tracking-wider">
                <ShieldCheck size={13} className="text-emerald-600"/>
                Audit Verification Details
              </span>
              <p className="text-[11px] text-slate-500 leading-normal">
                {poRef
                  ? <>This bill has been matched against Purchase Order <strong>{poRef}</strong> and verified at the warehouse goods receiving dock.</>
                  : 'This bill is recorded against the supplier account for payables reconciliation.'}
              </p>
            </div>

            {/* Calculations Box */}
            <div className="w-72 space-y-1.5 font-mono text-xs text-right">
              <div className="flex justify-between text-slate-600">
                <span>Subtotal (Net Excl. Tax):</span>
                <span>{money(calculatedSubtotal)}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Tax / GST:</span>
                <span>{money(calculatedTax)}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Freight & Handling:</span>
                <span>{money(freightAmount)}</span>
              </div>
              <div className="flex justify-between text-sm font-bold text-slate-900 pt-2 border-t border-slate-300">
                <span>Total Billed Amount:</span>
                <span>{money(totalAmount)}</span>
              </div>
              <div className="flex justify-between text-xs font-semibold text-emerald-700">
                <span>Total Disbursed (Paid):</span>
                <span>-{money(paidAmount)}</span>
              </div>
              <div className="flex justify-between text-sm font-black text-rose-700 pt-1 border-t-2 border-slate-900 bg-slate-50 p-1.5 rounded">
                <span>Outstanding Balance Due:</span>
                <span>{money(balanceDue)}</span>
              </div>
            </div>
          </div>

          {/* Legal Signatures & Authorization Blocks */}
          <div className="pt-8 border-t border-slate-300 grid grid-cols-2 gap-12 text-center text-xs">
            <div className="space-y-8">
              <div className="border-b border-slate-400 pb-1 h-12 flex items-end justify-center">
                <span className="font-mono text-slate-400 text-[11px] italic">GRN Intake Verified & Stamped</span>
              </div>
              <div>
                <p className="font-bold text-slate-900">Warehouse Receiving Dock Inspector</p>
                {companyName && <p className="text-[11px] text-slate-500">{companyName}</p>}
              </div>
            </div>

            <div className="space-y-8">
              <div className="border-b border-slate-400 pb-1 h-12 flex items-end justify-center">
                <span className="font-mono text-slate-400 text-[11px] italic">Accounts Payable Authorization</span>
              </div>
              <div>
                <p className="font-bold text-slate-900">Corporate Finance & Comptroller</p>
                {companyName && <p className="text-[11px] text-slate-500">{companyName}</p>}
              </div>
            </div>
          </div>

          {/* Footer Notice */}
          <div className="text-center text-[11px] text-slate-400 pt-4 border-t border-slate-100">
            Official record generated by Evenmore ERP • Retain this voucher for tax compliance & financial auditing.
          </div>
        </div>
        </div>

        {/* Modal Footer (Screen Only) */}
        <div className="bg-slate-100 p-4 border-t border-slate-200 flex flex-wrap lg:flex-nowrap justify-between items-center gap-2 lg:gap-0 no-print shrink-0">
          <span className="text-xs text-slate-500">
            Press <strong>Ctrl+P</strong> or click <strong>Print</strong> to generate a clean A4 PDF.
          </span>
          <div className="flex items-center gap-2">
            <button onClick={onClose} className="px-4 py-2 border border-border bg-card hover:bg-card-hover text-text rounded-xl font-semibold text-xs cursor-pointer transition">
              Close
            </button>
            <button onClick={handlePrint} className="px-4 py-2 bg-primary hover:bg-primary-dark text-white rounded-xl font-semibold text-xs flex items-center gap-1.5 transition-all active:scale-[0.99] cursor-pointer shadow-2xs">
              <Printer size={14}/>
              Print Bill
            </button>
          </div>
        </div>
      </div>
    </div>);
};
