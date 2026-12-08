/**
 * Copies text to the clipboard.
 * Supports modern Clipboard API (HTTPS / localhost) and falls back to
 * document.execCommand('copy') for plain HTTP deployments or older browsers.
 *
 * @param {string} text - The text to copy
 * @returns {Promise<boolean>} - Returns true if copied successfully, false otherwise
 */
export async function copyToClipboard(text) {
  if (text === null || text === undefined) {
    return false;
  }
  const str = String(text);

  // Modern Async Clipboard API - works in secure contexts (HTTPS / localhost)
  if (typeof window !== 'undefined' && window.isSecureContext && navigator?.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(str);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }

  // Fallback using execCommand('copy') for non-secure HTTP contexts or when Clipboard API fails
  if (typeof document !== 'undefined') {
    try {
      const textArea = document.createElement('textarea');
      textArea.value = str;
      textArea.setAttribute('readonly', '');
      textArea.style.position = 'fixed';
      textArea.style.top = '0';
      textArea.style.left = '-9999px';
      textArea.style.width = '2em';
      textArea.style.height = '2em';
      textArea.style.padding = '0';
      textArea.style.border = 'none';
      textArea.style.outline = 'none';
      textArea.style.boxShadow = 'none';
      textArea.style.background = 'transparent';
      textArea.style.opacity = '0';

      document.body.appendChild(textArea);
      textArea.focus();
      textArea.select();
      textArea.setSelectionRange(0, str.length);

      const successful = document.execCommand('copy');
      document.body.removeChild(textArea);
      if (successful) {
        return true;
      }
    } catch {
      // execCommand failed
    }
  }

  return false;
}
