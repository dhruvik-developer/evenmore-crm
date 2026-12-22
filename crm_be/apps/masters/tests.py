"""Module tests: masters (parties, contacts, item types, categories,
units, grades, locations, items).

Run with:  python manage.py test apps.masters.test -v 2

NOTE: party funds / documents endpoints import deleted sales/purchase/
accounting apps in this trimmed project, so they are not covered here.
Locations have a viewset but no route in urls_products, so Location is
tested at model level only.
"""
from decimal import Decimal

from django.core.cache import cache
from django.db import IntegrityError, transaction
from django.test import TestCase
from rest_framework.test import APIClient

from apps.accounts.authentication import build_tokens
from apps.accounts.models import Client, Permission, Role, RolePermission, User
from apps.accounts.permission_catalogue import seed_roles, sync_permissions
from apps.masters.models import (
    Item, ItemCategory, ItemType, Location, MaterialGrade, Party, PartyContact, Unit,
)

PARTIES = "/api/v1/parties"
INVENTORY = "/api/v1/inventory"


def make_user(tenant, email, name, role_code):
    return User.objects.create_user(
        email=email, password="Pass-12345!", client=tenant, name=name,
        role=Role.objects.get(client=tenant, code=role_code),
    )


def as_user(user):
    api = APIClient()
    api.credentials(HTTP_AUTHORIZATION=f"Bearer {build_tokens(user)['access']}")
    return api


def result_ids(resp):
    return {row["id"] for row in resp.json()["results"]}


class MastersBase(TestCase):
    slug = "masters-base"

    def setUp(self):
        cache.clear()
        sync_permissions()
        self.tenant = Client.objects.create(slug=self.slug, name="Masters Co")
        seed_roles(self.tenant)
        # The trimmed SMH role lacks item-master write permissions; grant
        # them to the manager role for these tests (in the full ERP the
        # Administrator role held "*").
        from apps.accounts.models import Permission, RolePermission
        smh_role = Role.objects.get(client=self.tenant, code="SMH")
        for pid in ("manage_items", "manage_masters", "edit_inventory", "view_inventory", "view_masters"):
            if Permission.objects.filter(id=pid).exists():
                RolePermission.objects.get_or_create(role=smh_role, permission_id=pid)
        self.admin = make_user(self.tenant, "admin@masters.test", "Admin", "SMH")
        self.se1 = make_user(self.tenant, "se1@masters.test", "Sales One", "SE")
        self.se2 = make_user(self.tenant, "se2@masters.test", "Sales Two", "SE")
        self.other = Client.objects.create(slug=f"{self.slug}-other", name="Other Co")
        seed_roles(self.other)
        self.other_admin = make_user(self.other, "admin@other.test", "Other Admin", "SMH")
        self.api = as_user(self.admin)
        self.PARTIES = PARTIES
        self.INVENTORY = INVENTORY


