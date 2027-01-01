import { create } from "zustand";

/**
 * A transient "scroll to + highlight this line" request for a workspace-file
 * preview tile.
 *
 * A repeated request increments the nonce while the entry is pending so
 * even the same line and column trigger a reveal. New entries start at 1.
 */
export interface WorkspaceFileRevealTarget {
  /** 1-based line to scroll into view and highlight. */
  readonly line: number;
  /** 1-based column parsed off the link, carried for parity (unused today). */
  readonly col: number | null;
  /** Bumped on every `setRevealTarget` so a same-value re-click re-fires. */
  readonly nonce: number;
}

interface WorkspaceFileRevealState {
  /**
   * openTile reuses an existing preview within a view, discarding the
   * click-time instance id. Pair the content id with the view tab id so
   * other previews of the same file stay put.
   */
  readonly targetsByKey: Readonly<
    Record<string, WorkspaceFileRevealTarget | undefined>
  >;
}

/**
 * Failed previews may never mount to consume requests. Bound the map even
 * if their cleanup never runs.
 */
const MAX_REVEAL_TARGETS = 64;

/**
 * The NUL separator can appear in neither a tab id (uuid) nor a content id
 * (`workspace-file:` path token), so the composite key is unambiguous.
 */
function revealKey(viewTabId: string, contentId: string): string {
  return `${viewTabId}\u0000${contentId}`;
}

export const useWorkspaceFileRevealStore = create<WorkspaceFileRevealState>(
  () => ({
    targetsByKey: {},
  }),
);

/**
 * Records a reveal request for a `(viewTabId, contentId)` pair. Call this
 * IMMEDIATELY BEFORE opening/focusing the tile so the channel entry is present
 * by the time the (possibly new) tile mounts and reads it. The line is
 * transient and never persisted - it is consumed on reveal and gone on reload.
 *
 * Use the same viewTabId as openTilePreviewInTab.
 */
export function setWorkspaceFileRevealTarget(
  viewTabId: string,
  contentId: string,
  line: number,
  col: number | null,
): void {
  const key = revealKey(viewTabId, contentId);
  useWorkspaceFileRevealStore.setState((state) => {
    const previous = state.targetsByKey[key];
    const nonce = previous === undefined ? 1 : previous.nonce + 1;
    // Drop any existing entry first so the fresh write lands at the END of the
    // insertion order: the cap evicts the OLDEST keys, never the target we just
    // wrote for an imminent open.
    const { [key]: _previous, ...rest } = state.targetsByKey;
    return {
      targetsByKey: capRevealTargets({ ...rest, [key]: { line, col, nonce } }),
    };
  });
}

/**
 * Clear after scrolling or when a dead tile, error or empty result prevents
 * the preview from mounting. Otherwise remounting can replay a stale reveal.
 */
export function clearWorkspaceFileRevealTarget(
  viewTabId: string,
  contentId: string,
): void {
  const key = revealKey(viewTabId, contentId);
  useWorkspaceFileRevealStore.setState((state) => {
    if (state.targetsByKey[key] === undefined) return state;
    const { [key]: _removed, ...rest } = state.targetsByKey;
    return { targetsByKey: rest };
  });
}

/** Subscribe to this tile alone so unrelated reveals skip re-rendering. */
export function useWorkspaceFileRevealTarget(
  viewTabId: string,
  contentId: string,
): WorkspaceFileRevealTarget | null {
  const key = revealKey(viewTabId, contentId);
  return useWorkspaceFileRevealStore(
    (state) => state.targetsByKey[key] ?? null,
  );
}

/**
 * Keeps the most-recently-written `MAX_REVEAL_TARGETS` entries. Object key order
 * is insertion order, so the oldest keys sit at the front and are dropped first.
 */
function capRevealTargets(
  targets: Record<string, WorkspaceFileRevealTarget | undefined>,
): Record<string, WorkspaceFileRevealTarget | undefined> {
  const keys = Object.keys(targets);
  if (keys.length <= MAX_REVEAL_TARGETS) return targets;
  const keep = keys.slice(keys.length - MAX_REVEAL_TARGETS);
  return Object.fromEntries(keep.map((key) => [key, targets[key]]));
}
