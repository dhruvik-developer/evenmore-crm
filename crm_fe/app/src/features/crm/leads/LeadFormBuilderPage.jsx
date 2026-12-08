import { useState, useEffect, useMemo } from 'react';
import { useNavigate, useSearchParams, useLocation } from 'react-router-dom';
import LeadFormBuilder from './LeadFormBuilder';
import {
  createFieldFromType,
  createMetaFieldFromPreset,
  defaultMetaLeadFormSections,
  withStandardLeadFields,
  isStandardLeadField,
  PERMANENT_LEAD_FIELD_ID,
} from '../../../data/crm/leadFormSchema';

// The canvas works on the visible fields; standard fields removed from the form
// are kept aside and saved back as `hidden: true` so they are not re-added.
function slugifyFieldLabel(label) {
  return String(label || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// Sync custom field IDs to their edited labels (standard fields keep fixed IDs).
function syncCustomFieldIds(sections) {
  const usedIds = new Set();
  // Reserve all standard field IDs first so custom fields never collide with them.
  sections.forEach((section) => {
    (section.fields || []).forEach((field) => {
      if (isStandardLeadField(field) && field.id) {
        usedIds.add(field.id);
      }
    });
  });

  return sections.map((section) => ({
    ...section,
    fields: (section.fields || []).map((field) => {
      if (isStandardLeadField(field)) return field;
      const baseSlug = slugifyFieldLabel(field.label) || field.id;
      let candidate = baseSlug;
      let suffix = 2;
      while (usedIds.has(candidate)) {
        candidate = `${baseSlug}-${suffix}`;
        suffix += 1;
      }
      usedIds.add(candidate);
      if (candidate === field.id) return field;
      const previousIds = Array.from(
        new Set([...(Array.isArray(field.previousIds) ? field.previousIds : []), field.id])
      ).filter((id) => id && id !== candidate);
      return {
        ...field,
        id: candidate,
        ...(previousIds.length > 0 ? { previousIds } : {}),
      };
    }),
  }));
}

function splitLayout(sections, isMetaForm = false) {
  if (isMetaForm) {
    const visible = Array.isArray(sections) && sections.length > 0 ? sections : defaultMetaLeadFormSections;
    return { visible, removed: [] };
  }
  const removed = [];
  const visible = withStandardLeadFields(sections).map((section) => ({
    ...section,
    fields: (section.fields || []).flatMap((field) => {
      // `locked` is retired: standard fields are configurable now.
      const { locked: _locked, ...rest } = field;
      if (rest.hidden) { removed.push(rest); return []; }
      return [rest];
    }),
  }));
  return { visible, removed };
}
import { useCrmStore } from '../../../stores/crmStore';
import FormActiveToggle, { FormStatusBadge } from './FormActiveToggle';
import { sessionCan } from '../../../services/lazyModules';
import {
  loadForms,
  saveForms,
  findForm,
  getActiveFormId,
  setActiveFormId,
  activeFormStorageKey,
  LEAD_FORM,
  META_LEAD_FORM,
} from '../../../services/crmForms';

export default function LeadFormBuilderPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const requestedKind = searchParams.get('kind') === META_LEAD_FORM ? META_LEAD_FORM : LEAD_FORM;
  const formId = searchParams.get('formId') || getActiveFormId(activeFormStorageKey(requestedKind)) || null;

  const returnTo = location.state?.returnTo || null;
  const draftData = useMemo(() => {
    if (location.state?.draftData) return location.state.draftData;
    try {
      const saved = sessionStorage.getItem('crm_lead_create_draft');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  }, [location.state]);

  // The form being edited, from `/crm/forms/`.
  const storeForms = useCrmStore((s) => s.forms);
  const canToggle = sessionCan('manage_pipeline');
  const currentForm = useMemo(
    () => (formId ? findForm(formId) : null) || loadForms(requestedKind)[0] || null,
    [formId, requestedKind, storeForms],
  );
  const formKind = currentForm?.kind || requestedKind;
  const isMetaForm = formKind === META_LEAD_FORM;

  // Replaced: the standard lead fields were always in the layout (locked).
  // Now they can be removed, and come back from the "Standard fields" list.
  const [leadFormSections, setLeadFormSections] = useState(
    () => splitLayout(currentForm?.sections, isMetaForm).visible,
  );
  const [removedStandardFields, setRemovedStandardFields] = useState(
    () => splitLayout(currentForm?.sections, isMetaForm).removed,
  );

  // A form loaded after the first render replaces the blank starting point.
  useEffect(() => {
    if (!currentForm?.sections) return;
    const { visible, removed } = splitLayout(currentForm.sections, isMetaForm);
    setLeadFormSections(visible);
    setRemovedStandardFields(removed);
  }, [currentForm, isMetaForm]);

  const [selectedBuilderFieldId, setSelectedBuilderFieldId] = useState(() => {
    const emailField = leadFormSections.flatMap((s) => s.fields).find((f) => f.id === 'email');
    return emailField?.id ?? leadFormSections[0]?.fields?.[0]?.id ?? null;
  });

  const selectedBuilderField =
    leadFormSections.flatMap((s) => s.fields).find((f) => f.id === selectedBuilderFieldId) ?? null;

  function updateLeadFormField(fieldId, updates) {
    setLeadFormSections((current) =>
      current.map((section) => ({
        ...section,
        fields: section.fields.map((field) =>
          field.id === fieldId ? { ...field, ...updates } : field
        ),
      }))
    );
  }

  function addLeadFormField(sectionId, type, index) {
    const targetSecId = sectionId || leadFormSections[0]?.id;
    const nextField = createFieldFromType(type, Date.now());
    setLeadFormSections((current) =>
      current.map((section) => {
        if (section.id !== targetSecId) return section;
        const nextFields = [...section.fields];
        const insertAt = typeof index === 'number' ? index : nextFields.length;
        nextFields.splice(insertAt, 0, nextField);
        return { ...section, fields: nextFields };
      })
    );
    setSelectedBuilderFieldId(nextField.id);
  }

  function addMetaLeadField(sectionId, metaKey, index) {
    const targetSecId = sectionId || leadFormSections[0]?.id;
    const nextField = createMetaFieldFromPreset(metaKey, Date.now());
    setLeadFormSections((current) =>
      current.map((section) => {
        if (section.id !== targetSecId) return section;
        const nextFields = [...section.fields];
        const insertAt = typeof index === 'number' ? index : nextFields.length;
        nextFields.splice(insertAt, 0, nextField);
        return { ...section, fields: nextFields };
      })
    );
    setSelectedBuilderFieldId(nextField.id);
  }

  function removeLeadFormField(fieldId) {
    const allFields = leadFormSections.flatMap((s) => s.fields);
    const target = allFields.find((f) => f.id === fieldId);
    if (!target || (!isMetaForm && fieldId === PERMANENT_LEAD_FIELD_ID)) return;
    if (!isMetaForm && isStandardLeadField(target)) {
      setRemovedStandardFields((current) => [...current, { ...target, hidden: true }]);
    }
    const filtered = allFields.filter((f) => f.id !== fieldId);
    setLeadFormSections((current) =>
      current.map((section) => ({
        ...section,
        fields: section.fields.filter((f) => f.id !== fieldId),
      }))
    );
    setSelectedBuilderFieldId(filtered[0]?.id ?? null);
  }

  function restoreStandardField(fieldId, sectionId) {
    const field = removedStandardFields.find((f) => f.id === fieldId);
    if (!field) return;
    const { hidden: _hidden, ...restored } = field;
    const targetSecId = sectionId || leadFormSections[0]?.id;
    setRemovedStandardFields((current) => current.filter((f) => f.id !== fieldId));
    setLeadFormSections((current) =>
      current.map((section) =>
        section.id === targetSecId ? { ...section, fields: [...section.fields, restored] } : section
      )
    );
    setSelectedBuilderFieldId(fieldId);
  }

  function moveLeadFormField(fieldId, targetSectionId, targetIndex) {
    setLeadFormSections((current) => {
      let movingField = null;
      const stripped = current.map((section) => ({
        ...section,
        fields: section.fields.filter((f) => {
          if (f.id === fieldId) {
            movingField = f;
            return false;
          }
          return true;
        }),
      }));
      if (!movingField) return current;
      return stripped.map((section) => {
        if (section.id !== targetSectionId) return section;
        const nextFields = [...section.fields];
        const insertAt = typeof targetIndex === 'number' ? targetIndex : nextFields.length;
        nextFields.splice(insertAt, 0, movingField);
        return { ...section, fields: nextFields };
      });
    });
    setSelectedBuilderFieldId(fieldId);
  }

  function addLeadFormSection() {
    const nextSectionId = `custom-section-${Date.now()}`;
    setLeadFormSections((current) => [
      ...current,
      { id: nextSectionId, title: `New Section ${current.length + 1}`, fields: [] },
    ]);
  }

  function removeLeadFormSection(sectionId) {
    const target = leadFormSections.find((section) => section.id === sectionId);
    let remaining = leadFormSections.filter((section) => section.id !== sectionId);
    if (!target || remaining.length === 0) return;
    // Replaced: a section holding standard fields could not be removed. Its
    // standard fields now go to the removed list; Lead Name moves to the first
    // remaining section, since every lead needs one.
    const fields = target.fields || [];
    const permanent = !isMetaForm ? fields.find((field) => field.id === PERMANENT_LEAD_FIELD_ID) : null;
    if (permanent) {
      remaining = remaining.map((section, index) =>
        index === 0 ? { ...section, fields: [permanent, ...section.fields] } : section
      );
    }
    const removedStandard = !isMetaForm
      ? fields.filter((field) => isStandardLeadField(field) && field.id !== PERMANENT_LEAD_FIELD_ID)
      : [];
    if (removedStandard.length) {
      setRemovedStandardFields((current) => [...current, ...removedStandard.map((field) => ({ ...field, hidden: true }))]);
    }
    setLeadFormSections(remaining);
    const nextField = remaining.flatMap((section) => section.fields)[0];
    setSelectedBuilderFieldId(nextField?.id ?? null);
  }

  function updateLeadFormSectionTitle(sectionId, newTitle) {
    setLeadFormSections((current) =>
      current.map((section) => (section.id === sectionId ? { ...section, title: newTitle } : section))
    );
  }

  function duplicateLeadFormSection(sectionId) {
    setLeadFormSections((current) => {
      const targetSec = current.find((s) => s.id === sectionId);
      if (!targetSec) return current;
      const newSecId = `custom-section-${Date.now()}`;
      const clonedFields = (targetSec.fields || []).map((f, i) => ({
        ...f,
        id: `field-${Date.now()}-${i}`,
        // A copy gets a new id, so it is an ordinary custom field, not the standard one it came from.
      }));
      const newSec = {
        ...targetSec,
        id: newSecId,
        title: `${targetSec.title} (Copy)`,
        fields: clonedFields,
      };
      const idx = current.findIndex((s) => s.id === sectionId);
      const next = [...current];
      next.splice(idx + 1, 0, newSec);
      return next;
    });
  }

  const [saveSuccess, setSaveSuccess] = useState(false);

  async function openLeadCreateForm() {
    // Save first, so the capture page renders what is on screen here.
    await persistSections();
    navigate('/crm/leads/create-form', { state: { draftData } });
  }

  function persistSections() {
    const forms = loadForms(formKind);
    const storageKey = activeFormStorageKey(formKind);
    const targetId = currentForm?.id || formId;
    const syncedVisibleSections = syncCustomFieldIds(leadFormSections);
    setLeadFormSections(syncedVisibleSections);
    // Removed standard fields are saved as hidden so the form does not re-add them.
    const sectionsToSave = !isMetaForm
      ? syncedVisibleSections.map((section, index) =>
          index === 0 ? { ...section, fields: [...section.fields, ...removedStandardFields] } : section
        )
      : syncedVisibleSections;
    const updated = forms.some((f) => String(f.id) === String(targetId))
      ? forms.map((f) => (String(f.id) === String(targetId) ? { ...f, kind: formKind, sections: sectionsToSave, isActive: true } : { ...f, isActive: false }))
      : [...forms.map((f) => ({ ...f, isActive: false })), { id: targetId || `${isMetaForm ? 'meta-lead-form' : 'lead-form'}-${Date.now()}`, kind: formKind, name: currentForm?.name || (isMetaForm ? 'Online Meta Lead Form' : 'Lead create form'), sections: sectionsToSave, isActive: true }];
    const effectiveId = targetId || updated[updated.length - 1]?.id;
    if (effectiveId) {
      setActiveFormId(effectiveId, storageKey);
    }
    return saveForms(updated, formKind);
  }

  async function handleReturnToForm() {
    await persistSections();
    if (returnTo) {
      navigate(returnTo);
    } else if (isMetaForm) {
      navigate('/crm/leads/forms?tab=meta');
    } else {
      navigate('/crm/leads?openCreate=true');
    }
  }

  async function saveLeadForm() {
    await persistSections();
    setSaveSuccess(true);
    setTimeout(() => {
      setSaveSuccess(false);
      if (returnTo) {
        navigate(returnTo);
      } else {
        navigate(isMetaForm ? '/crm/leads/forms?tab=meta' : '/crm/leads/forms');
      }
    }, 600);
  }

  /** The form's Active / Inactive status, switched here as on the forms list (same row). */
  function toggleFormActive() {
    if (!currentForm) return;
    const forms = loadForms(formKind);
    const storageKey = activeFormStorageKey(formKind);
    const willBeActive = currentForm.isActive !== true;
    const updated = forms.map((f) => {
      if (String(f.id) === String(currentForm.id)) {
        return { ...f, isActive: willBeActive };
      }
      if (willBeActive) {
        return { ...f, isActive: false };
      }
      return f;
    });
    if (willBeActive) {
      setActiveFormId(currentForm.id, storageKey);
    } else if (getActiveFormId(storageKey) === currentForm.id) {
      setActiveFormId(null, storageKey);
    }
    saveForms(updated, formKind);
  }

  return (
    <LeadFormBuilder
      sections={leadFormSections}
      selectedFieldId={selectedBuilderFieldId}
      selectedField={selectedBuilderField}
      onSelectField={setSelectedBuilderFieldId}
      onUpdateField={updateLeadFormField}
      onAddField={addLeadFormField}
      onAddMetaField={addMetaLeadField}
      isMetaForm={isMetaForm}
      onRemoveField={removeLeadFormField}
      removedStandardFields={removedStandardFields}
      onRestoreStandardField={restoreStandardField}
      onMoveField={moveLeadFormField}
      onAddSection={addLeadFormSection}
      onRemoveSection={removeLeadFormSection}
      onUpdateSectionTitle={updateLeadFormSectionTitle}
      onDuplicateSection={duplicateLeadFormSection}
      onPreview={openLeadCreateForm}
      onSaveAndOpen={saveLeadForm}
      saveSuccess={saveSuccess}
      formTitle={currentForm?.name}
      draftData={draftData}
      onReturnToForm={handleReturnToForm}
      headerStatus={currentForm && canToggle ? (
        <span className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 h-9 text-xs font-semibold text-slate-600">
          <FormActiveToggle active={currentForm.isActive !== false} onToggle={toggleFormActive} />
          <FormStatusBadge active={currentForm.isActive !== false} />
        </span>
      ) : null}
    />
  );
}
