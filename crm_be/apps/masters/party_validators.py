"""Stricter checks for party master data (BUG-086).

The shared validators only check the GSTIN *shape* and that a phone has 10-15
digits, so a test GSTIN with a made-up check digit and 12-digit "phones" were
accepted. Parties are the documents' tax identity, so here the GSTIN must also
carry a real state code and a valid check digit, and a phone without a ``+``
country code must be a 10-digit Indian number (optionally written with a
leading ``91``/``0``).
"""

import re

from rest_framework import serializers

from apps.core.validators import validate_gstin_format, validate_phone_number

_GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"

#: 01-38 are the states/UTs in the GST state-code list; 97 is "Other
#: Territory" and 99 "Centre Jurisdiction".
_GSTIN_STATE_CODES = {f"{n:02d}" for n in range(1, 39)} | {"97", "99"}


def gstin_check_digit(first14):
    """The 15th GSTIN character for ``first14`` (the GSTN mod-36 checksum)."""
    total = 0
    for idx, char in enumerate(first14):
        value = _GSTIN_CHARS.index(char) * (2 if idx % 2 else 1)
        total += value // 36 + value % 36
    return _GSTIN_CHARS[(36 - total % 36) % 36]


def validate_party_gstin(value, field_name="gstin"):
    """Format (shared rule) + state code + check digit. Returns the clean value."""
    clean = validate_gstin_format(value, field_name)
    if not clean:
        return clean
    if clean[:2] not in _GSTIN_STATE_CODES:
        raise serializers.ValidationError(
            {field_name: f"'{clean[:2]}' is not a valid GST state code (the first two digits of the GSTIN)."}
        )
    if gstin_check_digit(clean[:14]) != clean[14]:
        raise serializers.ValidationError(
            {field_name: "This GSTIN's check digit does not match -- please re-check the number."}
        )
    return clean


_INDIAN_PHONE_MSG = (
    "Enter a valid 10-digit Indian phone number (optionally with +91), "
    "or an international number starting with '+' and its country code."
)


def validate_party_phone(value, field_name="phone"):
    """Shared phone rule, plus: no ``+`` means an Indian number of 10 digits."""
    clean = validate_phone_number(value, field_name)
    if not clean:
        return clean
    digits = re.sub(r"\D", "", clean)
    if clean.startswith("+") and not digits.startswith("91"):
        return clean  # international, already 10-15 digits
    national = digits
    if len(national) == 12 and national.startswith("91"):
        national = national[2:]
    elif len(national) == 11 and national.startswith("0"):
        national = national[1:]
    if len(national) != 10 or national[0] in "01":
        raise serializers.ValidationError({field_name: _INDIAN_PHONE_MSG})
    return clean
