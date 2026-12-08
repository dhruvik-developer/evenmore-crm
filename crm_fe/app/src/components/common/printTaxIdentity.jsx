import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { joinNonEmpty } from './printLetterhead';

// Owner decision 4: which GSTIN a printed document shows.
//
// The server resolves both sides on every sales / purchase document
// (`seller` / `buyer`, see apps/core/gst_identity.py):
//   our side  -> the document's branch / location GSTIN, else the company
//                profile GSTIN, else none (a preview-only warning);
//   the party -> the GSTIN frozen on the document, else the party master,
//                else "Unregistered".
// On a sales document we are the seller; on a purchase document (PO, bill,
// debit note) we are the buyer. Display only: the CGST+SGST vs IGST split on
// the prints still follows the company profile state, as before.

export const UNREGISTERED_LABEL = 'Unregistered';

const addressText = (address) => {
    if (!address) return '';
    if (typeof address === 'string') return address;
    return joinNonEmpty([address.line1, address.line2, address.city, address.state, address.pincode], ', ');
};

const hasAddress = (address) => Boolean(addressText(address));

/**
 * `{ company, ours, party, gstinMissing }` for a print.
 *
 * - `company` is the company profile with our resolved GSTIN / PAN / address
 *   laid over it -- pass it to `LetterpadBrand` / the seller block.
 * - `ours` / `party`: `{ name, gstin, pan, state, stateCode, address, source }`;
 *   `party.label` is its GSTIN or "Unregistered".
 * - `gstinMissing`: no GSTIN for our side anywhere (show `GstinNotSetNotice`).
 *
 * Works without the server fields (older cached rows): our side is then the
 * company profile and the party GSTIN the document's own `partyGstin`.
 */
export function resolvePrintTaxIdentity(doc, companyProfile, { side = 'sales' } = {}) {
    const profile = companyProfile || {};
    const ourKey = doc?.ourTaxSide || (side === 'purchase' ? 'buyer' : 'seller');
    const partyKey = ourKey === 'buyer' ? 'seller' : 'buyer';

    const serverOurs = doc?.[ourKey] && typeof doc[ourKey] === 'object' ? doc[ourKey] : null;
    const ours = serverOurs
        ? {
            name: profile.name || serverOurs.name || '',
            gstin: serverOurs.gstin || '',
            pan: serverOurs.pan || '',
            state: serverOurs.state || '',
            stateCode: serverOurs.stateCode || '',
            // A branch prints its own address when it has one; otherwise the
            // company's, formatted exactly as the profile already is.
            address: serverOurs.source === 'location' && hasAddress(serverOurs.address)
                ? addressText(serverOurs.address)
                : (profile.address || ''),
            source: serverOurs.source || (serverOurs.gstin ? 'company' : 'none'),
            locationName: serverOurs.locationName || '',
        }
        : {
            name: profile.name || '',
            gstin: profile.gstin || '',
            pan: profile.pan || '',
            state: profile.state || '',
            stateCode: profile.stateCode || '',
            address: profile.address || '',
            source: profile.gstin ? 'company' : 'none',
            locationName: '',
        };

    const serverParty = doc?.[partyKey] && typeof doc[partyKey] === 'object' ? doc[partyKey] : null;
    const partyGstin = (serverParty ? serverParty.gstin : null)
        || doc?.partyGstin || doc?.customerGstin || doc?.vendorGstin || '';
    const party = {
        name: serverParty?.name || doc?.partyName || doc?.customer || doc?.vendor || '',
        gstin: partyGstin,
        label: partyGstin || UNREGISTERED_LABEL,
        pan: serverParty?.pan || '',
        state: serverParty?.state || '',
        stateCode: serverParty?.stateCode || '',
        address: serverParty?.address || null,
        source: serverParty?.source || (partyGstin ? 'document' : 'unregistered'),
    };

    return {
        company: { ...profile, gstin: ours.gstin, pan: ours.pan, address: ours.address },
        ours,
        party,
        gstinMissing: !ours.gstin,
    };
}

/** Preview-only warning (never printed): our GSTIN is set nowhere. */
export const GstinNotSetNotice = ({ identity }) => {
    if (!identity?.gstinMissing) return null;
    return (
        <div role="status" className="no-print print:hidden flex items-start gap-2 bg-amber-50 border-b border-amber-200 text-amber-900 px-4 sm:px-6 py-2 text-xs">
            <AlertTriangle size={14} className="shrink-0 mt-0.5 text-amber-600" />
            <span>
                <strong>GSTIN not set.</strong> Add it in Settings → Company Profile, or on this document's branch
                (Inventory → Locations). Nothing is printed in its place.
            </span>
        </div>
    );
};
