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
