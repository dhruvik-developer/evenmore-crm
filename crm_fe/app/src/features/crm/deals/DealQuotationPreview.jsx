import { Download, Printer } from 'lucide-react';
import Modal from '../../../components/ui/Modal';
import { QuotationDocument } from '../../../components/common/QuotationDocument';
import { useERP } from '../../../context/ERPContext';

/**
 * A deal's quotation, previewed in place (the old `/crm/quotations` route no
 * longer exists). Generated quotations render as the printable document;
 * uploaded ones (`fileUrl`) are shown in a frame with a download link.
 */
export function toPreviewQuotation(quote, fallbackCustomer = '') {
  const raw = quote?._raw || quote || {};
  return {
    ...raw,
    id: quote?.id ?? raw.id,
    quoteNumber: quote?.quoteNumber || raw.quoteNumber || raw.quotationNumber || raw.estimateNumber || '',
    customer: raw.customer || raw.partyName || fallbackCustomer || '',
    date: raw.date || raw.createdAt || raw.created_at || quote?.date || '',
    validUntil: raw.validUntil || '',
    items: raw.items || raw.lineItems || [],
    amount: raw.amount ?? quote?.amount ?? 0,
    status: raw.status || quote?.status || 'Draft',
    fileUrl: quote?.fileUrl || raw.fileUrl || '',
  };
}

export default function DealQuotationPreview({ quotation, onClose }) {
  const { companyProfile } = useERP();
  const isFile = Boolean(quotation?.fileUrl);
  const isPdfOrImage = isFile && /\.(pdf|png|jpe?g|gif|webp)(\?|$)/i.test(quotation.fileUrl);
  const footer = quotation ? <>
    <button type="button" className="btn-outline btn-sm" onClick={onClose}>Close</button>
    {isFile
      ? <a className="btn-primary btn-sm" href={quotation.fileUrl} download={quotation.quoteNumber || 'quotation'} target="_blank" rel="noreferrer"><Download size={14} />Download</a>
      : <button type="button" className="btn-primary btn-sm" onClick={() => window.print()}><Printer size={14} />Print / Save PDF</button>}
  </> : null;
  return <Modal isOpen={Boolean(quotation)} onClose={onClose} title={quotation ? `Quotation ${quotation.quoteNumber || ''}`.trim() : ''} size="xl" footer={footer}>
    {quotation && (isFile
      ? (isPdfOrImage
        ? <iframe className="deal-document-preview" title={quotation.quoteNumber || 'Quotation'} src={quotation.fileUrl} />
        : <p className="deal-detail-empty">This quotation was uploaded as a file. Download it to view its contents.</p>)
      : <QuotationDocument quotation={quotation} company={companyProfile} />)}
  </Modal>;
}
