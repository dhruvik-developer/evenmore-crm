import React, { useEffect, useRef, useState } from 'react';
import { X, Printer, CheckCircle2, FileText, Download, Loader2 } from 'lucide-react';
import { downloadElementAsPdf } from '../../services/exportUtils';
import { useERP } from '../../context/ERPContext';
import { addressBlockLines, companyInitial, joinNonEmpty, pickPrintBankAccount } from './printLetterhead';
import { LetterpadBrand, LetterpadFooter } from './SalesLetterpad';
import { GstinNotSetNotice, resolvePrintTaxIdentity } from './printTaxIdentity';
import { lineSpecText, lineTotalWeight, formatKg } from '../../utils/salesLineMetal';
import { formatDateDDMMYYYY } from '../../utils/dateUtils';

// Letterpad (documents/sewen letter pad.pdf). The previous letterhead block is
// kept below, switched off -- flip this to restore it.
const USE_LEGACY_LETTERHEAD = false;
export const PrintInvoiceModal = ({ isOpen, onClose, invoice, balanceDue = 0, }) => {
    const { companyProfile, currency, bankAccounts, resolvePartyAddresses } = useERP();
    // GST split: same state as the place of supply → CGST+SGST, otherwise IGST.
    // Without both states known the invoice shows one combined GST line.
    const companyName = companyProfile?.name || '';
    const companyShort = companyInitial(companyName);
    // Owner decision 4: the seller GSTIN / PAN / address is the document's
    // branch registration, else the company profile (resolved server-side).
    const taxIds = resolvePrintTaxIdentity(invoice, companyProfile, { side: 'sales' });
    const gstin = taxIds.ours.gstin;
    const pan = taxIds.ours.pan;
    const companyAddress = taxIds.ours.address;
    const phone = companyProfile?.phone || '';
    const taxLine = joinNonEmpty([gstin && `GSTIN: ${gstin}`, pan && `PAN: ${pan}`]);
    const contactLine = joinNonEmpty([phone && `Phone: ${phone}`, companyProfile?.email && `Email: ${companyProfile.email}`], ' | ');
    const profileStateCode = String(companyProfile?.stateCode || '');
    // The GST split keeps reading the company profile (unchanged by decision 4).
    const companyStateCode = (String(companyProfile?.gstin || '').slice(0, 2) || (/^\d{2}$/.test(profileStateCode) ? profileStateCode : '')).toUpperCase();
    // The modal stays mounted with `invoice={null}` while closed, and this runs
    // above the `if (!isOpen || !invoice)` return — the hook below has to keep
    // its unconditional call site, so read defensively rather than moving it.
    const posRaw = String(invoice?.placeOfSupplyState || invoice?.placeOfSupply || invoice?.shippingState || '');
    const posMatch = posRaw.match(/(\d{2})/);
    const posStateCode = posMatch ? posMatch[1] : posRaw.slice(0, 2).toUpperCase();
    const hasStates = Boolean(companyStateCode && posStateCode);
    const isIntraState = hasStates && companyStateCode === posStateCode;
    const moneySymbol = (currency || '').includes('INR') ? '₹' : '₹';
    const money = (v) => `${moneySymbol}${(Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    // Split every line's GST into CGST+SGST (intra-state) or IGST (inter-state)
    const lineTaxBreakdown = (it) => {
        const gross = (Number(it.qty) || 0) * (Number(it.rate) || 0);
        const discPct = Number(it.discount ?? it.discount_pct ?? 0);
        const discAmt = gross * (discPct / 100);
        const taxable = Math.max(0, gross - discAmt);
        const rate = Number(it.tax ?? it.taxRate ?? it.tax_pct ?? 18);
        const taxAmt = taxable * (rate / 100);
        return hasStates
            ? { gross, discAmt, taxable, rate, taxAmt, cgst: isIntraState ? taxAmt / 2 : 0, sgst: isIntraState ? taxAmt / 2 : 0, igst: isIntraState ? 0 : taxAmt }
            : { gross, discAmt, taxable, rate, taxAmt, cgst: taxAmt / 2, sgst: taxAmt / 2, igst: 0 };
    };
    const sheetRef = useRef(null);
    const [downloading, setDownloading] = useState(false);

    // UX only: Esc dismisses. No logic changes.
    useEffect(() => {
        if (!isOpen) return;
        const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [isOpen, onClose]);
    if (!isOpen || !invoice)
        return null;
    const handlePrint = () => {
        window.print();
    };
    const handleDirectDownload = async () => {
        if (!sheetRef.current || downloading) return;
        setDownloading(true);
        try {
            await downloadElementAsPdf(sheetRef.current, `Invoice_${invoice.invoiceNumber || 'Document'}.pdf`);
        } finally {
            setDownloading(false);
        }
    };
    const isPaid = invoice.status === 'Paid' || balanceDue <= 0.01;
    const totalAmount = invoice.total || 0;
    const paidAmount = isPaid ? totalAmount : Math.max(0, totalAmount - balanceDue);
    const bank = pickPrintBankAccount(bankAccounts, companyProfile?.bankAccountId);
    // Replaced (Sales upgrade §5): the invoice (bill-to) address with its full
    // detail, plus the delivery (ship-to) address it was dispatched to.
    // const customerAddress = addressLines(invoice.billingAddress || invoice.shippingAddress
    //     || resolvePartyAddresses?.(invoice.customerId, invoice.customer)?.billing);
    const customerAddress = addressBlockLines(invoice.billingAddress || invoice.shippingAddress
        || resolvePartyAddresses?.(invoice.customerId, invoice.customer)?.billing);
    const deliveryAddress = addressBlockLines(invoice.shippingAddress);
    return (<div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto print:p-0 print:static print:bg-white print:backdrop-blur-none">
      <div className="bg-white rounded-2xl border border-slate-300 shadow-2xl max-w-4xl w-full my-auto overflow-hidden flex flex-col print:border-none print:shadow-none print:w-full print:max-w-none print:rounded-none">
        {/* Top Control Bar (Screen Only) */}
        <div className="bg-[#1F2E4A] text-white px-4 sm:px-6 py-3 flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 lg:gap-0 no-print shrink-0">
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-blue-300"/>
            <span className="font-bold text-sm tracking-tight">
              Official Tax Invoice Document — {invoice.invoiceNumber}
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

        {/* Real Invoice Sheet (A4 Proportion) */}
        <div className="overflow-x-auto p-2 sm:p-6 lg:p-0 print:p-0 print:overflow-visible">
        <div ref={sheetRef} className="p-8 sm:p-12 min-w-[720px] lg:min-w-0 print:min-w-0 text-slate-800 bg-white font-sans text-xs space-y-6 printable-document">
          {/* Header / Letterhead */}
          <div className="flex items-start justify-between border-b-2 border-slate-900 pb-6">
            {USE_LEGACY_LETTERHEAD ? (
            <div className="space-y-1">
              <div className="flex items-center gap-2.5">
                {companyShort && (<div className="w-9 h-9 rounded-lg bg-[#1F2E4A] text-white flex items-center justify-center font-bold text-lg font-mono">
                  {companyShort}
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
            ) : <LetterpadBrand company={taxIds.company} />}

            {/* Invoice Meta Block */}
            <div className="text-right space-y-1">
              <span className="inline-block px-3 py-1 bg-slate-900 text-white font-bold font-mono text-xs uppercase tracking-wider rounded">
                COMMERCIAL TAX INVOICE
              </span>
              <div className="pt-2 font-mono">
                <p className="text-lg font-black text-slate-900">{invoice.invoiceNumber}</p>
                <p className="text-xs text-slate-600">
                  Invoice Date: <strong className="text-slate-900">{formatDateDDMMYYYY(invoice.date)}</strong>
                </p>
                {invoice.dueDate && (<p className="text-xs text-slate-600">
                  Payment Due: <strong className="text-slate-900">{formatDateDDMMYYYY(invoice.dueDate)}</strong>
                </p>)}
                {invoice.salesOrderRef && (<p className="text-xs text-blue-700 font-semibold">
                  Reference: {invoice.salesOrderRef}
                </p>)}
                {/* Quotation-first chain: the order and quotation this invoice bills. */}
                {!invoice.salesOrderRef && invoice.salesOrderNumber && (<p className="text-xs text-blue-700 font-semibold">
                  Sales Order: {invoice.salesOrderNumber}
                </p>)}
                {invoice.quotationNumber && (<p className="text-xs text-slate-600">
                  Quotation: {invoice.quotationNumber}
                </p>)}
              </div>

              {/* Status Stamp */}
              <div className="pt-1">
                {isPaid ? (<span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 bg-emerald-50 border-2 border-emerald-600 px-3 py-0.5 rounded uppercase tracking-wider">
                    <CheckCircle2 size={12}/> PAID IN FULL
                  </span>) : (<span className="inline-flex items-center gap-1 text-[11px] font-bold text-rose-800 bg-rose-50 border-2 border-rose-600 px-3 py-0.5 rounded uppercase tracking-wider">
                    PAYMENT DUE
                  </span>)}
              </div>
            </div>
          </div>

          {/* Two-Column Billing Parties Info */}
          <div className="grid grid-cols-2 gap-6 bg-slate-50/80 p-4 rounded-xl border border-slate-200">
            {/* Seller */}
            <div className="space-y-1">
              <span className="text-[11px] font-bold uppercase text-slate-400 tracking-wider">
                ISSUED BY (SELLER)
              </span>
              <p className="text-sm font-bold text-slate-900">{companyName || '—'}</p>
              {taxLine && <p className="text-slate-500 text-[11px]">{taxLine}</p>}
              {companyAddress && <p className="text-slate-500 text-[11px]">{companyAddress}</p>}
            </div>

            {/* Customer */}
            <div className="space-y-1 border-l border-slate-200 pl-6">
              <span className="text-[11px] font-bold uppercase text-slate-400 tracking-wider">
                BILLED TO (CLIENT ACCOUNT)
              </span>
              <div className="flex items-center gap-2">
                <p className="text-sm font-bold text-slate-900">{invoice.customer || invoice.partyName || '—'}</p>
                {invoice.isOneTimeParty && (
                  <span className="text-[11px] font-semibold text-slate-500 bg-slate-200 px-1.5 py-0.2 rounded uppercase">
                    {invoice.partyType || 'Walk-in'}
                  </span>
                )}
              </div>
              {/* [PHASE-2E.1] buyer GSTIN + place of supply drives intra/inter-state split */}
              <p className="text-slate-500 text-[11px]">
                GSTIN: {taxIds.party.label}
                {hasStates ? ` • Place of Supply: ${posStateCode}` : invoice.placeOfSupply ? ` • Place of Supply: ${invoice.placeOfSupply}` : ''}
              </p>
              {(invoice.partyPhone || invoice.partyEmail) && (
                <p className="text-slate-500 text-[11px]">
                  {[invoice.partyPhone, invoice.partyEmail].filter(Boolean).join(' | ')}
                </p>
              )}
              {customerAddress.map((line, i) => (<p key={i} className="text-slate-500 text-[11px]">{line}</p>))}
              {deliveryAddress.length > 0 && (
                <div className="pt-1.5">
                  <span className="text-[11px] font-bold uppercase text-slate-400 tracking-wider">Ship To (Delivery Address)</span>
                  {deliveryAddress.map((line, i) => (<p key={i} className="text-slate-500 text-[11px]">{line}</p>))}
                </div>
              )}
              {invoice.dueDate && <p className="text-slate-500 text-[11px]">Payment Due: {formatDateDDMMYYYY(invoice.dueDate)}</p>}
            </div>
          </div>

          {/* Itemized Commercial Table */}
          <div className="space-y-2">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-y-2 border-slate-800 bg-slate-100 text-slate-700 font-bold uppercase tracking-wider text-[11px]">
                  <th className="py-2.5 px-3 w-10 text-center">#</th>
                  <th className="py-2.5 px-3">Item SKU & Product Description</th>
                  <th className="py-2.5 px-3 text-center">HSN/SAC</th>
                  <th className="py-2.5 px-3 text-center">Qty</th>
                  <th className="py-2.5 px-3 text-right">Unit Price ({moneySymbol})</th>
                  <th className="py-2.5 px-3 text-center">Disc %</th>
                  <th className="py-2.5 px-3 text-center">Tax %</th>
                  <th className="py-2.5 px-3 text-right">Amount ({moneySymbol})</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {(!invoice.items || invoice.items.length === 0) ? (<tr>
                    <td colSpan={8} className="py-4 px-3 text-center text-slate-400 italic">No line items.</td>
                  </tr>) : ((invoice?.items || []).map((it, idx) => {
                    const taxInfo = lineTaxBreakdown(it);
                    return (<tr key={idx} className="hover:bg-slate-50/50">
                      <td className="py-2.5 px-3 text-center font-mono text-slate-500">{idx + 1}</td>
                      <td className="py-2.5 px-3">
                        <p className="font-bold text-slate-900">{it.description || it.itemSku || 'Part Description'}</p>
                        {it.itemSku && <p className="text-[11px] text-slate-500 font-mono">SKU: {it.itemSku}</p>}
                        {lineSpecText(it) && <p className="text-[11px] text-slate-500">{lineSpecText(it)}</p>}
                      </td>
                      {/* [PHASE-2E.1] HSN/SAC code for GST e-invoice compliance */}
                      <td className="py-2.5 px-3 text-center font-mono text-slate-600">{it.hsnCode || it.hsnSac || '—'}</td>
                      <td className="py-2.5 px-3 text-center font-mono font-semibold text-slate-800">{it.qty}{it.uom ? ` ${it.uom}` : ''}</td>
                      <td className="py-2.5 px-3 text-right font-mono">{money(it.rate)}</td>
                      <td className="py-2.5 px-3 text-center text-slate-500 font-mono">{it.discount || 0}%</td>
                      <td className="py-2.5 px-3 text-center text-slate-500 font-mono">{it.tax || 0}%</td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900">
                        {money(it.amount || it.qty * it.rate)}
                      </td>
                    </tr>);
                  }))}
              </tbody>
            </table>
            {(invoice.items || []).some((it) => Number(it.unitWeight) > 0) && (
              <p className="text-[11px] text-slate-500 text-right font-mono">
                Total weight: {formatKg((invoice.items || []).reduce((acc, it) => acc + lineTotalWeight(it), 0))} (theoretical)
              </p>
            )}
          </div>

          {/* Subtotals & Payment Remittance */}
          <div className="flex items-start justify-between pt-3 border-t-2 border-slate-800">
            {/* Wire / Bank Instructions */}
            {bank ? (<div className="max-w-xs space-y-1.5 bg-slate-50 p-3 rounded-lg border border-slate-200">
              <span className="font-bold text-[11px] uppercase text-slate-600 tracking-wider">
                Payment &amp; Remittance Details
              </span>
              <p className="text-[11px] text-slate-600">{joinNonEmpty([bank.bankName || bank.name, bank.branch], ' — ')}</p>
              <p className="text-[11px] text-slate-600 font-mono">{joinNonEmpty([`Account #: ${bank.accountNumber}`, bank.ifsc && `IFSC: ${bank.ifsc}`])}</p>
              <p className="text-[11px] text-slate-500 italic">Please include Invoice # on all transfers.</p>
            </div>) : <div />}

            {/* Totals */}
            <div className="w-72 space-y-1.5 font-mono text-xs text-right">
              {(() => {
                const tx = (invoice.items || []).reduce((s, it) => {
                  const b = lineTaxBreakdown(it);
                  return {
                    subtotal: s.subtotal + b.gross,
                    discount: s.discount + b.discAmt,
                    taxable: s.taxable + b.taxable,
                    cgst: s.cgst + b.cgst,
                    sgst: s.sgst + b.sgst,
                    igst: s.igst + b.igst,
                  };
                }, { subtotal: 0, discount: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0 });

                const subtotalVal = invoice.subtotal != null ? Number(invoice.subtotal) : tx.subtotal;
                const discountVal = invoice.totalDiscount != null ? Number(invoice.totalDiscount) : tx.discount;
                const taxableVal = invoice.taxableValue != null ? Number(invoice.taxableValue) : (subtotalVal - discountVal);
                const cgstVal = invoice.cgst != null ? Number(invoice.cgst) : tx.cgst;
                const sgstVal = invoice.sgst != null ? Number(invoice.sgst) : tx.sgst;
                const igstVal = invoice.igst != null ? Number(invoice.igst) : tx.igst;
                const totalTaxVal = invoice.totalTax != null ? Number(invoice.totalTax) : (cgstVal + sgstVal + igstVal);
                const freightVal = Number(invoice.freightCharges ?? invoice.freight ?? 0);
                const otherChargesVal = Number(invoice.otherCharges ?? 0);
                const roundOffVal = Number(invoice.roundOff ?? 0);
                const grandTotalVal = invoice.total != null ? Number(invoice.total) : (taxableVal + totalTaxVal + freightVal + otherChargesVal + roundOffVal);

                return (
                  <>
                    <div className="flex justify-between text-slate-600">
                      <span>Subtotal (Goods):</span>
                      <span>{money(subtotalVal)}</span>
                    </div>
                    {discountVal > 0 && (
                      <div className="flex justify-between text-slate-600">
                        <span>Total Discount:</span>
                        <span>-{money(discountVal)}</span>
                      </div>
                    )}
                    <div className="flex justify-between text-slate-600 font-semibold">
                      <span>Taxable Value:</span>
                      <span>{money(taxableVal)}</span>
                    </div>
                    {hasStates
                      ? (isIntraState
                        ? <>
                            <div className="flex justify-between text-slate-600"><span>CGST:</span><span>{money(cgstVal)}</span></div>
                            <div className="flex justify-between text-slate-600"><span>SGST:</span><span>{money(sgstVal)}</span></div>
                          </>
                        : <div className="flex justify-between text-slate-600"><span>IGST:</span><span>{money(igstVal)}</span></div>)
                      : <div className="flex justify-between text-slate-600"><span>GST:</span><span>{money(totalTaxVal)}</span></div>}
                    {freightVal > 0 && (
                      <div className="flex justify-between text-slate-600">
                        <span>Freight:</span>
                        <span>{money(freightVal)}</span>
                      </div>
                    )}
                    {otherChargesVal !== 0 && (
                      <div className="flex justify-between text-slate-600">
                        <span>Other Charges:</span>
                        <span>{money(otherChargesVal)}</span>
                      </div>
                    )}
                    {roundOffVal !== 0 && (
                      <div className="flex justify-between text-slate-600">
                        <span>Round Off:</span>
                        <span>{money(roundOffVal)}</span>
                      </div>
                    )}
                    <div className="flex justify-between text-sm font-bold text-slate-900 pt-2 border-t border-slate-300">
                      <span>Grand Invoice Total:</span>
                      <span>{money(grandTotalVal)}</span>
                    </div>
                  </>
                );
              })()}
              <div className="flex justify-between text-xs font-semibold text-emerald-700">
                <span>Payments Received:</span>
                <span>-{money(paidAmount)}</span>
              </div>
              <div className="flex justify-between text-sm font-black text-slate-900 pt-1 border-t-2 border-slate-900 bg-slate-50 p-1.5 rounded">
                <span>Net Balance Due:</span>
                <span className={balanceDue > 0 ? 'text-rose-700' : 'text-emerald-700'}>
                  {money(balanceDue)}
                </span>
              </div>
            </div>
          </div>

          {/* Authorization & Signatures */}
          <div className="pt-8 border-t border-slate-300 grid grid-cols-2 gap-12 text-center text-xs">
            <div className="space-y-8">
              <div className="border-b border-slate-400 pb-1 h-12 flex items-end justify-center">
                <span className="font-mono text-slate-400 text-[11px] italic">Client Acceptance Signature</span>
              </div>
              <div>
                <p className="font-bold text-slate-900">Authorized Customer Representative</p>
                <p className="text-[11px] text-slate-500">Sign & Date upon Receiving Consignment</p>
              </div>
            </div>

            <div className="space-y-8">
              <div className="border-b border-slate-400 pb-1 h-12 flex items-end justify-center">
                <span className="font-mono text-slate-400 text-[11px] italic">Company Seal &amp; Authorization</span>
              </div>
              <div>
                <p className="font-bold text-slate-900">Chief Financial Officer / Billing Controller</p>
                {companyName && <p className="text-[11px] text-slate-500">{companyName}</p>}
              </div>
            </div>
          </div>

          {/* Footer Notice */}
          <div className="text-center text-[11px] text-slate-400 pt-4 border-t border-slate-100">
            Thank you for your business! All deliveries are subject to {companyName ? `${companyName} standard` : 'our standard'} Terms of Supply.
          </div>
          <LetterpadFooter company={companyProfile} />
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
              Print Invoice
            </button>
          </div>
        </div>
      </div>
    </div>);
};
