"""Greeting template rendering, starter seeding, delivery, and daily automation."""
import logging
import re
from html import escape as _esc

from django.conf import settings
from django.core.mail import EmailMultiAlternatives, get_connection
from django.db.models import Q
from django.utils import timezone

from apps.accounts.models import Client, User
from apps.core.audit import notify
from apps.core.models import CompanyProfile
from apps.masters.models import Party, PartyContact

from .models import GreetingLog, GreetingTemplate

logger = logging.getLogger(__name__)

_PLACEHOLDER_RE = re.compile(r"\{\{\s*([a-zA-Z0-9_]+)\s*\}\}")

AVAILABLE_VARIABLES = [
    {"key": "name", "label": "Recipient Name", "example": "Aarav Sharma"},
    {"key": "company_name", "label": "Company Name", "example": "Acme Corp"},
    {"key": "years", "label": "Years Completed", "example": "3"},
    {"key": "department", "label": "Department", "example": "Sales"},
    {"key": "sender_name", "label": "Sender Name", "example": "Team Evenmore"},
    {"key": "date", "label": "Today's Date", "example": "08 Dec 2026"},
]

STARTER_TEMPLATES = [
    {
        "name": "Customer Birthday Wish",
        "audience": "customer",
        "greeting_type": "birthday",
        "channel": "email",
        "trigger_mode": "auto_daily",
        "accent_color": "#2563eb",
        "subject": "Happy Birthday, {{name}}! Warm wishes from {{company_name}}",
        "body_text": (
            "Dear {{name}},\n\n"
            "Wishing you a very Happy Birthday filled with joy, good health, and continued success!\n\n"
            "Thank you for being a valued part of the {{company_name}} family.\n\n"
            "Warm regards,\n{{sender_name}}"
        ),
        "body_html": (
            "<p>Dear <strong>{{name}}</strong>,</p>"
            "<p>Wishing you a very <strong>Happy Birthday</strong> filled with joy, good health, and continued success!</p>"
            "<p>Thank you for being a valued part of the {{company_name}} family. We truly appreciate your partnership.</p>"
            "<p>Warm regards,<br/><strong>{{sender_name}}</strong></p>"
        ),
        "is_active": True,
        "is_default": True,
    },
    {
        "name": "Employee Birthday Celebration",
        "audience": "employee",
        "greeting_type": "birthday",
        "channel": "both",
        "trigger_mode": "auto_daily",
        "accent_color": "#7c3aed",
        "subject": "Happy Birthday, {{name}}! 🎉",
        "body_text": (
            "Hi {{name}},\n\n"
            "Happy Birthday from all of us at {{company_name}}! "
            "We hope you have a wonderful day and an amazing year ahead.\n\n"
            "Cheers,\n{{sender_name}}"
        ),
        "body_html": (
            "<p>Hi <strong>{{name}}</strong>,</p>"
            "<p>Happy Birthday from all of us at <strong>{{company_name}}</strong>! 🎉</p>"
            "<p>We hope you have a wonderful celebration today and an amazing year ahead.</p>"
            "<p>Cheers,<br/><strong>{{sender_name}}</strong></p>"
        ),
        "is_active": True,
        "is_default": True,
    },
    {
        "name": "Employee Work Anniversary",
        "audience": "employee",
        "greeting_type": "work_anniversary",
        "channel": "both",
        "trigger_mode": "auto_daily",
        "accent_color": "#059669",
        "subject": "Happy {{years}}-Year Work Anniversary, {{name}}!",
        "body_text": (
            "Hi {{name}},\n\n"
            "Congratulations on completing {{years}} wonderful year(s) with {{company_name}}!\n\n"
            "Thank you for your dedication and contributions to {{department}}.\n\n"
            "Best wishes,\n{{sender_name}}"
        ),
        "body_html": (
            "<p>Hi <strong>{{name}}</strong>,</p>"
            "<p>Congratulations on completing <strong>{{years}} wonderful year(s)</strong> with {{company_name}}! 🏆</p>"
            "<p>Thank you for your dedication, hard work, and contributions.</p>"
            "<p>Best wishes,<br/><strong>{{sender_name}}</strong></p>"
        ),
        "is_active": True,
        "is_default": True,
    },
    {
        "name": "Festival & Seasonal Greetings",
        "audience": "both",
        "greeting_type": "festival",
        "channel": "email",
        "trigger_mode": "manual",
        "accent_color": "#d97706",
        "subject": "Season's Greetings from {{company_name}}!",
        "body_text": (
            "Dear {{name}},\n\n"
            "Wishing you and your loved ones happiness, prosperity, and peace this festive season!\n\n"
            "Warm regards,\n{{company_name}}"
        ),
        "body_html": (
            "<p>Dear <strong>{{name}}</strong>,</p>"
            "<p>Wishing you and your loved ones happiness, prosperity, and peace this festive season! ✨</p>"
            "<p>Warm regards,<br/><strong>{{company_name}}</strong></p>"
        ),
        "is_active": True,
        "is_default": True,
    },
]


