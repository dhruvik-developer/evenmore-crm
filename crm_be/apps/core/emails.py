"""Email utilities for Evenmore ERP."""
import html as html_lib
import logging
from django.conf import settings
from django.core.mail import EmailMultiAlternatives
from html import escape as _esc

logger = logging.getLogger(__name__)

_CURRENCY_SYMBOLS = {
    "INR": "₹",
    "USD": "$",
    "EUR": "€",
    "GBP": "£",
    "AED": "AED ",
    "AUD": "A$",
    "CAD": "C$",
    "SGD": "S$",
    "JPY": "¥",
}


def _currency_symbol(client=None) -> str:
    code = str(getattr(client, "currency", None) or "INR").strip().upper()
    return _CURRENCY_SYMBOLS.get(code, f"{code} ")


def _resolve_sender(company_email: str | None, company_name: str = "Evenmore ERP"):
    """Return ``(from_email, reply_to)`` using the tenant's configured company email when set."""
    host_user = getattr(settings, "EMAIL_HOST_USER", "").strip()
    clean_company_email = (company_email or "").strip()
    if clean_company_email and "@" in clean_company_email:
        label = (company_name or "").strip()
        from_email = f"{label} <{clean_company_email}>" if label else clean_company_email
        return from_email, [clean_company_email]
    default_from = getattr(settings, "DEFAULT_FROM_EMAIL", None) or (
        f"{company_name} <{host_user}>" if host_user else f"{company_name} <noreply@evenmore.io>"
    )
    return default_from, None


