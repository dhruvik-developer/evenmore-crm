/**
 * GST state / UT codes (CBIC), name -> two-digit code. Mirrors
 * `apps/core/gst.py` on the server, which compares these codes to decide
 * CGST+SGST (same state as the company) vs IGST.
 */
export const GST_STATE_CODES = {
    'Jammu and Kashmir': '01', 'Himachal Pradesh': '02', 'Punjab': '03', 'Chandigarh': '04',
    'Uttarakhand': '05', 'Haryana': '06', 'Delhi': '07', 'Rajasthan': '08', 'Uttar Pradesh': '09',
    'Bihar': '10', 'Sikkim': '11', 'Arunachal Pradesh': '12', 'Nagaland': '13', 'Manipur': '14',
    'Mizoram': '15', 'Tripura': '16', 'Meghalaya': '17', 'Assam': '18', 'West Bengal': '19',
    'Jharkhand': '20', 'Odisha': '21', 'Chhattisgarh': '22', 'Madhya Pradesh': '23', 'Gujarat': '24',
    'Dadra and Nagar Haveli and Daman and Diu': '26', 'Maharashtra': '27', 'Karnataka': '29',
    'Goa': '30', 'Lakshadweep': '31', 'Kerala': '32', 'Tamil Nadu': '33', 'Puducherry': '34',
    'Andaman and Nicobar Islands': '35', 'Telangana': '36', 'Andhra Pradesh': '37', 'Ladakh': '38',
};

export const EXPORT_PLACE_OF_SUPPLY = 'Other / International (99)';

/** "Gujarat" -> "Gujarat (24)"; '' when the state is unknown. */
export const placeOfSupplyLabel = (stateName) => {
    const code = GST_STATE_CODES[String(stateName || '').trim()];
    return code ? `${String(stateName).trim()} (${code})` : '';
};

/** Two-digit code from "Gujarat", "Gujarat (24)" or "24"; '' when unknown. */
export const gstStateCode = (value) => {
    const raw = String(value || '').trim();
    if (!raw) return '';
    const match = raw.match(/\((\d{2})\)\s*$/);
    if (match) return match[1];
    if (/^\d{2}$/.test(raw)) return raw;
    const name = Object.keys(GST_STATE_CODES).find((n) => n.toLowerCase() === raw.toLowerCase());
    return name ? GST_STATE_CODES[name] : '';
};

/** "24" -> "Gujarat (24)"; '' for a code that is not a state. */
export const placeOfSupplyFromCode = (code) => {
    const name = Object.keys(GST_STATE_CODES).find((n) => GST_STATE_CODES[n] === code);
    return name ? `${name} (${code})` : '';
};
