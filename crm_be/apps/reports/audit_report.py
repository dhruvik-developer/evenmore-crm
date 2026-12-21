"""XLSX export builder for reports (reports/views.py)."""
from io import BytesIO

import openpyxl
from openpyxl.styles import Font


def build_xlsx(payload, rows, columns=None):
    """Build an XLSX workbook from report rows and return raw bytes."""
    wb = openpyxl.Workbook()
    ws = wb.active
    title = (payload.get("title") if isinstance(payload, dict) else None) or "Report"
    ws.title = str(title)[:31]

    rows = list(rows or [])
    if columns:
        headers = [
            (col.get("label") or col.get("key") or "") if isinstance(col, dict) else str(col)
            for col in columns
        ]
        keys = [
            (col.get("key") or col.get("label") or "") if isinstance(col, dict) else str(col)
            for col in columns
        ]
    elif rows and isinstance(rows[0], dict):
        keys = list(rows[0].keys())
        headers = keys
    else:
        keys = []
        headers = []

    if headers:
        ws.append(headers)
        for cell in ws[1]:
            cell.font = Font(bold=True)

    for row in rows:
        if isinstance(row, dict):
            ws.append([_cell_value(row.get(k)) for k in keys])
        elif isinstance(row, (list, tuple)):
            ws.append([_cell_value(v) for v in row])
        else:
            ws.append([_cell_value(row)])

    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _cell_value(val):
    if val is None or isinstance(val, (str, int, float, bool)):
        return val
    return str(val)