# =====================================================================
# Party (customer / vendor master)
# =====================================================================
class PartyApiTests(MastersBase):
    slug = "masters-party"

    def test_create_customer_auto_code(self):
        resp = self.api.post(
            f"{PARTIES}/", {"type": "Customer", "name": "Acme Traders", "phone": "9876543210"},
            format="json",
        )
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertTrue(resp.json()["code"].startswith("CUST-"), resp.json())

    def test_create_vendor_auto_code(self):
        resp = self.api.post(
            f"{PARTIES}/", {"type": "Vendor", "name": "Steel Supplier"}, format="json"
        )
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertTrue(resp.json()["code"].startswith("VEND-"), resp.json())

    def test_create_and_get_and_update(self):
        created = self.api.post(
            f"{PARTIES}/", {"type": "Customer", "name": "Beta Traders"}, format="json"
        ).json()
        got = self.api.get(f"{PARTIES}/{created['id']}/")
        self.assertEqual(got.status_code, 200)
        self.assertEqual(got.json()["name"], "Beta Traders")
        patched = self.api.patch(
            f"{PARTIES}/{created['id']}/", {"name": "Beta Pvt Ltd"}, format="json"
        )
        self.assertEqual(patched.status_code, 200, patched.content)
        self.assertEqual(patched.json()["name"], "Beta Pvt Ltd")

    def test_duplicate_code_rejected(self):
        Party.objects.create(client=self.tenant, code="CUST-DUP", type="Customer", name="First")
        resp = self.api.post(
            f"{PARTIES}/", {"type": "Customer", "name": "Second", "code": "CUST-DUP"}, format="json"
        )
        self.assertIn(resp.status_code, (400, 409), resp.content)

    def test_list_is_tenant_scoped(self):
        Party.objects.create(client=self.tenant, code="CUST-A1", type="Customer", name="Mine Co")
        Party.objects.create(client=self.other, code="CUST-B1", type="Customer", name="Theirs Co")
        mine = self.api.get(f"{PARTIES}/", {"page_size": 100})
        names = {r["name"] for r in mine.json()["results"]}
        self.assertIn("Mine Co", names)
        self.assertNotIn("Theirs Co", names)
        theirs_id = Party.objects.get(client=self.other, name="Theirs Co").id
        self.assertEqual(self.api.get(f"{PARTIES}/{theirs_id}/").status_code, 404)

    def test_unauthenticated_is_401(self):
        self.assertEqual(APIClient().get(f"{PARTIES}/").status_code, 401)


class PartyOwnerScopeTests(MastersBase):
    slug = "masters-owner"

    def setUp(self):
        super().setUp()
        self.mine = Party.objects.create(
            client=self.tenant, code="CUST-OWN1", type="Customer", name="Mine Ltd", owner=self.se1
        )
        self.theirs = Party.objects.create(
            client=self.tenant, code="CUST-OWN2", type="Customer", name="Theirs Ltd", owner=self.se2
        )
        self.unassigned = Party.objects.create(
            client=self.tenant, code="CUST-OWN3", type="Customer", name="Nobody Ltd"
        )
        self.vendor = Party.objects.create(
            client=self.tenant, code="VEND-OWN1", type="Vendor", name="Steel Supplier"
        )

    def test_sales_person_sees_own_unassigned_and_vendors(self):
        resp = as_user(self.se1).get(f"{PARTIES}/", {"page_size": 100})
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(
            result_ids(resp), {str(self.mine.id), str(self.unassigned.id), str(self.vendor.id)}
        )

    def test_sales_person_cannot_open_others_customer(self):
        api = as_user(self.se1)
        self.assertEqual(api.get(f"{PARTIES}/{self.theirs.id}/").status_code, 404)
        self.assertEqual(api.get(f"{PARTIES}/{self.mine.id}/").status_code, 200)

    def test_manager_sees_every_customer(self):
        resp = self.api.get(f"{PARTIES}/customers/", {"page_size": 100})
        self.assertEqual(
            result_ids(resp), {str(self.mine.id), str(self.theirs.id), str(self.unassigned.id)}
        )


class PartyStaleOwnerEditTests(MastersBase):
    """Editing a party re-sends its ownerId; a departed owner must not block it."""

    slug = "masters-stale-owner"

    def setUp(self):
        super().setUp()
        self.party = Party.objects.create(
            client=self.tenant, code="CUST-STALE", type="Customer", name="Aarav Sharma", owner=self.se2
        )
        # The owner leaves: soft-deleted and deactivated.
        from django.utils import timezone
        User.objects.filter(pk=self.se2.pk).update(deleted_at=timezone.now(), status="Inactive")

    def test_unchanged_deleted_owner_does_not_block_edit(self):
        resp = self.api.patch(
            f"{PARTIES}/{self.party.id}/",
            {"name": "Aarav Sharma Traders", "phone": "9876543210", "ownerId": str(self.se2.pk)},
            format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json()["name"], "Aarav Sharma Traders")
        self.party.refresh_from_db()
        self.assertEqual(self.party.owner_id, self.se2.pk)

    def test_assigning_a_deleted_user_is_still_rejected(self):
        other = Party.objects.create(
            client=self.tenant, code="CUST-OTHER", type="Customer", name="Other", owner=self.se1
        )
        resp = self.api.patch(
            f"{PARTIES}/{other.id}/", {"ownerId": str(self.se2.pk)}, format="json"
        )
        self.assertEqual(resp.status_code, 400, resp.content)


