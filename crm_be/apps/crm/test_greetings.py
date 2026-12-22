"""Tests for dynamic Greeting Templates, rendering, APIs, and daily automation."""
from datetime import date, timedelta

from django.core import mail
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.authentication import build_tokens
from apps.accounts.models import Client, Role, User
from apps.core.models import Notification
from apps.crm.greetings import render_template_content, run_daily_greetings, seed_default_templates
from apps.crm.models import GreetingLog, GreetingTemplate
from apps.masters.models import Party, PartyContact


class GreetingTemplateTests(TestCase):
    def setUp(self):
        self.client_obj = Client.objects.create(name="Acme Corp", slug="acme")
        self.role = Role.objects.create(client=self.client_obj, name="Admin", code="AD")
        today = timezone.localdate()
        self.employee = User.objects.create_user(
            email="emp@acme.test",
            password="Password123!",
            name="Riya Verma",
            client=self.client_obj,
            role=self.role,
            department="Sales",
            date_of_birth=today.replace(year=1995),
            joined_date=today.replace(year=today.year - 2),
        )
        self.party = Party.objects.create(
            client=self.client_obj,
            code="CUST-1",
            type="Customer",
            name="Bright Traders",
            email="contact@bright.test",
        )
        self.contact = PartyContact.objects.create(
            client=self.client_obj,
            party=self.party,
            name="Karan Mehta",
            email="karan@bright.test",
            date_of_birth=today.replace(year=1990),
            is_primary=True,
        )

    def test_seed_and_render_with_escaping(self):
        created = seed_default_templates(self.client_obj.id, user=self.employee)
        self.assertGreaterEqual(len(created), 4)

        tpl = GreetingTemplate.objects.get(client=self.client_obj, name="Customer Birthday Wish")
        rendered = render_template_content(
            tpl,
            {"name": "<script>alert(1)</script>", "company_name": "Acme Corp", "sender_name": "Team"},
        )
        self.assertNotIn("<script>alert(1)</script>", rendered["body_html"])
        self.assertIn("&lt;script&gt;alert(1)&lt;/script&gt;", rendered["body_html"])

    def test_daily_greetings_delivery_and_dedupe(self):
        seed_default_templates(self.client_obj.id, user=self.employee)
        summary = run_daily_greetings(client_id=self.client_obj.id)
        # Employee birthday (email + in_app), Employee work anniversary (email + in_app), Customer birthday (email)
        self.assertEqual(summary["sent"], 3)
        self.assertEqual(summary["failed"], 0)
        self.assertEqual(len(mail.outbox), 3)
        self.assertGreaterEqual(Notification.objects.filter(recipient=self.employee).count(), 2)

        # Running again on the same day must skip duplicates
        summary_repeat = run_daily_greetings(client_id=self.client_obj.id)
        self.assertEqual(summary_repeat["sent"], 0)
        self.assertEqual(summary_repeat["skipped"], 3)

    def test_api_crud_preview_and_upcoming(self):
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {build_tokens(self.employee)['access']}")

        res = api.get("/api/v1/crm/greeting-templates/")
        self.assertEqual(res.status_code, 200)
        self.assertGreaterEqual(len(res.data["results"]), 4)

        create_res = api.post(
            "/api/v1/crm/greeting-templates/",
            {
                "name": "Diwali Special",
                "audience": "both",
                "greetingType": "festival",
                "channel": "email",
                "triggerMode": "manual",
                "subject": "Happy Diwali {{name}}!",
                "bodyHtml": "<p>Warm wishes from {{company_name}}</p>",
                "bodyText": "Warm wishes from {{company_name}}",
            },
            format="json",
        )
        self.assertEqual(create_res.status_code, 201)
        tpl_id = create_res.data["id"]

        preview_res = api.post(f"/api/v1/crm/greeting-templates/{tpl_id}/preview/", {"name": "Neha"}, format="json")
        self.assertEqual(preview_res.status_code, 200)
        self.assertEqual(preview_res.data["subject"], "Happy Diwali Neha!")

        upcoming_res = api.get("/api/v1/crm/greetings/upcoming/")
        self.assertEqual(upcoming_res.status_code, 200)
        self.assertGreaterEqual(len(upcoming_res.data["results"]), 3)

    def test_scheduled_festival_auto_daily_and_upcoming(self):
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {build_tokens(self.employee)['access']}")
        festival_date = timezone.localdate() + timedelta(days=5)

        create_res = api.post(
            "/api/v1/crm/greeting-templates/",
            {
                "name": "Diwali Auto Greeting",
                "audience": "both",
                "greetingType": "festival",
                "channel": "email",
                "triggerMode": "auto_daily",
                "scheduledDate": festival_date.isoformat(),
                "subject": "Happy Diwali, {{name}}!",
                "bodyHtml": "<p>Happy Diwali from {{company_name}}</p>",
                "bodyText": "Happy Diwali from {{company_name}}",
            },
            format="json",
        )
        self.assertEqual(create_res.status_code, 201)
        self.assertEqual(create_res.data["scheduledDate"], festival_date.isoformat())

        # Appears in upcoming celebrations within 14 days
        upcoming_res = api.get("/api/v1/crm/greetings/upcoming/")
        self.assertEqual(upcoming_res.status_code, 200)
        self.assertTrue(
            any(
                row["recipientType"] == "template" and row["name"] == "Diwali Auto Greeting"
                for row in upcoming_res.data["results"]
            )
        )

        # Does not send before scheduled_date
        before_summary = run_daily_greetings(target_date=festival_date - timedelta(days=1), client_id=self.client_obj.id)
        self.assertEqual(before_summary["sent"], 0)

        # Sends to employee + customer contact on scheduled_date
        on_day_summary = run_daily_greetings(target_date=festival_date, client_id=self.client_obj.id)
        self.assertEqual(on_day_summary["sent"], 2)
        self.assertEqual(on_day_summary["failed"], 0)

        # Running again on the same day skips duplicates
        repeat_summary = run_daily_greetings(target_date=festival_date, client_id=self.client_obj.id)
        self.assertEqual(repeat_summary["sent"], 0)
        self.assertEqual(repeat_summary["skipped"], 2)

        # Upcoming celebrations now marks this scheduled template as alreadySent=True
        upcoming_after = api.get("/api/v1/crm/greetings/upcoming/")
        self.assertEqual(upcoming_after.status_code, 200)
        tpl_row = next(
            row for row in upcoming_after.data["results"]
            if row["recipientType"] == "template" and row["name"] == "Diwali Auto Greeting"
        )
        self.assertTrue(tpl_row["alreadySent"])

    def test_selected_recipients_auto_forward_and_already_sent_flag(self):
        from apps.accounts.models import Role, RolePermission
        from apps.masters.models import Party, PartyContact

        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {build_tokens(self.employee)['access']}")

        other_emp = User.objects.create_user(
            client=self.client_obj,
            name="Other Employee",
            email="other-emp@example.com",
            password="Password123!",
            status="Active",
            is_active=True,
        )
        party = Party.objects.create(
            client=self.client_obj,
            code="CUST-SEL",
            name="Selected Customer Co",
            email="custco@example.com",
            type="Customer",
            status="Active",
        )
        contact = PartyContact.objects.create(
            client=self.client_obj,
            party=party,
            name="Selected Member",
            email="member@example.com",
        )
        unselected_contact = PartyContact.objects.create(
            client=self.client_obj,
            party=party,
            name="Unselected Member",
            email="unselected@example.com",
        )

        # Verify recipients endpoint
        rec_res = api.get("/api/v1/crm/greeting-templates/recipients/")
        self.assertEqual(rec_res.status_code, 200)
        self.assertTrue(any(e["id"] == str(self.employee.id) for e in rec_res.data["employees"]))
        self.assertTrue(any(c["id"] == str(party.id) for c in rec_res.data["customers"]))
        self.assertTrue(any(m["id"] == str(contact.id) for m in rec_res.data["members"]))

        # Schedule celebration for selected employee + selected customer + selected member only
        target_date = timezone.localdate() + timedelta(days=2)
        create_res = api.post(
            "/api/v1/crm/greeting-templates/",
            {
                "name": "VIP Celebration",
                "audience": "both",
                "greetingType": "custom",
                "channel": "email",
                "triggerMode": "auto_daily",
                "scheduledDate": target_date.isoformat(),
                "recipientScope": "selected",
                "targetUserIds": [str(self.employee.id)],
                "targetPartyIds": [str(party.id)],
                "targetContactIds": [str(contact.id)],
                "subject": "VIP Wish, {{name}}!",
                "bodyHtml": "<p>Cheers {{name}}</p>",
                "bodyText": "Cheers {{name}}",
            },
            format="json",
        )
        self.assertEqual(create_res.status_code, 201)
        self.assertEqual(create_res.data["recipientScope"], "selected")

        summary = run_daily_greetings(target_date=target_date, client_id=self.client_obj.id)
        # Should send only to self.employee (1) + party (1) + contact (1) = 3, NOT other_emp or unselected_contact
        self.assertEqual(summary["sent"], 3)
        self.assertEqual(summary["failed"], 0)
        sent_emails = set(
            GreetingLog.objects.filter(
                client=self.client_obj, template_id=create_res.data["id"], status="sent"
            ).values_list("recipient_email", flat=True)
        )
        self.assertEqual(sent_emails, {self.employee.email, party.email, contact.email})
        self.assertNotIn(other_emp.email, sent_emails)
        self.assertNotIn(unselected_contact.email, sent_emails)

        # Viewer-only user (without manage_greetings) cannot create/schedule celebrations
        viewer_role = Role.objects.create(client=self.client_obj, name="Greeting Viewer", code="greeting_viewer")
        viewer = User.objects.create_user(
            client=self.client_obj,
            name="Viewer",
            email="viewer@example.com",
            password="Password123!",
            role=viewer_role,
            status="Active",
            is_active=True,
        )
        RolePermission.objects.get_or_create(role=viewer_role, permission_id="view_greetings")
        viewer_api = APIClient()
        viewer_api.credentials(HTTP_AUTHORIZATION=f"Bearer {build_tokens(viewer)['access']}")
        self.assertEqual(viewer_api.get("/api/v1/crm/greetings/upcoming/").status_code, 200)
        denied = viewer_api.post(
            "/api/v1/crm/greeting-templates/",
            {"name": "Unauthorized", "audience": "both", "greetingType": "custom"},
            format="json",
        )
        self.assertEqual(denied.status_code, 403)

    def test_past_scheduled_date_rejected_and_today_dispatches_async(self):
        from unittest.mock import patch

        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {build_tokens(self.employee)['access']}")
        yesterday = timezone.localdate() - timedelta(days=1)
        today = timezone.localdate()

        past_res = api.post(
            "/api/v1/crm/greeting-templates/",
            {
                "name": "Past Festival",
                "audience": "both",
                "greetingType": "festival",
                "channel": "email",
                "triggerMode": "auto_daily",
                "scheduledDate": yesterday.isoformat(),
                "subject": "Past",
                "bodyHtml": "<p>Past</p>",
                "bodyText": "Past",
            },
            format="json",
        )
        self.assertEqual(past_res.status_code, 400)

        with patch("threading.Thread") as mock_thread:
            with self.captureOnCommitCallbacks(execute=True):
                today_res = api.post(
                    "/api/v1/crm/greeting-templates/",
                    {
                        "name": "Today Celebration",
                        "audience": "employee",
                        "greetingType": "festival",
                        "channel": "email",
                        "triggerMode": "auto_daily",
                        "scheduledDate": today.isoformat(),
                        "recipientScope": "selected",
                        "targetUserIds": [str(self.employee.id)],
                        "subject": "Happy Today, {{name}}!",
                        "bodyHtml": "<p>Cheers {{name}}</p>",
                        "bodyText": "Cheers {{name}}",
                    },
                    format="json",
                )
        self.assertEqual(today_res.status_code, 201)
        mock_thread.assert_called_once()
        mock_thread.return_value.start.assert_called_once()

        # Verify targeted run_daily_greetings works for today's template
        summary = run_daily_greetings(
            target_date=today,
            client_id=self.client_obj.id,
            template_id=today_res.data["id"],
        )
        self.assertEqual(summary["sent"], 1)
        self.assertEqual(summary["failed"], 0)
