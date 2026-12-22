/**
 * Party -> TDS / Constitution / Sec 197 (TDS spec Module 3).
 *
 * Constitution decides the rate (individual / HUF vs others); the PAN's 4th
 * character is only a helper. PAN format, PAN-GSTIN and duplicates are
 * checked by the server (warnings). Custom rate / exemption need
 * `override_tds`; Sec 197 certificates are managed for a saved party.
 */
import React, { useState } from 'react';
import { Percent, ShieldCheck } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { CONSTITUTIONS, PAN_RE, TDS_MODES, SEVERITY_CLASS } from '../../services/tdsService';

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

function CertificateList() {
    return (
        <div className="pt-3 mt-3 border-t border-border">
            <div className="flex items-center justify-between mb-2">
                <span className="font-bold text-text text-xs flex items-center gap-1.5"><ShieldCheck size={14} /> Sec 197 certificates</span>
            </div>
            <p className="text-[11px] text-muted">TDS certificate management is unavailable in CRM-only mode.</p>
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
