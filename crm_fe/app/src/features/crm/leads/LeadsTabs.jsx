import {
  ChevronDown,
  ChevronsUpDown,
  Filter,
  Printer,
  List,
  LayoutGrid,
} from "lucide-react";
import { useMemo } from 'react';
import { useCrmStore, leadTabsFrom } from '../../../stores/crmStore';
import SortPopover from "./SortPopover";
import RecordActionPanel from "./RecordActionPanel";

function ViewButton({ label, active, onClick, children }) {
  return (
    <button
      type="button"
      className={`toolbar-icon tooltip-anchor${active ? " active" : ""}`}
      aria-label={label}
      onClick={onClick}
    >
      {children}
      <span className="toolbar-tooltip">{label}</span>
    </button>
  );
}

export default function LeadsTabs({
  activeTab,
  onChange,
  isFilterOpen,
  onToggleFilter,
  activeFilterCount = 0,
  isSortOpen,
  sortDraft,
  sortApplied,
  sortOptions,
  onToggleSort,
  onSortDraftChange,
  onApplySort,
  onCancelSort,
  onClearSort,
  leadView,
  onLeadViewChange,
  onOpenGuide,
  recordActionLead,
  recordActionLeads = [],
  onCloseRecordAction,
  onDeleteRecord,
  onPrint,
  onBulkAssign,
}) {
  // One tab per configured stage, counted from the leads the server returned.
  const leads = useCrmStore((s) => s.leads);
  const stages = useCrmStore((s) => s.stages);
  const tabs = useMemo(() => leadTabsFrom(leads, stages), [leads, stages]);
  const hasRecordAction = Boolean(recordActionLead) || recordActionLeads.length > 0;
  return (
    <div className="leads-toolbar-wrap">
      <div className="tabs-bar">
        <div className="tabs-list flex-wrap lg:flex-nowrap">
          <div className="relative">
            <select
              aria-label="Filter leads by status"
              value={activeTab}
              onChange={(event) => onChange(event.target.value)}
              className="tab-dropdown active"
              style={{ appearance: 'none', paddingRight: 32, cursor: 'pointer' }}
            >
              {tabs.map((tab) => (
                <option key={tab.key} value={tab.key}>{tab.label}</option>
              ))}
            </select>
            <ChevronDown size={16} aria-hidden="true" className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
          </div>
          <button
            type="button"
            onClick={onOpenGuide}
            className="btn-outline h-9 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
            aria-label="How to create a lead"
          >
            <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-primary text-[11px] font-bold text-white">?</span>
            <span>How to create a lead?</span>
          </button>
        </div>
      </div>
      <div className={`list-toolbar${hasRecordAction ? " list-toolbar-actions" : ""}`}>
        <div className="list-toolbar-left">
          <button
            type="button"
            className={`toolbar-pill${isFilterOpen || activeFilterCount > 0 ? " active" : ""}`}
            onClick={onToggleFilter}
          >
            <Filter size={18} />
            Filter
            {activeFilterCount > 0 && (
              <span className="filter-badge">{activeFilterCount}</span>
            )}
          </button>
          <SortPopover
            isOpen={isSortOpen}
            sortDraft={sortDraft}
            sortApplied={sortApplied}
            options={sortOptions}
            onToggle={onToggleSort}
            onDraftChange={onSortDraftChange}
            onApply={onApplySort}
            onCancel={onCancelSort}
            onClear={onClearSort}
          />
          <button type="button" className="toolbar-icon" aria-label="Sort settings" onClick={onToggleSort}>
            <ChevronsUpDown size={16} />
          </button>
          {Boolean(onPrint) && (
          <ViewButton label="Print Leads" onClick={onPrint}>
            <Printer size={18} />
          </ViewButton>
          )}
          <ViewButton label="List View" active={leadView === "list"} onClick={() => onLeadViewChange("list")}>
            <List size={18} />
          </ViewButton>
          <ViewButton label="Tile View" active={leadView === "tile"} onClick={() => onLeadViewChange("tile")}>
            <LayoutGrid size={18} />
          </ViewButton>
        </div>
        {/* Replaced: the selection actions sat inline after the view icons; they
            now sit on the right, above the table, while any lead is selected. */}
        {hasRecordAction && (
          <div className="list-toolbar-right">
            <RecordActionPanel
              lead={recordActionLead}
              leads={recordActionLeads}
              onClose={onCloseRecordAction}
              onDelete={onDeleteRecord}
              onBulkAssign={onBulkAssign}
            />
          </div>
        )}
      </div>
    </div>
  );
}
