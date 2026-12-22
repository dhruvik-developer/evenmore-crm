"""Serializers for parties, items, categories, units, locations and BOM (api.md §4)."""
from decimal import Decimal
import re
import uuid
from django.db import models, transaction

from rest_framework import serializers

from apps.core.models import File
from apps.core.files import public_url
from apps.core.serializers import (
    BaseModelSerializer,
    BaseSerializer,
    MoneyField,
    QuantityField,
    TenantPrimaryKeyRelatedField,
)
from apps.core.validators import (
    validate_address_dict,
    validate_email_format,
    validate_phone_number,
)

from .party_validators import validate_party_gstin, validate_party_phone
from .models import (
    ITEM_TIERS,
    tier_for_kind,
    BomRevision,
    CategoryCustomField,
    CategoryPart,
    Item,
    ItemCategory,
    ItemPart,
    ItemSerial,
    ItemType,
    Location,
    MaterialGrade,
    Party,
    PartyAddress,
    PartyContact,
    Unit,
)


def ensure_mapping(data):
    """Reject a non-object request body with a 400 instead of crashing.

    Several ``to_internal_value`` overrides copy ``data`` into a dict before
    DRF gets to check its type; a JSON string/number/list body then raised a
    TypeError/ValueError and surfaced as a 500 (QA 2026-11-26).
    """
    from collections.abc import Mapping

    from rest_framework.settings import api_settings

    if not isinstance(data, Mapping):
        raise serializers.ValidationError(
            {api_settings.NON_FIELD_ERRORS_KEY: [
                f"Invalid data. Expected a JSON object, but got {type(data).__name__}."
            ]},
            code="invalid",
        )
    return data


def validate_master_name(value, label="name"):
    """Master names are labels people pick from lists: required, and must
    contain at least one letter -- ``12345`` or ``---`` is not a name."""
    cleaned = (value or "").strip() if isinstance(value, str) else str(value or "").strip()
    if not cleaned:
        raise serializers.ValidationError(f"{label.capitalize()} is required.")
    if not any(ch.isalpha() for ch in cleaned):
        raise serializers.ValidationError(f"{label.capitalize()} must contain at least one letter.")
    return cleaned


def normalize_category_name(name):
    """Trimmed, with runs of whitespace collapsed to one space (BUG-097)."""
    return " ".join(str(name or "").split())


def slug_code(name, fallback):
    """A short, stable code derived from a name -- ``Mild Steel`` -> ``MILD-STEEL``.

    Category and location codes are labels the user reads, not numbers from the
    §1.7 series, so a missing one is filled in here rather than allocated.
    """
    cleaned = re.sub(r"[^A-Za-z0-9]+", "-", (name or "").strip()).strip("-").upper()
    return cleaned[:24] or fallback


# ---------------------------------------------------------------------------
# Item Types (Phase 2)
# ---------------------------------------------------------------------------
class ItemTypeSerializer(BaseModelSerializer):
    categoryCount = serializers.SerializerMethodField()
    itemCount = serializers.SerializerMethodField()

    class Meta:
        model = ItemType
        fields = [
            "id", "code", "name", "description", "shape_profile",
            "dimension_schema", "is_active", "categoryCount", "itemCount",
            "created_at", "updated_at",
        ]
        extra_kwargs = {
            "code": {"required": False, "allow_blank": True},
            "is_active": {"required": False},
        }

    def validate_name(self, value):
        value = validate_master_name(value)
        client_id = self.context.get("client_id")
        existing = ItemType.objects.filter(
            client_id=client_id, name__iexact=value.strip(), deleted_at__isnull=True
        )
        if self.instance is not None:
            existing = existing.exclude(pk=self.instance.pk)
        if existing.exists():
            raise serializers.ValidationError("An item type with this name already exists.")
        return value.strip()

    def validate(self, attrs):
        attrs = super().validate(attrs)
        if not attrs.get("code") and not self.instance:
            base_code = slug_code(attrs.get("name"), "TYPE")
            client_id = self.context.get("client_id")
            code = base_code
            counter = 1
            while ItemType.objects.filter(
                client_id=client_id, code=code, deleted_at__isnull=True
            ).exists():
                code = f"{base_code[:20]}-{counter}"
                counter += 1
            attrs["code"] = code
        return attrs

    def get_categoryCount(self, obj):
        return obj.categories.filter(deleted_at__isnull=True).count()

    def get_itemCount(self, obj):
        return obj.items.filter(deleted_at__isnull=True).count()


# ---------------------------------------------------------------------------
# Material Grades (Phase 2)
# ---------------------------------------------------------------------------
class MaterialGradeSerializer(BaseModelSerializer):
    materialCategory = serializers.CharField(source="material_category.name", read_only=True)
    materialCategoryId = TenantPrimaryKeyRelatedField(
        source="material_category", queryset=ItemCategory.objects.all(), required=False, allow_null=True
    )

    class Meta:
        model = MaterialGrade
        fields = [
            "id", "code", "name", "materialCategory", "materialCategoryId",
            "family", "density", "is_active", "created_at", "updated_at",
        ]
        extra_kwargs = {
            "code": {"required": False, "allow_blank": True},
            "is_active": {"required": False},
        }

    def validate_name(self, value):
        value = validate_master_name(value)
        client_id = self.context.get("client_id")
        existing = MaterialGrade.objects.filter(
            client_id=client_id, name__iexact=value.strip(), deleted_at__isnull=True
        )
        if self.instance is not None:
            existing = existing.exclude(pk=self.instance.pk)
        if existing.exists():
            raise serializers.ValidationError("A material grade with this name already exists.")
        return value.strip()

    def validate(self, attrs):
        attrs = super().validate(attrs)
        if not attrs.get("code") and not self.instance:
            base_code = slug_code(attrs.get("name"), "GRADE")
            client_id = self.context.get("client_id")
            code = base_code
            counter = 1
            while MaterialGrade.objects.filter(
                client_id=client_id, code=code, deleted_at__isnull=True
            ).exists():
                code = f"{base_code[:20]}-{counter}"
                counter += 1
            attrs["code"] = code
        return attrs


# ---------------------------------------------------------------------------
# Parties (api.md §4.1)
# ---------------------------------------------------------------------------
class PartyContactSerializer(BaseModelSerializer):
    id = serializers.CharField(required=False, allow_blank=True, allow_null=True)
    name = serializers.CharField(required=False, allow_blank=True, default="")

    class Meta:
        model = PartyContact
        fields = [
            "id",
            "name",
            "role",
            "phone",
            "email",
            "date_of_birth",
            "anniversary_date",
            "greeting_opt_out",
            "is_primary",
        ]

    def _phones_on_file(self):
        """Phone numbers already saved for this contact (or, when nested under a
        party edit, for any contact of that party)."""
        instance = self.instance if self.root is self else None
        if isinstance(instance, PartyContact):
            return {(instance.phone or "").strip()}
        party = getattr(self.root, "instance", None)
        if self.root is not self and isinstance(party, Party) and party.pk:
            return {
                (p or "").strip()
                for p in PartyContact.objects.filter(party=party).values_list("phone", flat=True)
            }
        return set()

    def validate_phone(self, value):
        # BUG-086: a newly added or modified POC phone gets the strict
        # Indian-number rule (even on an existing party); numbers already on
        # file are not re-litigated on every edit.
        if (value or "").strip() and (value or "").strip() in self._phones_on_file():
            return value.strip() if isinstance(value, str) else value
        return validate_party_phone(value, "phone")

    def validate_email(self, value):
        return validate_email_format(value, "email")


class PartyAddressSerializer(BaseModelSerializer):
    """A saved party address (Sales upgrade §5). Mirror rows are read-only."""

    isRegistered = serializers.BooleanField(source="is_registered", read_only=True)
    partyId = serializers.UUIDField(source="party_id", read_only=True)
    address = serializers.SerializerMethodField()

    class Meta:
        model = PartyAddress
        fields = [
            "id", "partyId", "label", "source", "isRegistered",
            "contact_person", "company_name", "line1", "line2", "city", "state",
            "pincode", "country", "mobile", "gstin",
            "is_primary", "is_frequent", "use_count", "last_used_at",
            "address", "created_at", "updated_at",
        ]
        read_only_fields = [
            "id", "partyId", "source", "isRegistered", "is_primary", "use_count",
            "last_used_at", "address", "created_at", "updated_at",
        ]

    def get_address(self, row):
        from .addresses import address_dict

        return address_dict(row)

    def validate_pincode(self, value):
        validate_address_dict({"pincode": value}, "pincode")
        return (value or "").strip() or None

    def validate_mobile(self, value):
        return validate_phone_number(value, "mobile")

    def validate_gstin(self, value):
        value = (value or "").strip().upper()
        return validate_party_gstin(value, "gstin") if value else None

    def validate(self, attrs):
        attrs = super().validate(attrs)
        instance = self.instance
        merged = {
            f: attrs.get(f, getattr(instance, f, None) if instance else None)
            for f in ("line1", "city", "state", "pincode")
        }
        if not any((merged[f] or "").strip() for f in merged):
            raise serializers.ValidationError(
                {"line1": ["Enter at least the address line, city, state or PIN code."]}
            )
        return attrs


