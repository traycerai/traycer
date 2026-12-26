import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import type { EpicIndexLevelKey } from "@traycer/protocol/host/epic/index-subscribe";
import type {
  ArtifactIndexSession,
  IndexLevelHold,
  IndexLevelWindow,
} from "./artifact-index-session";
import {
  INITIAL_ARTIFACT_INDEX_STATE,
  canonicalIndexLevelKey,
  type ArtifactIndexState,
} from "./artifact-index-store";
import {
  artifactIndexTreeAnchors,
  artifactIndexTreeIndexOfLevelOffset,
  artifactIndexTreeLevelWindows,
  artifactIndexTreeRowAt,
  layoutArtifactIndexTree,
  type ArtifactIndexTreeLayout,
  type ArtifactIndexTreeStart,
  type ArtifactIndexTreeRow,
  type ArtifactIndexTreeView,
} from "./artifact-index-tree";
import { NO_INDEX_WRITES } from "./index-write-overlay";

/** A reader's flattened tree over the index lane. */
export interface ArtifactIndexTree {
  /** The tree as drawn, with this device's writes in flight. */
  readonly layout: ArtifactIndexTreeLayout;
  /**
   * The tree as the lane serves it, with no write drawn: what a selection,
   * an export and every authority check read. `layout` itself while no write
   * is in flight.
   */
  readonly servedLayout: ArtifactIndexTreeLayout;
  /** Rows laid out: every offset of the first level and of each expanded level spliced in. */
  readonly count: number;
  /** The first level's total as the lane stated it, `null` before it states one. */
  readonly rootTotal: number | null;
  /** The row at an index, `null` past the end. */
  rowAt(index: number): ArtifactIndexTreeRow | null;
  /**
   * The row index of a level's offset as the lane counts it (a `locate`
   * answer's), `null` where that level is not laid out or the row is not
   * drawn.
   */
  indexOf(level: EpicIndexLevelKey, offset: number): number | null;
  /**
   * The row indexes the reader draws, end exclusive, or `null` when it draws
   * none: each laid-out level is read around its part of them, and the rest
   * are held for their totals alone.
   */
  readonly setWindow: (window: IndexLevelWindow | null) => void;
}

const NO_SUBSCRIPTION = (): (() => void) => () => undefined;
const NO_LEVELS = (): ArtifactIndexState["levels"] =>
  INITIAL_ARTIFACT_INDEX_STATE.levels;

/**
 * Point each held level at its part of `window`, or at nothing when the
 * window draws none of its rows.
 */
function applyLevelWindows(
  holds: ReadonlyMap<string, IndexLevelHold>,
  layout: ArtifactIndexTreeLayout,
  window: IndexLevelWindow | null,
): void {
  const windows =
    window === null
      ? new Map<string, IndexLevelWindow>()
      : artifactIndexTreeLevelWindows(layout, window.start, window.end);
  for (const [canonicalKey, hold] of holds) {
    hold.setWindow(windows.get(canonicalKey) ?? null);
  }
}

/**
 * A reader's tree over the index lane from `start`, flattened for a windowed
 * list, holding the level it starts at and every level an expanded, loaded
 * row opens while it is mounted. `view`'s sort and expansion, and `start`,
 * are compared by reference: keep them stable while they do not change.
 *
 * Readers: the sidebar's artifact tree on the index lane and the phone
 * switcher's artifact list, each from the task root with its own expansion,
 * and the child index under an artifact's body, from that artifact.
 *
 * While `view.withheld` it asks the lane for nothing: the levels and windows
 * it holds stay as they are, and follow the list again once it ends.
 */
export function useArtifactIndexTree(
  session: ArtifactIndexSession | null,
  view: ArtifactIndexTreeView & { readonly withheld?: boolean },
  start: ArtifactIndexTreeStart,
): ArtifactIndexTree {
  const { sort, expanded, pendingCreates, acknowledgedCreates, writes } = view;
  // The levels alone: a pin or a connection status that moves leaves them,
  // and the layout, as they were.
  const levels = useSyncExternalStore(
    session === null ? NO_SUBSCRIPTION : session.store.subscribe,
    session === null ? NO_LEVELS : () => session.store.getState().levels,
  );
  const servedView = useMemo<ArtifactIndexTreeView>(
    () => ({
      sort,
      expanded,
      ...(pendingCreates === undefined ? {} : { pendingCreates }),
      ...(acknowledgedCreates === undefined ? {} : { acknowledgedCreates }),
      writes: NO_INDEX_WRITES,
    }),
    [sort, expanded, pendingCreates, acknowledgedCreates],
  );
  const servedLayout = useMemo(
    () => layoutArtifactIndexTree(levels, servedView, start),
    [levels, servedView, start],
  );
  const layout = useMemo(
    () =>
      writes.overlay.size === 0
        ? servedLayout
        : layoutArtifactIndexTree(levels, { ...servedView, writes }, start),
    [servedLayout, levels, servedView, writes, start],
  );
  const holds = useRef(new Map<string, IndexLevelHold>());
  const drawnWindow = useRef<IndexLevelWindow | null>(null);
  const latestLayout = useRef(layout);
  const withheld = view.withheld === true;
  const holdsStay = useRef(withheld);

  // Released with the session they came from, before the next one's holds.
  useEffect(() => {
    const held = holds.current;
    return () => {
      for (const hold of held.values()) hold.release();
      held.clear();
    };
  }, [session]);

  useEffect(() => {
    latestLayout.current = layout;
    holdsStay.current = withheld;
    if (session === null || withheld) return;
    const held = holds.current;
    for (const [canonicalKey, laid] of layout.levels) {
      if (!held.has(canonicalKey)) {
        held.set(canonicalKey, session.holdLevel(laid.level.key));
      }
    }
    for (const [canonicalKey, hold] of [...held]) {
      if (layout.levels.has(canonicalKey)) continue;
      hold.release();
      held.delete(canonicalKey);
    }
    for (const [canonicalKey, offsets] of artifactIndexTreeAnchors(layout)) {
      held.get(canonicalKey)?.setAnchors(offsets);
    }
    applyLevelWindows(held, layout, drawnWindow.current);
  }, [session, layout, withheld]);

  const setWindow = useCallback((window: IndexLevelWindow | null): void => {
    drawnWindow.current = window;
    if (holdsStay.current) return;
    applyLevelWindows(holds.current, latestLayout.current, window);
  }, []);

  return useMemo(
    () => ({
      layout,
      servedLayout,
      count: layout.root.flatSize,
      rootTotal: layout.rootTotal,
      rowAt: (index: number) => artifactIndexTreeRowAt(layout, index),
      indexOf: (level: EpicIndexLevelKey, offset: number) =>
        artifactIndexTreeIndexOfLevelOffset(
          layout,
          canonicalIndexLevelKey(level),
          offset,
        ),
      setWindow,
    }),
    [layout, servedLayout, setWindow],
  );
}
