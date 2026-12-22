import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Building2, Edit2, Mail, Phone, Plus, Search } from 'lucide-react';
import { PageHeader } from '../../components/common/PageHeader';
import { PartyWizardModal } from '../../components/common/PartyWizardModal';
import { Button } from '../../components/ui/Button';
import { Pagination } from '../../components/ui/Pagination';
import { partiesService } from '../../services/domainServices';
import { describeError } from '../../services/resourceSync';
import { useAppStore } from '../../stores/appStore';

const listOf = (res) => (Array.isArray(res) ? res : res?.results || res?.data || []);

export default function PartiesPage() {
  const showToast = useAppStore((s) => s.showToast || s.setToast);

  const [parties, setParties] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(10);

  const [wizardOpen, setWizardOpen] = useState(false);
  const [editingParty, setEditingParty] = useState(null);

  const loadParties = useCallback(async () => {
    setLoading(true);
    try {
      const res = await partiesService.getCustomers({ page_size: 500 });
      setParties(listOf(res));
    } catch (err) {
      showToast?.(err?.message || 'Failed to load customers', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadParties();
  }, [loadParties]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return parties;
    return parties.filter(
      (p) =>
        String(p.name || '').toLowerCase().includes(q) ||
        String(p.email || '').toLowerCase().includes(q) ||
        String(p.phone || '').toLowerCase().includes(q) ||
        String(p.gstin || '').toLowerCase().includes(q)
    );
  }, [parties, search]);

  useEffect(() => {
    setPage(1);
  }, [search, perPage]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / perPage));
  const safePage = Math.min(page, totalPages);
  const paginated = useMemo(
    () => filtered.slice((safePage - 1) * perPage, safePage * perPage),
    [filtered, safePage, perPage]
  );

  const handleSave = async (payload) => {
    try {
      const customerPayload = {
        ...payload,
        partyType: payload.partyType || 'Customer',
        party_type: payload.party_type || 'Customer',
      };
      if (editingParty?.id) {
        // Only send the owner when it was changed: re-sending an owner who
        // has since left would fail validation and block unrelated edits.
        if (String(customerPayload.ownerId ?? '') === String(editingParty.ownerId ?? '')) {
          delete customerPayload.ownerId;
        }
        await partiesService.updateParty(editingParty.id, customerPayload);
        showToast?.('Customer updated', 'success');
      } else {
        await partiesService.createParty(customerPayload);
        showToast?.('Customer created', 'success');
      }
      setWizardOpen(false);
      setEditingParty(null);
      await loadParties();
    } catch (err) {
      showToast?.(describeError(err) || 'Failed to save customer', 'error');
      throw err;
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Customers"
        subtitle="Manage customer directory"
        icon={Building2}
        actions={
          <Button
            onClick={() => {
              setEditingParty(null);
              setWizardOpen(true);
            }}
          >
            <Plus size={15} />
            <span>Add Customer</span>
          </Button>
        }
      />

      <div className="bg-card border border-border rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="text-xs font-semibold text-text-secondary">
          Total Customers: <span className="text-text font-bold">{filtered.length}</span>
        </div>

        <div className="relative">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, phone, email, GSTIN"
            className="h-9 pl-8 pr-3 w-72 sm:w-80 rounded-xl border border-border bg-bg text-xs text-text placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/30"
          />
        </div>
      </div>

      <div className="bg-card border border-border rounded-2xl overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-muted">Loading customers...</div>
        ) : filtered.length === 0 ? (
          <div className="p-8 text-center text-xs text-muted">
            No customers found. Click <strong>Add Customer</strong> to create one.
          </div>
        ) : (
          <>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-soft/70 border-b border-border text-muted uppercase tracking-wider text-[11px]">
                <tr>
                  <th className="py-3 px-4">Customer Name</th>
                  <th className="py-3 px-4">Contact</th>
                  <th className="py-3 px-4">GSTIN</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {paginated.map((party) => {
                  const active = party.isActive ?? party.is_active ?? party.status !== 'Inactive';
                  return (
                    <tr key={party.id} className="hover:bg-soft/40 transition-colors">
                      <td className="py-3 px-4 font-semibold text-text">{party.name}</td>
                      <td className="py-3 px-4 text-muted space-y-0.5">
                        {party.phone && (
                          <div className="flex items-center gap-1">
                            <Phone size={12} />
                            <span>{party.phone}</span>
                          </div>
                        )}
                        {party.email && (
                          <div className="flex items-center gap-1">
                            <Mail size={12} />
                            <span>{party.email}</span>
                          </div>
                        )}
                        {!party.phone && !party.email && '—'}
                      </td>
                      <td className="py-3 px-4 font-mono text-muted">{party.gstin || '—'}</td>
                      <td className="py-3 px-4">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                            active
                              ? 'bg-emerald-500/10 text-emerald-600'
                              : 'bg-slate-500/10 text-muted'
                          }`}
                        >
                          {active ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingParty(party);
                            setWizardOpen(true);
                          }}
                          className="p-1.5 rounded-lg text-muted hover:text-text hover:bg-soft cursor-pointer"
                          title="Edit customer"
                        >
                          <Edit2 size={14} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="border-t border-border-subtle px-3">
            <Pagination
              total={filtered.length}
              page={safePage}
              pageSize={perPage}
              pageSizeOptions={[10, 20, 50, 100]}
              onPageSizeChange={(newSize) => {
                setPerPage(newSize);
                setPage(1);
              }}
              onChange={setPage}
            />
          </div>
          </>
        )}
      </div>

      <PartyWizardModal
        isOpen={wizardOpen}
        onClose={() => {
          setWizardOpen(false);
          setEditingParty(null);
        }}
        onSave={handleSave}
        existingParty={editingParty}
      />
    </div>
  );
}
