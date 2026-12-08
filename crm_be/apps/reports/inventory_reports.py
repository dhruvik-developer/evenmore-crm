"""Phase 9 -- 4-level inventory & manufacturing reports."""
from django.db.models import F, Q, Sum
from django.db.models.functions import Coalesce
from rest_framework.response import Response

from apps.core.money import ZERO, D, round2, round4
from apps.core.pagination import envelope
from apps.masters.models import ITEM_TIERS, Item, ItemPart, kinds_for_tier, tier_for_kind


def _items_for_filters(client_id, request):
    qs = Item.objects.filter(client_id=client_id, deleted_at__isnull=True).exclude(item_kind="Service")
    tier = request.query_params.get("tier") or request.query_params.get("category")
    if tier and tier in ITEM_TIERS:
        qs = qs.filter(item_kind__in=kinds_for_tier(tier))
    sku = (request.query_params.get("sku") or "").strip()
    if sku:
        qs = qs.filter(Q(sku__icontains=sku) | Q(name__icontains=sku))
    return qs


def category_inventory_summary(request, client_id):
    location_id = request.query_params.get("locationId") or None
    items = list(_items_for_filters(client_id, request).only("id", "item_kind", "cost_price", "reorder_level"))
    stock.annotate_items_with_stock(client_id, items, location_id=location_id)
    buckets = mfg.stock_buckets(client_id, [i.id for i in items], location_id=location_id)

    summary = {
        key: {
            "tier": key,
            "category": label,
            "itemCount": 0,
            "onHandQty": ZERO,
            "reservedSalesQty": ZERO,
            "reservedProductionQty": ZERO,
            "inProductionQty": ZERO,
            "availableQty": ZERO,
            "rejectedQty": ZERO,
            "stockValue": ZERO,
        }
        for key, (_, label, _) in ITEM_TIERS.items()
    }
    for item in items:
        t = tier_for_kind(item.item_kind)
        if t not in summary:
            continue
        b = buckets.get(item.id, {})
        row = summary[t]
        on_hand = D(item.on_hand_qty or ZERO)
        res_sales = D(b.get("reserved") or ZERO)
        res_prod = D(b.get("reservedForProduction") or ZERO)
        row["itemCount"] += 1
        row["onHandQty"] += on_hand
        row["reservedSalesQty"] += res_sales
        row["reservedProductionQty"] += res_prod
        row["inProductionQty"] += D(b.get("issued") or ZERO)
        row["availableQty"] += max(on_hand - res_sales - res_prod, ZERO)
        row["rejectedQty"] += D(b.get("rejected") or ZERO)
        row["stockValue"] += round2(on_hand * D(item.cost_price or ZERO))

    rows = []
    for row in summary.values():
        rows.append(
            {
                **row,
                "onHandQty": round4(row["onHandQty"]),
                "reservedSalesQty": round4(row["reservedSalesQty"]),
                "reservedProductionQty": round4(row["reservedProductionQty"]),
                "inProductionQty": round4(row["inProductionQty"]),
                "availableQty": round4(row["availableQty"]),
                "rejectedQty": round4(row["rejectedQty"]),
                "stockValue": round2(row["stockValue"]),
            }
        )
    return Response(envelope(rows))


def _consumption_by_tier(request, client_id, tier_key, date_from, date_to):
    qs = ManufacturingOrderLine.objects.filter(
        client_id=client_id,
        deleted_at__isnull=True,
        manufacturing_order__deleted_at__isnull=True,
        item__item_kind__in=kinds_for_tier(tier_key),
    ).exclude(manufacturing_order__status="Cancelled").select_related("item", "manufacturing_order", "manufacturing_order__item")

    sku = (request.query_params.get("sku") or "").strip()
    if sku:
        qs = qs.filter(Q(item__sku__icontains=sku) | Q(item__name__icontains=sku))
    if date_from:
        qs = qs.filter(manufacturing_order__created_at__date__gte=date_from)
    if date_to:
        qs = qs.filter(manufacturing_order__created_at__date__lte=date_to)
    location_id = request.query_params.get("locationId") or None
    if location_id:
        qs = qs.filter(manufacturing_order__location_id=location_id)

    rows = []
    for line in qs.order_by("-manufacturing_order__created_at")[:500]:
        rows.append(
            {
                "moNumber": line.manufacturing_order.mo_number,
                "outputSku": line.manufacturing_order.item.sku,
                "outputName": line.manufacturing_order.item.name,
                "componentSku": line.item.sku,
                "componentName": line.item.name,
                "uom": line.item.uom,
                "requiredQty": round4(line.required_qty),
                "issuedQty": round4(line.issued_qty),
                "consumedQty": round4(line.consumed_qty),
                "wastageQty": round4(line.wastage_qty),
                "consumedValue": round2(line.consumed_value),
                "wastageValue": round2(line.wastage_value),
                "status": line.manufacturing_order.status,
            }
        )
    return Response(envelope(rows))


