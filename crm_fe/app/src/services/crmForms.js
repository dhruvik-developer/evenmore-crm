/**
 * crmForms — the lead-capture and task form definitions, at `/crm/forms/`.
 *
 * The form builders kept their definitions in three `localStorage` keys
 * (`dynamicLeadForms`, `leadFormSections`, `leadTaskFormsV1`), which meant a
 * form designed on one machine did not exist on any other. They are one server
 * collection, distinguished by `kind`, so a form published from the builder is
 * the form the capture page renders.
 *
 * Which form the builder currently has open stays in the browser: that is a
 * per-tab editing position, not part of the form.
 */
import { useCrmStore } from '../stores/crmStore';
import { syncCollection } from './crmCollections';

export const LEAD_FORM = 'lead';
export const META_LEAD_FORM = 'meta_lead';
export const TASK_FORM = 'task';

export function activeFormStorageKey(kind = LEAD_FORM) {
  return kind === META_LEAD_FORM ? 'activeMetaLeadFormId' : 'activeLeadFormId';
}

export function normalizeLeadForms(forms, kind = LEAD_FORM) {
  if (!Array.isArray(forms) || forms.length === 0) return forms || [];
  const activeId = getActiveFormId(activeFormStorageKey(kind));
  let activeIndex = -1;
  if (activeId) {
    activeIndex = forms.findIndex((f) => String(f.id) === String(activeId));
  }
  if (activeIndex === -1) {
    activeIndex = forms.findIndex((f) => f.isActive === true);
  }
  if (activeIndex === -1 && forms.length > 0) {
    activeIndex = 0;
  }

  return forms.map((form, idx) => ({
    ...form,
    isActive: idx === activeIndex,
  }));
}

/** The forms of one kind, as the server returned them. */
export function loadForms(kind = LEAD_FORM) {
  const forms = useCrmStore.getState().forms.filter((form) => (form.kind || LEAD_FORM) === kind);
  if ((kind === LEAD_FORM || kind === META_LEAD_FORM) && forms.length > 0) {
    return normalizeLeadForms(forms, kind);
  }
  return forms;
}

/** Persist the form list a builder just produced. */
export function saveForms(next = [], kind = LEAD_FORM) {
  let toSave = next;
  if ((kind === LEAD_FORM || kind === META_LEAD_FORM) && toSave.length > 0) {
    toSave = normalizeLeadForms(toSave, kind);
  }
  const stamped = toSave.map((form) => ({ ...form, kind: form.kind || kind }));
  const previous = useCrmStore.getState().forms;
  // Forms of the other kind are untouched, so they are carried through as-is.
  const others = previous.filter((form) => (form.kind || LEAD_FORM) !== kind);
  return syncCollection('forms', [...others, ...stamped], previous);
}

/**
 * One form by id, across both kinds. A builder opened on the id minted before
 * the server answered still finds the form: that id is kept as `clientId`.
 */
export function findForm(formId) {
  const key = String(formId);
  return useCrmStore.getState().forms.find(
    (form) => String(form.id) === key || (form.clientId != null && String(form.clientId) === key),
  ) || null;
}

/** Which form the builder has open — a per-tab editing position. */
export function getActiveFormId(key = 'activeLeadFormId') {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function setActiveFormId(formId, key = 'activeLeadFormId') {
  try {
    if (formId) localStorage.setItem(key, formId);
    else localStorage.removeItem(key);
  } catch {
    /* private mode — the builder still works, it just does not reopen */
  }
}
