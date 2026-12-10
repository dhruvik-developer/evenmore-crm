"""Masters endpoints (api.md §4)."""
from decimal import Decimal

from django.db import transaction
from django.db.models import Count, DecimalField, F, Q, Sum, Value
from django.db.models.functions import Coalesce
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.response import Response

from apps.core.exceptions import Conflict, NotFound, ValidationFailed
from apps.core.exceptions import PermissionDenied as CorePermissionDenied
from apps.core.money import ZERO, D, round2, round4
from apps.core.numbering import allocate_number
from apps.core.pagination import envelope
from apps.core.viewsets import TenantModelViewSet

from .models import (
    BomRevision,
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
from . import addresses as party_addresses
from . import party_owner

try:
    from apps.inventory import services as stock
except ImportError:
    stock = None
from .serializers import (
    BomRevisionSerializer,
    CategoryPartSerializer,
    ImportRowsSerializer,
    ItemCategorySerializer,
    ItemPartSerializer,
    ItemSerializer,
    ItemSerialSerializer,
    ItemTypeSerializer,
    LocationSerializer,
    MaterialGradeSerializer,
    PartyAddressSerializer,
    PartyContactSerializer,
    PartySerializer,
    UnitSerializer,
)

MONEY = DecimalField(max_digits=18, decimal_places=2)


def money_sum(field, filter=None):
    if filter is not None:
        return Coalesce(Sum(field, filter=filter), Value(Decimal("0.00")), output_field=MONEY)
    return Coalesce(Sum(field), Value(Decimal("0.00")), output_field=MONEY)


# ---------------------------------------------------------------------------
# Parties (api.md §4.1)
# ---------------------------------------------------------------------------
class PartyViewSet(TenantModelViewSet):
    required_feature = "parties_products"
    queryset = Party.objects.select_related("owner").prefetch_related("contacts", "users")
    serializer_class = PartySerializer
    audit_entity_type = "Party"
    audit_label_field = "name"
    search_fields = ["name", "code", "phone", "email", "gstin"]
    ordering_fields = ["name", "code", "balance", "created_at"]
    ordering = ["name"]
    status_field = "status"
    filter_map = {
        "type": "type",
        "state": "place_of_supply",
        "gstTreatment": "gst_treatment",
        "gst_treatment": "gst_treatment",
    }
    default_date_field = "created_at"
    # Names and addresses stay readable to every role -- they fill the party
    # picker on every document screen. Balances, ledgers and documents are
    # financial, and changing a party is the job of whoever trades with it.
    PARTY_FINANCE = ("view_parties", "view_masters", "manage_parties")
    PARTY_MAINTAINERS = ("manage_parties", "manage_masters", "manage_deals")
    permission_map = {
        "read": [],
        "ledger": [PARTY_FINANCE],
        "summary": [PARTY_FINANCE],
        "documents": [PARTY_FINANCE],
        "available_credit": [PARTY_FINANCE],
        "record_funds": [PARTY_MAINTAINERS],
        "portal_login": [PARTY_MAINTAINERS],
        "write": [PARTY_MAINTAINERS],
        # Saved addresses (Sales upgrade §5): readable like the party itself,
        # changed only with the dedicated permission.
        "addresses": [],
        "create_address": ["manage_party_addresses"],
        "address_detail": ["manage_party_addresses"],
        "set_primary_address": ["manage_party_addresses"],
        # The owner picker: staff names only, readable like the party itself.
        "owner_options": [],
    }

    def get_queryset(self):
        qs = super().get_queryset()
        user = getattr(self.request, "user", None)
        if user and getattr(user, "is_authenticated", False):
            if getattr(user, "party_id", None):
                return qs.filter(id=user.party_id)
            if getattr(user, "role", None) and user.role.code == "CU":
                return qs.none()
            qs = party_owner.scope_parties(qs, user)
        return qs

    def filter_queryset(self, queryset):
        queryset = super().filter_queryset(queryset)
        return party_owner.filter_by_owner(
            queryset, self.request.query_params.get("owner"), self.request.user
        )

    def get_serializer(self, *args, **kwargs):
        """Batch the per-row lookups of a party list page (QA 2026-11-26).

        ``availableCredit`` ran the full sales/purchase credit services (4-6
        queries) and ``hasPortalLogin`` a user lookup for every row, which
        made /parties/ and /parties/customers/ take ~3 s. Here the page is
        checked once for which parties have *any* credit source, and portal
        users are fetched in one query; rows with no source skip the service
        call (it would return 0) and read the cached user.
        """
        instance = args[0] if args else kwargs.get("instance")
        if kwargs.get("many") and isinstance(instance, list) and instance:
            self._prime_party_rows(instance)
            context = self.get_serializer_context()
            context["credit_candidates"] = self._credit_candidates(instance)
            kwargs["context"] = context
        return super().get_serializer(*args, **kwargs)

    def _credit_candidates(self, parties):
        try:
            from apps.purchase.models import PaymentOut, VendorAdvance
            from apps.sales.models import PaymentIn, SalesReturn
            from apps.accounting.services import _party_opening_balance
        except ImportError:
            # Sales/purchase/accounting removed in the CRM-only build:
            # no credit sources exist, so no party is a candidate.
            return {"customer": set(), "vendor": set()}

        client_id = self.request.client_id
        ids = [p.id for p in parties]
        customer_ids = set(
            PaymentIn.objects.filter(
                client_id=client_id, party_id__in=ids, payment_type="WITH_BILL",
                status="Active", deleted_at__isnull=True,
            ).values_list("party_id", flat=True)
        ) | set(
            SalesReturn.objects.filter(
                client_id=client_id, party_id__in=ids, status="Posted",
                deleted_at__isnull=True, is_split_adjustment=False,
            ).values_list("party_id", flat=True)
        )
        vendor_ids = set(
            PaymentOut.objects.filter(
                client_id=client_id, party_id__in=ids, status="Active", deleted_at__isnull=True,
            ).values_list("party_id", flat=True)
        ) | set(
            VendorAdvance.objects.filter(
                client_id=client_id, party_id__in=ids, deleted_at__isnull=True,
            ).exclude(status__in=["Cancelled", "Reconciled"]).values_list("party_id", flat=True)
        )
        from apps.accounting.services import _party_opening_balance

        for p in parties:
            signed = _party_opening_balance(p)
            if signed < 0:
                customer_ids.add(p.id)
            if signed > 0:
                vendor_ids.add(p.id)
        return {"customer": customer_ids, "vendor": vendor_ids}

    def _prime_party_rows(self, parties):
        """Resolve every row's portal user in one query (see PartySerializer._get_portal_user)."""
        from apps.accounts.models import User

        ids = [p.id for p in parties]
        # Linked logins only -- an email match may be another customer's
        # login (owner decision 6).
        users = list(
            User.objects.filter(
                client_id=self.request.client_id, deleted_at__isnull=True, party_id__in=ids
            ).order_by("created_at")
        )
        by_party = {}
        for u in users:
            by_party.setdefault(u.party_id, u)
        for p in parties:
            p._cached_portal_user = by_party.get(p.id)

    def get_aggregates(self, queryset):
        rows = queryset.aggregate(
            total=Count("id"),
            customers=Count("id", filter=Q(type__in=["Customer", "Both"])),
            vendors=Count("id", filter=Q(type__in=["Vendor", "Both"])),
            receivable=money_sum("balance", filter=Q(type__in=["Customer", "Both"], balance__gt=0)),
            payable=money_sum("balance", filter=Q(type__in=["Vendor", "Both"], balance__lt=0)),
        )
        return rows

    def create_defaults(self):
        defaults = super().create_defaults()
        return defaults

    def check_delete_allowed(self, instance):
        if instance.balance and instance.balance != Decimal("0.00"):
            from apps.core.exceptions import Conflict
            raise Conflict(
                f"Cannot delete party '{instance.name}' with a non-zero balance ({instance.balance}).",
                code="PARTY_HAS_BALANCE",
            )
        try:
            from apps.sales.models import SalesInvoice, SalesOrder, PaymentIn
            from apps.purchase.models import PurchaseBill, PurchaseOrder, PaymentOut
        except ImportError:
            return  # sales/purchase removed in CRM-only build: no linked transactions
        client_id = instance.client_id
        if (
            SalesInvoice.objects.filter(party=instance, client_id=client_id, deleted_at__isnull=True).exists()
            or PurchaseBill.objects.filter(party=instance, client_id=client_id, deleted_at__isnull=True).exists()
            or PaymentIn.objects.filter(party=instance, client_id=client_id, deleted_at__isnull=True).exists()
            or PaymentOut.objects.filter(party=instance, client_id=client_id, deleted_at__isnull=True).exists()
            or SalesOrder.objects.filter(party=instance, client_id=client_id, deleted_at__isnull=True).exists()
            or PurchaseOrder.objects.filter(party=instance, client_id=client_id, deleted_at__isnull=True).exists()
        ):
            from apps.core.exceptions import Conflict
            raise Conflict(
                f"Cannot delete party '{instance.name}' because linked transactions exist.",
                code="PARTY_HAS_TRANSACTIONS",
            )

    def perform_create(self, serializer):
        # The server owns the party code (api.md §1.7): the client must never
        # invent one, and a collision on a hand-typed code is a support ticket.
        code = serializer.validated_data.get("code")
        if not code or str(code).startswith("PARTY-"):
            series = "VEND" if serializer.validated_data.get("type") == "Vendor" else "CUST"
            serializer.validated_data["code"] = allocate_number(
                self.request.user.client, series
            )
        party_owner.apply_owner_rules(serializer, self.request.user)
        party = serializer.save(**self.create_defaults())
        try:
            from apps.accounting.services import recalculate_party_balance
            recalculate_party_balance(self.request.client_id, party)
        except ImportError:
            pass  # accounting removed in CRM-only build: balance stays as stored
        party.refresh_from_db()
        # Mirror the master address into the address book (never the reverse).
        party_addresses.sync_party_mirror_addresses(party, user=self.request.user)
        return party

    def perform_update(self, serializer):
        party_owner.apply_owner_rules(serializer, self.request.user, instance=serializer.instance)
        party = serializer.save(**self.create_defaults())
        try:
            from apps.accounting.services import recalculate_party_balance
            recalculate_party_balance(self.request.client_id, party)
        except ImportError:
            pass  # accounting removed in CRM-only build: balance stays as stored
        party.refresh_from_db()
        # Mirror the master address into the address book (never the reverse).
        party_addresses.sync_party_mirror_addresses(party, user=self.request.user)
        return party

    @action(detail=False, methods=["get"])
    def customers(self, request):
        """``type in (Customer, Both)``."""
        queryset = self.filter_queryset(self.get_queryset()).filter(
            type__in=["Customer", "Both"]
        )
        page = self.paginate_queryset(queryset)
        return self.get_paginated_response(self.get_serializer(page, many=True).data)

    @action(detail=False, methods=["get"])
    def vendors(self, request):
        queryset = self.filter_queryset(self.get_queryset()).filter(
            type__in=["Vendor", "Both"]
        )
        page = self.paginate_queryset(queryset)
        return self.get_paginated_response(self.get_serializer(page, many=True).data)

    @action(detail=False, methods=["get"], url_path="owner-options")
    def owner_options(self, request):
        """``GET /parties/owner-options/`` -- who a customer can be assigned to.

        Active staff logins (no customer-portal users), plus whether the caller
        may assign customers to someone other than themselves. Served here
        rather than from ``/admin/users/`` because that list needs
        ``view_staff``, which most people who maintain parties do not hold.
        """
        return Response(party_owner.owner_options(request.user))

    @action(detail=True, methods=["post"], url_path="portal-login")
    def portal_login(self, request, pk=None):
        """Create or update customer portal login credentials for this party."""
        from rest_framework.exceptions import ValidationError
        party = self.get_object()
        email = (request.data.get("email") or party.email or "").strip().lower()
        if not email:
            raise ValidationError({"email": "Email address is required for customer portal login."})
        password = (request.data.get("password") or "").strip()
        if not password:
            raise ValidationError({"password": "Password is required."})
        if len(password) < 8:
            raise ValidationError({"password": "Password must be at least 8 characters."})

        if email != (party.email or "").lower():
            party.email = email
            party.save(update_fields=["email"])

        serializer = self.get_serializer(party)
        user = serializer._sync_portal_user(party, True, password)
        return Response({
            "success": True,
            "message": f"Customer portal login configured and credentials emailed to {email}",
            "userId": str(user.id),
            "email": user.email,
        })

    @action(detail=True, methods=["get"])
    def ledger(self, request, pk=None):
        """``GET /parties/{id}/ledger/`` -- replaces getCustomerLedger / getVendorLedger."""
        from apps.accounting.services import party_ledger

        self.get_object()
        return Response(
            party_ledger(
                request.client_id,
                pk,
                date_from=request.query_params.get("date_from"),
                date_to=request.query_params.get("date_to"),
            )
        )

    @action(detail=True, methods=["get"])
    def summary(self, request, pk=None):
        """``GET /parties/{id}/summary/`` -- the Customer / Vendor 360 drawer."""
        party = self.get_object()

        if party.type == "Vendor":
            from apps.purchase.models import PaymentOut, PurchaseBill, PurchaseOrder
            from apps.purchase import services as purchase_services

            orders = PurchaseOrder.objects.filter(
                client_id=request.client_id, party=party, deleted_at__isnull=True
            ).exclude(status="Cancelled")
            bills = PurchaseBill.objects.filter(
                client_id=request.client_id, party=party, deleted_at__isnull=True
            ).exclude(status__in=["Cancelled", "Draft"])

            bill_rows = bills.aggregate(
                lifetime=money_sum("total"), paid=money_sum("amount_paid"), count=Count("id")
            )
            payments_out = PaymentOut.objects.filter(
                client_id=request.client_id, party=party, status="Active", deleted_at__isnull=True
            )
            total_disbursed = payments_out.aggregate(s=money_sum("amount"))["s"] or Decimal("0")
            bill_list = list(bills)
            total_outstanding = round2(sum((b.balance_due for b in bill_list), ZERO))
            open_bills_count = sum(1 for b in bill_list if b.balance_due > Decimal("0.01"))
            adv_info = purchase_services.vendor_advance_balance(request.client_id, party.id)

            last_order = orders.order_by("-doc_date").values_list("doc_date", flat=True).first()
            last_bill = bills.order_by("-doc_date").values_list("doc_date", flat=True).first()

            return Response(
                {
                    "partyId": str(party.id),
                    "name": party.name,
                    "balance": round2(party.balance),
                    "availableCredit": adv_info["advanceBalance"],
                    "creditLimit": round2(party.credit_limit) if party.credit_limit else None,
                    "outstanding": total_outstanding,
                    "lifetimeValue": round2(bill_rows["lifetime"]),
                    "formalAmountReceived": total_disbursed,
                    "cashAmountReceived": Decimal("0"),
                    "totalReceived": total_disbursed,
                    "openOrders": orders.exclude(status__in=["Completed", "Cancelled"]).count(),
                    "openInvoices": open_bills_count,
                    "totalInvoices": bill_rows["count"],
                    "lastOrderDate": last_order,
                    "lastInvoiceDate": last_bill,
                    "unallocatedAdvance": adv_info["advanceBalance"],
                    "pmsAdvancePaymentPercentage": float(party.pms_advance_payment_percentage or 0),
                }
            )

        from apps.sales.models import PaymentIn, SalesInvoice, SalesOrder

        orders = SalesOrder.objects.filter(
            client_id=request.client_id, party=party, deleted_at__isnull=True
        ).exclude(stage="Cancelled")
        invoices = SalesInvoice.objects.filter(
            client_id=request.client_id, party=party, deleted_at__isnull=True
        ).exclude(status__in=["Cancelled", "Draft"])

        invoice_rows = invoices.aggregate(
            lifetime=money_sum("total"), paid=money_sum("amount_paid"), count=Count("id")
        )
        from apps.sales.models import CashPaymentReceipt

        formal_received = PaymentIn.objects.filter(
            client_id=request.client_id, party=party, status="Active", deleted_at__isnull=True
        ).exclude(payment_type="WITHOUT_BILL").aggregate(s=money_sum("amount"))["s"] or Decimal("0")

        cash_received = CashPaymentReceipt.objects.filter(
            client_id=request.client_id, party=party, deleted_at__isnull=True
        ).exclude(status__in=["CANCELLED", "VOIDED"]).aggregate(s=money_sum("amount"))["s"] or Decimal("0")

        total_received = round2(formal_received + cash_received)

        invoice_list = list(invoices)
        total_outstanding = round2(sum((inv.balance_due for inv in invoice_list), ZERO))
        open_invoices_count = sum(1 for inv in invoice_list if inv.balance_due > Decimal("0.01"))

        advance = PaymentIn.objects.filter(
            client_id=request.client_id, party=party, status="Active", deleted_at__isnull=True
        ).aggregate(
            amount=money_sum("amount"), allocated=money_sum("allocated_amount")
        )

        last_order = orders.order_by("-doc_date").values_list("doc_date", flat=True).first()
        last_invoice = (
            invoices.order_by("-doc_date").values_list("doc_date", flat=True).first()
        )

        from apps.sales.services import get_party_available_credit
        available_credit = get_party_available_credit(request.client_id, party.id)

        return Response(
            {
                "partyId": str(party.id),
                "name": party.name,
                "balance": round2(party.balance),
                "availableCredit": available_credit,
                "creditLimit": round2(party.credit_limit) if party.credit_limit else None,
                "outstanding": total_outstanding,
                "lifetimeValue": round2(invoice_rows["lifetime"]),
                "formalAmountReceived": round2(formal_received),
                "cashAmountReceived": round2(cash_received),
                "totalReceived": total_received,
                "openOrders": orders.exclude(stage__in=["Invoiced", "Delivered"]).count(),
                "openInvoices": open_invoices_count,
                "totalInvoices": invoice_rows["count"],
                "lastOrderDate": last_order,
                "lastInvoiceDate": last_invoice,
                "unallocatedAdvance": round2(
                    max(advance["amount"] - advance["allocated"], ZERO)
                ),
                "pmsAdvancePaymentPercentage": float(party.pms_advance_payment_percentage or 0),
            }
        )

    @action(detail=True, methods=["get"], url_path="available-credit")
    def available_credit(self, request, pk=None):
        """``GET /parties/{id}/available-credit/`` -- detailed available credit sources."""
        from apps.sales.services import get_party_available_credit, get_party_available_credit_sources
        party = self.get_object()
        sources = get_party_available_credit_sources(request.client_id, party.id)
        total = get_party_available_credit(request.client_id, party.id)
        clean_sources = [
            {
                "type": s["type"],
                "sourceId": str(s["id"]),
                "reference": s["reference"],
                "docDate": s["date"],
                "originalCredit": s["original_credit"],
                "allocatedCredit": s["allocated_credit"],
                "unusedCredit": s["unused_credit"],
            }
            for s in sources
        ]
        return Response({
            "partyId": str(party.id),
            "partyName": party.name,
            "availableCredit": total,
            "sources": clean_sources,
        })

    @action(detail=True, methods=["post"], url_path="record-funds")
    @transaction.atomic
    def record_funds(self, request, pk=None):
        """Record dual-stream funds (Formal With-Bill and/or Cash Without-Bill)."""
        from apps.sales.models import CashPaymentReceipt, PaymentIn, SalesInvoice
        from apps.sales import services as sales_services
        from apps.core.numbering import allocate_number
        from apps.accounting.models import BankAccount
        from apps.accounting import services as acct_services
        from django.utils import timezone

        party = self.get_object()

        is_vendor = (
            party.type == "Vendor"
            or request.data.get("fundType") == "vendor"
            or request.data.get("direction") == "out"
        )

        raw_formal = request.data.get("formalAmount")
        raw_cash = request.data.get("cashAmount")

        try:
            formal_amount = Decimal(str(raw_formal or "0.00"))
        except (ValueError, TypeError, Exception):
            raise ValidationFailed("Invalid formal amount.", field_errors={"formalAmount": ["Must be a valid decimal number."]})

        try:
            cash_amount = Decimal(str(raw_cash or "0.00"))
        except (ValueError, TypeError, Exception):
            raise ValidationFailed("Invalid cash amount.", field_errors={"cashAmount": ["Must be a valid decimal number."]})

        if formal_amount < Decimal("0.00"):
            raise ValidationFailed("Formal amount cannot be negative.", field_errors={"formalAmount": ["Cannot be negative."]})

        if cash_amount < Decimal("0.00"):
            raise ValidationFailed("Cash amount cannot be negative.", field_errors={"cashAmount": ["Cannot be negative."]})

        if formal_amount == Decimal("0.00") and cash_amount == Decimal("0.00"):
            raise ValidationFailed(
                "At least one amount (formal or cash) must be greater than zero.",
                field_errors={"formalAmount": ["Either formal amount or cash amount is required."]}
            )

        from datetime import date as dt_date, datetime as dt_datetime
        raw_date = request.data.get("paymentDate")
        if raw_date:
            if isinstance(raw_date, str):
                try:
                    payment_date = dt_datetime.strptime(raw_date, "%Y-%m-%d").date()
                except ValueError:
                    try:
                        payment_date = dt_datetime.strptime(raw_date, "%d-%m-%Y").date()
                    except ValueError:
                        payment_date = timezone.localdate()
            elif isinstance(raw_date, dt_date):
                payment_date = raw_date
            else:
                payment_date = timezone.localdate()
        else:
            payment_date = timezone.localdate()
        formal_mode = request.data.get("formalMode") or "Bank Transfer"
        cash_mode = request.data.get("cashMode") or "Cash"
        formal_ref = request.data.get("formalReference")
        cash_ref = request.data.get("cashReference")
        invoice_id = request.data.get("invoiceId") or request.data.get("billId")
        description = request.data.get("description") or ("Vendor advance payment" if is_vendor else "Party funds deposit")
        notes = request.data.get("notes") or ""

        auto_allocate = request.data.get("autoAllocate", True)
        if isinstance(auto_allocate, str):
            auto_allocate = auto_allocate.lower() in ("true", "1", "yes")

        formal_payment = None
        cash_receipt = None

        if is_vendor:
            from apps.purchase.models import PaymentOut, PurchaseBill
            from apps.purchase import services as purchase_services

            bill = None
            if invoice_id:
                bill = PurchaseBill.objects.filter(
                    pk=invoice_id, client_id=request.client_id, deleted_at__isnull=True
                ).first()
                if not bill:
                    raise NotFound("That purchase bill no longer exists.")
                if bill.party_id != party.id:
                    raise ValidationFailed("Purchase bill does not belong to this vendor.")

            formal_allocations = None
            if formal_amount > Decimal("0.00"):
                bank_account = (
                    BankAccount.objects.filter(
                        client_id=request.client_id, is_default=True, is_active=True, deleted_at__isnull=True
                    ).first()
                    or BankAccount.objects.filter(
                        client_id=request.client_id, is_active=True, deleted_at__isnull=True
                    ).first()
                    or BankAccount.objects.filter(
                        client_id=request.client_id, deleted_at__isnull=True
                    ).first()
                )

                if bill:
                    already = round2(purchase_services.allocated_to(request.client_id, "PurchaseBill", bill.id))
                    bill_due = max(ZERO, round2(Decimal(bill.total) - already))
                    target_alloc = min(formal_amount, bill_due)
                    if target_alloc > Decimal("0.00"):
                        formal_allocations = [{"billId": bill.id, "amount": target_alloc}]
                    else:
                        formal_allocations = []
                elif auto_allocate:
                    open_bills = PurchaseBill.objects.filter(
                        client_id=request.client_id, party=party, deleted_at__isnull=True
                    ).exclude(status__in=["Cancelled", "Draft", "Paid"]).order_by("doc_date", "created_at")
                    formal_allocations = []
                    rem = formal_amount
                    for b in open_bills:
                        if rem <= Decimal("0.00"):
                            break
                        already = round2(purchase_services.allocated_to(request.client_id, "PurchaseBill", b.id))
                        due = max(ZERO, round2(Decimal(b.total) - already))
                        if due > Decimal("0.01"):
                            alloc_amt = min(rem, due)
                            formal_allocations.append({"billId": b.id, "amount": alloc_amt})
                            rem -= alloc_amt

                formal_payment = purchase_services.record_payment_out(
                    client=request.user.client,
                    party=party,
                    amount=formal_amount,
                    payment_date=payment_date,
                    mode=formal_mode,
                    bank_account=bank_account,
                    reference_number=formal_ref,
                    bill=bill if (bill and not formal_allocations) else None,
                    allocations=formal_allocations,
                    notes=notes or description,
                    user=request.user,
                )

            if cash_amount > Decimal("0.00"):
                cash_receipt = purchase_services.record_payment_out(
                    client=request.user.client,
                    party=party,
                    amount=cash_amount,
                    payment_date=payment_date,
                    mode="Cash",
                    bank_account=None,
                    reference_number=cash_ref,
                    bill=bill if (bill and not formal_allocations) else None,
                    notes=notes or description,
                    user=request.user,
                )

            party.refresh_from_db()
            acct_services.recalculate_party_balance(request.client_id, party)
            party.refresh_from_db()

            adv_info = purchase_services.vendor_advance_balance(request.client_id, party.id)
            available_credit = adv_info["advanceBalance"]

            open_docs_due = round2(sum(
                (b.balance_due for b in PurchaseBill.objects.filter(
                    client_id=request.client_id, party=party, deleted_at__isnull=True
                ).exclude(status__in=["Cancelled", "Draft"])),
                ZERO,
            ))
        else:
            invoice = None
            if invoice_id:
                invoice = SalesInvoice.objects.filter(
                    pk=invoice_id, client_id=request.client_id, deleted_at__isnull=True
                ).first()
                if not invoice:
                    raise NotFound("That invoice no longer exists.")
                if invoice.party_id != party.id:
                    raise ValidationFailed("Invoice does not belong to this party.")

            formal_allocations = None
            if formal_amount > Decimal("0.00"):
                bank_account = BankAccount.objects.filter(
                    client_id=request.client_id, is_default=True, deleted_at__isnull=True
                ).first()

                if invoice:
                    target_alloc = min(formal_amount, invoice.balance_due)
                    if target_alloc > Decimal("0.00"):
                        formal_allocations = [{"invoiceId": invoice.id, "amount": target_alloc}]
                    else:
                        formal_allocations = []
                elif auto_allocate:
                    open_invs = SalesInvoice.objects.filter(
                        client_id=request.client_id, party=party, deleted_at__isnull=True
                    ).exclude(status__in=["Cancelled", "Draft"]).order_by("doc_date", "created_at")
                    formal_allocations = []
                    rem = formal_amount
                    for inv in open_invs:
                        if rem <= Decimal("0.00"):
                            break
                        due = inv.balance_due
                        if due > Decimal("0.01"):
                            alloc_amt = min(rem, due)
                            formal_allocations.append({"invoiceId": inv.id, "amount": alloc_amt})
                            rem -= alloc_amt

                formal_payment = sales_services.record_payment_in(
                    client=request.user.client,
                    party=party,
                    amount=formal_amount,
                    payment_date=payment_date,
                    mode=formal_mode,
                    payment_type="WITH_BILL",
                    bank_account=bank_account,
                    reference_number=formal_ref,
                    description=description,
                    notes=notes,
                    invoice=invoice if (invoice and not formal_allocations) else None,
                    allocations=formal_allocations,
                    user=request.user,
                )

            if cash_amount > Decimal("0.00"):
                cash_payment = sales_services.record_payment_in(
                    client=request.user.client,
                    party=party,
                    amount=cash_amount,
                    payment_date=payment_date,
                    mode=cash_mode,
                    payment_type="WITHOUT_BILL",
                    reference_number=cash_ref,
                    description=description or "Without-Bill Cash Payment",
                    notes=notes,
                    invoice=invoice,
                    user=request.user,
                )
                cash_receipt = (
                    getattr(cash_payment, "cash_receipt", None)
                    or CashPaymentReceipt.objects.filter(payment=cash_payment).first()
                )

            party.refresh_from_db()
            acct_services.recalculate_party_balance(request.client_id, party)
            party.refresh_from_db()

            from apps.sales.services import get_party_available_credit
            available_credit = get_party_available_credit(request.client_id, party.id)

            open_docs_due = round2(sum(
                (inv.balance_due for inv in SalesInvoice.objects.filter(
                    client_id=request.client_id, party=party, deleted_at__isnull=True
                ).exclude(status__in=["Cancelled", "Draft"])),
                ZERO,
            ))

        formal_data = None
        if formal_payment:
            formal_data = {
                "id": str(formal_payment.id),
                "paymentNumber": formal_payment.payment_number,
                "amount": float(formal_payment.amount),
                "mode": formal_payment.mode,
                "referenceNumber": formal_payment.reference_number,
                "paymentDate": str(formal_payment.payment_date),
                "vendorId": str(party.id) if is_vendor else None,
                "partyId": str(party.id),
                "customerId": str(party.id) if not is_vendor else None,
                "vendor": party.name if is_vendor else None,
                "customer": party.name if not is_vendor else None,
                "partyName": party.name,
                "paymentType": "Advance" if (is_vendor and not formal_allocations) else ("WITH_BILL" if not is_vendor else "Final"),
                "advanceApplied": False,
                "unallocatedAmount": float(formal_payment.amount) if (is_vendor and not formal_allocations) else 0.0,
                "allocatedAmount": float(getattr(formal_payment, "allocated_amount", 0) or 0),
            }

        cash_data = None
        if cash_receipt:
            cash_data = {
                "id": str(cash_receipt.id),
                "receiptNumber": getattr(cash_receipt, "receipt_number", getattr(cash_receipt, "payment_number", None)),
                "paymentNumber": getattr(cash_receipt, "payment_number", None),
                "amount": float(cash_receipt.amount),
                "mode": cash_receipt.mode,
                "referenceNumber": cash_receipt.reference_number,
                "paymentDate": str(cash_receipt.payment_date),
                "vendorId": str(party.id) if is_vendor else None,
                "partyId": str(party.id),
                "customerId": str(party.id) if not is_vendor else None,
                "vendor": party.name if is_vendor else None,
                "customer": party.name if not is_vendor else None,
                "partyName": party.name,
                "paymentType": "Advance" if (is_vendor and not formal_allocations) else "WITHOUT_BILL",
                "advanceApplied": False,
                "unallocatedAmount": float(cash_receipt.amount) if (is_vendor and not formal_allocations) else 0.0,
            }

        total_recorded = round2(formal_amount + cash_amount)

        return Response(
            {
                "partyId": str(party.id),
                "partyName": party.name,
                "partyType": party.type,
                "currentBalance": float(party.balance),
                "balance": float(party.balance),
                "remainingDue": float(open_docs_due),
                "availableCredit": float(available_credit),
                "formalPayment": formal_data,
                "cashPayment": cash_data,
                "totalRecorded": float(total_recorded),
            },
            status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=["get"])
    def documents(self, request, pk=None):
        """``GET /parties/{id}/documents/`` -- every document referencing the
        party, newest first. Replaces ``RelatedDocumentsCard``'s scan of the
        whole context (api-integration.md §9.1.3)."""
        from apps.purchase.models import PaymentOut, PurchaseBill, PurchaseOrder, VendorAdvance
        from apps.sales.models import (
            CashPaymentReceipt,
            DeliveryChallan,
            PaymentIn,
            Quotation,
            SalesInvoice,
            SalesOrder,
        )

        self.get_object()
        rows = []
        sources = [
            ("Quotation", Quotation, "quotation_number", "status", "doc_date"),
            ("SalesOrder", SalesOrder, "order_number", "stage", "doc_date"),
            ("DeliveryChallan", DeliveryChallan, "challan_number", "status", "doc_date"),
            ("SalesInvoice", SalesInvoice, "invoice_number", "status", "doc_date"),
            ("PurchaseOrder", PurchaseOrder, "po_number", "status", "doc_date"),
            ("PurchaseBill", PurchaseBill, "bill_number", "status", "doc_date"),
            ("PaymentIn", PaymentIn, "payment_number", "status", "payment_date"),
            ("PaymentOut", PaymentOut, "payment_number", "status", "payment_date"),
            ("VendorAdvance", VendorAdvance, "advance_number", "status", "advance_date"),
            ("CashPaymentReceipt", CashPaymentReceipt, "receipt_number", "status", "payment_date"),
        ]
        for label, model, number_field, status_field, date_field in sources:
            for row in model.objects.filter(
                client_id=request.client_id, party_id=pk, deleted_at__isnull=True
            ).order_by(f"-{date_field}")[:50]:
                amount_val = getattr(row, "total", None)
                if amount_val is None:
                    amount_val = getattr(row, "amount", Decimal("0"))
                rows.append(
                    {
                        "documentType": label,
                        "id": str(row.id),
                        "number": getattr(row, number_field),
                        "date": getattr(row, date_field),
                        "status": getattr(row, status_field),
                        "total": round2(amount_val),
                    }
                )
        rows.sort(key=lambda row: (row["date"] is None, row["date"]), reverse=True)
        return Response(envelope(rows))

    @action(detail=True, methods=["get", "post"], url_path="contacts")
    def contacts(self, request, pk=None):
        party = self.get_object()
        if request.method == "GET":
            rows = party.contacts.filter(deleted_at__isnull=True)
            return Response(envelope(PartyContactSerializer(rows, many=True).data))

        serializer = PartyContactSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        contact = serializer.save(client_id=request.client_id, party=party)
        return Response(
            PartyContactSerializer(contact).data, status=status.HTTP_201_CREATED
        )

    @action(
        detail=True, methods=["patch", "delete"], url_path=r"contacts/(?P<contact_id>[^/.]+)"
    )
    def contact_detail(self, request, pk=None, contact_id=None):
        party = self.get_object()
        contact = party.contacts.filter(pk=contact_id, deleted_at__isnull=True).first()
        if contact is None:
            raise NotFound("That contact no longer exists.")

        if request.method == "DELETE":
            contact.soft_delete(request.user)
            return Response(status=status.HTTP_204_NO_CONTENT)

        serializer = PartyContactSerializer(contact, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)

    # -- saved addresses (Sales upgrade §5) ---------------------------------
    @action(detail=True, methods=["get"], url_path="addresses")
    def addresses(self, request, pk=None):
        party = self.get_object()
        rows = PartyAddress.objects.filter(
            client_id=request.client_id, party=party, deleted_at__isnull=True
        )
        if not rows.exists():
            # Parties created outside the API (bulk import, seeders) get their
            # master address mirrored on first read. Idempotent.
            party_addresses.sync_party_mirror_addresses(party)
        return Response(envelope(PartyAddressSerializer(rows, many=True).data))

    @addresses.mapping.post
    @transaction.atomic
    def create_address(self, request, pk=None):
        party = self.get_object()
        serializer = PartyAddressSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        make_primary = bool(request.data.get("isPrimary") or request.data.get("is_primary"))
        row = serializer.save(
            client_id=request.client_id, party=party, source=PartyAddress.SOURCE_SAVED,
            created_by=request.user, updated_by=request.user,
        )
        if make_primary:
            party_addresses.set_primary(row)
        else:
            party_addresses.ensure_primary(party)
        row.refresh_from_db()
        self.write_audit("update", party, description=f"Saved address added: {row}")
        return Response(PartyAddressSerializer(row).data, status=status.HTTP_201_CREATED)

    def _address_or_404(self, party, address_id):
        row = PartyAddress.objects.filter(
            client_id=self.request.client_id, party=party, pk=address_id, deleted_at__isnull=True
        ).first() if address_id else None
        if row is None:
            raise NotFound("That address no longer exists.")
        return row

    @action(
        detail=True, methods=["patch", "delete"], url_path=r"addresses/(?P<address_id>[0-9a-fA-F-]{36})"
    )
    @transaction.atomic
    def address_detail(self, request, pk=None, address_id=None):
        party = self.get_object()
        row = self._address_or_404(party, address_id)
        if row.is_registered:
            raise Conflict(
                "This address mirrors the party master. Edit the party to change it.",
                code="PARTY_ADDRESS_READ_ONLY",
            )
        if request.method == "DELETE":
            was_primary = row.is_primary
            row.is_primary = False
            row.save(update_fields=["is_primary", "updated_at"])
            row.soft_delete(request.user)
            if was_primary:
                party_addresses.ensure_primary(party)
            self.write_audit("update", party, description=f"Saved address removed: {row}")
            return Response(status=status.HTTP_204_NO_CONTENT)

        serializer = PartyAddressSerializer(row, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        row = serializer.save(updated_by=request.user)
        self.write_audit("update", party, description=f"Saved address edited: {row}")
        return Response(PartyAddressSerializer(row).data)

    @action(
        detail=True, methods=["post"],
        url_path=r"addresses/(?P<address_id>[0-9a-fA-F-]{36})/set-primary",
    )
    def set_primary_address(self, request, pk=None, address_id=None):
        party = self.get_object()
        row = party_addresses.set_primary(self._address_or_404(party, address_id))
        self.write_audit("update", party, description=f"Default delivery address set: {row}")
        return Response(PartyAddressSerializer(row).data)

    @action(detail=False, methods=["post"], url_path="import")
    def bulk_import(self, request):
        """``POST /parties/import/`` -- returns per-row errors (api.md §12.2)."""
        serializer = ImportRowsSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(
            _import_rows(
                request,
                serializer.validated_data["rows"],
                serializer.validated_data["dryRun"],
                PartySerializer,
                Party,
                required=["name"],
                # A sales person may only update customers they can see, and
                # the same owner rules as the party form apply to every row.
                queryset=party_owner.scope_parties(Party.objects.all(), request.user),
                before_save=lambda ser, inst: party_owner.apply_owner_rules(
                    ser, request.user, instance=inst
                ),
            )
        )

    @action(detail=False, methods=["get"], url_path="import-template")
    def import_template(self, request):
        return Response(
            {
                "headers": [
                    "name", "type", "phone", "email", "gstin", "gstTreatment",
                    "placeOfSupply", "creditLimit", "paymentTerms", "openingBalance",
                ],
                "sampleRow": [
                    "Acme Corp", "Customer", "9876543210", "ops@acme.com",
                    "24AABCA1234A1ZP", "Registered Business", "Gujarat", "500000",
                    "Net 30", "0",
                ],
            }
        )


# ---------------------------------------------------------------------------
# Items (api.md §4.2)
# ---------------------------------------------------------------------------
class ItemViewSet(TenantModelViewSet):
    required_feature = "parties_products"
    queryset = Item.objects.select_related("category", "vendor", "default_location", "image_file")
    serializer_class = ItemSerializer
    audit_entity_type = "Item"
    audit_label_field = "sku"
    search_fields = ["name", "sku", "description", "hsn_code"]
    ordering_fields = ["name", "sku", "cost_price", "selling_price", "created_at"]
    ordering = ["name"]
    status_field = "lifecycle_status"
    filter_map = {
        "itemKind": "item_kind",
        "item_kind": "item_kind",
        "itemType": "item_type_id",
        "itemTypeId": "item_type_id",
        "item_type_id": "item_type_id",
        "gradeId": "grade_id",
        "grade_id": "grade_id",
        "categoryId": "category_id",
        "category_id": "category_id",
        "location": "default_location_id",
        "lifecycleStatus": "lifecycle_status",
        "trackingMode": "tracking_mode",
        "vendorId": "vendor_id",
    }
    # The per-item movement ledger is the same data `/inventory/movements/` gates.
    permission_map = {
        "read": [("view_inventory", "view_masters", "view_lead")],
        "write": [("manage_items", "edit_inventory")],
        "movements": ["view_inventory"],
        # V2 Phase 2 -- BOM writes need the BOM permission on top of the
        # item-edit gate (``parts`` / ``part_detail`` check it per method).
        "copy_bom": [("manage_items", "edit_inventory"), "manage_bom"],
    }

    def filter_queryset(self, queryset):
        queryset = super().filter_queryset(queryset)
        # V2 Phase 2 -- ``?tier=in_house_part`` (or 1-4) narrows to the kinds
        # that make up that tier, legacy kinds included.
        tiers = [t for t in self.request.query_params.getlist("tier") if t]
        if tiers:
            from .models import kinds_for_tier

            kinds = [kind for tier in tiers for kind in kinds_for_tier(tier)]
            queryset = queryset.filter(item_kind__in=kinds)
        # `?lowStock=true` and `?status=` filter on derived values, so they are
        # applied after annotation rather than in SQL.
        return queryset

    def list(self, request, *args, **kwargs):
        queryset = self.filter_queryset(self.get_queryset())
        page = self.paginate_queryset(queryset)
        if stock:
            items = stock.annotate_items_with_stock(request.client_id, page)
        else:
            items = page if page is not None else list(queryset)

        low_stock = request.query_params.get("lowStock") == "true"
        status_filter = request.query_params.getlist("stockStatus")
        if low_stock:
            items = [item for item in items if getattr(item, "stock_status", None) in ("Low Stock", "Critical")]
        if status_filter:
            items = [item for item in items if getattr(item, "stock_status", None) in status_filter]

        return self.get_paginated_response(self.get_serializer(items, many=True).data)

    def retrieve(self, request, *args, **kwargs):
        item = self.get_object()
        if stock:
            stock.annotate_items_with_stock(request.client_id, [item])
        data = self.get_serializer(item).data
        data["bom"] = ItemPartSerializer(
            item.bom_lines.filter(deleted_at__isnull=True).select_related("part_item"),
            many=True,
        ).data
        return Response(data)

    def get_aggregates(self, queryset):
        """KPI tiles computed in the database, never by fetching rows (db.md §15)."""
        rows = queryset.aggregate(total=Count("id"))
        try:
            from apps.inventory.models import StockBalance
        except ImportError:
            return {
                "totalItems": rows["total"],
                "totalOnHand": Decimal("0.0000"),
                "inventoryValue": Decimal("0.00"),
            }
        balances = StockBalance.objects.filter(
            client_id=self.get_client_id(),
            item__in=queryset.values("id"),
            deleted_at__isnull=True,
        ).aggregate(
            onHand=Coalesce(
                Sum("on_hand"), Value(Decimal("0.0000")),
                output_field=DecimalField(max_digits=18, decimal_places=4),
            ),
            value=money_sum("inward_value"),
        )
        return {
            "totalItems": rows["total"],
            "totalOnHand": balances["onHand"],
            "inventoryValue": balances["value"],
        }

    def perform_create(self, serializer):
        """api.md §4.2 -- the server resolves ``hsnCode`` from the category and
        returns it, rather than the frontend's hardcoded steel-family map."""
        from apps.core.views import hsn_for_category

        data = serializer.validated_data
        if not data.get("hsn_code"):
            category = data.get("category")
            resolved = None
            if category is not None:
                resolved = category.default_hsn_code or hsn_for_category(
                    self.get_client_id(), category.name
                )
            data["hsn_code"] = resolved or hsn_for_category(self.get_client_id(), data.get("name"))

        # Opening stock posts an explicit OPENING_STOCK movement (Phase 4).
        # With no location to hold it the quantity used to vanish silently;
        # refuse the create instead (QA 2026-11-26).
        opening = self.request.data.get("openingQty") or self.request.data.get("availableQty")
        with transaction.atomic():
            instance = super().perform_create(serializer)
            if opening and D(opening) > ZERO and instance.holds_stock and stock:
                location = instance.default_location_id or _any_location(self.get_client_id())
                if not location:
                    from rest_framework.exceptions import ValidationError

                    raise ValidationError({
                        "openingQty": "Create a stock location first, or set a default "
                        "location on the item, before entering opening stock."
                    })
                stock.post_movement(
                    client_id=self.get_client_id(),
                    item=instance.id,
                    location=location,
                    type="OPENING_STOCK",
                    quantity=D(opening),
                    unit_cost=instance.cost_price,
                    notes="Opening stock on item creation",
                    user=self.request.user,
                )
        return instance

    @action(detail=False, methods=["post"], url_path="calculate-weight")
    def calculate_weight(self, request):
        from .metal_calc import (
            calculate_sheet_weight,
            calculate_tube_weight,
            calculate_rod_weight,
            calculate_angle_weight,
            calculate_flat_weight,
            calculate_channel_beam_weight,
        )

        data = request.data
        calc_type = str(data.get("type") or "sheet").lower()
        pieces = data.get("pieces", 1)

        if calc_type in ("sheet", "plate"):
            result = calculate_sheet_weight(
                length_mm=data.get("length_mm") or data.get("lengthMm") or data.get("sheet_length") or data.get("sheetLength"),
                width_mm=data.get("width_mm") or data.get("widthMm") or data.get("sheet_width") or data.get("sheetWidth"),
                thickness_mm=data.get("thickness_mm") or data.get("thicknessMm") or data.get("sheet_thickness") or data.get("sheetThickness"),
                material_or_grade=data.get("material_or_grade") or data.get("metalGrade") or data.get("material") or "MS",
                density=data.get("density"),
                pieces=pieces,
            )
            return Response(result)
        elif calc_type in ("tube", "pipe", "section"):
            result = calculate_tube_weight(
                profile=data.get("profile") or data.get("tubeProfile") or "Round",
                wall_thickness_mm=data.get("wall_thickness_mm") or data.get("wallThicknessMm") or data.get("wall_thickness") or data.get("wallThickness"),
                length_mm=data.get("length_mm") or data.get("lengthMm") or data.get("tube_length") or data.get("tubeLength"),
                outer_diameter_mm=data.get("outer_diameter_mm") or data.get("outerDiameterMm") or data.get("outer_diameter") or data.get("outerDiameter"),
                outer_width_mm=data.get("outer_width_mm") or data.get("outerWidthMm") or data.get("outer_width") or data.get("outerWidth"),
                outer_height_mm=data.get("outer_height_mm") or data.get("outerHeightMm") or data.get("outer_height") or data.get("outerHeight"),
                material_or_grade=data.get("material_or_grade") or data.get("metalGrade") or data.get("material") or "MS",
                density=data.get("density"),
                pieces=pieces,
            )
            return Response(result)
        elif calc_type in ("rod", "bar", "round bar", "round_bar"):
            result = calculate_rod_weight(
                diameter_mm=data.get("diameter_mm") or data.get("diameterMm") or data.get("diameter"),
                length_mm=data.get("length_mm") or data.get("lengthMm") or data.get("length"),
                material_or_grade=data.get("material_or_grade") or data.get("metalGrade") or data.get("material") or "MS",
                density=data.get("density"),
                pieces=pieces,
            )
            return Response(result)
        elif calc_type in ("angle", "l-shape", "l_angle", "l-angle"):
            result = calculate_angle_weight(
                leg_a_mm=data.get("leg_a_mm") or data.get("legAMm") or data.get("leg_a") or data.get("legA"),
                leg_b_mm=data.get("leg_b_mm") or data.get("legBMm") or data.get("leg_b") or data.get("legB"),
                thickness_mm=data.get("thickness_mm") or data.get("thicknessMm") or data.get("thickness") or data.get("wallThickness"),
                length_mm=data.get("length_mm") or data.get("lengthMm") or data.get("length"),
                material_or_grade=data.get("material_or_grade") or data.get("metalGrade") or data.get("material") or "MS",
                density=data.get("density"),
                pieces=pieces,
            )
            return Response(result)
        elif calc_type in ("flat", "flat bar", "flat_bar"):
            result = calculate_flat_weight(
                width_mm=data.get("width_mm") or data.get("widthMm") or data.get("width"),
                thickness_mm=data.get("thickness_mm") or data.get("thicknessMm") or data.get("thickness"),
                length_mm=data.get("length_mm") or data.get("lengthMm") or data.get("length"),
                material_or_grade=data.get("material_or_grade") or data.get("metalGrade") or data.get("material") or "MS",
                density=data.get("density"),
                pieces=pieces,
            )
            return Response(result)
        elif calc_type in ("channel", "beam", "c-channel", "i-beam"):
            result = calculate_channel_beam_weight(
                flange_width_mm=data.get("flange_width_mm") or data.get("flangeWidthMm") or data.get("flange_width") or data.get("flangeWidth") or data.get("leg_b") or data.get("legB"),
                web_height_mm=data.get("web_height_mm") or data.get("webHeightMm") or data.get("web_height") or data.get("webHeight") or data.get("leg_a") or data.get("legA"),
                web_thickness_mm=data.get("web_thickness_mm") or data.get("webThicknessMm") or data.get("web_thickness") or data.get("webThickness") or data.get("thickness"),
                flange_thickness_mm=data.get("flange_thickness_mm") or data.get("flangeThicknessMm") or data.get("flange_thickness") or data.get("flangeThickness") or data.get("thickness"),
                length_mm=data.get("length_mm") or data.get("lengthMm") or data.get("length"),
                material_or_grade=data.get("material_or_grade") or data.get("metalGrade") or data.get("material") or "MS",
                density=data.get("density"),
                pieces=pieces,
            )
            return Response(result)
        else:
            return Response(
                {"is_valid": False, "errors": [f"Unknown calculation type: {calc_type}. Must be 'sheet', 'tube', 'rod', 'angle', 'flat', or 'channel'."]},
                status=status.HTTP_400_BAD_REQUEST,
            )

    def check_delete_allowed(self, item):
        """api.md §4.2 -- archiving is blocked if an open document references it."""
        try:
            from apps.purchase.models import PurchaseOrderLine
            from apps.sales.models import SalesOrderLine

            open_sales = SalesOrderLine.objects.filter(
                item=item, deleted_at__isnull=True
            ).exclude(sales_order__stage__in=["Invoiced", "Cancelled", "Delivered"]).count()
            open_purchase = PurchaseOrderLine.objects.filter(
                item=item, deleted_at__isnull=True
            ).exclude(purchase_order__status__in=["Received", "Cancelled"]).count()

            if open_sales or open_purchase:
                raise Conflict(
                    f"{item.name} is on {open_sales + open_purchase} open document(s).",
                    code="ITEM_IN_USE",
                    payload={"openSalesLines": open_sales, "openPurchaseLines": open_purchase},
                )
        except ImportError:
            pass

        try:
            from apps.inventory.models import StockBalance
            on_hand_balances = StockBalance.objects.filter(
                item=item, client_id=item.client_id, deleted_at__isnull=True, on_hand__gt=0
            )
            if on_hand_balances.exists():
                total_on_hand = sum((b.on_hand for b in on_hand_balances), Decimal("0"))
                raise Conflict(
                    f"Cannot archive item '{item.name}' because it has {total_on_hand} on-hand stock across {on_hand_balances.count()} location(s). Issue or transfer stock first.",
                    code="ITEM_HAS_STOCK",
                    payload={"onHand": str(total_on_hand)},
                )
        except ImportError:
            pass

    def perform_destroy(self, instance):
        """Masters are archived through ``lifecycle_status``, never removed
        (api.md §1.9)."""
        self.check_delete_allowed(instance)
        instance.lifecycle_status = "Archived"
        instance.save(update_fields=["lifecycle_status", "updated_at"])
        self.write_audit("archive", instance, description="Item archived")

    @action(detail=True, methods=["get"])
    def stock(self, request, pk=None):
        """``GET /inventory/items/{id}/stock/`` -- replaces ``calculateItemStock``."""
        item = self.get_object()
        if not stock:
            return Response({"available": ZERO, "reserved": ZERO, "onHand": ZERO, "byLocation": []})
        payload = stock.calculate_item_stock(request.client_id, item)
        payload["byLocation"] = stock.stock_by_location(request.client_id, item.id)
        # V2 Phase 2 -- derived stock buckets (additive key).
        from apps.inventory.manufacturing import stock_buckets

        payload["buckets"] = stock_buckets(request.client_id, [item.id]).get(item.id)
        return Response(payload)

    @action(detail=True, methods=["get"])
    def movements(self, request, pk=None):
        """``GET /inventory/items/{id}/movements/`` -- paged ledger."""
        self.get_object()
        try:
            from apps.inventory.models import StockMovement
            from apps.inventory.serializers import StockMovementSerializer
        except ImportError:
            return Response(envelope([]))

        queryset = StockMovement.objects.filter(
            client_id=request.client_id, item_id=pk, deleted_at__isnull=True
        ).select_related("item", "location").order_by("-movement_date", "-created_at")
        page = self.paginate_queryset(queryset)
        return self.get_paginated_response(
            StockMovementSerializer(page, many=True).data
        )

    @action(detail=True, methods=["get"], url_path="qc-block")
    def qc_block(self, request, pk=None):
        """``GET /inventory/items/{id}/qc-block/`` -- replaces ``getItemQCBlock``."""
        self.get_object()
        if not stock:
            return Response({"blocked": False, "qty": ZERO})
        return Response(stock.qc_block_for(request.client_id, pk))

    @action(detail=True, methods=["get", "post", "delete"], url_path="serials")
    def serials(self, request, pk=None):
        item = self.get_object()

        if request.method == "GET":
            queryset = item.serials.filter(deleted_at__isnull=True)
            status_filter = request.query_params.getlist("status")
            if status_filter:
                queryset = queryset.filter(status__in=status_filter)
            return Response(envelope(ItemSerialSerializer(queryset, many=True).data))

        serial_numbers = request.data.get("serials") or []
        if not isinstance(serial_numbers, list) or not serial_numbers:
            raise ValidationFailed(
                "Provide at least one serial number.",
                field_errors={"serials": ["Expected a non-empty list."]},
            )

        if request.method == "DELETE":
            removed = ItemSerial.objects.filter(
                client_id=request.client_id,
                item=item,
                serial_no__in=serial_numbers,
                status="available",
            ).update(deleted_at=self.request_now())
            return Response({"removed": removed})

        existing = set(
            item.serials.filter(serial_no__in=serial_numbers).values_list(
                "serial_no", flat=True
            )
        )
        created = ItemSerial.objects.bulk_create(
            [
                ItemSerial(
                    client_id=request.client_id,
                    item=item,
                    serial_no=str(serial).strip(),
                    location=item.default_location,
                    status="available",
                )
                for serial in serial_numbers
                if str(serial).strip() and str(serial).strip() not in existing
            ]
        )
        return Response(
            {"added": len(created), "skipped": len(existing)},
            status=status.HTTP_201_CREATED,
        )

    def request_now(self):
        from django.utils import timezone

        return timezone.now()

    @action(detail=True, methods=["get", "post"], url_path="parts")
    def parts(self, request, pk=None):
        """Machine BOM (``itemParts``)."""
        item = self.get_object()
        if request.method == "GET":
            rows = item.bom_lines.filter(deleted_at__isnull=True).select_related("part_item")
            return Response(envelope(ItemPartSerializer(rows, many=True).data))

        _require_bom_permission(request)
        serializer = ItemPartSerializer(data=request.data, context=self.get_serializer_context())
        serializer.is_valid(raise_exception=True)
        part_item = serializer.validated_data["part_item"]
        required_qty = serializer.validated_data.get("required_qty") or D(1)
        uom = serializer.validated_data.get("uom") or None
        with transaction.atomic():
            Item.objects.select_for_update().filter(pk=item.pk).first()
            _assert_no_bom_cycle(item, part_item)
            line = _upsert_bom_line(request, item, part_item, required_qty, uom=uom)
            _record_bom_revision(item, request.user, notes=f"Added {part_item.sku} x {round4(required_qty)}")
            self.write_audit(
                "bom_add", item,
                description=f"BOM line {part_item.sku} x {round4(required_qty)} added to {item.sku}",
                after={"partItemId": str(part_item.id), "requiredQty": str(round4(required_qty))},
            )
        return Response(ItemPartSerializer(line).data, status=status.HTTP_201_CREATED)

    @action(
        detail=True, methods=["patch", "delete"], url_path=r"parts/(?P<part_id>[^/.]+)"
    )
    def part_detail(self, request, pk=None, part_id=None):
        item = self.get_object()
        line = item.bom_lines.filter(pk=part_id, deleted_at__isnull=True).first()
        if line is None:
            raise NotFound("That BOM line no longer exists.")

        _require_bom_permission(request)
        if request.method == "DELETE":
            with transaction.atomic():
                removed_sku = line.part_item.sku
                line.soft_delete(request.user)
                _record_bom_revision(item, request.user, notes=f"Removed {removed_sku}")
                self.write_audit(
                    "bom_remove", item,
                    description=f"BOM line {removed_sku} removed from {item.sku}",
                    before={"partItemId": str(line.part_item_id), "requiredQty": str(line.required_qty)},
                )
            return Response(status=status.HTTP_204_NO_CONTENT)

        before = {"partItemId": str(line.part_item_id), "requiredQty": str(line.required_qty)}
        serializer = ItemPartSerializer(
            line, data=request.data, partial=True, context=self.get_serializer_context()
        )
        serializer.is_valid(raise_exception=True)
        with transaction.atomic():
            new_part = serializer.validated_data.get("part_item")
            if new_part is not None and new_part.id != line.part_item_id:
                _assert_no_bom_cycle(item, new_part)
            line = serializer.save()
            _record_bom_revision(item, request.user, notes=f"Updated {line.part_item.sku}")
            self.write_audit(
                "bom_update", item,
                description=f"BOM line {line.part_item.sku} on {item.sku} updated",
                before=before,
                after={"partItemId": str(line.part_item_id), "requiredQty": str(line.required_qty)},
            )
        return Response(ItemPartSerializer(line).data)

    @action(detail=True, methods=["post"], url_path="copy-bom")
    def copy_bom(self, request, pk=None):
        """V2 Phase 2 -- ``POST /inventory/items/{id}/copy-bom/``.

        Body: ``{"sourceItemId": "...", "replace": true, "lines": [...]?}``.
        Copies the source item's BOM onto this item. ``replace`` (default true)
        clears this item's current lines first; with ``replace: false`` the
        copied lines are merged in and the copied quantity wins for a component
        both BOMs share. ``lines`` (``[{partItemId, requiredQty}]``) replaces
        the source lines with the user's edited copy, so the template can be
        adjusted before it is saved. Every line is cycle-checked.
        """
        item = self.get_object()
        source_id = request.data.get("sourceItemId") or request.data.get("source_item_id")
        if not source_id:
            raise ValidationFailed(
                "Choose the item to copy the BOM from.",
                field_errors={"sourceItemId": ["Required."]},
            )
        source = Item.objects.filter(
            client_id=request.client_id, pk=source_id, deleted_at__isnull=True
        ).first() if _is_uuid(source_id) else None
        if source is None:
            raise NotFound("The item to copy the BOM from no longer exists.")
        if source.id == item.id:
            raise ValidationFailed(
                "An item cannot copy its own BOM.",
                field_errors={"sourceItemId": ["Choose a different item."]},
            )
        replace = str(request.data.get("replace", True)).lower() not in ("false", "0", "no")
        rows = _copy_bom_rows(request, source, request.data.get("lines"))

        with transaction.atomic():
            Item.objects.select_for_update().filter(pk=item.pk).first()
            if replace:
                for line in item.bom_lines.filter(deleted_at__isnull=True):
                    line.soft_delete(request.user)
            for part_item, qty in rows:
                _assert_no_bom_cycle(item, part_item)
                _upsert_bom_line(request, item, part_item, qty)
            _record_bom_revision(item, request.user, notes=f"Copied BOM from {source.sku}")
            self.write_audit(
                "bom_copy", item,
                description=f"BOM copied from {source.sku} to {item.sku} ({len(rows)} line(s))",
                after={
                    "sourceItemId": str(source.id),
                    "replace": replace,
                    "lines": [{"partItemId": str(p.id), "requiredQty": str(q)} for p, q in rows],
                },
            )
        lines = item.bom_lines.filter(deleted_at__isnull=True).select_related("part_item")
        return Response(envelope(ItemPartSerializer(lines, many=True).data))

    @action(detail=True, methods=["get"], url_path="bom-explosion")
    def bom_explosion(self, request, pk=None):
        """``?qty=4`` -> the component lines the LineItemEditor auto-inserts.

        api.md §4.3 requires availability to be re-checked against the exploded
        components, not the parent -- which is why the response carries each
        component's derived stock.
        """
        item = self.get_object()
        qty = _positive_qty(request.query_params.get("qty"), default=1)
        net = str(request.query_params.get("net", "")).lower() in ("1", "true", "yes")
        rows = _explode_bom(request.client_id, item, qty, net=net)
        return Response(envelope(rows))

    @action(detail=True, methods=["get"], url_path="bom-revisions")
    def bom_revisions(self, request, pk=None):
        """Return BOM version history for an item."""
        item = self.get_object()
        revs = item.bom_revisions.filter(deleted_at__isnull=True).select_related("created_by")
        return Response(envelope(BomRevisionSerializer(revs, many=True).data))

    @action(detail=True, methods=["get"], url_path="bom-cost")
    def bom_cost(self, request, pk=None):
        """Estimate manufacturing cost and material availability for ``?qty=1``."""
        from apps.masters.models import ITEM_TIERS, tier_for_kind

        item = self.get_object()
        qty = _positive_qty(request.query_params.get("qty"), default=1)
        lines = item.bom_lines.filter(deleted_at__isnull=True).select_related("part_item")
        components = []
        total_cost = ZERO
        all_available = True
        for line in lines:
            part = line.part_item
            req_qty = round4(D(line.required_qty or 0) * qty)
            unit_cost = D(part.cost_price or 0)
            line_cost = round4(req_qty * unit_cost)
            total_cost += line_cost
            st = stock.calculate_item_stock(request.client_id, part) if stock else {}
            avail = D(st.get("available") or 0)
            shortage = max(req_qty - avail, ZERO)
            if shortage > 0:
                all_available = False
            t = tier_for_kind(part.item_kind)
            components.append(
                {
                    "partItemId": str(part.id),
                    "sku": part.sku,
                    "name": part.name,
                    "tier": t,
                    "tierLabel": ITEM_TIERS[t][1] if t in ITEM_TIERS else None,
                    "uom": line.uom or part.uom,
                    "perUnitQty": str(round4(line.required_qty or 0)),
                    "requiredQty": str(req_qty),
                    "unitCost": str(round4(unit_cost)),
                    "lineCost": str(line_cost),
                    "availableQty": str(round4(avail)),
                    "shortageQty": str(round4(shortage)),
                }
            )
        unit_est = round4(total_cost / qty) if qty > 0 else ZERO
        return Response(
            {
                "itemId": str(item.id),
                "sku": item.sku,
                "name": item.name,
                "qty": str(round4(qty)),
                "estimatedUnitCost": str(unit_est),
                "estimatedTotalCost": str(round4(total_cost)),
                "allMaterialsAvailable": all_available,
                "components": components,
            }
        )

    @action(detail=True, methods=["get"])
    def barcode(self, request, pk=None):
        """Payload for ``BarcodeLabelModal``."""
        item = self.get_object()
        return Response(
            {
                "itemId": str(item.id),
                "sku": item.sku,
                "name": item.name,
                "barcodeValue": item.sku,
                "hsnCode": item.hsn_code,
                "uom": item.uom,
                "sellingPrice": round2(item.selling_price),
                "mrpLabel": f"MRP {round2(item.selling_price)}",
            }
        )

    @action(detail=False, methods=["post"], url_path="import")
    def bulk_import(self, request):
        serializer = ImportRowsSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(
            _import_rows(
                request,
                serializer.validated_data["rows"],
                serializer.validated_data["dryRun"],
                ItemSerializer,
                Item,
                required=["sku", "name"],
            )
        )

    @action(detail=False, methods=["get"], url_path="import-template")
    def import_template(self, request):
        return Response(
            {
                "headers": [
                    "sku", "name", "description", "uom", "itemKind", "costPrice",
                    "sellingPrice", "reorderLevel", "hsnCode", "trackingMode",
                ],
                "sampleRow": [
                    "STL-2MM-CRCA", "CRCA Sheet 2mm", "Cold rolled sheet", "Kg",
                    "Standalone", "62.5", "78", "500", "7208.10", "Quantity",
                ],
            }
        )


def _any_location(client_id):
    return (
        Location.objects.filter(client_id=client_id, is_active=True, deleted_at__isnull=True)
        .values_list("id", flat=True)
        .first()
    )


#: db.md §4.2 -- BOMs nest at most this deep.
MAX_BOM_DEPTH = 5


def _assert_no_bom_cycle(parent, child, depth=0):
    """db.md §4.2 -- the self-reference constraint only catches the trivial case.

    Walks ``child``'s whole sub-tree (In-House Parts, Final Products and any
    other component that carries a BOM) and refuses the edge parent -> child
    when ``parent`` already appears below ``child``.
    """
    if depth > MAX_BOM_DEPTH:
        raise ValidationFailed(
            "This BOM is nested more than five levels deep.",
            field_errors={"partItemId": ["Maximum BOM depth exceeded."]},
        )
    if str(child.id) == str(parent.id):
        raise ValidationFailed(
            "An item cannot be a part of itself."
            if depth == 0
            else f"Adding this component creates a BOM cycle back to {parent.sku}.",
            field_errors={"partItemId": ["Creates a cycle."]},
        )
    for grandchild in ItemPart.objects.filter(
        parent_item=child, deleted_at__isnull=True
    ).select_related("part_item"):
        _assert_no_bom_cycle(parent, grandchild.part_item, depth + 1)


def _explode_bom(client_id, item, qty, depth=0, accumulator=None, net=False, _path=None):
    """Recursive BOM explosion -- the contract ``GET /items/{id}/bom-explosion/``
    serves (and the Phase 4 shortage check depends on).

    Every component line of ``item`` for ``qty`` units is emitted with its
    derived stock. A component that is itself manufactured -- an In-House
    Part or a Final Product (Machine / Finished Product / Standalone) with
    BOM lines -- is recursed into, so the rows cover all In-House Parts,
    Spare Parts and Raw Materials down the tree (max depth 5, cycle-safe).

    ``net=False`` (default) explodes the gross requirement: a sub-assembly's
    children are required for its full ``requiredQty``. ``net=True`` explodes
    only the sub-assembly's ``shortfall`` (stock of the In-House Part is used
    first), which is what a shortage / PO check wants.
    """
    from .models import MANUFACTURED_TIERS, tier_for_kind

    accumulator = accumulator if accumulator is not None else []
    path = _path or (str(item.id),)
    if depth > MAX_BOM_DEPTH:
        return accumulator

    lines = ItemPart.objects.filter(
        parent_item=item, deleted_at__isnull=True
    ).select_related("part_item").order_by("created_at", "id")

    for line in lines:
        required = round4(D(line.required_qty) * D(qty))
        component = line.part_item
        stock_row = stock.calculate_item_stock(client_id, component) if stock else {"available": ZERO}
        available = stock_row["available"]
        shortfall = max(required - available, ZERO)
        tier = tier_for_kind(component.item_kind)
        has_bom = ItemPart.objects.filter(parent_item=component, deleted_at__isnull=True).exists()
        recurse = (
            tier in MANUFACTURED_TIERS
            and has_bom
            and str(component.id) not in path  # defensive: never loop
        )
        accumulator.append(
            {
                "itemId": str(component.id),
                "sku": component.sku,
                "name": component.name,
                "uom": component.uom,
                "requiredQty": required,
                "available": available,
                "shortfall": shortfall,
                "rate": round4(component.selling_price),
                "isBomGenerated": True,
                "bomSourceItemId": str(item.id),
                "parentSku": item.sku,
                "depth": depth + 1,
                # V2 Phase 2 additions (additive -- older readers ignore them)
                "itemKind": component.item_kind,
                "tier": tier,
                "perUnitQty": round4(line.required_qty),
                "onHand": stock_row["onHand"],
                "costPrice": round4(component.cost_price),
                "hasBom": has_bom,
                "isLeaf": not recurse,
            }
        )
        if recurse:
            child_qty = shortfall if net else required
            if child_qty > ZERO:
                _explode_bom(
                    client_id, component, child_qty, depth + 1, accumulator,
                    net=net, _path=path + (str(component.id),),
                )
    return accumulator


def _require_bom_permission(request):
    """BOM writes need ``manage_bom`` (superusers pass, like the view gate)."""
    from apps.core.permissions import require_permission

    if getattr(request.user, "is_superuser", False):
        return
    require_permission(request.user, "manage_bom", "You don't have permission to edit BOMs.")


def _is_uuid(value):
    import uuid

    try:
        uuid.UUID(str(value))
        return True
    except (TypeError, ValueError):
        return False


def _positive_qty(raw, default=None, field="qty"):
    from decimal import InvalidOperation

    if raw in (None, ""):
        if default is None:
            raise ValidationFailed("Enter a quantity.", field_errors={field: ["Required."]})
        return D(default)
    try:
        value = D(raw)
    except (InvalidOperation, TypeError, ValueError):
        raise ValidationFailed("Enter a valid quantity.", field_errors={field: ["Must be a number."]})
    if not value.is_finite() or value <= ZERO:
        raise ValidationFailed("Quantity must be greater than zero.", field_errors={field: ["Must be > 0."]})
    return round4(value)


def _record_bom_revision(item, user, notes=None):
    """Snapshot the current BOM lines and estimated cost as a new BomRevision."""
    from apps.masters.models import ITEM_TIERS, tier_for_kind

    active_lines = list(
        item.bom_lines.filter(deleted_at__isnull=True)
        .select_related("part_item")
        .order_by("created_at")
    )
    snapshot = []
    total_cost = ZERO
    for line in active_lines:
        part = line.part_item
        unit_cost = D(part.cost_price or 0)
        qty = D(line.required_qty or 0)
        line_cost = round4(qty * unit_cost)
        total_cost += line_cost
        t = tier_for_kind(part.item_kind)
        snapshot.append(
            {
                "partItemId": str(part.id),
                "sku": part.sku,
                "name": part.name,
                "tier": t,
                "tierLabel": ITEM_TIERS[t][1] if t in ITEM_TIERS else None,
                "uom": line.uom or part.uom,
                "requiredQty": str(round4(qty)),
                "costPrice": str(round4(unit_cost)),
                "lineCost": str(line_cost),
            }
        )
    last_version = (
        BomRevision.objects.filter(parent_item=item, deleted_at__isnull=True)
        .order_by("-version")
        .values_list("version", flat=True)
        .first()
        or 0
    )
    return BomRevision.objects.create(
        client_id=item.client_id,
        parent_item=item,
        version=last_version + 1,
        lines=snapshot,
        estimated_cost=round4(total_cost),
        notes=notes,
        created_by=user if getattr(user, "is_authenticated", False) else None,
    )


def _upsert_bom_line(request, parent, part_item, required_qty, uom=None):
    """Add a component, reviving a soft-deleted line for the same pair.

    ``uq_item_parts`` is not conditioned on ``deleted_at``, so re-adding a
    removed component used to hit an IntegrityError (500).
    """
    line = ItemPart.objects.select_for_update().filter(parent_item=parent, part_item=part_item).first()
    if line is None:
        return ItemPart.objects.create(
            client_id=request.client_id,
            parent_item=parent,
            part_item=part_item,
            required_qty=round4(required_qty),
            uom=uom,
            created_by=request.user if getattr(request.user, "is_authenticated", False) else None,
        )
    line.required_qty = round4(required_qty)
    line.uom = uom
    line.deleted_at = None
    fields = ["required_qty", "uom", "deleted_at", "updated_at"]
    if hasattr(line, "deleted_by_id"):
        line.deleted_by = None
        fields.append("deleted_by")
    line.save(update_fields=fields)
    return line


def _copy_bom_rows(request, source, overrides):
    """``[(part_item, qty)]`` from the source BOM, with optional edits applied."""
    source_lines = list(
        source.bom_lines.filter(deleted_at__isnull=True).select_related("part_item").order_by("created_at", "id")
    )
    if overrides is None:
        if not source_lines:
            raise ValidationFailed(
                f"{source.sku} has no BOM to copy.",
                field_errors={"sourceItemId": ["The source item has no BOM lines."]},
            )
        return [(line.part_item, round4(line.required_qty)) for line in source_lines]
    if not isinstance(overrides, list):
        raise ValidationFailed("lines must be a list.", field_errors={"lines": ["Expected a list."]})
    rows, seen = [], set()
    for index, row in enumerate(overrides):
        part_id = (row or {}).get("partItemId") or (row or {}).get("itemId")
        if not _is_uuid(part_id):
            raise ValidationFailed("Pick a component for every line.", field_errors={f"lines[{index}]": ["Unknown item."]})
        part = Item.objects.filter(client_id=request.client_id, pk=part_id, deleted_at__isnull=True).first()
        if part is None:
            raise ValidationFailed("A component no longer exists.", field_errors={f"lines[{index}]": ["Unknown item."]})
        if part.id in seen:
            raise ValidationFailed(
                f"{part.sku} is listed twice.", field_errors={f"lines[{index}]": ["Duplicate component."]}
            )
        seen.add(part.id)
        qty = _positive_qty(row.get("requiredQty", row.get("qty")), field=f"lines[{index}].requiredQty")
        rows.append((part, qty))
    return rows


def _import_rows(
    request, rows, dry_run, serializer_class, model, required=(), queryset=None, before_save=None
):
    """Shared bulk-import body (api.md §12.2).

    Returns ``{ created, updated, skipped, errors: [{ row, field, message }] }``
    so ``ImportModal`` can render errors against its preview rows rather than
    toasting a single failure (api-integration.md §9.5).
    """
    created = updated = skipped = 0
    errors = []
    context = {"client_id": request.client_id, "request": request}

    with transaction.atomic():
        for index, row in enumerate(rows):
            missing = [field for field in required if not row.get(field)]
            if missing:
                for field in missing:
                    errors.append({"row": index, "field": field, "message": "Required."})
                skipped += 1
                continue

            lookup = {}
            if "sku" in row and hasattr(model, "sku"):
                lookup = {"sku": row["sku"]}
            elif "code" in row and hasattr(model, "code"):
                lookup = {"code": row["code"]}

            instance = None
            if lookup:
                base = queryset if queryset is not None else model.objects.all()
                instance = base.filter(
                    client_id=request.client_id, deleted_at__isnull=True, **lookup
                ).first()

            serializer = serializer_class(
                instance, data=row, partial=instance is not None, context=context
            )
            if not serializer.is_valid():
                for field, messages in serializer.errors.items():
                    errors.append(
                        {
                            "row": index,
                            "field": field,
                            "message": messages[0] if messages else "Invalid.",
                        }
                    )
                skipped += 1
                continue

            if before_save is not None:
                try:
                    before_save(serializer, instance)
                except (CorePermissionDenied, ValidationFailed) as exc:
                    errors.append(
                        {"row": index, "field": "ownerId", "message": str(getattr(exc, "detail", exc))}
                    )
                    skipped += 1
                    continue

            if not dry_run:
                serializer.save(
                    client_id=request.client_id,
                    **({} if instance else {"created_by": request.user}),
                )
            if instance is None:
                created += 1
            else:
                updated += 1

        if dry_run:
            transaction.set_rollback(True)

    return {
        "created": created,
        "updated": updated,
        "skipped": skipped,
        "errors": errors,
        "dryRun": dry_run,
    }


# ---------------------------------------------------------------------------
# Item Types and Categories (api.md §4.3, Phase 2)
# ---------------------------------------------------------------------------
class ItemTypeViewSet(TenantModelViewSet):
    required_feature = "parties_products"
    queryset = ItemType.objects.all()
    serializer_class = ItemTypeSerializer
    audit_entity_type = "ItemType"
    audit_label_field = "name"
    search_fields = ["name", "code", "description"]
    permission_map = {"read": [("view_inventory", "view_masters")], "write": [("manage_items", "manage_masters", "edit_inventory")]}
    ordering = ["name"]
    status_field = "is_active"
    filter_map = {"isActive": "is_active", "is_active": "is_active"}

    def check_delete_allowed(self, item_type):
        cat_count = item_type.categories.filter(deleted_at__isnull=True).count()
        item_count = item_type.items.filter(deleted_at__isnull=True).count()
        if cat_count or item_count:
            raise Conflict(
                f"Cannot delete item type: {cat_count} category(ies) and {item_count} item(s) are linked to it. Deactivate instead.",
                code="ITEM_TYPE_IN_USE",
                payload={"categoryCount": cat_count, "itemCount": item_count},
            )

    @action(detail=True, methods=["post"])
    def activate(self, request, pk=None):
        item_type = self.get_object()
        item_type.is_active = True
        item_type.save(update_fields=["is_active", "updated_at"])
        return Response(self.get_serializer(item_type).data)

    @action(detail=True, methods=["post"])
    def deactivate(self, request, pk=None):
        item_type = self.get_object()
        item_type.is_active = False
        item_type.save(update_fields=["is_active", "updated_at"])
        return Response(self.get_serializer(item_type).data)


class MaterialGradeViewSet(TenantModelViewSet):
    required_feature = "parties_products"
    queryset = MaterialGrade.objects.select_related("material_category")
    serializer_class = MaterialGradeSerializer
    audit_entity_type = "MaterialGrade"
    audit_label_field = "name"
    search_fields = ["name", "code", "family"]
    permission_map = {"read": [("view_inventory", "view_masters")], "write": [("manage_items", "manage_masters", "edit_inventory")]}
    ordering = ["name"]
    status_field = "is_active"
    filter_map = {
        "isActive": "is_active",
        "is_active": "is_active",
        "categoryId": "material_category_id",
        "category_id": "material_category_id",
    }

    def check_delete_allowed(self, grade):
        item_count = grade.items.filter(deleted_at__isnull=True).count()
        if item_count:
            raise Conflict(
                f"Cannot delete grade: {item_count} item(s) are linked to it. Deactivate instead.",
                code="GRADE_IN_USE",
                payload={"itemCount": item_count},
            )

    @action(detail=True, methods=["post"])
    def activate(self, request, pk=None):
        grade = self.get_object()
        grade.is_active = True
        grade.save(update_fields=["is_active", "updated_at"])
        return Response(self.get_serializer(grade).data)

    @action(detail=True, methods=["post"])
    def deactivate(self, request, pk=None):
        grade = self.get_object()
        grade.is_active = False
        grade.save(update_fields=["is_active", "updated_at"])
        return Response(self.get_serializer(grade).data)


class ItemCategoryViewSet(TenantModelViewSet):
    required_feature = "parties_products"
    queryset = ItemCategory.objects.prefetch_related("custom_fields").select_related("item_type", "default_unit")
    serializer_class = ItemCategorySerializer
    audit_entity_type = "ItemCategory"
    audit_label_field = "name"
    search_fields = ["name", "code", "description"]
    # Same rule as items: masters are readable by all, maintained by inventory.
    permission_map = {"read": [("view_inventory", "view_masters", "view_lead")], "write": [("manage_items", "manage_masters", "edit_inventory")]}
    ordering = ["name"]
    status_field = "is_active"
    filter_map = {
        "kind": "kind",
        "itemType": "item_type_id",
        "itemTypeId": "item_type_id",
        "item_type_id": "item_type_id",
        "isActive": "is_active",
        "is_active": "is_active",
    }

    def get_queryset(self):
        return super().get_queryset().annotate(
            item_count=Count("items", filter=Q(items__deleted_at__isnull=True))
        )

    def check_delete_allowed(self, category):
        count = category.items.filter(deleted_at__isnull=True).count()
        parts_count = category.default_parts.filter(deleted_at__isnull=True).count()
        if count or parts_count:
            raise Conflict(
                f"Cannot delete category: {count} item(s) and {parts_count} BOM default part(s) are linked to it. Deactivate instead.",
                code="CATEGORY_IN_USE",
                payload={"itemCount": count, "categoryPartsCount": parts_count},
            )

    @action(detail=True, methods=["post"])
    def activate(self, request, pk=None):
        category = self.get_object()
        category.is_active = True
        category.save(update_fields=["is_active", "updated_at"])
        return Response(self.get_serializer(category).data)

    @action(detail=True, methods=["post"])
    def deactivate(self, request, pk=None):
        category = self.get_object()
        category.is_active = False
        category.save(update_fields=["is_active", "updated_at"])
        return Response(self.get_serializer(category).data)

    @action(detail=True, methods=["get", "post"], url_path="parts")
    def parts(self, request, pk=None):
        """Category default parts (``categoryParts``)."""
        category = self.get_object()
        if request.method == "GET":
            rows = category.default_parts.filter(deleted_at__isnull=True).select_related("item")
            return Response(envelope(CategoryPartSerializer(rows, many=True).data))

        serializer = CategoryPartSerializer(
            data=request.data, context=self.get_serializer_context()
        )
        serializer.is_valid(raise_exception=True)
        row = serializer.save(client_id=request.client_id, category=category)
        return Response(CategoryPartSerializer(row).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["delete"], url_path=r"parts/(?P<part_id>[^/.]+)")
    def part_detail(self, request, pk=None, part_id=None):
        category = self.get_object()
        row = category.default_parts.filter(pk=part_id, deleted_at__isnull=True).first()
        if row is None:
            raise NotFound("That category part no longer exists.")
        row.soft_delete(request.user)
        return Response(status=status.HTTP_204_NO_CONTENT)


class UnitViewSet(TenantModelViewSet):
    required_feature = "parties_products"
    queryset = Unit.objects.all()
    serializer_class = UnitSerializer
    audit_entity_type = "Unit"
    audit_label_field = "code"
    search_fields = ["code", "label"]
    # Same rule as items: masters are readable by all, maintained by inventory.
    permission_map = {"read": [("view_inventory", "view_masters", "view_lead")], "write": [("manage_items", "manage_masters", "edit_inventory")]}
    ordering = ["code"]
    status_field = None


class LocationViewSet(TenantModelViewSet):
    required_feature = "parties_products"
    queryset = Location.objects.select_related("parent")
    serializer_class = LocationSerializer
    audit_entity_type = "Location"
    audit_label_field = "name"
    search_fields = ["name", "code"]
    # Same rule as items: masters are readable by all, maintained by inventory.
    permission_map = {"read": [("view_inventory", "view_masters", "view_lead")], "write": [("manage_items", "manage_masters", "edit_inventory")]}
    ordering = ["name"]
    status_field = None
    filter_map = {"type": "type", "isActive": "is_active"}

    def check_delete_allowed(self, location):
        try:
            from apps.inventory.models import StockBalance
        except ImportError:
            return
        on_hand_balances = StockBalance.objects.filter(
            location=location, client_id=location.client_id, deleted_at__isnull=True, on_hand__gt=0
        )
        if on_hand_balances.exists():
            total_on_hand = sum((b.on_hand for b in on_hand_balances), Decimal("0"))
            raise Conflict(
                f"Cannot delete/archive location '{location.name}' because it holds {total_on_hand} on-hand stock across {on_hand_balances.count()} item(s). Transfer stock to another location first.",
                code="LOCATION_HAS_STOCK",
                payload={"onHand": str(total_on_hand)},
            )

    def perform_destroy(self, instance):
        self.check_delete_allowed(instance)
        super().perform_destroy(instance)

    def perform_update(self, serializer):
        if serializer.validated_data.get("is_active") is False:
            self.check_delete_allowed(serializer.instance)
        super().perform_update(serializer)
