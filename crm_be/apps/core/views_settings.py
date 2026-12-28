"""
Company profile, backup / restore and data reset (api.md §3.4).

These replace ``exportDatabaseSnapshot()``, ``importDatabaseSnapshot()`` and
``resetDemoData()``, which today serialise the whole of ``localStorage``.
"""
from django.conf import settings as django_settings
from django.db import transaction
from rest_framework import serializers, status
from rest_framework.response import Response
from rest_framework.views import APIView

from .exceptions import NotFound, PermissionDenied, ValidationFailed
from .files import public_url
from .models import CompanyProfile, File
from .permissions import HasModulePermission
from .serializers import BaseModelSerializer, TenantPrimaryKeyRelatedField
from .gst import CODE_TO_STATE, PAN_RE, normalize_state, profile_issues
from .validators import (
    validate_address_dict,
    validate_email_format,
    validate_gstin_format,
    validate_phone_number,
)


class CompanyProfileSerializer(BaseModelSerializer):
    logo = serializers.SerializerMethodField()
    signature = serializers.SerializerMethodField()
    logoFileId = TenantPrimaryKeyRelatedField(
        source="logo_file",
        model="core.File",
        required=False,
        allow_null=True,
        write_only=True,
    )
    signatureFileId = TenantPrimaryKeyRelatedField(
        source="signature_file",
        model="core.File",
        required=False,
        allow_null=True,
        write_only=True,
    )

    #: QA 2026-11-26 P0-5 -- what is missing for tax documents, so the UI can
    #: warn instead of silently mis-taxing every invoice.
    isComplete = serializers.SerializerMethodField()
    missingFields = serializers.SerializerMethodField()

    class Meta:
        model = CompanyProfile
        fields = [
            "legal_name", "trade_name", "gstin", "pan", "cin", "address", "state",
            "state_code", "currency", "phone", "email", "website", "logo", "signature",
            "logoFileId", "signatureFileId", "updated_at",
            "isComplete", "missingFields",
        ]
        read_only_fields = ["state_code"]
        # A blank state is a valid save (the model default; `validate` still
        # demands one alongside a GSTIN and the banner flags it). Without this
        # DRF refused "" before `validate_state` ran, so a profile with no
        # GSTIN yet could not be saved from Settings at all.
        extra_kwargs = {"state": {"allow_blank": True, "required": False}}

    def get_isComplete(self, profile):
        return not profile_issues(profile)

    def get_missingFields(self, profile):
        return profile_issues(profile)

    def validate_gstin(self, value):
        try:
            return validate_gstin_format(value, "gstin")
        except serializers.ValidationError as exc:
            # The shared validator keys its message by field; unwrap it so the
            # error lands on `gstin`, not `gstin.gstin`.
            detail = exc.detail.get("gstin") if isinstance(exc.detail, dict) else exc.detail
            raise serializers.ValidationError(detail) from exc

    def validate_pan(self, value):
        clean = str(value or "").strip().upper()
        if not clean:
            return None
        if not PAN_RE.match(clean):
            raise serializers.ValidationError("Enter a valid 10-character PAN (e.g. AABCU9603R).")
        return clean

    def validate_state(self, value):
        name, code = normalize_state(value)
        if name and not code:
            raise serializers.ValidationError(f"'{value}' is not an Indian state or union territory.")
        return name or ""

    def validate(self, attrs):
        attrs = super().validate(attrs)
        current = self.instance

        def final(field):
            if field in attrs:
                return attrs[field]
            return getattr(current, field, None) if current is not None else None

        gstin = (final("gstin") or "").strip().upper()
        pan = (final("pan") or "").strip().upper()
        state_name, state_code = normalize_state(final("state"))
        errors = {}
        if gstin:
            if not state_name:
                errors["state"] = ["State is required when a GSTIN is set."]
            elif gstin[:2] != state_code:
                errors["gstin"] = [
                    f"This GSTIN is registered in state code {gstin[:2]}"
                    f"{' (' + CODE_TO_STATE[gstin[:2]] + ')' if gstin[:2] in CODE_TO_STATE else ''}"
                    f", not {state_name} ({state_code})."
                ]
            if pan and gstin[2:12] != pan:
                errors["pan"] = [f"PAN {pan} does not match the PAN inside the GSTIN ({gstin[2:12]})."]
        if errors:
            raise serializers.ValidationError(errors)
        if "state" in attrs:
            attrs["state_code"] = state_code
        if gstin and not pan and "pan" not in attrs and not getattr(current, "pan", None):
            attrs["pan"] = gstin[2:12]
        return attrs

    def get_logo(self, profile):
        return public_url(profile.logo_file, self.context.get("request"))

    def get_signature(self, profile):
        return public_url(profile.signature_file, self.context.get("request"))

    def validate_phone(self, value):
        return validate_phone_number(value, "phone")

    def validate_email(self, value):
        return validate_email_format(value, "email")

    def validate_address(self, value):
        return validate_address_dict(value, "address")


