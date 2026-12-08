import React, { useState, useMemo } from 'react';
import { X, AlertCircle, Sparkles, Wallet } from 'lucide-react';
import { useERP } from '../../context/ERPContext';
import { sanitizeNumberInput, handleNumberInputFocus } from '../../utils/stringUtils';

// Values must match the backend PAYMENT_MODES choices.
const PAYMENT_MODES = [
    { value: 'Bank Transfer', label: 'Bank Transfer / NEFT / RTGS', refLabel: 'UTR / Transaction #', refPlaceholder: 'e.g. UTR-982187312' },
    { value: 'Cheque', label: 'Cheque', refLabel: 'Cheque Number', refPlaceholder: 'e.g. 004512' },
    { value: 'UPI', label: 'UPI / Digital', refLabel: 'UPI Transaction ID', refPlaceholder: 'e.g. 412345678901' },
    { value: 'Cash', label: 'Cash', refLabel: 'Receipt #', refPlaceholder: 'e.g. CASH-COUNTER-01' },
    { value: 'Card', label: 'Card', refLabel: 'Card Txn / Approval #', refPlaceholder: 'e.g. APR-55123' },
];

export const RecordPartyFundsModal = ({ isOpen, onClose, party, onSaved }) => {
    const {
        invoices = [],
        purchaseBills = [],
        recordPartyFunds,
        getInvoiceOutstanding,
        getVendorAdvanceBalance,
        formatCurrency,
        getCurrentISODate,
    } = useERP();

    const [amount, setAmount] = useState('');
    const [mode, setMode] = useState('Bank Transfer');
    const [reference, setReference] = useState('');
    const [description, setDescription] = useState('');
    const [paymentDate, setPaymentDate] = useState(() => (getCurrentISODate ? getCurrentISODate() : new Date().toISOString().split('T')[0]));
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [errorMsg, setErrorMsg] = useState('');
    const [selectedRole, setSelectedRole] = useState(() => (party?.type === 'Vendor' ? 'Vendor' : 'Customer'));

    const isVendor = party?.type === 'Vendor' || (party?.type === 'Both' && selectedRole === 'Vendor');

    // Open invoices for customer
    const eligibleInvoices = useMemo(() => {
        if (!party || isVendor) return [];
        return invoices.filter((inv) => {
            const matchesParty =
                (inv.customerId && (inv.customerId === party.id || inv.customerId === party.code)) ||
                (inv.partyId && (inv.partyId === party.id || inv.partyId === party.code)) ||
                (inv.customer && String(inv.customer).trim().toLowerCase() === String(party.name).trim().toLowerCase()) ||
                (inv.partyName && String(inv.partyName).trim().toLowerCase() === String(party.name).trim().toLowerCase());

            if (!matchesParty) return false;
            if (inv.status === 'Cancelled' || inv.status === 'Draft' || inv.finalized === false) return false;
            const out = getInvoiceOutstanding(inv.id);
            return out.balanceDue > 0.01;
        });
    }, [invoices, party, isVendor, getInvoiceOutstanding]);

    // Open bills for vendor
    const eligibleBills = useMemo(() => {
        if (!party || !isVendor) return [];
        return purchaseBills.filter((b) => {
            const matchesParty =
                (b.vendorId && (b.vendorId === party.id || b.vendorId === party.code)) ||
                (b.partyId && (b.partyId === party.id || b.partyId === party.code)) ||
                (b.vendor && String(b.vendor).trim().toLowerCase() === String(party.name).trim().toLowerCase()) ||
                (b.partyName && String(b.partyName).trim().toLowerCase() === String(party.name).trim().toLowerCase());

            if (!matchesParty) return false;
            if (b.status === 'Cancelled' || b.status === 'Paid') return false;
            const due = b.balanceDue !== undefined && b.balanceDue !== null
                ? Number(b.balanceDue)
                : Math.max(0, (Number(b.total) || Number(b.amount) || 0) - (Number(b.paidAmount) || Number(b.amountPaid) || 0));
            return due > 0.01;
        });
    }, [purchaseBills, party, isVendor]);

    const totalDue = useMemo(() => {
        if (isVendor) {
            return eligibleBills.reduce((sum, b) => {
                const due = b.balanceDue !== undefined && b.balanceDue !== null
                    ? Number(b.balanceDue)
                    : Math.max(0, (Number(b.total) || Number(b.amount) || 0) - (Number(b.paidAmount) || Number(b.amountPaid) || 0));
                return sum + due;
            }, 0);
        }
        return eligibleInvoices.reduce((sum, inv) => sum + (getInvoiceOutstanding(inv.id)?.balanceDue || 0), 0);
    }, [isVendor, eligibleBills, eligibleInvoices, getInvoiceOutstanding]);

    const currentBalance = Number(party?.balance || 0);

    const availableAdvance = useMemo(() => {
        if (!party) return 0;
        if (isVendor) {
            if (Number(party.availableCredit || 0) > 0) return Number(party.availableCredit);
            const vendAdv = getVendorAdvanceBalance ? getVendorAdvanceBalance(party.id, party.name) : 0;
            if (vendAdv > 0) return vendAdv;
            if (currentBalance > 0) return currentBalance;
            return 0;
        }
        if (Number(party.availableCredit || 0) > 0) return Number(party.availableCredit);
        if (currentBalance < 0) return Math.abs(currentBalance);
        return 0;
    }, [party, currentBalance, isVendor, getVendorAdvanceBalance]);

    const numAmount = Number(amount) || 0;
    const newAvailableAdvance = Math.round((availableAdvance + numAmount) * 100) / 100;
    const newBalance = isVendor
        ? Math.round((currentBalance + numAmount) * 100) / 100
        : Math.round((currentBalance - numAmount) * 100) / 100;

    const modeConfig = PAYMENT_MODES.find((m) => m.value === mode) || PAYMENT_MODES[0];

    if (!isOpen || !party) return null;

    const handleSubmit = async (e) => {
        e.preventDefault();
        setErrorMsg('');

        if (numAmount <= 0) {
            setErrorMsg('Please enter an advance amount greater than zero.');
            return;
        }

        setIsSubmitting(true);
        try {
            const res = await recordPartyFunds({
                partyId: party.id,
                partyName: party.name,
                partyType: isVendor ? 'Vendor' : 'Customer',
                amount: numAmount,
                mode,
                reference: reference || `ADV-${Date.now()}`,
                date: paymentDate,
                description: description || (isVendor
                    ? `Advance payment disbursed via ${modeConfig.label}`
                    : `Advance credit received via ${modeConfig.label}`),
            });

            if (res) {
                onSaved?.(res);
                onClose();
            } else {
                setErrorMsg('The advance was not saved. Please check the details and try again.');
            }
        } catch (err) {
            console.error('Failed to record advance funds:', err);
            setErrorMsg(err.message || 'Failed to record advance funds.');
        } finally {
            setIsSubmitting(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-2 sm:p-4">
            <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-xl max-h-[95vh] overflow-y-auto flex flex-col text-xs animate-in fade-in duration-150">
                {/* Header */}
                <div className="p-4 sm:p-5 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
                    <div>
                        <div className="flex items-center gap-2">
                            <span className="font-mono text-[11px] font-bold text-primary uppercase bg-blue-50 px-2 py-0.5 rounded border border-blue-200">
                                {party.code || 'PARTY'}
                            </span>
                            <span className="text-[11px] font-semibold text-slate-500">
                                {party.type || 'Customer'}
                            </span>
                        </div>
                        <h3 className="font-bold text-base text-slate-800 mt-1">
                            {isVendor ? 'Record Advance / Disbursement to Vendor' : 'Record Advance / Credit Amount'}
                        </h3>
                        <p className="text-[11px] text-slate-600 font-medium">
                            {party.name}
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
                    >
                        <X size={18} />
                    </button>
                </div>

                <form onSubmit={handleSubmit} className="p-4 sm:p-5 space-y-4">
                    {errorMsg && (
                        <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-lg text-rose-800 text-[11px] flex items-center gap-2 font-medium">
                            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                            <span>{errorMsg}</span>
                        </div>
                    )}

                    {party.type === 'Both' && (
                        <div className="flex items-center gap-2 p-2.5 bg-indigo-50/70 border border-indigo-200 rounded-xl">
                            <span className="text-[11px] font-semibold text-indigo-900 ml-1">Party Role:</span>
                            <button
                                type="button"
                                onClick={() => setSelectedRole('Customer')}
                                className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                                    !isVendor ? 'bg-indigo-600 text-white shadow-xs' : 'bg-white text-slate-700 hover:bg-slate-100 border border-slate-200'
                                }`}
                            >
                                Receive from Customer
                            </button>
                            <button
                                type="button"
                                onClick={() => setSelectedRole('Vendor')}
                                className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                                    isVendor ? 'bg-indigo-600 text-white shadow-xs' : 'bg-white text-slate-700 hover:bg-slate-100 border border-slate-200'
                                }`}
                            >
                                Disburse to Vendor
                            </button>
                        </div>
                    )}

                    {/* LIVE FINANCIAL STATUS CARDS */}
                    <div className="grid grid-cols-3 gap-2 p-3 bg-slate-50 rounded-xl border border-slate-200 text-center">
                        <div className="p-2 bg-white rounded-lg border border-slate-200 shadow-2xs">
                            <span className="text-[11px] text-slate-500 font-semibold block uppercase tracking-wider">Current Balance</span>
                            <span className={`font-mono text-xs font-bold block mt-0.5 ${
                                isVendor
                                    ? (currentBalance < 0 ? 'text-rose-600' : currentBalance > 0 ? 'text-emerald-600' : 'text-slate-700')
                                    : (currentBalance > 0 ? 'text-amber-600' : currentBalance < 0 ? 'text-emerald-600' : 'text-slate-700')
                            }`}>
                                {formatCurrency(Math.abs(currentBalance))}
                            </span>
                            <span className="text-[11px] text-slate-400 font-medium block">
                                {isVendor
                                    ? (currentBalance < 0 ? 'Payable (Due)' : currentBalance > 0 ? 'Advance Balance' : 'Settled')
                                    : (currentBalance > 0 ? 'Receivable (Due)' : currentBalance < 0 ? 'Customer Advance' : 'Settled')}
                            </span>
                        </div>

                        <div className="p-2 bg-white rounded-lg border border-slate-200 shadow-2xs">
                            <span className="text-[11px] text-slate-500 font-semibold block uppercase tracking-wider">Remaining Due</span>
                            <span className="font-mono text-xs font-bold text-rose-600 block mt-0.5">
                                {formatCurrency(totalDue)}
                            </span>
                            <span className="text-[11px] text-slate-400 font-medium block">
                                {isVendor ? eligibleBills.length : eligibleInvoices.length} Open {isVendor ? 'Bills' : 'Invoices'}
                            </span>
                        </div>

                        <div className="p-2 bg-white rounded-lg border border-slate-200 shadow-2xs">
                            <span className="text-[11px] text-slate-500 font-semibold block uppercase tracking-wider">
                                {isVendor ? 'Vendor Advance' : 'Advance Credit'}
                            </span>
                            <span className="font-mono text-xs font-bold text-emerald-600 block mt-0.5">
                                {formatCurrency(availableAdvance)}
                            </span>
                            <span className="text-[11px] text-slate-400 font-medium block">
                                Available Advance
                            </span>
                        </div>
                    </div>

                    <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-900 text-[11px] flex items-start gap-2">
                        <Wallet className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                        <span>
                            {isVendor ? (
                                <>
                                    This amount is recorded as an <strong>advance payment</strong> disbursed to {party.name}. It reduces vendor payable or builds unapplied advance balance, and deducts from your bank/cash account balance. It can be applied against purchase bills in <strong>Payment Out / Bills</strong>.
                                </>
                            ) : (
                                <>
                                    This amount is saved as <strong>advance credit</strong> for {party.name}. It adds funds to your bank/cash account balance and can later be applied to sales invoices from <strong>Payment In</strong>.
                                </>
                            )}
                        </span>
                    </div>

                    {/* ADVANCE ENTRY */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                            <label className="block font-semibold text-slate-700 mb-1">Advance Amount (₹) *</label>
                            <input
                                type="number"
                                step="0.01"
                                min="0"
                                required
                                placeholder="0.00"
                                value={amount}
                                onFocus={handleNumberInputFocus}
                                onChange={(e) => setAmount(sanitizeNumberInput(e.target.value))}
                                className="w-full border border-slate-300 rounded-lg p-2 bg-white font-mono font-bold text-slate-900"
                            />
                        </div>
                        <div>
                            <label className="block font-semibold text-slate-700 mb-1">Payment Mode *</label>
                            <select
                                value={mode}
                                onChange={(e) => setMode(e.target.value)}
                                className="w-full border border-slate-300 rounded-lg p-2 bg-white text-slate-800 font-medium"
                            >
                                {PAYMENT_MODES.map((m) => (
                                    <option key={m.value} value={m.value}>{m.label}</option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className="block font-semibold text-slate-700 mb-1">{modeConfig.refLabel}</label>
                            <input
                                type="text"
                                placeholder={modeConfig.refPlaceholder}
                                value={reference}
                                onChange={(e) => setReference(e.target.value)}
                                className="w-full border border-slate-300 rounded-lg p-2 bg-white font-mono text-slate-800"
                            />
                        </div>
                        <div>
                            <label className="block font-semibold text-slate-700 mb-1">{isVendor ? 'Disbursement Date' : 'Receipt Date'}</label>
                            <input
                                type="date"
                                required
                                value={paymentDate}
                                onChange={(e) => setPaymentDate(e.target.value)}
                                className="w-full border border-slate-300 rounded-lg p-2 bg-white text-slate-800"
                            />
                        </div>
                        <div className="sm:col-span-2">
                            <label className="block font-semibold text-slate-700 mb-1">Description / Memo</label>
                            <input
                                type="text"
                                placeholder={isVendor ? 'Advance disbursement narrative...' : 'Payment narrative...'}
                                value={description}
                                onChange={(e) => setDescription(e.target.value)}
                                className="w-full border border-slate-300 rounded-lg p-2 bg-white text-slate-800"
                            />
                        </div>
                    </div>

                    {/* LIVE PREVIEW */}
                    <div className="p-3 bg-gradient-to-br from-slate-50 to-blue-50/40 border border-blue-200/80 rounded-xl space-y-2">
                        <div className="flex items-center justify-between pb-1.5 border-b border-blue-200/60 font-semibold">
                            <span className="text-slate-700 flex items-center gap-1.5 font-bold">
                                <Sparkles className="w-3.5 h-3.5 text-primary" /> {isVendor ? 'Advance Being Disbursed:' : 'Advance Being Added:'}
                            </span>
                            <div className="text-right">
                                <span className="font-mono text-sm font-extrabold text-slate-900">{formatCurrency(numAmount)}</span>
                                <span className="block text-[11px] text-slate-400 font-normal">via {modeConfig.label}</span>
                            </div>
                        </div>

                        {numAmount > 0 && (
                            <div className="grid grid-cols-2 gap-2 pt-1 text-[11px]">
                                <div className="p-2 bg-white rounded-lg border border-slate-200">
                                    <span className="text-[11px] text-slate-500 font-medium block">
                                        {isVendor ? 'New Vendor Advance' : 'New Advance Credit'}
                                    </span>
                                    <span className="font-mono font-bold text-emerald-600 block">{formatCurrency(newAvailableAdvance)}</span>
                                    <span className="text-[11px] text-slate-400 block">
                                        {isVendor ? 'Available to settle bills' : 'Available to pay invoices'}
                                    </span>
                                </div>
                                <div className="p-2 bg-white rounded-lg border border-slate-200">
                                    <span className="text-[11px] text-slate-500 font-medium block">New Live Balance</span>
                                    <span className={`font-mono font-bold block ${
                                        isVendor
                                            ? (newBalance < 0 ? 'text-rose-600' : 'text-emerald-600')
                                            : (newBalance > 0 ? 'text-amber-600' : 'text-emerald-600')
                                    }`}>
                                        {formatCurrency(Math.abs(newBalance))}
                                    </span>
                                    <span className="text-[11px] text-slate-400 block">
                                        {isVendor
                                            ? (newBalance < 0 ? 'Net Payable (Due)' : 'Net Advance Balance')
                                            : (newBalance > 0 ? 'Net Receivable' : 'Net Customer Advance')}
                                    </span>
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Actions */}
                    <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                        <button
                            type="button"
                            onClick={onClose}
                            className="px-4 py-2 border border-slate-300 text-slate-700 rounded-xl hover:bg-slate-100 font-medium cursor-pointer"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            disabled={isSubmitting || numAmount <= 0}
                            className="px-4 py-2 bg-primary hover:bg-primary-dark text-white rounded-xl font-bold shadow-sm transition disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                        >
                            {isSubmitting ? 'Recording...' : 'Record Advance'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};

export default RecordPartyFundsModal;
