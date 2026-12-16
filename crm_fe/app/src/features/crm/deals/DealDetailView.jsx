import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, CheckCircle2, ClipboardList, FileText, Link2, MoreHorizontal, Package, Paperclip, Pencil, Plus, Receipt, Trophy, Upload } from 'lucide-react';
import Modal from '../../../components/ui/Modal';
import { useERP } from '../../../context/ERPContext';
import { loadCrmTasks, saveCrmTasks, CRM_EVENT } from '../../../services/leadStageAutomation';
import DealProjectHandoff from './DealProjectHandoff';
import DealQuotationPreview, { toPreviewQuotation } from './DealQuotationPreview';
import './DealDetailView.css';
import { ActivitiesTimeline, DocumentsTable, ProductsTable, QuotationsTable, RelatedCards, TasksTable, dealTotals } from './DealTabContent';
import { useAppStore } from '../../../stores/appStore';
import { useCrmStore } from '../../../stores/crmStore';
import { useLeadDetailStore, EMPTY_DETAIL } from '../../../stores/leadDetailStore';
import { describeError, pullDealActivities, pushDealActivity } from '../../../services/crmSync';
import { CONTRACT_TYPES, createContract } from '../../../services/contractService';
import { uploadFileToBackend } from '../../../services/fileUploadService';
import { inventoryService } from '../../../services/domainServices';
import { hasPlanFeature } from '../../../utils/navAccess';
import { toISODate } from '../../../utils/dateUtils';
import { formatTenantAmount, tenantCurrencySymbol } from '../../../utils/currencyUtils';

const money = (value) => formatTenantAmount(value, { maxDecimals: 3 });
const date = (value) => {
  if (!value) return 'Not specified';
  const parsed = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};
function Panel({ title, action, children }) {
  return <section className="deal-detail-panel"><div className="deal-detail-panel-title"><h2>{title}</h2>{action}</div><div className="deal-detail-panel-body">{children}</div></section>;
}
const EMPTY_LEADS = [];
/**
 * A price that may arrive formatted ("Rs. 5,522", "₹ 1,200.50"). Stripping
 * every non-digit would keep the "." of "Rs." and read 5522 as 0.5522, so the
 * currency prefix goes first.
 */
export function parseAmount(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  const cleaned = String(value ?? '')
    .trim()
    .replace(/^(?:rs\.?|inr|₹)\s*/i, '')
    .replace(/[^0-9.-]/g, '');
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : 0;
}
const productKey = (item) => String(item?.name || '').trim().toLowerCase();
/** Tab id -> label (the Documents tab also lists the source lead's files). */
const TAB_LABELS = { Documents: 'Files / Documents' };

function Empty({ children }) { return <p className="deal-detail-empty">{children}</p>; }

