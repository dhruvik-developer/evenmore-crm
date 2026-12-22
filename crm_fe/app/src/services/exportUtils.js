import { jsPDF } from 'jspdf';
import { appAlert } from '../components/ui/useAsyncConfirm';
import html2canvas from 'html2canvas';
import { toPng } from 'html-to-image';
import { formatDisplayDateTime } from '../utils/dateUtils';

// A cell a spreadsheet would read as a formula (CSV / formula injection).
const FORMULA_START = /^[=+\-@\t\r]/;
// Plain numbers ("-180.00", "+5", "1e3") stay numbers even though they start with - or +.
const PURE_NUMBER = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;

/**
 * Neutralise a CSV cell: a text value starting with =, +, -, @, tab or CR gets
 * a leading single quote so Excel / Sheets treat it as text, never a formula.
 * Numbers (and strings that are pure numbers, e.g. "-180.00") are unchanged.
 */
export function sanitizeCsvCell(cell) {
    if (cell === null || cell === undefined) return '';
    if (typeof cell === 'number' || typeof cell === 'bigint' || typeof cell === 'boolean') return String(cell);
    const str = String(cell);
    if (FORMULA_START.test(str) && !PURE_NUMBER.test(str.trim())) return `'${str}`;
    return str;
}

/** One quoted CSV cell, formula-safe. */
export function escapeCsvCell(cell) {
    return `"${sanitizeCsvCell(cell).replace(/"/g, '""')}"`;
}

