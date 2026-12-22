import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  FileText, Plus, Search, Eye, Pencil, Download, Check,
  FileCheck2, Clock, AlertTriangle, XCircle, IndianRupee,
  ChevronLeft, ChevronRight, Loader2,
} from 'lucide-react';
import Modal from '../../../components/ui/Modal';
import KpiCard from '../../../components/ui/KpiCard';
import PageHeader from '../../../components/ui/PageHeader';
import Pagination from '../../../components/ui/Pagination';
import { loadDeals } from '../../../services/dealService';
import { describeError } from '../../../services/crmSync';
import { useCrmStore } from '../../../stores/crmStore';
import { useERP } from '../../../context/ERPContext';
import { downloadContractAsPdf } from '../../../utils/contractPrint';
import {
  CONTRACT_TYPES,
  applyContractTemplate,
  loadContracts,
  createContract,
  formatContractMoney,
  formatContractDate,
  getContractDisplayStatus,
} from '../../../services/contractService';
import ContractTemplatesModal, { ContractTemplateOptions } from './ContractTemplatesModal';

const DEFAULT_PAGE_SIZE = 10;
const EMPTY_FORM = {
  dealId: '', customer: '', customerId: '', contractType: '', amount: '',
  startDate: '', endDate: '', template: '', description: '', terms: '', status: 'Active',
  notifyCustomer: false,
};

function statusTone(status) {
  if (/^active$/i.test(status)) return 'bg-emerald-50 text-emerald-700 border border-emerald-200';
  if (/expiring/i.test(status)) return 'bg-amber-50 text-amber-700 border border-amber-200';
  if (/^expired$/i.test(status)) return 'bg-rose-50 text-rose-700 border border-rose-200';
  if (/^draft$/i.test(status)) return 'bg-slate-100 text-slate-600 border border-slate-200';
  if (/^accepted$/i.test(status)) return 'bg-teal-50 text-teal-700 border border-teal-200';
  if (/^declined$/i.test(status)) return 'bg-red-50 text-red-700 border border-red-200';
  if (/^pending$/i.test(status)) return 'bg-blue-50 text-blue-700 border border-blue-200';
  return 'bg-slate-100 text-slate-600 border border-slate-200';
}