class PartyOwnerField(TenantPrimaryKeyRelatedField):
    """``ownerId`` that tolerates re-sending the party's current owner.

    The edit form sends every field back, ``ownerId`` included. Looked up
    normally, an owner who has since been deactivated or soft-deleted would
    fail as "does not exist" and block saving an unrelated change (name,
    phone ...). An unchanged owner is therefore kept as-is; picking a
    *different* owner still goes through the normal tenant-scoped lookup.
    """

    def to_internal_value(self, data):
        instance = getattr(self.root, "instance", None)
        current_id = getattr(instance, "owner_id", None)
        if current_id is not None and str(data) == str(current_id):
            return instance.owner
        return super().to_internal_value(data)


class PartySerializer(BaseModelSerializer):
    """The exact shape api.md §4.1 documents.

    ``balance`` is read-only: it is derived from the ledger and never written
    directly (db.md §4.1).
    """

    contacts = PartyContactSerializer(many=True, required=False)
    balance = serializers.DecimalField(
        max_digits=18, decimal_places=2, required=False, allow_null=True
    )
    availableCredit = serializers.SerializerMethodField()
    pmsAdvancePaymentPercentage = serializers.DecimalField(
        source="pms_advance_payment_percentage",
        required=False,
        allow_null=True,
        max_digits=5,
        decimal_places=2,
    )
    weightTolerancePct = serializers.DecimalField(
        source="weight_tolerance_pct",
        required=False,
        allow_null=True,
        max_digits=5,
        decimal_places=2,
    )
    createPortalLogin = serializers.BooleanField(required=False, write_only=True, default=False)
    portalPassword = serializers.CharField(required=False, write_only=True, allow_blank=True, allow_null=True)
    hasPortalLogin = serializers.SerializerMethodField()
    portalEmail = serializers.SerializerMethodField()
    portalUserId = serializers.SerializerMethodField()
    #: TDS spec Module 3 -- PAN warnings (missing / GSTIN mismatch / duplicate).
    panWarnings = serializers.SerializerMethodField()
    #: The sales person whose account the customer sits in (``Party.owner``).
    #: Who may set or change it is enforced in ``party_owner.apply_owner_rules``.
    ownerId = PartyOwnerField(
        source="owner", model="accounts.User", required=False, allow_null=True
    )
    ownerName = serializers.SerializerMethodField()

    class Meta:
        model = Party
        fields = [
            "id", "code", "type", "name", "phone", "email",
            "gst_treatment", "gstin", "gst_notes", "place_of_supply",
            "tds_applicable", "tds_section", "tds_rate",
            "tcs_applicable", "tcs_rate",
            "pan", "entity_constitution", "tds_mode", "tds_exempt_reason", "tds_payee_category",
            "panWarnings",
            "credit_limit", "payment_terms",
            "bank_account_number", "ifsc_code", "bank_name", "account_holder_name",
            "opening_balance", "balance", "availableCredit",
            "billing_address", "shipping_address", "contacts", "status",
            "weight_tolerance_pct", "weightTolerancePct", "pms_advance_payment_percentage", "pmsAdvancePaymentPercentage",
            "createPortalLogin", "portalPassword", "hasPortalLogin", "portalEmail", "portalUserId",
            "ownerId", "ownerName",
            "created_at", "updated_at",
        ]
        read_only_fields = ["availableCredit", "hasPortalLogin", "portalEmail", "portalUserId", "panWarnings", "ownerName", "created_at", "updated_at"]
        # api.md 1.7: the server allocates the CUST-/VEND- code in
        # ``PartyViewSet.perform_create``; the client must never invent one, so
        # it is optional on the wire rather than required.
        extra_kwargs = {"code": {"required": False, "allow_blank": True}}

    def _get_portal_user(self, party):
        if not party or not party.id:
            return None
        if hasattr(party, "_cached_portal_user"):
            return party._cached_portal_user
        if hasattr(party, "_prefetched_objects_cache") and "users" in party._prefetched_objects_cache:
            users = [u for u in party.users.all() if not u.deleted_at]
            if users:
                party._cached_portal_user = users[0]
                return users[0]
        from apps.accounts.models import User
        # The login linked to this party; a login that merely shares the
        # party's email may belong to another customer (owner decision 6).
        user = (
            User.objects.filter(client_id=party.client_id, deleted_at__isnull=True, party_id=party.id)
            .order_by("created_at")
            .first()
        )
        party._cached_portal_user = user
        return user

    def get_ownerName(self, party):
        from .party_owner import owner_display_name

        return owner_display_name(party.owner) if party.owner_id else None

    def get_hasPortalLogin(self, party):
        user = self._get_portal_user(party)
        return bool(user)

    def get_portalEmail(self, party):
        user = self._get_portal_user(party)
        return user.email if user else None

    def get_portalUserId(self, party):
        user = self._get_portal_user(party)
        return str(user.id) if user else None

    def _sync_portal_user(self, party, create_portal_login, portal_password):
        if not create_portal_login and not portal_password:
            return None
        email = (party.email or "").strip().lower()
        if not email:
            return None

        from apps.accounts.models import User, Role
        from apps.core.exceptions import ValidationFailed
        import secrets

        live = User.objects.filter(client_id=party.client_id, deleted_at__isnull=True)
        # This party's own login first. A login found only by the email is
        # reused only while it is linked to no party: one linked to another
        # customer is never moved here (owner decision 6).
        user = live.filter(party_id=party.id).order_by("created_at").first()
        if user is None:
            user = live.filter(email__iexact=email).first()
            if user is not None and user.party_id and user.party_id != party.id:
                raise ValidationFailed(
                    "This email address already has a customer portal login linked to another "
                    "customer. Use a different email for this customer, or change the link on the "
                    "Users screen.",
                    code="PORTAL_LOGIN_LINKED_ELSEWHERE",
                )

        # Security check: never allow linking or mutating staff or superuser accounts
        if user and (user.is_staff or user.is_superuser or (user.role and user.role.code != "CU")):
            raise ValidationFailed("A staff or administrative user is already registered with this email address. Customer portal logins cannot share staff email addresses.")

        cu_role = Role.objects.filter(client_id=party.client_id, code="CU").first()
        if not cu_role:
            cu_role = Role.objects.filter(client_id=party.client_id, name__icontains="customer").first()
        if not cu_role:
            cu_role = Role.objects.create(
                client_id=party.client_id,
                code="CU",
                name="Customer",
                description="Customer Portal Access",
                is_system=True,
            )

        is_new_user = False
        password_to_send = None

        if user:
            user.party = party
            user.email = email
            if party.name and not user.name:
                user.name = party.name
            if portal_password and str(portal_password).strip():
                clean_pwd = str(portal_password).strip()
                if len(clean_pwd) < 8:
                    raise ValidationFailed("Password must be at least 8 characters.")
                user.set_password(clean_pwd)
                password_to_send = clean_pwd
            user.status = "Active"
            user.is_active = True
            if not user.role:
                user.role = cu_role
            user.save()
        else:
            if User.objects.filter(client_id=party.client_id, email__iexact=email, deleted_at__isnull=True).exists():
                raise ValidationFailed("This email address is already in use by another account.")
            is_new_user = True
            clean_pwd = str(portal_password).strip() if (portal_password and str(portal_password).strip()) else secrets.token_urlsafe(12)
            if portal_password and len(clean_pwd) < 8:
                raise ValidationFailed("Password must be at least 8 characters.")
            pwd = clean_pwd
            user = User.objects.create_user(
                email=email,
                password=pwd,
                name=party.name or email.split("@")[0],
                phone=party.phone or "",
                client_id=party.client_id,
                party=party,
                role=cu_role,
                department="Customer Portal",
                status="Active",
                is_active=True,
            )
            password_to_send = pwd

        # Automatically email customer portal credentials when credentials are created or updated
        if password_to_send:
            try:
                from apps.core.emails import send_customer_portal_credentials_email
                send_customer_portal_credentials_email(
                    party=party,
                    email=email,
                    password=password_to_send,
                    user_name=party.name or user.name or "",
                    is_updated=not is_new_user,
                )
            except Exception as e:
                import logging
                logging.getLogger(__name__).warning("Unable to dispatch customer portal credentials email: %s", e)

        return user

    def _sync_contacts(self, party, contacts_data):
        if contacts_data is None:
            return
        with transaction.atomic():
            # Clear existing primary flags first so swapping or replacing the
            # primary contact never trips uq_party_primary_contact before the
            # removed rows are deleted at the end.
            PartyContact.objects.filter(
                party=party,
                client_id=party.client_id,
                is_primary=True,
                deleted_at__isnull=True,
            ).update(is_primary=False)

            existing_ids = []
            has_primary = False
            for c_data in contacts_data:
                if not isinstance(c_data, dict):
                    continue
                name = c_data.get("name")
                if not name:
                    continue
                c_id = c_data.get("id")
                parsed_id = None
                if c_id:
                    try:
                        parsed_id = uuid.UUID(str(c_id))
                    except (ValueError, TypeError, AttributeError):
                        parsed_id = None
                is_prim = bool(c_data.get("is_primary", False))
                if is_prim and has_primary:
                    is_prim = False
                elif is_prim:
                    has_primary = True

                if parsed_id:
                    contact = PartyContact.objects.filter(
                        pk=parsed_id, party=party, client_id=party.client_id
                    ).first()
                    if contact:
                        contact.name = name
                        contact.role = c_data.get("role", contact.role)
                        contact.phone = c_data.get("phone", contact.phone)
                        contact.email = c_data.get("email", contact.email)
                        if "date_of_birth" in c_data:
                            contact.date_of_birth = c_data.get("date_of_birth")
                        if "anniversary_date" in c_data:
                            contact.anniversary_date = c_data.get("anniversary_date")
                        if "greeting_opt_out" in c_data:
                            contact.greeting_opt_out = bool(c_data.get("greeting_opt_out"))
                        contact.is_primary = is_prim
                        contact.save()
                        existing_ids.append(contact.id)
                        continue

                contact = PartyContact.objects.create(
                    client_id=party.client_id,
                    party=party,
                    name=name,
                    role=c_data.get("role") or "",
                    phone=c_data.get("phone") or "",
                    email=c_data.get("email") or "",
                    date_of_birth=c_data.get("date_of_birth"),
                    anniversary_date=c_data.get("anniversary_date"),
                    greeting_opt_out=bool(c_data.get("greeting_opt_out", False)),
                    is_primary=is_prim,
                )
                existing_ids.append(contact.id)

            PartyContact.objects.filter(party=party, client_id=party.client_id).exclude(
                id__in=existing_ids
            ).delete()

    def validate_contacts(self, value):
        if not value:
            return []
        return [c for c in value if isinstance(c, dict) and (c.get("name") or "").strip()]

    def create(self, validated_data):
        contacts_data = validated_data.pop("contacts", None)
        create_portal = validated_data.pop("createPortalLogin", False) or validated_data.pop("create_portal_login", False)
        portal_password = validated_data.pop("portalPassword", None) or validated_data.pop("portal_password", None)
        target_balance = validated_data.pop("balance", None)
        if target_balance is not None and "opening_balance" not in validated_data:
            validated_data["opening_balance"] = target_balance
        if "client_id" not in validated_data and "client" not in validated_data:
            client_id = self.context.get("client_id")
            if client_id:
                validated_data["client_id"] = client_id
        party = super().create(validated_data)
        self._audit_tds_profile(party, created=True)
        if contacts_data is not None:
            self._sync_contacts(party, contacts_data)
        if create_portal or portal_password:
            self._sync_portal_user(party, create_portal, portal_password)
        party.refresh_from_db()
        return party

    def update(self, instance, validated_data):
        contacts_data = validated_data.pop("contacts", None)
        create_portal = validated_data.pop("createPortalLogin", False) or validated_data.pop("create_portal_login", False)
        portal_password = validated_data.pop("portalPassword", None) or validated_data.pop("portal_password", None)
        # Never let arbitrary target balance overwrite opening balance or ledger-derived balance
        validated_data.pop("balance", None)

        party = super().update(instance, validated_data)
        self._audit_tds_profile(party, created=False)
        if contacts_data is not None:
            self._sync_contacts(party, contacts_data)
        if create_portal or portal_password:
            self._sync_portal_user(party, create_portal, portal_password)
        party.refresh_from_db()
        return party

    def get_availableCredit(self, party):
        return str(Decimal("0.00"))

    def to_representation(self, instance):
        data = super().to_representation(instance)
        request = self.context.get("request")
        if request and getattr(request, "user", None):
            user = request.user
            from apps.core.permissions import has_permission
            has_fin = (
                getattr(user, "is_superuser", False)
                or getattr(user, "is_staff", False)
                or has_permission(user, "view_sales")
                or has_permission(user, "view_purchase")
                or has_permission(user, "view_ledger")
                or has_permission(user, "view_parties")
                or (hasattr(user, "has_perm") and (
                    user.has_perm("view_sales")
                    or user.has_perm("view_purchase")
                    or user.has_perm("view_ledger")
                ))
            )
            is_own_party = getattr(user, "party_id", None) and str(user.party_id) == str(instance.id)
            if not has_fin and not is_own_party:
                for field in [
                    "bank_account_number", "ifsc_code", "bank_name", "account_holder_name",
                    "credit_limit", "balance", "opening_balance", "availableCredit"
                ]:
                    data[field] = None
        return data

    def validate(self, attrs):
        attrs = super().validate(attrs)
        return self._validate_tds_profile(attrs)

    def validate_code(self, value):
        client_id = self.context.get("client_id")
        existing = Party.objects.filter(
            client_id=client_id, code=value, deleted_at__isnull=True
        )
        if self.instance is not None:
            existing = existing.exclude(pk=self.instance.pk)
        if existing.exists():
            raise serializers.ValidationError("A party with this code already exists.")
        return value

    def validate_gstin(self, value):
        from apps.core.validators import validate_gstin_format
        clean = validate_gstin_format(value, "gstin")
        # BUG-086: a new or changed GSTIN must also have a real state code and
        # check digit. An unchanged one on file is left alone so editing an old
        # party's address does not fail on a number nobody touched.
        if clean and (self.instance is None or (self.instance.gstin or "").upper() != clean):
            clean = validate_party_gstin(clean, "gstin")
        if not clean:
            return None
        client_id = self.context.get("client_id")
        existing = Party.objects.filter(
            client_id=client_id, gstin=clean, deleted_at__isnull=True
        )
        if self.instance is not None:
            existing = existing.exclude(pk=self.instance.pk)
        if existing.exists():
            raise serializers.ValidationError("A party with this GSTIN already exists.")
        return clean

    # -- TDS spec Module 3 ---------------------------------------------------
    def validate_pan(self, value):
        try:
            from apps.tds.pan import is_valid_pan, normalize_pan
        except ImportError:  # tds app removed in the CRM-only build
            import re

            def normalize_pan(v):
                return "".join(str(v or "").split()).upper() or None

            def is_valid_pan(v):
                return bool(v and re.fullmatch(r"[A-Z]{5}[0-9]{4}[A-Z]", v))

        clean = normalize_pan(value)
        if clean and not is_valid_pan(clean):
            raise serializers.ValidationError(
                "Enter a valid 10-character PAN (5 letters, 4 digits, 1 letter), e.g. ABCDE1234F."
            )
        return clean

    def validate_entity_constitution(self, value):
        try:
            from apps.tds.models import CONSTITUTIONS
        except ImportError:  # tds app removed in the CRM-only build
            CONSTITUTIONS = [
                "Proprietorship", "Individual", "HUF", "Partnership", "LLP", "Company", "Other",
            ]

        value = (value or "").strip() or None
        if value and value not in CONSTITUTIONS:
            raise serializers.ValidationError(f"Choose one of: {', '.join(CONSTITUTIONS)}.")
        return value

    def validate_tds_payee_category(self, value):
        value = (value or "any").strip()
        if value not in ("any", "senior_citizen", "other"):
            raise serializers.ValidationError("Choose any, senior_citizen or other.")
        return value

    def _validate_tds_profile(self, attrs):
        """PAN vs GSTIN, custom / exempt rules and the override permission."""
        instance = self.instance

        def current(field):
            return attrs.get(field, getattr(instance, field, None) if instance else None)

        pan, gstin = current("pan"), (current("gstin") or "")
        pan_changed = "pan" in attrs and (instance is None or (instance.pan or None) != attrs["pan"])
        if pan and gstin and len(gstin) == 15 and gstin[2:12].upper() != pan and (
            pan_changed or ("gstin" in attrs and (instance is None or instance.gstin != attrs["gstin"]))
        ):
            raise serializers.ValidationError(
                {"pan": [f"PAN {pan} does not match the PAN inside the GSTIN ({gstin[2:12].upper()})."]}
            )
        mode = current("tds_mode") or "firm_default"
        if mode == "custom" and current("tds_rate") in (None, ""):
            raise serializers.ValidationError({"tds_rate": ["Enter the custom TDS rate."]})
        if mode == "exempt" and not (current("tds_exempt_reason") or "").strip():
            raise serializers.ValidationError(
                {"tds_exempt_reason": ["Give the reason this party is exempt from TDS."]}
            )
        # Choosing a custom rate or exemption is a party-level override (Module 11).
        touched = (
            ("tds_mode" in attrs and attrs["tds_mode"] != (getattr(instance, "tds_mode", None) or "firm_default"))
            or (mode == "custom" and "tds_rate" in attrs
                and attrs["tds_rate"] != getattr(instance, "tds_rate", None))
        )
        # Section, constitution and payee category also decide the rate (1% vs
        # 2%, another section...). On an existing party changing any of them is
        # an override too; a new party's first classification is ordinary data
        # entry, but is audit-logged. PAN stays ungated: it is validated, and a
        # missing PAN raises the rate rather than lowering it.
        classification = self._tds_classification_changes(attrs)
        classification.update(self._pan_category_change(attrs))
        self._tds_profile_audit = classification or None
        needs_override = (touched and mode in ("custom", "exempt")) or (
            instance is not None and bool(classification)
        )
        if needs_override:
            from apps.core.permissions import require_permission

            require_permission(
                self._tds_actor(), ("override_tds", "manage_tds_settings"),
                "Only Finance Head / Admin may change a party's TDS section, constitution, "
                "payee category, custom rate, exemption or a PAN that changes its rate category.",
            )
        return attrs

    #: Party fields that decide the TDS rate besides the mode / custom rate.
    TDS_CLASSIFICATION_FIELDS = ("tds_section", "entity_constitution", "tds_payee_category")

    @staticmethod
    def _norm_tds_value(field, value):
        value = (str(value).strip() if value is not None else "") or None
        if field == "tds_payee_category":
            return value or "any"
        return value

    def _tds_classification_changes(self, attrs):
        """``{field: (old, new)}`` for every rate-deciding field the request changes."""
        instance = self.instance
        changes = {}
        for field in self.TDS_CLASSIFICATION_FIELDS:
            if field not in attrs:
                continue
            old = self._norm_tds_value(field, getattr(instance, field, None) if instance else None)
            new = self._norm_tds_value(field, attrs[field])
            if instance is None:
                # A new party: only a real choice is worth logging.
                if new not in (None, "any"):
                    changes[field] = (None, new)
            elif old != new:
                changes[field] = (old, new)
        return changes

    def _pan_category_change(self, attrs):
        """``{"pan": (old, new)}`` when a PAN edit on an existing party changes
        the category the engine infers from the PAN's 4th character
        (individual / HUF vs others) while no constitution is set -- that
        inference decides the rate (1% vs 2%). Adding a PAN where there was
        none, removing one (the no-PAN rate is higher) and typo fixes within
        the same category stay ungated, as do new parties."""
        instance = self.instance
        if instance is None or "pan" not in attrs:
            return {}
        constitution = attrs["entity_constitution"] if "entity_constitution" in attrs \
            else instance.entity_constitution
        if (constitution or "").strip():
            return {}  # the constitution decides the rate, not the PAN
        try:
            from apps.tds.pan import individual_like_from_pan, is_valid_pan, normalize_pan
        except ImportError:  # tds app removed in the CRM-only build: no rate category
            return {}
        old, new = normalize_pan(instance.pan), normalize_pan(attrs["pan"])
        if old == new or not (is_valid_pan(old) and is_valid_pan(new)):
            return {}
        # The engine treats an unknown 4th character as "others".
        if bool(individual_like_from_pan(old)) == bool(individual_like_from_pan(new)):
            return {}
        return {"pan": (old, new)}

    def _tds_actor(self):
        """The requesting user. A gated TDS change never passes silently for
        want of a request in the serializer context."""
        request = self.context.get("request")
        user = getattr(request, "user", None)
        if user is None or not getattr(user, "is_authenticated", False):
            from apps.core.exceptions import PermissionDenied

            raise PermissionDenied(
                "A TDS profile change needs an authenticated user.", code="override_tds"
            )
        return user

    def _audit_tds_profile(self, party, created):
        changes = getattr(self, "_tds_profile_audit", None)
        self._tds_profile_audit = None
        if not changes:
            return
        from apps.core.audit import record_audit

        request = self.context.get("request")
        actor = getattr(request, "user", None)
        if not getattr(actor, "is_authenticated", False):
            actor = None
        label = {"tds_section": "TDS section", "entity_constitution": "constitution",
                 "tds_payee_category": "payee category", "pan": "PAN (rate category)"}
        record_audit(
            client=party.client_id, actor=actor,
            action="tds_party_classification_set" if created else "tds_party_classification_change",
            entity_type="Party", entity_id=party.id, entity_label=party.name,
            description=("TDS classification set on new party: " if created
                         else "TDS classification changed: ")
            + "; ".join(f"{label[f]} {old or '-'} -> {new or '-'}"
                        for f, (old, new) in changes.items()),
            before={f: old for f, (old, _new) in changes.items()},
            after={f: new for f, (_old, new) in changes.items()},
        )

    def get_panWarnings(self, party):
        if not getattr(party, "id", None) or not party.is_vendor:
            return []
        try:
            from apps.tds.pan import pan_warnings
        except ImportError:  # tds app removed in the CRM-only build
            return []
        return pan_warnings(
            party.pan, gstin=party.gstin, constitution=party.entity_constitution,
            client_id=party.client_id, exclude_party_id=party.id,
        )

    def validate_bank_account_number(self, value):
        if value and not str(value).strip().isdigit():
            raise serializers.ValidationError("Bank account number must contain only digits.")
        return value.strip() if value else value

    def validate_phone(self, value):
        # BUG-086: 12-digit "phones" were accepted. Same new-or-changed rule as
        # the GSTIN above.
        # An unchanged number already on file is kept as-is (it may predate the
        # stricter phone rules); a new or changed one must pass them.
        if self.instance is not None and (self.instance.phone or "").strip() == (value or "").strip():
            return value.strip() if isinstance(value, str) else value
        return validate_party_phone(value, "phone")

    def validate_email(self, value):
        return validate_email_format(value, "email")

    def validate_billing_address(self, value):
        return validate_address_dict(value, "billing_address")

    def validate_shipping_address(self, value):
        return validate_address_dict(value, "shipping_address")


