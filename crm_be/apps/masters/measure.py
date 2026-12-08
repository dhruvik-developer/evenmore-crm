"""
Standard measurement per purchase unit, MOQ and measurement-based costing.

An item (Raw Material / Part alike) can carry the standard size of ONE
purchase unit -- e.g. a rod is ``12 x 2 foot`` -- and a *measure quantity per
purchase unit* used for conversion (``1 rod = 12 foot``). The item's
``cost_price`` is per **purchase unit**, so::

    cost per measure unit = cost_price / measure_qty_per_unit
                          (Rs 1,200 per 12-foot rod -> Rs 100 per foot)

A stock unit is ``1 / unit_conversion_factor`` of a purchase unit (the GRN
posting rule: purchase qty x factor = stock qty), so::

    cost per stock unit   = cost_price / unit_conversion_factor

A BOM line that uses a project-specific measure (2 foot of that rod) is
converted to the item's measure unit, then::

    stock qty per finished unit = measure_qty / measure_qty_per_unit x factor
    unit cost per finished unit = measure_qty x cost per measure unit  (Rs 200)
    line cost                   = unit cost x target quantity

Only length (mm / cm / m / inch / foot) and weight (g / kg / ton) units
convert between each other; any other unit must match the item's own unit.
"""
from decimal import Decimal

from apps.core.exceptions import ValidationFailed
from apps.core.money import ZERO, D, round4

#: Suggested units for the item form. ``measure_unit`` is free text, so a
#: custom unit (e.g. "sq ft", "roll") is stored as typed.
MEASURE_UNITS = ("foot", "meter", "mm", "inch", "kg", "pcs")

#: unit alias -> (dimension, factor to the dimension's base unit)
_UNIT_TABLE = {}
for _aliases, _dim, _factor in (
    (("mm", "millimeter", "millimetre"), "length", "0.001"),
    (("cm", "centimeter", "centimetre"), "length", "0.01"),
    (("m", "meter", "metre", "mtr", "meters", "metres"), "length", "1"),
    (("in", "inch", "inches"), "length", "0.0254"),
    (("ft", "foot", "feet"), "length", "0.3048"),
    (("g", "gm", "gram", "grams"), "weight", "0.001"),
    (("kg", "kgs", "kilogram", "kilograms"), "weight", "1"),
    (("ton", "tonne", "mt"), "weight", "1000"),
):
    for _alias in _aliases:
        _UNIT_TABLE[_alias] = (_dim, Decimal(_factor))


def _norm(unit):
    return str(unit or "").strip().lower()


def convert_measure(qty, from_unit, to_unit):
    """``qty`` in ``from_unit`` expressed in ``to_unit``; None if incompatible.

    A blank unit on either side means "the same unit".
    """
    qty = D(qty)
    src, dst = _norm(from_unit), _norm(to_unit)
    if not src or not dst or src == dst:
        return qty
    a, b = _UNIT_TABLE.get(src), _UNIT_TABLE.get(dst)
    if a and b and a[0] == b[0]:
        return qty * a[1] / b[1]
    return None


def measure_label(length, width=None, height=None, unit=None):
    """``"12 x 2 foot"`` (the axes that are set, joined by a multiplication sign)."""
    parts = []
    for value in (length, width, height):
        if value not in (None, "") and D(value) > ZERO:
            parts.append(format(D(value).normalize(), "f"))
    if not parts:
        return None
    label = " × ".join(parts)
    return f"{label} {unit}".strip() if unit else label


def item_measure_label(item):
    return measure_label(item.measure_length, item.measure_width, item.measure_height, item.measure_unit)


def conversion_factor(item):
    factor = D(getattr(item, "unit_conversion_factor", 1) or 1)
    return factor if factor > ZERO else Decimal("1")


def cost_per_stock_unit(item):
    """``cost_price`` (per purchase unit) / stock units per purchase unit."""
    return D(item.cost_price) / conversion_factor(item)


def cost_per_measure_unit(item):
    """``cost_price / measure_qty_per_unit`` or None when no measure is set."""
    measure = D(getattr(item, "measure_qty_per_unit", None))
    if measure <= ZERO:
        return None
    return D(item.cost_price) / measure


def moq_in_stock_units(item):
    """The item's MOQ (purchase units) in stock units (0 when not set)."""
    moq = D(getattr(item, "moq", None))
    return moq * conversion_factor(item) if moq > ZERO else ZERO


def measure_summary(item):
    """Read-only reference block for screens (master values, never edited)."""
    per_measure = cost_per_measure_unit(item)
    return {
        "purchaseUnit": item.purchase_unit or item.uom,
        "stockUnit": item.uom,
        "unitConversionFactor": D(item.unit_conversion_factor or 1),
        "measureLength": item.measure_length,
        "measureWidth": item.measure_width,
        "measureHeight": item.measure_height,
        "measureUnit": item.measure_unit,
        "measureQtyPerUnit": item.measure_qty_per_unit,
        "measureLabel": item_measure_label(item),
        "moq": item.moq,
        "costPrice": round4(item.cost_price),
        "costPerMeasureUnit": round4(per_measure) if per_measure is not None else None,
        "costPerStockUnit": round4(cost_per_stock_unit(item)),
    }


def bom_line_costing(item, *, per_unit_qty=None, measure_qty=None, measure_unit=None, field="lines"):
    """Stock qty and cost per finished unit for one BOM line.

    ``measure_qty`` (in ``measure_unit``, default the item's measure unit) is
    the project-specific usage -- e.g. 2 foot of a 12-foot rod. When the item
    has a measure quantity per purchase unit it overrides ``per_unit_qty``
    (the server derives it; client numbers are not trusted). Otherwise
    ``per_unit_qty`` (stock units) drives the cost.

    Returns ``{"perUnitQty", "measureQty", "measureUnit", "unitCost"}`` with
    ``perUnitQty`` / ``unitCost`` unrounded (None ``perUnitQty`` = not derivable).
    """
    measure_qty = D(measure_qty) if measure_qty not in (None, "") else None
    measure_unit = (str(measure_unit).strip() if measure_unit not in (None, "") else None) or (
        item.measure_unit if measure_qty is not None else None
    )
    if measure_qty is not None and measure_qty < ZERO:
        raise ValidationFailed(
            "The measurement per unit cannot be negative.",
            field_errors={f"{field}.measureQty": ["Must be zero or more."]},
        )
    item_measure = D(getattr(item, "measure_qty_per_unit", None))
    if measure_qty is not None and item_measure > ZERO:
        in_item_unit = convert_measure(measure_qty, measure_unit, item.measure_unit)
        if in_item_unit is None:
            raise ValidationFailed(
                f"{item.sku} is measured in {item.measure_unit}; {measure_unit} cannot be converted to it.",
                field_errors={f"{field}.measureUnit": [f"Use {item.measure_unit} or a compatible unit."]},
            )
        per_unit = in_item_unit / item_measure * conversion_factor(item)
        unit_cost = in_item_unit * D(item.cost_price) / item_measure
        return {
            "perUnitQty": per_unit, "measureQty": measure_qty, "measureUnit": measure_unit,
            "unitCost": unit_cost,
        }
    per_unit = D(per_unit_qty) if per_unit_qty not in (None, "") else None
    return {
        "perUnitQty": per_unit,
        "measureQty": measure_qty,
        "measureUnit": measure_unit,
        "unitCost": (per_unit * cost_per_stock_unit(item)) if per_unit is not None else None,
    }