function ContractForm({ form, setForm, deals, availableCustomers = [], onManageTemplates }) {
  return (
    <div className="space-y-4 text-xs">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="space-y-1.5 font-semibold text-slate-600">
          Contract Type *
          <select required value={form.contractType} onChange={(e) => setForm({ ...form, contractType: e.target.value })}
            className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400 bg-white">
            <option value="">Select type</option>
            {CONTRACT_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
          </select>
        </label>
        <label className="space-y-1.5 font-semibold text-slate-600">
          Contract Number
          <input readOnly value="Auto-generated" className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs bg-slate-50 text-slate-400 outline-none" />
        </label>
        <label className="space-y-1.5 font-semibold text-slate-600">
          Customer *
          <select required value={form.customerId || form.customer || ''} onChange={(e) => {
            const val = e.target.value;
            const found = availableCustomers.find((c) => String(c.id) === val || c.name === val);
            const customerName = found ? found.name : val;
            const customerId = found ? found.id : '';
            const belongsToCustomer = (d) => Boolean(d) && ((customerId && String(d.customerId) === String(customerId)) || (customerName && String(d.client || '').trim().toLowerCase() === customerName.trim().toLowerCase()));
            setForm((current) => {
              // Keep the chosen deal if it is this customer's; otherwise switch
              // to one of theirs (or none) and take that deal's value.
              const currentDeal = deals.find((d) => String(d.id) === String(current.dealId));
              if (belongsToCustomer(currentDeal)) return { ...current, customer: customerName, customerId };
              const matchingDeal = deals.find(belongsToCustomer);
              return { ...current, customer: customerName, customerId, dealId: matchingDeal?.id || '', amount: matchingDeal ? (matchingDeal.price ?? matchingDeal.value ?? '') : '' };
            });
          }}
            className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400 bg-white">
            <option value="">Select customer</option>
            {availableCustomers.map((cust) => <option key={cust.id || cust.name} value={cust.id || cust.name}>{cust.name}{cust.code ? ` (${cust.code})` : ''}</option>)}
          </select>

        </label>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="space-y-1.5 font-semibold text-slate-600">
            Start Date *
            <input type="date" required value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400" />
  
          </label>
          <label className="space-y-1.5 font-semibold text-slate-600">
            End Date *
            <input type="date" required value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400" />
  
          </label>
        </div>
        <label className="space-y-1.5 font-semibold text-slate-600">
          Deal *
          <select required value={form.dealId} onChange={(e) => {
            const dealId = e.target.value;
            const deal = deals.find((item) => String(item.id) === dealId);
            const dealCustomer = deal ? (availableCustomers.find((c) => (deal.customerId && String(c.id) === String(deal.customerId)) || (deal.client && c.name.toLowerCase() === deal.client.toLowerCase())) || { id: deal.customerId || '', name: deal.client || '' }) : null;
            setForm((current) => ({ ...current, dealId, customer: dealCustomer?.name || current.customer || '', customerId: dealCustomer?.id || current.customerId || '', amount: deal ? (deal.price ?? deal.value ?? '') : '' }));
          }}
            className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400 bg-white">
            <option value="">Select a deal</option>
            {deals.map((deal) => <option key={deal.id} value={deal.id}>{deal.dealNumber || deal.id} — {deal.name}</option>)}
          </select>
        </label>
        <label className="space-y-1.5 font-semibold text-slate-600">
          Contract Value *
          <input type="number" required min="0" step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })}
            className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400" />

        </label>
        <label className="space-y-1.5 font-semibold text-slate-600 sm:col-span-2">
          <span className="flex items-center justify-between gap-2">
            <span>Template</span>
            {onManageTemplates && (
              <button type="button" onClick={onManageTemplates} className="text-[11px] font-semibold text-blue-600 hover:underline">
                + Custom Template
              </button>
            )}
          </span>
          <select value={form.template} onChange={(e) => setForm((current) => applyContractTemplate(e.target.value, current))}
            className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400 bg-white">
            <option value="">Select template</option>
            <ContractTemplateOptions />
          </select>
        </label>
      </div>
      <label className="block space-y-1.5 font-semibold text-slate-600">
        Description
        <textarea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })}
          placeholder="Contract scope and summary…"
          className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400" />
      </label>
      <label className="block space-y-1.5 font-semibold text-slate-600">
        Terms & Conditions
        <textarea rows={3} value={form.terms} onChange={(e) => setForm({ ...form, terms: e.target.value })}
          placeholder="Payment, warranty and support terms…"
          className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400" />
      </label>
      <label className="flex items-center gap-2 font-medium text-slate-600">
        <input type="checkbox" checked={form.notifyCustomer} onChange={(e) => setForm({ ...form, notifyCustomer: e.target.checked })} className="accent-blue-600" />
        Send notification to customer
      </label>
    </div>
  );
}