class PartySummarySerializer(BaseSerializer):
    """``GET /parties/{id}/summary/`` -- the Customer 360 drawer.

    Replaces ``Customer360Drawer``'s reduce over four context arrays, which
    under-reports the moment those lists are paginated
    (api-integration.md §9.1.3).
    """

    partyId = serializers.CharField()
    name = serializers.CharField()
    balance = MoneyField()
    creditLimit = MoneyField(allow_null=True)
    outstanding = MoneyField()
    lifetimeValue = MoneyField()
    openOrders = serializers.IntegerField()
    openInvoices = serializers.IntegerField()
    lastOrderDate = serializers.DateField(allow_null=True)
    lastInvoiceDate = serializers.DateField(allow_null=True)
    unallocatedAdvance = MoneyField()
    pmsAdvancePaymentPercentage = serializers.DecimalField(max_digits=5, decimal_places=2, required=False, allow_null=True)


# ---------------------------------------------------------------------------
# Categories, units, locations
# ---------------------------------------------------------------------------
class CategoryCustomFieldSerializer(BaseModelSerializer):
    class Meta:
        model = CategoryCustomField
        fields = ["id", "name", "type", "options", "required", "sort_order"]


class ItemCategorySerializer(BaseModelSerializer):
    customFields = CategoryCustomFieldSerializer(
        source="custom_fields", many=True, required=False
    )
    itemCount = serializers.SerializerMethodField()
    itemType = serializers.CharField(source="item_type.name", read_only=True)
    itemTypeCode = serializers.CharField(source="item_type.code", read_only=True)
    itemTypeId = TenantPrimaryKeyRelatedField(
        source="item_type", queryset=ItemType.objects.all(), required=False, allow_null=True
    )
    defaultUnit = serializers.CharField(source="default_unit.code", read_only=True)
    defaultUnitId = TenantPrimaryKeyRelatedField(
        source="default_unit", queryset=Unit.objects.all(), required=False, allow_null=True
    )
    sizes = serializers.ListField(
        child=serializers.CharField(), required=False, default=list
    )

    class Meta:
        model = ItemCategory
        fields = [
            "id", "name", "code", "kind", "description", "has_sub_parts",
            "lead_time_days", "default_hsn_code", "itemType", "itemTypeCode",
            "itemTypeId", "defaultUnit", "defaultUnitId", "default_uom",
            "sizes", "is_active", "customFields", "itemCount",
            "created_at", "updated_at",
        ]
        extra_kwargs = {
            "code": {"required": False, "allow_blank": True},
            "is_active": {"required": False},
        }

    def to_internal_value(self, data):
        data = dict(ensure_mapping(data))
        camel_map = {
            "itemTypeId": "itemTypeId",
            "defaultUnitId": "defaultUnitId",
            "defaultHsnCode": "default_hsn_code",
            "defaultUom": "default_uom",
            "leadTimeDays": "lead_time_days",
            "hasSubParts": "has_sub_parts",
            "isActive": "is_active",
        }
        for c_key, s_key in camel_map.items():
            if c_key in data and s_key not in data:
                data[s_key] = data[c_key]
        return super().to_internal_value(data)

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["itemTypeId"] = str(instance.item_type_id) if instance.item_type_id else None
        data["defaultUnitId"] = str(instance.default_unit_id) if instance.default_unit_id else None
        data["defaultUom"] = instance.default_uom or (instance.default_unit.code if instance.default_unit else "")
        data["isActive"] = bool(instance.is_active)
        data["hasSubParts"] = bool(instance.has_sub_parts)
        data["leadTimeDays"] = instance.lead_time_days
        data["defaultHsnCode"] = instance.default_hsn_code or ""
        data["sizes"] = instance.sizes if isinstance(instance.sizes, list) else []
        return data

    def validate_name(self, value):
        return validate_master_name(value)

    def validate(self, attrs):
        """Derive code if missing, and prevent duplicate category names within item type."""
        attrs = super().validate(attrs)
        client_id = self.context.get("client_id")
        name = attrs.get("name", getattr(self.instance, "name", None))
        item_type = attrs.get("item_type", getattr(self.instance, "item_type", None))

        if name:
            # BUG-097: "Mild Steel", "mild steel" and "Mild  Steel " are one
            # category -- compare case-insensitively with whitespace collapsed.
            name = normalize_category_name(name)
            if "name" in attrs:
                attrs["name"] = name
            existing = ItemCategory.objects.filter(
                client_id=client_id,
                item_type=item_type,
                deleted_at__isnull=True,
            )
            if self.instance is not None:
                existing = existing.exclude(pk=self.instance.pk)
            key = name.casefold()
            if any(normalize_category_name(other).casefold() == key
                   for other in existing.values_list("name", flat=True)):
                type_label = f" under '{item_type.name}'" if item_type else ""
                raise serializers.ValidationError(
                    {"name": [f"A category with name '{name}' already exists{type_label}."]}
                )

        if not attrs.get("code") and not self.instance:
            base_code = slug_code(name, "CAT")
            code = base_code
            counter = 1
            while ItemCategory.objects.filter(
                client_id=client_id, code=code, deleted_at__isnull=True
            ).exists():
                code = f"{base_code[:20]}-{counter}"
                counter += 1
            attrs["code"] = code
        return attrs

    def get_itemCount(self, category):
        cached = getattr(category, "item_count", None)
        if cached is not None:
            return cached
        return category.items.filter(deleted_at__isnull=True).count()

    def create(self, validated_data):
        custom_fields = validated_data.pop("custom_fields", [])
        category = super().create(validated_data)
        self._sync_custom_fields(category, custom_fields)
        return category

    def update(self, instance, validated_data):
        custom_fields = validated_data.pop("custom_fields", None)
        category = super().update(instance, validated_data)
        if custom_fields is not None:
            self._sync_custom_fields(category, custom_fields)
        return category

    def _sync_custom_fields(self, category, rows):
        CategoryCustomField.objects.filter(category=category).delete()
        CategoryCustomField.objects.bulk_create(
            [
                CategoryCustomField(
                    client_id=category.client_id, category=category, **row
                )
                for row in rows
            ]
        )


