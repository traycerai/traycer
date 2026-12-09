/**
 * Tracy's first message on a computer an earlier version shared (the host's
 * `already_shared` invitation) carries this link,
 * `environment/retrospective?host=<hostId>`: a path inside the task, so the
 * host's announcement check accepts it. The desktop draws it as the message's
 * one action, Review, which opens that host's retrospective sheet.
 */
const LINK_BASE = "https://task.invalid/task/";
const LINK_PATH = "/task/environment/retrospective";

// `new URL` rather than `URL.canParse`, which is above the phone's WebView
// floor (`clients/mobile/platform-floor.json`).
function parsedUrl(link: string, base: string | undefined): URL | null {
  try {
    return new URL(link, base);
  } catch {
    return null;
  }
}

/** The host a retrospective sheet link names, or null for any other link. */
export function retrospectiveSheetLinkHostId(link: string): string | null {
  const url = parsedUrl(link, LINK_BASE);
  if (url === null || parsedUrl(link, undefined) !== null) return null;
  if (url.pathname !== LINK_PATH) return null;
  const hostId = url.searchParams.get("host") ?? "";
  return hostId.length > 0 ? hostId : null;
}