def send_password_reset_otp_email(
    email: str, otp: str, user_name: str = "", expiry_minutes: int = 15, workspace: str = ""
) -> bool:
    """Send a 6-digit OTP email to the user for password reset.

    ``workspace`` names the tenant when the same address has accounts in more
    than one, so the reader can tell the codes apart.
    """
    where = f" ({workspace})" if workspace else ""
    subject = f"{otp} is your Evenmore ERP password reset verification code{where}"
    greeting = f"Hello {user_name}," if user_name else "Hello,"

    plain_text = (
        f"{greeting}\n\n"
        f"You requested to reset your password for your Evenmore ERP account{where}.\n\n"
        f"Your 6-digit verification code is:\n\n"
        f"    {otp}\n\n"
        f"This code will expire in {expiry_minutes} minutes.\n\n"
        f"If you did not request a password reset, please ignore this email or contact your workspace administrator immediately.\n\n"
        f"— The Evenmore ERP Team\n"
    )

    html_content = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Password Reset Code</title>
  <style>
    body {{
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      background-color: #f8fafc;
      margin: 0;
      padding: 0;
      color: #1e293b;
    }}
    .container {{
      max-width: 520px;
      margin: 40px auto;
      background-color: #ffffff;
      border-radius: 16px;
      border: 1px solid #e2e8f0;
      overflow: hidden;
      box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);
    }}
    .header {{
      background: linear-gradient(135deg, #2563eb, #4f46e5);
      padding: 32px 28px;
      text-align: center;
      color: #ffffff;
    }}
    .header h1 {{
      margin: 0;
      font-size: 22px;
      font-weight: 800;
      letter-spacing: -0.5px;
    }}
    .header p {{
      margin: 6px 0 0;
      font-size: 13px;
      opacity: 0.9;
    }}
    .content {{
      padding: 32px 28px;
    }}
    .otp-box {{
      background: #eff6ff;
      border: 2px dashed #93c5fd;
      border-radius: 12px;
      padding: 20px;
      text-align: center;
      margin: 24px 0;
    }}
    .otp-code {{
      font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, Courier, monospace;
      font-size: 36px;
      font-weight: 800;
      letter-spacing: 8px;
      color: #1d4ed8;
      display: inline-block;
      margin: 0;
    }}
    .otp-expiry {{
      margin-top: 8px;
      font-size: 12px;
      color: #64748b;
      font-weight: 500;
    }}
    .security-note {{
      background-color: #fffbeb;
      border-left: 4px solid #f59e0b;
      padding: 12px 16px;
      border-radius: 6px;
      font-size: 12px;
      color: #92400e;
      line-height: 1.5;
      margin: 20px 0;
    }}
    .footer {{
      padding: 20px 28px;
      background-color: #f8fafc;
      border-top: 1px solid #e2e8f0;
      text-align: center;
      font-size: 11px;
      color: #94a3b8;
    }}
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>Evenmore ERP</h1>
      <p>Security &amp; Account Verification</p>
    </div>
    <div class="content">
      <p style="font-size: 15px; font-weight: 600; margin-top: 0;">{_esc(greeting)}</p>
      <p style="font-size: 14px; color: #475569; line-height: 1.6;">
        We received a request to reset the password for your account{_esc(where)} associated with <strong>{_esc(email)}</strong>. Use the 6-digit verification code below to complete the reset process:
      </p>
      <div class="otp-box">
        <div class="otp-code">{otp}</div>
        <div class="otp-expiry">Valid for {expiry_minutes} minutes</div>
      </div>
      <div class="security-note">
        <strong>Security Alert:</strong> Never share this verification code with anyone. Evenmore Support will never ask for your code.
      </div>
      <p style="font-size: 13px; color: #64748b; line-height: 1.5;">
        If you did not initiate this request, you can safely ignore this email. Your current password will remain unchanged.
      </p>
    </div>
    <div class="footer">
      &copy; Evenmore Infotech ERP Suite &bull; Automated System Notification
    </div>
  </div>
</body>
</html>
"""

    from_email = getattr(settings, "DEFAULT_FROM_EMAIL", "Evenmore ERP <noreply@evenmore.io>")
    msg = EmailMultiAlternatives(
        subject=subject,
        body=plain_text,
        from_email=from_email,
        to=[email],
    )
    msg.attach_alternative(html_content, "text/html")

    try:
        msg.send(fail_silently=False)
        logger.info("Sent password reset OTP email to %s", email)
        return True
    except Exception as exc:
        logger.exception("Failed to send password reset OTP email to %s: %s", email, exc)
        return False


def send_account_invite_email(email: str, user_name: str = "", workspace: str = "", activate_url: str = "") -> bool:
    """Tell a newly created user how to set their first password.

    The account is created without a usable password; the link opens the
    sign-in page's "Forgot password" flow, where an emailed one-time code
    proves the address before any password is set.
    """
    from html import escape

    subject = "Your Evenmore ERP account is ready - set your password"
    greeting = f"Hello {user_name}," if user_name else "Hello,"
    where = f" for {workspace}" if workspace else ""

    plain_text = (
        f"{greeting}\n\n"
        f"An Evenmore ERP account{where} has been created for {email}.\n\n"
        f"To activate it, open the link below, request a verification code and choose your password:\n\n"
        f"    {activate_url}\n\n"
        f"If you were not expecting this, you can ignore this email.\n\n"
        f"— The Evenmore ERP Team\n"
    )
    html_content = f"""<!DOCTYPE html>
<html lang="en">
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; color: #1e293b;">
  <div style="max-width: 520px; margin: 40px auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 32px 28px;">
    <p style="font-size: 15px; font-weight: 600; margin-top: 0;">{escape(greeting)}</p>
    <p style="font-size: 14px; color: #475569; line-height: 1.6;">
      An Evenmore ERP account{escape(where)} has been created for <strong>{escape(email)}</strong>.
      To activate it, request a verification code and choose your password.
    </p>
    <p style="text-align: center; margin: 28px 0;">
      <a href="{escape(activate_url, quote=True)}" style="background: #2563eb; color: #ffffff; padding: 12px 22px; border-radius: 10px; text-decoration: none; font-weight: 600;">Set your password</a>
    </p>
    <p style="font-size: 12px; color: #64748b;">If you were not expecting this, you can ignore this email.</p>
  </div>
</body>
</html>
"""
    from_email = getattr(settings, "DEFAULT_FROM_EMAIL", "Evenmore ERP <noreply@evenmore.io>")
    msg = EmailMultiAlternatives(subject=subject, body=plain_text, from_email=from_email, to=[email])
    msg.attach_alternative(html_content, "text/html")
    try:
        msg.send(fail_silently=False)
        logger.info("Sent account invite email to %s", email)
        return True
    except Exception as exc:
        logger.exception("Failed to send account invite email to %s: %s", email, exc)
        return False


def send_challan_waybill_email(
    challan,
    recipients: list[str],
    cc: list[str] | None = None,
    subject: str = "",
    message: str = "",
    client=None,
) -> dict:
    """Send an official Logistics Delivery Challan & Waybill email with consignment manifest details."""
    import html as html_lib
    from apps.core.models import CompanyProfile

    recipients = [r.strip() for r in (recipients or []) if r and r.strip()]
    if not recipients:
        return {"success": False, "error": "No valid recipients provided."}

    cc_list = [c.strip() for c in (cc or []) if c and c.strip()]

    # Company info
    company_name = "Evenmore ERP"
    company_email = getattr(settings, "EMAIL_HOST_USER", "").strip() or getattr(settings, "DEFAULT_FROM_EMAIL", "noreply@evenmore.io")
    company_phone = ""
    company_address = ""
    company_gstin = ""

    client_obj = client or getattr(challan, "client", None)
    if client_obj:
        profile = CompanyProfile.objects.filter(client=client_obj).first()
        if profile:
            company_name = profile.trade_name or profile.legal_name or company_name
            if profile.email:
                company_email = profile.email
            company_phone = profile.phone or ""
            addr = profile.address
            if isinstance(addr, dict):
                parts = [addr.get("line1"), addr.get("line2"), addr.get("city"), addr.get("state"), addr.get("pincode") or addr.get("postal_code")]
                company_address = ", ".join(p for p in parts if p)
            else:
                company_address = str(addr or "")
            company_gstin = profile.gstin or ""

    challan_number = challan.challan_number or f"DC-{challan.id}"
    customer_name = getattr(challan, "party_name", None) or (challan.party.name if getattr(challan, "party", None) else "Valued Customer")
    doc_date = str(getattr(challan, "doc_date", "") or getattr(challan, "dispatch_date", "") or "")
    transporter = getattr(challan, "transporter", None) or "Direct Dispatch / Logistics"
    vehicle_no = getattr(challan, "vehicle_number", None) or "N/A"
    lr_no = getattr(challan, "lr_number", None) or "N/A"
    destination = getattr(challan, "delivery_location", None) or ""

    if not subject:
        subject = f"Logistics Waybill & Consignment Manifest {challan_number} — {customer_name}"

    # Extract line items
    items_html = ""
    items_plain = []
    lines = list(challan.line_items.all().select_related("item"))
    if not lines and hasattr(challan, "sales_order") and challan.sales_order:
        lines = list(challan.sales_order.line_items.all().select_related("item"))

    for idx, line in enumerate(lines, 1):
        item_title = getattr(line, "description", None) or (getattr(line.item, "name", None) if getattr(line, "item", None) else f"Item #{idx}")
        qty = getattr(line, "qty", getattr(line, "quantity", 1))
        uom = getattr(line, "uom", None) or (getattr(line.item, "uom", None) if getattr(line, "item", None) else "Nos")
        hsn = getattr(line, "hsn_sac", None) or getattr(line, "hsn_code", None) or (getattr(line.item, "hsn_code", None) if getattr(line, "item", None) else "-")
        weight_str = ""
        total_w = getattr(line, "total_weight", None) or getattr(line, "weight", None)
        if total_w:
            weight_str = f" ({total_w} kg)"

        items_plain.append(f"{idx}. {item_title} | Qty: {qty} {uom}{weight_str} | HSN: {hsn}")
        items_html += f"""
        <tr style="border-bottom: 1px solid #e2e8f0;">
          <td style="padding: 10px 12px; font-weight: 600; color: #1e293b;">{idx}</td>
          <td style="padding: 10px 12px; color: #1e293b;">
            <div style="font-weight: 600;">{html_lib.escape(str(item_title))}</div>
            {f'<div style="font-size: 11px; color: #64748b;">HSN/SAC: {html_lib.escape(str(hsn))}</div>' if hsn and hsn != '-' else ''}
          </td>
          <td style="padding: 10px 12px; text-align: right; font-weight: 700; color: #0f172a;">{qty} {html_lib.escape(str(uom))}{html_lib.escape(weight_str)}</td>
        </tr>
        """

    if not items_html:
        items_html = '<tr><td colspan="3" style="padding: 12px; text-align: center; color: #64748b;">Consignment manifest attached.</td></tr>'

    greeting = f"Dear {customer_name} Team,"
    user_msg_plain = message.strip() if message else (
        f"Please find attached the official logistics Delivery Challan & Shipping Waybill ({challan_number}) for your recent consignment dispatch.\n\n"
        "Please inspect the packages and verify piece counts upon arrival."
    )
    user_msg_html = "<br>".join(html_lib.escape(line) for line in user_msg_plain.split("\n"))

    plain_text = (
        f"{greeting}\n\n"
        f"{user_msg_plain}\n\n"
        f"--- CONSIGNMENT DISPATCH DETAILS ---\n"
        f"Challan / Waybill: {challan_number}\n"
        f"Dispatch Date: {doc_date}\n"
        f"Customer / Consignee: {customer_name}\n"
        f"Carrier / Transporter: {transporter}\n"
        f"Vehicle Number: {vehicle_no}\n"
        f"LR / Docket No: {lr_no}\n"
        f"Delivery Destination: {destination}\n\n"
        f"--- DISPATCHED ITEMS ---\n"
        + "\n".join(items_plain) + "\n\n"
        f"Best regards,\n"
        f"{company_name} Logistics & Dispatch Team\n"
        f"{company_phone}\n"
    )

    html_content = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>{html_lib.escape(subject)}</title>
</head>
<body style="margin: 0; padding: 20px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f1f5f9; color: #1e293b;">
  <div style="max-width: 640px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; border: 1px solid #cbd5e1; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);">
    
    <!-- Header -->
    <div style="background: linear-gradient(135deg, #1e3a8a, #2563eb); padding: 28px 24px; color: #ffffff;">
      <div style="font-size: 11px; text-transform: uppercase; letter-spacing: 1.5px; opacity: 0.85; font-weight: 700;">Logistics &amp; Transport Manifest</div>
      <h1 style="margin: 6px 0 0; font-size: 22px; font-weight: 800;">Delivery Challan &amp; Shipping Waybill</h1>
      <p style="margin: 4px 0 0; font-size: 13px; opacity: 0.9;">Document #{html_lib.escape(challan_number)} &bull; {html_lib.escape(company_name)}</p>
    </div>

    <!-- Message Body -->
    <div style="padding: 24px;">
      <p style="font-size: 15px; font-weight: 700; margin-top: 0; color: #0f172a;">{html_lib.escape(greeting)}</p>
      <div style="font-size: 13px; color: #334155; line-height: 1.6; margin-bottom: 20px;">
        {user_msg_html}
      </div>

      <!-- Manifest Meta Card -->
      <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin-bottom: 24px;">
        <div style="font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px; color: #64748b; margin-bottom: 12px; border-bottom: 1px solid #e2e8f0; padding-bottom: 6px;">
          Transit &amp; Carrier Information
        </div>
        <table style="width: 100%; font-size: 12px; border-collapse: collapse;">
          <tr>
            <td style="padding: 4px 0; color: #64748b; width: 35%;">Challan / Waybill #:</td>
            <td style="padding: 4px 0; font-weight: 700; color: #1e293b;">{html_lib.escape(challan_number)}</td>
          </tr>
          <tr>
            <td style="padding: 4px 0; color: #64748b;">Consignee / Customer:</td>
            <td style="padding: 4px 0; font-weight: 600; color: #1e293b;">{html_lib.escape(customer_name)}</td>
          </tr>
          <tr>
            <td style="padding: 4px 0; color: #64748b;">Dispatch Date:</td>
            <td style="padding: 4px 0; font-weight: 600; color: #1e293b;">{html_lib.escape(doc_date)}</td>
          </tr>
          <tr>
            <td style="padding: 4px 0; color: #64748b;">Carrier / Transporter:</td>
            <td style="padding: 4px 0; font-weight: 600; color: #1e293b;">{html_lib.escape(transporter)}</td>
          </tr>
          <tr>
            <td style="padding: 4px 0; color: #64748b;">Vehicle Number:</td>
            <td style="padding: 4px 0; font-weight: 700; color: #2563eb;">{html_lib.escape(vehicle_no)}</td>
          </tr>
          {f'<tr><td style="padding: 4px 0; color: #64748b;">LR / Docket #:</td><td style="padding: 4px 0; font-weight: 600; color: #1e293b;">{html_lib.escape(lr_no)}</td></tr>' if lr_no and lr_no != 'N/A' else ''}
          {f'<tr><td style="padding: 4px 0; color: #64748b;">Destination:</td><td style="padding: 4px 0; font-weight: 600; color: #1e293b;">{html_lib.escape(destination)}</td></tr>' if destination else ''}
        </table>
      </div>

      <!-- Items Table -->
      <div style="font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px; color: #64748b; margin-bottom: 8px;">
        Dispatched Package Contents
      </div>
      <table style="width: 100%; border-collapse: collapse; font-size: 12px; margin-bottom: 24px; border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden;">
        <thead>
          <tr style="background-color: #f1f5f9; text-align: left; font-size: 11px; color: #475569; text-transform: uppercase;">
            <th style="padding: 8px 12px; width: 40px;">#</th>
            <th style="padding: 8px 12px;">Item &amp; Description</th>
            <th style="padding: 8px 12px; text-align: right;">Quantity</th>
          </tr>
        </thead>
        <tbody>
          {items_html}
        </tbody>
      </table>

      <!-- Inspection Notice -->
      <div style="background-color: #eff6ff; border-left: 4px solid #3b82f6; padding: 12px 14px; border-radius: 6px; font-size: 12px; color: #1e40af; line-height: 1.5;">
        <strong>Logistics Notice:</strong> Please verify the package seal, container count, and outer packaging condition upon receipt. For any discrepancies or damage during transit, note it immediately on the carrier's proof of delivery copy.
      </div>
    </div>

    <!-- Footer -->
    <div style="padding: 18px 24px; background-color: #f8fafc; border-top: 1px solid #e2e8f0; text-align: center; font-size: 11px; color: #64748b;">
      <div>&copy; {html_lib.escape(company_name)} &bull; Logistics &amp; Warehouse Operations</div>
      {f'<div style="margin-top: 4px;">{html_lib.escape(company_address)}</div>' if company_address else ''}
      {f'<div style="margin-top: 2px;">Phone: {html_lib.escape(company_phone)} &bull; GSTIN: {html_lib.escape(company_gstin)}</div>' if company_phone or company_gstin else ''}
    </div>
  </div>
</body>
</html>
"""

    host_user = getattr(settings, "EMAIL_HOST_USER", "").strip()
    host_password = getattr(settings, "EMAIL_HOST_PASSWORD", "").strip()
    from_email, reply_to = _resolve_sender(company_email if "@" in str(company_email or "") and "<" not in str(company_email or "") else "", company_name)

    backend_to_use = None
    if host_password and "locmem" not in str(getattr(settings, "EMAIL_BACKEND", "")).lower():
        from django.core.mail.backends.smtp import EmailBackend
        backend_to_use = EmailBackend(
            host=getattr(settings, "EMAIL_HOST", "smtp.gmail.com"),
            port=int(getattr(settings, "EMAIL_PORT", 587)),
            username=host_user,
            password=host_password,
            use_tls=getattr(settings, "EMAIL_USE_TLS", True),
            use_ssl=getattr(settings, "EMAIL_USE_SSL", False),
            timeout=int(getattr(settings, "EMAIL_TIMEOUT", 10)),
        )

    msg = EmailMultiAlternatives(
        subject=subject,
        body=plain_text,
        from_email=from_email,
        to=recipients,
        cc=cc_list,
        reply_to=reply_to,
        connection=backend_to_use,
    )
    msg.attach_alternative(html_content, "text/html")

    try:
        msg.send(fail_silently=False)
        logger.info("Sent delivery challan waybill email for %s to %s", challan_number, recipients)
        is_smtp = bool(backend_to_use) or ("smtp" in str(getattr(settings, "EMAIL_BACKEND", "")).lower())
        return {
            "success": True,
            "message": f"Waybill {challan_number} successfully sent to {', '.join(recipients)}",
            "recipients": recipients,
            "is_smtp": is_smtp,
        }
    except Exception as exc:
        logger.exception("Failed to send delivery challan email: %s", exc)
        return {
            "success": False,
            "error": str(exc),
            "recipients": recipients,
        }


def send_customer_portal_credentials_email(
    party,
    email: str,
    password: str,
    user_name: str = "",
    client=None,
    is_updated: bool = False,
) -> dict:
    """Send customer portal login credentials to the customer's email address.

    Dispatched automatically when credentials are created or updated for a commercial party.
    Includes a 60-second debounce cache per party/email to prevent duplicate sends.
    """
    import html as html_lib
    from django.core.cache import cache
    from apps.core.models import CompanyProfile

    clean_email = (email or "").strip().lower()
    if not clean_email or "@" not in clean_email:
        logger.warning("send_customer_portal_credentials_email called without valid email: %s", clean_email)
        return {"success": False, "error": "Invalid email address."}

    party_id_str = str(getattr(party, "id", "") or "")
    cache_key = f"portal_cred_email_sent_{party_id_str}_{clean_email}"
    if party_id_str and cache.get(cache_key):
        logger.info("Debouncing customer portal credentials email to %s (already sent recently)", clean_email)
        return {"success": True, "debounced": True}

    client_obj = client or getattr(party, "client", None)
    company_name = "Evenmore ERP"
    company_phone = ""
    company_email = getattr(settings, "EMAIL_HOST_USER", "").strip() or getattr(settings, "DEFAULT_FROM_EMAIL", "noreply@evenmore.io")

    if client_obj:
        profile = getattr(client_obj, "company_profile", None)
        if not profile:
            profile = CompanyProfile.objects.filter(client=client_obj).first()
        if profile:
            company_name = profile.trade_name or profile.legal_name or getattr(client_obj, "name", company_name)
            if profile.email:
                company_email = profile.email
            if profile.phone:
                company_phone = profile.phone
        else:
            company_name = getattr(client_obj, "name", company_name)

    customer_name = user_name.strip() or getattr(party, "name", None) or clean_email.split("@")[0]
    frontend_url = getattr(settings, "FRONTEND_URL", "http://localhost:5173").rstrip("/")
    login_url = f"{frontend_url}/login"

    if is_updated:
        subject = f"Your Customer Portal Login Credentials Have Been Updated — {company_name}"
        headline = "Customer Portal Access Updated"
        subheadline = f"Your login credentials for {company_name} have been updated"
        body_intro = f"Your login credentials for the <strong>{html_lib.escape(company_name)}</strong> Customer Portal have been recently updated."
    else:
        subject = f"Customer Portal Login Access — {company_name}"
        headline = "Welcome to Customer Portal"
        subheadline = f"Your secure access details for {company_name}"
        body_intro = f"A Customer Portal account has been set up for you by <strong>{html_lib.escape(company_name)}</strong>."

    plain_text = (
        f"Dear {customer_name},\n\n"
        f"{'Your login credentials have been updated for ' if is_updated else 'Your Customer Portal account has been created by '}{company_name}.\n\n"
        f"With your Customer Portal access, you can:\n"
        f"  • Track live PMS project progress and stage milestones\n"
        f"  • Review and approve job proofs, blueprints, and design drawings\n"
        f"  • View orders, commercial invoices, and consignment delivery challans\n\n"
        f"--- YOUR LOGIN CREDENTIALS ---\n"
        f"Portal Sign-in URL: {login_url}\n"
        f"Login ID / Email: {clean_email}\n"
        f"Password: {password or ''}\n\n"
        f"To sign in, please open:\n"
        f"    {login_url}\n\n"
        f"Security Notice: Please keep these credentials confidential and do not share them. If you need your password updated, please contact your administrator.\n\n"
        f"Best regards,\n"
        f"{company_name}\n"
        f"{company_email}\n"
        f"{company_phone}\n"
    )

    html_content = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>{html_lib.escape(subject)}</title>
</head>
<body style="margin: 0; padding: 24px 12px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f1f5f9; color: #1e293b;">
  <div style="max-width: 560px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; border: 1px solid #cbd5e1; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);">
    
    <!-- Header -->
    <div style="background: linear-gradient(135deg, #1e3a8a, #2563eb); padding: 32px 28px; text-align: center; color: #ffffff;">
      <div style="font-size: 11px; text-transform: uppercase; letter-spacing: 1.5px; opacity: 0.85; font-weight: 700; margin-bottom: 6px;">Customer Portal Access</div>
      <h1 style="margin: 0; font-size: 22px; font-weight: 800; letter-spacing: -0.3px;">{html_lib.escape(headline)}</h1>
      <p style="margin: 6px 0 0; font-size: 13px; opacity: 0.9;">{html_lib.escape(subheadline)}</p>
    </div>

    <!-- Body -->
    <div style="padding: 28px 26px;">
      <p style="font-size: 15px; font-weight: 700; margin-top: 0; color: #0f172a;">Dear {html_lib.escape(customer_name)},</p>
      
      <p style="font-size: 13.5px; color: #334155; line-height: 1.6; margin-top: 8px;">
        {body_intro} You can now log into your self-service portal to stay fully up-to-date with your projects and commercial records.
      </p>

      <!-- Key Capabilities -->
      <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 14px 18px; margin: 18px 0;">
        <div style="font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px; color: #475569; margin-bottom: 8px;">Portal Features Available To You:</div>
        <table style="width: 100%; font-size: 12.5px; color: #334155; border-collapse: collapse;">
          <tr>
            <td style="padding: 4px 0; vertical-align: top; width: 22px; color: #2563eb; font-weight: bold;">&#10003;</td>
            <td style="padding: 4px 0;"><strong>Track PMS Progress:</strong> View real-time project milestones, production stages, and planned completion dates.</td>
          </tr>
          <tr>
            <td style="padding: 4px 0; vertical-align: top; color: #2563eb; font-weight: bold;">&#10003;</td>
            <td style="padding: 4px 0;"><strong>Approve Proofs:</strong> Review design drawings, proof prints, and sample approvals directly online.</td>
          </tr>
          <tr>
            <td style="padding: 4px 0; vertical-align: top; color: #2563eb; font-weight: bold;">&#10003;</td>
            <td style="padding: 4px 0;"><strong>Commercial Invoices:</strong> Access sales orders, delivery challans, and statement of accounts anytime.</td>
          </tr>
        </table>
      </div>

      <!-- Credentials Card -->
      <div style="background: linear-gradient(180deg, #f0f7ff, #ffffff); border: 2px solid #bfdbfe; border-radius: 14px; padding: 20px; margin: 24px 0;">
        <div style="font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.8px; color: #1d4ed8; margin-bottom: 14px; text-align: center;">Your Login Credentials</div>
        
        <table style="width: 100%; font-size: 13px; border-collapse: collapse;">
          <tr style="border-bottom: 1px solid #e0e7ff;">
            <td style="padding: 8px 4px; color: #64748b; font-weight: 600; width: 35%;">Portal Link:</td>
            <td style="padding: 8px 4px; word-break: break-all;">
              <a href="{html_lib.escape(login_url, quote=True)}" style="color: #2563eb; font-weight: 600; text-decoration: underline;">{html_lib.escape(login_url)}</a>
            </td>
          </tr>
          <tr style="border-bottom: 1px solid #e0e7ff;">
            <td style="padding: 8px 4px; color: #64748b; font-weight: 600;">Login ID / Email:</td>
            <td style="padding: 8px 4px; font-weight: 700; color: #0f172a; font-family: 'SFMono-Regular', Consolas, Menlo, monospace;">{html_lib.escape(clean_email)}</td>
          </tr>
          <tr>
            <td style="padding: 8px 4px; color: #64748b; font-weight: 600;">Password:</td>
            <td style="padding: 8px 4px;">
              <span style="display: inline-block; background-color: #f1f5f9; color: #0f172a; font-size: 13px; font-weight: 700; font-family: 'SFMono-Regular', Consolas, Menlo, monospace; padding: 4px 10px; border-radius: 6px; border: 1px solid #cbd5e1;">{html_lib.escape(password or '')}</span>
            </td>
          </tr>
        </table>
      </div>

      <!-- CTA Button -->
      <div style="text-align: center; margin: 26px 0 20px;">
        <a href="{html_lib.escape(login_url, quote=True)}" style="display: inline-block; background: #2563eb; color: #ffffff; padding: 13px 32px; border-radius: 10px; text-decoration: none; font-weight: 700; font-size: 14px; box-shadow: 0 4px 6px -1px rgba(37, 99, 235, 0.3);">
          Log In to Customer Portal &rarr;
        </a>
      </div>

      <!-- Security Notice -->
      <div style="background-color: #fffbeb; border-left: 4px solid #f59e0b; padding: 12px 14px; border-radius: 6px; font-size: 11.5px; color: #92400e; line-height: 1.5; margin-top: 22px;">
        <strong>Security Tip:</strong> Please keep this information confidential and do not share your login credentials. If you need your password updated, please contact your administrator.
      </div>
    </div>

    <!-- Footer -->
    <div style="padding: 18px 24px; background-color: #f8fafc; border-top: 1px solid #e2e8f0; text-align: center; font-size: 11px; color: #64748b;">
      <div>&copy; {html_lib.escape(company_name)} &bull; Customer Service &amp; Client Relations</div>
      {f'<div style="margin-top: 4px;">{html_lib.escape(company_email)}</div>' if company_email else ''}
      {f'<div style="margin-top: 2px;">Phone: {html_lib.escape(company_phone)}</div>' if company_phone else ''}
    </div>
  </div>
</body>
</html>
"""

    host_user = getattr(settings, "EMAIL_HOST_USER", "").strip()
    host_password = getattr(settings, "EMAIL_HOST_PASSWORD", "").strip()
    from_email, reply_to = _resolve_sender(company_email if "@" in str(company_email or "") and "<" not in str(company_email or "") else "", company_name)

    backend_to_use = None
    if host_password and "locmem" not in str(getattr(settings, "EMAIL_BACKEND", "")).lower():
        from django.core.mail.backends.smtp import EmailBackend
        backend_to_use = EmailBackend(
            host=getattr(settings, "EMAIL_HOST", "smtp.gmail.com"),
            port=int(getattr(settings, "EMAIL_PORT", 587)),
            username=host_user,
            password=host_password,
            use_tls=getattr(settings, "EMAIL_USE_TLS", True),
            use_ssl=getattr(settings, "EMAIL_USE_SSL", False),
            timeout=int(getattr(settings, "EMAIL_TIMEOUT", 10)),
        )

    msg = EmailMultiAlternatives(
        subject=subject,
        body=plain_text,
        from_email=from_email,
        to=[clean_email],
        reply_to=reply_to,
        connection=backend_to_use,
    )
    msg.attach_alternative(html_content, "text/html")

    try:
        msg.send(fail_silently=False)
        if party_id_str:
            cache.set(cache_key, True, timeout=60)
        logger.info("Sent customer portal credentials email to %s for party %s", clean_email, party_id_str)
        return {"success": True, "email": clean_email}
    except Exception as exc:
        logger.exception("Failed to send customer portal credentials email to %s: %s", clean_email, exc)
        return {"success": False, "error": str(exc)}


def send_estimate_notification_email(estimate, party, client=None) -> dict:
    """Send an email alert to the customer when a new estimate is created for their account."""
    import html as html_lib
    from apps.core.models import CompanyProfile

    clean_email = (getattr(party, "email", "") or "").strip().lower()
    if not clean_email or "@" not in clean_email:
        return {"success": False, "error": "Invalid email address."}

    client_obj = client or getattr(party, "client", None) or getattr(estimate, "client", None)
    company_name = "Evenmore ERP"
    company_phone = ""
    company_email = getattr(settings, "EMAIL_HOST_USER", "").strip() or getattr(settings, "DEFAULT_FROM_EMAIL", "noreply@evenmore.io")

    if client_obj:
        profile = getattr(client_obj, "company_profile", None)
        if not profile:
            profile = CompanyProfile.objects.filter(client=client_obj).first()
        if profile:
            company_name = profile.trade_name or profile.legal_name or getattr(client_obj, "name", company_name)
            if profile.email:
                company_email = profile.email
            if profile.phone:
                company_phone = profile.phone
        else:
            company_name = getattr(client_obj, "name", company_name)

    customer_name = getattr(party, "name", None) or clean_email.split("@")[0]
    estimate_num = getattr(estimate, "estimate_number", None) or f"EST-{estimate.id}"
    total_amt = float(getattr(estimate, "total", 0) or 0)
    valid_until = str(getattr(estimate, "valid_until", "") or "")

    frontend_url = getattr(settings, "FRONTEND_URL", "http://localhost:5173").rstrip("/")
    portal_url = f"{frontend_url}/customer/estimates"

    subject = f"New Commercial Estimate {estimate_num} Ready for Review — {company_name}"
    valid_until_line = f"Valid Until: {valid_until}\n" if valid_until else ""

    sym = _currency_symbol(client)
    plain_text = (
        f"Dear {customer_name},\n\n"
        f"A new sales estimate ({estimate_num}) has been prepared for your account by {company_name}.\n\n"
        f"--- ESTIMATE SUMMARY ---\n"
        f"Estimate Number: {estimate_num}\n"
        f"Estimated Amount: {sym}{total_amt:,.2f}\n"
        f"{valid_until_line}\n"
        f"You can review line items, download the quotation copy, or accept this estimate online in your Customer Portal:\n"
        f"    {portal_url}\n\n"
        f"Best regards,\n"
        f"{company_name} Sales & Estimations Team\n"
        f"{company_email}\n"
        f"{company_phone}\n"
    )

    html_content = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>{html_lib.escape(subject)}</title>
</head>
<body style="margin: 0; padding: 24px 12px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f1f5f9; color: #1e293b;">
  <div style="max-width: 560px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; border: 1px solid #cbd5e1; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);">
    
    <!-- Header -->
    <div style="background: linear-gradient(135deg, #1e3a8a, #2563eb); padding: 30px 24px; text-align: center; color: #ffffff;">
      <div style="font-size: 11px; text-transform: uppercase; letter-spacing: 1.5px; opacity: 0.85; font-weight: 700; margin-bottom: 6px;">Customer Proposal &amp; Quotation</div>
      <h1 style="margin: 0; font-size: 22px; font-weight: 800;">New Estimate Available</h1>
      <p style="margin: 6px 0 0; font-size: 13px; opacity: 0.9;">Document #{html_lib.escape(estimate_num)} &bull; {html_lib.escape(company_name)}</p>
    </div>

    <!-- Body -->
    <div style="padding: 26px;">
      <p style="font-size: 15px; font-weight: 700; margin-top: 0; color: #0f172a;">Dear {html_lib.escape(customer_name)},</p>
      
      <p style="font-size: 13.5px; color: #334155; line-height: 1.6;">
        Our team has prepared a new commercial estimate <strong>#{html_lib.escape(estimate_num)}</strong> for your project. You can review the complete line items, rates, and specifications directly inside your Customer Portal.
      </p>

      <!-- Estimate Meta Card -->
      <div style="background: #f8fafc; border: 1.5px solid #e2e8f0; border-radius: 12px; padding: 18px 20px; margin: 20px 0;">
        <table style="width: 100%; font-size: 13px; border-collapse: collapse;">
          <tr style="border-bottom: 1px solid #e2e8f0;">
            <td style="padding: 6px 0; color: #64748b; font-weight: 600;">Estimate Number:</td>
            <td style="padding: 6px 0; font-weight: 800; color: #1e293b; text-align: right; font-family: 'SFMono-Regular', Consolas, Menlo, monospace;">{html_lib.escape(estimate_num)}</td>
          </tr>
          <tr style="border-bottom: 1px solid #e2e8f0;">
            <td style="padding: 6px 0; color: #64748b; font-weight: 600;">Estimated Total:</td>
            <td style="padding: 6px 0; font-weight: 800; color: #2563eb; font-size: 16px; text-align: right; font-family: 'SFMono-Regular', Consolas, Menlo, monospace;">{sym}{total_amt:,.2f}</td>
          </tr>
          {f'<tr><td style="padding: 6px 0; color: #64748b; font-weight: 600;">Valid Until:</td><td style="padding: 6px 0; font-weight: 600; color: #475569; text-align: right;">{html_lib.escape(valid_until)}</td></tr>' if valid_until else ''}
        </table>
      </div>

      <!-- CTA -->
      <div style="text-align: center; margin: 26px 0 16px;">
        <a href="{html_lib.escape(portal_url, quote=True)}" style="display: inline-block; background: #2563eb; color: #ffffff; padding: 12px 30px; border-radius: 10px; text-decoration: none; font-weight: 700; font-size: 14px; box-shadow: 0 4px 6px -1px rgba(37, 99, 235, 0.25);">
          View Estimate in Portal &rarr;
        </a>
      </div>
      <p style="text-align: center; font-size: 12px; color: #64748b; margin-top: 6px;">
        Log in with your customer portal credentials to review specifications and approve this estimate.
      </p>
    </div>

    <!-- Footer -->
    <div style="padding: 16px 24px; background-color: #f8fafc; border-top: 1px solid #e2e8f0; text-align: center; font-size: 11px; color: #64748b;">
      <div>&copy; {html_lib.escape(company_name)} &bull; Sales &amp; Estimations</div>
      {f'<div style="margin-top: 4px;">{html_lib.escape(company_email)}</div>' if company_email else ''}
      {f'<div style="margin-top: 2px;">Phone: {html_lib.escape(company_phone)}</div>' if company_phone else ''}
    </div>
  </div>
</body>
</html>
"""

    host_user = getattr(settings, "EMAIL_HOST_USER", "").strip()
    host_password = getattr(settings, "EMAIL_HOST_PASSWORD", "").strip()
    from_email, reply_to = _resolve_sender(company_email if "@" in str(company_email or "") and "<" not in str(company_email or "") else "", company_name)

    backend_to_use = None
    if host_password and "locmem" not in str(getattr(settings, "EMAIL_BACKEND", "")).lower():
        from django.core.mail.backends.smtp import EmailBackend
        backend_to_use = EmailBackend(
            host=getattr(settings, "EMAIL_HOST", "smtp.gmail.com"),
            port=int(getattr(settings, "EMAIL_PORT", 587)),
            username=host_user,
            password=host_password,
            use_tls=getattr(settings, "EMAIL_USE_TLS", True),
            use_ssl=getattr(settings, "EMAIL_USE_SSL", False),
            timeout=int(getattr(settings, "EMAIL_TIMEOUT", 10)),
        )

    msg = EmailMultiAlternatives(
        subject=subject,
        body=plain_text,
        from_email=from_email,
        to=[clean_email],
        reply_to=reply_to,
        connection=backend_to_use,
    )
    msg.attach_alternative(html_content, "text/html")

    try:
        msg.send(fail_silently=False)
        logger.info("Sent estimate notification email for %s to %s", estimate_num, clean_email)
        return {"success": True, "email": clean_email}
    except Exception as exc:
        logger.exception("Failed to send estimate notification email to %s: %s", clean_email, exc)
        return {"success": False, "error": str(exc)}


def send_lead_direct_email(to_addresses, subject, body, lead=None, client=None) -> dict:
    """Send an outbound email to lead recipients via configured SMTP or EmailBackend."""
    import html as html_lib
    from apps.core.models import CompanyProfile

    recipients = []
    if isinstance(to_addresses, str):
        to_addresses = [to_addresses]
    for addr in to_addresses or []:
        cleaned = str(addr or "").strip().lower()
        if cleaned and "@" in cleaned:
            recipients.append(cleaned)

    if not recipients:
        return {"success": False, "error": "No valid recipient email address provided."}

    client_obj = client or (getattr(lead, "client", None) if lead else None)
    company_name = "Evenmore ERP"
    company_email = ""

    if client_obj:
        profile = getattr(client_obj, "company_profile", None)
        if not profile:
            profile = CompanyProfile.objects.filter(client=client_obj).first()
        if profile:
            company_name = profile.trade_name or profile.legal_name or getattr(client_obj, "name", company_name)
            company_email = profile.email or ""
        else:
            company_name = getattr(client_obj, "name", company_name)

    plain_text = f"{body}\n\n—\n{company_name}"
    escaped_body = html_lib.escape(body).replace("\n", "<br/>")

    html_content = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>{html_lib.escape(subject)}</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; margin: 0; padding: 24px; color: #1e293b;">
  <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 12px; border: 1px solid #e2e8f0; padding: 28px; box-shadow: 0 2px 4px rgba(0,0,0,0.04);">
    <div style="border-bottom: 2px solid #2563eb; padding-bottom: 16px; margin-bottom: 20px;">
      <h2 style="margin: 0; font-size: 18px; color: #1e293b;">{html_lib.escape(company_name)}</h2>
    </div>
    <div style="font-size: 14px; line-height: 1.6; color: #334155;">
      {escaped_body}
    </div>
    <div style="margin-top: 32px; padding-top: 16px; border-top: 1px solid #e2e8f0; font-size: 12px; color: #94a3b8;">
      This email was sent regarding your enquiry with {html_lib.escape(company_name)}.
    </div>
  </div>
</body>
</html>
"""

    host_user = getattr(settings, "EMAIL_HOST_USER", "").strip()
    host_password = getattr(settings, "EMAIL_HOST_PASSWORD", "").strip()
    from_email, reply_to = _resolve_sender(company_email, company_name)

    backend_to_use = None
    if host_password and "locmem" not in str(getattr(settings, "EMAIL_BACKEND", "")).lower():
        from django.core.mail.backends.smtp import EmailBackend
        backend_to_use = EmailBackend(
            host=getattr(settings, "EMAIL_HOST", "smtp.gmail.com"),
            port=int(getattr(settings, "EMAIL_PORT", 587)),
            username=host_user,
            password=host_password,
            use_tls=getattr(settings, "EMAIL_USE_TLS", True),
            use_ssl=getattr(settings, "EMAIL_USE_SSL", False),
            timeout=int(getattr(settings, "EMAIL_TIMEOUT", 10)),
        )

    msg = EmailMultiAlternatives(
        subject=subject,
        body=plain_text,
        from_email=from_email,
        to=recipients,
        reply_to=reply_to,
        connection=backend_to_use,
    )
    msg.attach_alternative(html_content, "text/html")

    try:
        msg.send(fail_silently=False)
        logger.info("Sent direct lead email to %s: %s", recipients, subject)
        return {"success": True, "recipients": recipients}
    except Exception as exc:
        logger.exception("Failed to send direct lead email to %s: %s", recipients, exc)
        return {"success": False, "error": str(exc)}






def send_contract_email(contract, recipient_email, client=None, request=None, message="") -> dict:
    """Email a contract summary (value, dates, terms) to the customer.

    Returns ``{"success": True, "email": ...}`` only when the configured
    backend accepted the message; ``{"success": False, "error": ...}``
    otherwise, so the caller never records a dispatch that did not happen.
    """
    import html as html_lib
    from apps.core.models import CompanyProfile

    clean_email = (recipient_email or "").strip().lower()
    if not clean_email or "@" not in clean_email:
        return {"success": False, "error": "Invalid email address."}

    client_obj = client or getattr(contract, "client", None)
    company_name = "Evenmore ERP"
    company_email = ""
    company_phone = ""
    if client_obj:
        profile = getattr(client_obj, "company_profile", None)
        if not profile:
            profile = CompanyProfile.objects.filter(client=client_obj).first()
        if profile:
            company_name = profile.trade_name or profile.legal_name or getattr(client_obj, "name", company_name)
            company_email = profile.email or ""
            company_phone = profile.phone or ""
        else:
            company_name = getattr(client_obj, "name", company_name)

    party = contract.party if getattr(contract, "party_id", None) else None
    customer_name = (
        getattr(contract, "customer_name", None)
        or getattr(party, "name", None)
        or clean_email.split("@")[0]
    )
    contract_num = getattr(contract, "contract_number", None) or f"CON-{contract.id}"
    title = getattr(contract, "title", None) or "Contract"
    contract_type = getattr(contract, "contract_type", None) or ""
    value = getattr(contract, "value", None)
    sym = _currency_symbol(client)
    value_line = f"{sym}{float(value):,.2f}" if value is not None else "—"
    start = str(getattr(contract, "start_date", "") or "")
    end = str(getattr(contract, "end_date", "") or "")
    terms = (getattr(contract, "terms", None) or "").strip()
    note = (message or "").strip()

    frontend_url = getattr(settings, "FRONTEND_URL", "http://localhost:5173").rstrip("/")
    review_url = f"{frontend_url}/crm/contracts/{contract.id}"

    subject = f"Contract {contract_num}: {title} — {company_name}"

    plain_lines = [
        f"Dear {customer_name},",
        "",
        f"Please find below the details of contract {contract_num} from {company_name}.",
        "",
    ]
    if note:
        plain_lines += [note, ""]
    plain_lines += [
        "--- CONTRACT SUMMARY ---",
        f"Contract Number: {contract_num}",
        f"Title: {title}",
    ]
    if contract_type:
        plain_lines.append(f"Type: {contract_type}")
    plain_lines += [
        f"Value: {value_line}",
        f"Start Date: {start or '—'}",
        f"End Date: {end or '—'}",
        "",
    ]
    if terms:
        plain_lines += ["--- TERMS ---", terms, ""]
    plain_lines += [
        f"Review the contract: {review_url}",
        "",
        "Best regards,",
        company_name,
    ]
    if company_email:
        plain_lines.append(company_email)
    if company_phone:
        plain_lines.append(company_phone)
    plain_text = "\n".join(plain_lines) + "\n"

    def _row(label, val):
        return (
            '<tr style="border-bottom: 1px solid #e2e8f0;">'
            f'<td style="padding: 6px 0; color: #64748b; font-weight: 600;">{html_lib.escape(label)}</td>'
            f'<td style="padding: 6px 0; font-weight: 700; color: #1e293b; text-align: right;">{html_lib.escape(str(val))}</td>'
            "</tr>"
        )

    rows = [_row("Contract Number:", contract_num), _row("Title:", title)]
    if contract_type:
        rows.append(_row("Type:", contract_type))
    rows += [_row("Value:", value_line), _row("Start Date:", start or "—"), _row("End Date:", end or "—")]
    note_html = (
        f'<p style="font-size: 13.5px; color: #334155; line-height: 1.6;">{html_lib.escape(note).replace(chr(10), "<br/>")}</p>'
        if note else ""
    )
    terms_html = (
        '<div style="margin-top: 18px;"><div style="font-size: 12px; font-weight: 700; color: #64748b; '
        'text-transform: uppercase; letter-spacing: 1px;">Terms</div>'
        f'<div style="font-size: 13px; color: #334155; line-height: 1.6; margin-top: 6px;">{html_lib.escape(terms).replace(chr(10), "<br/>")}</div></div>'
        if terms else ""
    )

    html_content = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>{html_lib.escape(subject)}</title>
</head>
<body style="margin: 0; padding: 24px 12px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f1f5f9; color: #1e293b;">
  <div style="max-width: 560px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; border: 1px solid #cbd5e1; overflow: hidden;">
    <div style="background: linear-gradient(135deg, #1e3a8a, #2563eb); padding: 28px 24px; text-align: center; color: #ffffff;">
      <div style="font-size: 11px; text-transform: uppercase; letter-spacing: 1.5px; opacity: 0.85; font-weight: 700; margin-bottom: 6px;">Contract</div>
      <h1 style="margin: 0; font-size: 22px; font-weight: 800;">{html_lib.escape(title)}</h1>
      <p style="margin: 6px 0 0; font-size: 13px; opacity: 0.9;">#{html_lib.escape(contract_num)} &bull; {html_lib.escape(company_name)}</p>
    </div>
    <div style="padding: 26px;">
      <p style="font-size: 15px; font-weight: 700; margin-top: 0; color: #0f172a;">Dear {html_lib.escape(customer_name)},</p>
      <p style="font-size: 13.5px; color: #334155; line-height: 1.6;">Please find below the details of contract <strong>#{html_lib.escape(contract_num)}</strong>.</p>
      {note_html}
      <div style="background: #f8fafc; border: 1.5px solid #e2e8f0; border-radius: 12px; padding: 18px 20px; margin: 20px 0;">
        <table style="width: 100%; font-size: 13px; border-collapse: collapse;">{''.join(rows)}</table>
        {terms_html}
      </div>
      <div style="text-align: center; margin: 24px 0 8px;">
        <a href="{html_lib.escape(review_url, quote=True)}" style="display: inline-block; background: #2563eb; color: #ffffff; padding: 12px 30px; border-radius: 10px; text-decoration: none; font-weight: 700; font-size: 14px;">Review Contract &rarr;</a>
      </div>
    </div>
    <div style="padding: 16px 24px; background-color: #f8fafc; border-top: 1px solid #e2e8f0; text-align: center; font-size: 11px; color: #64748b;">
      <div>&copy; {html_lib.escape(company_name)}</div>
      {f'<div style="margin-top: 4px;">{html_lib.escape(company_email)}</div>' if company_email else ''}
      {f'<div style="margin-top: 2px;">Phone: {html_lib.escape(company_phone)}</div>' if company_phone else ''}
    </div>
  </div>
</body>
</html>
"""

    host_user = getattr(settings, "EMAIL_HOST_USER", "").strip()
    host_password = getattr(settings, "EMAIL_HOST_PASSWORD", "").strip()
    from_email, reply_to = _resolve_sender(company_email, company_name)

    backend_to_use = None
    if host_password and "locmem" not in str(getattr(settings, "EMAIL_BACKEND", "")).lower():
        from django.core.mail.backends.smtp import EmailBackend
        backend_to_use = EmailBackend(
            host=getattr(settings, "EMAIL_HOST", "smtp.gmail.com"),
            port=int(getattr(settings, "EMAIL_PORT", 587)),
            username=host_user,
            password=host_password,
            use_tls=getattr(settings, "EMAIL_USE_TLS", True),
            use_ssl=getattr(settings, "EMAIL_USE_SSL", False),
            timeout=int(getattr(settings, "EMAIL_TIMEOUT", 10)),
        )

    msg = EmailMultiAlternatives(
        subject=subject,
        body=plain_text,
        from_email=from_email,
        to=[clean_email],
        reply_to=reply_to,
        connection=backend_to_use,
    )
    msg.attach_alternative(html_content, "text/html")

    try:
        sent = msg.send(fail_silently=False)
    except Exception as exc:
        logger.exception("Failed to send contract %s to %s: %s", contract_num, clean_email, exc)
        return {"success": False, "error": str(exc)}
    if not sent:
        return {"success": False, "error": "The mail server did not accept the message."}
    logger.info("Sent contract %s to %s", contract_num, clean_email)
    return {"success": True, "email": clean_email}


def _send_email_message(*, subject: str, plain_text: str, html_content: str, to: list[str], reply_to: list[str] | None = None, from_name: str = "Evenmore ERP"):
    """Shared SMTP/console email sender mirroring other core email helpers."""
    host_user = getattr(settings, "EMAIL_HOST_USER", "").strip()
    host_password = getattr(settings, "EMAIL_HOST_PASSWORD", "").strip()
    from_email = getattr(settings, "DEFAULT_FROM_EMAIL", None) or (
        f"{from_name} <{host_user}>" if host_user else f"{from_name} <noreply@evenmore.io>"
    )

    backend_to_use = None
    if host_password and "locmem" not in str(getattr(settings, "EMAIL_BACKEND", "")).lower():
        from django.core.mail.backends.smtp import EmailBackend
        backend_to_use = EmailBackend(
            host=getattr(settings, "EMAIL_HOST", "smtp.gmail.com"),
            port=int(getattr(settings, "EMAIL_PORT", 587)),
            username=host_user,
            password=host_password,
            use_tls=getattr(settings, "EMAIL_USE_TLS", True),
            use_ssl=getattr(settings, "EMAIL_USE_SSL", False),
            timeout=int(getattr(settings, "EMAIL_TIMEOUT", 10)),
        )

    msg = EmailMultiAlternatives(
        subject=subject,
        body=plain_text,
        from_email=from_email,
        to=to,
        reply_to=reply_to or None,
        connection=backend_to_use,
    )
    msg.attach_alternative(html_content, "text/html")
    msg.send(fail_silently=False)


def send_support_ticket_email(ticket, helpdesk_cfg: dict, event: str = "created", company_name: str = "") -> dict:
    """Notify configured helpdesk email and/or requester using tenant helpdesk settings."""
    desk_title = (helpdesk_cfg.get("title") or "Help & Support").strip()
    desk_email = (helpdesk_cfg.get("email") or "").strip()
    desk_phone = (helpdesk_cfg.get("phone") or "").strip()
    desk_hours = (helpdesk_cfg.get("hours") or "").strip()
    desk_sla = (helpdesk_cfg.get("slaNote") or "").strip()
    brand_name = (company_name or desk_title or "Support Desk").strip()

    ticket_number = f"SPT-{str(ticket.id)[:8].upper()}"
    requester_name = (getattr(ticket.raised_by, "name", "") or "Team Member").strip()
    requester_email = (getattr(ticket.raised_by, "email", "") or "").strip()
    subject_text = (ticket.subject or "Support Request").strip()
    message_text = (ticket.message or "").strip()
    status_text = (ticket.status or "Open").strip()
    resolution_text = (ticket.resolution or "").strip()
    page_url = (ticket.page_url or "").strip()

    footer_parts = [p for p in [desk_title, desk_email, desk_phone, desk_hours, desk_sla] if p]
    footer_line = " | ".join(footer_parts)

    results = {"sent": []}
    if event == "created":
        # 1. Notify the configured helpdesk email desk
        if desk_email and "@" in desk_email:
            mail_subject = f"[{ticket_number}] New Support Ticket: {subject_text}"
            plain = (
                f"A new support ticket has been logged.\n\n"
                f"Ticket: #{ticket_number}\n"
                f"Status: {status_text}\n"
                f"Requester: {requester_name} ({requester_email or 'No email'})\n"
                f"Subject: {subject_text}\n"
                f"Message:\n{message_text}\n"
                + (f"\nPage URL: {page_url}\n" if page_url else "")
                + (f"\n---\n{footer_line}\n" if footer_line else "")
            )
            html_body = f"""
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden;">
              <div style="background: #1e293b; color: #fff; padding: 16px 20px;">
                <h2 style="margin: 0; font-size: 16px;">{html_lib.escape(desk_title)} &mdash; New Ticket #{html_lib.escape(ticket_number)}</h2>
              </div>
              <div style="padding: 20px; font-size: 13px; color: #334155;">
                <p><strong>Requester:</strong> {html_lib.escape(requester_name)} ({html_lib.escape(requester_email or 'N/A')})</p>
                <p><strong>Subject:</strong> {html_lib.escape(subject_text)}</p>
                <p><strong>Message:</strong></p>
                <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 12px; white-space: pre-wrap;">{html_lib.escape(message_text)}</div>
                {f'<p style="margin-top: 12px;"><strong>Page URL:</strong> <a href="{html_lib.escape(page_url, quote=True)}">{html_lib.escape(page_url)}</a></p>' if page_url else ''}
              </div>
              <div style="padding: 12px 20px; background: #f8fafc; border-top: 1px solid #e2e8f0; font-size: 11px; color: #64748b;">
                {html_lib.escape(footer_line)}
              </div>
            </div>
            """
            try:
                _send_email_message(
                    subject=mail_subject,
                    plain_text=plain,
                    html_content=html_body,
                    to=[desk_email],
                    reply_to=[requester_email] if requester_email and "@" in requester_email else None,
                    from_name=brand_name,
                )
                results["sent"].append(desk_email)
            except Exception as exc:
                logger.warning("Failed to email support desk %s for ticket %s: %s", desk_email, ticket_number, exc)

        # 2. Send acknowledgement to requester with configured desk contact details
        if requester_email and "@" in requester_email and requester_email.lower() != desk_email.lower():
            ack_subject = f"[{ticket_number}] We received your request: {subject_text}"
            ack_plain = (
                f"Hi {requester_name},\n\n"
                f"Your support ticket #{ticket_number} has been logged with {desk_title}.\n\n"
                f"Subject: {subject_text}\n"
                f"Status: {status_text}\n\n"
                + (f"Support Contacts:\n{footer_line}\n" if footer_line else "")
            )
            ack_html = f"""
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden;">
              <div style="background: #2563eb; color: #fff; padding: 16px 20px;">
                <h2 style="margin: 0; font-size: 16px;">{html_lib.escape(desk_title)} &mdash; Ticket #{html_lib.escape(ticket_number)}</h2>
              </div>
              <div style="padding: 20px; font-size: 13px; color: #334155;">
                <p>Hi {html_lib.escape(requester_name)},</p>
                <p>We have received your support ticket <strong>#{html_lib.escape(ticket_number)}</strong>.</p>
                <p><strong>Subject:</strong> {html_lib.escape(subject_text)}</p>
                <p><strong>Status:</strong> {html_lib.escape(status_text)}</p>
              </div>
              <div style="padding: 12px 20px; background: #f8fafc; border-top: 1px solid #e2e8f0; font-size: 11px; color: #64748b;">
                {html_lib.escape(footer_line)}
              </div>
            </div>
            """
            try:
                _send_email_message(
                    subject=ack_subject,
                    plain_text=ack_plain,
                    html_content=ack_html,
                    to=[requester_email],
                    reply_to=[desk_email] if desk_email and "@" in desk_email else None,
                    from_name=brand_name,
                )
                results["sent"].append(requester_email)
            except Exception as exc:
                logger.warning("Failed to email requester %s for ticket %s: %s", requester_email, ticket_number, exc)
    else:
        # Ticket updated / resolved: notify requester
        if requester_email and "@" in requester_email:
            upd_subject = f"[{ticket_number}] Ticket Update ({status_text}): {subject_text}"
            upd_plain = (
                f"Hi {requester_name},\n\n"
                f"Your support ticket #{ticket_number} has been updated.\n\n"
                f"Status: {status_text}\n"
                + (f"Resolution Notes:\n{resolution_text}\n\n" if resolution_text else "")
                + (f"Support Contacts:\n{footer_line}\n" if footer_line else "")
            )
            upd_html = f"""
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden;">
              <div style="background: #1e293b; color: #fff; padding: 16px 20px;">
                <h2 style="margin: 0; font-size: 16px;">{html_lib.escape(desk_title)} &mdash; Ticket #{html_lib.escape(ticket_number)}</h2>
              </div>
              <div style="padding: 20px; font-size: 13px; color: #334155;">
                <p>Hi {html_lib.escape(requester_name)},</p>
                <p>Your support ticket <strong>#{html_lib.escape(ticket_number)}</strong> status is now <strong>{html_lib.escape(status_text)}</strong>.</p>
                {f'<div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 6px; padding: 12px; margin-top: 10px; white-space: pre-wrap;"><strong>Resolution:</strong><br/>{html_lib.escape(resolution_text)}</div>' if resolution_text else ''}
              </div>
              <div style="padding: 12px 20px; background: #f8fafc; border-top: 1px solid #e2e8f0; font-size: 11px; color: #64748b;">
                {html_lib.escape(footer_line)}
              </div>
            </div>
            """
            try:
                _send_email_message(
                    subject=upd_subject,
                    plain_text=upd_plain,
                    html_content=upd_html,
                    to=[requester_email],
                    reply_to=[desk_email] if desk_email and "@" in desk_email else None,
                    from_name=brand_name,
                )
                results["sent"].append(requester_email)
            except Exception as exc:
                logger.warning("Failed to email ticket update to %s for ticket %s: %s", requester_email, ticket_number, exc)

    return results