class PartyContactTests(MastersBase):
    slug = "masters-contacts"

    def setUp(self):
        super().setUp()
        self.party = Party.objects.create(
            client=self.tenant, code="CUST-CT1", type="Customer", name="Contact Co"
        )

    def test_only_one_primary_contact(self):
        PartyContact.objects.create(
            client=self.tenant, party=self.party, name="Primary", is_primary=True
        )
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                PartyContact.objects.create(
                    client=self.tenant, party=self.party, name="Second Primary", is_primary=True
                )

    def test_multiple_non_primary_contacts_allowed(self):
        PartyContact.objects.create(client=self.tenant, party=self.party, name="A")
        PartyContact.objects.create(client=self.tenant, party=self.party, name="B")
        self.assertEqual(self.party.contacts.count(), 2)


# =====================================================================
# Item types, categories, units, grades, locations (models + API)
# =====================================================================
class ItemTypeApiTests(MastersBase):
    slug = "masters-itemtype"

    def test_create_item_type_and_duplicate_name_rejected(self):
        resp = self.api.post(
            f"{INVENTORY}/item-types/",
            {"name": "Metal Sheet", "code": "SHEET", "shape_profile": "Flat"},
            format="json",
        )
        self.assertEqual(resp.status_code, 201, resp.content)
        dup = self.api.post(
            f"{INVENTORY}/item-types/", {"name": "Metal Sheet", "code": "SHEET-2"}, format="json"
        )
        self.assertEqual(dup.status_code, 400, dup.content)

    def test_item_type_deactivate_and_activate(self):
        created = self.api.post(
            f"{INVENTORY}/item-types/", {"name": "Rod", "code": "ROD"}, format="json"
        ).json()
        deact = self.api.post(f"{INVENTORY}/item-types/{created['id']}/deactivate/")
        self.assertEqual(deact.status_code, 200, deact.content)
        self.assertFalse(deact.data.get("isActive", deact.data.get("is_active")))
        act = self.api.post(f"{INVENTORY}/item-types/{created['id']}/activate/")
        self.assertEqual(act.status_code, 200, act.content)
        self.assertTrue(act.data.get("isActive", act.data.get("is_active")))


class ItemCategoryApiTests(MastersBase):
    slug = "masters-category"

    def setUp(self):
        super().setUp()
        self.sheet = ItemType.objects.create(client=self.tenant, code="SHEET", name="Metal Sheet")
        self.rod = ItemType.objects.create(client=self.tenant, code="ROD", name="Rod")
        self.unit = Unit.objects.create(client=self.tenant, code="KG", label="Kilogram")

    def test_duplicate_name_same_item_type_rejected_other_type_allowed(self):
        first = self.api.post(
            f"{INVENTORY}/categories/",
            {"name": "Mild Steel", "itemTypeId": str(self.sheet.id), "defaultUnitId": str(self.unit.id)},
            format="json",
        )
        self.assertEqual(first.status_code, 201, first.content)
        dup = self.api.post(
            f"{INVENTORY}/categories/",
            {"name": "Mild Steel", "itemTypeId": str(self.sheet.id)},
            format="json",
        )
        self.assertEqual(dup.status_code, 400, dup.content)
        other_type = self.api.post(
            f"{INVENTORY}/categories/",
            {"name": "Mild Steel", "itemTypeId": str(self.rod.id)},
            format="json",
        )
        self.assertEqual(other_type.status_code, 201, other_type.content)

    def test_filter_categories_by_item_type(self):
        ItemCategory.objects.create(
            client=self.tenant, code="CAT-1", name="GI Pipe", item_type=self.sheet, is_active=True
        )
        ItemCategory.objects.create(
            client=self.tenant, code="CAT-2", name="Hex Bar", item_type=self.rod, is_active=True
        )
        resp = self.api.get(f"{INVENTORY}/categories/?itemTypeId={self.sheet.id}")
        self.assertEqual(resp.status_code, 200, resp.content)
        names = [c["name"] for c in resp.data.get("results", resp.data)]
        self.assertIn("GI Pipe", names)
        self.assertNotIn("Hex Bar", names)


