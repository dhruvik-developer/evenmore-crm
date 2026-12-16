"""Phone number rules shared by every serializer (DB-free).

Local numbers (no ``+``) must be exactly 10 digits, ``+91`` numbers must have
exactly 10 subscriber digits, and other ``+<country code>`` numbers follow the
E.164 length limits.
"""

from django.test import SimpleTestCase
from rest_framework.exceptions import ValidationError

from apps.core.validators import validate_phone_number
from apps.masters.party_validators import validate_party_phone


class PhoneNumberRuleTests(SimpleTestCase):
    def test_valid_numbers(self):
        for good in (
            "9856321547",
            "98563 21547",
            "+91 9856321547",
            "+91-98563-21547",
            "+919856321547",
            "+1 2025550123",
            "+1-555-0199123",
            "+44 20 7946 0958",
        ):
            with self.subTest(good=good):
                self.assertEqual(validate_phone_number(good), good)

    def test_blank_numbers(self):
        self.assertEqual(validate_phone_number(""), "")
        self.assertEqual(validate_phone_number("+91"), "")
        self.assertIsNone(validate_phone_number(None))
        with self.assertRaises(ValidationError):
            validate_phone_number("", required=True)

    def test_invalid_numbers(self):
        for bad in (
            "98563215478",  # 11-digit local
            "+91 98563215478",  # 11 subscriber digits after +91
            "+91 985632154",  # 9 subscriber digits after +91
            "985632154",  # 9-digit local
            "919856321547",  # country code without '+'
            "09856321547",  # trunk 0 + 10 digits
            "+1234567",  # too short for E.164
            "+1234567890123456",  # 16 digits, too long for E.164
            "+0123456789",  # country code cannot start with 0
            "98765@#1234",
            "abcdefghij",
        ):
            with self.subTest(bad=bad):
                with self.assertRaises(ValidationError):
                    validate_phone_number(bad)


class PartyPhoneRuleTests(SimpleTestCase):
    def test_valid_party_numbers(self):
        for good in ("9856321547", "+91 9856321547", "+1 2025550123", "2223456789"):
            with self.subTest(good=good):
                self.assertEqual(validate_party_phone(good), good)

    def test_invalid_party_numbers(self):
        for bad in (
            "919856321547",  # '91' only accepted as '+91'
            "09856321547",
            "9999999999",  # one repeated digit
            "0000000000",
            "+91 9999999999",
            "1856321547",  # national number starting with 1
            "+91 0856321547",
            "98563215478",
        ):
            with self.subTest(bad=bad):
                with self.assertRaises(ValidationError):
                    validate_party_phone(bad)
