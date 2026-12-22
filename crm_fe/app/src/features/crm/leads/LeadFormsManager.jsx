import Pagination from "../../../components/ui/Pagination";
import { formatDisplayDateTime } from "../../../utils/dateUtils";
import PageHeader from "../../../components/ui/PageHeader";
import { useMemo, useState, useEffect } from "react";
import {
  CalendarDays,
  ChevronDown,
  FileText,
  Globe,
  LayoutGrid,
  Pencil,
  Plus,
  Rows3,
  Trash2,
} from "lucide-react";
import InfoBanner from "../common/InfoBanner";
import FormActiveToggle, { FormStatusBadge } from "./FormActiveToggle";

function parseDateValue(dateString) {
  if (!dateString || typeof dateString !== "string") return 0;
  const [day, month, year] = dateString.split("/").map(Number);
  if (!day || !month || !year) return 0;
  return new Date(year, month - 1, day).getTime();
}

/** Fields the form actually shows: hidden fields are not counted. */
function getFieldCount(form) {
  if (Array.isArray(form.sections)) {
    return form.sections.reduce(
      (total, section) => total + (section.fields || []).filter((field) => field && !field.hidden).length,
      0,
    );
  }
  return typeof form.fieldsCount === "number" ? form.fieldsCount : 0;
}

/** At a time only one form is active. */
const isActive = (form) => form.isActive === true;

