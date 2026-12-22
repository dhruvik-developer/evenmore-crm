"""Module tests: core (validators, money, numbering, tenancy,
notifications, settings, custom fields, support tickets, search, files).

Run with:  python manage.py test apps.core.test -v 2

NOTE: only surfaces that exist in the trimmed CRM-only project are
tested here. Endpoints that import deleted ERP apps (sales / purchase /
inventory / accounting / hrms / pms) are intentionally not covered.
"""
from datetime import date, timedelta
from decimal import Decimal

from django.core.cache import cache
from django.test import SimpleTestCase, TestCase
from django.utils import timezone
from rest_framework.exceptions import ValidationError
from rest_framework.test import APIClient

from apps.accounts.authentication import build_tokens
from apps.accounts.models import Client, Role, User
from apps.accounts.permission_catalogue import seed_roles, sync_permissions
from apps.core import tenancy
from apps.core.audit import notify
from apps.core.exceptions import ValidationFailed
from apps.core.files import validate_upload_request
from apps.core.models import (
    AuditLog, AuditLogImmutable, CustomFieldDefinition, Notification,
    NotificationPreference, SupportTicket,
)
from apps.core.money import (
    ageing_bucket, amount_in_words, compute_document_totals, compute_line,
    D, derive_payment_status, round2, round4, totals_match,
)
from apps.core.numbering import allocate_number, financial_year_label, format_number, peek_next
from apps.core.tenancy import (
    bypass_rls_context, clear_current_client_id, get_current_client_id,
    set_bypass_rls, set_current_client_id, tenant_context,
)
from apps.core.validators import (
    validate_address_dict, validate_email_format, validate_phone_number,
    validate_pincode_format,
)

API = "/api/v1"


def make_user(tenant, email, name, role_code):
    return User.objects.create_user(
        email=email, password="Pass-12345!", client=tenant, name=name,
        role=Role.objects.get(client=tenant, code=role_code),
    )


def as_user(user):
    api = APIClient()
    api.credentials(HTTP_AUTHORIZATION=f"Bearer {build_tokens(user)['access']}")
    return api


# =====================================================================
# Validators (pure functions)
# =====================================================================
class ValidatorsTests(SimpleTestCase):
    def test_email_valid_and_normalised(self):
        self.assertEqual(validate_email_format("test@example.com"), "test@example.com")
        self.assertEqual(validate_email_format("  USER@DOMAIN.CO.IN  "), "user@domain.co.in")
        self.assertEqual(validate_email_format(""), "")
        self.assertIsNone(validate_email_format(None))

    def test_email_invalid(self):
        for bad in ("invalid-email", "test@", "@domain.com"):
            with self.assertRaises(ValidationError):
                validate_email_format(bad)
        with self.assertRaises(ValidationError):
            validate_email_format("", required=True)

    def test_phone_valid(self):
        self.assertEqual(validate_phone_number("9876543210"), "9876543210")
        self.assertEqual(validate_phone_number("+91 99988 67024"), "+91 99988 67024")
        self.assertEqual(validate_phone_number("+1-555-0199123"), "+1-555-0199123")
        self.assertEqual(validate_phone_number(""), "")

    def test_phone_invalid(self):
        for bad in ("123", "abcdefghij", "98765432101234567", "98765@#1234"):
            with self.assertRaises(ValidationError):
                validate_phone_number(bad)

    def test_pincode_valid_and_invalid(self):
        self.assertEqual(validate_pincode_format("560100"), "560100")
        self.assertEqual(validate_pincode_format("  382445  "), "382445")
        for bad in ("012345", "12345", "1234567", "56010A"):
            with self.assertRaises(ValidationError):
                validate_pincode_format(bad)

    def test_address_dict(self):
        ok = {"line1": "123 Main St", "city": "Surat", "pincode": "394230"}
        self.assertEqual(validate_address_dict(ok), ok)
        with self.assertRaises(ValidationError):
            validate_address_dict({"line1": "x", "city": "Surat", "pincode": "999"})