export default function DealDetailView({ deal, initialTab, onEdit, onNotify, onUpdate }) {
  const planFeatures = useAppStore((state) => state.planFeatures);
  const hasPartiesProducts = hasPlanFeature('parties_products', planFeatures);
  const hasProjects = hasPlanFeature('projects', planFeatures);
  const hasContracts = hasPlanFeature('contracts', planFeatures);
  const hasTasksReminders = hasPlanFeature('tasks_reminders', planFeatures);
  const { quotations, customers, estimates, items: erpInventoryItems = [] } = useERP();
  const [freshInventoryItems, setFreshInventoryItems] = useState(null);
  const items = useMemo(
    () => (hasPartiesProducts ? (Array.isArray(freshInventoryItems) ? freshInventoryItems : erpInventoryItems) : []),
    [hasPartiesProducts, freshInventoryItems, erpInventoryItems],
  );
  const loadLatestProductInventory = useCallback(async () => {
    if (!hasPartiesProducts) return;
    try {
      const res = await inventoryService.getItems({ page_size: 500 });
      const rows = Array.isArray(res) ? res : (res?.results || res?.data || []);
      setFreshInventoryItems(rows);
    } catch {
      // Keep ERPContext items if direct fetch fails
    }
  }, [hasPartiesProducts]);
  useEffect(() => {
    if (hasPartiesProducts) {
      loadLatestProductInventory();
    }
  }, [hasPartiesProducts, loadLatestProductInventory]);
  const leads = useCrmStore((state) => state.leads) || EMPTY_LEADS;
  const sourceLead = leads.find((l) => String(l.id) === String(deal?.leadId)) || null;
  // Products added on the source lead (Lead Detail > Users & Products) live in
  // the lead-detail store; load them so the deal's Products tab can show them.
  const sourceLeadId = deal?.leadId;
  const loadLeadDetail = useLeadDetailStore((state) => state.load);
  const leadDetail = useLeadDetailStore((state) => state.byLead[String(sourceLeadId || '')] || EMPTY_DETAIL);
  const leadDetailProducts = leadDetail.products;
  const leadDetailFiles = leadDetail.files;
  const leadDetailQuotations = leadDetail.quotations;
  // Always re-read on open: the cache may predate files, products or
  // quotations added on the lead since.
  useEffect(() => {
    if (sourceLeadId != null && sourceLeadId !== '') loadLeadDetail(sourceLeadId, { force: true }).catch(() => {});
  }, [sourceLeadId, loadLeadDetail, deal?.id]);
  const currentUser = useAppStore((state) => state.currentUser);
  const [tab, setTab] = useState(initialTab || 'Overview');
  const [tasks, setTasks] = useState(loadCrmTasks);
  const [editor, setEditor] = useState(null);
  const [error, setError] = useState('');
  const [removal, setRemoval] = useState(null);
  const [isCustomProduct, setIsCustomProduct] = useState(false);
  const [quotePreview, setQuotePreview] = useState(null);
  // The floating "Menu" button drives the app-wide mobile navigation drawer
  // (backdrop, Escape and route-change dismissal live in MainLayout).
  const navigationOpen = useAppStore((state) => state.mobileSidebarOpen);
  const toggleNavigation = useAppStore((state) => state.toggleMobileSidebar);
  const storeTasks = useCrmStore((state) => state.tasks);
  useEffect(() => { setTasks(loadCrmTasks()); }, [storeTasks]);
  // Ensure tasks and related CRM data are loaded when a deal detail is opened
  // so the Tasks / Quotations / Documents / Products tabs are not empty.
  useEffect(() => {
    if (deal?.id) {
      useCrmStore.getState().refresh('tasks').catch(() => {});
      useCrmStore.getState().refresh('deals').catch(() => {});
    }
  }, [deal?.id]);
  // The activity feed is its own endpoint (`/crm/deals/{id}/activities/`).
  const dealId = deal?.id;
  const [activities, setActivities] = useState([]);
  const loadActivities = useCallback(async () => {
    setActivities(dealId ? await pullDealActivities(dealId) : []);
  }, [dealId]);
  useEffect(() => {
    loadActivities();
    window.addEventListener(CRM_EVENT, loadActivities);
    return () => window.removeEventListener(CRM_EVENT, loadActivities);
  }, [loadActivities]);
  const allContracts = useCrmStore((state) => state.contracts);
  const teamMembers = useCrmStore((state) => state.teamMembers);

  const productOptions = useMemo(() => {
    const options = [];
    const seenNames = new Set();

    (items || []).forEach((item) => {
      if (!item?.name) return;
      const nameLower = item.name.trim().toLowerCase();
      seenNames.add(nameLower);
      const rawPrice = item.sellingPrice ?? item.selling_price ?? item.price ?? item.costPrice ?? item.cost_price;
      const rate = rawPrice !== undefined && rawPrice !== null && !Number.isNaN(Number(rawPrice)) ? Number(rawPrice) : 0;
      options.push({
        key: `item-${item.id}`,
        value: `item-${item.id}`,
        itemId: item.id,
        name: item.name,
        label: `${item.name}${item.sku ? ` (${item.sku})` : ''}${rate > 0 ? ` — ${formatTenantAmount(rate, { space: false, maxDecimals: 3 })}` : ''}`,
        description: item.description || '',
        rate,
        unit: item.unit || item.uom || 'Qty',
      });
    });

    if (Array.isArray(sourceLead?.products)) {
      sourceLead.products.forEach((p, index) => {
        const pName = typeof p === 'string' ? p : (p.name || p.product || p.description);
        if (!pName) return;
        const nameLower = pName.trim().toLowerCase();
        if (!seenNames.has(nameLower)) {
          seenNames.add(nameLower);
          const rate = Number(p.rate || p.price || 0);
          options.push({
            key: `lead-${p.id || index}`,
            value: `lead-${p.id || index}`,
            itemId: p.id,
            name: pName,
            label: `${pName}${rate > 0 ? ` — ${formatTenantAmount(rate, { space: false, maxDecimals: 3 })}` : ''}`,
            description: p.description || '',
            rate,
            unit: p.unit || 'Qty',
          });
        }
      });
    }

    (leads || []).forEach((lead) => {
      if (Array.isArray(lead?.products)) {
        lead.products.forEach((p, idx) => {
          const pName = typeof p === 'string' ? p : (p.name || p.product);
          if (!pName) return;
          const nameLower = pName.trim().toLowerCase();
          if (!seenNames.has(nameLower)) {
            seenNames.add(nameLower);
            const rate = Number(p.rate || p.price || 0);
            options.push({
              key: `other-lead-${lead.id}-${idx}`,
              value: `other-lead-${lead.id}-${idx}`,
              name: pName,
              label: `${pName}${rate > 0 ? ` — ${formatTenantAmount(rate, { space: false, maxDecimals: 3 })}` : ''}`,
              description: p.description || '',
              rate,
              unit: p.unit || 'Qty',
            });
          }
        });
      }
    });

    return options.sort((a, b) => a.name.localeCompare(b.name));
  }, [items, sourceLead, leads]);

  const selectedProductValue = useMemo(() => {
    if (!editor || editor.type !== 'Product') return '';
    const match = productOptions.find((p) =>
      (editor.itemId && p.itemId && String(p.itemId) === String(editor.itemId)) ||
      (editor.title && p.name && p.name.trim().toLowerCase() === editor.title.trim().toLowerCase())
    );
    return match ? match.value : '';
  }, [editor, productOptions]);

  if (!deal) return <div className="card p-8"><h1 className="text-xl font-bold mb-4">Deal not found</h1><Link to="/crm/deals" className="btn-outline">Back to Deals</Link></div>;

  const customer = (customers || []).find((item) => String(item.id) === String(deal.customerId || deal.partyId) || item.name === deal.client);

  const contactPerson = deal.contactPerson || sourceLead?.contactPerson || sourceLead?.contactName || customer?.contactPerson || customer?.contact_person || (deal.client !== sourceLead?.name ? sourceLead?.name : '') || '';
  const email = deal.email || sourceLead?.email || customer?.email || '';
  const phone = deal.phone || sourceLead?.phone || customer?.phone || '';
  const source = deal.source || sourceLead?.source || '';
  const team = deal.team || sourceLead?.team || '';
  const expectedCloseDate = deal.expectedCloseDate || deal.date || sourceLead?.expectedCloseDate || sourceLead?.targetCloseDate || '';
  const customerName = (customer?.name || (deal.client && !deal.client.toLowerCase().startsWith('inbound enquiry') ? deal.client : (sourceLead?.company || sourceLead?.name || deal.client))) || deal.client || 'Not specified';

  const linkedEstimate = (estimates || []).find((e) =>
    (deal.leadId && String(e.leadId) === String(deal.leadId)) ||
    (deal.id && e.dealId && String(e.dealId) === String(deal.id)) ||
    (customerName && (
      String(e.customer || '').trim().toLowerCase() === String(customerName).trim().toLowerCase() ||
      String(e.partyName || '').trim().toLowerCase() === String(customerName).trim().toLowerCase()
    ))
  );

  // The deal's own line items plus the source lead's products (Lead Detail >
  // Products) not already on the deal; lead rows stay owned by the lead.
  const dealOwnProducts = Array.isArray(deal.products) ? deal.products : [];
  const ownKeys = new Set(dealOwnProducts.flatMap((item) => [productKey(item), item.itemId ? `item:${item.itemId}` : ''].filter(Boolean)));
  const leadProductRows = (Array.isArray(leadDetailProducts) ? leadDetailProducts : [])
    .filter((item) => !ownKeys.has(productKey(item)) && !(item.itemId && ownKeys.has(`item:${item.itemId}`)))
    .map((item, index) => ({
      id: `lead-detail-${item.id ?? index}`,
      leadProductId: item.id,
      itemId: item.itemId || undefined,
      name: item.name || `Product ${index + 1}`,
      description: item.sku ? `SKU: ${item.sku}` : '',
      qty: Number(item.qty) || 1,
      rate: item.unitPrice != null && Number.isFinite(Number(item.unitPrice)) ? Number(item.unitPrice) : parseAmount(item.price),
      unit: item.unit || 'Qty',
      _fromLead: true,
    }));

  let rawProducts = [];
  if (dealOwnProducts.length > 0 || leadProductRows.length > 0) {
    rawProducts = [...dealOwnProducts, ...leadProductRows];
  } else if (deal.product) {
    rawProducts = [{ id: 'legacy-product', name: deal.product, qty: deal.quantity || 1, unit: 'Qty', rate: Number(deal.price || 0) / (deal.quantity || 1) }];
  } else if (Array.isArray(sourceLead?.products) && sourceLead.products.length > 0) {
    rawProducts = sourceLead.products.map((item, index) => ({
      id: item.id || `lead-product-${index}`,
      name: typeof item === 'string' ? item : (item.name || item.product || item.description || `Product ${index + 1}`),
      description: item.description || '',
      qty: Number(item.qty || item.quantity || 1),
      rate: Number(item.rate || item.price || 0),
      unit: item.unit || 'Qty',
    }));
  } else if (Array.isArray(linkedEstimate?.items) && linkedEstimate.items.length > 0) {
    rawProducts = linkedEstimate.items.map((item, index) => ({
      id: item.id || `est-item-${index}`,
      name: item.name || item.description || `Item ${index + 1}`,
      description: item.description || '',
      qty: Number(item.qty || item.quantity || 1),
      rate: Number(item.rate || item.price || 0),
      unit: item.unit || 'Pcs',
    }));
  } else if (Number(deal.price || deal.value) > 0) {
    rawProducts = [{
      id: 'deal-value-item',
      name: deal.title || deal.name || 'Deal Scope',
      description: deal.description || 'Estimated deal scope',
      qty: 1,
      unit: 'Qty',
      rate: Number(deal.price || deal.value),
    }];
  }

  const products = rawProducts.map((item, index) => ({
    ...item,
    id: item.id || `product-${index}`,
    name: item.name || item.description || item.product || item.id,
    qty: item.qty ?? item.quantity ?? 1,
    rate: item.rate ?? parseAmount(item.price),
  }));
  /** Rows saved on the deal itself (everything except the lead's products). */
  const ownProducts = products.filter((item) => !item._fromLead);
  const leadProducts = products.filter((item) => item._fromLead);
  const dealDocuments = deal.documents || [];
  const inferMimeType = (name = '') => {
    const lower = String(name).toLowerCase();
    if (lower.endsWith('.pdf')) return 'application/pdf';
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    if (lower.endsWith('.gif')) return 'image/gif';
    if (lower.endsWith('.webp')) return 'image/webp';
    return '';
  };
  const seenDocIds = new Set(dealDocuments.map((d) => String(d.fileId || d.id)));
  const leadDocuments = (leadDetailFiles || [])
    .filter((f) => {
      const key = String(f.fileId || f.id);
      if (seenDocIds.has(key)) return false;
      seenDocIds.add(key);
      return true;
    })
    .map((f) => ({
      id: f.id,
      fileId: f.fileId,
      name: f.name || f.fileName || f.label || 'File',
      url: f.downloadUrl || f.url || '',
      size: f.fileSize || 0,
      mimeType: f.mimeType || inferMimeType(f.name || f.fileName),
      uploadedBy: f.sentBy || f.uploadedBy || 'From Lead',
      createdAt: f.createdAt || f.sentOn || '',
      _fromLead: true,
    }));
  const documents = [...dealDocuments, ...leadDocuments];
  const contracts = allContracts.filter((contract) => String(contract.dealId) === String(deal.id));
  const linkedTasks = tasks.filter(
    (task) =>
      String(task.dealId) === String(deal.id) ||
      (sourceLeadId != null && sourceLeadId !== '' && String(task.leadId) === String(sourceLeadId)),
  );
  const erpLinkedQuotes = (quotations || []).filter(
    (quote) =>
      String(quote.dealId) === String(deal.id) ||
      quote.dealReference === (deal.dealNumber || deal.id) ||
      (sourceLeadId != null && sourceLeadId !== '' && String(quote.leadId) === String(sourceLeadId)),
  );
  const seenQuoteKeys = new Set(
    erpLinkedQuotes.flatMap((q) => [String(q.id), q.quoteNumber ? String(q.quoteNumber) : ''].filter(Boolean)),
  );
  const leadLinkedQuotes = (leadDetailQuotations || [])
    .filter((q) => {
      const num = q.quotationNumber || q.estimateNumber;
      return !seenQuoteKeys.has(String(q.id)) && (!num || !seenQuoteKeys.has(String(num)));
    })
    .map((q) => ({
      id: q.id,
      quoteNumber: q.quotationNumber || q.estimateNumber || q.id,
      date: q.createdAt || q.created_at || q.date || '',
      amount: q.amount || 0,
      status: q.status || 'Draft',
      fileUrl: q.fileUrl || '',
      _fromLead: true,
      _raw: q,
    }));
  const linkedQuotes = [...erpLinkedQuotes, ...leadLinkedQuotes];
  const openQuotation = (quote, { print = false } = {}) => {
    setQuotePreview(toPreviewQuotation(quote, customerName));
    if (print && !quote.fileUrl) setTimeout(() => window.print(), 400);
  };
  const actor = currentUser?.name || currentUser?.fullName || 'CRM User';

  const openEditor = (type, values = {}) => {
    setError('');
    if (type === 'Product') {
      if (hasPartiesProducts) {
        loadLatestProductInventory();
      }
      const isExistingCustom = values.title && !productOptions.some((p) =>
        (values.itemId && p.itemId && String(p.itemId) === String(values.itemId)) ||
        p.name.trim().toLowerCase() === values.title.trim().toLowerCase()
      );
      setIsCustomProduct(!hasPartiesProducts || Boolean(isExistingCustom));
    }
    if (type === 'Task') {
      // Tasks arrive with display dates (DD/MM/YYYY); <input type="date"> needs ISO.
      const owner = values.owner && values.owner !== 'Unassigned' ? values.owner : '';
      setEditor({ type, ...values, owner, assigneeId: values.assigneeId || memberId(owner) || '', dueDate: toISODate(values.dueDate) || '' });
      return;
    }
    setEditor({ type, ...values });
  };
  const notifyFailure = (failure) => onNotify(describeError(failure) || 'Unable to save changes.');
  const memberId = (name) => teamMembers.find((m) => String(m.name || '').trim().toLowerCase() === String(name || '').trim().toLowerCase())?.id;
  /**
   * Save fields on the deal row and log what changed on its activity feed.
   * Resolves once the server accepted the change and rejects with its error,
   * so callers never report success for a save that did not persist.
   */
  async function save(patch, title) {
    await onUpdate(patch);
    pushDealActivity(deal.id, { type: 'deal-updated', title })
      .then(loadActivities)
      .catch((err) => console.warn('[CRM] deal activity not saved:', err?.message || err));
    onNotify(title);
  }
  async function submit(event) {
    event.preventDefault();
    try {
      if (editor.type === 'Pricing') {
        const discount = Number(editor.discount || 0);
        const taxRate = Number(editor.taxRate || 0);
        const subtotal = dealTotals(products).subtotal;
        if (!Number.isFinite(discount) || discount < 0 || discount > subtotal || !Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) throw new Error('Discount must be within the subtotal and tax must be between 0 and 100%.');
        await save({ discount, taxRate, price: dealTotals(products, discount, taxRate).total }, 'Discount and tax updated');
        setEditor(null);
        return;
      }
      const title = editor.title?.trim();
      if (!title) throw new Error(editor.type === 'Product' ? 'Select or enter a product name.' : 'Enter a title.');
      if (editor.type === 'Task') {
        const existing = loadCrmTasks();
        const picked = (teamMembers || []).find((m) => String(m.id) === String(editor.assigneeId));
        const owner = picked?.name || editor.owner || (editor.id ? '' : deal.assignedUser) || '';
        const assigneeId = picked?.id || memberId(owner) || (editor.id ? undefined : deal.ownerId) || undefined;
        const task = { ...(editor.id ? existing.find((item) => item.id === editor.id) : {}), id: editor.id || `task-${crypto.randomUUID()}`, title, dealId: deal.id, leadId: deal.leadId || undefined, owner: owner || 'Unassigned', assigneeId, dueDate: editor.dueDate, priority: editor.priority || 'Medium', status: editor.status || 'Open', source: 'Deal', updatedAt: new Date().toISOString() };
        if (!task.createdAt) task.createdAt = task.updatedAt;
        if (task.status === 'Completed') {
          task.completedAt ||= task.updatedAt;
          task.completedBy ||= actor;
        } else {
          delete task.completedAt;
          delete task.completedBy;
        }
        if (!(await saveCrmTasks(editor.id ? existing.map((item) => item.id === editor.id ? task : item) : [task, ...existing]))) throw new Error('Task could not be saved.');
        setTab('Tasks');
        onNotify(editor.id ? 'Task updated.' : 'Task created and linked to this deal.');
      } else if (editor.type === 'Product') {
        const current = products.find((product) => product.id === editor.id);
        const item = { ...(current || {}), id: editor.id || crypto.randomUUID(), name: title, itemId: editor.itemId ?? current?.itemId, description: editor.description || '', details: editor.description || '', qty: Number(editor.qty), rate: Number(editor.rate), unit: editor.unit || 'Qty' };
        if (!Number.isFinite(item.qty) || item.qty <= 0 || !Number.isFinite(item.rate) || item.rate < 0) throw new Error('Enter a positive quantity and a valid rate.');
        if (current?._fromLead && sourceLeadId != null) {
          // A product of the source lead is edited on the lead, where it lives.
          await useLeadDetailStore.getState().update(sourceLeadId, 'products', current.leadProductId, { name: item.name, itemId: item.itemId || undefined, qty: item.qty, price: item.rate });
          const totals = dealTotals(products.map((product) => (product.id === item.id ? item : product)), deal.discount, deal.taxRate);
          await save({ discount: totals.discount, price: totals.total }, 'Lead product and deal value updated');
        } else {
          const updatedOwn = editor.id ? ownProducts.map((product) => (product.id === editor.id ? item : product)) : [...ownProducts, item];
          const totals = dealTotals([...updatedOwn, ...leadProducts], deal.discount, deal.taxRate);
          await save({ products: updatedOwn, discount: totals.discount, price: totals.total }, 'Products and deal value updated');
        }
        setTab('Products');
      } else if (editor.type === 'Contract') {
        // A real contract (`/crm/contracts/`), saved as a Draft; the server logs it on the deal.
        await createContract({
          dealId: deal.id, customerId: deal.customerId, customer: deal.client,
          contractType: editor.contractType || 'Other', startDate: editor.startDate, endDate: editor.endDate,
          description: title, terms: editor.terms || '', status: 'Draft',
        });
        loadActivities();
        onNotify('Contract draft saved');
        setTab('Related');
      } else if (editor.type === 'Summary') {
        await save({ description: title }, 'Summary updated');
      } else {
        await pushDealActivity(deal.id, { type: editor.activityType || 'Note Added', title, description: editor.description || '' });
        await loadActivities();
        onNotify('Activity added');
        setTab('Activities');
      }
      setEditor(null);
    } catch (failure) { setError(describeError(failure)); }
  }
  async function upload(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      if (file.size > 25 * 1024 * 1024) throw new Error('Choose a document smaller than 25 MB.');
      // Stored as an uploaded file; the deal keeps only the reference.
      const fileId = await uploadFileToBackend(file, file.name, 'crm_lead');
      if (!fileId) throw new Error('Sign in to upload documents.');
      await save({ documents: [...dealDocuments, { id: fileId, fileId, name: file.name, size: file.size, mimeType: file.type, uploadedBy: actor, createdAt: new Date().toISOString() }] }, `Document added: ${file.name}`);
    } catch (failure) { notifyFailure(failure); }
  }
  function removeRecord() {
    try {
      if (removal.type === 'Product') {
        const remaining = products.filter((item) => item.id !== removal.item.id);
        const totals = dealTotals(remaining, deal.discount, deal.taxRate);
        if (removal.item._fromLead && sourceLeadId != null) {
          useLeadDetailStore.getState().remove(sourceLeadId, 'products', removal.item.leadProductId).catch(notifyFailure);
          save({ discount: totals.discount, price: totals.total }, 'Product removed from source lead').catch(notifyFailure);
        } else {
          save({ products: remaining.filter((item) => !item._fromLead), discount: totals.discount, price: totals.total }, 'Product removed').catch(notifyFailure);
        }
      } else if (removal.type === 'Document') {
        if (removal.item._fromLead && sourceLeadId != null) {
          useLeadDetailStore.getState().remove(sourceLeadId, 'files', removal.item.id).catch(notifyFailure);
          onNotify('Document removed');
        } else {
          save({ documents: dealDocuments.filter((item) => item.id !== removal.item.id) }, 'Document removed').catch(notifyFailure);
        }
      } else {
        useCrmStore.getState().deleteTask(removal.item.id).catch(notifyFailure);
        onNotify('Task removed');
      }
      setRemoval(null);
    } catch (failure) { notifyFailure(failure); }
  }
  const productTable = <ProductsTable products={products} discount={deal.discount} taxRate={deal.taxRate} onEdit={(item) => openEditor('Product', { ...item, title: item.name, description: item.details || item.description || '' })} onRemove={(item) => setRemoval({ type: 'Product', item })} onPricing={() => openEditor('Pricing', { discount: deal.discount || 0, taxRate: deal.taxRate || 0 })} />;

  return <div className="crm-deal-detail">
    <DealProjectHandoff deal={deal} onNotify={onNotify} renderTrigger={({ open, project, referenceError }) => {
      const related = <><dl className="deal-info-list"><div><dt>Source Lead</dt><dd>{deal.leadId != null ? <Link to={`/crm/leads/${encodeURIComponent(deal.leadId)}`}>{sourceLead?.leadNumber || deal.leadNumber || deal.leadId}</Link> : 'No source lead linked'}</dd></div>{hasProjects && <div><dt>Project</dt><dd>{project ? <Link to={`/crm/projects/${encodeURIComponent(project.id)}`}>{project.projectNumber} <span className="deal-stage">{project.status}</span></Link> : 'Not created'}</dd></div>}<div><dt>Created On</dt><dd>{date(deal.createdAt)}</dd></div></dl>{hasProjects && referenceError && <p role="alert" className="text-rose-600 text-xs">{referenceError}</p>}{hasProjects && project && <><div className="deal-linked-note"><Link2 size={20} /><div><strong>Project Linked</strong><p>This deal has been converted to a project.</p><Link to={`/crm/projects/${encodeURIComponent(project.id)}`}>Open {project.projectNumber} <ArrowRight size={12} /></Link></div></div><div className="deal-handoff-complete"><CheckCircle2 size={22} /><div><strong>Project hand-off complete</strong><p>Project created and deal linked. Customer, owner and available team information transferred.</p></div></div></>}</>;
      return <>
        <header className="deal-detail-header"><nav aria-label="Breadcrumb"><Link to="/crm/deals">CRM</Link><span> / </span><Link to="/crm/deals">Deals</Link><span> / {deal.dealNumber || deal.id}</span></nav><div className="deal-detail-heading"><div><p className="deal-eyebrow">Deal Detail</p><h1>{deal.name}</h1><div className="deal-detail-subtitle"><span>{deal.dealNumber || deal.id}</span><span className="deal-stage" data-won={deal.stage === 'Won'}>{deal.stage}</span>{deal.stage === 'Won' && <Trophy size={18} className="text-amber-500" />}<span>{customerName}</span></div></div><div className="deal-header-actions"><Link to="/crm/deals" className="btn-outline btn-sm"><ArrowLeft size={14} />Back to Deals</Link><button className="btn-outline btn-sm" onClick={() => onEdit(deal)}><Pencil size={14} />Edit</button><details className="deal-more"><summary className="btn-outline btn-sm"><MoreHorizontal size={15} />More</summary><div><Link to="/crm/deals"><ArrowLeft size={14} />Back to Deals</Link></div></details></div></div></header>
        {/* BUG-034: an open deal whose contract has lapsed is flagged, not left looking covered. */}
        {hasContracts && (deal.expiredContracts || []).length > 0 && (
          <div role="alert" className="mx-0 my-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-800">
            <strong>Contract expired on an open deal:</strong>{' '}
            {deal.expiredContracts.map((c) => `${c.contractNumber} (ended ${date(c.endDate)})`).join(', ')}. Renew the contract or close this deal.
          </div>
        )}
        <div className="deal-detail-tabs" role="tablist" aria-label="Deal sections">{['Overview', 'Products', 'Activities', 'Documents', 'Quotations', 'Tasks', 'Related'].filter((name) => name !== 'Tasks' || hasTasksReminders).map((name) => {
          const count = { Products: products.length, Activities: activities.length, Documents: documents.length, Quotations: linkedQuotes.length, Tasks: linkedTasks.length, Related: (hasContracts ? contracts.length : 0) + (hasProjects ? Number(Boolean(project)) : 0) + Number(deal.leadId != null) + Number(Boolean(customer || deal.client)) }[name];
          return <button key={name} id={`deal-tab-${name}`} role="tab" aria-selected={tab === name} aria-controls="deal-tab-panel" tabIndex={tab === name ? 0 : -1} onKeyDown={(event) => { if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return; event.preventDefault(); const buttons = [...event.currentTarget.parentElement.children]; const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (buttons.indexOf(event.currentTarget) + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length; buttons[next].focus(); buttons[next].click(); }} onClick={() => setTab(name)}>{TAB_LABELS[name] || name}{count != null && <span>{count}</span>}</button>;
        })}</div>
        <div role="tabpanel" id="deal-tab-panel" aria-labelledby={`deal-tab-${tab}`}>
          {tab === 'Overview' && <div className="deal-overview-summary" aria-label="Deal summary">{[
            { key: 'Products', label: 'Products', Icon: Package, value: products.length, hint: products.length ? money(dealTotals(products, deal.discount, deal.taxRate).total) : 'None added' },
            hasTasksReminders && { key: 'Tasks', label: 'Tasks', Icon: ClipboardList, value: linkedTasks.length, hint: `${linkedTasks.filter((t) => !['Completed', 'Cancelled'].includes(t.status)).length} open` },
            { key: 'Quotations', label: 'Quotations', Icon: Receipt, value: linkedQuotes.length, hint: linkedQuotes.length ? 'View / print' : 'None linked' },
            { key: 'Documents', label: 'Files / Documents', Icon: Paperclip, value: documents.length, hint: documents.length ? 'Preview / download' : 'None uploaded' },
          ].filter(Boolean).map(({ key, label, Icon, value, hint }) => <button key={key} type="button" className="deal-summary-card" onClick={() => setTab(key)}><Icon size={18} /><span className="deal-summary-card-label">{label}</span><strong>{value}</strong><small>{hint}</small></button>)}</div>}
          {tab === 'Overview' && <div className="deal-overview-grid"><Panel title="Deal Information"><dl className="deal-info-list">{[['Customer', customerName], ['Contact Person', contactPerson], ['Email', email ? <a href={`mailto:${email}`}>{email}</a> : null], ['Phone', phone ? <a href={`tel:${phone}`}>{phone}</a> : null], ['Deal Value', money(deal.price || deal.value)], ['Expected Close Date', date(expectedCloseDate)], ['Source', source], ['Owner', deal.assignedUser || deal.owner], ['Team', team], ['Stage', deal.stage]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || 'Not specified'}</dd></div>)}</dl></Panel><div className="deal-detail-stack"><Panel title="Summary" action={<button aria-label="Edit summary" onClick={() => openEditor('Summary', { title: deal.description || deal.notes || '' })}><Pencil size={14} /></button>}><p className="deal-summary-text">{deal.description || deal.notes || 'Add a summary of the customer requirements and next steps.'}</p></Panel></div><div className="deal-detail-stack">{(hasProjects || hasContracts) && <Panel title="Quick Actions"><div className="deal-quick-actions">{hasContracts && <button className="btn-outline btn-sm" onClick={() => openEditor('Contract', { title: `${deal.name} — contract`, contractType: 'Other' })}><FileText size={16} />Create Contract</button>}</div>{hasProjects && deal.stage !== 'Won' && !project && <p className="deal-action-hint">Project creation is available when the deal is Won.</p>}</Panel>}<Panel title="Related Information">{related}</Panel></div></div>}
          {tab === 'Products' && <Panel title={`Products (${products.length})`} action={<button className="btn-primary btn-sm" onClick={() => openEditor('Product', { qty: 1, rate: 0 })}><Plus size={14} />Add Product</button>}>{productTable}</Panel>}
          {tab === 'Activities' && <Panel title="Activities" action={<button className="btn-primary btn-sm" onClick={() => openEditor('Activity')}><Plus size={14} />Add Activity</button>}><ActivitiesTimeline activities={activities} /></Panel>}
          {tab === 'Documents' && <Panel title={`Files / Documents (${documents.length})`} action={<label className="btn-primary btn-sm cursor-pointer"><Upload size={14} />Upload Document<input aria-label="Upload document" type="file" className="sr-only" onChange={upload} /></label>}><DocumentsTable documents={documents} onRemove={(item) => setRemoval({ type: 'Document', item })} /><p className="deal-action-hint">Maximum file size: 25 MB.</p></Panel>}
          {tab === 'Quotations' && <Panel title={`Quotations (${linkedQuotes.length})`}><QuotationsTable quotations={linkedQuotes} onPreview={openQuotation} />{!linkedQuotes.length && deal.leadId != null && <p className="deal-action-hint">Quotations are created on the source lead (Lead Detail &gt; Quotations).</p>}</Panel>}
          {tab === 'Tasks' && hasTasksReminders && <Panel title={`Tasks (${linkedTasks.length})`} action={<button className="btn-primary btn-sm" onClick={() => openEditor('Task', { priority: 'Medium', status: 'Open' })}><Plus size={14} />Add Task</button>}><TasksTable tasks={linkedTasks} onEdit={(task) => openEditor('Task', task)} onRemove={(item) => setRemoval({ type: 'Task', item })} /></Panel>}
          {tab === 'Related' && <div className="deal-detail-stack"><Panel title="Related Records"><RelatedCards deal={deal} project={hasProjects ? project : null} customer={customer} onCreateProject={hasProjects && !referenceError ? open : undefined} /></Panel>{hasContracts && <Panel title="Contract Drafts" action={<button className="btn-primary btn-sm" onClick={() => openEditor('Contract', { title: `${deal.name} — contract`, contractType: 'Other' })}><Plus size={14} />Create Contract</button>}>{contracts.length ? <ul className="deal-record-list">{contracts.map((contract) => <li key={contract.id}><FileText size={18} /><div><strong>{contract.contractNumber ? <Link to={`/crm/contracts/${encodeURIComponent(contract.id)}`}>{contract.contractNumber}</Link> : null} {contract.description || contract.title}</strong><p>{contract.status} · {date(contract.createdAt)}</p><p className="whitespace-pre-wrap">{contract.terms}</p><a download={`${contract.title}.txt`} href={`data:text/plain;charset=utf-8,${encodeURIComponent(`${contract.title}\nDeal: ${deal.dealNumber || deal.id}\nCustomer: ${deal.client}\nStatus: Draft\n\n${contract.terms}`)}`}>Download draft</a></div></li>)}</ul> : <Empty>No contract drafts created yet.</Empty>}</Panel>}</div>}
        </div>
      </>;
    }} />
    <DealQuotationPreview quotation={quotePreview} onClose={() => setQuotePreview(null)} />
    <Modal isOpen={Boolean(removal)} onClose={() => setRemoval(null)} title={`Remove ${removal?.type || 'record'}`} footer={<><button className="btn-outline btn-sm" onClick={() => setRemoval(null)}>Cancel</button><button className="btn-primary btn-sm" onClick={removeRecord}>Remove</button></>}><p className="text-sm">Remove {removal?.item.name || removal?.item.title} from this deal?</p></Modal>
    <Modal isOpen={Boolean(editor)} onClose={() => setEditor(null)} title={editor ? `${editor.type === 'Summary' || editor.id ? 'Edit' : 'Add'} ${editor.type}` : ''}>
      {editor && <form onSubmit={submit} className="deal-detail-form">
        {editor.type === 'Product' ? (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <label style={{ margin: 0, fontWeight: 600 }}>Product name *</label>
              {hasPartiesProducts && (
                <button
                  type="button"
                  onClick={() => setIsCustomProduct((prev) => !prev)}
                  style={{ background: 'none', border: 'none', color: '#2563eb', fontSize: '11px', fontWeight: 600, cursor: 'pointer', padding: 0 }}
                >
                  {isCustomProduct ? '← Choose from product list' : '+ Enter custom product'}
                </button>
              )}
            </div>
            {hasPartiesProducts && !isCustomProduct ? (
              <select
                autoFocus
                required
                value={selectedProductValue}
                onChange={(event) => {
                  const val = event.target.value;
                  if (val === '__custom__') {
                    setIsCustomProduct(true);
                    return;
                  }
                  if (!val) {
                    setEditor((current) => ({ ...current, title: '', itemId: undefined }));
                    return;
                  }
                  const matched = productOptions.find((p) => p.value === val);
                  if (matched) {
                    setEditor((current) => ({
                      ...current,
                      title: matched.name,
                      itemId: matched.itemId || undefined,
                      description: current.description || matched.description || '',
                      rate: matched.rate !== undefined && matched.rate !== null ? matched.rate : current.rate,
                      unit: matched.unit || current.unit || 'Qty',
                    }));
                  }
                }}
                className="cursor-pointer"
              >
                <option value="">Select a product from inventory...</option>
                {productOptions.map((opt) => (
                  <option key={opt.key} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
                <option value="__custom__">+ Enter custom product...</option>
              </select>
            ) : (
              <input
                autoFocus
                required
                placeholder="Enter custom product name"
                value={editor.title || ''}
                onChange={(event) => setEditor((current) => ({ ...current, title: event.target.value }))}
              />
            )}
          </div>
        ) : editor.type !== 'Pricing' ? (
          <label>
            {editor.type === 'Summary' ? 'Summary' : 'Title'} *
            {['Activity', 'Summary'].includes(editor.type) ? (
              <textarea autoFocus required rows={4} value={editor.title || ''} onChange={(event) => setEditor({ ...editor, title: event.target.value })} />
            ) : (
              <input autoFocus required value={editor.title || ''} onChange={(event) => setEditor({ ...editor, title: event.target.value })} />
            )}
          </label>
        ) : null}
        {editor.type === 'Product' && (
          <>
            <label>Description<textarea rows={2} value={editor.description || ''} onChange={(event) => setEditor({ ...editor, description: event.target.value })} /></label>
            <div className="deal-form-grid">
              {[['qty', 'Quantity', 'number'], ['rate', `Rate (${tenantCurrencySymbol()})`, 'number'], ['unit', 'Unit', 'text']].map(([key, label, type]) => (
                <label key={key}>
                  {label}
                  <input
                    required={key !== 'unit'}
                    type={type}
                    min={key === 'qty' ? '0.001' : '0'}
                    step="any"
                    value={editor[key] ?? ''}
                    onChange={(event) => setEditor({ ...editor, [key]: event.target.value })}
                  />
                </label>
              ))}
            </div>
          </>
        )}
        {editor.type === 'Task' && <><label>Assigned to{(teamMembers || []).length ? <select value={editor.assigneeId ? String(editor.assigneeId) : ''} onChange={(event) => { const member = teamMembers.find((m) => String(m.id) === event.target.value); setEditor({ ...editor, assigneeId: member?.id || '', owner: member?.name || '' }); }}><option value="">{editor.id ? 'Unassigned' : `Deal owner${deal.assignedUser ? ` (${deal.assignedUser})` : ''}`}</option>{teamMembers.map((member) => <option key={member.id} value={String(member.id)}>{member.name}{member.department ? ` — ${member.department}` : ''}</option>)}{editor.assigneeId && !teamMembers.some((m) => String(m.id) === String(editor.assigneeId)) && <option value={String(editor.assigneeId)}>{editor.owner || 'Current assignee'}</option>}</select> : <input placeholder="Team member name" value={editor.owner || ''} onChange={(event) => setEditor({ ...editor, owner: event.target.value, assigneeId: '' })} />}</label><div className="deal-form-grid"><label>Due date *<input required type="date" value={editor.dueDate || ''} onChange={(event) => setEditor({ ...editor, dueDate: event.target.value })} /></label><label>Priority<select value={editor.priority || 'Medium'} onChange={(event) => setEditor({ ...editor, priority: event.target.value })}>{['Low', 'Medium', 'High', 'Urgent'].map((priority) => <option key={priority}>{priority}</option>)}</select></label></div><label>Status<select value={editor.status || 'Open'} onChange={(event) => setEditor({ ...editor, status: event.target.value })}>{['Open', 'In Progress', 'Waiting', 'Completed'].map((status) => <option key={status}>{status}</option>)}</select></label></>}
        {editor.type === 'Pricing' && <div className="deal-form-grid"><label>Discount ({tenantCurrencySymbol()})<input aria-label="Discount" type="number" min="0" step="0.01" value={editor.discount} onChange={(event) => setEditor({ ...editor, discount: event.target.value })} /></label><label>Tax (%)<input aria-label="Tax rate" type="number" min="0" max="100" step="0.01" value={editor.taxRate} onChange={(event) => setEditor({ ...editor, taxRate: event.target.value })} /></label></div>}
        {editor.type === 'Activity' && <><label>Activity type<select value={editor.activityType || 'Note Added'} onChange={(event) => setEditor({ ...editor, activityType: event.target.value })}>{['Note Added', 'Call Completed', 'Meeting', 'Follow-up', 'Email'].map((type) => <option key={type}>{type}</option>)}</select></label><label>Details<textarea rows={3} value={editor.description || ''} onChange={(event) => setEditor({ ...editor, description: event.target.value })} /></label></>}
        {editor.type === 'Contract' && <><label>Contract type<select value={editor.contractType || 'Other'} onChange={(event) => setEditor({ ...editor, contractType: event.target.value })}>{CONTRACT_TYPES.map((type) => <option key={type}>{type}</option>)}</select></label><div className="deal-form-grid"><label>Start date *<input required type="date" value={editor.startDate || ''} onChange={(event) => setEditor({ ...editor, startDate: event.target.value })} /></label><label>End date *<input required type="date" value={editor.endDate || ''} onChange={(event) => setEditor({ ...editor, endDate: event.target.value })} /></label></div><label>Terms *<textarea required rows={6} value={editor.terms || ''} onChange={(event) => setEditor({ ...editor, terms: event.target.value })} /></label></>}
        {error && <p role="alert" className="text-rose-600">{error}</p>}<div className="deal-form-footer"><button type="button" className="btn-outline btn-sm" onClick={() => setEditor(null)}>Cancel</button><button className="btn-primary btn-sm" type="submit">Save {editor.type === 'Contract' ? 'Draft' : editor.type}</button></div></form>}
    </Modal>
  </div>;
}
