import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Activity, ArrowDown, ArrowUp, ArrowUpDown, MoreVertical, NotebookPen, Pencil, Phone, Pin, UserCheck, XCircle } from "lucide-react";
import LeadAvatar from "./LeadAvatar";
import { getLeadOrigin } from "../../../utils/leadOrigin";
import "./LeadsTable.css";

function EditableCell({ row, field, className = "", onUpdate, renderValue, canEdit = true }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(row[field] ?? "");

  function startEditing() {
    if (!canEdit || !onUpdate) return;
    setValue(row[field] ?? "");
    setEditing(true);
  }

  function save() {
    const nextValue = value.trim();
    if (field === "name" && !nextValue) {
      setEditing(false);
      return;
    }
    if (nextValue !== String(row[field] ?? "")) {
      onUpdate?.(row.id, { [field]: nextValue });
    }
    setEditing(false);
  }

  function handleKeyDown(event) {
    if (event.key === "Enter") save();
    if (event.key === "Escape") setEditing(false);
  }

  if (editing) {
    return (
      <td className={className}>
        <input
          className="table-inline-input"
          value={value}
          autoFocus
          onChange={(event) => setValue(event.target.value)}
          onBlur={save}
          onKeyDown={handleKeyDown}
          aria-label={`Edit ${field}`}
        />
      </td>
    );
  }

  return (
    <td className={className} onDoubleClick={canEdit && onUpdate ? startEditing : undefined} title={canEdit && onUpdate ? "Double-click to edit" : undefined}>
      {renderValue ? renderValue(row) : row[field]}
    </td>
  );
}