export function exportToCSV(filename, headers, rows) {
    const escapeCell = escapeCsvCell;
    const csvContent = [
        headers.map(escapeCell).join(','),
        ...rows.map((row) => row.map(escapeCell).join(',')),
    ].join('\r\n');
    // Add UTF-8 BOM for Excel compatibility
    const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `${filename.replace(/\s+/g, '_')}_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
}
/** `Report Name` → `Report_Name_2026-12-15.<ext>` (same stem as the CSV export). */
function datedFilename(filename, ext) {
    const stem = String(filename || 'export').trim().replace(/\s+/g, '_').replace(/[\\/:*?"<>|]+/g, '-');
    return `${stem}_${new Date().toISOString().slice(0, 10)}.${ext}`;
}

/** Plain-text cell value for XLSX / PDF ("" for null / undefined). */
function cellText(cell) {
    if (cell === null || cell === undefined) return '';
    if (cell instanceof Date) return formatDisplayDateTime(cell);
    return String(cell);
}

/**
 * Download a real .xlsx workbook (SheetJS, loaded on demand).
 *  - numbers stay numeric (sortable / summable in Excel)
 *  - every text cell is written as a typed string cell ("t: s", never "f"),
 *    so formula-looking text ("=HYPERLINK(…)") is shown, never evaluated
 *  - header row is frozen and filterable, columns are auto-sized
 */
export async function exportToXLSX(filename, headers, rows, sheetName = 'Report') {
    const XLSX = await import('xlsx');
    const toCell = (value) => {
        if (typeof value === 'number' && Number.isFinite(value)) return { t: 'n', v: value };
        if (typeof value === 'boolean') return { t: 'b', v: value };
        // "1234.50" (a pre-formatted plain number) is still a number in Excel.
        if (typeof value === 'string' && /^-?(0|[1-9]\d*)(\.\d+)?$/.test(value.trim()) && value.trim().length < 16) {
            return { t: 'n', v: Number(value) };
        }
        return { t: 's', v: cellText(value) };
    };
    const aoa = [headers.map((h) => ({ t: 's', v: cellText(h) })), ...rows.map((row) => row.map(toCell))];
    const ws = XLSX.utils.aoa_to_sheet(aoa);

    // Auto-size: widest cell per column (header included), clamped to a sane range.
    const colCount = Math.max(headers.length, ...rows.map((r) => r.length));
    ws['!cols'] = Array.from({ length: colCount }, (_, c) => {
        const widest = aoa.reduce((max, row) => Math.max(max, cellText(row[c]?.v).length), 0);
        return { wch: Math.min(Math.max(widest + 2, 10), 60) };
    });
    if (rows.length > 0 && colCount > 0) {
        ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: colCount - 1 } }) };
    }
    ws['!freeze'] = { xSplit: 0, ySplit: 1 };
    ws['!views'] = [{ state: 'frozen', ySplit: 1, xSplit: 0, topLeftCell: 'A2' }];

    const wb = XLSX.utils.book_new();
    // Sheet names: max 31 chars, none of []:*?/\
    const safeSheet = String(sheetName || 'Report').replace(/[[\]:*?/\\]/g, ' ').slice(0, 31) || 'Report';
    XLSX.utils.book_append_sheet(wb, ws, safeSheet);
    XLSX.writeFile(wb, datedFilename(filename, 'xlsx'), { compression: true });
}

/**
 * Download a table as a clean A4 PDF (jsPDF, no print dialog): report title,
 * optional subtitle, generation date, a shaded header row repeated on every
 * page, wrapped cells, zebra rows and "Page x of y" footers. Wide tables
 * (more than 6 columns) switch to landscape.
 */
export function exportToPDF(filename, title, headers, rows, subtitle = '') {
    const landscape = headers.length > 6;
    const pdf = new jsPDF({ orientation: landscape ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' });
    const pageW = pdf.internal.pageSize.getWidth();
    const pageH = pdf.internal.pageSize.getHeight();
    const margin = 36;
    const tableW = pageW - margin * 2;
    const fontSize = headers.length > 9 ? 7 : 8.5;
    const lineH = fontSize * 1.3;
    const padX = 5;
    const padY = 4;

    // Column widths: proportional to the longest text (capped), never below a minimum.
    const sample = rows.slice(0, 300);
    const weights = headers.map((h, c) => {
        const longest = sample.reduce((max, r) => Math.max(max, cellText(r[c]).length), cellText(h).length);
        return Math.min(Math.max(longest, 6), 40);
    });
    const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
    const widths = weights.map((w) => (w / totalWeight) * tableW);
    const isNumeric = headers.map((_, c) => sample.length > 0 && sample.every((r) => r[c] === null || r[c] === undefined || r[c] === '' || typeof r[c] === 'number'));

    // The built-in PDF fonts only cover Latin-1: spell out the rupee sign and
    // swap typographic dashes / bullets so nothing renders as garbage glyphs.
    const pdfText = (value) => cellText(value)
        .replace(/₹\s?/g, 'Rs. ')
        .replace(/[\u2013\u2014]/g, '-')
        .replace(/\u2022/g, '|')
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/[\u201C\u201D]/g, '"')
        .replace(/\u2026/g, '...');
    const wrap = (text, width) => pdf.splitTextToSize(pdfText(text), Math.max(width - padX * 2, 10));

    let y = margin;
    const drawHeaderBlock = () => {
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(15);
        pdf.setTextColor(24, 49, 83);
        pdf.text(pdfText(title || filename || 'Report'), margin, y + 12);
        y += 20;
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(9);
        pdf.setTextColor(88, 112, 154);
        const meta = [subtitle, `Generated ${formatDisplayDateTime(new Date())}`, `${rows.length} row${rows.length === 1 ? '' : 's'}`].filter(Boolean).join('   |   ');
        pdf.text(pdfText(meta), margin, y + 8);
        y += 20;
    };
    const drawTableHeader = () => {
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(fontSize);
        const lines = headers.map((h, c) => wrap(cellText(h), widths[c]));
        const h = Math.max(...lines.map((l) => l.length)) * lineH + padY * 2;
        pdf.setFillColor(31, 107, 255);
        pdf.rect(margin, y, tableW, h, 'F');
        pdf.setTextColor(255, 255, 255);
        let x = margin;
        lines.forEach((l, c) => {
            pdf.text(l, isNumeric[c] ? x + widths[c] - padX : x + padX, y + padY + fontSize, { align: isNumeric[c] ? 'right' : 'left' });
            x += widths[c];
        });
        y += h;
        pdf.setFont('helvetica', 'normal');
        pdf.setTextColor(24, 49, 83);
    };

    drawHeaderBlock();
    drawTableHeader();
    if (rows.length === 0) {
        pdf.setFontSize(9);
        pdf.setTextColor(96, 112, 141);
        pdf.text('No data for this report.', margin + padX, y + 16);
    }
    rows.forEach((row, r) => {
        pdf.setFontSize(fontSize);
        const lines = headers.map((_, c) => wrap(cellText(row[c]), widths[c]));
        const h = Math.max(1, ...lines.map((l) => l.length)) * lineH + padY * 2;
        if (y + h > pageH - margin - 14) {
            pdf.addPage();
            y = margin;
            drawTableHeader();
            pdf.setFontSize(fontSize);
        }
        if (r % 2 === 1) {
            pdf.setFillColor(246, 249, 255);
            pdf.rect(margin, y, tableW, h, 'F');
        }
        pdf.setDrawColor(220, 229, 244);
        pdf.line(margin, y + h, margin + tableW, y + h);
        let x = margin;
        lines.forEach((l, c) => {
            pdf.text(l, isNumeric[c] ? x + widths[c] - padX : x + padX, y + padY + fontSize, { align: isNumeric[c] ? 'right' : 'left' });
            x += widths[c];
        });
        y += h;
    });

    const pages = pdf.getNumberOfPages();
    for (let i = 1; i <= pages; i += 1) {
        pdf.setPage(i);
        pdf.setFontSize(8);
        pdf.setTextColor(96, 112, 141);
        pdf.text(`Page ${i} of ${pages}`, pageW - margin, pageH - 18, { align: 'right' });
    }
    pdf.save(datedFilename(filename, 'pdf'));
}

/** One entry point for the CSV / XLSX / PDF report menus. */
export async function exportTable(format, { filename, title, subtitle, headers, rows, sheetName }) {
    if (format === 'xlsx') return exportToXLSX(filename, headers, rows, sheetName || title);
    if (format === 'pdf') return exportToPDF(filename, title || filename, headers, rows, subtitle);
    return exportToCSV(filename, headers, rows);
}
export function exportObjectsToCSV(filename, data, columnMapping) {
    if (!data || data.length === 0) {
        appAlert({ title: 'Nothing to export', message: 'No data available to export.' });
        return;
    }
    if (columnMapping && columnMapping.length > 0) {
        const headers = columnMapping.map((c) => c.header);
        const rows = data.map((item) => columnMapping.map((c) => {
            if (typeof c.key === 'function') {
                return c.key(item);
            }
            return item[c.key];
        }));
        exportToCSV(filename, headers, rows);
    }
    else {
        const keys = Object.keys(data[0]);
        const headers = keys.map((k) => k.toUpperCase());
        const rows = data.map((item) => keys.map((k) => item[k]));
        exportToCSV(filename, headers, rows);
    }
}
export function triggerPrint() {
    window.print();
}

/**
 * Directly downloads an HTML DOM element as a high-quality A4 PDF without opening the printer dialog.
 */
async function buildElementPdf(element) {
    if (!element) return null;

    // Temporarily unconstrain scroll and max-height to capture full multi-page document
    const origMaxHeight = element.style.maxHeight;
    const origOverflow = element.style.overflow;
    const origHeight = element.style.height;

    element.style.maxHeight = 'none';
    element.style.overflow = 'visible';
    element.style.height = 'auto';

    try {
        // html-to-image first: it renders through the browser, so Tailwind's
        // oklch() colours work. html2canvas cannot parse oklch and used to
        // fail (with a console warning) on every download before falling back.
        let canvas;
        try {
            const dataUrl = await toPng(element, {
                pixelRatio: 2,
                backgroundColor: '#ffffff',
                cacheBust: true,
                skipFonts: true,
            });
            const img = new Image();
            await new Promise((res, rej) => {
                img.onload = res;
                img.onerror = rej;
                img.src = dataUrl;
            });
            canvas = document.createElement('canvas');
            canvas.width = img.width;
            canvas.height = img.height;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0);
        } catch {
            canvas = await html2canvas(element, {
                scale: 2,
                useCORS: true,
                allowTaint: true,
                backgroundColor: '#ffffff',
                logging: false,
                windowWidth: element.scrollWidth,
                windowHeight: element.scrollHeight,
            });
        }

        // JPEG keeps a one-page document around 1 MB (PNG at 2x was ~10 MB).
        const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
        const pdf = new jsPDF({
            orientation: 'portrait',
            unit: 'mm',
            format: 'a4',
        });
        const imgProps = pdf.getImageProperties(dataUrl);
        const pdfWidth = pdf.internal.pageSize.getWidth();
        const pdfHeight = (imgProps.height * pdfWidth) / imgProps.width;
        const pageHeight = pdf.internal.pageSize.getHeight();
        let heightLeft = pdfHeight;
        let position = 0;

        pdf.addImage(dataUrl, 'JPEG', 0, position, pdfWidth, pdfHeight);
        heightLeft -= pageHeight;

        while (heightLeft > 0) {
            position = heightLeft - pdfHeight;
            pdf.addPage();
            pdf.addImage(dataUrl, 'JPEG', 0, position, pdfWidth, pdfHeight);
            heightLeft -= pageHeight;
        }

        return pdf;
    } catch (err) {
        console.error('Failed to generate direct PDF download:', err);
        throw err;
    } finally {
        element.style.maxHeight = origMaxHeight;
        element.style.overflow = origOverflow;
        element.style.height = origHeight;
    }
}

export async function downloadElementAsPdf(element, filename = 'document.pdf') {
    if (!element) return;
    const pdf = await buildElementPdf(element);
    const safeFilename = filename.toLowerCase().endsWith('.pdf') ? filename : `${filename}.pdf`;
    pdf.save(safeFilename);
}

/** The same PDF ``downloadElementAsPdf`` saves, as a Blob (for uploads). */
export async function renderElementToPdfBlob(element) {
    const pdf = await buildElementPdf(element);
    return pdf ? pdf.output('blob') : null;
}
