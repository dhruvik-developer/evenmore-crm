import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, PackageSearch, RefreshCw, ShoppingBag } from 'lucide-react';
import { AutoPOModal } from './AutoPOModal';
import { useAppStore } from '../../stores/appStore';
import { isBackendEnabled } from '../../services/backendSync';
import {
  STOCK_CHANGED_EVENT,
  checkLinesShortage,
  fetchSourceShortage,
} from '../../services/purchaseShortageService';

const isServerId = (value) => typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value);
const fmt = (value) => {
  const n = Number(value) || 0;
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, '');
};

/**
 * V2 phase 4 -- multi-level stock & BOM availability for a Sales Order or
 * Quotation, with net shortages after open purchase orders and a
 * "Generate PO for Missing Parts" action.
 *
 * A saved document (`sourceId`) is checked server-side from its stored lines;
 * a document being edited passes `lines` (`[{ itemId, qty }]`) instead and
 * gets a read-only preview (POs are linked to a saved document only).
 * Read-only on the sales side: it never changes the document.
 */
export function ShortagePanel({ sourceType, sourceId, sourceNumber, lines, compact = false }) {
  const hasPermission = useAppStore((s) => s.hasPermission);
  const canGenerate = hasPermission?.('generate_shortage_po');
  const online = isBackendEnabled();
  const saved = isServerId(sourceId);
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const requestRef = useRef(0);

  const lineKey = useMemo(() => JSON.stringify(
    (lines || [])
      .filter((l) => isServerId(l?.itemId) && Number(l?.qty) > 0)
      .map((l) => [l.itemId, Number(l.qty)])
  ), [lines]);

  const load = useCallback(async () => {
    if (!online) return;
    const editing = Array.isArray(lines);
    if (!editing && !saved) return;
    const rows = JSON.parse(lineKey);
    if (editing && rows.length === 0) { setReport(null); return; }
    const ticket = ++requestRef.current;
    setLoading(true);
    setError('');
    try {
      const res = editing
        ? await checkLinesShortage(rows.map(([itemId, qty]) => ({ itemId, qty })), saved ? { sourceType, sourceId } : {})
        : await fetchSourceShortage(sourceType, sourceId);
      if (ticket === requestRef.current) setReport(res);
    } catch (err) {
      if (ticket === requestRef.current) setError(err?.message || 'Could not check availability.');
    } finally {
      if (ticket === requestRef.current) setLoading(false);
    }
  }, [online, lines, saved, lineKey, sourceType, sourceId]);

  useEffect(() => {
    const timer = setTimeout(load, Array.isArray(lines) ? 400 : 0);
    return () => clearTimeout(timer);
  }, [load, lines]);

  // Refresh once a GRN changes stock, and when the tab regains focus.
  useEffect(() => {
    const refresh = () => load();
    window.addEventListener(STOCK_CHANGED_EVENT, refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener(STOCK_CHANGED_EVENT, refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [load]);

  if (!online || (!saved && !Array.isArray(lines))) return null;
  if (Array.isArray(lines) && JSON.parse(lineKey).length === 0) return null;

  const shortages = report?.shortages || [];
  const components = report?.components || [];
  const deficitLines = (report?.lines || []).filter((l) => Number(l.deficitQty) > 0);
  const linked = report?.linkedPurchaseOrders || [];
  const ok = report && !report.hasShortage;

  return (
    <section className="border border-border rounded-xl bg-card p-3 text-xs space-y-2" data-testid="shortage-panel" aria-label="Stock and BOM availability">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <PackageSearch className="w-4 h-4 text-primary" />
          <h4 className="font-semibold text-sm text-text">Stock & BOM availability</h4>
          {report && (ok ? (
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-full px-2 py-0.5">
              <CheckCircle2 className="w-3 h-3" /> All parts covered
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-full px-2 py-0.5">
              <AlertTriangle className="w-3 h-3" /> {shortages.length} part{shortages.length === 1 ? '' : 's'} short
            </span>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className="btn-outline btn-sm" onClick={load} disabled={loading} title="Re-check availability">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
          {saved && shortages.length > 0 && canGenerate && (
            <button type="button" className="btn-primary btn-sm" onClick={() => setModalOpen(true)} data-testid="generate-shortage-po">
              <ShoppingBag className="w-3.5 h-3.5" /> Generate PO for Missing Parts
            </button>
          )}
        </div>
      </div>

      {error && <div className="p-2 rounded-lg border border-rose-200 bg-rose-50 text-rose-800" role="alert">{error}</div>}
      {loading && !report && <p className="text-text-secondary">Checking stock, BOM and open purchase orders…</p>}

      {deficitLines.length > 0 && (
        <p className="text-text-secondary">
          {deficitLines.map((l) => `${l.sku}: ${fmt(l.deficitQty)} ${l.uom || ''} not in stock${l.hasBom ? ' (exploded into its BOM)' : ''}`).join(' · ')}
        </p>
      )}

      {!compact && components.length > 0 && (
        <div className="overflow-x-auto border border-border rounded-lg">
          <table className="w-full text-xs">
            <thead className="bg-surface text-text-secondary">
              <tr>
                <th className="p-2 text-left">Component</th>
                <th className="p-2 text-center">Level</th>
                <th className="p-2 text-right">Required</th>
                <th className="p-2 text-right">Available</th>
                <th className="p-2 text-right">On open PO</th>
                <th className="p-2 text-right">Net shortage</th>
                <th className="p-2 text-center">Action</th>
              </tr>
            </thead>
            <tbody>
              {components.map((c, i) => (
                <tr key={`${c.itemId}-${i}`} className="border-t border-border">
                  <td className="p-2" style={{ paddingLeft: `${8 + (Number(c.level) - 1) * 14}px` }}>
                    <span className="font-medium text-text">{c.sku}</span> <span className="text-text-secondary">{c.name}</span>
                  </td>
                  <td className="p-2 text-center">{c.level}</td>
                  <td className="p-2 text-right font-mono">{fmt(c.requiredQty)}</td>
                  <td className="p-2 text-right font-mono">{fmt(c.coveredByStock)}</td>
                  <td className="p-2 text-right font-mono">{fmt(c.coveredByOpenPo)}</td>
                  <td className={`p-2 text-right font-mono font-semibold ${Number(c.netShortage) > 0 ? 'text-rose-700' : 'text-emerald-700'}`}>{fmt(c.netShortage)}</td>
                  <td className="p-2 text-center">{Number(c.netShortage) > 0 ? c.action : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {shortages.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Parts to purchase">
          {shortages.map((s) => (
            <li key={s.itemId} className="px-2 py-1 rounded-lg border border-rose-200 bg-rose-50 text-rose-800">
              {s.sku} · buy {fmt(s.shortageQty)} {s.uom}{s.vendorName ? ` · ${s.vendorName}` : ''}
            </li>
          ))}
        </ul>
      )}

      {!saved && shortages.length > 0 && (
        <p className="text-[11px] text-text-secondary">Save this document to raise purchase orders linked to it.</p>
      )}

      {linked.length > 0 && (
        <div className="pt-1 border-t border-border">
          <p className="text-[11px] font-semibold text-text-secondary mb-1">Purchase orders raised for this document</p>
          <ul className="flex flex-wrap gap-1.5">
            {linked.map((po) => (
              <li key={po.id} className="px-2 py-1 rounded-lg border border-border bg-surface text-text">
                {po.poNumber} · {po.vendorName} · {po.status}
              </li>
            ))}
          </ul>
        </div>
      )}

      {saved && (
        <AutoPOModal
          isOpen={modalOpen}
          onClose={() => setModalOpen(false)}
          shortageLines={shortages}
          source={{ type: sourceType, id: sourceId, number: sourceNumber }}
          onCreated={(res) => { if (res?.shortage) setReport(res.shortage); }}
        />
      )}
    </section>
  );
}

export default ShortagePanel;