class UnitSerializer(BaseModelSerializer):
    class Meta:
        model = Unit
        fields = ["id", "code", "label", "created_at"]


class LocationSerializer(BaseModelSerializer):
    #: Two-digit GST state code of the branch registration (read-only).
    stateCode = serializers.SerializerMethodField()

    class Meta:
        model = Location
        fields = [
            "id", "code", "name", "type", "parent", "address", "is_active",
            "gstin", "state", "stateCode", "manager",
            "created_at", "updated_at",
        ]
        extra_kwargs = {
            "code": {"required": False, "allow_blank": True},
            "manager": {"required": False, "allow_null": True, "allow_blank": True},
            "gstin": {"required": False, "allow_null": True, "allow_blank": True},
            "state": {"required": False, "allow_null": True, "allow_blank": True},
        }

    def get_stateCode(self, location):
        from apps.core.gst_identity import location_state

        return location_state(location)[1]

    def validate_gstin(self, value):
        from apps.core.validators import validate_gstin_format

        return validate_gstin_format(value, "gstin")

    def validate_manager(self, value):
        value = " ".join(str(value or "").split())
        if len(value) > 120:
            raise serializers.ValidationError("Keep the manager name under 120 characters.")
        return value or None

    def validate_state(self, value):
        from apps.core.gst import normalize_state

        if value is None or not str(value).strip():
            return None
        name, code = normalize_state(value)
        if not code:
            raise serializers.ValidationError(f"'{value}' is not an Indian state or union territory.")
        return name

    # Labels older Locations screens sent as ``type``. Rejecting them left the
    # workspace with no server-side warehouse, so every stock posting (invoice
    # finalize, challan dispatch) failed with NO_LOCATION.
    TYPE_ALIASES = {
        "central warehouse": "Warehouse",
        "storage rack": "Warehouse",
        "assembly bay": "Zone",
        "zone (assembly bay / rack / quarantine)": "Zone",
        "production floor": "Zone",
        "cold storage": "Warehouse",
        "quarantine": "Zone",
        "transit zone": "Transit",
        "transit": "Transit",
        "scrap": "Scrap",
    }

    def to_internal_value(self, data):
        if isinstance(data, dict) and isinstance(data.get("type"), str):
            raw = data["type"].strip()
            valid = {value.lower(): value for value, _ in Location.TYPES}
            # Fallback to mapped alias or default "Zone" to support frontend custom zone types
            mapped_type = valid.get(raw.lower()) or self.TYPE_ALIASES.get(raw.lower(), "Zone")
            data = {**data, "type": mapped_type}
        return super().to_internal_value(data)

    def validate(self, attrs):
        attrs = super().validate(attrs)
        if not attrs.get("code") and not self.instance:
            attrs["code"] = slug_code(attrs.get("name"), "LOC")
        # A branch registration's state must be the state its GSTIN encodes.
        from apps.core.gst import normalize_state

        gstin = attrs.get("gstin", getattr(self.instance, "gstin", None))
        state = attrs.get("state", getattr(self.instance, "state", None))
        code = normalize_state(state)[1] if state else None
        if gstin and code and gstin[:2] != code:
            raise serializers.ValidationError({
                "state": [f"GSTIN {gstin} is registered in state code {gstin[:2]}, but the state is {state} ({code})."]
            })
        return attrs