export default function ContractsPage() {
  const { customers: erpCustomers = [] } = useERP();
  const [contracts, setContracts] = useState([]);
  const [deals, setDeals] = useState([]);
  const [error, setError] = useState('');
  const [created, setCreated] = useState(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('All');
  const [typeFilter, setTypeFilter] = useState('All');
  const [customerFilter, setCustomerFilter] = useState('All');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [createOpen, setCreateOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [downloadingId, setDownloadingId] = useState(null);

  async function handleDownloadPdf(contract) {
    if (downloadingId) return;
    setDownloadingId(contract.id);
    try {
      const matchedDeal = deals.find((d) => String(d.id) === String(contract.dealId))
        || (contract.dealId || contract.dealNumber
          ? { id: contract.dealId, dealNumber: contract.dealNumber, name: contract.title || '' }
          : null);
      await downloadContractAsPdf(
        { ...contract, status: getContractDisplayStatus(contract) },
        matchedDeal,
      );
    } catch (failure) {
      setError(describeError(failure, 'Unable to download contract PDF.'));
    } finally {
      setDownloadingId(null);
    }
  }

  function refresh() {
    try {
      setContracts(loadContracts());
      try { setDeals(loadDeals()); } catch { setDeals([]); }
      setError('');
    } catch (failure) { setError(failure.message); }
  }

  // Contracts and deals live in the CRM store; re-read whenever either changes.
  const storeContracts = useCrmStore((s) => s.contracts);
  const storeDeals = useCrmStore((s) => s.deals);
  useEffect(() => { refresh(); }, [storeContracts, storeDeals]);
  // The server generates contracts on its own (an accepted estimate), so the
  // list is re-read from it whenever the page opens.
  useEffect(() => {
    useCrmStore.getState().refresh('contracts').catch(() => {});
    useCrmStore.getState().refresh('contractTemplates').catch(() => {});
  }, []);

  useEffect(() => { setPage(1); }, [search, statusFilter, typeFilter, customerFilter, fromDate, toDate, pageSize]);

  const customers = useMemo(() => [...new Set(contracts.map((contract) => contract.customer).filter(Boolean))].sort(), [contracts]);

  const availableCustomers = useMemo(() => {
    const map = new Map();
    (erpCustomers || []).forEach((c) => {
      const name = c.name || c.companyName || c.company || '';
      if (name) {
        map.set(name.toLowerCase(), {
          id: c.id,
          name: name,
          code: c.code || c.customerCode || '',
        });
      }
    });

    (deals || []).forEach((d) => {
      const name = d.client || d.customerName || '';
      if (name && !map.has(name.toLowerCase())) {
        map.set(name.toLowerCase(), {
          id: d.customerId || d.partyId || '',
          name: name,
          code: '',
        });
      }
    });

    (contracts || []).forEach((c) => {
      const name = c.customer || '';
      if (name && !map.has(name.toLowerCase())) {
        map.set(name.toLowerCase(), {
          id: c.customerId || '',
          name: name,
          code: '',
        });
      }
    });

    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [erpCustomers, deals, contracts]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return contracts.filter((contract) => {
      if (statusFilter !== 'All' && getContractDisplayStatus(contract) !== statusFilter) return false;
      if (typeFilter !== 'All' && (contract.contractType || 'Other') !== typeFilter) return false;
      if (customerFilter !== 'All' && contract.customer !== customerFilter) return false;
      if (fromDate && (!contract.startDate || contract.startDate < fromDate)) return false;
      if (toDate && (!contract.startDate || contract.startDate > toDate)) return false;
      if (!q) return true;
      return [contract.contractNumber, contract.title, contract.customer, contract.dealName, contract.dealNumber, contract.contractType]
        .filter(Boolean).some((value) => String(value).toLowerCase().includes(q));
    });
  }, [contracts, search, statusFilter, typeFilter, customerFilter, fromDate, toDate]);

  // The KPI cards summarise the same filtered rows the table lists, so the
  // two can never disagree (QA 2026-12-04: 1 Expired card, empty table).
  const stats = useMemo(() => ({
    total: filtered.length,
    active: filtered.filter((contract) => getContractDisplayStatus(contract) === 'Active').length,
    expiring: filtered.filter((contract) => getContractDisplayStatus(contract) === 'Expiring Soon').length,
    expired: filtered.filter((contract) => getContractDisplayStatus(contract) === 'Expired').length,
    value: filtered.reduce((sum, contract) => sum + (Number(contract.amount) || 0), 0),
  }), [filtered]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageRows = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

  function resetFilters() {
    setSearch('');
    setStatusFilter('All');
    setTypeFilter('All');
    setCustomerFilter('All');
    setFromDate('');
    setToDate('');
    setPage(1);
  }

  async function submitCreate(event) {
    event.preventDefault();
    if (busy) return;
    // Say which required fields are blank instead of relying on the
    // browser's own bubble (the form is noValidate).
    const missing = [
      ['Contract Type', form.contractType],
      ['Customer', form.customerId || form.customer],
      ['Start Date', form.startDate],
      ['End Date', form.endDate],
      ['Deal', form.dealId],
      ['Contract Value', form.amount],
    ].filter(([, value]) => value === undefined || value === null || String(value).trim() === '').map(([label]) => label);
    if (missing.length) {
      setFormError(`Please fill in the required fields: ${missing.join(', ')}.`);
      return;
    }
    if (form.endDate < form.startDate) {
      setFormError('End Date must be on or after the Start Date.');
      return;
    }
    setBusy(true);
    setFormError('');
    try {
      const contract = await createContract(form);
      setCreateOpen(false);
      setForm(EMPTY_FORM);
      setCreated(contract);
      refresh();
    } catch (failure) { setFormError(describeError(failure)); }
    finally { setBusy(false); }
  }

  return (
    <div className="space-y-4 pb-6">
      <PageHeader
        title="Contracts"
        subtitle="Manage contracts, agreements and renewals."
        actions={
          <div className="flex items-center gap-2">
            <button type="button" className="btn-outline" onClick={() => setTemplatesOpen(true)}><FileText size={14} /> Templates</button>
            <button type="button" className="btn-primary" onClick={() => { setFormError(''); setForm(EMPTY_FORM); setCreateOpen(true); }}><Plus size={14} /> Create Contract</button>
          </div>
        }
      />

      {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">{error}</p>}

      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
        <KpiCard label="Total Contracts" value={stats.total} icon={FileText} tone="sky" />
        <KpiCard label="Active" value={stats.active} icon={FileCheck2} tone="emerald" />
        <KpiCard label="Expiring in 30d" value={stats.expiring} icon={AlertTriangle} tone="amber" />
        <KpiCard label="Expired" value={stats.expired} icon={XCircle} tone="rose" />
        <KpiCard label="Contract Value" value={formatContractMoney(stats.value)} icon={IndianRupee} tone="blue" />
      </div>

      <div className="card p-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 md:flex md:flex-wrap md:items-center">
          <div className="relative sm:col-span-2 md:flex-1 md:min-w-[220px]">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search contracts…" aria-label="Search contracts"
              className="w-full h-9 border border-border bg-card rounded-lg pl-9 pr-3 text-xs text-text placeholder:text-muted outline-none focus:border-primary" />
          </div>
          <select aria-label="Filter by status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}
            className="h-9 w-full md:w-auto min-w-0 border border-border rounded-lg px-2.5 text-xs outline-none focus:border-primary bg-card text-text truncate">
            <option value="All">All Status</option>
            {['Active', 'Pending', 'Accepted', 'Declined', 'Expiring Soon', 'Expired', 'Draft', 'Closed', 'Cancelled'].map((status) => <option key={status} value={status}>{status}</option>)}
          </select>
          <select aria-label="Filter by contract type" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}
            className="h-9 w-full md:w-auto min-w-0 border border-border rounded-lg px-2.5 text-xs outline-none focus:border-primary bg-card text-text truncate">
            <option value="All">All Contract Types</option>
            {CONTRACT_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
          </select>
          <select aria-label="Filter by customer" value={customerFilter} onChange={(e) => setCustomerFilter(e.target.value)}
            className="h-9 w-full md:w-auto min-w-0 border border-border rounded-lg px-2.5 text-xs outline-none focus:border-primary bg-card text-text truncate">
            <option value="All">All Customers</option>
            {customers.map((customer) => <option key={customer} value={customer}>{customer}</option>)}
          </select>
          <div className="sm:col-span-2 flex items-center gap-2 min-w-0">
            <input type="date" aria-label="From date" value={fromDate} onChange={(e) => setFromDate(e.target.value)}
              className="h-9 min-w-0 flex-1 md:flex-none border border-border bg-card rounded-lg px-2.5 text-xs outline-none focus:border-primary text-text" />
            <span className="text-slate-400 text-xs">→</span>
            <input type="date" aria-label="To date" value={toDate} onChange={(e) => setToDate(e.target.value)}
              className="h-9 min-w-0 flex-1 md:flex-none border border-border bg-card rounded-lg px-2.5 text-xs outline-none focus:border-primary text-text" />
          </div>
          <button type="button" onClick={resetFilters} className="btn-outline h-9 px-3.5 rounded-xl text-xs font-semibold shrink-0 sm:col-span-2 md:col-span-1">Reset</button>
        </div>

        {pageRows.length === 0 ? (
          <div className="text-center py-12">
            <FileText size={28} className="mx-auto text-muted" />
            <p className="mt-3 text-sm font-bold text-text">No contracts found</p>
            <p className="mt-1 text-xs text-muted">Adjust the filters or create a new contract.</p>
          </div>
        ) : (
          <div className="mt-3 overflow-x-auto rounded-xl border border-border">
            <table className="w-full min-w-[820px] text-xs">
              <thead>
                <tr className="bg-table-head text-left text-[11px] uppercase tracking-wider text-text-secondary whitespace-nowrap">
                  <th className="px-3 py-2.5 font-semibold w-8">#</th>
                  <th className="px-3 py-2.5 font-semibold">Contract</th>
                  <th className="px-3 py-2.5 font-semibold">Customer / Deal</th>
                  <th className="px-3 py-2.5 font-semibold">Type</th>
                  <th className="px-3 py-2.5 font-semibold text-right">Amount</th>
                  <th className="px-3 py-2.5 font-semibold">Status</th>
                  <th className="px-3 py-2.5 font-semibold">Term</th>
                  <th className="px-3 py-2.5 font-semibold text-right sticky right-0 bg-table-head">Actions</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((contract, index) => (
                  <tr key={contract.id} className="group border-t border-border-subtle hover:bg-card-hover">
                    <td className="px-3 py-2.5 text-muted tabular-nums">{(safePage - 1) * pageSize + index + 1}</td>
                    <td className="px-3 py-2.5">
                      <Link className="font-bold text-primary hover:underline whitespace-nowrap" to={`/crm/contracts/${encodeURIComponent(contract.id)}`}>
                        {contract.contractNumber}
                      </Link>
                      <span className="block text-[11px] text-muted whitespace-nowrap">Created {formatContractDate(contract.createdAt)}</span>
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <span className="block font-semibold text-text">{contract.customer || '—'}</span>
                      <span className="block text-[11px] text-muted">Deal: {contract.dealNumber || contract.dealId || '—'}</span>
                    </td>
                    <td className="px-3 py-2.5 text-text-secondary whitespace-nowrap">{contract.contractType || '—'}</td>
                    <td className="px-3 py-2.5 font-semibold text-text whitespace-nowrap text-right tabular-nums">{contract.amount != null && contract.amount !== '' ? formatContractMoney(contract.amount) : '—'}</td>
                    <td className="px-3 py-2.5">
                      <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap ${statusTone(getContractDisplayStatus(contract))}`}>{getContractDisplayStatus(contract)}</span>
                      {/* BUG-034: the contract has lapsed but its deal is still open. */}
                      {contract.expiredOnOpenDeal && (
                        <span className="block mt-1 text-[11px] font-semibold text-amber-700 whitespace-nowrap" title={`Deal ${contract.dealNumber || ''} is still ${contract.dealStage || 'open'} — renew the contract or close the deal.`}>
                          ⚠ Deal still open — renew or close
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-text-secondary whitespace-nowrap tabular-nums">
                      <span className="block">{formatContractDate(contract.startDate)}</span>
                      <span className="block text-[11px] text-muted">to {formatContractDate(contract.endDate)}</span>
                    </td>
                    <td className="px-3 py-2 sticky right-0 bg-card group-hover:bg-card-hover">
                      <div className="flex justify-end gap-1">
                        <Link className="w-8 h-8 inline-flex items-center justify-center rounded-lg border border-border text-muted hover:bg-soft hover:text-text" title="View & Edit" aria-label={`View ${contract.contractNumber}`}
                          to={`/crm/contracts/${encodeURIComponent(contract.id)}`}><Eye size={14} /></Link>
                        <button type="button"
                          className="w-8 h-8 inline-flex items-center justify-center rounded-lg border border-border text-muted hover:bg-soft hover:text-text cursor-pointer disabled:opacity-50"
                          title="Download PDF" aria-label={`Download ${contract.contractNumber} PDF`}
                          disabled={downloadingId === contract.id}
                          onClick={() => handleDownloadPdf(contract)}>
                          {downloadingId === contract.id ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
                        </button>
                        <span className="w-8 h-8 inline-flex items-center justify-center rounded-lg border border-border text-muted/50" title="History not available" aria-disabled="true"><Clock size={14} /></span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {filtered.length > 0 && (
          <div className="border-t border-border-subtle mt-3 pt-1">
            <Pagination
              total={filtered.length}
              page={safePage}
              pageSize={pageSize}
              pageSizeOptions={[10, 20, 50, 100]}
              onPageSizeChange={(sz) => { setPageSize(sz); setPage(1); }}
              onChange={setPage}
            />
          </div>
        )}
      </div>

      <Modal isOpen={createOpen} onClose={() => !busy && setCreateOpen(false)} title="Create Contract" subtitle="Fill in the contract details" size="lg">
        <form onSubmit={submitCreate} noValidate className="space-y-4">
          <ContractForm form={form} setForm={setForm} deals={deals} availableCustomers={availableCustomers} onManageTemplates={() => setTemplatesOpen(true)} />
          {formError && <p role="alert" className="text-xs text-rose-600">{formError}</p>}
          <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
            <button type="button" className="btn-outline h-9 px-4 rounded-xl text-xs font-semibold" disabled={busy} onClick={() => setCreateOpen(false)}>Cancel</button>
            <button type="submit" className="btn-primary h-9 px-4 rounded-xl text-xs font-semibold" disabled={busy}>{busy ? 'Creating…' : 'Create Contract'}</button>
          </div>
        </form>
      </Modal>

      <ContractTemplatesModal
        isOpen={templatesOpen}
        onClose={() => setTemplatesOpen(false)}
        onSelectTemplate={createOpen ? (tpl) => setForm((current) => applyContractTemplate(tpl.name, current, [tpl])) : undefined}
      />

      <Modal isOpen={Boolean(created)} onClose={() => setCreated(null)}
        footer={created && (
          <div className="flex justify-center gap-2 w-full">
            <Link className="btn-primary h-9 px-4 rounded-xl text-xs font-semibold inline-flex items-center justify-center" to={`/crm/contracts/${encodeURIComponent(created.id)}`}>View Contract</Link>
            {created.dealId ? (
              <Link className="btn-outline h-9 px-4 rounded-xl text-xs font-semibold inline-flex items-center justify-center" to={`/crm/deals?deal=${encodeURIComponent(created.dealId)}`}>Back to Deal</Link>
            ) : (
              <button type="button" className="btn-outline h-9 px-4 rounded-xl text-xs font-semibold" onClick={() => setCreated(null)}>Back to Contracts</button>
            )}
          </div>
        )}>
        {created && (
          <div className="text-center px-2 py-2">
            <span className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-emerald-100 text-emerald-600">
              <Check size={28} strokeWidth={3} />
            </span>
            <h3 className="mt-3 text-base font-bold text-emerald-700">Contract Created Successfully!</h3>
            <p className="mt-1.5 text-xs leading-6 text-slate-500">
              Contract {created.contractNumber} has been created
              {created.dealId ? <> and linked to Deal {created.dealNumber || created.dealId}</> : null}.
            </p>
          </div>
        )}
      </Modal>
    </div>
  );
}