export default function LeadFormsManager({
  forms = [],
  metaForms = [],
  metaStatus,
  activeTab = "manual",
  onTabChange,
  onCreateForm,
  onEditForm,
  onDeleteForm,
  onToggleActive,
  onOpenGuide,
  onViewMetaLeads,
}) {
  const [internalTab, setInternalTab] = useState(activeTab);
  const formTab = onTabChange ? activeTab : internalTab;
  const setFormTab = (next) => {
    setInternalTab(next);
    if (onTabChange) onTabChange(next);
  };
  const [statusFilter, setStatusFilter] = useState("All Status");
  const [sortOrder, setSortOrder] = useState("Newest First");
  const [viewMode, setViewMode] = useState("grid");

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const activeList = formTab === "meta" ? metaForms : forms;

  useEffect(() => {
    setPage(1);
  }, [statusFilter, sortOrder, pageSize, formTab]);

  const filteredForms = useMemo(() => {
    const nextForms = activeList.filter((form) => {
      const matchesStatus =
        statusFilter === "All Status" ||
        (statusFilter === "Active" && isActive(form)) ||
        (statusFilter === "Inactive" && !isActive(form));

      return matchesStatus;
    });

    nextForms.sort((a, b) => {
      const aDate = parseDateValue(a.createdOn);
      const bDate = parseDateValue(b.createdOn);
      return sortOrder === "Oldest First" ? aDate - bDate : bDate - aDate;
    });

    return nextForms;
  }, [activeList, sortOrder, statusFilter]);

  const pagedForms = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredForms.slice(start, start + pageSize);
  }, [filteredForms, page, pageSize]);

  return (
    <section className="w-full">
      <PageHeader
        title="Manage Lead Create Forms"
        breadcrumb={[{ label: 'CRM', path: '/crm/leads' }, { label: 'Lead Create Form' }]}
        actions={(
          <>
            {onOpenGuide && (
              <button
                type="button"
                onClick={onOpenGuide}
                aria-haspopup="dialog"
                className="btn-outline h-9 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
              >
                <span aria-hidden="true" className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-primary text-[11px] font-bold text-white">?</span>
                <span>How to create a form?</span>
              </button>
            )}

            <button
              type="button"
              className="btn-primary h-9 px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs cursor-pointer"
              onClick={() => onCreateForm(formTab)}
              aria-label={formTab === "meta" ? "Create new online Meta lead form" : "Create new lead form"}
            >
              <Plus size={15} />
              <span>Create Form</span>
            </button>
          </>
        )}
      />

      <div className="mt-3 inline-flex rounded-xl border border-border bg-soft p-1 gap-1">
        <button
          type="button"
          onClick={() => setFormTab("manual")}
          aria-pressed={formTab === "manual"}
          className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold transition cursor-pointer ${
            formTab === "manual" ? "bg-[var(--primary)] text-white shadow-xs" : "text-text-secondary hover:text-text hover:bg-card"
          }`}
        >
          <FileText size={14} />
          <span>Manual Lead Form</span>
        </button>
        <button
          type="button"
          onClick={() => setFormTab("meta")}
          aria-pressed={formTab === "meta"}
          className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold transition cursor-pointer ${
            formTab === "meta" ? "bg-[var(--primary)] text-white shadow-xs" : "text-text-secondary hover:text-text hover:bg-card"
          }`}
        >
          <Globe size={14} />
          <span>Online Lead Form (Meta Ads)</span>
        </button>
      </div>

      {formTab === "meta" && (
        <div className="mt-4 rounded-xl border border-border bg-card p-4 sm:p-5 shadow-xs space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-border-subtle pb-4">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Online Lead Form — Meta Ads Integration</h2>
              <p className="mt-1 text-xs text-slate-500">
                Build custom online lead forms mapped to Meta Ads fields below, and monitor your connected Meta integration status.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span
                className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold ${
                  metaStatus?.data?.connected
                    ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                    : "bg-slate-100 text-slate-600 border border-slate-200"
                }`}
              >
                {metaStatus?.loading ? "Checking..." : metaStatus?.data?.connected ? "Connected" : "Not Connected"}
              </span>
              {onViewMetaLeads && (
                <button
                  type="button"
                  onClick={onViewMetaLeads}
                  className="btn-primary h-9 px-3.5 rounded-xl text-xs font-semibold cursor-pointer"
                >
                  View Meta Ads Leads
                </button>
              )}
            </div>
          </div>

          {metaStatus?.loading ? (
            <div className="py-8 text-center text-xs text-slate-500">Loading Meta Ads integration status...</div>
          ) : metaStatus?.error ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">{metaStatus.error}</div>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                  <div className="text-[11px] font-medium text-slate-500">Meta Ads Leads</div>
                  <div className="mt-1 text-lg font-bold text-slate-900">{metaStatus?.data?.leads_count ?? 0}</div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                  <div className="text-[11px] font-medium text-slate-500">Processed Webhooks</div>
                  <div className="mt-1 text-lg font-bold text-emerald-700">{metaStatus?.data?.event_counts?.processed ?? 0}</div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                  <div className="text-[11px] font-medium text-slate-500">Pending</div>
                  <div className="mt-1 text-lg font-bold text-amber-700">{metaStatus?.data?.event_counts?.pending ?? 0}</div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                  <div className="text-[11px] font-medium text-slate-500">Failed</div>
                  <div className="mt-1 text-lg font-bold text-rose-700">{metaStatus?.data?.event_counts?.failed ?? 0}</div>
                </div>
              </div>

              {(metaStatus?.data?.integrations || []).length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
                  No Meta Ads page/account integration is currently configured for this workspace.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {(metaStatus.data.integrations || []).map((item) => {
                    const mappingEntries = Object.entries(item.field_mapping || {});
                    return (
                      <div key={item.id} className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <div className="text-sm font-bold text-slate-900">{item.name}</div>
                            <div className="text-[11px] text-slate-500">Page / Account ID: {item.external_account_id}</div>
                          </div>
                          <span
                            className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                              item.is_active ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"
                            }`}
                          >
                            {item.is_active ? "Active" : "Inactive"}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Last synced: {item.last_synced_at ? formatDisplayDateTime(item.last_synced_at) : "—"}
                        </div>
                        <div className="pt-1 border-t border-slate-100">
                          <div className="text-[11px] font-semibold text-slate-700 mb-1">
                            Mapped Fields ({mappingEntries.length})
                          </div>
                          {mappingEntries.length === 0 ? (
                            <span className="text-[11px] text-slate-400">Using default Meta lead field mapping</span>
                          ) : (
                            <div className="flex flex-wrap gap-1.5">
                              {mappingEntries.map(([src, dest]) => (
                                <span key={src} className="inline-flex items-center rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700">
                                  {src} → {dest}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {formTab === "manual" && (
        <div className="mt-3">
          <InfoBanner
            storageKey="infoBannerLeadCreateFormV1"
            title="Why use Lead Create Forms?"
            text="These define which fields appear while creating a lead. You design the form once, then every new lead follows the same structure."
          />
        </div>
      )}

      <div className="mt-4 rounded-xl border border-border bg-card p-3 sm:p-4 shadow-xs">
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center rounded-xl bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700">
              {filteredForms.length} {filteredForms.length === 1 ? "Form" : "Forms"}
            </div>

            <div className="relative shrink-0">
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="h-9 min-w-[140px] appearance-none rounded-xl border border-slate-200 bg-white px-3 pr-8 text-xs font-medium text-slate-700 outline-none transition focus:border-primary cursor-pointer"
              >
                <option>All Status</option>
                <option>Active</option>
                <option>Inactive</option>
              </select>
              <ChevronDown size={14} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
            </div>

            <div className="relative shrink-0">
              <select
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value)}
                className="h-9 min-w-[150px] appearance-none rounded-xl border border-slate-200 bg-white px-3 pr-8 text-xs font-medium text-slate-700 outline-none transition focus:border-primary cursor-pointer"
              >
                <option>Newest First</option>
                <option>Oldest First</option>
              </select>
              <ChevronDown size={14} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
            </div>

            <div className="inline-flex shrink-0 rounded-xl border border-border bg-soft p-1 gap-1">
              <button
                type="button"
                onClick={() => setViewMode("grid")}
                aria-pressed={viewMode === "grid"}
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition cursor-pointer ${
                  viewMode === "grid" ? "bg-[var(--primary)] text-white shadow-xs" : "text-text-secondary hover:text-text hover:bg-card"
                }`}
              >
                <Rows3 size={14} />
                <span>Grid View</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode("tile")}
                aria-pressed={viewMode === "tile"}
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition cursor-pointer ${
                  viewMode === "tile" ? "bg-[var(--primary)] text-white shadow-xs" : "text-text-secondary hover:text-text hover:bg-card"
                }`}
              >
                <LayoutGrid size={14} />
                <span>Tile View</span>
              </button>
            </div>
          </div>
        </div>

        <div className="mt-3 rounded-lg border border-border-subtle bg-card-alt px-3 py-2 text-xs text-muted">
          {formTab === "meta"
            ? "Create an online Meta Ads form using the top-right button, then open it in the builder to add custom fields and map Meta Ads fields."
            : "Create a form using the top-right button, then open it in the builder to add sections and fields."}
        </div>

        {viewMode === "grid" ? (
          <div className="mt-3 overflow-hidden rounded-xl border border-border bg-card">
            <div className="overflow-x-auto">
              <table className="min-w-full">
                <thead className="bg-table-head border-b border-border">
                  <tr className="text-left text-[11px] font-semibold uppercase tracking-wider text-text-secondary">
                    <th className="px-4 py-2.5 whitespace-nowrap">#</th>
                    <th className="px-4 py-2.5 whitespace-nowrap">Form Name</th>
                    <th className="px-4 py-2.5 whitespace-nowrap">Description</th>
                    <th className="px-4 py-2.5 whitespace-nowrap">Fields</th>
                    <th className="px-4 py-2.5 whitespace-nowrap">Created On</th>
                    <th className="px-4 py-2.5 whitespace-nowrap">Status</th>
                    <th className="px-4 py-2.5 text-right whitespace-nowrap">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {pagedForms.map((form, index) => (
                    <tr key={form.id} className="text-sm text-slate-700 transition hover:bg-slate-50/60">
                      <td className="px-4 py-3 font-medium text-slate-500 whitespace-nowrap">{(page - 1) * pageSize + index + 1}</td>
                      <td className="px-4 py-3 min-w-[210px]">
                        <div className="flex items-center gap-3">
                          <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-blue-50 text-blue-600 shrink-0">
                            <FileText size={16} />
                          </span>
                          <span className="font-bold text-slate-900 whitespace-nowrap">{form.name}</span>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-500 whitespace-nowrap">
                        {form.description || "No description provided"}
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <span className="inline-flex rounded-full bg-blue-50 px-3 py-1 text-[11px] font-semibold text-blue-700">
                          {getFieldCount(form)} Fields
                        </span>
                      </td>
                      <td className="px-4 py-3 text-slate-700 whitespace-nowrap">{form.createdOn}</td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <span className="inline-flex items-center gap-2">
                          {onToggleActive && (
                            <FormActiveToggle active={isActive(form)} onToggle={() => onToggleActive(form.id, formTab)} label={`${isActive(form) ? "Deactivate" : "Activate"} ${form.name}`} />
                          )}
                          <FormStatusBadge active={isActive(form)} />
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-2 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => onEditForm(form.id, formTab)}
                            className="btn-outline h-8 px-3 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Pencil size={13} />
                            <span>Edit</span>
                          </button>
                          {onDeleteForm && (
                            <button
                              type="button"
                              onClick={() => onDeleteForm(form.id, formTab)}
                              className="h-8 w-8 inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                              aria-label={`Delete ${form.name}`}
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {filteredForms.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-6 py-12 text-left sm:text-center text-sm text-muted">
                        No forms found.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {pagedForms.map((form) => (
              <article
                key={form.id}
                className="rounded-xl border border-border bg-card p-4 shadow-xs transition hover:border-primary/30"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-3">
                      <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
                        <FileText size={16} />
                      </span>
                      <div className="min-w-0">
                        <h2 className="truncate text-sm font-bold text-slate-900">{form.name}</h2>
                        <p className="mt-0.5 line-clamp-2 text-[11px] text-slate-500">
                          {form.description || "No description provided"}
                        </p>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="mt-4 grid grid-cols-2 gap-2.5 rounded-[14px] bg-slate-50 p-3">
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">Fields</div>
                    <div className="mt-0.5 text-sm font-bold text-slate-900">{getFieldCount(form)}</div>
                  </div>
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">Status</div>
                    <div className="mt-0.5 inline-flex items-center gap-2">
                      {onToggleActive && (
                        <FormActiveToggle active={isActive(form)} onToggle={() => onToggleActive(form.id, formTab)} label={`${isActive(form) ? "Deactivate" : "Activate"} ${form.name}`} />
                      )}
                      <FormStatusBadge active={isActive(form)} />
                    </div>
                  </div>
                  <div className="col-span-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">Created On</div>
                    <div className="mt-0.5 inline-flex items-center gap-1.5 text-xs font-medium text-slate-700">
                      <CalendarDays size={13} />
                      <span>{form.createdOn}</span>
                    </div>
                  </div>
                </div>

                <div className="mt-4 flex items-center justify-between gap-2.5">
                  <button
                    type="button"
                    className="btn-primary h-8 px-3 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    onClick={() => onEditForm(form.id, formTab)}
                  >
                    <Pencil size={13} />
                    <span>Edit</span>
                  </button>
                  {onDeleteForm && (
                    <button
                      type="button"
                      className="h-8 w-8 inline-flex items-center justify-center rounded-xl border border-rose-200 bg-rose-50 text-rose-600 transition hover:bg-rose-100 cursor-pointer"
                      onClick={() => onDeleteForm(form.id, formTab)}
                      aria-label={`Delete ${form.name}`}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}

        <div className="mt-3 border-t border-border-subtle pt-2">
          <Pagination
            total={filteredForms.length}
            page={page}
            pageSize={pageSize}
            pageSizeOptions={[10, 20, 50, 100]}
            onPageSizeChange={(sz) => { setPageSize(sz); setPage(1); }}
            onChange={setPage}
          />
        </div>
      </div>
    </section>
  );
}
