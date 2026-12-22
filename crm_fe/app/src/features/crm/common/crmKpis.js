import { isTaskOpen, isTaskOverdue } from './crmTaskStatus';
import { getCurrentISODate } from '../../../utils/dateUtils';

/**
 * The CRM headline KPIs — one definition shared by the CRM Dashboard, CRM
 * Reports and the Leads page so the same tile can never show two numbers
 * (BUG-030).
 *
 * - Active leads: not closed -- neither Won nor Lost (the stage's is_won /
 *   is_lost flags, else its name).
 * - New leads: leads sitting in the "New" / "New Lead" stage.
 * - Pending tasks: open tasks (not Completed / Cancelled); overdue = open and
 *   past due (see crmTaskStatus).
 * - Deals in pipeline: deals not Won / Lost / Declined, with their value.
 * - Total revenue expected: the open pipeline — open deal values plus the
 *   amounts on leads still open (not won/converted, not lost).
 */

const CLOSED_DEAL = /^(won|lost|declined)$/i;

export const leadStage = (l) => String(l?.status || l?.stage || l?.stageName || '');
export const isLeadLost = (l) => /lost/i.test(leadStage(l)) || Boolean(l?.isLost || l?.is_lost);
export const isLeadWon = (l) =>
  /won|convert/i.test(leadStage(l)) || Boolean(l?.isWon || l?.is_won || l?.party || l?.converted_deal || l?.convertedDealId);
/** Closed-won by stage alone (a lead merely linked to a customer is still open). */
export const isLeadStageWon = (l) => /^won$|converted/i.test(leadStage(l).trim()) || Boolean(l?.isWon || l?.is_won);
export const isLeadNew = (l) => /^new(\s+(lead|stage))?$/i.test(leadStage(l).trim());
export const dealValue = (d) => Number(d?.value) || Number(d?.price) || 0;
export const isDealOpen = (d) => !CLOSED_DEAL.test(String(d?.stage || '').trim());

export function computeCrmKpis({ leads = [], tasks = [], deals = [] } = {}, todayISO = getCurrentISODate()) {
  const openDeals = deals.filter(isDealOpen);
  const pipelineValue = openDeals.reduce((sum, d) => sum + dealValue(d), 0);
  // Avoid double-counting leads that already have a linked deal in the pipeline.
  const dealLeadIds = new Set(
    deals.map((d) => String(d?.leadId ?? d?.lead ?? '')).filter(Boolean)
  );
  const openLeads = leads.filter(
    (l) => !isLeadLost(l) && !isLeadWon(l) && !dealLeadIds.has(String(l?.id ?? ''))
  );
  const openLeadValue = openLeads.reduce((sum, l) => sum + (Number(l.amount) || 0), 0);
  const openTasks = tasks.filter(isTaskOpen);
  return {
    totalLeads: leads.length,
    activeLeads: leads.filter((l) => !isLeadLost(l) && !isLeadStageWon(l)).length,
    newLeads: leads.filter(isLeadNew).length,
    pendingTasks: openTasks.length,
    overdueTasks: tasks.filter((t) => isTaskOverdue(t, todayISO)).length,
    pipelineDeals: openDeals.length,
    pipelineValue,
    openLeadValue,
    revenueExpected: pipelineValue + openLeadValue,
  };
}
