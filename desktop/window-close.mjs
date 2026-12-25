/** Only an interactive close of the last Windows window needs confirmation. */
export function allowWindowClose({ windows, quitting, exitsApp, event, ask }) {
  if (!windows || quitting || !exitsApp) return true;
  // Default to cancel on dialog failure, Escape, or dismissal.
  let confirmed = false;
  try { confirmed = ask() === 1; } catch {}
  if (!confirmed) event.preventDefault();
  return confirmed;
}
