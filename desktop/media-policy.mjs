// The main window must be on the configured site; Electron may provide the
// requesting origin alone, so compare origins separately from the page path.
export function mediaTypeForRequest({ permission, requestingUrl, mainUrl, configuredSite, mediaTypes, isMainFrame, sameContents }) {
  if (permission !== 'media' || isMainFrame === false || !sameContents || mediaTypes?.length !== 1 || !['audio','video'].includes(mediaTypes[0])) return null;
  try {
    const expected = new URL(configuredSite + '/');
    const page = new URL(mainUrl);
    const requesting = new URL(requestingUrl);
    if (page.origin !== expected.origin || !page.pathname.startsWith(expected.pathname) || requesting.origin !== expected.origin) return null;
    return mediaTypes[0];
  } catch { return null; }
}
