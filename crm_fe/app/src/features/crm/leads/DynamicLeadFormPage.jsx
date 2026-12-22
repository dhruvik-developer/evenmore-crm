import { useState, useMemo } from "react";
import {
  ArrowLeft,
  CalendarDays,
  ChevronDown,
  FileText,
  Globe,
  ImagePlus,
  Mail,
  Phone,
  Plus,
  Save,
  Type,
  UserRound,
} from "lucide-react";
import { useNavigate, useLocation } from "react-router-dom";
import { defaultLeadFormSections, visibleLeadFormSections } from "../../../data/crm/leadFormSchema";
import { useCrmStore } from "../../../stores/crmStore";
import { activeLeadForm, withFieldLabelsSnapshot } from "../../../services/leadFormFields";
import { validateEmail, validatePhone } from "../../../utils/validators";
import { describeError } from "../../../services/crmSync";

function resolveFieldDraftValue(field, draftData) {
  if (!draftData || typeof draftData !== 'object') return null;
  const fid = String(field.id || '').toLowerCase().trim();
  const flabel = String(field.label || '').toLowerCase().trim();

  if (draftData.customValues && draftData.customValues[field.id] !== undefined) {
    const cv = draftData.customValues[field.id];
    if (cv !== null && cv !== undefined && cv !== '') return String(cv);
  }

  if (fid === 'lead-name' || flabel === 'lead name') return draftData.leadName;
  if (fid === 'company' || flabel === 'company') return draftData.company;
  if (fid === 'email' || flabel === 'email') return draftData.email;
  if (fid === 'phone' || flabel === 'phone') return draftData.phone;
  if (fid === 'lead-source' || flabel === 'lead source') return draftData.source || draftData.sourceId;
  if (fid === 'title' || flabel === 'title') return draftData.titleValue || draftData.title;
  if (fid === 'industry' || flabel === 'industry') return draftData.industry;
  if (fid === 'lead-owner' || flabel === 'lead owner') return draftData.owner || draftData.ownerId;
  if (fid === 'created-on' || flabel === 'created on') return draftData.createdOn;
  if (fid === 'lead-photo' || flabel === 'lead photo' || field.type === 'Lead Image') return draftData.photoPreview;
  if (fid.includes('product') || flabel.includes('product')) {
    if (Array.isArray(draftData.products) && draftData.products.length > 0) return draftData.products.join(', ');
    return draftData.products;
  }
  if (fid.includes('user') || flabel.includes('user')) {
    if (Array.isArray(draftData.leadUsers) && draftData.leadUsers.length > 0) return draftData.leadUsers.join(', ');
    return draftData.leadUsers;
  }
  if (fid.includes('task-date') || flabel.includes('task date')) return draftData.taskDate;
  if (fid.includes('task-time') || flabel.includes('task time')) return draftData.taskTime;

  return null;
}

function getFieldIcon(field) {
  if (field.type === "Email") return Mail;
  if (field.type === "Phone") return Phone;
  if (field.type === "Date") return CalendarDays;
  if (field.type === "Dropdown") return ChevronDown;
  if (field.type === "User") return UserRound;
  if (field.type === "Lookup") return Globe;
  return Type;
}

