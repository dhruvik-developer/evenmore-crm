import { useEffect, useState } from 'react';
import { FileText, RotateCcw, X } from 'lucide-react';

function getFormSections(form) {
  if (!form) return [];
  if (Array.isArray(form.sections)) return form.sections;
  if (Array.isArray(form.schema?.sections)) return form.schema.sections;
  return [];
}

function initialValuesFor(items, deal) {
  const values = {};
  for (const { form } of items) {
    const formValues = {};
    for (const section of getFormSections(form)) {
      for (const field of section.fields || []) {
        if (!field || field.visible === false || field.hidden === true || field.type === 'heading') continue;
        const id = String(field.id || '');
        if (id === 'lead-name' || id === 'leadName') formValues[id] = deal?.client || deal?.name || '';
        else if (id === 'company') formValues[id] = deal?.client || '';
        else if (id === 'phone') formValues[id] = deal?.phone || '';
        else if (id === 'email') formValues[id] = deal?.email || '';
        else if (field.type === 'checkbox') formValues[id] = false;
        else if (field.type === 'multiselect') formValues[id] = [];
        else formValues[id] = '';
      }
    }
    values[String(form.id)] = formValues;
  }
  return values;
}

export default function StageTaskFormModal({
  open,
  deal,
  targetStage,
  stageTaskForms = [],
  submitting = false,
  onCancel,
  onSubmit,
}) {
  const [values, setValues] = useState({});
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setValues(initialValuesFor(stageTaskForms, deal));
    setError('');
  }, [open, deal, targetStage, stageTaskForms]);

  if (!open || !deal || !stageTaskForms.length) return null;

  const setFieldValue = (formId, fieldId, nextVal) => {
    setValues((prev) => ({
      ...prev,
      [String(formId)]: {
        ...(prev[String(formId)] || {}),
        [String(fieldId)]: nextVal,
      },
    }));
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    setError('');
    for (const { form } of stageTaskForms) {
      const formVals = values[String(form.id)] || {};
      for (const section of getFormSections(form)) {
        for (const field of section.fields || []) {
          if (!field || field.visible === false || field.hidden === true || field.type === 'heading') continue;
          if (!field.required) continue;
          const val = formVals[String(field.id)];
          const empty =
            val === undefined ||
            val === null ||
            (typeof val === 'string' && !val.trim()) ||
            (Array.isArray(val) && val.length === 0) ||
            (field.type === 'checkbox' && val !== true);
          if (empty) {
            setError(`Please fill in required field "${field.label || field.id}" in ${form.name}.`);
            return;
          }
        }
      }
    }
    onSubmit?.(values);
  };

  const renderField = (formId, field) => {
    const fId = String(field.id);
    const val = values[String(formId)]?.[fId] ?? '';
    const baseInput =
      'w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500';
    const labelText = `${field.label || fId}${field.required ? ' *' : ''}`;

    if (field.type === 'heading') {
      return (
        <div key={fId} className="sm:col-span-2 pt-2 border-b border-slate-100 pb-1">
          <h4 className="text-xs font-bold text-slate-800">{field.label}</h4>
        </div>
      );
    }

    if (field.type === 'textarea') {
      return (
        <div key={fId} className="sm:col-span-2">
          <label className="block text-[11px] font-semibold text-slate-700 mb-1">{labelText}</label>
          <textarea
            rows={3}
            value={val}
            placeholder={field.placeholder || ''}
            onChange={(e) => setFieldValue(formId, fId, e.target.value)}
            className={baseInput}
          />
          {field.helpText && <p className="text-[10px] text-slate-400 mt-1">{field.helpText}</p>}
        </div>
      );
    }

    if (field.type === 'select') {
      const options = Array.isArray(field.options) ? field.options : [];
      return (
        <div key={fId}>
          <label className="block text-[11px] font-semibold text-slate-700 mb-1">{labelText}</label>
          <select
            value={val}
            onChange={(e) => setFieldValue(formId, fId, e.target.value)}
            className={baseInput}
          >
            <option value="">{field.placeholder || 'Select an option'}</option>
            {options.map((opt) => {
              const optVal = typeof opt === 'object' ? opt.value ?? opt.label ?? opt.name : opt;
              const optLbl = typeof opt === 'object' ? opt.label ?? opt.name ?? opt.value : opt;
              return (
                <option key={String(optVal)} value={String(optVal)}>
                  {optLbl}
                </option>
              );
            })}
          </select>
          {field.helpText && <p className="text-[10px] text-slate-400 mt-1">{field.helpText}</p>}
        </div>
      );
    }

    if (field.type === 'multiselect') {
      const options = Array.isArray(field.options) ? field.options : [];
      const selected = Array.isArray(val) ? val : [];
      const toggleOption = (optVal) => {
        const key = String(optVal);
        const next = selected.includes(key)
          ? selected.filter((item) => item !== key)
          : [...selected, key];
        setFieldValue(formId, fId, next);
      };
      return (
        <div key={fId} className="sm:col-span-2">
          <span className="block text-[11px] font-semibold text-slate-700 mb-1.5">{labelText}</span>
          <div className="flex flex-wrap gap-2">
            {options.map((opt) => {
              const optVal = typeof opt === 'object' ? opt.value ?? opt.label ?? opt.name : opt;
              const optLbl = typeof opt === 'object' ? opt.label ?? opt.name ?? opt.value : opt;
              const checked = selected.includes(String(optVal));
              return (
                <label
                  key={String(optVal)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                    checked
                      ? 'bg-blue-50 border-blue-300 text-blue-700 font-semibold'
                      : 'bg-slate-50 border-slate-200 text-slate-700'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleOption(optVal)}
                    className="w-3.5 h-3.5 rounded border-slate-300"
                  />
                  <span>{optLbl}</span>
                </label>
              );
            })}
          </div>
          {field.helpText && <p className="text-[10px] text-slate-400 mt-1">{field.helpText}</p>}
        </div>
      );
    }

    if (field.type === 'radio') {
      const options = Array.isArray(field.options) ? field.options : [];
      return (
        <div key={fId} className="sm:col-span-2">
          <span className="block text-[11px] font-semibold text-slate-700 mb-1.5">{labelText}</span>
          <div className="flex flex-wrap gap-3">
            {options.map((opt) => {
              const optVal = typeof opt === 'object' ? opt.value ?? opt.label ?? opt.name : opt;
              const optLbl = typeof opt === 'object' ? opt.label ?? opt.name ?? opt.value : opt;
              return (
                <label key={String(optVal)} className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="radio"
                    name={`${formId}-${fId}`}
                    checked={String(val) === String(optVal)}
                    onChange={() => setFieldValue(formId, fId, String(optVal))}
                  />
                  <span>{optLbl}</span>
                </label>
              );
            })}
          </div>
        </div>
      );
    }

    if (field.type === 'checkbox') {
      return (
        <div key={fId} className="sm:col-span-2 flex items-center gap-2 pt-1">
          <input
            id={`stf-${formId}-${fId}`}
            type="checkbox"
            checked={Boolean(val)}
            onChange={(e) => setFieldValue(formId, fId, e.target.checked)}
            className="w-4 h-4 rounded border-slate-300"
          />
          <label htmlFor={`stf-${formId}-${fId}`} className="text-xs font-medium text-slate-700 cursor-pointer">
            {labelText}
          </label>
        </div>
      );
    }

    const inputType =
      field.type === 'number' || field.type === 'currency'
        ? 'number'
        : field.type === 'email'
        ? 'email'
        : field.type === 'phone'
        ? 'tel'
        : field.type === 'date'
        ? 'date'
        : 'text';

    return (
      <div key={fId}>
        <label className="block text-[11px] font-semibold text-slate-700 mb-1">{labelText}</label>
        <input
          type={inputType}
          value={val}
          placeholder={field.placeholder || ''}
          onChange={(e) => setFieldValue(formId, fId, e.target.value)}
          className={baseInput}
        />
        {field.helpText && <p className="text-[10px] text-slate-400 mt-1">{field.helpText}</p>}
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/50 backdrop-blur-xs"
      onClick={() => !submitting && onCancel?.()}
    >
      <div
        className="bg-white border border-slate-200 rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-xl bg-blue-50 text-blue-600 border border-blue-200 flex items-center justify-center shrink-0">
              <FileText size={16} />
            </span>
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Complete Stage Form to Move to {targetStage}
              </h3>
              <p className="text-[11px] text-slate-500">
                Deal: <strong className="text-slate-700">{deal.name || deal.title}</strong> • Moving to{' '}
                <strong className="text-blue-600">{targetStage}</strong>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => !submitting && onCancel?.()}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 space-y-5">
          {error && (
            <div className="px-3.5 py-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold">
              {error}
            </div>
          )}

          {stageTaskForms.map(({ task, form }) => {
            const sections = getFormSections(form);
            return (
              <div key={`${task.id}-${form.id}`} className="border border-slate-200 rounded-2xl p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
                  <div>
                    <div className="text-xs font-bold text-slate-900">{form.name}</div>
                    <div className="text-[11px] text-slate-500">
                      Stage Task: {task.name || task.title}
                    </div>
                  </div>
                </div>

                {sections.length === 0 ? (
                  <p className="text-xs text-slate-400 italic">This form has no fields configured.</p>
                ) : (
                  sections.map((section, idx) => {
                    const visibleFields = (section.fields || []).filter(
                      (f) => f && f.visible !== false && f.hidden !== true
                    );
                    if (!visibleFields.length) return null;
                    return (
                      <div key={section.id || idx} className="space-y-3">
                        {section.title && (
                          <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                            {section.title}
                          </h4>
                        )}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          {visibleFields.map((field) => renderField(form.id, field))}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            );
          })}

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => onCancel?.()}
              disabled={submitting}
              className="btn-outline"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-5 h-9 bg-primary hover:bg-primary-dark text-white rounded-xl font-semibold text-xs shadow-2xs cursor-pointer flex items-center gap-2 disabled:opacity-50"
            >
              {submitting ? (
                <>
                  <RotateCcw size={13} className="animate-spin" />
                  <span>Submitting...</span>
                </>
              ) : (
                <span>Submit Form &amp; Move to {targetStage}</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
