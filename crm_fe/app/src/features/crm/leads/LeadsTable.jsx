import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Activity, ArrowDown, ArrowUp, ArrowUpDown, MoreVertical, NotebookPen, Pencil, Phone, Pin, RotateCcw, UserCheck, XCircle } from "lucide-react";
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

function getLeadStatusBadge(lead, stages = []) {
  const statusRaw = String(lead?.status || "").trim();
  const statusLower = statusRaw.toLowerCase();
  const matchedStage = stages.find(
    (st) =>
      (lead?.stageId !== undefined && lead?.stageId !== null && String(st.id) === String(lead.stageId)) ||
      (statusLower && String(st.name || "").trim().toLowerCase() === statusLower)
  );
  const dealStage = String(matchedStage?.dealStage || matchedStage?.deal_stage || "").trim().toLowerCase();

  const isConverted = Boolean(
    lead?.party ||
    lead?.convertedDealId ||
    lead?.isWon ||
    lead?.is_won ||
    statusLower === "converted" ||
    statusLower === "won" ||
    matchedStage?.isWon ||
    matchedStage?.is_won ||
    dealStage === "won"
  );
  if (isConverted) {
    return {
      label: "Converted",
      badgeClass: "bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30",
      dotClass: "bg-emerald-500 dark:bg-emerald-400",
      title: statusRaw && statusLower !== "converted" ? `Converted (${statusRaw})` : "Converted",
    };
  }

  const isLost = Boolean(
    lead?.isLost ||
    lead?.is_lost ||
    statusLower === "lost" ||
    matchedStage?.isLost ||
    matchedStage?.is_lost ||
    dealStage === "lost"
  );
  if (isLost) {
    return {
      label: "Lost",
      badgeClass: "bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30",
      dotClass: "bg-rose-500 dark:bg-rose-400",
      title: statusRaw && statusLower !== "lost" ? `Lost (${statusRaw})` : "Lost",
    };
  }

  const isDraft =
    dealStage === "draft" ||
    statusLower === "" ||
    statusLower === "draft" ||
    statusLower === "new lead" ||
    statusLower === "new";
  if (isDraft) {
    return {
      label: "Draft",
      badgeClass: "bg-slate-100 text-slate-700 border border-slate-200 dark:bg-slate-500/15 dark:text-slate-300 dark:border-slate-500/30",
      dotClass: "bg-slate-400 dark:bg-slate-300",
      title: statusRaw && statusLower !== "draft" ? `Draft (${statusRaw})` : "Draft",
    };
  }

  return {
    label: "In Progress",
    badgeClass: "bg-blue-50 text-blue-700 border border-blue-200 dark:bg-blue-500/15 dark:text-blue-300 dark:border-blue-500/30",
    dotClass: "bg-blue-500 dark:bg-blue-400",
    title: statusRaw && statusLower !== "in progress" ? `In Progress (${statusRaw})` : "In Progress",
  };
}

export default function LeadsTable({ rows = [], selected = [], pinnedLeadIds = [], stages = [], sortField = '', sortDirection = 'ascending', onSort, onToggleOne, onToggleAll, onTogglePin, onAddNote, onOpenLead, onEditLead, onConvertLead, onMarkLost, onReopenLead, onUpdateLead, canEditLead = true, canDeleteLead = true, variant = "list", emptyText = "No leads match the current filters.", footer = null }) {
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
              <th>{renderSortableHeader("Status", "status")}</th>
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
                  <td>
                    {(() => {
                      const statusBadge = getLeadStatusBadge(row, stages);
                      return (
                        <span
                          className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${statusBadge.badgeClass}`}
                          title={statusBadge.title}
                        >
                          <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${statusBadge.dotClass}`} />
                          {statusBadge.label}
                        </span>
                      );
                    })()}
                  </td>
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
                          {/* Hide Convert once converted or lost; hide Lost Deal once lost, converted, or won. */}
                          {(() => {
                            const statusLower = String(row.status || "").trim().toLowerCase();
                            const isAlreadyConverted = Boolean(row.party || statusLower === "converted");
                            const isConvertedOrWon = Boolean(
                              isAlreadyConverted ||
                              row.convertedDealId ||
                              row.isWon ||
                              statusLower === "won" ||
                              stages.some((st) => st.isWon && (String(st.id) === String(row.stageId) || String(st.name || "").trim().toLowerCase() === statusLower))
                            );
                            const isAlreadyLost = Boolean(
                              row.isLost ||
                              statusLower === "lost" ||
                              stages.some((st) => st.isLost && (String(st.id) === String(row.stageId) || String(st.name || "").trim().toLowerCase() === statusLower))
                            );
                            return (
                              <>
                                {Boolean(onConvertLead) && !isAlreadyConverted && !isAlreadyLost && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      onConvertLead?.(row);
                                    }}
                                  >
                                    <UserCheck size={16} />
                                    Convert to Customer
                                  </button>
                                )}
                                {Boolean(onReopenLead) && isAlreadyLost && !isConvertedOrWon && (
                                  <button
                                    type="button"
                                    title="Reopen lead (moves lead back to In Progress)"
                                    style={{ color: "#2563eb" }}
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      onReopenLead?.(row);
                                    }}
                                  >
                                    <RotateCcw size={16} />
                                    Reopen Lead
                                  </button>
                                )}
                                {Boolean(onMarkLost) && !isConvertedOrWon && !isAlreadyLost && (
                                  <button
                                    type="button"
                                    title="Mark deal as lost (moves lead to Lost)"
                                    style={{ color: "#dc2626" }}
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      onMarkLost?.(row);
                                    }}
                                  >
                                    <XCircle size={16} />
                                    Lost Deal
                                  </button>
                                )}
                              </>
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
                <td colSpan={13} className="empty-row py-12 px-4 text-center">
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
      {footer && (
        <div className="border-t border-border-subtle px-3">
          {footer}
        </div>
      )}
    </div>
  );
}
