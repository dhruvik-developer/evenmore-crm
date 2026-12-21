import CrmKpiCard from '../common/CrmKpiCard';
import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Users, UserPlus, Search, CheckCircle2, Award, Clock, ArrowUpRight, ShieldCheck, Mail, Phone, MapPin, ListChecks, ChevronRight } from 'lucide-react';
import PageHeader from '../../../components/ui/PageHeader';
import Modal from '../../../components/ui/Modal';
import { useERP } from '../../../context/ERPContext';
import { useCrmStore } from '../../../stores/crmStore';
import { initials } from '../../../services/crmSync';
import { dealValue, isLeadLost, isLeadStageWon, leadStage } from '../common/crmKpis';
import UserLocationTracking from './UserLocationTracking';

/** Lower-cased text, safe on a field the server left unset. */
function text(value) {
  return String(value ?? '').toLowerCase();
}

export default function UserAllocationPage() {
  const { formatCurrency } = useERP();
  const roster = useCrmStore((s) => s.teamMembers);
  const leads = useCrmStore((s) => s.leads);
  const deals = useCrmStore((s) => s.deals);
  const [addedMembers, setAddedMembers] = useState([]);

  useEffect(() => {
    useCrmStore.getState().refreshTeamRoster?.();
  }, []);

  // One row per person on the CRM roster, with workload counted from the
  // leads and deals actually assigned to them.
  const teamMembers = useMemo(() => {
    const seen = new Set();
    const people = [...(roster || []), ...addedMembers].filter((person) => {
      const key = String(person?.id ?? person?.email ?? person?.name ?? '');
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return people.map((person) => {
      const name = String(person.name || '').trim();
      const owns = (value, id) => (id != null && person.id != null && String(id) === String(person.id)) || (name && String(value || '').trim() === name);
      const assignedLeads = leads.filter((l) => owns(l.owner, l.ownerId));
      const assignedDeals = deals.filter((d) => owns(d.assignedUser, d.ownerId));
      const wonDealsOnly = assignedDeals.filter((d) => String(d?.stage || '').trim().toLowerCase() === 'won');
      const wonDealIds = new Set(wonDealsOnly.map((d) => String(d?.id ?? '')).filter(Boolean));
      const wonDealLeadIds = new Set(wonDealsOnly.map((d) => String(d?.leadId ?? d?.lead ?? '')).filter(Boolean));
      const allDealLeadIds = new Set(assignedDeals.map((d) => String(d?.leadId ?? d?.lead ?? '')).filter(Boolean));
      const wonLeadsOnly = assignedLeads.filter(
        (l) =>
          isLeadStageWon(l) &&
          !wonDealLeadIds.has(String(l?.id ?? '')) &&
          !wonDealIds.has(String(l?.convertedDealId ?? l?.converted_deal ?? ''))
      );
      const wonDeals = [
        ...wonDealsOnly.map((d) => ({
          key: `deal-${d.id}`,
          id: d.id,
          name: d.name || `Deal #${d.id}`,
          client: d.client || '—',
          product: d.product || '—',
          stage: d.stage || 'Won',
          price: dealValue(d),
          date: d.date || d.expectedCloseDate || d.createdAt,
          to: `/crm/deals?deal=${encodeURIComponent(d.id)}`,
        })),
        ...wonLeadsOnly.map((l) => ({
          key: `lead-${l.id}`,
          id: l.id,
          name: l.name || l.company || `Lead #${l.id}`,
          client: l.company || l.client || l.partyName || '—',
          product: l.product || l.interest || '—',
          stage: leadStage(l) || 'Won',
          price: Number(l.amount) || 0,
          date: l.updatedAt || l.createdAt,
          to: `/crm/leads/${encodeURIComponent(l.id)}`,
        })),
      ];
      const won = wonDeals.length;
      const lostDeals = assignedDeals.filter((d) => String(d?.stage || '').trim().toLowerCase() === 'lost').length;
      const lostLeads = assignedLeads.filter((l) => isLeadLost(l) && !allDealLeadIds.has(String(l?.id ?? ''))).length;
      const closed = won + lostDeals + lostLeads;
      const wonValue = wonDeals.reduce((sum, d) => sum + (Number(d.price) || 0), 0);
      const pipeline = assignedDeals
        .filter((d) => d.stage !== 'Won' && d.stage !== 'Lost' && d.stage !== 'Declined')
        .reduce((sum, d) => sum + (Number(d.price) || 0), 0);
      return {
        id: person.id ?? person.email ?? name,
        name,
        role: person.designation || person.role || '',
        email: person.email || '',
        phone: person.phone || '',
        avatar: person.avatar || '',
        leadsAssigned: assignedLeads.length,
        dealsClosed: won,
        wonDeals,
        wonValue,
        conversionRate: `${closed ? ((won / closed) * 100).toFixed(1) : '0.0'}%`,
        activePipeline: pipeline,
        status: person.status || 'Active',
      };
    });
  }, [roster, addedMembers, leads, deals]);

  const [search, setSearch] = useState('');
  const [selectedMemberId, setSelectedMemberId] = useState(null);
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [newMember, setNewMember] = useState({
    name: '',
    role: 'Sales Representative',
    email: '',
    phone: '',
  });

  const totalDeals = teamMembers.reduce((sum, m) => sum + m.dealsClosed, 0);
  const totalPipeline = teamMembers.reduce((sum, m) => sum + m.activePipeline, 0);
  const avgConversion = teamMembers.length
    ? `${(teamMembers.reduce((sum, m) => sum + (parseFloat(m.conversionRate) || 0), 0) / teamMembers.length).toFixed(1)}%`
    : '0.0%';
  const [view, setView] = useState('tracking');

  const filtered = teamMembers.filter(
    (m) =>
      text(m.name).includes(search.toLowerCase()) ||
      text(m.role).includes(search.toLowerCase()) ||
      text(m.email).includes(search.toLowerCase())
  );

  const selectedMember = useMemo(
    () => teamMembers.find((m) => m.id === selectedMemberId) || null,
    [teamMembers, selectedMemberId]
  );

  const handleAddMember = (e) => {
    e.preventDefault();
    if (!newMember.name || !newMember.email) return;

    setAddedMembers((current) => [...current, { id: `rep-${Date.now()}`, ...newMember, status: 'Active' }]);
    setNewMember({ name: '', role: 'Sales Representative', email: '', phone: '' });
    setIsAddOpen(false);
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="User Tracking"
        subtitle="Sales representative capacity, lead assignment rules, and workload metrics"
        actions={
          <div className="flex flex-wrap lg:flex-nowrap items-center gap-2">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs font-bold">
              <button type="button" onClick={() => setView('allocation')} className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md transition ${view === 'allocation' ? 'bg-white text-slate-800 shadow-xs' : 'text-slate-500'}`}>
                <ListChecks size={13} /> Allocation
              </button>
              <button type="button" onClick={() => setView('tracking')} className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md transition ${view === 'tracking' ? 'bg-blue-600 text-white shadow-xs' : 'text-slate-500'}`}>
                <MapPin size={13} /> Live Tracking
              </button>
            </div>
            {view === 'allocation' && (
              <button
                type="button"
                onClick={() => setIsAddOpen(true)}
                className="btn-primary btn-sm flex items-center gap-1.5"
              >
                <UserPlus size={14} strokeWidth={2.4} /> Add Representative
              </button>
            )}
          </div>
        }
      />

      {/* Add Representative Form */}
      {isAddOpen && view === 'allocation' && (
        <form onSubmit={handleAddMember} className="card p-4 space-y-3 bg-blue-50/50 dark:bg-slate-900/40 border border-blue-200 dark:border-slate-700">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-sm text-slate-800 dark:text-slate-200">New Representative</h3>
            <button type="button" onClick={() => setIsAddOpen(false)} className="text-slate-400 hover:text-slate-600">
              ✕
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
            <input
              type="text"
              required
              placeholder="Representative Name *"

              value={newMember.name}
              onChange={(e) => setNewMember({ ...newMember, name: e.target.value })}
              className="p-2 border border-slate-300 dark:border-slate-600 rounded bg-white dark:bg-slate-800"
            />
            <input
              type="text"
              required
              placeholder="Role / Designation *"
              value={newMember.role}
              onChange={(e) => setNewMember({ ...newMember, role: e.target.value })}
              className="p-2 border border-slate-300 dark:border-slate-600 rounded bg-white dark:bg-slate-800"
            />
            <input
              type="email"
              required
              placeholder="Work Email *"
              value={newMember.email}
              onChange={(e) => setNewMember({ ...newMember, email: e.target.value })}
              className="p-2 border border-slate-300 dark:border-slate-600 rounded bg-white dark:bg-slate-800"
            />
            <input
              type="text"
              placeholder="Phone Number"
              value={newMember.phone}
              onChange={(e) => setNewMember({ ...newMember, phone: e.target.value })}
              className="p-2 border border-slate-300 dark:border-slate-600 rounded bg-white dark:bg-slate-800"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setIsAddOpen(false)} className="btn-secondary btn-sm">
              Cancel
            </button>
            <button type="submit" className="btn-primary btn-sm">
              Save Representative
            </button>
          </div>
        </form>
      )}

      {view === 'tracking' ? (
        <UserLocationTracking />
      ) : (
      <>
      {/* Overview Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <CrmKpiCard label="Active Representatives" value={teamMembers.length} icon={Users} tone="blue" />
        <CrmKpiCard label="Total Won Deals" value={totalDeals} icon={CheckCircle2} tone="emerald" />
        <CrmKpiCard label="Avg. Conversion Rate" value={avgConversion} icon={Award} tone="amber" />
        <CrmKpiCard label="Allocated Pipeline" value={formatCurrency(totalPipeline, { noDecimals: true })} icon={ArrowUpRight} tone="purple" />
      </div>

      {/* Team Roster & Allocation Table */}
      <div className="card">
        <div className="card-header flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 lg:gap-0">
          <h3 className="font-bold text-sm">Representative Workload & Performance</h3>
          <label className="search-bar" style={{ width: 240, height: 32 }}>
            <Search size={14} className="absolute left-2.5 text-slate-400 pointer-events-none" />
            <input
              type="text"
              placeholder="Search representative..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="text-xs"
            />
          </label>
        </div>

        <div className="table-scroll">
          <table className="data-table text-xs min-w-[760px] lg:min-w-0">
            <thead>
              <tr>
                <th>Representative</th>
                <th>Role & Title</th>
                <th>Contact Details</th>
                <th>Assigned Leads</th>
                <th>Deals Closed</th>
                <th>Conversion Rate</th>
                <th>Active Pipeline</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={8} className="text-center text-slate-400 py-6">No representatives on the CRM roster yet.</td>
                </tr>
              )}
              {filtered.map((m) => (
                <tr
                  key={m.id}
                  onClick={() => setSelectedMemberId(m.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedMemberId(m.id);
                    }
                  }}
                  tabIndex={0}
                  title={`Click to view closed deals for ${m.name}`}
                  className="cursor-pointer hover:bg-slate-50/80 dark:hover:bg-slate-800/50 transition-colors"
                >
                  <td>
                    <div className="flex items-center gap-2.5">
                      {m.avatar ? (
                        <img src={m.avatar} alt={m.name} className="w-8 h-8 rounded-full object-cover shadow-xs" />
                      ) : (
                        <span className="w-8 h-8 rounded-full bg-blue-100 text-blue-700 text-[11px] font-bold flex items-center justify-center shadow-xs">{initials(m.name)}</span>
                      )}
                      <div>
                        <strong className="font-bold text-slate-800 dark:text-slate-200 block">{m.name}</strong>
                      </div>
                    </div>
                  </td>
                  <td className="text-slate-600 dark:text-slate-300 font-medium">{m.role}</td>
                  <td>
                    <div className="space-y-0.5 text-[11px] text-slate-500">
                      {m.email && <span className="flex items-center gap-1"><Mail size={11} /> {m.email}</span>}
                      {m.phone && <span className="flex items-center gap-1"><Phone size={11} /> {m.phone}</span>}
                    </div>
                  </td>
                  <td className="font-bold font-mono text-center">{m.leadsAssigned}</td>
                  <td className="font-bold font-mono text-center">
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                      {m.dealsClosed}
                      <ChevronRight size={12} className="text-emerald-600" />
                    </span>
                  </td>
                  <td className="font-bold font-mono text-center text-blue-600">{m.conversionRate}</td>
                  <td className="font-bold font-mono">{formatCurrency(m.activePipeline, { noDecimals: true })}</td>
                  <td>
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold ${
                        m.status === 'Online' || m.status === 'Active'
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : m.status === 'In Meeting'
                          ? 'bg-amber-50 text-amber-700 border border-amber-200'
                          : 'bg-slate-100 text-slate-700 border border-slate-200'
                      }`}
                    >
                      {m.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <Modal
        isOpen={Boolean(selectedMember)}
        onClose={() => setSelectedMemberId(null)}
        title={selectedMember ? `${selectedMember.name} — Closed Deals` : ''}
        subtitle={
          selectedMember
            ? `${selectedMember.role ? `${selectedMember.role} • ` : ''}${selectedMember.dealsClosed} won ${selectedMember.dealsClosed === 1 ? 'deal' : 'deals'} • Total value: ${formatCurrency(selectedMember.wonValue, { noDecimals: true })}`
            : ''
        }
        size="lg"
        closeOnBackdrop={true}
        footer={
          <button type="button" onClick={() => setSelectedMemberId(null)} className="btn-secondary btn-sm">
            Close
          </button>
        }
      >
        {selectedMember && selectedMember.wonDeals.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500">
            No closed deals for {selectedMember.name} yet.
          </div>
        ) : (
          <div className="table-scroll">
            <table className="data-table text-xs min-w-[560px]">
              <thead>
                <tr>
                  <th>Deal</th>
                  <th>Client</th>
                  <th>Product</th>
                  <th>Stage</th>
                  <th className="text-right">Value</th>
                  <th>Date</th>
                </tr>
              </thead>
              <tbody>
                {(selectedMember?.wonDeals || []).map((deal) => (
                  <tr key={deal.key || deal.id}>
                    <td className="font-bold text-slate-800 dark:text-slate-200">
                      <Link
                        to={deal.to || `/crm/deals?deal=${encodeURIComponent(deal.id)}`}
                        onClick={() => setSelectedMemberId(null)}
                        className="text-blue-600 hover:underline"
                      >
                        {deal.name || `Deal #${deal.id}`}
                      </Link>
                    </td>
                    <td className="text-slate-600 dark:text-slate-300">{deal.client || '—'}</td>
                    <td className="text-slate-600 dark:text-slate-300">{deal.product || '—'}</td>
                    <td>
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                        {deal.stage}
                      </span>
                    </td>
                    <td className="text-right font-bold font-mono text-slate-800 dark:text-slate-200">
                      {formatCurrency(Number(deal.price) || 0, { noDecimals: true })}
                    </td>
                    <td className="text-slate-500">
                      {deal.date ? String(deal.date).slice(0, 10) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Modal>
      </>
      )}
    </div>
  );
}
