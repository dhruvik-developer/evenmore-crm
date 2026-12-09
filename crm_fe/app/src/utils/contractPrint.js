import { formatContractDate, formatContractMoney } from './contractFormatting';
import { downloadElementAsPdf } from '../services/exportUtils';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function buildContractHtml(contract, deal) {
  const clientSig = contract.clientSignature || contract.client_signature;
  const clientSigner = contract.clientSignedBy || contract.client_signed_by || contract.customer || 'Client Signatory';
  const companySig = contract.companySignature || contract.company_signature;
  const companySigner = contract.companySignedBy || contract.company_signed_by || 'Authorized Signatory';

  const rows = [
    ['Contract Number', contract.contractNumber],
    ['Contract Type', contract.contractType],
    ['Customer', contract.customer || deal?.client],
    ...(deal ? [['Deal', `${deal?.dealNumber || deal?.id || '—'} — ${deal?.name || ''}`]] : []),
    ['Template', contract.template],
    ['Start Date', formatContractDate(contract.startDate)],
    ['End Date', formatContractDate(contract.endDate)],
    ['Contract Value', formatContractMoney(contract.amount)],
    ['Status', contract.status || 'Draft'],
    ['Created On', formatContractDate(contract.createdAt)],
    ['Description', contract.description],
  ];

  const signaturesHtml = `
    <h2 style="font-size: 14px; margin: 24px 0 10px; font-weight: 700; text-transform: uppercase;">Signatures &amp; Authorization</h2>
    <table style="border-collapse: collapse; width: 100%; max-width: 720px; font-size: 12px;">
      <tr>
        <td style="width: 50%; border: 1px solid #dbe2ea; padding: 12px; vertical-align: top;">
          <div style="font-weight: 700; color: #334155; margin-bottom: 8px;">Client Signatory</div>
          ${clientSig
            ? `<div style="height: 64px; display: flex; align-items: center; margin-bottom: 8px;"><img src="${escapeHtml(clientSig)}" alt="Client Signature" style="max-height: 60px; max-width: 100%; object-fit: contain;" /></div>`
            : `<div style="height: 64px; border-bottom: 1px dashed #cbd5e1; margin-bottom: 8px;"></div>`}
          <div style="color: #475569; font-size: 11px;">Name: <strong>${escapeHtml(clientSigner)}</strong></div>
          <div style="color: #64748b; font-size: 11px; margin-top: 2px;">Status: ${clientSig ? 'Signed' : 'Pending Signature'}</div>
        </td>
        <td style="width: 50%; border: 1px solid #dbe2ea; padding: 12px; vertical-align: top;">
          <div style="font-weight: 700; color: #334155; margin-bottom: 8px;">Company Authorization</div>
          ${companySig
            ? `<div style="height: 64px; display: flex; align-items: center; margin-bottom: 8px;"><img src="${escapeHtml(companySig)}" alt="Company Signature" style="max-height: 60px; max-width: 100%; object-fit: contain;" /></div>`
            : `<div style="height: 64px; border-bottom: 1px dashed #cbd5e1; margin-bottom: 8px;"></div>`}
          <div style="color: #475569; font-size: 11px;">Name: <strong>${escapeHtml(companySigner)}</strong></div>
          <div style="color: #64748b; font-size: 11px; margin-top: 2px;">Status: ${companySig ? 'Signed' : 'Pending Authorization'}</div>
        </td>
      </tr>
    </table>
  `;

  const bodyHtml = `
    <div style="font-family: Arial, sans-serif; color: #172033; padding: 32px; background: #ffffff;">
      <h1 style="margin: 0 0 4px; font-size: 22px; font-weight: 800; text-transform: uppercase;">Contract ${escapeHtml(contract.contractNumber)}</h1>
      <p style="color: #64748b; margin: 0 0 20px; font-size: 13px;">${escapeHtml(contract.contractType || '')} — ${escapeHtml(contract.customer || '')}</p>
      <table style="border-collapse: collapse; width: 100%; max-width: 720px; font-size: 12px;">
        ${rows.map(([label, value]) => `<tr><th style="border: 1px solid #dbe2ea; padding: 8px 10px; text-align: left; background: #f8fafc; width: 32%;">${escapeHtml(label)}</th><td style="border: 1px solid #dbe2ea; padding: 8px 10px; text-align: left;">${escapeHtml(value || '—')}</td></tr>`).join('')}
      </table>
      <h2 style="font-size: 14px; margin: 24px 0 8px; font-weight: 700; text-transform: uppercase;">Terms &amp; Conditions</h2>
      <div style="font-size: 12px; line-height: 1.7; white-space: pre-wrap; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px;">${escapeHtml(contract.terms || 'No terms recorded.')}</div>
      ${signaturesHtml}
    </div>
  `;

  return { rows, bodyHtml, signaturesHtml };
}

export function printContract(contract, deal) {
  const { rows, signaturesHtml } = buildContractHtml(contract, deal);
  const html = `<!doctype html><html><head><title>${escapeHtml(contract.contractNumber)} - Contract</title><style>body{font-family:Arial,sans-serif;color:#172033;padding:40px}h1{margin:0 0 4px;font-size:24px}p.sub{color:#64748b;margin:0 0 24px}table{border-collapse:collapse;width:100%;max-width:720px}th,td{border:1px solid #dbe2ea;padding:10px;text-align:left;font-size:13px;vertical-align:top}th{background:#f1f5f9;width:32%}h2{font-size:15px;margin:28px 0 8px}p.terms{font-size:13px;line-height:1.8;white-space:pre-wrap}</style></head><body><h1>Contract ${escapeHtml(contract.contractNumber)}</h1><p class="sub">${escapeHtml(contract.contractType || '')} — ${escapeHtml(contract.customer || '')}</p><table>${rows.map(([label, value]) => `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value || '—')}</td></tr>`).join('')}</table><h2>Terms & Conditions</h2><p class="terms">${escapeHtml(contract.terms || 'No terms recorded.')}</p>${signaturesHtml}</body></html>`;

  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);

  const doc = iframe.contentWindow.document;
  doc.open();
  doc.write(html);
  doc.close();

  iframe.contentWindow.focus();
  setTimeout(() => {
    iframe.contentWindow.print();
    setTimeout(() => {
      try {
        if (iframe.parentNode) document.body.removeChild(iframe);
      } catch (e) {
        // ignore
      }
    }, 2000);
  }, 300);
}

export async function downloadContractAsPdf(contract, deal) {
  const { bodyHtml } = buildContractHtml(contract, deal);
  // Keep the captured inner node at (0, 0) inside a fixed wrapper behind the UI;
  // positioning the captured node itself at left: -9999px shifts it outside
  // html-to-image's SVG <foreignObject> viewport and produces a blank PDF.
  const wrapper = document.createElement('div');
  wrapper.style.position = 'fixed';
  wrapper.style.left = '0';
  wrapper.style.top = '0';
  wrapper.style.width = '794px';
  wrapper.style.zIndex = '-1';
  wrapper.style.opacity = '0';
  wrapper.style.pointerEvents = 'none';

  const container = document.createElement('div');
  container.style.width = '794px';
  container.style.backgroundColor = '#ffffff';
  container.innerHTML = bodyHtml;
  wrapper.appendChild(container);
  document.body.appendChild(wrapper);

  try {
    const filename = `Contract-${contract.contractNumber || contract.id || 'record'}.pdf`;
    await downloadElementAsPdf(container, filename);
  } finally {
    document.body.removeChild(wrapper);
  }
}
