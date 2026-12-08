"""A small multi-sheet .xlsx export helper."""
import io

from django.http import HttpResponse

XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def workbook_response(filename, sheets):
    """``sheets`` is ``[(title, [(header, key), ...], rows), ...]``."""
    import openpyxl
    from openpyxl.styles import Font

    workbook = openpyxl.Workbook()
    workbook.remove(workbook.active)
    for title, columns, rows in sheets:
        sheet = workbook.create_sheet(title=title[:31])
        sheet.append([header for header, _ in columns])
        for cell in sheet[1]:
            cell.font = Font(bold=True)
        for row in rows:
            sheet.append([_cell(row.get(key)) for _, key in columns])
        for index, (header, _) in enumerate(columns, start=1):
            sheet.column_dimensions[openpyxl.utils.get_column_letter(index)].width = max(
                12, min(40, len(header) + 4)
            )
    buffer = io.BytesIO()
    workbook.save(buffer)
    response = HttpResponse(buffer.getvalue(), content_type=XLSX_TYPE)
    response["Content-Disposition"] = f'attachment; filename="{filename}"'
    return response


#: A cell starting with one of these is run as a formula by Excel / Sheets.
FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def _is_number(text):
    try:
        float(text)
    except (TypeError, ValueError):
        return False
    return text.strip() == text


def _cell(value):
    """A safe cell value. Text that a spreadsheet would treat as a formula is
    prefixed with ``'``; numbers -- and numeric text such as ``-12.50`` -- are left alone."""
    if value is None or isinstance(value, (bool, int, float)):
        return value
    text = value if isinstance(value, str) else str(value)
    if text[:1] in FORMULA_PREFIXES and not _is_number(text):
        return "'" + text
    return text