# =====================================================================
# Money (pure functions)
# =====================================================================
class MoneyTests(SimpleTestCase):
    def test_round2_half_up(self):
        self.assertEqual(round2("10.005"), Decimal("10.01"))
        self.assertEqual(round2("10.004"), Decimal("10.00"))
        self.assertEqual(round2(None), Decimal("0.00"))

    def test_round4(self):
        self.assertEqual(round4("1.23455"), Decimal("1.2346"))

    def test_D_coercion(self):
        self.assertEqual(D(None), Decimal("0"))
        self.assertEqual(D(""), Decimal("0"))
        self.assertEqual(D("12.5"), Decimal("12.5"))
        self.assertEqual(D(Decimal("3")), Decimal("3"))

    def test_compute_line_default_tax_18(self):
        line = compute_line(Decimal("2"), Decimal("100"))
        self.assertEqual(line.line_sub, Decimal("200.00"))
        self.assertEqual(line.tax_amount, Decimal("36.00"))
        self.assertEqual(line.line_total, Decimal("236.00"))

    def test_compute_line_with_discount(self):
        line = compute_line(Decimal("1"), Decimal("1000"), discount_pct=Decimal("10"), tax_pct=Decimal("18"))
        self.assertEqual(line.discount_amount, Decimal("100.00"))
        self.assertEqual(line.taxable, Decimal("900.00"))
        self.assertEqual(line.line_total, Decimal("1062.00"))

    def test_document_totals_intra_state_split(self):
        totals = compute_document_totals([compute_line(1, 1000)], is_intra_state=True)
        self.assertEqual(totals.total_tax, Decimal("180.00"))
        self.assertEqual(totals.cgst, Decimal("90.00"))
        self.assertEqual(totals.sgst, Decimal("90.00"))
        self.assertEqual(totals.igst, Decimal("0"))
        self.assertEqual(totals.total, Decimal("1180.00"))

    def test_document_totals_inter_state_igst(self):
        totals = compute_document_totals([compute_line(1, 1000)], is_intra_state=False)
        self.assertEqual(totals.igst, Decimal("180.00"))
        self.assertEqual(totals.cgst, Decimal("0"))

    def test_totals_match_tolerance(self):
        self.assertTrue(totals_match(Decimal("100.00"), Decimal("100.01")))
        self.assertFalse(totals_match(Decimal("100.00"), Decimal("100.02")))

    def test_derive_payment_status(self):
        self.assertEqual(derive_payment_status(100, 0), "Unpaid")
        self.assertEqual(derive_payment_status(100, 100), "Paid")
        self.assertEqual(derive_payment_status(100, 40), "Partially Paid")
        self.assertEqual(derive_payment_status(100, 40, finalized=False), "Draft")

    def test_ageing_bucket(self):
        self.assertEqual(ageing_bucket(-5), "Current")
        self.assertEqual(ageing_bucket(15), "0-30")
        self.assertEqual(ageing_bucket(45), "31-60")
        self.assertEqual(ageing_bucket(75), "61-90")
        self.assertEqual(ageing_bucket(120), "90+")

    def test_amount_in_words(self):
        self.assertEqual(amount_in_words(Decimal("0")), "Rupees Zero Only")
        self.assertEqual(amount_in_words(Decimal("1500")), "Rupees One Thousand Five Hundred Only")
        self.assertEqual(amount_in_words(Decimal("100000")), "Rupees One Lakh Only")