def raw_material_consumption(request, client_id, date_from, date_to):
    return _consumption_by_tier(request, client_id, "raw_material", date_from, date_to)


def parts_consumption(request, client_id, date_from, date_to):
    return _consumption_by_tier(request, client_id, "spare_part", date_from, date_to)


def _production_by_tier(request, client_id, tier_key, date_from, date_to):
    qs = ManufacturingBatch.objects.filter(
        client_id=client_id,
        deleted_at__isnull=True,
        manufacturing_order__deleted_at__isnull=True,
        manufacturing_order__item__item_kind__in=kinds_for_tier(tier_key),
    ).exclude(manufacturing_order__status="Cancelled").select_related("manufacturing_order", "manufacturing_order__item", "location")

    sku = (request.query_params.get("sku") or "").strip()
    if sku:
        qs = qs.filter(Q(manufacturing_order__item__sku__icontains=sku) | Q(manufacturing_order__item__name__icontains=sku))
    if date_from:
        qs = qs.filter(produced_date__gte=date_from)
    if date_to:
        qs = qs.filter(produced_date__lte=date_to)
    location_id = request.query_params.get("locationId") or None
    if location_id:
        qs = qs.filter(location_id=location_id)

    rows = [
        {
            "moNumber": b.manufacturing_order.mo_number,
            "batchNumber": b.batch_number,
            "producedDate": str(b.produced_date),
            "sku": b.manufacturing_order.item.sku,
            "itemName": b.manufacturing_order.item.name,
            "acceptedQty": round4(b.accepted_qty),
            "rejectedQty": round4(b.rejected_qty),
            "materialCost": round2(b.material_cost),
            "wastageCost": round2(b.wastage_cost),
            "labourCost": round2(b.labour_cost),
            "overheadCost": round2(b.overhead_cost),
            "totalCost": round2(b.total_cost),
            "unitCost": round4(b.unit_cost or ZERO),
            "warehouse": b.location.name if b.location else None,
        }
        for b in qs.order_by("-produced_date", "-created_at")[:500]
    ]
    return Response(envelope(rows))


def in_house_production(request, client_id, date_from, date_to):
    return _production_by_tier(request, client_id, "in_house_part", date_from, date_to)


def final_product_production(request, client_id, date_from, date_to):
    return _production_by_tier(request, client_id, "final_product", date_from, date_to)


def bom_material_requirement(request, client_id):
    qty_mult = D(request.query_params.get("qty") or 1)
    if qty_mult <= 0:
        qty_mult = D(1)
    parents = _items_for_filters(client_id, request).filter(
        item_kind__in=kinds_for_tier("in_house_part") + kinds_for_tier("final_product")
    )
    bom_lines = (
        ItemPart.objects.filter(parent_item__in=parents, deleted_at__isnull=True)
        .select_related("parent_item", "part_item")
        .order_by("parent_item__sku", "part_item__sku")
    )
    part_ids = list({bl.part_item_id for bl in bom_lines})
    buckets = mfg.stock_buckets(client_id, part_ids)
    rows = []
    for bl in bom_lines:
        req = round4(D(bl.required_qty) * qty_mult)
        b = buckets.get(bl.part_item_id, {})
        avail = max(D(b.get("available") or ZERO) - D(b.get("reservedForProduction") or ZERO), ZERO)
        t = tier_for_kind(bl.part_item.item_kind)
        rows.append(
            {
                "parentSku": bl.parent_item.sku,
                "parentName": bl.parent_item.name,
                "componentSku": bl.part_item.sku,
                "componentName": bl.part_item.name,
                "componentCategory": ITEM_TIERS[t][1] if t in ITEM_TIERS else None,
                "uom": bl.uom or bl.part_item.uom,
                "perUnitQty": round4(bl.required_qty),
                "requiredQty": req,
                "availableQty": round4(avail),
                "shortageQty": round4(max(req - avail, ZERO)),
                "estimatedCost": round2(req * D(bl.part_item.cost_price or ZERO)),
            }
        )
    return Response(envelope(rows))


