/**
 * Per-`(epicId, artifactId)` cache of `threadAnchor` mark positions in the
 * Tiptap document. Written when a tile editor mounts or its document changes, read by the comment sidebar to (a) sort threads by
 * document order and (b) flag orphans whose anchor mark has been deleted.
 *
 * This split exists because the epic left panel mounts the comment surface but
 * does NOT own the editor - that lives in the tile canvas. A small Zustand
 * pipe is the cheapest way to bridge the two without prop-drilling through
 * the canvas tree, while keeping the `ReportedAnchors` out of TanStack
 * Query (it's purely-derived UI state, not server state).
 *
 * Not persisted - pure ephemeral.
 */
import { create } from "zustand";
import type {
  AnchorPositionMap,
  ReportedAnchors,
} from "@/lib/comments/comment-filter-utils";

export const EMPTY_ANCHOR_POSITION_MAP: ReportedAnchors = {
  positions: new Map(),
};

function compositeKey(epicId: string, artifactId: string): string {
  return `${epicId}::${artifactId}`;
}

interface AnchorPositionsStore {
  readonly mapByKey: Readonly<Record<string, ReportedAnchors>>;
  readonly setForArtifact: (
    epicId: string,
    artifactId: string,
    positions: ReportedAnchors,
  ) => void;
  readonly clearForArtifact: (epicId: string, artifactId: string) => void;
}

export const useAnchorPositionsStore = create<AnchorPositionsStore>((set) => ({
  mapByKey: {},

  setForArtifact: (epicId, artifactId, positions) => {
    set((state) => {
      const key = compositeKey(epicId, artifactId);
      // Skip writes whose positions match the prior snapshot - the tile
      // body recomputes on every editor transaction, but most of those
      // don't touch any threadAnchor mark, so structural equality saves
      // every consumer a re-render. `Object.hasOwn` (vs an index check) is
      // needed because tsconfig leaves `noUncheckedIndexedAccess` off and
      // `Record<string, T>[key]` therefore narrows to `T` directly.
      if (
        Object.hasOwn(state.mapByKey, key) &&
        positionsEqual(state.mapByKey[key], positions)
      ) {
        return {};
      }
      return { mapByKey: { ...state.mapByKey, [key]: positions } };
    });
  },

  clearForArtifact: (epicId, artifactId) => {
    set((state) => {
      const key = compositeKey(epicId, artifactId);
      if (!Object.hasOwn(state.mapByKey, key)) return {};
      const next = { ...state.mapByKey };
      delete next[key];
      return { mapByKey: next };
    });
  },
}));

// Editors of the same artifact can overlap during replacement or in split panes.
const editorReports = new Map<string, Map<symbol, AnchorPositionMap>>();

export function openArtifactAnchorReporter(epicId: string, artifactId: string) {
  const key = compositeKey(epicId, artifactId);
  const reporter = Symbol();
  const reports =
    editorReports.get(key) ?? new Map<symbol, AnchorPositionMap>();
  editorReports.set(key, reports);

  return {
    report(positions: AnchorPositionMap): void {
      // Most recent report wins, matching the existing publication order.
      reports.delete(reporter);
      reports.set(reporter, positions);
      useAnchorPositionsStore
        .getState()
        .setForArtifact(epicId, artifactId, positions);
    },
    close(): void {
      if (!reports.delete(reporter)) return;

      const store = useAnchorPositionsStore.getState();
      const latest = Array.from(reports.values()).at(-1);
      if (latest !== undefined) {
        store.setForArtifact(epicId, artifactId, latest);
      } else {
        editorReports.delete(key);
        store.clearForArtifact(epicId, artifactId);
      }
    },
  };
}

export function useArtifactAnchorPositions(
  epicId: string,
  artifactId: string,
): ReportedAnchors {
  return useAnchorPositionsStore(
    (s) =>
      s.mapByKey[compositeKey(epicId, artifactId)] ?? EMPTY_ANCHOR_POSITION_MAP,
  );
}

const NONE_UNREAD: ReadonlySet<string> = new Set();

function positionsEqual(a: ReportedAnchors, b: ReportedAnchors): boolean {
  const { unread: before = NONE_UNREAD } = a;
  const { unread: after = NONE_UNREAD } = b;
  if (before.size !== after.size) return false;
  if ([...before].some((threadId) => !after.has(threadId))) return false;
  if (a.positions === b.positions) return true;
  if (a.positions.size !== b.positions.size) return false;
  for (const [threadId, pos] of a.positions) {
    if (b.positions.get(threadId) !== pos) return false;
  }
  return true;
}