# =====================================================================
# Numbering + Tenancy
# =====================================================================
class NumberingTests(TestCase):
    def setUp(self):
        cache.clear()
        sync_permissions()
        self.tenant = Client.objects.create(slug="core-num", name="Num Co", fy_start_month=4)
        seed_roles(self.tenant)

    def test_financial_year_label(self):
        self.assertEqual(financial_year_label(self.tenant, on_date=date(2026, 5, 1)), "2026")
        self.assertEqual(financial_year_label(self.tenant, on_date=date(2026, 2, 1)), "2025")
        self.assertEqual(financial_year_label(self.tenant, reset_policy="never"), "")
        self.assertEqual(financial_year_label(self.tenant, on_date=date(2026, 3, 9), reset_policy="monthly"), "202603")

    def test_format_number(self):
        self.assertEqual(format_number("INV", "-", "2026", 44, 4), "INV-2026-0044")
        self.assertEqual(format_number("L", "", "", 7, 8), "L00000007")

    def test_allocate_number_increments_gaplessly(self):
        first = allocate_number(self.tenant, "LEAD")
        second = allocate_number(self.tenant, "LEAD")
        self.assertEqual(first, "L00000001")
        self.assertEqual(second, "L00000002")

    def test_allocate_number_is_per_tenant(self):
        other = Client.objects.create(slug="core-num-2", name="Num Two", fy_start_month=4)
        self.assertEqual(allocate_number(self.tenant, "LEAD"), "L00000001")
        self.assertEqual(allocate_number(other, "LEAD"), "L00000001")

    def test_peek_next_does_not_allocate(self):
        self.assertEqual(peek_next(self.tenant, "LEAD"), "L00000001")
        self.assertEqual(peek_next(self.tenant, "LEAD"), "L00000001")
        allocate_number(self.tenant, "LEAD")
        self.assertEqual(peek_next(self.tenant, "LEAD"), "L00000002")


class TenancyTests(TestCase):
    def setUp(self):
        self.tenant = Client.objects.create(slug="core-ten", name="Ten Co")

    def tearDown(self):
        clear_current_client_id(push_to_db=False)

    def test_tenant_context_sets_and_clears(self):
        with tenant_context(self.tenant.id, push_to_db=False):
            self.assertEqual(get_current_client_id(), self.tenant.id)
        self.assertIsNone(get_current_client_id())

    def test_set_and_clear_current_client(self):
        set_current_client_id(self.tenant.id, push_to_db=False)
        self.assertEqual(get_current_client_id(), self.tenant.id)
        clear_current_client_id(push_to_db=False)
        self.assertIsNone(get_current_client_id())

    def test_bypass_rls_context(self):
        set_bypass_rls(False)
        with bypass_rls_context():
            self.assertTrue(tenancy.is_rls_bypassed())
        self.assertFalse(tenancy.is_rls_bypassed())


# =====================================================================
# Audit log immutability + file upload validation
# =====================================================================
class AuditLogTests(TestCase):
    def setUp(self):
        sync_permissions()
        self.tenant = Client.objects.create(slug="core-audit", name="Audit Co")
        seed_roles(self.tenant)
        self.admin = make_user(self.tenant, "admin@core.test", "Admin", "SMH")

    def test_audit_log_cannot_be_updated_or_deleted(self):
        row = AuditLog.objects.create(
            client=self.tenant, actor=self.admin, actor_name="Admin",
            action="create", entity_type="Lead", entity_label="L-1",
        )
        with self.assertRaises(AuditLogImmutable):
            row.description = "rewrite"
            row.save()
        with self.assertRaises(AuditLogImmutable):
            row.delete()
        with self.assertRaises(AuditLogImmutable):
            AuditLog.objects.filter(pk=row.pk).update(description="rewrite")


class FileValidationTests(SimpleTestCase):
    def test_validate_upload_accepts_png(self):
        content_type, size = validate_upload_request(
            file_name="a.png", content_type="image/png", size=1024, scope="product_image"
        )
        self.assertEqual(content_type, "image/png")
        self.assertEqual(size, 1024)

    def test_validate_upload_rejects_executable(self):
        with self.assertRaises(ValidationFailed):
            validate_upload_request(
                file_name="evil.exe", content_type="application/x-msdownload", size=1024, scope="attachment"
            )

    def test_validate_upload_rejects_zero_size(self):
        with self.assertRaises(ValidationFailed):
            validate_upload_request(
                file_name="a.png", content_type="image/png", size=0, scope="product_image"
            )