class UnitGradeLocationModelTests(MastersBase):
    slug = "masters-misc"

    def test_unit_create_via_api_and_duplicate_code(self):
        resp = self.api.post(f"{INVENTORY}/units/", {"code": "PCS", "label": "Pieces"}, format="json")
        self.assertEqual(resp.status_code, 201, resp.content)
        dup = self.api.post(f"{INVENTORY}/units/", {"code": "PCS", "label": "Pieces 2"}, format="json")
        self.assertIn(dup.status_code, (400, 409), dup.content)

    def test_material_grade_defaults_and_duplicate_code(self):
        grade = MaterialGrade.objects.create(
            client=self.tenant, code="MS", name="Mild Steel", density=Decimal("7.8500")
        )
        self.assertEqual(grade.family, "Mild Steel")
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                MaterialGrade.objects.create(client=self.tenant, code="MS", name="MS Again")

    def test_location_manager_round_trip_model(self):
        loc = Location.objects.create(
            client=self.tenant, code="WH-01", name="Main Plant", type="Warehouse", manager="Alex Rivera"
        )
        loc.refresh_from_db()
        self.assertEqual(loc.manager, "Alex Rivera")

    def test_item_type_name_unique_per_tenant_not_globally(self):
        ItemType.objects.create(client=self.tenant, code="SHEET", name="Metal Sheet")
        other = ItemType.objects.create(client=self.other, code="SHEET", name="Metal Sheet")
        self.assertNotEqual(other.client_id, self.tenant.id)


# =====================================================================
# Items
# =====================================================================
class ItemApiTests(MastersBase):
    slug = "masters-items"

    def setUp(self):
        super().setUp()
        self.sheet = ItemType.objects.create(client=self.tenant, code="SHEET", name="Metal Sheet")
        self.beam = ItemType.objects.create(client=self.tenant, code="BEAM", name="Beam")
        self.category = ItemCategory.objects.create(
            client=self.tenant, code="CAT-SHEET", name="MS Sheet", item_type=self.sheet
        )

    def _payload(self, **extra):
        body = {
            "sku": "ANG-MS-001", "name": "MS Sheet 2mm",
            "categoryId": str(self.category.id),
            "costPrice": "100", "sellingPrice": "120",
        }
        body.update(extra)
        return body

    def test_create_item_resolves_item_type_from_category(self):
        resp = self.api.post(f"{INVENTORY}/items/", self._payload(), format="json")
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(resp.data["itemTypeId"], str(self.sheet.id))
        self.assertEqual(resp.data["sku"], "ANG-MS-001")

    def test_create_item_incompatible_item_type_rejected(self):
        resp = self.api.post(
            f"{INVENTORY}/items/", self._payload(itemTypeId=str(self.beam.id)), format="json"
        )
        self.assertEqual(resp.status_code, 400, resp.content)

    def test_duplicate_sku_rejected(self):
        Item.objects.create(
            client=self.tenant, sku="DUP-001", name="Original",
            category=self.category, item_type=self.sheet,
            cost_price=Decimal("10"), selling_price=Decimal("12"),
        )
        resp = self.api.post(f"{INVENTORY}/items/", self._payload(sku="DUP-001"), format="json")
        self.assertEqual(resp.status_code, 400, resp.content)

    def test_same_sku_allowed_in_other_tenant(self):
        Item.objects.create(
            client=self.tenant, sku="SHARED-001", name="Mine",
            category=self.category, item_type=self.sheet,
            cost_price=Decimal("10"), selling_price=Decimal("12"),
        )
        other_type = ItemType.objects.create(client=self.other, code="SHEET", name="Metal Sheet")
        other_cat = ItemCategory.objects.create(
            client=self.other, code="CAT-SHEET", name="MS Sheet", item_type=other_type
        )
        Item.objects.create(
            client=self.other, sku="SHARED-001", name="Theirs",
            category=other_cat, item_type=other_type,
            cost_price=Decimal("10"), selling_price=Decimal("12"),
        )
        self.assertEqual(Item.objects.filter(sku="SHARED-001").count(), 2)


