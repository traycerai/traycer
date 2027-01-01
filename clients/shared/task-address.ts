/** A task and, when the address names one, a tab of the window that made it. */
interface TaskAddress {
  readonly epicId: string;
  readonly tabId: string | null;
}

const TASK_PATH_RE = /^\/task\/([^/]+)(?:\/([^/]+))?\/?$/;
/** The address older builds made, still in bookmarks and saved windows. */
const OLD_TASK_PATH_RE = /^\/epics\/([^/]+)\/([^/]+)\/?$/;

/** The pathname of a task, or of one tab of it. */
export function taskAddressPath(epicId: string, tabId: string | null): string {
  const taskPath = `/task/${encodeURIComponent(epicId)}`;
  return tabId === null ? taskPath : `${taskPath}/${encodeURIComponent(tabId)}`;
}

/** The task address `pathname` holds, in either shape, or `null`. */
export function readTaskAddress(pathname: string): TaskAddress | null {
  const match = TASK_PATH_RE.exec(pathname) ?? OLD_TASK_PATH_RE.exec(pathname);
  if (match === null) return null;
  const tabId = match.at(2);
  try {
    return {
      epicId: decodeURIComponent(match[1]),
      tabId: tabId === undefined ? null : decodeURIComponent(tabId),
    };
  } catch {
    return null;
  }
}

/** `href` with an old task address in today's shape; any other unchanged. */
export function updateTaskAddress(href: string): string {
  return href.replace(
    /^\/epics\/([^/?#]+)\/([^/?#]+)\/?(?=[?#]|$)/,
    "/task/$1/$2",
  );
}
