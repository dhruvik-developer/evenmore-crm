import React, { useRef, useState } from 'react';
import { X, Printer, Tag, PackageX, Download, Loader2, Sparkles, Check } from 'lucide-react';
import { jsPDF } from 'jspdf';
import { toPng } from 'html-to-image';
import { useERP } from '../../context/ERPContext';
import { downloadElementAsPdf } from '../../services/exportUtils';
import { formatTenantAmount } from '../../utils/currencyUtils';

/**
 * High-definition Code 39 SVG Barcode Generator.
 * Encodes alphanumeric characters into standard, scan-ready vertical bars and spaces.
 */
const Code39Barcode = ({ value, height = 36 }) => {
  const PATTERNS = {
    '0': '000110100', '1': '100100001', '2': '001100001', '3': '101100000',
    '4': '000110001', '5': '100110000', '6': '001110000', '7': '000100101',
    '8': '100100100', '9': '001100100', 'A': '100001001', 'B': '001001001',
    'C': '101001000', 'D': '000011001', 'E': '100011000', 'F': '001011000',
    'G': '000001101', 'H': '100001100', 'I': '001001100', 'J': '000011100',
    'K': '100000011', 'L': '001000011', 'M': '101000010', 'N': '000010011',
    'O': '100010010', 'P': '001010010', 'Q': '000000111', 'R': '100000110',
    'S': '001000110', 'T': '000010110', 'U': '110000001', 'V': '011000001',
    'W': '111000000', 'X': '010010001', 'Y': '110010000', 'Z': '011010000',
    '-': '010000101', '.': '110000100', ' ': '011000100', '$': '010101000',
    '/': '010100010', '+': '010001010', '%': '000101010', '*': '010010100'
  };

  const clean = String(value || 'ITEM').toUpperCase().replace(/[^0-9A-Z\-\.\ \$\/\+\%]/g, '-');
  const full = `*${clean}*`;

  let totalWidth = 0;
  const bars = [];

  for (let cIdx = 0; cIdx < full.length; cIdx++) {
    const ch = full[cIdx];
    const pattern = PATTERNS[ch] || PATTERNS[' '];
    for (let pIdx = 0; pIdx < pattern.length; pIdx++) {
      const isBar = pIdx % 2 === 0;
      const w = pattern[pIdx] === '1' ? 2.6 : 1.1;
      if (isBar) {
        bars.push({ x: totalWidth, width: w });
      }
      totalWidth += w;
    }
    totalWidth += 1.2; // inter-character gap
  }

  return (
    <svg
      viewBox={`0 0 ${totalWidth} ${height}`}
      className="w-full h-full"
      preserveAspectRatio="none"
      style={{ display: 'block', maxHeight: `${height}px` }}
    >
      {bars.map((b, i) => (
        <rect
          key={i}
          x={b.x}
          y={0}
          width={b.width}
          height={height}
          fill="#000000"
        />
      ))}
    </svg>
  );
};

const STICKER_SIZES = [
  { id: 'standard', name: 'Standard (50 × 30 mm)', widthMm: 50, heightMm: 30, desc: 'Standard warehouse bin & product sticker' },
  { id: 'compact', name: 'Compact (50 × 25 mm)', widthMm: 50, heightMm: 25, desc: 'Compact thermal sticker' },
  { id: 'large', name: 'Shelf Tag (75 × 50 mm)', widthMm: 75, heightMm: 50, desc: 'Large shelf, rack & carton tag' },
];

/**
 * Consolidated Barcode & Shelf Tag Sticker Printer.
 * Formats barcodes as genuine thermal stickers (50x30mm standard) with exact 1-page print isolation.
 */