# =====================================================================
# Real-life scenarios (merged from test_real_life.py)
# =====================================================================
# ---------------------------------------------------------------------------
# Parties: customer / vendor master with auto codes
# ---------------------------------------------------------------------------
class PartyOnboardingTests(MastersBase):
    """A new business onboards customers and vendors."""

    def test_new_customer_gets_cust_code_and_vendor_gets_vend_code(self):
        cust = self.api.post(
            f"{self.PARTIES}/",
            {"type": "Customer", "name": "Acme Traders", "phone": "9876543210"},
            format="json",
        )
        self.assertEqual(cust.status_code, 201, cust.content)
        self.assertTrue(cust.json()["code"].startswith("CUST-"), cust.json())

        vend = self.api.post(
            f"{self.PARTIES}/",
            {"type": "Vendor", "name": "Steel Supplier Pvt Ltd"},
            format="json",
        )
        self.assertEqual(vend.status_code, 201, vend.content)
        self.assertTrue(vend.json()["code"].startswith("VEND-"), vend.json())

    def test_create_get_update_party(self):
        created = self.api.post(
            f"{self.PARTIES}/", {"type": "Customer", "name": "Beta Traders"},
            format="json",
        ).json()
        got = self.api.get(f"{self.PARTIES}/{created['id']}/")
        self.assertEqual(got.status_code, 200)
        self.assertEqual(got.json()["name"], "Beta Traders")

        patched = self.api.patch(
            f"{self.PARTIES}/{created['id']}/",
            {"name": "Beta Pvt Ltd", "gstin": "27AAAAA0000A1Z5"},
            format="json",
        )
        self.assertEqual(patched.status_code, 200, patched.content)
        self.assertEqual(patched.json()["name"], "Beta Pvt Ltd")
        self.assertEqual(patched.json()["gstin"], "27AAAAA0000A1Z5")

    def test_duplicate_party_code_rejected_within_tenant(self):
        Party.objects.create(
            client=self.tenant, code="CUST-DUP", type="Customer", name="First",
        )
        resp = self.api.post(
            f"{self.PARTIES}/",
            {"type": "Customer", "name": "Second", "code": "CUST-DUP"},
            format="json",
        )
        self.assertIn(resp.status_code, (400, 409), resp.content)

    def test_same_party_code_allowed_in_other_tenant(self):
        Party.objects.create(
            client=self.tenant, code="CUST-SHARED", type="Customer", name="Mine",
        )
        other_stage_party = Party.objects.create(
            client=self.other, code="CUST-SHARED", type="Customer", name="Theirs",
        )
        self.assertNotEqual(other_stage_party.client_id, self.tenant.id)
        self.assertEqual(Party.objects.filter(code="CUST-SHARED").count(), 2)

    def test_list_is_tenant_scoped(self):
        Party.objects.create(
            client=self.tenant, code="CUST-A1", type="Customer", name="Mine Co",
        )
        Party.objects.create(
            client=self.other, code="CUST-B1", type="Customer", name="Theirs Co",
        )
        mine = self.api.get(f"{self.PARTIES}/", {"page_size": 100})
        names = {r["name"] for r in mine.json()["results"]}
        self.assertIn("Mine Co", names)
        self.assertNotIn("Theirs Co", names)


