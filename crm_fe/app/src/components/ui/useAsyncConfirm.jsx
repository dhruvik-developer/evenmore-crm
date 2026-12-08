import { useCallback, useEffect, useRef, useState } from 'react';
import Modal from './Modal';

/**
 * Promise-based replacement for the browser's `window.confirm()` / `window.prompt()`,
 * drawn with the app's Modal.
 *
 *   const { confirm, prompt, dialog } = useAsyncConfirm();
 *   if (!(await confirm({ title: 'Convert?', message: '…' }))) return;
 *   const reason = await prompt({ title: 'Cancel', label: 'Reason', required: true });
 *   …
 *   return <>{page}{dialog}</>;
 *
 * `confirm` resolves true/false; `prompt` resolves the trimmed text, or null on cancel
 * (an optional, empty field resolves ''). `optionalHint` labels the field "(optional)".
 * This is the app's only confirm/prompt dialog: use it instead of `window.confirm`.
 */
export function useAsyncConfirm() {
  const [state, setState] = useState(null);
  const [value, setValue] = useState('');
  const resolver = useRef(null);

  const open = useCallback((kind, opts) => new Promise((resolve) => {
    resolver.current = resolve;
    setValue(opts?.defaultValue || '');
    setState({ kind, ...(opts || {}) });
  }), []);

  const confirm = useCallback((opts) => open('confirm', opts), [open]);
  const prompt = useCallback((opts) => open('prompt', opts), [open]);

  const close = (result) => {
    const r = resolver.current;
    resolver.current = null;
    setState(null);
    r?.(result);
  };

  const isPrompt = state?.kind === 'prompt';
  const blocked = isPrompt && state?.required && !value.trim();
  const onOk = () => {
    if (blocked) return;
    close(isPrompt ? value.trim() : true);
  };

  const dialog = (
    <Modal
      isOpen={Boolean(state)}
      onClose={() => close(isPrompt ? null : false)}
      title={state?.title || 'Please confirm'}
      footer={(
        <>
          {!state?.hideCancel && (
            <button type="button" className="btn-outline h-9 px-4 rounded-xl text-xs font-semibold cursor-pointer" onClick={() => close(isPrompt ? null : false)}>
              {state?.cancelLabel || 'Cancel'}
            </button>
          )}
          <button
            type="button"
            className={`${state?.danger ? 'btn-danger' : 'btn-primary'} h-9 px-4 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-50`}
            disabled={blocked}
            onClick={onOk}
            data-test="confirm-dialog-ok"
          >
            {state?.confirmLabel || 'Confirm'}
          </button>
        </>
      )}
    >
      {state?.message && (
        <p className="text-[13px] text-slate-600 whitespace-pre-line break-words">{state.message}</p>
      )}
      {isPrompt && (
        <div className="mt-3">
          {state?.label && <label className="block text-xs font-semibold text-slate-700 mb-1">{state.label}{state?.required ? ' *' : (state?.optionalHint ? ' (optional)' : '')}</label>}
          <textarea
            autoFocus
            rows={3}
            className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400"
            value={value}
            placeholder={state?.placeholder || ''}
            onChange={(e) => setValue(e.target.value)}
          />
          {blocked && <p className="text-[11px] text-red-600 mt-1">{state?.requiredMessage || 'This is required.'}</p>}
        </div>
      )}
    </Modal>
  );

  return { confirm, prompt, dialog };
}

/*
 * App-wide dialogs for code outside a component (context actions, services):
 * `appConfirm(opts)` resolves true/false and `appAlert(opts)` resolves once
 * dismissed. They draw through <AppDialogHost/>, mounted once in MainLayout.
 */
const hostListeners = new Set();

function openOnHost(opts) {
  const [listener] = hostListeners;
  if (!listener) return Promise.resolve(false);
  return listener(opts);
}

export function appConfirm(opts) {
  return openOnHost({ ...(opts || {}) });
}

export function appAlert(opts) {
  const o = typeof opts === 'string' ? { message: opts } : (opts || {});
  return openOnHost({ title: 'Notice', confirmLabel: 'OK', hideCancel: true, ...o }).then(() => undefined);
}

export function AppDialogHost() {
  const { confirm, dialog } = useAsyncConfirm();
  useEffect(() => {
    hostListeners.add(confirm);
    return () => { hostListeners.delete(confirm); };
  }, [confirm]);
  return dialog;
}

export default useAsyncConfirm;
