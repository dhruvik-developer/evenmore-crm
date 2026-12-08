/**
 * AppSplash — the neutral full-screen placeholder shown while the app does not
 * yet know who is signed in (or is fetching the code for a screen that lives
 * outside the signed-in shell, such as the login page).
 *
 * It deliberately draws nothing that looks like the dashboard: a skeleton of
 * KPI cards and tables here used to flash for signed-out visitors before the
 * redirect to /login (BUG-019).
 */
export function AppSplash({ message = 'Loading…' }) {
  return (
    <div
      className="min-h-screen flex items-center justify-center bg-[var(--page)] text-[var(--muted)]"
      role="status"
      aria-live="polite"
    >
      <div className="flex flex-col items-center gap-3">
        <div className="w-8 h-8 rounded-full border-2 border-[var(--border)] border-t-blue-600 animate-spin" />
        <p className="text-xs font-medium">{message}</p>
      </div>
    </div>
  );
}

export default AppSplash;