def production_cost(request, client_id, date_from, date_to):
    qs = ManufacturingBatch.objects.filter(
        client_id=client_id,
        deleted_at__isnull=True,
        manufacturing_order__deleted_at__isnull=True,
    ).exclude(manufacturing_order__status="Cancelled").select_related("manufacturing_order", "manufacturing_order__item")

    tier = request.query_params.get("tier") or request.query_params.get("category")
    if tier and tier in ITEM_TIERS:
        qs = qs.filter(manufacturing_order__item__item_kind__in=kinds_for_tier(tier))
    sku = (request.query_params.get("sku") or "").strip()
    if sku:
        qs = qs.filter(Q(manufacturing_order__item__sku__icontains=sku) | Q(manufacturing_order__item__name__icontains=sku))
    if date_from:
        qs = qs.filter(produced_date__gte=date_from)
    if date_to:
        qs = qs.filter(produced_date__lte=date_to)

    rows = []
    for b in qs.order_by("-produced_date")[:500]:
        t = tier_for_kind(b.manufacturing_order.item.item_kind)
        rows.append(
            {
                "moNumber": b.manufacturing_order.mo_number,
                "batchNumber": b.batch_number,
                "producedDate": str(b.produced_date),
                "sku": b.manufacturing_order.item.sku,
                "itemName": b.manufacturing_order.item.name,
                "category": ITEM_TIERS[t][1] if t in ITEM_TIERS else None,
                "acceptedQty": round4(b.accepted_qty),
                "materialCost": round2(b.material_cost),
                "wastageCost": round2(b.wastage_cost),
                "labourCost": round2(b.labour_cost),
                "overheadCost": round2(b.overhead_cost),
                "totalCost": round2(b.total_cost),
                "unitCost": round4(b.unit_cost or ZERO),
            }
        )
    return Response(envelope(rows))


def po_inventory_inward(request, client_id, date_from, date_to):
    qs = GoodsReceiptLine.objects.filter(
        client_id=client_id,
        deleted_at__isnull=True,
        goods_receipt__deleted_at__isnull=True,
    ).exclude(goods_receipt__status="Cancelled").select_related(
        "goods_receipt", "goods_receipt__purchase_order", "goods_receipt__party", "goods_receipt__location", "item"
    )
    tier = request.query_params.get("tier") or request.query_params.get("category")
    if tier and tier in ITEM_TIERS:
        qs = qs.filter(item__item_kind__in=kinds_for_tier(tier))
    sku = (request.query_params.get("sku") or "").strip()
    if sku:
        qs = qs.filter(Q(item__sku__icontains=sku) | Q(item__name__icontains=sku))
    if date_from:
        qs = qs.filter(goods_receipt__receipt_date__gte=date_from)
    if date_to:
        qs = qs.filter(goods_receipt__receipt_date__lte=date_to)
    location_id = request.query_params.get("locationId") or None
    if location_id:
        qs = qs.filter(goods_receipt__location_id=location_id)

    rows = []
    for gl in qs.order_by("-goods_receipt__receipt_date", "-created_at")[:500]:
        grn = gl.goods_receipt
        t = tier_for_kind(gl.item.item_kind)
        rows.append(
            {
                "grnNumber": grn.grn_number,
                "poNumber": grn.purchase_order.po_number if grn.purchase_order else None,
                "receiptDate": str(grn.receipt_date),
                "vendorName": grn.party.name if grn.party else None,
                "warehouse": grn.location.name if grn.location else None,
                "sku": gl.item.sku,
                "itemName": gl.item.name,
                "category": ITEM_TIERS[t][1] if t in ITEM_TIERS else None,
                "orderedQty": round4(gl.ordered_qty),
                "receivedQty": round4(gl.weighed_qty if gl.weighed_qty is not None else gl.received_qty),
                "rejectedQty": round4(gl.rejected_qty),
                "unitCost": round4(gl.unit_cost),
                "qcStatus": grn.qc_status,
            }
        )
    return Response(envelope(rows))


