import { useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { X } from 'lucide-react';
import LeadFormsManager from '../leads/LeadFormsManager';
import LeadGuideModal from '../leads/LeadGuideModal';
import { withStandardLeadFields, defaultMetaLeadFormSections, PERMANENT_LEAD_FIELD_ID } from '../../../data/crm/leadFormSchema';
import { useCrmStore } from '../../../stores/crmStore';
import { useAppStore } from '../../../stores/appStore';
import { useAsyncConfirm } from '../../../components/ui/useAsyncConfirm';
import { isServerId } from '../../../services/resourceSync';
import {
  loadForms,
  saveForms,
  findForm,
  setActiveFormId,
  getActiveFormId,
  activeFormStorageKey,
  LEAD_FORM,
  META_LEAD_FORM,
} from '../../../services/crmForms';
import { sessionCan } from '../../../services/lazyModules';
import { api } from '../../../services/api';
import FormActiveToggle from './FormActiveToggle';

/**
 * A brand-new manual form starts clean: only the fields every lead must have
 * (Lead Name, plus the other required standard fields) are on the canvas. The
 * optional standard fields are saved as `hidden: true`, so they wait in the
 * builder's "Standard fields" list instead of cluttering the new form, and no
 * field of a previously edited form is carried over.
 */
function starterLeadFormSections() {
  return withStandardLeadFields([{ id: 'lead-information', title: 'Lead Information', fields: [] }]).map((section) => ({
    ...section,
    fields: (section.fields || []).map((field) => (
      field.id === PERMANENT_LEAD_FIELD_ID || field.required ? { ...field } : { ...field, hidden: true }
    )),
  }));
}

export default function LeadFormsPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = searchParams.get('tab') === 'meta' ? 'meta' : 'manual';
  // Forms live at `/crm/forms/`, so a form designed here is the form the
  // capture page renders for everyone.
  const storeForms = useCrmStore((s) => s.forms);
  const [leadForms, setLeadForms] = useState([]);
  const [metaLeadForms, setMetaLeadForms] = useState([]);
  const [metaStatus, setMetaStatus] = useState({ loading: true, error: null, data: null });
  useEffect(() => {
    setLeadForms(loadForms(LEAD_FORM));
    setMetaLeadForms(loadForms(META_LEAD_FORM));
  }, [storeForms]);
  useEffect(() => {
    let active = true;
    api.get('/crm/integrations/meta/')
      .then((res) => {
        if (active) setMetaStatus({ loading: false, error: null, data: res });
      })
      .catch((err) => {
        if (active) setMetaStatus({ loading: false, error: err?.message || 'Unable to load Meta Ads status.', data: null });
      });
    return () => { active = false; };
  }, []);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isGuideOpen, setIsGuideOpen] = useState(false);
  const [formName, setFormName] = useState('');
  const [formDesc, setFormDesc] = useState('');
  // New forms start Active, as every form was before the toggle existed.
  const [formActive, setFormActive] = useState(true);
  const [formError, setFormError] = useState('');
  const [createTab, setCreateTab] = useState('manual');
  const [creating, setCreating] = useState(false);
  // Who may switch a form on or off: the pipeline managers the API lets edit forms.
  const canToggle = sessionCan('manage_pipeline');
  const { confirm: confirmDialog, dialog: confirmDialogEl } = useAsyncConfirm();

  function handleTabChange(nextTab) {
    setSearchParams(nextTab === 'meta' ? { tab: 'meta' } : {}, { replace: true });
  }

  function openCreateModal(tab = activeTab) {
    setCreateTab(tab === 'meta' ? 'meta' : 'manual');
    setFormName('');
    setFormDesc('');
    setFormActive(true);
    setFormError('');
    setIsModalOpen(true);
  }

  function closeModal() {
    setIsModalOpen(false);
    setFormError('');
  }

  async function handleCreateSubmit(e) {
    e.preventDefault();
    if (creating) return;
    if (!formName.trim()) {
      setFormError('Form name is required.');
      return;
    }
    setFormError('');

    const isMeta = createTab === 'meta';
    const kind = isMeta ? META_LEAD_FORM : LEAD_FORM;
    const targetList = isMeta ? metaLeadForms : leadForms;
    const storageKey = activeFormStorageKey(kind);
    const newId = `${isMeta ? 'meta-lead-form' : 'lead-form'}-${Date.now()}`;
    const newForm = {
      id: newId,
      kind,
      name: formName.trim(),
      description: formDesc.trim() || (isMeta ? 'Custom Meta Ads online lead form' : 'Custom lead capture form'),
      createdOn: new Date().toLocaleDateString('en-GB'),
      isActive: formActive,
      // Manual forms start with the required lead fields only; Meta forms start with Meta Ads fields.
      sections: isMeta
        ? defaultMetaLeadFormSections.map((sec) => ({ ...sec, fields: sec.fields.map((f) => ({ ...f })) }))
        : starterLeadFormSections(),
    };

    const willBeActive = Boolean(formActive);
    const existingUpdated = willBeActive
      ? targetList.map((f) => ({ ...f, isActive: false }))
      : targetList;

    // The active pointer moves first, so saving cannot re-activate the previous form.
    if (willBeActive) {
      setActiveFormId(newId, storageKey);
    }
    // A Create Lead draft belongs to the form it was typed into, not this new one.
    try {
      sessionStorage.removeItem('crm_lead_create_draft');
    } catch {
      /* storage unavailable — nothing to clear */
    }

    setCreating(true);
    try {
      // Wait for the server: the builder must open on a form that exists.
      await saveForms([...existingUpdated, newForm], kind);
    } finally {
      setCreating(false);
    }
    const saved = findForm(newId);
    if (!saved) {
      if (willBeActive) setActiveFormId(null, storageKey);
      setFormError('The form could not be saved. Please try again.');
      return;
    }
    const savedId = saved.id;
    if (willBeActive) {
      setActiveFormId(savedId, storageKey);
    }
    if (isMeta) {
      setMetaLeadForms(loadForms(META_LEAD_FORM));
    } else {
      setLeadForms(loadForms(LEAD_FORM));
    }
    setIsModalOpen(false);
    navigate(`/crm/leads/form-builder?formId=${encodeURIComponent(savedId)}${isMeta ? `&kind=${META_LEAD_FORM}` : ''}`, {
      state: { newForm: true },
    });
  }

  function handleEditForm(formId, tab = activeTab) {
    const isMeta = tab === 'meta';
    const kind = isMeta ? META_LEAD_FORM : LEAD_FORM;
    setActiveFormId(formId, activeFormStorageKey(kind));
    navigate(`/crm/leads/form-builder?formId=${formId}${isMeta ? `&kind=${META_LEAD_FORM}` : ''}`);
  }

  /** Switch a form on or off in place: at a time only one form is active, all others inactive. */
  function handleToggleActive(formId, tab = activeTab) {
    const isMeta = tab === 'meta';
    const kind = isMeta ? META_LEAD_FORM : LEAD_FORM;
    const targetList = isMeta ? metaLeadForms : leadForms;
    const storageKey = activeFormStorageKey(kind);
    const target = targetList.find((f) => String(f.id) === String(formId));
    const willBeActive = target ? target.isActive !== true : true;

    const updated = targetList.map((f) => {
      if (String(f.id) === String(formId)) {
        return { ...f, isActive: willBeActive };
      }
      // If activating this form, all other forms become inactive
      if (willBeActive) {
        return { ...f, isActive: false };
      }
      return f;
    });

    if (willBeActive) {
      setActiveFormId(formId, storageKey);
    } else if (getActiveFormId(storageKey) === formId) {
      setActiveFormId(null, storageKey);
    }

    saveForms(updated, kind);
    if (isMeta) {
      setMetaLeadForms(loadForms(META_LEAD_FORM));
    } else {
      setLeadForms(loadForms(LEAD_FORM));
    }
  }

  async function handleDeleteForm(formId, tab = activeTab) {
    const isMeta = tab === 'meta';
    const kind = isMeta ? META_LEAD_FORM : LEAD_FORM;
    const targetList = isMeta ? metaLeadForms : leadForms;
    const targetForm = targetList.find((f) => String(f.id) === String(formId));
    const ok = await confirmDialog({
      title: 'Delete Lead Form',
      message: `Are you sure you want to delete "${targetForm?.name || 'this form'}"? This action cannot be undone.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;

    const storageKey = activeFormStorageKey(kind);
    const updated = targetList.filter((f) => String(f.id) !== String(formId));
    try {
      if (isServerId(formId)) {
        await useCrmStore.getState().deleteRecord('forms', formId);
      } else {
        await saveForms(updated, kind);
      }
      if (String(getActiveFormId(storageKey)) === String(formId)) setActiveFormId(null, storageKey);
      if (isMeta) {
        setMetaLeadForms(updated);
      } else {
        setLeadForms(updated);
      }
      useAppStore.getState().showToast?.(`Deleted "${targetForm?.name || 'form'}".`);
    } catch (err) {
      useAppStore.getState().showToast?.(err?.message || 'Unable to delete form.');
    }
  }

  return (
    <>
      <LeadFormsManager
        forms={leadForms}
        metaForms={metaLeadForms}
        metaStatus={metaStatus}
        activeTab={activeTab}
        onTabChange={handleTabChange}
        onCreateForm={openCreateModal}
        onEditForm={handleEditForm}
        onDeleteForm={handleDeleteForm}
        onToggleActive={canToggle ? handleToggleActive : undefined}
        onOpenGuide={() => setIsGuideOpen(true)}
        onViewMetaLeads={() => navigate('/crm/leads?origin=meta_ads')}
      />
      <LeadGuideModal isOpen={isGuideOpen} onClose={() => setIsGuideOpen(false)} variant="form" />
      {confirmDialogEl}

      {isModalOpen && (
        <div
          className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center z-50 p-2 sm:p-4"
          role="presentation"
          onMouseDown={closeModal}
        >
          <div
            className="bg-white rounded-2xl shadow-xl w-full max-w-md border border-slate-200 overflow-hidden"
            role="dialog"
            aria-modal="true"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
              <h2 className="text-sm font-bold text-slate-900">Create New Form</h2>
              <button
                type="button"
                onClick={closeModal}
                className="text-slate-400 hover:text-slate-600 transition cursor-pointer p-1"
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} noValidate className="p-5 space-y-4 text-xs">
              {formError && (
                <div role="alert" className="px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-xs font-medium text-rose-700">
                  {formError}
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Form Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  autoFocus
                  required
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="Enter form name (e.g. Website Inquiry Form)"
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-500 shadow-2xs text-slate-800 text-xs"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Description
                </label>
                <textarea
                  rows={3}
                  value={formDesc}
                  onChange={(e) => setFormDesc(e.target.value)}
                  placeholder="Enter form description (optional)"
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-500 shadow-2xs text-slate-800 text-xs resize-none"
                />
              </div>

              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold text-slate-700">Status</p>
                  <p className="text-[11px] text-slate-500">Only active forms are used when creating a lead.</p>
                </div>
                <FormActiveToggle active={formActive} onToggle={() => setFormActive((v) => !v)} />
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={closeModal}
                  className="btn-outline h-9 px-4 rounded-xl text-xs font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="btn-primary h-9 px-4 rounded-xl text-xs font-semibold shadow-xs cursor-pointer disabled:opacity-60 disabled:cursor-wait"
                >
                  {creating ? 'Creating…' : 'Create Form'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
