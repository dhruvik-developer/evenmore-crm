import re
from django.core.validators import validate_email as django_validate_email
from django.core.exceptions import ValidationError as DjangoValidationError
from rest_framework import serializers

# Regex for allowed phone characters: optional leading +, digits, spaces, hyphens, and parentheses
PHONE_ALLOWED_CHARS_RE = re.compile(r"^\+?[0-9\s\-()]+$")

# Standard 6-digit Indian postal PIN code (cannot start with 0)
PINCODE_RE = re.compile(r"^[1-9][0-9]{5}$")

# Standard 15-character Indian GSTIN
GSTIN_RE = re.compile(r"^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}[Zz][0-9A-Z]{1}$")

# Disallow angle brackets in plain-text display names to prevent stored XSS.
HTML_TAG_CHAR_RE = re.compile(r"[<>]")


def validate_plain_text_name(value, field_name="name"):
    """Reject HTML angle brackets in plain-text names (e.g. user display names)."""
    if value is None:
        return value
    clean = str(value).strip()
    if HTML_TAG_CHAR_RE.search(clean):
        raise serializers.ValidationError(
            {field_name: "Name cannot contain '<' or '>' characters."}
        )
    return clean


def validate_email_format(value, field_name="email", required=False):
    """Validates that a string is a properly formatted RFC-compliant email address.
    Normalizes by stripping whitespace and converting to lowercase.
    """
    if value is None:
        if required:
            raise serializers.ValidationError({field_name: "Email address is required."})
        return value

    clean = str(value).strip()
    if not clean:
        if required:
            raise serializers.ValidationError({field_name: "Email address is required."})
        return ""

    try:
        django_validate_email(clean)
    except DjangoValidationError:
        raise serializers.ValidationError(
            {field_name: "Please enter a valid email address (e.g. name@example.com)."}
        )

    return clean.lower()


def validate_phone_number(value, field_name="phone", required=False):
    """Validates a phone number's characters and length.

    * No ``+`` country code: a local (Indian) number of exactly 10 digits
      (``98563215478`` -- 11 digits -- is rejected).
    * ``+91``: exactly 10 subscriber digits after the country code
      (``+91 98563215478`` is rejected).
    * Any other ``+<country code>``: an E.164 number -- 8 to 15 digits in total,
      the country code not starting with 0.
    """
    if value is None:
        if required:
            raise serializers.ValidationError({field_name: "Phone number is required."})
        return value

    clean = str(value).strip()
    if not clean or clean == "+91":
        if required:
            raise serializers.ValidationError({field_name: "Phone number is required."})
        return ""

    if not PHONE_ALLOWED_CHARS_RE.match(clean):
        raise serializers.ValidationError(
            {field_name: "Phone number can only contain digits, spaces, hyphens, and an optional leading '+'."}
        )

    digits = re.sub(r"\D", "", clean)
    if clean.startswith("+"):
        if digits.startswith("91"):
            if len(digits) != 12:
                raise serializers.ValidationError(
                    {field_name: "An Indian (+91) phone number must have exactly 10 digits after the country code."}
                )
        elif len(digits) < 8 or len(digits) > 15 or digits.startswith("0"):
            raise serializers.ValidationError(
                {field_name: "Enter a valid international phone number: '+', country code and number (8 to 15 digits)."}
            )
    elif len(digits) != 10:
        raise serializers.ValidationError(
            {field_name: "Phone number must be exactly 10 digits (add '+' and the country code for international numbers)."}
        )

    return clean


def validate_pincode_format(value, field_name="pincode", required=False):
    """Validates that a postal pincode is a 6-digit numeric string (e.g. 560100)."""
    if value is None:
        if required:
            raise serializers.ValidationError({field_name: "Pincode is required."})
        return value

    clean = str(value).strip()
    if not clean:
        if required:
            raise serializers.ValidationError({field_name: "Pincode is required."})
        return ""

    if not PINCODE_RE.match(clean):
        raise serializers.ValidationError(
            {field_name: "Pincode must be a 6-digit number (e.g. 560100)."}
        )

    return clean


def validate_gstin_format(value, field_name="gstin", required=False):
    """Validates and normalizes Indian 15-character GSTIN.
    Converts blank/empty string to None to avoid unique constraint collisions.
    """
    if value is None:
        if required:
            raise serializers.ValidationError({field_name: "GSTIN is required."})
        return None

    clean = str(value).strip().upper()
    if not clean:
        if required:
            raise serializers.ValidationError({field_name: "GSTIN is required."})
        return None

    if not GSTIN_RE.match(clean):
        raise serializers.ValidationError(
            {field_name: "Please enter a valid 15-character GSTIN (e.g. 29AAAAA0000A1Z5)."}
        )

    return clean


def validate_address_dict(address, field_name="address", required_pincode=False):
    """Inspects an address dictionary and validates any embedded pincode / pin_code / postal_code."""
    if not isinstance(address, dict):
        return address

    pincode = address.get("pincode") or address.get("pin_code") or address.get("postal_code")
    if pincode or required_pincode:
        validate_pincode_format(pincode, field_name=f"{field_name}.pincode", required=required_pincode)

    return address