def sku_stock_ledger(request, client_id, date_from, date_to):
    qs = StockMovement.objects.filter(
        client_id=client_id, deleted_at__isnull=True
    ).select_related("item", "location", "created_by")

    tier = request.query_params.get("tier") or request.query_params.get("category")
    if tier and tier in ITEM_TIERS:
        qs = qs.filter(item__item_kind__in=kinds_for_tier(tier))
    sku = (request.query_params.get("sku") or "").strip()
    if sku:
        qs = qs.filter(Q(item__sku__icontains=sku) | Q(item__name__icontains=sku))
    if date_from:
        qs = qs.filter(movement_date__gte=date_from)
    if date_to:
        qs = qs.filter(movement_date__lte=date_to)
    location_id = request.query_params.get("locationId") or None
    if location_id:
        qs = qs.filter(location_id=location_id)

    rows = []
    for mv in qs.order_by("-movement_date", "-created_at")[:500]:
        t = tier_for_kind(mv.item.item_kind)
        rows.append(
            {
                "transactionId": str(mv.id),
                "movementDate": str(mv.movement_date),
                "type": mv.type,
                "sku": mv.item.sku,
                "itemName": mv.item.name,
                "category": ITEM_TIERS[t][1] if t in ITEM_TIERS else None,
                "quantity": round4(mv.effective_quantity),
                "uom": mv.uom or mv.item.uom,
                "unitCost": round4(mv.unit_cost or ZERO),
                "warehouse": mv.location.name if mv.location else None,
                "referenceType": mv.reference_type,
                "referenceNumber": mv.reference_number,
                "batchNumber": mv.batch_number,
                "user": mv.created_by.name if mv.created_by else None,
            }
        )
    return Response(envelope(rows))


def wastage_rejection(request, client_id, date_from, date_to):
    batches = ManufacturingBatch.objects.filter(
        client_id=client_id,
        deleted_at__isnull=True,
        manufacturing_order__deleted_at__isnull=True,
        rejected_qty__gt=0,
    ).exclude(manufacturing_order__status="Cancelled").select_related("manufacturing_order", "manufacturing_order__item")

    tier = request.query_params.get("tier") or request.query_params.get("category")
    if tier and tier in ITEM_TIERS:
        batches = batches.filter(manufacturing_order__item__item_kind__in=kinds_for_tier(tier))
    sku = (request.query_params.get("sku") or "").strip()
    if sku:
        batches = batches.filter(Q(manufacturing_order__item__sku__icontains=sku) | Q(manufacturing_order__item__name__icontains=sku))
    if date_from:
        batches = batches.filter(produced_date__gte=date_from)
    if date_to:
        batches = batches.filter(produced_date__lte=date_to)

    rows = [
        {
            "source": "Production Rejection",
            "reference": f"{b.manufacturing_order.mo_number} / {b.batch_number}",
            "date": str(b.produced_date),
            "sku": b.manufacturing_order.item.sku,
            "itemName": b.manufacturing_order.item.name,
            "rejectedQty": round4(b.rejected_qty),
            "wastageCost": round2(b.wastage_cost),
            "reason": b.rejection_reason,
        }
        for b in batches.order_by("-produced_date")[:250]
    ]

    wastage_lines = ManufacturingOrderLine.objects.filter(
        client_id=client_id,
        deleted_at__isnull=True,
        manufacturing_order__deleted_at__isnull=True,
        wastage_qty__gt=0,
    ).exclude(manufacturing_order__status="Cancelled").select_related("item", "manufacturing_order")
    if tier and tier in ITEM_TIERS:
        wastage_lines = wastage_lines.filter(item__item_kind__in=kinds_for_tier(tier))
    if sku:
        wastage_lines = wastage_lines.filter(Q(item__sku__icontains=sku) | Q(item__name__icontains=sku))
    if date_from:
        wastage_lines = wastage_lines.filter(manufacturing_order__created_at__date__gte=date_from)
    if date_to:
        wastage_lines = wastage_lines.filter(manufacturing_order__created_at__date__lte=date_to)

    for line in wastage_lines[:250]:
        rows.append(
            {
                "source": "Material Wastage",
                "reference": line.manufacturing_order.mo_number,
                "date": str(line.manufacturing_order.created_at.date()),
                "sku": line.item.sku,
                "itemName": line.item.name,
                "rejectedQty": round4(line.wastage_qty),
                "wastageCost": round2(line.wastage_value),
                "reason": line.notes,
            }
        )
    return Response(envelope(rows))