# =====================================================================
# Notifications
# =====================================================================
class CoreBase(TestCase):
    slug = "core-base"

    def setUp(self):
        cache.clear()
        sync_permissions()
        self.tenant = Client.objects.create(slug=self.slug, name="Core Co")
        seed_roles(self.tenant)
        self.other = Client.objects.create(slug=f"{self.slug}-other", name="Other Co")
        seed_roles(self.other)
        self.admin = make_user(self.tenant, "admin@core.test", "Admin", "SMH")
        self.alice = make_user(self.tenant, "alice@core.test", "Alice", "SE")
        self.bob = make_user(self.tenant, "bob@core.test", "Bob", "SE")
        self.outsider = make_user(self.other, "eve@core.test", "Eve", "SMH")

    def send(self, recipients, **extra):
        kwargs = {
            "client": self.tenant, "recipients": recipients,
            "type": "crm.task_assigned", "category": "crm", "title": "New task",
        }
        kwargs.update(extra)
        return notify(**kwargs)


class NotifyServiceTests(CoreBase):
    slug = "core-notify"

    def test_notify_creates_in_app_row_and_dedupes_recipients(self):
        rows = self.send([self.alice, None, self.alice.id, self.alice])
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0].channels, ["in_app"])
        self.assertIsNone(rows[0].read_at)

    def test_notify_never_notifies_other_tenant_user(self):
        rows = self.send([self.alice, self.outsider])
        self.assertEqual([r.recipient_id for r in rows], [self.alice.id])
        self.assertFalse(Notification.objects.filter(recipient=self.outsider).exists())

    def test_notify_dedupe_key_is_idempotent(self):
        self.assertEqual(len(self.send([self.alice], dedupe_key="k1", dedupe_window=0)), 1)
        self.assertEqual(len(self.send([self.alice], dedupe_key="k1", dedupe_window=0)), 0)

    def test_muted_module_suppresses_notification(self):
        NotificationPreference.objects.create(
            client=self.tenant, user=self.alice, module="crm", type="*", in_app=False
        )
        rows = self.send([self.alice, self.bob])
        self.assertEqual([r.recipient_id for r in rows], [self.bob.id])

    def test_respect_preferences_false_bypasses_mute(self):
        NotificationPreference.objects.create(
            client=self.tenant, user=self.alice, module="*", type="*", in_app=False
        )
        self.assertEqual(len(self.send([self.alice], respect_preferences=False)), 1)

    def test_exclude_actor(self):
        rows = self.send([self.alice, self.bob], actor=self.alice, exclude_actor=True)
        self.assertEqual([r.recipient_id for r in rows], [self.bob.id])


