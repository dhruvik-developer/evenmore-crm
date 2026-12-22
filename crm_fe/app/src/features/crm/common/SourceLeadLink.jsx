import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Target } from 'lucide-react';
import { useAppStore } from '../../../stores/appStore';
import { fetchLeadsForCustomer } from '../../../services/crmCallingService';
import { formatDisplayDate } from '../../../utils/dateUtils';

/**
 * On a customer: the CRM lead(s) it was won from (upgrade spec section 11).
 * Renders nothing for a party with no lead, or for a user who cannot read leads.
 */
export default function SourceLeadLink({ partyId }) {
  const permissions = useAppStore((s) => s.permissions) || [];
  const currentUser = useAppStore((s) => s.currentUser);
  const canSeeLeads = Boolean(currentUser?.isAdmin || currentUser?.isSuperuser
    || permissions.includes('view_lead') || permissions.includes('*'));
  const [leads, setLeads] = useState([]);

  useEffect(() => {
    let alive = true;
    if (!partyId || !canSeeLeads) return undefined;
    fetchLeadsForCustomer(partyId)
      .then((rows) => { if (alive) setLeads(rows); })
      .catch(() => { if (alive) setLeads([]); });
    return () => { alive = false; };
  }, [partyId, canSeeLeads]);

  if (!leads.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs bg-blue-50/60 border border-blue-100 rounded-xl px-3 py-2">
      <Target size={14} className="text-blue-600" />
      <span className="font-semibold text-slate-600">Source lead:</span>
      {leads.map((lead) => (
        <Link key={lead.id} to={`/crm/leads/${encodeURIComponent(lead.id)}`} className="font-semibold text-blue-600 hover:underline">
          {lead.leadNumber} · {lead.name}
          {lead.conversionDate ? ` (won ${formatDisplayDate(lead.conversionDate)})` : ''}
        </Link>
      ))}
    </div>
  );
}