def material_availability(request, client_id):
    location_id = request.query_params.get("locationId") or None
    items = list(_items_for_filters(client_id, request).only("id", "sku", "name", "item_kind", "uom", "reorder_level"))
    buckets = mfg.stock_buckets(client_id, [i.id for i in items], location_id=location_id)
    rows = []
    for item in items:
        b = buckets.get(item.id, {})
        on_hand = D(b.get("onHand") or ZERO)
        res_sales = D(b.get("reserved") or ZERO)
        res_prod = D(b.get("reservedForProduction") or ZERO)
        avail = max(on_hand - res_sales - res_prod, ZERO)
        t = tier_for_kind(item.item_kind)
        rows.append(
            {
                "sku": item.sku,
                "itemName": item.name,
                "category": ITEM_TIERS[t][1] if t in ITEM_TIERS else None,
                "uom": item.uom,
                "onHandQty": round4(on_hand),
                "reservedSalesQty": round4(res_sales),
                "reservedProductionQty": round4(res_prod),
                "inProductionQty": round4(b.get("issued") or ZERO),
                "availableQty": round4(avail),
                "reorderLevel": round4(item.reorder_level or ZERO),
            }
        )
    return Response(envelope(rows))


def purchased_vs_manufactured(request, client_id, date_from, date_to):
    items = list(_items_for_filters(client_id, request).only("id", "sku", "name", "item_kind", "uom"))
    item_map = {i.id: i for i in items}
    mv_qs = StockMovement.objects.filter(
        client_id=client_id,
        deleted_at__isnull=True,
        item_id__in=item_map.keys(),
        type__in=["PURCHASE", "PRODUCTION_RECEIPT"],
    )
    if date_from:
        mv_qs = mv_qs.filter(movement_date__gte=date_from)
    if date_to:
        mv_qs = mv_qs.filter(movement_date__lte=date_to)

    eff = Coalesce("weighed_qty", "quantity")
    agg = mv_qs.values("item_id", "type").annotate(qty=Sum(eff))
    totals = {}
    for row in agg:
        bucket = totals.setdefault(row["item_id"], {"purchased": ZERO, "manufactured": ZERO})
        if row["type"] == "PURCHASE":
            bucket["purchased"] += D(row["qty"] or ZERO)
        elif row["type"] == "PRODUCTION_RECEIPT":
            bucket["manufactured"] += D(row["qty"] or ZERO)

    rows = []
    for item in items:
        t = tier_for_kind(item.item_kind)
        d = totals.get(item.id, {"purchased": ZERO, "manufactured": ZERO})
        rows.append(
            {
                "sku": item.sku,
                "itemName": item.name,
                "category": ITEM_TIERS[t][1] if t in ITEM_TIERS else None,
                "uom": item.uom,
                "purchasedQty": round4(d["purchased"]),
                "manufacturedQty": round4(d["manufactured"]),
                "totalInwardQty": round4(d["purchased"] + d["manufactured"]),
            }
        )
    return Response(envelope(rows))