class NotificationApiTests(CoreBase):
    slug = "core-notify-api"

    def test_list_shows_only_own_rows(self):
        self.send([self.alice, self.bob])
        body = as_user(self.alice).get(f"{API}/notifications/").json()
        self.assertEqual(body["count"], 1)

    def test_cannot_mark_someone_elses_notification_read(self):
        bob_row = self.send([self.bob])[0]
        resp = as_user(self.alice).post(f"{API}/notifications/{bob_row.id}/read/")
        self.assertEqual(resp.status_code, 404)
        bob_row.refresh_from_db()
        self.assertIsNone(bob_row.read_at)

    def test_read_then_unread_and_counts(self):
        row = self.send([self.alice])[0]
        api = as_user(self.alice)
        self.assertEqual(api.get(f"{API}/notifications/unread-count/").json()["unread"], 1)
        self.assertEqual(api.post(f"{API}/notifications/{row.id}/read/").status_code, 204)
        self.assertEqual(api.get(f"{API}/notifications/unread-count/").json()["unread"], 0)
        self.assertEqual(api.post(f"{API}/notifications/{row.id}/unread/").status_code, 204)
        row.refresh_from_db()
        self.assertIsNone(row.read_at)

    def test_preferences_round_trip(self):
        api = as_user(self.alice)
        self.assertEqual(api.get(f"{API}/notifications/preferences/").json()["preferences"], [])
        resp = api.put(
            f"{API}/notifications/preferences/",
            {"preferences": [{"module": "crm", "type": "*", "inApp": False, "email": True}]},
            format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertTrue(resp.json()["preferences"][0]["email"])


# =====================================================================
# Settings / Company profile
# =====================================================================
class CompanyProfileApiTests(CoreBase):
    slug = "core-settings"
    URL = f"{API}/settings/company-profile/"

    def test_blank_profile_is_incomplete(self):
        body = as_user(self.admin).get(self.URL)
        # SMH may or may not hold the settings permission; superuser always can.
        if body.status_code == 403:
            root = User.objects.create_superuser(
                email="root@core.test", password="Pass-12345!", client=self.tenant, name="Root",
                role=Role.objects.get(client=self.tenant, code="SMH"),
            )
            body = as_user(root).get(self.URL)
        self.assertEqual(body.status_code, 200, body.content)
        self.assertFalse(body.json()["isComplete"])
        self.assertIn("state", body.json()["missingFields"])

    def test_invalid_gstin_rejected_and_valid_profile_completes(self):
        root = User.objects.create_superuser(
            email="root2@core.test", password="Pass-12345!", client=self.tenant, name="Root",
            role=Role.objects.get(client=self.tenant, code="SMH"),
        )
        api = as_user(root)
        bad = api.patch(self.URL, {"gstin": "BADGSTIN"}, format="json")
        self.assertEqual(bad.status_code, 400, bad.content)
        ok = api.patch(self.URL, {"gstin": "24aabcu9603r1zx", "state": "Gujarat (24)"}, format="json")
        self.assertEqual(ok.status_code, 200, ok.content)
        self.assertEqual(ok.json()["gstin"], "24AABCU9603R1ZX")
        self.assertEqual(ok.json()["state"], "Gujarat")
        self.assertTrue(ok.json()["isComplete"])


# =====================================================================
# Custom fields, support tickets, global search
# =====================================================================
class CustomFieldDefinitionTests(CoreBase):
    slug = "core-customfield"

    def test_create_and_unique_per_entity(self):
        row = CustomFieldDefinition.objects.create(
            client=self.tenant, entity_type="lead", field_label="Budget",
            field_name="budget", field_type="number",
        )
        self.assertEqual(str(row), "lead.budget (Budget)")
        with self.assertRaises(Exception):
            CustomFieldDefinition.objects.create(
                client=self.tenant, entity_type="lead", field_label="Budget 2",
                field_name="budget", field_type="text",
            )

    def test_same_field_name_allowed_for_other_tenant_and_entity(self):
        CustomFieldDefinition.objects.create(
            client=self.tenant, entity_type="lead", field_label="Budget",
            field_name="budget", field_type="number",
        )
        CustomFieldDefinition.objects.create(
            client=self.other, entity_type="lead", field_label="Budget",
            field_name="budget", field_type="number",
        )
        CustomFieldDefinition.objects.create(
            client=self.tenant, entity_type="deal", field_label="Budget",
            field_name="budget", field_type="number",
        )
        self.assertEqual(CustomFieldDefinition.objects.count(), 3)


class SupportTicketApiTests(CoreBase):
    slug = "core-tickets"

    def setUp(self):
        super().setUp()
        from apps.accounts.models import UserPermission

        UserPermission.objects.create(
            user=self.admin, permission_id="manage_support_tickets", effect="grant"
        )

    def _ticket(self, **extra):
        defaults = {
            "client": self.tenant,
            "subject": "Cannot print",
            "message": "x",
            "raised_by": self.admin,
        }
        defaults.update(extra)
        return SupportTicket.objects.create(**defaults)

    def test_resolution_on_open_ticket_solves_it(self):
        ticket = self._ticket()
        resp = as_user(self.admin).patch(
            f"{API}/support/tickets/{ticket.id}/",
            {"status": "Open", "resolution": "Printer driver reinstalled"},
            format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json()["status"], "Resolved")
        self.assertIsNotNone(resp.json()["resolvedAt"])

    def test_note_on_in_progress_ticket_keeps_status(self):
        ticket = self._ticket()
        resp = as_user(self.admin).patch(
            f"{API}/support/tickets/{ticket.id}/",
            {"status": "In Progress", "resolution": "Looking into it"},
            format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json()["status"], "In Progress")

    def test_ticket_management_requires_manage_support_tickets_permission(self):
        from apps.accounts.models import UserPermission

        admin_ticket = self._ticket(subject="Admin ticket")
        alice_ticket = SupportTicket.objects.create(
            client=self.tenant, subject="Alice ticket", message="help", raised_by=self.alice,
        )

        # Even with menu_admin, without manage_support_tickets Alice only sees her own
        # ticket and cannot resolve/update tickets.
        UserPermission.objects.create(
            user=self.alice, permission_id="menu_admin", effect="grant"
        )
        list_resp = as_user(self.alice).get(f"{API}/support/tickets/")
        self.assertEqual(list_resp.status_code, 200, list_resp.content)
        subjects = {row["subject"] for row in list_resp.json()["results"]}
        self.assertEqual(subjects, {"Alice ticket"})

        patch_resp = as_user(self.alice).patch(
            f"{API}/support/tickets/{admin_ticket.id}/",
            {"status": "Resolved", "resolution": "Done"},
            format="json",
        )
        self.assertEqual(patch_resp.status_code, 403, patch_resp.content)
        self.assertEqual(patch_resp.json()["code"], "manage_support_tickets")

        # Granting manage_support_tickets lets Alice see all tenant tickets and update them.
        UserPermission.objects.create(
            user=self.alice, permission_id="manage_support_tickets", effect="grant"
        )
        list_resp2 = as_user(self.alice).get(f"{API}/support/tickets/")
        self.assertEqual(list_resp2.status_code, 200, list_resp2.content)
        subjects2 = {row["subject"] for row in list_resp2.json()["results"]}
        self.assertEqual(subjects2, {"Admin ticket", "Alice ticket"})

        patch_resp2 = as_user(self.alice).patch(
            f"{API}/support/tickets/{alice_ticket.id}/",
            {"status": "Resolved", "resolution": "Fixed"},
            format="json",
        )
        self.assertEqual(patch_resp2.status_code, 200, patch_resp2.content)

    def test_resolved_ticket_cannot_be_edited(self):
        ticket = self._ticket(status="Resolved", resolution="Original fix")
        resp = as_user(self.admin).patch(
            f"{API}/support/tickets/{ticket.id}/",
            {"status": "Open", "resolution": "Changed fix"},
            format="json",
        )
        self.assertEqual(resp.status_code, 400, resp.content)
        ticket.refresh_from_db()
        self.assertEqual(ticket.status, "Resolved")
        self.assertEqual(ticket.resolution, "Original fix")


class GlobalSearchApiTests(CoreBase):
    slug = "core-search"

    def setUp(self):
        super().setUp()
        from apps.crm.models import Lead, Stage
        from apps.masters.models import Party
        self.stage = Stage.objects.create(client=self.tenant, name="New", sequence=1)
        self.mine = Lead.objects.create(
            client=self.tenant, lead_number="LD-ZQ-1", name="ZQ Mine",
            stage=self.stage, owner=self.alice,
        )
        self.theirs = Lead.objects.create(
            client=self.tenant, lead_number="LD-ZQ-2", name="ZQ Other", stage=self.stage,
        )
        self.party = Party.objects.create(
            client=self.tenant, code="C-ZQ", type="Customer", name="ZQ Traders"
        )

    def test_se_like_user_finds_only_own_lead(self):
        resp = as_user(self.alice).get(f"{API}/search/?q=ZQ")
        self.assertEqual(resp.status_code, 200, resp.content)
        labels = {r["label"] for r in resp.json()["results"]}
        self.assertIn("ZQ Mine", labels)
        self.assertNotIn("ZQ Other", labels)

    def test_short_query_returns_empty(self):
        resp = as_user(self.admin).get(f"{API}/search/?q=Z")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()["results"], [])

    def test_unauthenticated_is_refused(self):
        self.assertEqual(APIClient().get(f"{API}/search/?q=ZQ").status_code, 401)


