import React, { useEffect, useMemo, useState } from 'react';
import { Plus, Trash2, Trophy, AlertCircle, Package } from 'lucide-react';
import Modal from '../../../components/ui/Modal';
import { formatTenantAmount, tenantCurrencySymbol } from '../../../utils/currencyUtils';

function createEmptyRow() {
  return {
    id: `won-item-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: '',
    qty: 1,
    rate: '',
    description: '',
  };
}

function getItemRate(item) {
  const raw = item?.salePrice ?? item?.sellingPrice ?? item?.price ?? item?.rate ?? item?.unitPrice ?? '';
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? num : '';
}

function buildInitialRows(deal, catalogItems) {
  const activeCatalog = (catalogItems || []).filter(
    (item) => item && item.isActive !== false && item.status !== 'Inactive' && item.status !== 'Archived' && item.name
  );
  const byName = new Map(activeCatalog.map((item) => [String(item.name).trim().toLowerCase(), item]));

  if (Array.isArray(deal?.products) && deal.products.length > 0) {
    return deal.products.map((p, idx) => {
      const name = String(p?.name || p?.product || '').trim();
      const matched = byName.get(name.toLowerCase());
      const existingRate = Number(p?.rate ?? p?.price ?? 0);
      return {
        id: p?.id || `won-item-${Date.now()}-${idx}`,
        name,
        qty: Number(p?.qty ?? p?.quantity ?? 1) || 1,
        rate: existingRate > 0 ? existingRate : (matched ? getItemRate(matched) : ''),
        description: p?.description || p?.details || '',
      };
    });
  }

  const names = Array.isArray(deal?.productNames) && deal.productNames.length > 0
    ? deal.productNames
    : (deal?.product ? [deal.product] : []);

  if (names.length > 0) {
    return names.map((rawName, idx) => {
      const name = String(rawName || '').trim();
      const matched = byName.get(name.toLowerCase());
      return {
        id: `won-item-${Date.now()}-${idx}`,
        name,
        qty: 1,
        rate: matched ? getItemRate(matched) : '',
        description: '',
      };
    });
  }

  return [createEmptyRow()];
}

export default function WonDealProductModal({
  open,
  deal,
  catalogItems = [],
  submitting = false,
  onCancel,
  onSubmit,
}) {
  const [rows, setRows] = useState([createEmptyRow()]);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');

  const activeCatalog = useMemo(
    () =>
      (catalogItems || []).filter(
        (item) => item && item.isActive !== false && item.status !== 'Inactive' && item.status !== 'Archived' && item.name
      ),
    [catalogItems]
  );

  const catalogByName = useMemo(() => {
    const map = new Map();
    activeCatalog.forEach((item) => map.set(String(item.name).trim().toLowerCase(), item));
    return map;
  }, [activeCatalog]);

  useEffect(() => {
    if (open && deal) {
      setRows(buildInitialRows(deal, activeCatalog));
      setNotes(deal.notes || '');
      setError('');
    }
  }, [open, deal, activeCatalog]);

  const totalAmount = useMemo(
    () =>
      rows.reduce((sum, row) => {
        const qty = Math.max(0, Number(row.qty) || 0);
        const rate = Math.max(0, Number(row.rate) || 0);
        return sum + qty * rate;
      }, 0),
    [rows]
  );

  const handleRowChange = (id, field, value) => {
    setError('');
    setRows((prev) =>
      prev.map((row) => {
        if (row.id !== id) return row;
        if (field === 'name') {
          const matched = catalogByName.get(String(value || '').trim().toLowerCase());
          const nextRate =
            matched && (row.rate === '' || Number(row.rate) === 0)
              ? getItemRate(matched)
              : row.rate;
          return { ...row, name: value, rate: nextRate };
        }
        return { ...row, [field]: value };
      })
    );
  };

  const handleAddRow = () => {
    setRows((prev) => [...prev, createEmptyRow()]);
  };

  const handleRemoveRow = (id) => {
    setRows((prev) => (prev.length > 1 ? prev.filter((row) => row.id !== id) : prev));
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    const cleaned = rows
      .map((row) => ({
        id: row.id,
        name: String(row.name || '').trim(),
        description: String(row.description || '').trim(),
        qty: Math.max(1, Number(row.qty) || 1),
        rate: Math.max(0, Number(row.rate) || 0),
      }))
      .filter((row) => row.name.length > 0);

    if (cleaned.length === 0) {
      setError('Please enter or select at least one product the client purchased.');
      return;
    }

    const computedTotal = cleaned.reduce((sum, row) => sum + row.qty * row.rate, 0);
    if (computedTotal <= 0) {
      setError('Please enter a purchase amount greater than 0 before marking this deal Won.');
      return;
    }

    onSubmit?.({
      products: cleaned,
      product: cleaned[0].name,
      price: computedTotal,
      value: computedTotal,
      notes: notes.trim() || undefined,
    });
  };

  const currencySymbol = tenantCurrencySymbol();
  const listId = `won-product-options-${deal?.id || 'default'}`;

  return (
    <Modal
      isOpen={open}
      onClose={submitting ? () => {} : onCancel}
      title="Mark Deal Won — Product & Amount"
      size="lg"
      footer={(
        <div className="flex items-center justify-between w-full gap-3">
          <div className="text-left">
            <span className="text-[11px] font-medium text-slate-500 block">Total Purchase Amount</span>
            <span className="text-base font-bold text-emerald-700">
              {formatTenantAmount(totalAmount, { maxDecimals: 2 })}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              disabled={submitting}
              className="btn-outline"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="won-deal-product-form"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 h-9 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold shadow-2xs cursor-pointer"
            >
              <Trophy size={14} />
              <span>{submitting ? 'Saving...' : 'Save & Move to Won'}</span>
            </button>
          </div>
        </div>
      )}
    >
      <form id="won-deal-product-form" onSubmit={handleSubmit} className="space-y-4">
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 flex items-start gap-2.5">
          <AlertCircle size={16} className="text-amber-600 shrink-0 mt-0.5" />
          <div className="text-xs text-amber-900 leading-relaxed">
            <strong>{deal?.name || 'This deal'}</strong>{deal?.client ? ` (${deal.client})` : ''} currently has an amount of{' '}
            <strong>{formatTenantAmount(0)}</strong>. Enter the product(s) the client was interested in and purchased to move it to <strong>Won</strong>.
          </div>
        </div>

        {error && (
          <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700 flex items-center gap-2">
            <AlertCircle size={14} className="shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <datalist id={listId}>
          {activeCatalog.map((item) => (
            <option key={item.id || item.name} value={item.name} />
          ))}
        </datalist>

        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
              <Package size={14} className="text-slate-500" />
              <span>Interested / Purchased Products *</span>
            </label>
            <button
              type="button"
              onClick={handleAddRow}
              className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:text-blue-700 cursor-pointer"
            >
              <Plus size={13} />
              <span>Add Product</span>
            </button>
          </div>

          <div className="space-y-2">
            {rows.map((row) => {
              const lineTotal = (Math.max(0, Number(row.qty) || 0)) * (Math.max(0, Number(row.rate) || 0));
              return (
                <div
                  key={row.id}
                  className="grid grid-cols-12 gap-2 items-end rounded-xl border border-slate-200 bg-slate-50/70 p-2.5"
                >
                  <div className="col-span-12 sm:col-span-5">
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">Product</label>
                    <input
                      type="text"
                      list={listId}
                      value={row.name}
                      onChange={(e) => handleRowChange(row.id, 'name', e.target.value)}
                      placeholder="Select or type product..."
                      className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>

                  <div className="col-span-4 sm:col-span-2">
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">Qty</label>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      value={row.qty}
                      onChange={(e) => handleRowChange(row.id, 'qty', e.target.value)}
                      className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>

                  <div className="col-span-5 sm:col-span-3">
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                      Price ({currencySymbol})
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={row.rate}
                      onChange={(e) => handleRowChange(row.id, 'rate', e.target.value)}
                      placeholder="0.00"
                      className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>

                  <div className="col-span-3 sm:col-span-2 flex items-center justify-between gap-1 h-9">
                    <span className="text-xs font-bold text-slate-700 truncate" title={String(lineTotal)}>
                      {formatTenantAmount(lineTotal, { maxDecimals: 2 })}
                    </span>
                    {rows.length > 1 && (
                      <button
                        type="button"
                        onClick={() => handleRemoveRow(row.id)}
                        aria-label="Remove product"
                        className="p-1.5 text-rose-500 hover:bg-rose-50 rounded-lg cursor-pointer shrink-0"
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-600 mb-1">
            Purchase Notes (optional)
          </label>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Any remarks about the purchased product, discount, or delivery..."
            className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
          />
        </div>
      </form>
    </Modal>
  );
}