export const BarcodeLabelModal = ({
  item,
  onClose,
  variant = 'shelf',
  rmaNumber,
  product,
  vendor,
  serialNumber,
  qty,
  notes,
  date,
}) => {
  const { companyProfile, locations, calculateItemStock } = useERP();
  const sheetRef = useRef(null);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [selectedSizeId, setSelectedSizeId] = useState('standard');
  const [hasBorder, setHasBorder] = useState(true);

  if (!item) return null;

  const currentSize = STICKER_SIZES.find((s) => s.id === selectedSizeId) || STICKER_SIZES[0];
  const isRma = variant === 'rma';
  const companyName = companyProfile?.name || 'DEFAULT TENANT';
  const brandLabel = isRma ? 'RMA LOGISTICS' : 'WAREHOUSE ASSET';
  const binLocation =
    item.binLocation ||
    item.locationName ||
    (locations || []).find((l) => l.id === item.locationId)?.name ||
    item.location ||
    '—';

  const barcodeValue = isRma ? rmaNumber || item.rmaNumber || '' : item.sku || '';
  const price = Number(item.sellingPrice) || Number(item.price) || 0;
  const title = isRma ? 'RMA Return Shipping Sticker' : 'Warehouse SKU Barcode Sticker';

  const handlePrint = () => {
    if (!sheetRef.current) return;
    try {
      const printFrame = document.createElement('iframe');
      printFrame.style.position = 'fixed';
      printFrame.style.top = '-10000px';
      printFrame.style.left = '-10000px';
      printFrame.style.width = '0';
      printFrame.style.height = '0';
      printFrame.style.border = 'none';
      document.body.appendChild(printFrame);

      const doc = printFrame.contentWindow.document;
      const stickerHtml = sheetRef.current.outerHTML;

      doc.open();
      doc.write(`
        <!DOCTYPE html>
        <html>
          <head>
            <title>${item.name || 'Sticker'}</title>
            <style>
              @page {
                size: ${currentSize.widthMm}mm ${currentSize.heightMm}mm;
                margin: 0;
              }
              * {
                box-sizing: border-box;
                margin: 0;
                padding: 0;
              }
              html, body {
                width: ${currentSize.widthMm}mm;
                height: ${currentSize.heightMm}mm;
                margin: 0;
                padding: 0;
                background: #fff;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
                -webkit-print-color-adjust: exact;
                print-color-adjust: exact;
              }
              #barcode-sticker-print-area {
                width: ${currentSize.widthMm}mm !important;
                height: ${currentSize.heightMm}mm !important;
                min-height: ${currentSize.heightMm}mm !important;
                max-height: ${currentSize.heightMm}mm !important;
                padding: 1.8mm 2.2mm !important;
                border: ${hasBorder ? '0.8px solid #000000' : 'none'} !important;
                border-radius: 1mm !important;
                box-shadow: none !important;
                display: flex !important;
                flex-direction: column !important;
                justify-content: space-between !important;
                overflow: hidden !important;
              }
              .modal-no-print { display: none !important; }
            </style>
          </head>
          <body>
            ${stickerHtml}
          </body>
        </html>
      `);
      doc.close();

      setTimeout(() => {
        try {
          printFrame.contentWindow.focus();
          printFrame.contentWindow.print();
        } catch (e) {
          console.error('Print iframe error:', e);
          window.print();
        } finally {
          setTimeout(() => printFrame.remove(), 1000);
        }
      }, 250);
    } catch (e) {
      console.error('Print error:', e);
      window.print();
    }
  };

  const handleDownloadPdf = async () => {
    if (!sheetRef.current || isDownloadingPdf) return;
    setIsDownloadingPdf(true);
    try {
      const dataUrl = await toPng(sheetRef.current, {
        pixelRatio: 3,
        backgroundColor: '#ffffff',
        cacheBust: true,
        // The Google Fonts sheet is cross-origin and cannot be inlined anyway;
        // skipping it avoids three console errors per download (same output).
        skipFonts: true,
      });

      const pdf = new jsPDF({
        orientation: currentSize.widthMm >= currentSize.heightMm ? 'landscape' : 'portrait',
        unit: 'mm',
        format: [currentSize.widthMm, currentSize.heightMm],
      });

      pdf.addImage(dataUrl, 'PNG', 0, 0, currentSize.widthMm, currentSize.heightMm);
      const labelName = (item.name || item.sku || 'sticker').replace(/[^a-zA-Z0-9_-]/g, '_');
      pdf.save(`Sticker_${labelName}.pdf`);
    } catch (err) {
      console.error('Failed to generate sticker PDF, falling back to print:', err);
      handlePrint();
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 animate-in fade-in duration-150">
      {/* Dynamic Print CSS */}
      <style>{`
        @media print {
          @page {
            size: ${currentSize.widthMm}mm ${currentSize.heightMm}mm !important;
            margin: 0mm !important;
          }
          html, body {
            background: #ffffff !important;
            margin: 0 !important;
            padding: 0 !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          body * {
            visibility: hidden !important;
          }
          .printable-document,
          .printable-document * {
            visibility: visible !important;
          }
          #barcode-sticker-print-area {
            position: fixed !important;
            left: 0 !important;
            top: 0 !important;
            width: ${currentSize.widthMm}mm !important;
            height: ${currentSize.heightMm}mm !important;
            min-height: ${currentSize.heightMm}mm !important;
            max-height: ${currentSize.heightMm}mm !important;
            margin: 0 !important;
            padding: 1.8mm 2.2mm !important;
            box-sizing: border-box !important;
            border: ${hasBorder ? '0.8px solid #000000' : 'none'} !important;
            border-radius: 1mm !important;
            box-shadow: none !important;
            background: #ffffff !important;
            overflow: hidden !important;
            display: flex !important;
            flex-direction: column !important;
            justify-content: space-between !important;
          }
          .modal-no-print {
            display: none !important;
            visibility: hidden !important;
          }
        }
      `}</style>

      {/* Modal Dialog Chrome (Hidden on Print) */}
      <div className="bg-white rounded-2xl border border-slate-200 max-w-lg w-full p-4 sm:p-6 shadow-2xl text-xs flex flex-col overflow-hidden max-h-[96vh]">
        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-slate-200 modal-no-print">
          <div className="flex items-center gap-2">
            {isRma ? <PackageX className="w-5 h-5 text-rose-600 shrink-0" /> : <Tag className="w-5 h-5 text-blue-600 shrink-0" />}
            <div>
              <h3 className="font-bold text-base text-[#1F2E4A] flex items-center gap-1.5">
                <span>{title}</span>
                <span className="text-[11px] font-bold px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 uppercase tracking-wide">
                  Sticker Format
                </span>
              </h3>
              <p className="text-[11px] text-slate-500">
                Optimized for thermal barcode label rolls and bin stickers (1 sticker per print).
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 p-1 rounded-lg hover:bg-slate-100 transition cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {/* Sticker Size Presets & Border Toggle Bar */}
        <div className="pt-3 pb-2 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 modal-no-print">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-bold text-slate-600">Sticker Size:</span>
            {STICKER_SIZES.map((sz) => (
              <button
                key={sz.id}
                type="button"
                onClick={() => setSelectedSizeId(sz.id)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition cursor-pointer ${
                  selectedSizeId === sz.id
                    ? 'bg-blue-50 border-blue-500 text-blue-700 shadow-2xs'
                    : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                {sz.name}
              </button>
            ))}
          </div>

          <label className="flex items-center gap-1.5 text-[11px] font-medium text-slate-600 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={hasBorder}
              onChange={(e) => setHasBorder(e.target.checked)}
              className="rounded text-blue-600 focus:ring-blue-500 w-3.5 h-3.5"
            />
            <span>Print Cut Border</span>
          </label>
        </div>

        {/* Sticker Preview Area */}
        <div className="py-6 flex flex-col items-center justify-center bg-slate-100/70 rounded-xl my-3 border border-dashed border-slate-300">
          <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider mb-2 modal-no-print">
            Live Sticker Preview ({currentSize.name})
          </span>

          {/* Actual Printable Sticker Element */}
          <div
            ref={sheetRef}
            id="barcode-sticker-print-area"
            className="printable-document bg-white text-slate-900 border-2 border-slate-800 rounded-lg shadow-md flex flex-col justify-between overflow-hidden select-none transition-all"
            style={{
              width: `${currentSize.widthMm * 5.8}px`,
              minHeight: `${currentSize.heightMm * 5.8}px`,
              maxHeight: `${currentSize.heightMm * 5.8}px`,
              padding: '8px 10px',
            }}
          >
            {/* Top Row: Brand & Category */}
            <div className="flex items-center justify-between border-b border-slate-300 pb-1">
              <span className="text-[11px] font-extrabold tracking-wider text-slate-700 uppercase truncate max-w-[65%]">
                {companyName}
              </span>
              <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider truncate max-w-[35%]">
                {isRma ? brandLabel : item.category || 'ASSET'}
              </span>
            </div>

            {/* Product Title */}
            <div className="py-0.5">
              <h4 className="font-extrabold text-[12px] leading-tight text-black truncate">
                {isRma ? item.name || product || 'RMA Return' : item.name}
              </h4>
            </div>

            {/* Center Barcode Graphic & SKU */}
            <div className="flex flex-col items-center justify-center my-0.5">
              <div className="w-full px-1 flex items-center justify-center h-8">
                <Code39Barcode value={barcodeValue} height={32} />
              </div>
              <span className="font-mono font-bold text-[11px] tracking-widest text-black mt-0.5">
                *{barcodeValue}*
              </span>
            </div>

            {/* Bottom Row: Metadata */}
            {isRma ? (
              <div className="flex items-center justify-between border-t border-slate-300 pt-1 text-[8.5px] font-mono font-semibold text-slate-800">
                <span className="truncate max-w-[50%]">VEND: {vendor || '—'}</span>
                <span>QTY: {qty || 1}</span>
                <span className="truncate max-w-[30%]">SN: {serialNumber || '—'}</span>
              </div>
            ) : (
              <div className="flex items-center justify-between border-t border-slate-300 pt-1 text-[11px] font-mono font-bold text-slate-900">
                <div className="flex items-center gap-1">
                  <span className="text-slate-500 font-semibold text-[10px] uppercase">LOC:</span>
                  <span className="text-blue-900 uppercase">{binLocation}</span>
                </div>
                <div className="flex items-center gap-1">
                  <span className="text-slate-500 font-semibold text-[10px] uppercase">MRP:</span>
                  <span className="text-emerald-800">{formatTenantAmount(price, { minDecimals: 2, maxDecimals: 2, space: false })}</span>
                </div>
              </div>
            )}
          </div>

          <p className="text-[11px] text-slate-400 mt-2 modal-no-print">
            Fits directly onto thermal sticker rolls. No headers, footers, or page-splits.
          </p>
        </div>

        {/* Footer Actions (Hidden on Print) */}
        <div className="flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 pt-3 border-t border-slate-200 modal-no-print">
          <span className="text-[11px] text-slate-500 font-medium">
            {isRma ? (
              'RMA Verified Tag'
            ) : (
              <>
                Current Stock: <strong>{Number(item.liveAvailable ?? calculateItemStock?.(item.id)?.available ?? item.stock ?? item.availableQty) || 0} {item.unit || item.uom || 'Pcs'}</strong>
              </>
            )}
          </span>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePrint}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-semibold text-xs flex items-center gap-1.5 cursor-pointer shadow-2xs transition-all active:scale-[0.99]"
              title="Print sticker"
            >
              <Printer size={13} />
              <span>Print</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 border border-border bg-card hover:bg-card-hover text-text rounded-xl font-semibold text-xs cursor-pointer transition"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
