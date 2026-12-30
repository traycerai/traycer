import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  EPIC_INDEX_MAX_ROWS_PER_RANGE,
  type EpicIndexLevelKey,
  type EpicIndexPosition,
  type EpicIndexSort,
} from "@traycer/protocol/host/epic/index-subscribe";
import {
  readAheadPageRows,
  readerMovement,
  type ReaderPosition,
} from "@/lib/windowing/read-ahead";
import {
  useActiveEpicArtifactId,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import {
  clearSidebarNodeRevealRequest,
  useSidebarNodeRevealRequest,
  type SidebarNodeRevealRequest,
} from "@/stores/epics/sidebar-node-reveal-store";
import {
  STARTING_LEAD_ROWS,
  STARTING_PAGE_ROWS,
} from "./artifact-index-page-plan";
import {
  pageTreeLevels,
  pageTreeRowAt,
  planArtifactPageWindows,
} from "./artifact-page-layout";
import {
  artifactIndexTreeIndexOfLevelOffset,
  layoutArtifactIndexTree,
  TASK_ROOT,
  type ArtifactIndexTreeLayout,
  type ArtifactIndexTreeView,
} from "./artifact-index-tree";
import { canonicalIndexLevelKey } from "./artifact-index-store";
import {
  emptyArtifactPageCache,
  type ArtifactPageCache,
} from "./artifact-page-cache";
import type { IndexLevelWindow } from "./artifact-index-session";
import { NO_INDEX_WRITES } from "./index-write-overlay";
import type {
  ArtifactPageSession,
  ArtifactPageState,
} from "./artifact-page-session";
import type { ArtifactIndexTree } from "./use-artifact-index-tree";

const DETACHED: ArtifactPageState = {
  scope: null,
  deletions: 0,
  cache: emptyArtifactPageCache(),
  status: "detached",
  replyTime: null,
  landingReadExhausted: false,
};
const readDetached = () => DETACHED;
const noSubscription = () => () => undefined;
const NO_ROWS: readonly string[] = [];

export interface PagedSidebarReveal {
  readonly request: SidebarNodeRevealRequest;
  readonly level: EpicIndexLevelKey;
  readonly offset: number;
  readonly ready: boolean;
}

export interface PagedSidebarTree {
  readonly tree: ArtifactIndexTree;
  readonly reveal: PagedSidebarReveal | null;
  readonly unreachable: SidebarNodeRevealRequest | null;
  readonly cancelRevealOnScroll: () => void;
  readonly status: ArtifactPageState["status"];
}

export function useArtifactPageTree(
  pages: ArtifactPageSession | null,
  view: ArtifactIndexTreeView,
  tabId: string,
  expand: (position: EpicIndexPosition) => void,
): PagedSidebarTree {
  const { cache, replyTime, status, scope } = useSyncExternalStore(
    pages?.store.subscribe ?? noSubscription,
    pages?.store.getState ?? readDetached,
  );
  // The viewport drives demand without publishing another rendered tree.
  const viewport = useRef<IndexLevelWindow | null>(null);
  const planWindow = useRef<(window: IndexLevelWindow | null) => void>(
    () => undefined,
  );
  const [heldRows, setHeldRows] = useState(NO_ROWS);
  const [owner] = useState(() => Symbol());
  const positions = useRef<readonly ReaderPosition[]>([]);
  const pageRows = useRef(STARTING_PAGE_ROWS);

  const setWindow = useCallback((window: IndexLevelWindow | null) => {
    const previous = viewport.current;
    if (previous?.start === window?.start && previous?.end === window?.end)
      return;
    viewport.current = window;
    planWindow.current(window);
  }, []);
  const holdRows = useCallback((keys: readonly string[]) => {
    setHeldRows((previous) =>
      previous.length === keys.length &&
      previous.every((key, i) => key === keys[i])
        ? previous
        : keys,
    );
  }, []);

  const { levels: heldLevels, revision } = cache;
  const { sort } = view;
  const { levels, anchorSlots } = useMemo(
    () => pageTreeLevels({ levels: heldLevels, revision }, sort),
    [heldLevels, revision, sort],
  );
  const servedLayout = useMemo(
    () =>
      layoutArtifactIndexTree(
        levels,
        { ...view, writes: NO_INDEX_WRITES, heldRowsInteractable: true },
        TASK_ROOT,
      ),
    [levels, view],
  );
  const layout = useMemo(
    () =>
      view.writes.overlay.size === 0 &&
      view.writes.deletedIds.size === 0 &&
      view.writes.created.size === 0
        ? servedLayout
        : layoutArtifactIndexTree(
            levels,
            { ...view, heldRowsInteractable: true },
            TASK_ROOT,
          ),
    [levels, servedLayout, view],
  );
  const { target, found, reveal, unreachable, cancelRevealOnScroll } =
    usePagedSidebarReveal({
      cache,
      attachment: scope?.serial ?? null,
      servedLayout,
      tabId,
      sort,
      expand,
    });
  const revealingViewport = reveal !== null;

  useEffect(() => {
    if (pages === null) return;
    return () => pages.setViewportDemand(owner, null);
  }, [owner, pages]);

  const planViewport = useCallback(
    (window: IndexLevelWindow | null) => {
      if (pages === null) return;
      if (status === "detached") {
        positions.current = [];
        pageRows.current = STARTING_PAGE_ROWS;
      }
      // Moving to a requested reveal does not measure the reader's scrolling.
      if (revealingViewport) positions.current = [];
      const now = performance.now();
      const previous = positions.current.at(-1);
      if (
        window !== null &&
        (previous?.start !== window.start || previous.end !== window.end)
      )
        positions.current = [...positions.current, { ...window, at: now }];
      const movement = readerMovement(
        positions.current,
        now,
        replyTime?.ms ?? null,
      );
      positions.current = movement.kept;
      pageRows.current = Math.max(
        pageRows.current,
        readAheadPageRows(
          movement.rows,
          STARTING_PAGE_ROWS,
          EPIC_INDEX_MAX_ROWS_PER_RANGE,
        ),
      );
      const viewportRows =
        window === null ? STARTING_LEAD_ROWS : window.end - window.start;
      pages.setViewportDemand(owner, {
        ...planArtifactPageWindows({
          layout,
          window,
          heldRows,
          reveal: found,
          revealViewportRows: revealingViewport ? viewportRows : 0,
          before:
            replyTime === null
              ? STARTING_LEAD_ROWS
              : Math.max(0, -movement.rows),
          after:
            replyTime === null
              ? STARTING_LEAD_ROWS
              : Math.max(0, movement.rows),
          rows: pageRows.current,
        }),
        ids: target === null ? [] : [target],
        ...(target === null ? {} : { reveal: { artifactId: target, sort } }),
      });
    },
    [
      found,
      heldRows,
      layout,
      owner,
      pages,
      replyTime,
      revealingViewport,
      sort,
      status,
      target,
    ],
  );
  useLayoutEffect(() => {
    planWindow.current = planViewport;
  }, [planViewport]);
  useEffect(() => {
    planViewport(viewport.current);
  }, [planViewport]);

  const tree = useMemo<ArtifactIndexTree>(
    () => ({
      layout,
      servedLayout,
      count: layout.root.flatSize,
      rootTotal: layout.rootTotal,
      rowAt: (index) => pageTreeRowAt(layout, anchorSlots, index),
      indexOf: (level, offset) =>
        artifactIndexTreeIndexOfLevelOffset(
          layout,
          canonicalIndexLevelKey(level),
          offset,
        ),
      setWindow,
      holdRows,
    }),
    [anchorSlots, holdRows, layout, servedLayout, setWindow],
  );
  return useMemo(
    () => ({ tree, reveal, unreachable, status, cancelRevealOnScroll }),
    [tree, reveal, unreachable, status, cancelRevealOnScroll],
  );
}

function matchingPageReveal(
  held: ArtifactPageCache["reveal"],
  target: string | null,
  sort: EpicIndexSort,
) {
  if (
    held === null ||
    held.answer.artifactId !== target ||
    held.sort.field !== sort.field ||
    held.sort.direction !== sort.direction
  )
    return null;
  return held.answer;
}

function usePagedSidebarReveal(input: {
  readonly cache: ArtifactPageCache;
  readonly attachment: number | null;
  readonly servedLayout: ArtifactIndexTreeLayout;
  readonly tabId: string;
  readonly sort: EpicIndexSort;
  readonly expand: (position: EpicIndexPosition) => void;
}) {
  const { cache, servedLayout, tabId, sort, expand, attachment } = input;
  const activeId = useActiveEpicArtifactId(tabId);
  const [cancelled, setCancelled] = useState<{
    readonly attachment: number | null;
    readonly activeId: string | null;
  } | null>(null);
  const activeTab = useEpicCanvasStore((state) => state.activeTabId === tabId);
  const request = useSidebarNodeRevealRequest(tabId);
  // Artifacts can be drawn beside Bots with Bots selected in the rail.
  const revealRequest = request?.localChat === false ? request : null;
  const suppressPassive =
    cancelled !== null &&
    cancelled.attachment === attachment &&
    cancelled.activeId === activeId;
  const passive = activeTab && !suppressPassive ? activeId : null;
  const target = revealRequest?.nodeId ?? passive;
  const matched = matchingPageReveal(cache.reveal, target, sort);
  const cancelRevealOnScroll = useCallback(() => {
    if (target === null || (revealRequest === null && matched !== null)) return;
    setCancelled({ attachment, activeId });
    if (revealRequest !== null)
      clearSidebarNodeRevealRequest(tabId, revealRequest.nonce);
  }, [activeId, attachment, matched, revealRequest, tabId, target]);
  const found = matched?.result === "found" ? matched : null;

  useEffect(() => {
    for (const step of found?.steps.slice(1) ?? []) expand(step.position);
  }, [expand, found]);

  const reveal = sidebarReveal(
    revealRequest,
    found?.steps.at(-1),
    sort,
    servedLayout,
  );
  return {
    target,
    found,
    reveal,
    cancelRevealOnScroll,
    unreachable:
      matched === null || matched.result === "found" ? null : revealRequest,
  };
}

function sidebarReveal(
  request: SidebarNodeRevealRequest | null,
  last:
    | { readonly position: EpicIndexPosition; readonly offset: number }
    | undefined,
  sort: EpicIndexSort,
  servedLayout: ArtifactIndexTreeLayout,
): PagedSidebarReveal | null {
  if (request === null || last === undefined) return null;
  const level = { position: last.position, sort };
  const position = servedLayout.currentArtifacts.get(request.nodeId);
  return {
    request,
    level,
    offset: last.offset,
    ready:
      position?.offset === last.offset &&
      position.level === canonicalIndexLevelKey(level),
  };
}
