import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type { PageFindReport } from "@/lib/sandbox/page-find-prelude";
import type { TileKindId } from "@/stores/epics/canvas/tile-kinds";
import type {
  TileFindAdapter,
  TileFindCapability,
  TileFindInput,
  TileFindStateSnapshot,
} from "@/stores/tile-find";

/**
 * What the adapter searches: a page in its sandboxed frame, or a document
 * whose viewer answers the same commands.
 */
export type SearchablePage = Pick<SandboxBridgeHost, "find" | "onFindReport">;

/** Searches the page or document a tile shows. */
export interface PageFindAdapter extends TileFindAdapter {
  /**
   * Takes the page now on show, and returns the way to let it go. An open
   * search goes on in it with the same words. A page shown again under the
   * `pageId` it had is still where the reader left it, so it keeps its current
   * match and does not scroll. `onHitShown` hears where in the page a hit was
   * brought into view, for a frame that is scrolled from outside.
   */
  readonly showPage: (
    bridge: SearchablePage,
    pageId: string,
    onHitShown: ((shownAt: number) => void) | null,
  ) => () => void;
}

const FIND_ONLY: ReadonlySet<TileFindCapability> = new Set<TileFindCapability>([
  "find",
]);

function idleSnapshot(requestId: number): TileFindStateSnapshot {
  return {
    requestId,
    status: "idle",
    capabilities: FIND_ONLY,
    query: "",
    matchCase: false,
    replaceText: "",
    current: 0,
    total: 0,
    coverageMessage: null,
    errorMessage: null,
    activeUnitId: null,
    exactHighlight: "none",
  };
}

export function createPageFindAdapter(args: {
  readonly tileInstanceId: string;
  readonly tileKind: TileKindId;
}): PageFindAdapter {
  const listeners = new Set<() => void>();
  let snapshot = idleSnapshot(0);
  let openSearch: TileFindInput | null = null;
  let page: SearchablePage | null = null;
  let shownPageId: string | null = null;

  const publish = (next: TileFindStateSnapshot): void => {
    snapshot = next;
    listeners.forEach((listener) => listener());
  };

  const receive = (
    report: PageFindReport,
    onHitShown: ((shownAt: number) => void) | null,
  ): void => {
    if (openSearch === null || report.requestId !== openSearch.requestId)
      return;
    publish({
      ...idleSnapshot(report.requestId),
      status: "ready",
      query: openSearch.query,
      matchCase: openSearch.matchCase,
      current: report.current,
      total: report.total,
      exactHighlight: report.total === 0 ? "none" : "painted",
    });
    if (report.shownAt !== null) onHitShown?.(report.shownAt);
  };

  const endSearch = (requestId: number): void => {
    openSearch = null;
    page?.find({ kind: "clear" });
    publish(idleSnapshot(requestId));
  };

  const step = (direction: 1 | -1): void => {
    if (openSearch !== null) page?.find({ kind: "step", direction });
  };

  return {
    tileInstanceId: args.tileInstanceId,
    tileKind: args.tileKind,
    replace: null,
    searchesOnReopen: true,
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    search: (input) => {
      if (input.query.length === 0) {
        endSearch(input.requestId);
        return;
      }
      openSearch = input;
      if (page === null) {
        publish({ ...idleSnapshot(input.requestId), status: "searching" });
        return;
      }
      page.find({ kind: "search", ...input, resumeAt: null });
      // The page answers a moment later. Until then the bar keeps its last
      // reading, so its words do not flicker on every key.
      publish({ ...snapshot, requestId: input.requestId });
    },
    next: () => step(1),
    previous: () => step(-1),
    clear: () => endSearch(snapshot.requestId),
    showPage: (bridge, pageId, onHitShown) => {
      const stopListening = bridge.onFindReport((report) =>
        receive(report, onHitShown),
      );
      page = bridge;
      if (openSearch !== null) {
        // The reading in hand can still be the one for the words before these.
        const isReadingCurrent =
          snapshot.query === openSearch.query &&
          snapshot.matchCase === openSearch.matchCase;
        bridge.find({
          kind: "search",
          ...openSearch,
          resumeAt:
            pageId === shownPageId && isReadingCurrent
              ? snapshot.current
              : null,
        });
      }
      shownPageId = pageId;
      return () => {
        stopListening();
        bridge.find({ kind: "clear" });
        page = null;
      };
    },
  };
}