function renderInput(field, draftData, lookups = {}) {
  const draftVal = resolveFieldDraftValue(field, draftData);
  const hasDraftVal = draftVal !== null && draftVal !== undefined && String(draftVal).trim() !== '';

  if (field.type === "Lead Image") {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-3.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-800">{field.label}</span>
          <span className="text-[11px] font-medium text-slate-400">Optional</span>
        </div>
        {hasDraftVal ? (
          <div className="w-16 h-16 rounded-xl border border-slate-200 overflow-hidden mt-2.5 shadow-2xs">
            <img src={draftVal} alt="Lead preview" className="w-full h-full object-cover" />
          </div>
        ) : (
          <div className="w-14 h-14 rounded-xl bg-slate-100/80 border border-slate-200/80 flex items-center justify-center text-slate-400 mt-2.5">
            <ImagePlus size={24} strokeWidth={1.5} />
          </div>
        )}
      </div>
    );
  }

  if (field.type === "Multi Line") {
    return (
      <textarea
        rows={3}
        defaultValue={hasDraftVal ? draftVal : ""}
        placeholder={field.placeholder}
        data-dynamic-field={field.id}
        className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2 text-xs text-slate-700 placeholder:text-slate-400 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 resize-none"
      />
    );
  }

  if (field.type === "Dropdown") {
    return (
      <div className="relative flex items-center">
        <select
          aria-label={field.label}
          defaultValue={hasDraftVal ? draftVal : ""}
          data-dynamic-field={field.id}
          className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2 text-xs text-slate-700 placeholder:text-slate-400 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 appearance-none pr-8 cursor-pointer"
        >
          {hasDraftVal && <option value={draftVal}>{draftVal}</option>}
          <option value="" disabled>
            {field.placeholder}
          </option>
          {/* The field's own options; Lead Source lists the workspace's sources. */}
          {(Array.isArray(field.options) && field.options.length > 0
            ? field.options
            : field.id === 'lead-source' ? (lookups.sources || []) : []
          ).filter((opt) => opt && opt !== draftVal).map((opt) => (
            <option key={opt} value={opt}>{opt}</option>
          ))}
        </select>
        <ChevronDown size={15} className="absolute right-3 text-slate-400 pointer-events-none" />
      </div>
    );
  }

  if (field.type === "Checkbox") {
    return (
      <label className="flex items-center gap-2 py-1 cursor-pointer">
        <input type="checkbox" defaultChecked={Boolean(hasDraftVal && draftVal !== 'false')} className="w-4 h-4 text-blue-600 rounded border-slate-300" />
        <span className="text-xs font-medium text-slate-700">{field.placeholder || field.label}</span>
      </label>
    );
  }

  if (field.type === "Date") {
    return (
      <div className="relative flex items-center">
        <input
          type="text"
          defaultValue={hasDraftVal ? draftVal : ""}
          placeholder={field.placeholder || "Select date"}
          data-dynamic-field={field.id}
        className="w-full bg-white border border-slate-200 rounded-lg pl-3 pr-8 py-2 text-xs text-slate-700 placeholder:text-slate-400 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
        />
        <CalendarDays size={15} className="absolute right-3 text-slate-400 pointer-events-none" />
      </div>
    );
  }

  const Icon = getFieldIcon(field);
  const inputType =
    field.type === "Email"
      ? "email"
      : field.type === "Phone"
      ? "tel"
      : field.type === "Number" || field.type === "Currency"
      ? "number"
      : "text";

  return (
    <div className="relative flex items-center">
      <input
        type={inputType}
        defaultValue={hasDraftVal ? draftVal : ""}
        placeholder={field.placeholder}
        data-dynamic-field={field.id}
        className="w-full bg-white border border-slate-200 rounded-lg pl-3 pr-8 py-2 text-xs text-slate-700 placeholder:text-slate-400 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
      />
      <Icon size={15} className="absolute right-3 text-slate-400 pointer-events-none" />
    </div>
  );
}

