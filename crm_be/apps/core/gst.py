"""
GST state codes and the company-profile checks tax documents depend on.

The first two digits of a GSTIN are the registering state's GST code, and the
company's state is what decides CGST+SGST vs IGST on every document (api.md
§5.7). A profile with no state -- or a state that disagrees with its GSTIN --
silently mis-taxes every invoice (QA 2026-11-26 P0-5).
"""
import re

from .exceptions import BusinessRuleViolation

#: GST state / UT codes (CBIC). Name -> two-digit code.
GST_STATE_CODES = {
    "Jammu and Kashmir": "01",
    "Himachal Pradesh": "02",
    "Punjab": "03",
    "Chandigarh": "04",
    "Uttarakhand": "05",
    "Haryana": "06",
    "Delhi": "07",
    "Rajasthan": "08",
    "Uttar Pradesh": "09",
    "Bihar": "10",
    "Sikkim": "11",
    "Arunachal Pradesh": "12",
    "Nagaland": "13",
    "Manipur": "14",
    "Mizoram": "15",
    "Tripura": "16",
    "Meghalaya": "17",
    "Assam": "18",
    "West Bengal": "19",
    "Jharkhand": "20",
    "Odisha": "21",
    "Chhattisgarh": "22",
    "Madhya Pradesh": "23",
    "Gujarat": "24",
    "Dadra and Nagar Haveli and Daman and Diu": "26",
    "Maharashtra": "27",
    "Karnataka": "29",
    "Goa": "30",
    "Lakshadweep": "31",
    "Kerala": "32",
    "Tamil Nadu": "33",
    "Puducherry": "34",
    "Andaman and Nicobar Islands": "35",
    "Telangana": "36",
    "Andhra Pradesh": "37",
    "Ladakh": "38",
}
CODE_TO_STATE = {code: name for name, code in GST_STATE_CODES.items()}
CODE_TO_STATE["25"] = "Dadra and Nagar Haveli and Daman and Diu"  # pre-2020 Daman & Diu

_ALIASES = {
    "new delhi": "Delhi",
    "nct of delhi": "Delhi",
    "orissa": "Odisha",
    "pondicherry": "Puducherry",
    "j&k": "Jammu and Kashmir",
    "jammu & kashmir": "Jammu and Kashmir",
    "andaman & nicobar islands": "Andaman and Nicobar Islands",
    "uttaranchal": "Uttarakhand",
}
_BY_LOWER = {name.lower(): name for name in GST_STATE_CODES}

PAN_RE = re.compile(r"^[A-Z]{5}[0-9]{4}[A-Z]$")


def normalize_state(value):
    """``(name, code)`` for "Gujarat", "gujarat", "Gujarat (24)" or "24".

    ``(None, None)`` for a blank value; ``(value, None)`` for one that is not
    an Indian state or UT.
    """
    raw = str(value or "").strip()
    if not raw:
        return None, None
    match = re.match(r"^(.*?)\s*\((\d{2})\)\s*$", raw)
    if match:
        raw = match.group(1).strip() or match.group(2)
    if raw.isdigit() and len(raw) <= 2:
        code = raw.zfill(2)
        name = CODE_TO_STATE.get(code)
        return (name, code) if name else (raw, None)
    lower = raw.lower()
    name = _BY_LOWER.get(lower) or _ALIASES.get(lower)
    if name:
        return name, GST_STATE_CODES[name]
    return raw, None


def profile_issues(profile):
    """What is missing or inconsistent on a company profile, as field -> message.

    Empty dict = complete. ``state`` is the one tax documents cannot do without.
    """
    issues = {}
    if profile is None:
        return {"state": "Company state is not set."}
    if not (profile.legal_name or "").strip():
        issues["legal_name"] = "Company legal name is not set."
    name, code = normalize_state(profile.state)
    if not name:
        issues["state"] = "Company state is not set."
    elif not code:
        issues["state"] = f"'{profile.state}' is not an Indian state or union territory."
    gstin = (profile.gstin or "").strip().upper()
    if not gstin:
        issues["gstin"] = "GSTIN is not set."
    elif code and gstin[:2] != code:
        issues["gstin"] = (
            f"GSTIN {gstin} is registered in state code {gstin[:2]}, "
            f"but the company state is {name} ({code})."
        )
    if not (profile.pan or "").strip():
        issues["pan"] = "PAN is not set."
    return issues


def require_company_state(client_id):
    """Raise unless the company profile has a valid state.

    Call before issuing a tax document: without the company's own state the
    CGST+SGST vs IGST decision is a guess.
    """
    from .models import CompanyProfile

    profile = CompanyProfile.objects.filter(client_id=client_id).first()
    name, code = normalize_state(profile.state if profile else "")
    if not name or not code:
        raise BusinessRuleViolation(
            "Set the company's state (and GSTIN) in Settings → Company Profile "
            "before issuing a tax invoice -- it decides CGST+SGST vs IGST.",
            code="COMPANY_PROFILE_INCOMPLETE",
            field_errors={"state": ["Company state is required."]},
        )
    return name, code
