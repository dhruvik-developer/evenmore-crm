import { jsPDF } from 'jspdf';
import { appAlert } from '../components/ui/useAsyncConfirm';
import html2canvas from 'html2canvas';
import { toPng } from 'html-to-image';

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