export default function DynamicLeadFormPage({
  sections = defaultLeadFormSections,
  onBackToLeads,
  onEditLayout,
}) {
  const navigate = useNavigate();
  const location = useLocation();

  const draftData = useMemo(() => {
    if (location.state?.draftData) return location.state.draftData;
    try {
      const saved = sessionStorage.getItem('crm_lead_create_draft');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  }, [location.state]);

  const handleBack = onBackToLeads || (() => {
    if (draftData) {
      navigate("/crm/leads?openCreate=true");
    } else {
      navigate("/crm/leads");
    }
  });
  const handleEdit = onEditLayout || (() => {
    const active = activeLeadForm();
    const targetFormId = active?.id;
    navigate("/crm/leads/form-builder" + (targetFormId ? `?formId=${targetFormId}` : ''), { state: { draftData, returnTo: "/crm/leads/create-form" } });
  });

  // The published lead form, from `/crm/forms/` — the same one the builder saves.
  const storeForms = useCrmStore((s) => s.forms);
  const storeSources = useCrmStore((s) => s.sources);
  const sourceNames = useMemo(
    () => (storeSources || []).filter((src) => src && src.isActive !== false).map((src) => src.name).filter(Boolean),
    [storeSources],
  );
  const hasCustomSections = Array.isArray(sections) && sections.length > 0 && sections !== defaultLeadFormSections;
  const activeForm = useMemo(() => activeLeadForm(), [storeForms]);
  const hasActiveForm = true;
  const safeSections = useMemo(() => {
    if (hasCustomSections) {
      return sections;
    }

    // The same form the Create Lead modal uses (resolves pre-save ids too),
    // falling back to the default layout when no form is active.
    return visibleLeadFormSections(activeForm?.sections);
  }, [hasCustomSections, sections, activeForm]);

  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const handleSaveLead = async () => {
    // Collect values from the dynamic form inputs
    const inputs = document.querySelectorAll('[data-dynamic-field]');
    const values = {};
    inputs.forEach((el) => {
      const key = el.getAttribute('data-dynamic-field');
      const val = el.type === 'checkbox' ? el.checked : el.value;
      if (key) values[key] = val;
    });

    const leadName = values['lead-name'] || values['leadName'] || draftData?.leadName || '';
    const company = values['company'] || draftData?.company || '';
    const email = values['email'] || draftData?.email || '';
    const phone = values['phone'] || draftData?.phone || '';
    const source = values['lead-source'] || values['source'] || draftData?.source || 'Website';
    const industry = values['industry'] || draftData?.industry || '';
    const ownerName = values['lead-owner'] || draftData?.owner || '';
    // The API links source and owner by id (the inputs carry names).
    const byName = (rows, name) => (rows || []).find((r) => String(r?.name || '').trim().toLowerCase() === String(name || '').trim().toLowerCase());
    const sourceId = byName(useCrmStore.getState().sources, source)?.id;
    const ownerId = byName(useCrmStore.getState().teamMembers, ownerName)?.id;

    if (!leadName.trim() && !company.trim()) {
      setErrorMsg('Please enter a Lead Name or Company.');
      return;
    }
    if (email.trim() && !validateEmail(email.trim())) {
      setErrorMsg('Please enter a valid email address (e.g. name@example.com).');
      return;
    }
    if (phone.trim()) {
      const pCheck = validatePhone(phone.trim());
      if (!pCheck.valid) {
        setErrorMsg(pCheck.error || 'Please enter a valid phone number (10 to 15 digits).');
        return;
      }
    }
    const allFields = safeSections.flatMap((s) => s.fields || []);
    const ownerField = allFields.find((f) => f.id === 'lead-owner' || f.id === 'owner');
    if (ownerField?.required && !ownerName.trim()) {
      setErrorMsg(`${ownerField.label || 'Lead Owner'} is required.`);
      return;
    }
    const missingReq = allFields.find(
      (f) => f.required && f.id !== 'lead-name' && f.id !== 'company' && f.id !== 'lead-owner' && !String(values[f.id] || '').trim()
    );
    if (missingReq) {
      setErrorMsg(`${missingReq.label} is required.`);
      return;
    }

    setSaving(true);
    setErrorMsg('');
    try {
      await useCrmStore.getState().createLead({
        name: leadName.trim() || company.trim(),
        company: company.trim(),
        email: email.trim(),
        phone: phone.trim(),
        source: source,
        ...(sourceId ? { sourceId } : {}),
        ...(ownerId ? { ownerId } : {}),
        industry: industry,
        customValues: withFieldLabelsSnapshot(values, activeLeadForm()),
      });
      setSuccessMsg('Lead created successfully!');
      setTimeout(() => {
        navigate('/crm/leads');
      }, 1000);
    } catch (err) {
      setErrorMsg(describeError(err) || err?.message || 'Failed to save lead.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="w-full">
      {/* Top Bar */}
      <div className="flex flex-wrap lg:flex-nowrap items-center justify-between gap-3 lg:gap-0 mb-6">
        <button
          type="button"
          onClick={handleBack}
          className="inline-flex items-center gap-2 text-xs font-medium text-slate-600 hover:text-slate-900 transition cursor-pointer"
        >
          <ArrowLeft size={15} />
          Back to Leads
        </button>
        {hasActiveForm && (
          <div className="flex flex-wrap lg:flex-nowrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleEdit}
              className="btn-outline h-9 px-4 rounded-xl text-xs font-semibold transition cursor-pointer"
            >
              Edit Page Layout
            </button>
            <button
              type="button"
              onClick={handleSaveLead}
              disabled={saving}
              className="btn-primary inline-flex items-center gap-1.5 h-9 px-4 rounded-xl text-xs font-semibold transition cursor-pointer disabled:opacity-50"
            >
              <Save size={15} />
              {saving ? 'Saving...' : 'Save Lead'}
            </button>
          </div>
        )}
      </div>

      {errorMsg && (
        <div className="mb-4 p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-700 font-medium">
          {errorMsg}
        </div>
      )}
      {successMsg && (
        <div className="mb-4 p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-700 font-medium">
          {successMsg}
        </div>
      )}

      {draftData && (
        <div className="mb-5 flex items-center justify-between p-3.5 bg-blue-50/90 border border-blue-200/90 rounded-2xl text-xs text-blue-950 shadow-2xs">
          <span>
            Displaying present form data for: <strong>{draftData.leadName || draftData.company || "Current Lead"}</strong>
          </span>
          <button
            type="button"
            onClick={handleBack}
            className="btn-primary h-7 px-3 text-[11px] font-semibold rounded-lg cursor-pointer"
          >
            Back to Form
          </button>
        </div>
      )}

      {/* Sections */}
      {!hasActiveForm ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-200 bg-white px-6 py-12 text-center shadow-xs">
          <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-50 text-blue-600">
            <FileText size={22} />
          </span>
          <h3 className="mt-3 text-sm font-bold text-slate-900">No Lead Create Form Configured</h3>
          <p className="mt-1 max-w-md text-xs leading-relaxed text-slate-500">
            There is currently no active Lead Create Form. Please create and activate a form in Lead Create Form before adding a new lead.
          </p>
          <button
            type="button"
            onClick={() => navigate('/crm/leads/forms')}
            className="btn-primary mt-4 h-9 px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs cursor-pointer"
          >
            <Plus size={15} />
            Create Lead Form
          </button>
        </div>
      ) : (
        <div className="space-y-6">
          {safeSections.map((section) => (
          <section
            key={section.id}
            className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs"
          >
            <div className="flex items-center gap-2 pb-4 mb-5 border-b border-slate-100">
              <ChevronDown size={16} className="text-slate-600" />
              <strong className="text-sm font-bold text-slate-900">{section.title}</strong>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {(section.fields || []).map((field) => (
                <div
                  key={field.id}
                  className={`flex flex-col gap-1.5 ${
                    field.type === "Multi Line" ? "md:col-span-2" : ""
                  }`}
                >
                  {field.type !== "Lead Image" && (
                    <span className="text-xs font-medium text-slate-700">
                      {field.label}
                      {field.required && <span className="text-rose-500 ml-0.5">*</span>}
                    </span>
                  )}
                  {renderInput(field, draftData, { sources: sourceNames })}
                  {field.helpText && (
                    <small className="text-[11px] text-slate-400">{field.helpText}</small>
                  )}
                </div>
              ))}
            </div>
          </section>
          ))}
        </div>
      )}
    </section>
  );
}
