import React, { useState, useEffect } from 'react';
import { X, ShoppingBag, CheckCircle2, ShieldAlert, Trash2 } from 'lucide-react';
import { useERP } from '../../context/ERPContext';
import { getCurrentDateFormatted, getCurrentISODate } from '../../utils/dateUtils';
import { sanitizeNumberInput, handleNumberInputFocus } from '../../utils/stringUtils';
import { Modal } from '../ui/Modal';
import { generateShortagePOs } from '../../services/purchaseShortageService';
import { tenantCurrencySymbol, formatTenantAmount } from '../../utils/currencyUtils';

const cellInput = 'w-full p-1.5 border border-border rounded-lg bg-card text-text text-xs';

/**
 * V2 phase 4 -- "Generate PO for Missing Parts". Every net-short part is a
 * row whose vendor, quantity and rate can be changed before the server raises
 * one PO per vendor, linked back to `source` ({ type, id, number }).
 */
const ShortagePOModal = ({ isOpen, onClose, shortageLines, source, onCreated }) => {
  const { vendors = [], showToast, formatCurrency } = useERP() || {};
  const activeVendors = (vendors || []).filter((v) => String(v?.status || '').toLowerCase() !== 'inactive');
  const [rows, setRows] = useState([]);
  const [status, setStatus] = useState('Draft');
  const [expectedDate, setExpectedDate] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setRows((shortageLines || []).map((row) => ({
      itemId: row.itemId,
      label: `[${row.sku}] ${row.name}`,
      uom: row.uom,
      shortageQty: Number(row.shortageQty) || 0,
      // Order at least the MOQ (the server's suggestion); the user may lower it.
      qty: Math.max(Number(row.shortageQty) || 0, Number(row.suggestedQty) || 0),
      moq: Number(row.moq) || 0,
      // Without view_purchase the server hides rates; blank = item cost price server-side.
      rate: row.rate !== undefined && row.rate !== null ? Number(row.rate) : '',
      vendorId: row.vendorId || '',
      include: true,
    })));
    setStatus('Draft');
    setExpectedDate('');
    setError('');
  }, [isOpen, shortageLines]);

  const setRow = (index, patch) => setRows((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  const chosen = rows.filter((r) => r.include);
  const total = chosen.reduce((sum, r) => sum + (Number(r.qty) || 0) * (Number(r.rate) || 0), 0);
  const vendorCount = new Set(chosen.map((r) => r.vendorId).filter(Boolean)).size;

  const submit = async () => {
    setError('');
    if (chosen.length === 0) { setError('Select at least one part to order.'); return; }
    const missingVendor = chosen.find((r) => !r.vendorId);
    if (missingVendor) { setError(`Choose a vendor for ${missingVendor.label}.`); return; }
    const badQty = chosen.find((r) => !(Number(r.qty) > 0));
    if (badQty) { setError(`Enter a quantity for ${badQty.label}.`); return; }
    setSubmitting(true);
    try {
      const res = await generateShortagePOs({
        sourceType: source?.type,
        sourceId: source?.id,
        sourceNumber: source?.number,
        requirements: source?.requirements,
        status,
        expectedDate: expectedDate || undefined,
        lines: chosen.map((r) => ({
          itemId: r.itemId,
          vendorId: r.vendorId,
          qty: Number(r.qty),
          ...(r.rate === '' || r.rate === undefined ? {} : { rate: Number(r.rate) || 0 }),
        })),
      });
      const numbers = (res?.purchaseOrders || []).map((po) => po.po_number || po.poNumber).filter(Boolean);
      showToast?.(`Purchase order${numbers.length > 1 ? 's' : ''} ${numbers.join(', ')} created for ${source?.number || 'the shortage'}.`);
      onCreated?.(res);
      onClose?.();
    } catch (err) {
      const fields = err?.payload?.field_errors;
      const first = fields && Object.values(fields).flat().find(Boolean);
      setError([err?.message || 'Could not create the purchase orders.', first].filter(Boolean).join(' '));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      size="xl"
      title="Generate PO for Missing Parts"
      subtitle={`Net shortage for ${source?.number || source?.type || 'this document'} after stock and open purchase orders`}
      footer={(
        <div className="flex flex-wrap items-center justify-between gap-2 w-full">
          <span className="text-xs text-text-secondary">
            {chosen.length} part{chosen.length === 1 ? '' : 's'} · {vendorCount} PO{vendorCount === 1 ? '' : 's'} ·{' '}
            <strong className="text-text">{formatCurrency ? formatCurrency(total) : total.toFixed(2)}</strong>
          </span>
          <div className="flex gap-2">
            <button type="button" className="btn-outline btn-sm" onClick={onClose} disabled={submitting}>Cancel</button>
            <button type="button" className="btn-primary btn-sm" onClick={submit} disabled={submitting} data-testid="shortage-po-submit">
              <CheckCircle2 className="w-3.5 h-3.5" /> {submitting ? 'Creating…' : `Create ${status} PO${vendorCount === 1 ? '' : 's'}`}
            </button>
          </div>
        </div>
      )}
    >
      <div className="space-y-3 text-xs">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="block">
            <span className="block text-[11px] font-semibold text-text-secondary mb-1">Create as</span>
            <select className={cellInput} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="Draft">Draft PO</option>
              <option value="Issued">Issued PO</option>
            </select>
          </label>
          <label className="block">
            <span className="block text-[11px] font-semibold text-text-secondary mb-1">Expected delivery</span>
            <input type="date" className={cellInput} min={getCurrentISODate()} value={expectedDate} onChange={(e) => setExpectedDate(e.target.value)} />
          </label>
        </div>
        <div className="overflow-x-auto border border-border rounded-xl">
          <table className="w-full text-xs">
            <thead className="bg-surface text-text-secondary">
              <tr>
                <th className="p-2 text-left w-8"></th>
                <th className="p-2 text-left">Part</th>
                <th className="p-2 text-right">Net short</th>
                <th className="p-2 text-left min-w-[160px]">Vendor</th>
                <th className="p-2 text-right w-24">Order qty</th>
                <th className="p-2 text-right w-24">Rate ({tenantCurrencySymbol()})</th>
                <th className="p-2 w-8"></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={row.itemId} className={`border-t border-border ${row.include ? '' : 'opacity-50'}`}>
                  <td className="p-2"><input type="checkbox" aria-label={`Order ${row.label}`} checked={row.include} onChange={(e) => setRow(index, { include: e.target.checked })} /></td>
                  <td className="p-2 font-medium text-text">{row.label}</td>
                  <td className="p-2 text-right font-mono">{row.shortageQty} {row.uom}{row.moq > 0 && <span className="block text-[10px] text-muted">MOQ {row.moq}</span>}</td>
                  <td className="p-2">
                    <select className={cellInput} value={row.vendorId} onChange={(e) => setRow(index, { vendorId: e.target.value })} aria-label={`Vendor for ${row.label}`}>
                      <option value="">Choose vendor…</option>
                      {activeVendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
                    </select>
                  </td>
                  <td className="p-2">
                    <input type="number" min="0" step="any" className={`${cellInput} text-right font-mono`} value={row.qty}
                      onFocus={handleNumberInputFocus}
                      onChange={(e) => setRow(index, { qty: sanitizeNumberInput(e.target.value) })} aria-label={`Quantity for ${row.label}`} />
                  </td>
                  <td className="p-2">
                    <input type="number" min="0" step="any" className={`${cellInput} text-right font-mono`} value={row.rate} placeholder="Item cost"
                      onFocus={handleNumberInputFocus}
                      onChange={(e) => setRow(index, { rate: sanitizeNumberInput(e.target.value) })} aria-label={`Rate for ${row.label}`} />
                  </td>
                  <td className="p-2">
                    <button type="button" className="p-1 text-text-secondary hover:text-rose-600" title="Remove" onClick={() => setRows((prev) => prev.filter((_, i) => i !== index))}>
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-[11px] text-text-secondary">One purchase order is raised per vendor and linked to {source?.number || 'the source document'}. Parts already covered by stock or open POs are not offered again.</p>
        {error && <div className="p-2 rounded-lg border border-rose-200 bg-rose-50 text-rose-800 text-xs" role="alert">{error}</div>}
      </div>
    </Modal>
  );
};

export const AutoPOModal = ({
  isOpen,
  onClose,
  shortageItem,
  item,
  requiredDeficitQty,
  defaultDeficitQty,
  sourceRef,
  sourceDocNumber,
  shortageLines,
  source,
  onCreated,
}) => {
  if (Array.isArray(shortageLines)) {
    return <ShortagePOModal isOpen={isOpen} onClose={onClose} shortageLines={shortageLines} source={source} onCreated={onCreated} />;
  }
  return (
    <SingleItemAutoPOModal
      isOpen={isOpen}
      onClose={onClose}
      shortageItem={shortageItem}
      item={item}
      requiredDeficitQty={requiredDeficitQty}
      defaultDeficitQty={defaultDeficitQty}
      sourceRef={sourceRef}
      sourceDocNumber={sourceDocNumber}
    />
  );
};

const SingleItemAutoPOModal = ({
  isOpen,
  onClose,
  shortageItem,
  item,
  requiredDeficitQty,
  defaultDeficitQty,
  sourceRef,
  sourceDocNumber,
}) => {
  const { vendors = [], parties = [], items: masterItems = [], addPurchaseOrder, showToast, formatCurrency } = useERP() || {};
  const activeItem = shortageItem || item;
  const initialQty = requiredDeficitQty || defaultDeficitQty || 5;
  const activeSource = sourceRef || sourceDocNumber || 'Sales Order Shortage';
  const activeVendors = (vendors || []).filter((v) => {
    const matchingParty = (parties || []).find((p) => String(p.id) === String(v?.id) || String(p.code) === String(v?.code));
    const pStatus = matchingParty ? String(matchingParty.status || '').trim().toLowerCase() : '';
    const vStatus = String(v?.status || '').trim().toLowerCase();
    return vStatus !== 'inactive' && pStatus !== 'inactive';
  });
  const [selectedVendorId, setSelectedVendorId] = useState(activeVendors[0]?.id || '');
  const [selectedItemId, setSelectedItemId] = useState('');
  const [orderQty, setOrderQty] = useState(initialQty);
  const [unitCost, setUnitCost] = useState(0);
  const [expectedDate, setExpectedDate] = useState('In 7 business days');
  const [notes, setNotes] = useState('');

  useEffect(() => {
    if (activeItem) {
      const targetId =
        'sku' in activeItem
          ? masterItems.find((m) => m.sku === activeItem.sku)?.id || ''
          : activeItem.itemId || '';
      const matched = masterItems.find(
        (m) => m.id === targetId || m.sku === activeItem.sku || m.sku === activeItem.itemSku
      );
      if (matched) {
        setSelectedItemId(matched.id);
        setUnitCost(matched.costPrice || matched.unitCost || 0);
      }
      setOrderQty(Math.max(1, initialQty));
      setNotes(`Auto-requisition for ${activeSource} deficit replenishment`);
    } else if (masterItems.length > 0 && !selectedItemId) {
      setSelectedItemId(masterItems[0].id);
      setUnitCost(masterItems[0].costPrice || masterItems[0].unitCost || 0);
    }
  }, [activeItem, initialQty, activeSource, masterItems, selectedItemId]);

  // UX only: Esc dismisses. No logic changes.
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const targetMasterItem = masterItems.find((m) => m.id === selectedItemId) || masterItems[0];
  const selectedVendor = vendors.find((v) => v.id === selectedVendorId) || vendors[0];
  const totalPOAmount = orderQty * unitCost;

  const handleCreatePO = (e) => {
    e.preventDefault();
    if (!targetMasterItem || orderQty <= 0) return;
    if (!selectedVendor) {
      showToast?.('Add a vendor in the Parties directory before raising a purchase order.');
      return;
    }
    const lineItem = {
      id: `li-po-${Date.now()}`,
      itemId: targetMasterItem.id,
      itemSku: targetMasterItem.sku,
      description: targetMasterItem.name,
      qty: orderQty,
      rate: unitCost,
      discount: 0,
      tax: 0,
      amount: totalPOAmount,
    };
    const newPO = addPurchaseOrder?.({
      vendorId: selectedVendor.id,
      vendor: selectedVendor.name || '',
      date: getCurrentDateFormatted(),
      expectedDate: expectedDate || 'In 7 business days',
      amount: totalPOAmount,
      total: totalPOAmount,
      status: 'Issued',
      items: [lineItem],
      notes: notes || `Requisition for ${activeSource}`,
    });
    if (newPO && showToast) {
      showToast(`Replenishment Purchase Order ${newPO.poNumber} issued to ${newPO.vendor}!`);
    }
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-2 sm:p-4 animate-in fade-in duration-150 overflow-y-auto" onClick={onClose} role="dialog" aria-modal="true" aria-label="Auto-PO shortage requisition">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-lg w-full p-4 sm:p-6 text-xs flex flex-col overflow-hidden my-auto max-h-[90vh]" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-slate-200">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-amber-100 border border-amber-300 text-amber-800 flex items-center justify-center font-bold">
              <ShoppingBag className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-bold text-base text-[#1F2E4A]">Auto-PO Shortage Requisition</h3>
              <p className="text-[11px] text-slate-500">Procuring deficit stock for {activeSource}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        {/* Shortage Context Banner */}
        <div className="my-4 p-3 bg-amber-50/80 border border-amber-200 rounded-xl flex items-start gap-2.5">
          <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <p className="font-semibold text-amber-900">
              Shortage Detected: {targetMasterItem?.name || activeItem?.description || 'Item'}
            </p>
            <p className="text-[11px] text-amber-800">
              Pre-filling purchase requisition for{' '}
              <strong className="font-mono">{orderQty} units</strong> to eliminate warehouse
              deficit.
            </p>
          </div>
        </div>

        <form onSubmit={handleCreatePO} className="space-y-4 mt-4 overflow-y-auto pr-1 flex-1">
          <div>
            <label className="block font-semibold text-slate-700 mb-1">
              Target Inventory Item / SKU *
            </label>
            <select
              autoFocus
              value={selectedItemId}
              onChange={(e) => {
                setSelectedItemId(e.target.value);
                const m = masterItems.find((it) => it.id === e.target.value);
                if (m) setUnitCost(m.costPrice || m.unitCost || 100);
              }}
              className="w-full p-2 border border-slate-300 rounded-lg bg-white text-slate-800 font-medium"
              required
            >
              {(masterItems || []).map((m) => (
                <option key={m.id} value={m.id}>
                  [{m.sku}] {m.name} (Stock: {m.availableQty ?? m.stock ?? 0} Avail)
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Target Supplier / Vendor *
              </label>
              <select
                value={selectedVendorId}
                onChange={(e) => setSelectedVendorId(e.target.value)}
                className="w-full p-2 border border-slate-300 rounded-lg bg-white text-slate-800 font-medium"
                required
              >
                {(activeVendors || []).length === 0 && <option value="">No active vendors available</option>}
                {(activeVendors || []).map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}{v.paymentTerms ? ` (${v.paymentTerms})` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Expected Intake Date</label>
              <input
                type="text"
                value={expectedDate}
                onChange={(e) => setExpectedDate(e.target.value)}
                className="w-full p-2 border border-slate-300 rounded-lg bg-white text-slate-800"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Requisition Qty *</label>
              <input
                type="number"
                min="1"
                required
                value={orderQty ?? ''}
                onFocus={handleNumberInputFocus}
                onChange={(e) => {
                  const raw = e.target.value;
                  if (raw === '') { setOrderQty(''); return; }
                  const cleaned = sanitizeNumberInput(raw);
                  if (cleaned !== raw) e.target.value = cleaned;
                  setOrderQty(cleaned === '' ? '' : Math.max(1, Number(cleaned)));
                }}
                onBlur={() => {
                  if (!orderQty || Number(orderQty) < 1) setOrderQty(1);
                }}
                className="w-full p-2 border border-slate-300 rounded-lg bg-white font-mono font-bold text-sm text-slate-900"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Unit Cost Price ({tenantCurrencySymbol()})</label>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                placeholder="0.00"
                value={unitCost ?? ''}
                onFocus={handleNumberInputFocus}
                onChange={(e) => {
                  const raw = e.target.value;
                  if (raw === '') { setUnitCost(''); return; }
                  const cleaned = sanitizeNumberInput(raw);
                  if (cleaned !== raw) e.target.value = cleaned;
                  setUnitCost(cleaned === '' ? '' : Math.max(0, Number(cleaned)));
                }}
                onBlur={() => {
                  if (unitCost === '') setUnitCost(0);
                }}
                className="w-full p-2 border border-slate-300 rounded-lg bg-white font-mono text-slate-900"
              />
            </div>
          </div>

          <div>
            <label className="block font-semibold text-slate-700 mb-1">Requisition Notes</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Expedited PO for client order fulfillment"
              className="w-full p-2 border border-slate-300 rounded-lg bg-white text-slate-800"
            />
          </div>

          <div className="pt-3 border-t border-slate-200 flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 lg:gap-0">
            <div className="font-mono text-xs text-slate-600">
              Total PO:{' '}
              <strong className="text-slate-900 font-bold">
                {formatCurrency ? formatCurrency(totalPOAmount) : formatTenantAmount(totalPOAmount, { minDecimals: 2, maxDecimals: 2 })}
              </strong>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 border border-border bg-card hover:bg-card-hover text-text rounded-xl font-semibold text-xs cursor-pointer transition"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 bg-primary hover:bg-primary-dark text-white rounded-xl font-semibold text-xs shadow-2xs flex items-center gap-1.5 cursor-pointer transition-all active:scale-[0.99]"
              >
                <CheckCircle2 className="w-3.5 h-3.5" /> Issue Purchase Order
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
