import { useEffect, useState } from "react";
import { Search, X, ChevronDown, ChevronRight, Plus, Minus } from "lucide-react";
import { useMemo } from 'react';
import { useCrmStore, statusFacetsFrom, sourceFacetsFrom } from '../../../stores/crmStore';
import { getLeadOrigin, LEAD_ORIGIN_OPTIONS } from '../../../utils/leadOrigin';

const SYSTEM_DEFINED_FILTERS = [
  "Activities",
  "Campaigns",
  "Latest Email Status",
  "Locked",
  "Record Action",
  "Related Records",
  "Touched Records",
  "Untouched Records",
];

function toggleValue(list, value) {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

function CheckboxSection({ title, items, selected, onToggle, defaultOpen = true }) {
  const [open, setOpen] = useState(defaultOpen);
  const [filterText, setFilterText] = useState("");

  const activeCount = items.filter((item) => {
    const value = typeof item === "string" ? item : (item.value ?? item.label);
    return selected.includes(value);
  }).length;

  const filteredItems = useMemo(() => {
    if (!filterText.trim()) return items;
    const ft = filterText.toLowerCase();
    return items.filter((item) => {
      const label = typeof item === "string" ? item : item.label;
      return label.toLowerCase().includes(ft);
    });
  }, [items, filterText]);

  const allSelected = filteredItems.length > 0 && filteredItems.every((item) => {
    const value = typeof item === "string" ? item : (item.value ?? item.label);
    return selected.includes(value);
  });

  const someSelected = filteredItems.some((item) => {
    const value = typeof item === "string" ? item : (item.value ?? item.label);
    return selected.includes(value);
  });

  return (
    <section className="checkbox-section">
      <button type="button" className="checkbox-section-head" onClick={() => setOpen((value) => !value)}>
        <span className="checkbox-title-wrap">
          {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          <strong>{title}</strong>
          {activeCount > 0 && <span className="section-active-badge">{activeCount}</span>}
        </span>
      </button>

      {open && (
        <div className="checkbox-list">
          <div className="section-controls">
            <input
              type="text"
              placeholder="Search options..."
              className="section-search"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
            />
            <div className="section-quick-actions">
              {filteredItems.length > 0 && (
                <>
                  <button
                    type="button"
                    className="btn-quick"
                    onClick={() => {
                      if (allSelected) {
                        onToggle(filteredItems.reduce((acc, item) => {
                          const value = typeof item === "string" ? item : (item.value ?? item.label);
                          return acc.filter((v) => v !== value);
                        }, selected));
                      } else {
                        onToggle([...selected, ...filteredItems.map(item =>
                          typeof item === "string" ? item : (item.value ?? item.label)
                        )]);
                      }
                    }}
                    title={allSelected ? "Select none" : "Select all"}
                  >
                    {allSelected ? <Minus size={14} /> : <Plus size={14} />}
                  </button>
                </>
              )}
            </div>
          </div>

          {filteredItems.length === 0 && (
            <div className="no-matches">{filterText.trim() ? 'No matching options' : 'No options available'}</div>
          )}

          {filteredItems.map((item) => {
            const label = typeof item === "string" ? item : item.label;
            const value = typeof item === "string" ? item : (item.value ?? item.label);
            const count = typeof item === "string" ? null : item.count;
            const isSelected = selected.includes(value);

            return (
              <label key={value} className={`filter-check-row${isSelected ? " selected" : ""}`}>
                <input
                  type="checkbox"
                  checked={isSelected}
                  onChange={() => onToggle(toggleValue(selected, value))}
                />
                <span>{label}</span>
                {count !== null && <small>({count})</small>}
              </label>
            );
          })}
        </div>
      )}
    </section>
  );
}

function FilterChip({ label, value, section, onRemove }) {
  return (
    <span className="filter-chip" title={label}>
      {label}
      <button type="button" className="chip-remove" onClick={() => onRemove(section, value)} aria-label={`Remove ${label}`}>
        <X size={12} />
      </button>
    </span>
  );
}

export default function FilterPanel({
  statusFilters: selectedStatuses,
  sourceFilters: selectedSources,
  originFilters: selectedOrigins = [],
  systemDefinedFilters,
  searchFilter,
  onStatusChange,
  onSourceChange,
  onOriginChange,
  onSystemDefinedChange,
  onSearchChange,
  onApply,
  onClear,
  onClose,
}) {
  // Facets reflect what is actually in the pipeline, not a fixed list.
  const leads = useCrmStore((s) => s.leads);
  const sources = useCrmStore((s) => s.sources);
  const statusFacets = useMemo(() => statusFacetsFrom(leads), [leads]);
  const sourceFacets = useMemo(() => sourceFacetsFrom(leads, sources), [leads, sources]);
  const originFacets = useMemo(() => {
    const counts = { manual_form: 0, meta_ads: 0, other: 0 };
    (leads || []).forEach((lead) => {
      const origin = getLeadOrigin(lead);
      counts[origin.key] = (counts[origin.key] || 0) + 1;
    });
    return LEAD_ORIGIN_OPTIONS.map((opt) => ({
      label: opt.label,
      value: opt.value,
      count: counts[opt.value] || 0,
    }));
  }, [leads]);

  const totalActive =
    selectedStatuses.length +
    selectedSources.length +
    selectedOrigins.length +
    systemDefinedFilters.length;

  function handleClose() {
    if (typeof onClose === "function") {
      onClose();
    }
  }

  function removeChip(section, value) {
    if (section === "status") {
      onStatusChange(selectedStatuses.filter((v) => v !== value));
    } else if (section === "source") {
      onSourceChange(selectedSources.filter((v) => v !== value));
    } else if (section === "origin") {
      onOriginChange(selectedOrigins.filter((v) => v !== value));
    } else if (section === "system") {
      onSystemDefinedChange(systemDefinedFilters.filter((v) => v !== value));
    }
  }

  useEffect(() => {
    function handleEscape(event) {
      if (event.key === "Escape" && typeof onClose === "function") {
        onClose();
      }
    }

    document.addEventListener("keydown", handleEscape);

    return () => {
      document.removeEventListener("keydown", handleEscape);
    };
  }, [onClose]);

  return (
    <aside className="filter-card screenshot-filter-card">
      <div className="filter-header">
        <h3>Filter Leads by</h3>
        {totalActive > 0 && (
          <span className="filter-count-badge">{totalActive} active</span>
        )}
        <button type="button" className="filter-close" aria-label="Close filters" onClick={handleClose}>
          <X size={18} />
        </button>
      </div>

      {totalActive > 0 && (
        <div className="filter-chips-wrap">
          <span className="chips-label">Applied:</span>
          <div className="filter-chips">
            {selectedStatuses.map((v) => (
              <FilterChip key={`status-${v}`} label={v} value={v} section="status" onRemove={removeChip} />
            ))}
            {selectedSources.map((v) => (
              <FilterChip key={`source-${v}`} label={v} value={v} section="source" onRemove={removeChip} />
            ))}
            {selectedOrigins.map((v) => (
              <FilterChip key={`origin-${v}`} label={v} value={v} section="origin" onRemove={removeChip} />
            ))}
            {systemDefinedFilters.map((v) => (
              <FilterChip key={`system-${v}`} label={v} value={v} section="system" onRemove={removeChip} />
            ))}
          </div>
          <button type="button" className="btn-clear-chips" onClick={onClear}>
            Clear all
          </button>
        </div>
      )}

      <label className="filter-search screenshot-filter-search">
        <Search size={16} className="filter-search-ico" />
        <input
          type="text"
          placeholder="Search leads…"
          value={searchFilter}
          onChange={(event) => onSearchChange(event.target.value)}
        />
      </label>

      <CheckboxSection
        title="System Defined Filters"
        items={SYSTEM_DEFINED_FILTERS}
        selected={systemDefinedFilters}
        onToggle={onSystemDefinedChange}
      />

      <CheckboxSection
        title="Lead Status"
        items={statusFacets}
        selected={selectedStatuses}
        onToggle={onStatusChange}
      />

      <CheckboxSection
        title="Lead Origin"
        items={originFacets}
        selected={selectedOrigins}
        onToggle={onOriginChange}
      />

      <CheckboxSection
        title="Lead Source"
        items={sourceFacets}
        selected={selectedSources}
        onToggle={onSourceChange}
        defaultOpen={false}
      />

      <div className="filter-actions">
        <button type="button" className="btn-outline" onClick={onClear}>Clear</button>
        <button type="button" className="btn-primary" onClick={onApply}>Apply</button>
      </div>
    </aside>
  );
}
