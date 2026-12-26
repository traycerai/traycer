/** Surface keys, apart from their store: the desktop main process reads them too. */

/**
 * Multi-instance surfaces key by instance; singletons would use a type-level
 * instance id. Sidebar panels (git-diff, file-tree, new-terminal) all use
 * the view tab id — tab ids are uuid-unique app-wide, so a tab that moves
 * windows keeps its pins. `composer` is the landing composer's placement pin,
 * keyed per WINDOW.
 *
 * `new-conversation` is where a task's New bot dialog stages a sandbox.
 * `new-bot` is the pin of that task: the host chosen for its next bot while no
 * draft has taken it, read by the dialog and by the New bot tab. `in-use`
 * holds no surface's choice: each entry says one sandbox carries a sent bot
 * or an unsent draft, so giving up a create never stops it
 * (`stores/host/in-use-sandboxes.ts`).
 */
export type SurfaceKind =
  | "git-diff"
  | "file-tree"
  | "new-terminal"
  | "browsers"
  | "composer"
  | "new-conversation"
  | "new-bot"
  | "in-use";

export const SURFACE_KEY_SEP = "\u001f";

export function surfaceHostKey(kind: SurfaceKind, instanceId: string): string {
  return `${kind}${SURFACE_KEY_SEP}${instanceId}`;
}

/** Whether this is the shared window stage, rather than a named draft's. */
export function isWindowComposerSurfaceKey(surfaceKey: string): boolean {
  return (
    isStartPageSurfaceKey(surfaceKey) &&
    !surfaceKey.startsWith(surfaceHostKey("composer", "draft:"))
  );
}

/** Whether this is a stage of the Start page: the window's or a named draft's. */
export function isStartPageSurfaceKey(surfaceKey: string): boolean {
  return surfaceKey.startsWith(surfaceHostKey("composer", ""));
}
