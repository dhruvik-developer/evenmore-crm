import { ASSIGNMENT_TYPE_STYLES } from '../../../services/crmCallingService';

function formatWhen(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/**
 * The assignment history of a lead or task: who it moved from and to, how
 * (auto / manual / forward / fallback / escalated), by whom, when and why.
 */
export default function AssignmentHistoryList({ rows, showTask = false, emptyText = 'No assignments recorded yet.' }) {
  if (!rows?.length) return <p className="text-xs text-muted">{emptyText}</p>;
  return (
    <ol className="relative pl-4 border-l border-border space-y-4">
      {rows.map((row) => (
        <li key={row.id} className="relative">
          <span className="absolute -left-[21px] top-1 w-2.5 h-2.5 rounded-full bg-[var(--primary)] border-2 border-white shadow" />
          <div className="flex flex-wrap items-center gap-2">
            <span className={`inline-flex px-2 py-0.5 rounded-full border text-[11px] font-bold ${ASSIGNMENT_TYPE_STYLES[row.type] || ASSIGNMENT_TYPE_STYLES.manual}`}>
              {row.typeLabel || row.type}
            </span>
            <span className="text-[13px] text-text font-medium">{row.text}</span>
          </div>
          <p className="text-[11px] text-muted mt-1">
            {showTask && row.taskTitle ? `Task: ${row.taskTitle} · ` : ''}
            {row.poolName ? `Pool: ${row.poolName} · ` : ''}
            By {row.allocatedBy || 'System'} · {formatWhen(row.at)}
          </p>
          {row.reason && <p className="text-xs text-text-secondary mt-1">{row.reason}</p>}
        </li>
      ))}
    </ol>
  );
}