class CompanyProfileView(APIView):
    """``GET/PUT /settings/company-profile/``.

    ``state`` here is what decides CGST+SGST vs IGST on every document
    (api.md §5.7), so it is the one field worth getting right on day one.
    """

    permission_classes = [HasModulePermission]
    permission_map = {"read": [], "write": ["manage_company_profile"]}
    #: The portal header shows the company name and logo.
    customer_portal = frozenset({"get"})

    def _profile(self, request):
        profile, _ = CompanyProfile.objects.get_or_create(
            client_id=request.client_id,
            defaults={
                "legal_name": request.user.client.name,
                "state": "",
                "currency": (request.user.client.currency or "INR").upper(),
            },
        )
        return profile

    def get(self, request):
        profile = self._profile(request)
        return Response(
            CompanyProfileSerializer(profile, context={"request": request}).data
        )

    def put(self, request):
        profile = self._profile(request)
        serializer = CompanyProfileSerializer(
            profile, data=request.data, partial=True, context={"request": request}
        )
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)

    patch = put


class BackupView(APIView):
    """``POST /settings/backup/`` -- replaces ``exportDatabaseSnapshot()``."""

    permission_classes = [HasModulePermission]
    required_feature = "audit_logs"
    required_permissions = ["system_backup"]

    def post(self, request):
        from .snapshot import export_snapshot

        payload = export_snapshot(request.client_id)
        return Response(payload)


class RestoreView(APIView):
    """``POST /settings/restore/`` -- replaces ``importDatabaseSnapshot()``."""

    permission_classes = [HasModulePermission]
    required_feature = "audit_logs"
    required_permissions = ["system_backup"]

    def post(self, request):
        from .snapshot import import_snapshot

        snapshot = request.data.get("snapshot") or request.data
        if not isinstance(snapshot, dict) or "tables" not in snapshot:
            raise ValidationFailed(
                "That does not look like a snapshot.",
                field_errors={"snapshot": ["Expected an object with a 'tables' key."]},
            )
        result = import_snapshot(request.client_id, snapshot, user=request.user)
        return Response(result)


class ResetDemoDataView(APIView):
    """``POST /settings/reset-demo-data/`` -- local development only (api.md §3.4).

    Erases the tenant's business data and leaves an empty workspace: users,
    roles, permissions, company profile, settings and stage catalogues stay.
    Nothing is re-seeded.

    QA 2026-11-26 (P0): this was reachable on a client server. It now answers
    404 -- as if the route did not exist -- unless the server runs with
    DEBUG on, DJANGO_ENV=development *and* ALLOW_DEMO_RESET=True, and even
    then only for an administrator.
    """

    permission_classes = [HasModulePermission]
    required_permissions = ["system_backup"]

    @staticmethod
    def enabled():
        return bool(
            django_settings.DEBUG
            and getattr(django_settings, "DJANGO_ENV", "production") == "development"
            and getattr(django_settings, "ALLOW_DEMO_RESET", False)
        )

    def initial(self, request, *args, **kwargs):
        # Before authentication and permissions, so a production server
        # does not even confirm the route exists.
        if not self.enabled():
            raise NotFound("Not available.")
        super().initial(request, *args, **kwargs)

    def post(self, request):
        user = request.user
        is_admin = getattr(user, "is_superuser", False) or (
            getattr(user, "role", None) is not None and user.role.code == "AD"
        )
        if not is_admin:
            raise PermissionDenied(
                "Only an administrator can reset workspace data.", code="ADMIN_ONLY"
            )

        from apps.accounts.models import Client
        client = Client.objects.filter(pk=request.client_id).first() or user.client
        from .tenant_setup import bootstrap_configuration, clear_business_data

        deleted = clear_business_data(client)
        with transaction.atomic():
            bootstrap_configuration(client)
        return Response(
            {"message": "All business data has been erased.", "deleted": sum(deleted.values())}
        )
