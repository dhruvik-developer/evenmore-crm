import { useState } from 'react';
import { FileText, Pencil, Plus, Trash2 } from 'lucide-react';
import Modal from '../../../components/ui/Modal';
import {
  CONTRACT_TEMPLATES,
  CONTRACT_TYPES,
  createContractTemplate,
  deleteContractTemplate,
  updateContractTemplate,
} from '../../../services/contractService';
import { describeError } from '../../../services/crmSync';
import { useCrmStore } from '../../../stores/crmStore';

const EMPTY_TEMPLATE = { id: null, name: '', contractType: '', description: '', terms: '' };

/** Renders <optgroup> options for tenant custom templates + built-in standard templates. */
export function ContractTemplateOptions() {
  const customTemplates = useCrmStore((s) => s.contractTemplates) || [];
  const sortedCustom = [...customTemplates]
    .filter((t) => t.isActive !== false)
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  const customNames = new Set(sortedCustom.map((t) => t.name));
  const standard = CONTRACT_TEMPLATES.filter((name) => !customNames.has(name));
  return (
    <>
      {sortedCustom.length > 0 && (
        <optgroup label="Custom Templates">
          {sortedCustom.map((t) => (
            <option key={t.id} value={t.name}>{t.name}</option>
          ))}
        </optgroup>
      )}
      <optgroup label="Standard Templates">
        {standard.map((name) => (
          <option key={name} value={name}>{name}</option>
        ))}
      </optgroup>
    </>
  );
}

/**
 * Modal for tenants to create, edit, and delete custom contract templates.
 * When `onSelectTemplate` is provided, clicking "Use" applies the template to the caller's form.
 */
export default function ContractTemplatesModal({ isOpen, onClose, onSelectTemplate }) {
  const templates = useCrmStore((s) => s.contractTemplates) || [];
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const sorted = [...templates].sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));

  function startNew() {
    setError('');
    setEditing({ ...EMPTY_TEMPLATE });
  }

  function startEdit(tpl) {
    setError('');
    setEditing({
      id: tpl.id,
      name: tpl.name || '',
      contractType: tpl.contractType || '',
      description: tpl.description || '',
      terms: tpl.terms || '',
    });
  }

  async function handleSave(event) {
    event.preventDefault();
    if (busy || !editing) return;
    setBusy(true);
    setError('');
    try {
      const saved = editing.id
        ? await updateContractTemplate(editing.id, editing)
        : await createContractTemplate(editing);
      setEditing(null);
      if (!editing.id && onSelectTemplate && saved) {
        onSelectTemplate(saved);
      }
    } catch (failure) {
      setError(describeError(failure, 'Unable to save template.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(tpl) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await deleteContractTemplate(tpl.id);
    } catch (failure) {
      setError(describeError(failure, 'Unable to delete template.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => { if (!busy) { setEditing(null); setError(''); onClose(); } }}
      title={editing ? (editing.id ? 'Edit Contract Template' : 'Create Custom Contract Template') : 'Custom Contract Templates'}
      subtitle={editing ? 'Define reusable contract defaults for your workspace' : 'Manage reusable contract templates for your workspace'}
      size="lg"
    >
      {editing ? (
        <form onSubmit={handleSave} className="space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="space-y-1.5 font-semibold text-slate-600">
              Template Name *
              <input
                autoFocus
                required
                value={editing.name}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                placeholder="e.g. Enterprise SaaS SLA"
                className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400"
              />
            </label>
            <label className="space-y-1.5 font-semibold text-slate-600">
              Default Contract Type
              <select
                value={editing.contractType}
                onChange={(e) => setEditing({ ...editing, contractType: e.target.value })}
                className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400 bg-white"
              >
                <option value="">Any / Not preset</option>
                {CONTRACT_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
              </select>
            </label>
          </div>
          <label className="block space-y-1.5 font-semibold text-slate-600">
            Default Description
            <textarea
              rows={2}
              value={editing.description}
              onChange={(e) => setEditing({ ...editing, description: e.target.value })}
              placeholder="Default scope and summary when this template is selected…"
              className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400"
            />
          </label>
          <label className="block space-y-1.5 font-semibold text-slate-600">
            Default Terms &amp; Conditions
            <textarea
              rows={6}
              value={editing.terms}
              onChange={(e) => setEditing({ ...editing, terms: e.target.value })}
              placeholder="Payment schedule, SLA, warranty, termination and confidentiality clauses…"
              className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400"
            />
          </label>
          {error && <p role="alert" className="text-xs text-rose-600">{error}</p>}
          <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
            <button type="button" className="btn-outline h-9 px-4 rounded-xl text-xs font-semibold" disabled={busy} onClick={() => { setEditing(null); setError(''); }}>
              Back
            </button>
            <button type="submit" className="btn-primary h-9 px-4 rounded-xl text-xs font-semibold" disabled={busy}>
              {busy ? 'Saving…' : 'Save Template'}
            </button>
          </div>
        </form>
      ) : (
        <div className="space-y-4 text-xs">
          <div className="flex items-center justify-between gap-2">
            <p className="text-slate-500">
              Custom templates pre-fill contract type, description, and terms when creating a contract.
            </p>
            <button type="button" className="btn-primary h-8 px-3 rounded-lg text-xs font-semibold shrink-0" onClick={startNew}>
              <Plus size={14} /> New Template
            </button>
          </div>
          {error && <p role="alert" className="text-xs text-rose-600">{error}</p>}
          {sorted.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 p-8 text-center text-slate-500">
              <FileText size={28} className="mx-auto mb-2 text-slate-300" />
              <p className="font-semibold text-slate-700">No custom templates yet</p>
              <p className="mt-1">Create your own reusable contract templates with pre-filled terms.</p>
            </div>
          ) : (
            <ul className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
              {sorted.map((tpl) => (
                <li key={tpl.id} className="p-3.5 flex items-start justify-between gap-3 bg-white hover:bg-slate-50/70">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-slate-800">{tpl.name}</span>
                      {tpl.contractType && (
                        <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-blue-700">
                          {tpl.contractType}
                        </span>
                      )}
                    </div>
                    {tpl.description && <p className="mt-1 text-slate-500 line-clamp-1">{tpl.description}</p>}
                    {tpl.terms && <p className="mt-1 text-slate-400 line-clamp-2 whitespace-pre-line">{tpl.terms}</p>}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {onSelectTemplate && (
                      <button
                        type="button"
                        className="btn-outline h-7 px-2.5 rounded-lg text-[11px] font-semibold"
                        onClick={() => { onSelectTemplate(tpl); onClose(); }}
                      >
                        Use
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={`Edit ${tpl.name}`}
                      className="w-7 h-7 inline-flex items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100"
                      onClick={() => startEdit(tpl)}
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${tpl.name}`}
                      disabled={busy}
                      className="w-7 h-7 inline-flex items-center justify-center rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50"
                      onClick={() => handleDelete(tpl)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Modal>
  );
}
