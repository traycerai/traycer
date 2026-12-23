/** Surface keys, apart from their store: the desktop main process reads them too. */

/**
 * Multi-instance surfaces key by instance; singletons would use a type-level
 * instance id. Sidebar panels (git-diff, file-tree, new-terminal) all use
 * the view tab id — tab ids are uuid-unique app-wide, so a tab that moves
 * windows keeps its pins. `composer` is the landing composer's placement pin,
 * keyed per WINDOW. `new-conversation` is the in-Epic
 * new-conversation modal's placement pin, keyed per EPIC: it is that Epic's
 * "last created chat's host" memory (recorded on every create, and by its
 * picker), the host analogue of the per-Epic model memory the modal already
 * keeps - see `useEpicConversationPlacement`.
 */
export type SurfaceKind =
  | "git-diff"
  | "file-tree"
  | "new-terminal"
  | "browsers"
  | "composer"
  | "new-conversation";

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