def get_company_name(client_id) -> str:
    profile = CompanyProfile.objects.filter(client_id=client_id).first()
    if profile:
        name = (profile.trade_name or profile.legal_name or "").strip()
        if name:
            return name
    client = Client.objects.filter(pk=client_id).first()
    return client.name if client and client.name else "Our Team"


def seed_default_templates(client_id, user=None) -> list:
    """Create starter greeting templates for a tenant if none exist."""
    existing_names = set(
        GreetingTemplate.objects.filter(client_id=client_id, deleted_at__isnull=True)
        .values_list("name", flat=True)
    )
    created = []
    for item in STARTER_TEMPLATES:
        if item["name"] in existing_names:
            continue
        tpl = GreetingTemplate.objects.create(
            client_id=client_id,
            created_by=user,
            updated_by=user,
            **item,
        )
        created.append(tpl)
    return created


def render_placeholders(text: str, context: dict, *, escape_html: bool = False) -> str:
    if not text:
        return ""

    def _replace(match):
        key = match.group(1)
        val = context.get(key)
        if val is None or val == "":
            return ""
        text_val = str(val)
        return _esc(text_val) if escape_html else text_val

    return _PLACEHOLDER_RE.sub(_replace, text)


def build_greeting_email_html(
    *,
    subject: str,
    body_html: str,
    company_name: str,
    accent_color: str = "#2563eb",
    banner_url: str = "",
) -> str:
    safe_color = accent_color if re.match(r"^#[0-9a-fA-F]{3,8}$", accent_color or "") else "#2563eb"
    banner_block = ""
    if banner_url:
        banner_block = (
            f'<img src="{_esc(banner_url)}" alt="Greeting Banner" '
            f'style="width:100%;max-height:220px;object-fit:cover;display:block;" />'
        )
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>{_esc(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1e293b;">
  <div style="max-width:560px;margin:32px auto;background:#ffffff;border-radius:16px;border:1px solid #e2e8f0;overflow:hidden;box-shadow:0 4px 12px rgba(15,23,42,0.06);">
    <div style="background:{safe_color};padding:24px 28px;color:#ffffff;">
      <div style="font-size:12px;text-transform:uppercase;letter-spacing:1px;opacity:0.9;margin-bottom:6px;">{_esc(company_name)}</div>
      <h1 style="margin:0;font-size:20px;font-weight:700;line-height:1.3;">{_esc(subject)}</h1>
    </div>
    {banner_block}
    <div style="padding:28px;font-size:15px;line-height:1.65;color:#334155;">
      {body_html}
    </div>
    <div style="padding:16px 28px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;text-align:center;">
      Sent with warm regards from {_esc(company_name)}
    </div>
  </div>
</body>
</html>"""


def render_template_content(template: GreetingTemplate, context: dict) -> dict:
    subject = render_placeholders(template.subject, context, escape_html=False)
    body_text = render_placeholders(template.body_text, context, escape_html=False)
    raw_html = template.body_html or f"<p>{_esc(template.body_text).replace(chr(10), '<br/>')}</p>"
    body_html_inner = render_placeholders(raw_html, context, escape_html=True)
    if not body_text and body_html_inner:
        body_text = re.sub(r"<[^>]+>", "", body_html_inner).strip()
    full_html = build_greeting_email_html(
        subject=subject or template.name,
        body_html=body_html_inner,
        company_name=str(context.get("company_name") or "Our Team"),
        accent_color=template.accent_color,
        banner_url=template.banner_url or "",
    )
    return {"subject": subject, "body_text": body_text, "body_html": full_html}


def send_greeting_to_recipient(
    *,
    template: GreetingTemplate,
    client_id,
    recipient_type: str,
    recipient_id,
    recipient_name: str,
    recipient_email: str = "",
    user_obj=None,
    context: dict = None,
    occasion_year: int = None,
    actor=None,
    connection=None,
) -> GreetingLog:
    """Deliver a greeting via configured channel(s) and write a GreetingLog."""
    ctx = dict(context or {})
    ctx.setdefault("name", recipient_name)
    ctx.setdefault("company_name", get_company_name(client_id))
    ctx.setdefault("sender_name", ctx["company_name"])
    ctx.setdefault("date", timezone.localdate().strftime("%d-%m-%Y"))

    rendered = render_template_content(template, ctx)
    channel = template.channel
    errors = []
    skipped_reasons = []
    sent_any = False

    if channel in ("email", "both"):
        if recipient_email:
            try:
                from_email = getattr(settings, "DEFAULT_FROM_EMAIL", "noreply@evenmore.in")
                msg = EmailMultiAlternatives(
                    subject=rendered["subject"] or template.name,
                    body=rendered["body_text"] or rendered["subject"],
                    from_email=from_email,
                    to=[recipient_email],
                    connection=connection,
                )
                msg.attach_alternative(rendered["body_html"], "text/html")
                msg.send(fail_silently=False)
                sent_any = True
            except Exception as exc:
                logger.warning("Greeting email failed for %s: %s", recipient_email, exc)
                errors.append(f"Email: {exc}")
        else:
            skipped_reasons.append("No email address on file")

    if channel in ("in_app", "both"):
        if user_obj is not None:
            try:
                notify(
                    client=template.client,
                    recipients=[user_obj],
                    type=f"crm.greeting_{template.greeting_type}",
                    category="crm",
                    title=rendered["subject"] or template.name,
                    body=rendered["body_text"],
                    entity_type="greeting_template",
                    entity_id=template.id,
                    actor=actor,
                    channels=["in_app"],
                    respect_preferences=False,
                )
                sent_any = True
            except Exception as exc:
                logger.warning("Greeting in-app notification failed for %s: %s", user_obj.id, exc)
                errors.append(f"In-app: {exc}")
        elif channel == "in_app":
            skipped_reasons.append("In-app channel requires an internal user recipient")

    status = "sent" if sent_any else ("failed" if errors else "skipped")
    if not errors and skipped_reasons:
        errors = skipped_reasons
    return GreetingLog.objects.create(
        client_id=client_id,
        created_by=actor,
        template=template,
        recipient_type=recipient_type,
        recipient_id=recipient_id,
        recipient_name=recipient_name or "",
        recipient_email=recipient_email or "",
        channel=channel,
        subject=rendered["subject"] or template.name,
        status=status,
        error_message="; ".join(errors) if errors else None,
        occasion_year=occasion_year,
    )


def run_daily_greetings(target_date=None, client_id=None, template_id=None) -> dict:
    """Send automatic daily birthday & anniversary greetings across tenants."""
    from apps.core.tenancy import bypass_rls_context, tenant_context

    today = target_date or timezone.localdate()
    summary = {"date": today.isoformat(), "sent": 0, "failed": 0, "skipped": 0}

    with bypass_rls_context():
        templates_qs = GreetingTemplate.objects.filter(
            deleted_at__isnull=True,
            is_active=True,
            trigger_mode="auto_daily",
        ).filter(
            Q(greeting_type__in=["birthday", "work_anniversary", "wedding_anniversary"])
            | Q(greeting_type__in=["festival", "custom"], scheduled_date=today)
        )
        if client_id is not None:
            templates_qs = templates_qs.filter(client_id=client_id)
        if template_id is not None:
            templates_qs = templates_qs.filter(id=template_id)
        templates = list(templates_qs.select_related("client"))

    for tpl in templates:
        with tenant_context(tpl.client_id):
            _run_daily_greeting_template(tpl, today, summary)

    return summary


def _run_daily_greeting_template(tpl, today, summary):
        cid = tpl.client_id
        company_name = get_company_name(cid)
        is_scheduled_occasion = tpl.greeting_type in ("festival", "custom")
        already_sent_ids = set(
            GreetingLog.objects.filter(
                client_id=cid,
                template=tpl,
                occasion_year=today.year,
                status="sent",
            ).values_list("recipient_id", flat=True)
        )
        mail_conn = get_connection(fail_silently=False) if tpl.channel in ("email", "both") else None

        try:
            # Employee recipients
            if tpl.audience in ("employee", "both") and (
                is_scheduled_occasion or tpl.greeting_type in ("birthday", "work_anniversary")
            ):
                users_qs = User.objects.filter(
                    client_id=cid,
                    deleted_at__isnull=True,
                    is_active=True,
                    status="Active",
                    greeting_opt_out=False,
                    party__isnull=True,
                )
                if tpl.recipient_scope == "selected":
                    target_uids = [uid for uid in (tpl.target_user_ids or []) if uid]
                    users_qs = users_qs.filter(id__in=target_uids) if target_uids else users_qs.none()
                if tpl.greeting_type == "birthday":
                    users_qs = users_qs.filter(date_of_birth__month=today.month, date_of_birth__day=today.day)
                elif tpl.greeting_type == "work_anniversary":
                    users_qs = users_qs.filter(
                        joined_date__month=today.month,
                        joined_date__day=today.day,
                        joined_date__lt=today,
                    )

                for u in users_qs:
                    if u.id in already_sent_ids:
                        summary["skipped"] += 1
                        continue
                    years = (today.year - u.joined_date.year) if (tpl.greeting_type == "work_anniversary" and u.joined_date) else ""
                    log = send_greeting_to_recipient(
                        template=tpl,
                        client_id=cid,
                        recipient_type="user",
                        recipient_id=u.id,
                        recipient_name=u.name,
                        recipient_email=u.email,
                        user_obj=u,
                        context={
                            "name": u.name,
                            "company_name": company_name,
                            "years": years,
                            "department": u.department or "the team",
                        },
                        occasion_year=today.year,
                        connection=mail_conn,
                    )
                    if log.status == "sent":
                        already_sent_ids.add(u.id)
                    summary[log.status] = summary.get(log.status, 0) + 1

            # Customer recipients
            if tpl.audience in ("customer", "both") and (
                is_scheduled_occasion or tpl.greeting_type in ("birthday", "wedding_anniversary")
            ):
                contacts_qs = PartyContact.objects.filter(
                    client_id=cid,
                    deleted_at__isnull=True,
                    greeting_opt_out=False,
                    party__deleted_at__isnull=True,
                    party__status="Active",
                    party__type__in=["Customer", "Both"],
                ).select_related("party")
                if tpl.recipient_scope == "selected":
                    target_cids = [cid_val for cid_val in (tpl.target_contact_ids or []) if cid_val]
                    contacts_qs = contacts_qs.filter(id__in=target_cids) if target_cids else contacts_qs.none()
                if tpl.greeting_type == "birthday":
                    contacts_qs = contacts_qs.filter(date_of_birth__month=today.month, date_of_birth__day=today.day)
                elif tpl.greeting_type == "wedding_anniversary":
                    contacts_qs = contacts_qs.filter(anniversary_date__month=today.month, anniversary_date__day=today.day)

                for contact in contacts_qs:
                    email = contact.email or contact.party.email or ""
                    if not email:
                        summary["skipped"] += 1
                        continue
                    if contact.id in already_sent_ids:
                        summary["skipped"] += 1
                        continue
                    years = (
                        (today.year - contact.anniversary_date.year)
                        if (tpl.greeting_type == "wedding_anniversary" and contact.anniversary_date)
                        else ""
                    )
                    log = send_greeting_to_recipient(
                        template=tpl,
                        client_id=cid,
                        recipient_type="party_contact",
                        recipient_id=contact.id,
                        recipient_name=contact.name or contact.party.name,
                        recipient_email=email,
                        context={
                            "name": contact.name or contact.party.name,
                            "company_name": company_name,
                            "years": years,
                        },
                        occasion_year=today.year,
                        connection=mail_conn,
                    )
                    if log.status == "sent":
                        already_sent_ids.add(contact.id)
                    summary[log.status] = summary.get(log.status, 0) + 1

                if tpl.recipient_scope == "selected" and tpl.target_party_ids:
                    target_pids = [pid for pid in (tpl.target_party_ids or []) if pid]
                    parties_qs = Party.objects.filter(
                        client_id=cid,
                        id__in=target_pids,
                        deleted_at__isnull=True,
                        status="Active",
                    )
                    for party in parties_qs:
                        email = party.email or ""
                        if not email:
                            summary["skipped"] += 1
                            continue
                        if party.id in already_sent_ids:
                            summary["skipped"] += 1
                            continue
                        log = send_greeting_to_recipient(
                            template=tpl,
                            client_id=cid,
                            recipient_type="party",
                            recipient_id=party.id,
                            recipient_name=party.name,
                            recipient_email=email,
                            context={
                                "name": party.name,
                                "company_name": company_name,
                            },
                            occasion_year=today.year,
                            connection=mail_conn,
                        )
                        if log.status == "sent":
                            already_sent_ids.add(party.id)
                        summary[log.status] = summary.get(log.status, 0) + 1
        finally:
            if mail_conn is not None:
                try:
                    mail_conn.close()
                except Exception:
                    pass