class PartyContactRealLifeTests(MastersBase):
    """One primary contact per customer; many secondary contacts allowed."""

    def setUp(self):
        super().setUp()
        self.party = Party.objects.create(
            client=self.tenant, code="CUST-CT1", type="Customer", name="Contact Co",
        )

    def test_only_one_primary_contact_per_party(self):
        PartyContact.objects.create(
            client=self.tenant, party=self.party, name="Primary Contact", is_primary=True,
        )
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                PartyContact.objects.create(
                    client=self.tenant, party=self.party, name="Second Primary",
                    is_primary=True,
                )

    def test_multiple_secondary_contacts_allowed(self):
        PartyContact.objects.create(client=self.tenant, party=self.party, name="Contact A")
        PartyContact.objects.create(client=self.tenant, party=self.party, name="Contact B")
        self.assertEqual(self.party.contacts.count(), 2)


class PartyOwnerScopeRealLifeTests(MastersBase):
    """A salesperson sees their own, unassigned and vendor parties - not peers'."""

    def setUp(self):
        super().setUp()
        self.mine = Party.objects.create(
            client=self.tenant, code="CUST-OWN1", type="Customer", name="Mine Ltd",
            owner=self.se1,
        )
        self.theirs = Party.objects.create(
            client=self.tenant, code="CUST-OWN2", type="Customer", name="Theirs Ltd",
            owner=self.se2,
        )
        self.unassigned = Party.objects.create(
            client=self.tenant, code="CUST-OWN3", type="Customer", name="Nobody Ltd",
        )
        self.vendor = Party.objects.create(
            client=self.tenant, code="VEND-OWN1", type="Vendor", name="Steel Supplier",
        )

    def test_salesperson_sees_own_unassigned_and_vendors(self):
        resp = as_user(self.se1).get(f"{self.PARTIES}/", {"page_size": 100})
        self.assertEqual(resp.status_code, 200, resp.content)
        ids = {r["id"] for r in resp.json()["results"]}
        self.assertEqual(ids, {str(self.mine.id), str(self.unassigned.id), str(self.vendor.id)})

    def test_salesperson_cannot_open_peers_customer(self):
        api = as_user(self.se1)
        self.assertEqual(api.get(f"{self.PARTIES}/{self.theirs.id}/").status_code, 404)
        self.assertEqual(api.get(f"{self.PARTIES}/{self.mine.id}/").status_code, 200)

    def test_manager_sees_every_customer(self):
        resp = self.api.get(f"{self.PARTIES}/customers/", {"page_size": 100})
        self.assertEqual(
            resp.status_code, 200,
            {r["id"] for r in resp.json()["results"]},
            {str(self.mine.id), str(self.theirs.id), str(self.unassigned.id)},
        )