export default function LeadsTable({ rows = [], selected = [], pinnedLeadIds = [], stages = [], sortField = '', sortDirection = 'ascending', onSort, onToggleOne, onToggleAll, onTogglePin, onAddNote, onOpenLead, onEditLead, onConvertLead, onMarkLost, onUpdateLead, canEditLead = true, canDeleteLead = true, variant = "list", emptyText = "No leads match the current filters." }) {
  const allChecked = rows.length > 0 && rows.every((row) => selected.includes(row.id));
  const [openMenuId, setOpenMenuId] = useState(null);
  // The menu is fixed to the viewport: inside the table's scroll box an
  // absolutely placed menu was clipped to the row's height and never showed.
  const [menuPos, setMenuPos] = useState(null);

  function toggleMenu(rowId, event) {
    if (openMenuId === rowId) {
      setOpenMenuId(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const menuHeight = 180;
    const openUp = rect.bottom + menuHeight + 8 > window.innerHeight;
    setMenuPos({
      right: Math.max(8, window.innerWidth - rect.right),
      ...(openUp ? { top: "auto", bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
    });
    setOpenMenuId(rowId);
  }

  // Close on an outside click, a scroll or a resize (the fixed spot goes stale).
  useEffect(() => {
    if (openMenuId === null) return undefined;
    const close = () => setOpenMenuId(null);
    const onPointerDown = (event) => {
      if (!event.target.closest?.(".activity-action-wrap") && !event.target.closest?.(".leads-row-action-menu")) close();
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [openMenuId]);

  function renderSortableHeader(label, field) {
    if (!onSort) return label;
    const isActive = sortField === field;
    const Icon = !isActive ? ArrowUpDown : sortDirection === 'descending' ? ArrowDown : ArrowUp;
    return (
      <button
        type="button"
        onClick={() => onSort(field)}
        className="inline-flex items-center gap-1 whitespace-nowrap cursor-pointer hover:text-primary font-inherit"
      >
        <span>{label}</span>
        <Icon size={12} className={isActive ? "text-primary" : "opacity-50"} />
      </button>
    );
  }

  return (
    <div className={`table-card screenshot-table-card${variant === "grid" ? " grid-table-card" : ""}`}>
      <div className="table-scroll">
        <table className="leads-table screenshot-table crm-leads-list">
          <thead>
            <tr>
              <th>{renderSortableHeader("Lead ID", "leadNumber")}</th>
              <th>{renderSortableHeader("Lead Name", "name")}</th>
              <th>{renderSortableHeader("Company", "company")}</th>
              <th>{renderSortableHeader("Email", "email")}</th>
              <th>{renderSortableHeader("Phone", "phone")}</th>
              <th>Lead Origin</th>
              <th>{renderSortableHeader("Lead Source", "source")}</th>
              <th>Title</th>
              <th>Industry</th>
              <th>{renderSortableHeader("Lead Owner", "owner")}</th>
              <th>{renderSortableHeader("Created On", "createdOn")}</th>
              <th className="col-more"><MoreVertical size={15} /></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              return (
                <tr key={row.id}>
                  <td className="nowrap">
                    {row.leadNumber ? (
                      <button
                        type="button"
                        className="font-semibold text-blue-600 hover:underline"
                        onClick={() => onOpenLead?.(row)}
                        title={`Open ${row.name}`}
                      >
                        {row.leadNumber}
                      </button>
                    ) : "—"}
                  </td>
                  <EditableCell
                    row={row}
                    field="name"
                    onUpdate={onUpdateLead}
                    renderValue={(lead) => (
                      <div className="lead-name-cell">
                        <button
                          type="button"
                          className="lead-link-btn"
                          onClick={() => onOpenLead?.(lead)}
                          aria-label={`Open details for ${lead.name}`}
                        >
                          <LeadAvatar
                            lead={lead}
                            className={variant === "grid" ? "grid-lead-avatar" : "screenshot-avatar"}
                          />
                          <strong title={lead.name}>{lead.name}</strong>
                        </button>
                        <button
                          type="button"
                          className={`pinned-indicator${pinnedLeadIds.includes(lead.id) ? " active" : ""}`}
                          title={pinnedLeadIds.includes(lead.id) ? "Unpin record" : "Pin record"}
                          aria-label={`${pinnedLeadIds.includes(lead.id) ? "Unpin" : "Pin"} ${lead.name}`}
                          aria-pressed={pinnedLeadIds.includes(lead.id)}
                          onClick={() => onTogglePin?.(lead)}
                        >
                          <Pin size={14} fill={pinnedLeadIds.includes(lead.id) ? "currentColor" : "none"} />
                        </button>
                      </div>
                    )}
                  />
                  <EditableCell row={row} field="company" className="muted" onUpdate={onUpdateLead} canEdit={canEditLead} />
                  <EditableCell row={row} field="email" className="mail-link" onUpdate={onUpdateLead} canEdit={canEditLead} />
                  <EditableCell
                    row={row}
                    field="phone"
                    onUpdate={onUpdateLead}
                    canEdit={canEditLead}
                    renderValue={(lead) => (
                      <span className="phone-cell">
                        <span>{lead.phone}</span>
                        <Phone size={15} strokeWidth={1.8} />
                      </span>
                    )}
                  />
                  <td>
                    {(() => {
                      const origin = getLeadOrigin(row);
                      return (
                        <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${origin.badgeClass}`}>
                          {origin.label}
                        </span>
                      );
                    })()}
                  </td>
                  <EditableCell row={row} field="source" className="muted" onUpdate={onUpdateLead} canEdit={canEditLead} />
                  <EditableCell row={row} field="jobTitle" className="muted" onUpdate={onUpdateLead} canEdit={canEditLead} />
                  <EditableCell row={row} field="industry" className="muted" onUpdate={onUpdateLead} canEdit={canEditLead} />
                  <EditableCell row={row} field="owner" className="muted" onUpdate={onUpdateLead} canEdit={canEditLead} />
                  <EditableCell row={row} field="createdOn" className="muted nowrap" onUpdate={onUpdateLead} canEdit={canEditLead} />
                  <td>
                    <div className="activity-action-wrap">
                      <button
                        type="button"
                        className="row-more"
                        aria-label={`More actions for ${row.name}`}
                        aria-expanded={openMenuId === row.id}
                        onClick={(event) => toggleMenu(row.id, event)}
                      >
                        <MoreVertical size={16} />
                      </button>
                      {openMenuId === row.id && createPortal(
                        <div className="activity-menu leads-row-action-menu" role="menu" style={{ position: "fixed", left: "auto", zIndex: 60, ...menuPos }}>
                          {Boolean(onEditLead) && (
                          <button
                            type="button"
                            onClick={() => {
                              setOpenMenuId(null);
                              onEditLead?.(row);
                            }}
                          >
                            <Pencil size={16} />
                            Edit Lead Information
                          </button>
                          )}
                          {/* A lead with a customer party is converted already. */}
                          {Boolean(onConvertLead) && (
                          <button
                            type="button"
                            disabled={Boolean(row.party)}
                            title={row.party ? "Already converted to a customer" : undefined}
                            style={row.party ? { opacity: 0.5, cursor: "not-allowed" } : undefined}
                            onClick={() => {
                              setOpenMenuId(null);
                              onConvertLead?.(row);
                            }}
                          >
                            <UserCheck size={16} />
                            {row.party ? "Converted to Customer" : "Convert to Customer"}
                          </button>
                          )}
                          {Boolean(onMarkLost) && (() => {
                            const isConvertedOrWon = Boolean(
                              row.party ||
                              row.convertedDealId ||
                              row.isWon ||
                              row.status === "Converted" ||
                              row.status === "Won" ||
                              stages.some((st) => st.isWon && (String(st.id) === String(row.stageId) || st.name === row.status))
                            );
                            const isAlreadyLost = Boolean(
                              row.isLost ||
                              row.status === "Lost" ||
                              stages.some((st) => st.isLost && (String(st.id) === String(row.stageId) || st.name === row.status))
                            );
                            const disabled = isConvertedOrWon || isAlreadyLost;
                            return (
                              <button
                                type="button"
                                disabled={disabled}
                                title={
                                  isAlreadyLost
                                    ? "Already marked as lost"
                                    : isConvertedOrWon
                                      ? "Converted or won leads cannot be marked as lost"
                                      : "Mark deal as lost (moves lead to Lost)"
                                }
                                style={disabled ? { opacity: 0.5, cursor: "not-allowed" } : { color: "#dc2626" }}
                                onClick={() => {
                                  setOpenMenuId(null);
                                  onMarkLost?.(row);
                                }}
                              >
                                <XCircle size={16} />
                                Lost Deal
                              </button>
                            );
                          })()}
                          {canEditLead && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenMenuId(null);
                                  onAddNote?.(row);
                                }}
                              >
                                <NotebookPen size={16} />
                                Add Note
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenMenuId(null);
                                  onOpenLead?.(row, 'Activity');
                                }}
                              >
                                <Activity size={16} />
                                Add Activity
                              </button>
                            </>
                          )}
                        </div>,
                        document.body
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={12} className="empty-row py-12 px-4 text-center">
                  {/* Pinned to the visible part of the scroll box, so on a phone
                      the message is not cut off by a table wider than the screen. */}
                  <div className="sticky left-4 flex flex-col items-center justify-center w-[min(calc(100vw-72px),100%)] lg:w-auto lg:mx-auto">
                    <p className="font-semibold text-text text-sm">{emptyText}</p>
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="table-scroll-hint">Scroll sideways to see every column.</p>
    </div>
  );
}
