/**
 * Party -> TDS / Constitution / Sec 197 (TDS spec Module 3).
 *
 * Constitution decides the rate (individual / HUF vs others); the PAN's 4th
 * character is only a helper. PAN format, PAN-GSTIN and duplicates are
 * checked by the server (warnings). Custom rate / exemption need
 * `override_tds`; Sec 197 certificates are managed for a saved party.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Percent, ShieldCheck, Plus, Ban } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { Modal } from '../ui/Modal';
import { CONSTITUTIONS, PAN_RE, TDS_MODES, SEVERITY_CLASS, tdsApi } from '../../services/tdsService';

function apiErrorText(err) {
    const fields = err?.payload?.field_errors || err?.payload?.fieldErrors;
    if (fields && typeof fields === 'object') {
        const first = Object.values(fields).flat().find(Boolean);
        if (first) return `${err.message} ${first}`.trim();
    }
    return err?.message || 'The server refused this request.';
}

const inputCls = 'w-full p-2.5 bg-card border border-border rounded-xl text-xs font-semibold text-text';
const labelCls = 'block font-bold text-text mb-1 text-xs';

export function TdsWarningList({ warnings = [], className = '' }) {
    if (!warnings?.length) return null;
    return (
        <ul className={`space-y-1 ${className}`}>
            {warnings.map((w, i) => (
                <li key={`${w.code}-${i}`} className={`text-[11px] border rounded-lg px-2.5 py-1.5 ${SEVERITY_CLASS[w.severity] || SEVERITY_CLASS.info}`}>
                    <span className="font-bold mr-1">{w.code.replaceAll('_', ' ')}:</span>{w.message}
                </li>
            ))}
        </ul>
    );
}

function useSections() {
    return [];
}

function CertificateModal({ partyId, sectionOptions, onClose, onSaved }) {
    const [form, setForm] = useState({ certNumber: '', sectionCode: '', certRate: '', validFrom: '', validTo: '', sanctionedLimit: '', notes: '', reason: '' });
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);
    const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
    const save = async () => {
        if (!form.certNumber.trim() || form.certRate === '' || !form.validFrom || !form.validTo) {
            setError('Certificate number, rate and validity dates are required.');
            return;
        }
        setSaving(true);
        try {
            await tdsApi.createCertificate({
                partyId, certNumber: form.certNumber.trim(), sectionCode: form.sectionCode || null,
                certRate: form.certRate, validFrom: form.validFrom, validTo: form.validTo,
                sanctionedLimit: form.sanctionedLimit === '' ? null : form.sanctionedLimit,
                notes: form.notes || null, reason: form.reason || undefined,
            });
            onSaved();
        } catch (err) {
            setError(apiErrorText(err));
        } finally {
            setSaving(false);
        }
    };
    return (
        <Modal isOpen onClose={onClose} title="Add Sec 197 certificate" subtitle="Lower / nil deduction certificate" size="md"
            footer={<div className="flex justify-end gap-2">
                <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
                <button type="button" className="btn-primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save certificate'}</button>
            </div>}>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div><label className={labelCls}>Certificate number *</label><input className={inputCls} value={form.certNumber} onChange={set('certNumber')} /></div>
                <div><label className={labelCls}>Section (blank = all)</label>
                    <select className={inputCls} value={form.sectionCode} onChange={set('sectionCode')}>
                        <option value="">All sections</option>
                        {sectionOptions.map((s) => <option key={s.code} value={s.code}>{s.code}</option>)}
                    </select>
                </div>
                <div><label className={labelCls}>Certificate rate (%) *</label><input type="number" step="0.01" min="0" max="100" className={inputCls} value={form.certRate} onChange={set('certRate')} /></div>
                <div><label className={labelCls}>Sanctioned limit (₹)</label><input type="number" min="0" className={inputCls} value={form.sanctionedLimit} onChange={set('sanctionedLimit')} /></div>
                <div><label className={labelCls}>Valid from *</label><input type="date" className={inputCls} value={form.validFrom} onChange={set('validFrom')} /></div>
                <div><label className={labelCls}>Valid to *</label><input type="date" className={inputCls} value={form.validTo} onChange={set('validTo')} /></div>
                <div className="sm:col-span-2"><label className={labelCls}>Reason / note (audit)</label><input className={inputCls} value={form.reason} onChange={set('reason')} /></div>
            </div>
            {error && <p className="mt-3 text-[11px] text-rose-600">{error}</p>}
        </Modal>
    );
}

function CertificateList({ partyId, sectionOptions, canManage }) {
    const [rows] = useState([]);
    const [adding, setAdding] = useState(false);
    const [error, setError] = useState('');
    const load = () => {};
    const deactivate = async (row) => {
        try {
            await tdsApi.deactivateCertificate(row.id, 'Deactivated from party master');
            load();
        } catch (e) { setError(apiErrorText(e)); }
    };
    return (
        <div className="pt-3 mt-3 border-t border-border">
            <div className="flex items-center justify-between mb-2">
                <span className="font-bold text-text text-xs flex items-center gap-1.5"><ShieldCheck size={14} /> Sec 197 certificates</span>
                {canManage && <button type="button" className="btn-secondary text-[11px] flex items-center gap-1" onClick={() => setAdding(true)}><Plus size={12} /> Add</button>}
            </div>
            {rows.length === 0 ? <p className="text-[11px] text-muted">No certificate on record.</p> : (
                <div className="overflow-x-auto">
                    <table className="w-full text-[11px] [&_th]:pr-3 [&_td]:pr-3">
                        <thead><tr className="text-muted text-left"><th className="py-1">Cert #</th><th>Section</th><th className="text-right">Rate</th><th>Valid</th><th className="text-right">Used / Limit</th><th>Status</th><th /></tr></thead>
                        <tbody>
                            {rows.map((r) => (
                                <tr key={r.id} className="border-t border-border">
                                    <td className="py-1 font-mono">{r.certNumber}</td>
                                    <td>{r.sectionCode || 'All'}</td>
                                    <td className="text-right">{Number(r.certRate)}%</td>
                                    <td className="whitespace-nowrap">{r.validFrom} → {r.validTo}</td>
                                    <td className="text-right whitespace-nowrap">{Number(r.utilizedAmount).toLocaleString('en-IN')} / {r.sanctionedLimit ? Number(r.sanctionedLimit).toLocaleString('en-IN') : '—'}</td>
                                    <td>{r.active ? <span className="badge badge-green">Active</span> : <span className="badge badge-gray">Inactive</span>}</td>
                                    <td className="text-right">{canManage && r.active && (
                                        <button type="button" title="Deactivate" className="text-rose-600 hover:underline inline-flex items-center gap-1" onClick={() => deactivate(r)}><Ban size={12} /></button>
                                    )}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
            {error && <p className="mt-2 text-[11px] text-rose-600">{error}</p>}
            {adding && <CertificateModal partyId={partyId} sectionOptions={sectionOptions} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); load(); }} />}
        </div>
    );
}

/** The TDS card of the party wizard. `formData` / `updateField` come from the wizard. */
export function PartyTdsFields({ formData, updateField, partyId }) {
    const hasPermission = useAppStore((s) => s.hasPermission);
    const canOverride = hasPermission?.('override_tds') || hasPermission?.('manage_tds_settings');
    const sectionOptions = useSections();
    const [warnings] = useState([]);
    const pan = String(formData.pan || '').toUpperCase();
    const panInvalid = pan && !PAN_RE.test(pan);

    const mode = formData.tdsMode || 'firm_default';
    const helper = pan && !panInvalid ? ({ P: 'Individual', H: 'HUF', F: 'Firm / LLP', C: 'Company' }[pan[3]] || 'Other') : null;

    return (
        <div className="p-4.5 rounded-2xl border bg-primary/5 border-primary/30">
            <div className="flex items-center gap-3 mb-3">
                <div className="w-9 h-9 rounded-xl flex items-center justify-center bg-primary text-white"><Percent size={18} /></div>
                <div>
                    <span className="font-bold text-text text-xs block">TDS deductee profile</span>
                    <p className="text-muted text-[11px]">Used only when the firm has TDS switched on (Accounts → TDS & Financial Years).</p>
                </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                    <label className={labelCls}>Constitution</label>
                    <select className={inputCls} value={formData.entityConstitution || ''} onChange={(e) => updateField('entityConstitution', e.target.value)}>
                        <option value="">Not set</option>
                        {CONSTITUTIONS.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                    {helper && <p className="text-[11px] text-muted mt-1">PAN 4th character suggests: {helper} (helper only).</p>}
                </div>
                <div>
                    <label className={labelCls}>PAN</label>
                    <input className={`${inputCls} font-mono uppercase ${panInvalid ? 'border-rose-400' : ''}`} maxLength={10} value={pan}
                        placeholder="ABCDE1234F" onChange={(e) => updateField('pan', e.target.value.toUpperCase().trim())} />
                    {panInvalid && <p className="text-[11px] text-rose-600 mt-1">5 letters, 4 digits, 1 letter.</p>}
                    {!pan && <p className="text-[11px] text-amber-700 mt-1">No PAN: TDS at the higher no-PAN rate (Sec 206AA).</p>}
                </div>
                <div>
                    <label className={labelCls}>TDS mode</label>
                    <select className={inputCls} value={mode} onChange={(e) => updateField('tdsMode', e.target.value)}>
                        {TDS_MODES.map((m) => <option key={m.value} value={m.value} disabled={!canOverride && m.value !== 'firm_default' && m.value !== mode}>{m.label}</option>)}
                    </select>
                    {!canOverride && <p className="text-[11px] text-muted mt-1">Custom rate / exempt need the TDS override permission.</p>}
                </div>
                <div>
                    <label className={labelCls}>Default TDS section</label>
                    <select className={inputCls} value={formData.tdsSection || ''} onChange={(e) => updateField('tdsSection', e.target.value)}>
                        <option value="">None (choose per bill)</option>
                        {formData.tdsSection && !sectionOptions.some((s) => s.code === formData.tdsSection) && <option value={formData.tdsSection}>{formData.tdsSection}</option>}
                        {sectionOptions.map((s) => <option key={s.code} value={s.code}>{s.code} — {s.name}</option>)}
                    </select>
                </div>
                {mode === 'custom' && (
                    <div>
                        <label className={labelCls}>Custom rate (%) *</label>
                        <input type="number" step="0.01" min="0" max="100" className={`${inputCls} font-mono`} value={formData.tdsRate ?? ''} disabled={!canOverride}
                            onChange={(e) => updateField('tdsRate', e.target.value)} />
                    </div>
                )}
                {mode === 'exempt' && (
                    <div className="sm:col-span-2">
                        <label className={labelCls}>Exemption reason *</label>
                        <input className={inputCls} value={formData.tdsExemptReason || ''} disabled={!canOverride}
                            onChange={(e) => updateField('tdsExemptReason', e.target.value)} placeholder="e.g. Government body / Sec 196" />
                    </div>
                )}
                <div>
                    <label className={labelCls}>Payee category (194A)</label>
                    <select className={inputCls} value={formData.tdsPayeeCategory || 'any'} onChange={(e) => updateField('tdsPayeeCategory', e.target.value)}>
                        <option value="any">Not applicable / other</option>
                        <option value="senior_citizen">Senior citizen</option>
                        <option value="other">Other than senior citizen</option>
                    </select>
                </div>
            </div>
            <TdsWarningList warnings={warnings} className="mt-3" />
            {partyId && <CertificateList partyId={partyId} sectionOptions={sectionOptions} canManage={canOverride} />}
            {!partyId && <p className="text-[11px] text-muted mt-3">Sec 197 certificates can be added after the party is saved.</p>}
        </div>
    );
}

export default PartyTdsFields;