# ---------------------------------------------------------------------------
# Items (api.md §4.2)
# ---------------------------------------------------------------------------
class ItemSerializer(BaseModelSerializer):
    """The ``InventoryItem`` typedef plus the fields ``addInventoryItem`` adds.

    ``availableQty``, ``reservedQty`` and ``status`` are **not columns** -- they
    are joined on from the movement ledger at read time (db.md §4.2), so the
    JSON contract is unchanged while the source of truth moved.
    """

    category = serializers.CharField(source="category.name", read_only=True)
    categoryId = TenantPrimaryKeyRelatedField(
        source="category", queryset=ItemCategory.objects.all(), required=False, allow_null=True
    )
    itemType = serializers.CharField(source="item_type.name", read_only=True)
    itemTypeCode = serializers.CharField(source="item_type.code", read_only=True)
    itemTypeId = TenantPrimaryKeyRelatedField(
        source="item_type", queryset=ItemType.objects.all(), required=False, allow_null=True
    )
    gradeName = serializers.CharField(source="grade.name", read_only=True)
    gradeId = TenantPrimaryKeyRelatedField(
        source="grade", queryset=MaterialGrade.objects.all(), required=False, allow_null=True
    )
    vendor = serializers.CharField(source="vendor.name", read_only=True)
    vendorId = TenantPrimaryKeyRelatedField(
        source="vendor", queryset=Party.objects.all(), required=False, allow_null=True
    )
    location = serializers.CharField(source="default_location.name", read_only=True)
    locationId = TenantPrimaryKeyRelatedField(
        source="default_location", queryset=Location.objects.all(), required=False,
        allow_null=True,
    )
    unitConversionFactor = serializers.DecimalField(
        source="unit_conversion_factor", max_digits=18, decimal_places=6,
        coerce_to_string=False, required=False,
    )
    imageFileId = TenantPrimaryKeyRelatedField(
        source="image_file", queryset=File.objects.all(), required=False, allow_null=True
    )
    image = serializers.SerializerMethodField()
    imageUrl = serializers.SerializerMethodField()

    # -- derived, read-only -------------------------------------------------
    availableQty = serializers.SerializerMethodField()
    reservedQty = serializers.SerializerMethodField()
    onHandQty = serializers.SerializerMethodField()
    damagedQty = serializers.SerializerMethodField()
    status = serializers.SerializerMethodField()
    serialNumbers = serializers.SerializerMethodField()

    class Meta:
        model = Item
        fields = [
            "id", "sku", "name", "description", "category", "categoryId",
            "itemType", "itemTypeCode", "itemTypeId", "gradeName", "gradeId",
            "item_kind", "vendor", "vendorId",
            "uom", "purchase_unit", "sales_unit", "unitConversionFactor",
            "measure_length", "measure_width", "measure_height", "measure_unit",
            "measure_qty_per_unit", "moq",
            "image", "imageUrl", "imageFileId",
            "availableQty", "reservedQty", "onHandQty", "damagedQty",
            "reorder_level", "location", "locationId", "status", "lifecycle_status",
            "cost_price", "selling_price", "hsn_code", "tax_pct",
            "tracking_mode", "serialNumbers",
            "is_weight_item", "theoretical_weight", "weight_unit", "tolerance_pct",
            "metal_grade",
            "has_sheet_spec", "sheet_thickness", "sheet_thickness_unit",
            "sheet_height", "sheet_height_unit",
            "sheet_width", "sheet_width_unit", "sheet_length", "sheet_length_unit",
            "sheet_weight_kg", "dimension_unit",
            "has_tube_spec", "tube_profile", "outer_diameter", "outer_width",
            "outer_height", "wall_thickness", "tube_length", "weight_per_meter", "weight_per_piece",
            "diameter", "inner_diameter", "finish_coating", "leg_a", "leg_b", "web_thickness", "flange_thickness",
            "custom_field_values",
            "created_at", "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at"]

    def to_internal_value(self, data):
        data = dict(ensure_mapping(data))
        camel_map = {
            "itemTypeId": "itemTypeId",
            "gradeId": "gradeId",
            "metalGrade": "metal_grade",
            "hasSheetSpec": "has_sheet_spec",
            "sheetThickness": "sheet_thickness",
            "sheetThicknessUnit": "sheet_thickness_unit",
            "sheetHeight": "sheet_height",
            "sheetHeightUnit": "sheet_height_unit",
            "sheetWidth": "sheet_width",
            "sheetWidthUnit": "sheet_width_unit",
            "sheetLength": "sheet_length",
            "sheetLengthUnit": "sheet_length_unit",
            "sheetWeightKg": "sheet_weight_kg",
            "dimensionUnit": "dimension_unit",
            "hasTubeSpec": "has_tube_spec",
            "tubeProfile": "tube_profile",
            "outerDiameter": "outer_diameter",
            "outerWidth": "outer_width",
            "outerHeight": "outer_height",
            "wallThickness": "wall_thickness",
            "tubeLength": "tube_length",
            "weightPerMeter": "weight_per_meter",
            "weightPerPiece": "weight_per_piece",
            "innerDiameter": "inner_diameter",
            "finishCoating": "finish_coating",
            "legA": "leg_a",
            "legB": "leg_b",
            "webThickness": "web_thickness",
            "flangeThickness": "flange_thickness",
            "isWeightItem": "is_weight_item",
            "theoreticalWeight": "theoretical_weight",
            "weightUnit": "weight_unit",
            "tolerancePct": "tolerance_pct",
            "costPrice": "cost_price",
            "sellingPrice": "selling_price",
            "hsnCode": "hsn_code",
            "taxPct": "tax_pct",
            "reorderLevel": "reorder_level",
            "trackingMode": "tracking_mode",
            "lifecycleStatus": "lifecycle_status",
            "itemKind": "item_kind",
            "imageFileId": "imageFileId",
        }
        for c_key, s_key in camel_map.items():
            if c_key in data and s_key not in data:
                data[s_key] = data[c_key]
        # V2 Phase 2 -- photo change / retain / remove. ``imageFileId`` is the
        # only write path for the photo:
        #   * a file id      -> change (the legacy ``image_url`` is dropped too)
        #   * None or ""     -> remove (both the file link and ``image_url``)
        #   * key absent     -> retain, whatever else is edited
        # ``image`` / ``imageUrl`` are read-only echoes of the resolved URL; an
        # empty or ``data:image/...`` value in them is ignored, so editing other
        # fields can never wipe the photo or store base64 in the row.
        for echo in ("image", "imageUrl", "image_file", "image_url"):
            data.pop(echo, None)
        clear_image = "imageFileId" in data and data["imageFileId"] in (None, "")
        if clear_image:
            data["imageFileId"] = None
        attrs = super().to_internal_value(data)
        if clear_image:
            attrs["image_file"] = None
            attrs["image_url"] = None
        elif attrs.get("image_file") is not None:
            attrs["image_url"] = None
        return attrs

    def _resolve_image_url(self, instance):
        if instance.image_file:
            request = self.context.get("request")
            url = public_url(instance.image_file, request)
            if url:
                return url
        return instance.image_url or None

    def get_image(self, instance):
        return self._resolve_image_url(instance)

    def get_imageUrl(self, instance):
        return self._resolve_image_url(instance)

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["imageFileId"] = str(instance.image_file_id) if instance.image_file_id else None
        data["itemTypeId"] = str(instance.item_type_id) if instance.item_type_id else None
        data["gradeId"] = str(instance.grade_id) if instance.grade_id else None
        data["metalGrade"] = instance.grade.code if instance.grade else (instance.metal_grade or "")
        data["hasSheetSpec"] = bool(instance.has_sheet_spec)
        data["sheetThickness"] = instance.sheet_thickness
        data["sheetThicknessUnit"] = instance.sheet_thickness_unit or "mm"
        data["sheetHeight"] = instance.sheet_height
        data["sheetWidth"] = instance.sheet_width
        data["sheetLength"] = instance.sheet_length
        data["sheetWeightKg"] = instance.sheet_weight_kg
        data["dimensionUnit"] = instance.dimension_unit or "mm"
        data["hasTubeSpec"] = bool(instance.has_tube_spec)
        data["tubeProfile"] = instance.tube_profile or ""
        data["outerDiameter"] = instance.outer_diameter
        data["outerWidth"] = instance.outer_width
        data["outerHeight"] = instance.outer_height
        data["wallThickness"] = instance.wall_thickness
        data["tubeLength"] = instance.tube_length
        data["weightPerMeter"] = instance.weight_per_meter
        data["weightPerPiece"] = instance.weight_per_piece
        data["diameter"] = instance.diameter
        data["innerDiameter"] = instance.inner_diameter
        data["finishCoating"] = instance.finish_coating or ""
        data["legA"] = instance.leg_a
        data["legB"] = instance.leg_b
        data["webThickness"] = instance.web_thickness
        data["flangeThickness"] = instance.flange_thickness
        data["theoreticalWeight"] = instance.theoretical_weight
        data["isWeightItem"] = bool(instance.is_weight_item)
        data["weightUnit"] = instance.weight_unit or "kg"
        data["tolerancePct"] = instance.tolerance_pct
        # Measurement / MOQ: cost price is per PURCHASE unit; the cost per
        # measure unit is derived (cost_price / measure_qty_per_unit).
        from .measure import cost_per_measure_unit, item_measure_label

        per_measure = cost_per_measure_unit(instance)
        data["costPriceBasis"] = instance.purchase_unit or instance.uom
        data["costPerMeasureUnit"] = round(per_measure, 4) if per_measure is not None else None
        data["measureLabel"] = item_measure_label(instance)
        # V2 Phase 2 -- derived four-tier hierarchy (never stored).
        tier = tier_for_kind(instance.item_kind)
        level, label, _ = ITEM_TIERS.get(tier, (None, None, None))
        data["tier"] = tier
        data["tierLevel"] = level
        data["tierLabel"] = label
        return data

    def get_availableQty(self, item):
        return getattr(item, "available_qty", None)

    def get_reservedQty(self, item):
        return getattr(item, "reserved_qty", None)

    def get_onHandQty(self, item):
        return getattr(item, "on_hand_qty", None)

    def get_damagedQty(self, item):
        return getattr(item, "damaged_qty", None)

    def get_status(self, item):
        return getattr(item, "stock_status", None)

    def get_serialNumbers(self, item):
        """Kept for contract compatibility; the source of truth is
        ``item_serials``, which an array could never carry (db.md §4.3)."""
        if item.tracking_mode != "Serial":
            return []
        cached = getattr(item, "_serial_numbers", None)
        if cached is not None:
            return cached
        return list(
            item.serials.filter(
                status__in=["available", "reserved"], deleted_at__isnull=True
            ).values_list("serial_no", flat=True)
        )

    def validate_sku(self, value):
        client_id = self.context.get("client_id")
        existing = Item.objects.filter(client_id=client_id, sku=value, deleted_at__isnull=True)
        if self.instance is not None:
            existing = existing.exclude(pk=self.instance.pk)
        if existing.exists():
            raise serializers.ValidationError("An item with this SKU already exists.")
        return value

    @staticmethod
    def _non_negative(value):
        if value is not None and value < 0:
            raise serializers.ValidationError("Cannot be negative.")
        return value

    def validate_moq(self, value):
        return self._non_negative(value) if value is not None else Decimal("0")

    def validate_measure_qty_per_unit(self, value):
        return self._non_negative(value)

    def validate_measure_length(self, value):
        return self._non_negative(value)

    def validate_measure_width(self, value):
        return self._non_negative(value)

    def validate_measure_height(self, value):
        return self._non_negative(value)

    def validate_measure_unit(self, value):
        return (value or "").strip() or None

    def validate(self, attrs):
        attrs = super().validate(attrs)
        client_id = self.context.get("client_id")
        name = attrs.get("name")
        category = attrs.get("category")
        if name and category and client_id:
            existing = Item.objects.filter(
                client_id=client_id, category=category, name__iexact=name.strip(), deleted_at__isnull=True
            )
            if self.instance is not None:
                existing = existing.exclude(pk=self.instance.pk)
            if existing.exists():
                raise serializers.ValidationError(
                    {"name": f"An item with the name '{name}' already exists in this category."}
                )
        return attrs

    def validate(self, attrs):
        """api.md §4.2 -- validate weight, theoretical weight, item_type and category compatibility."""
        from .metal_calc import calculate_sheet_weight, calculate_tube_weight

        # Requirement 9: Compatibility & active checks
        category = attrs.get("category", getattr(self.instance, "category", None))
        item_type = attrs.get("item_type", getattr(self.instance, "item_type", None))
        grade = attrs.get("grade", getattr(self.instance, "grade", None))

        if category:
            if not category.is_active and not (self.instance and self.instance.category_id == category.id):
                raise serializers.ValidationError({"categoryId": ["Cannot assign an inactive category."]})

            # If item_type is provided on category, validate or auto-populate item_type
            if category.item_type:
                if item_type and item_type.id != category.item_type_id:
                    raise serializers.ValidationError(
                        {"itemTypeId": [f"Category '{category.name}' belongs to item type '{category.item_type.name}', which does not match the selected item type."]}
                    )
                elif not item_type:
                    attrs["item_type"] = category.item_type
                    item_type = category.item_type

        if item_type and not item_type.is_active and not (self.instance and self.instance.item_type_id == item_type.id):
            raise serializers.ValidationError({"itemTypeId": ["Cannot assign an inactive item type."]})

        if grade:
            if not grade.is_active and not (self.instance and self.instance.grade_id == grade.id):
                raise serializers.ValidationError({"gradeId": ["Cannot assign an inactive material grade."]})
            if not attrs.get("metal_grade"):
                attrs["metal_grade"] = grade.code

        has_sheet = attrs.get("has_sheet_spec", getattr(self.instance, "has_sheet_spec", False))
        has_tube = attrs.get("has_tube_spec", getattr(self.instance, "has_tube_spec", False))
        metal_grade = attrs.get("metal_grade", getattr(self.instance, "metal_grade", "MS"))

        if has_sheet:
            length = attrs.get("sheet_length", getattr(self.instance, "sheet_length", None))
            width = attrs.get("sheet_width", getattr(self.instance, "sheet_width", None))
            thickness = attrs.get("sheet_thickness", getattr(self.instance, "sheet_thickness", None))
            if length and width and thickness:
                calc = calculate_sheet_weight(length, width, thickness, material_or_grade=metal_grade)
                if calc.get("is_valid"):
                    if not attrs.get("sheet_weight_kg"):
                        attrs["sheet_weight_kg"] = calc["weight_per_piece"]
                    if not attrs.get("weight_per_piece"):
                        attrs["weight_per_piece"] = calc["weight_per_piece"]
                    if attrs.get("is_weight_item") and not attrs.get("theoretical_weight"):
                        attrs["theoretical_weight"] = calc["weight_per_piece"]

        if has_tube:
            profile = attrs.get("tube_profile", getattr(self.instance, "tube_profile", "Round"))
            wall_t = attrs.get("wall_thickness", getattr(self.instance, "wall_thickness", None))
            length = attrs.get("tube_length", getattr(self.instance, "tube_length", None))
            od = attrs.get("outer_diameter", getattr(self.instance, "outer_diameter", None))
            ow = attrs.get("outer_width", getattr(self.instance, "outer_width", None))
            oh = attrs.get("outer_height", getattr(self.instance, "outer_height", None))
            if profile and wall_t:
                calc = calculate_tube_weight(
                    profile=profile,
                    wall_thickness_mm=wall_t,
                    length_mm=length,
                    outer_diameter_mm=od,
                    outer_width_mm=ow,
                    outer_height_mm=oh,
                    material_or_grade=metal_grade,
                )
                if calc.get("is_valid"):
                    if not attrs.get("weight_per_meter"):
                        attrs["weight_per_meter"] = calc.get("weight_per_meter")
                    if calc.get("weight_per_piece") and not attrs.get("weight_per_piece"):
                        attrs["weight_per_piece"] = calc.get("weight_per_piece")
                    if attrs.get("is_weight_item") and not attrs.get("theoretical_weight"):
                        attrs["theoretical_weight"] = calc.get("weight_per_piece") or calc.get("weight_per_meter")

        # Rod / Bar calculation
        from .metal_calc import calculate_rod_weight, calculate_angle_weight
        dia = attrs.get("diameter", getattr(self.instance, "diameter", None))
        rod_length = attrs.get("tube_length", getattr(self.instance, "tube_length", None)) or attrs.get("sheet_length", getattr(self.instance, "sheet_length", None))
        if dia and (item_type and "ROD" in item_type.code.upper() or "BAR" in (item_type.code.upper() if item_type else "")):
            r_calc = calculate_rod_weight(diameter_mm=dia, length_mm=rod_length, material_or_grade=metal_grade)
            if r_calc.get("is_valid"):
                if not attrs.get("weight_per_meter"):
                    attrs["weight_per_meter"] = r_calc.get("weight_per_meter")
                if r_calc.get("weight_per_piece") and not attrs.get("weight_per_piece"):
                    attrs["weight_per_piece"] = r_calc.get("weight_per_piece")
                if attrs.get("is_weight_item") and not attrs.get("theoretical_weight"):
                    attrs["theoretical_weight"] = r_calc.get("weight_per_piece") or r_calc.get("weight_per_meter")

        # Angle calculation
        la = attrs.get("leg_a", getattr(self.instance, "leg_a", None))
        lb = attrs.get("leg_b", getattr(self.instance, "leg_b", None))
        t_ang = attrs.get("sheet_thickness", getattr(self.instance, "sheet_thickness", None)) or attrs.get("wall_thickness", getattr(self.instance, "wall_thickness", None))
        ang_len = attrs.get("tube_length", getattr(self.instance, "tube_length", None)) or attrs.get("sheet_length", getattr(self.instance, "sheet_length", None))
        if la and t_ang and (item_type and "ANG" in item_type.code.upper()):
            a_calc = calculate_angle_weight(leg_a_mm=la, leg_b_mm=lb, thickness_mm=t_ang, length_mm=ang_len, material_or_grade=metal_grade)
            if a_calc.get("is_valid"):
                if not attrs.get("weight_per_meter"):
                    attrs["weight_per_meter"] = a_calc.get("weight_per_meter")
                if a_calc.get("weight_per_piece") and not attrs.get("weight_per_piece"):
                    attrs["weight_per_piece"] = a_calc.get("weight_per_piece")
                if attrs.get("is_weight_item") and not attrs.get("theoretical_weight"):
                    attrs["theoretical_weight"] = a_calc.get("weight_per_piece") or a_calc.get("weight_per_meter")

        # Flat Bar calculation
        from .metal_calc import calculate_flat_weight, calculate_channel_beam_weight
        flat_w = attrs.get("sheet_width", getattr(self.instance, "sheet_width", None)) or la
        flat_t = attrs.get("sheet_thickness", getattr(self.instance, "sheet_thickness", None)) or attrs.get("wall_thickness", getattr(self.instance, "wall_thickness", None))
        flat_len = attrs.get("tube_length", getattr(self.instance, "tube_length", None)) or attrs.get("sheet_length", getattr(self.instance, "sheet_length", None))
        if flat_w and flat_t and (item_type and ("FLAT" in item_type.code.upper() or item_type.code.upper() == "BAR")):
            f_calc = calculate_flat_weight(width_mm=flat_w, thickness_mm=flat_t, length_mm=flat_len, material_or_grade=metal_grade)
            if f_calc.get("is_valid"):
                if not attrs.get("weight_per_meter"):
                    attrs["weight_per_meter"] = f_calc.get("weight_per_meter")
                if f_calc.get("weight_per_piece") and not attrs.get("weight_per_piece"):
                    attrs["weight_per_piece"] = f_calc.get("weight_per_piece")
                if attrs.get("is_weight_item") and not attrs.get("theoretical_weight"):
                    attrs["theoretical_weight"] = f_calc.get("weight_per_piece") or f_calc.get("weight_per_meter")

        # Channel / Beam calculation
        flange_w = la
        web_h = lb
        web_t = attrs.get("web_thickness", getattr(self.instance, "web_thickness", None))
        flange_t = attrs.get("flange_thickness", getattr(self.instance, "flange_thickness", None))
        cb_len = attrs.get("tube_length", getattr(self.instance, "tube_length", None)) or attrs.get("sheet_length", getattr(self.instance, "sheet_length", None))
        if flange_w and web_h and web_t and flange_t and (item_type and ("CHANNEL" in item_type.code.upper() or "BEAM" in item_type.code.upper())):
            cb_calc = calculate_channel_beam_weight(
                flange_width_mm=flange_w,
                web_height_mm=web_h,
                web_thickness_mm=web_t,
                flange_thickness_mm=flange_t,
                length_mm=cb_len,
                material_or_grade=metal_grade,
            )
            if cb_calc.get("is_valid"):
                if not attrs.get("weight_per_meter"):
                    attrs["weight_per_meter"] = cb_calc.get("weight_per_meter")
                if cb_calc.get("weight_per_piece") and not attrs.get("weight_per_piece"):
                    attrs["weight_per_piece"] = cb_calc.get("weight_per_piece")
                if attrs.get("is_weight_item") and not attrs.get("theoretical_weight"):
                    attrs["theoretical_weight"] = cb_calc.get("weight_per_piece") or cb_calc.get("weight_per_meter")

        is_weight_item = attrs.get(
            "is_weight_item",
            self.instance.is_weight_item if self.instance else False,
        )
        theoretical = attrs.get(
            "theoretical_weight",
            self.instance.theoretical_weight if self.instance else None,
        )
        if is_weight_item and not theoretical:
            raise serializers.ValidationError(
                {"theoreticalWeight": ["Required for a weight-tracked item."]}
            )
        return attrs