# ---------------------------------------------------------------------------
# Items, categories, units, grades
# ---------------------------------------------------------------------------
class ItemCategoryUnitTests(MastersBase):
    """Categories, units and grades support the item master."""

    def setUp(self):
        super().setUp()
        self.sheet = ItemType.objects.create(client=self.tenant, code="SHEET", name="Metal Sheet")
        self.rod = ItemType.objects.create(client=self.tenant, code="ROD", name="Rod")
        self.unit = Unit.objects.create(client=self.tenant, code="KG", label="Kilogram")

    def test_unit_create_and_duplicate_code_rejected(self):
        resp = self.api.post(
            f"{self.INVENTORY}/units/", {"code": "PCS", "label": "Pieces"}, format="json",
        )
        self.assertEqual(resp.status_code, 201, resp.content)
        dup = self.api.post(
            f"{self.INVENTORY}/units/", {"code": "PCS", "label": "Pieces 2"}, format="json",
        )
        self.assertIn(dup.status_code, (400, 409), dup.content)

    def test_material_grade_defaults_and_duplicate_code(self):
        grade = MaterialGrade.objects.create(
            client=self.tenant, code="MS", name="Mild Steel", density=Decimal("7.8500"),
        )
        self.assertEqual(grade.family, "Mild Steel")
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                MaterialGrade.objects.create(client=self.tenant, code="MS", name="MS Again")

    def test_duplicate_category_name_same_item_type_rejected_other_type_allowed(self):
        first = self.api.post(
            f"{self.INVENTORY}/categories/",
            {"name": "Mild Steel", "itemTypeId": str(self.sheet.id),
             "defaultUnitId": str(self.unit.id)},
            format="json",
        )
        self.assertEqual(first.status_code, 201, first.content)
        dup = self.api.post(
            f"{self.INVENTORY}/categories/",
            {"name": "Mild Steel", "itemTypeId": str(self.sheet.id)},
            format="json",
        )
        self.assertEqual(dup.status_code, 400, dup.content)
        other_type = self.api.post(
            f"{self.INVENTORY}/categories/",
            {"name": "Mild Steel", "itemTypeId": str(self.rod.id)},
            format="json",
        )
        self.assertEqual(other_type.status_code, 201, other_type.content)


class ItemSkuTests(MastersBase):
    """Items carry unique SKUs per tenant; type resolves from category."""

    def setUp(self):
        super().setUp()
        self.sheet = ItemType.objects.create(client=self.tenant, code="SHEET", name="Metal Sheet")
        self.beam = ItemType.objects.create(client=self.tenant, code="BEAM", name="Beam")
        self.category = ItemCategory.objects.create(
            client=self.tenant, code="CAT-SHEET", name="MS Sheet", item_type=self.sheet,
        )

    def _payload(self, **extra):
        body = {
            "sku": "ANG-MS-001", "name": "MS Sheet 2mm",
            "categoryId": str(self.category.id),
            "costPrice": "100", "sellingPrice": "120",
        }
        body.update(extra)
        return body

    def test_create_item_resolves_type_from_category(self):
        resp = self.api.post(f"{self.INVENTORY}/items/", self._payload(), format="json")
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(resp.data["itemTypeId"], str(self.sheet.id))
        self.assertEqual(resp.data["sku"], "ANG-MS-001")

    def test_incompatible_item_type_rejected(self):
        resp = self.api.post(
            f"{self.INVENTORY}/items/", self._payload(itemTypeId=str(self.beam.id)), format="json",
        )
        self.assertEqual(resp.status_code, 400, resp.content)

    def test_duplicate_sku_rejected_within_tenant(self):
        Item.objects.create(
            client=self.tenant, sku="DUP-001", name="Original", category=self.category,
            item_type=self.sheet, cost_price=Decimal("10"), selling_price=Decimal("12"),
        )
        resp = self.api.post(f"{self.INVENTORY}/items/", self._payload(sku="DUP-001"), format="json")
        self.assertEqual(resp.status_code, 400, resp.content)

    def test_same_sku_allowed_in_other_tenant(self):
        Item.objects.create(
            client=self.tenant, sku="SHARED-001", name="Mine", category=self.category,
            item_type=self.sheet, cost_price=Decimal("10"), selling_price=Decimal("12"),
        )
        other_type = ItemType.objects.create(client=self.other, code="SHEET", name="Metal Sheet")
        other_cat = ItemCategory.objects.create(
            client=self.other, code="CAT-SHEET", name="MS Sheet", item_type=other_type,
        )
        Item.objects.create(
            client=self.other, sku="SHARED-001", name="Theirs", category=other_cat,
            item_type=other_type, cost_price=Decimal("10"), selling_price=Decimal("12"),
        )
        self.assertEqual(Item.objects.filter(sku="SHARED-001").count(), 2)