class ItemStockSerializer(BaseSerializer):
    onHand = QuantityField()
    reserved = QuantityField()
    damaged = QuantityField()
    available = QuantityField()
    status = serializers.CharField()
    byLocation = serializers.ListField(child=serializers.DictField(), required=False)


class ItemSerialSerializer(BaseModelSerializer):
    class Meta:
        model = ItemSerial
        fields = [
            "id", "serial_no", "status", "batch_number", "location",
            "created_at",
        ]


class ItemPartSerializer(BaseModelSerializer):
    """Machine BOM line."""

    partItemId = TenantPrimaryKeyRelatedField(
        source="part_item", queryset=Item.objects.all()
    )
    sku = serializers.CharField(source="part_item.sku", read_only=True)
    name = serializers.CharField(source="part_item.name", read_only=True)
    uom = serializers.CharField(required=False, allow_blank=True, allow_null=True)
    # V2 Phase 2 -- the component's tier, so a BOM shows which lines are
    # bought (raw / spare) and which are made in-house.
    itemKind = serializers.CharField(source="part_item.item_kind", read_only=True)
    costPrice = QuantityField(source="part_item.cost_price", read_only=True)
    lineCost = serializers.SerializerMethodField()
    tier = serializers.SerializerMethodField()

    class Meta:
        model = ItemPart
        fields = [
            "id",
            "partItemId",
            "sku",
            "name",
            "uom",
            "required_qty",
            "itemKind",
            "costPrice",
            "lineCost",
            "tier",
        ]

    def to_representation(self, instance):
        data = super().to_representation(instance)
        if not data.get("uom") and instance.part_item_id:
            data["uom"] = instance.part_item.uom
        return data

    def get_lineCost(self, line):
        if not line.part_item_id:
            return "0.0000"
        cost = (line.required_qty or Decimal("0")) * (line.part_item.cost_price or Decimal("0"))
        return str(cost.quantize(Decimal("0.0001")))

    def get_tier(self, line):
        return tier_for_kind(line.part_item.item_kind) if line.part_item_id else None

    def validate_required_qty(self, value):
        if value is None or value <= 0:
            raise serializers.ValidationError("Must be greater than zero.")
        return value


class BomRevisionSerializer(BaseModelSerializer):
    createdById = serializers.UUIDField(source="created_by_id", read_only=True, allow_null=True)
    createdByName = serializers.CharField(source="created_by.name", read_only=True, allow_null=True)
    estimatedCost = QuantityField(source="estimated_cost", read_only=True)
    createdAt = serializers.DateTimeField(source="created_at", read_only=True)

    class Meta:
        model = BomRevision
        fields = [
            "id",
            "version",
            "lines",
            "estimatedCost",
            "notes",
            "createdById",
            "createdByName",
            "createdAt",
        ]


class CategoryPartSerializer(BaseModelSerializer):
    itemId = TenantPrimaryKeyRelatedField(source="item", queryset=Item.objects.all())
    sku = serializers.CharField(source="item.sku", read_only=True)
    name = serializers.CharField(source="item.name", read_only=True)

    class Meta:
        model = CategoryPart
        fields = ["id", "itemId", "sku", "name", "default_qty"]


class ImportRowsSerializer(BaseSerializer):
    """``POST /{module}/{entity}/import/`` (api.md §12.2).

    ``ImportModal`` parses the CSV in the browser and hands the page an array of
    row objects, so import is a JSON endpoint, not a multipart upload.
    """

    rows = serializers.ListField(child=serializers.DictField(), allow_empty=False)
    dryRun = serializers.BooleanField(required=False, default=False)
