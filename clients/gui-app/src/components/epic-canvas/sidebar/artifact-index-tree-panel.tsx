import { useEpicStore } from "@/hooks/use-epic-store";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import type {
  EpicIndexPinnedRow,
  EpicIndexPosition,
} from "@traycer/protocol/host/epic/index-subscribe";
import {
  OverlayAnchorHoldContext,
  registerOverlayAnchor,
} from "@/components/ui/overlay-anchor-hold";
import { Skeleton } from "@/components/ui/skeleton";
import { isEditableRole } from "@/lib/epic-permissions";
import {
  useEpicConnectionStatus,
  useEpicPermissionRole,
} from "@/lib/epic-selectors";
import {
  indexArtifactFileViewer,
  indexArtifactStatus,
} from "@/stores/epics/artifact-index/pinned-artifact";
import { epicIndexSelectionPositionKey } from "@traycer/protocol/host/epic/index-questions";
import { isArtifactIndexRowSelected } from "@/stores/epics/artifact-index/artifact-index-selection";
import { canonicalIndexLevelKey } from "@/stores/epics/artifact-index/artifact-index-store";
import { pinnedPosition } from "@/stores/epics/artifact-index/index-write-overlay";
import {
  artifactIndexTreeIndexOf,
  type ArtifactIndexTreeRow,
} from "@/stores/epics/artifact-index/artifact-index-tree";
import type {
  ArtifactIndexSession,
  IndexLevelHold,
  IndexLevelWindow,
} from "@/stores/epics/artifact-index/artifact-index-session";
import {
  usePanelHeaderSearchOpen,
  usePanelHeaderSearchStore,
} from "@/stores/epics/panel-header-search-store";
import { ArtifactPanelSearchShell } from "./epic-sidebar-artifact-search";
import {
  ArtifactFolderRow,
  ArtifactSidebarRow,
  EmptyArtifacts,
  PendingCreateRow,
} from "./epic-sidebar-artifact-tree";
import {
  useSidebarArtifactIndexTree,
  type SidebarIndexTree,
} from "./artifact-index-selection-context";
import {
  completeArtifactIndexReveal,
  revealOffsetStatus,
  useArtifactIndexReveal,
} from "./use-artifact-index-reveal";
import { revealSidebarNode } from "./epic-sidebar-tree-shared";

const ROW_REM = 1.75;
const OVERSCAN = 8;
const EMPTY_WINDOW = { start: 0, end: OVERSCAN };
const AREA_SELECTOR = '[data-testid="epic-artifact-tree-region"]';

function useTreeWindow(
  region: RefObject<HTMLDivElement | null>,
  count: number,
): IndexLevelWindow {
  const [window, setWindow] = useState<IndexLevelWindow>(EMPTY_WINDOW);
  useLayoutEffect(() => {
    const list = region.current;
    const area = list?.closest<HTMLElement>(AREA_SELECTOR);
    if (list === null || area === undefined || area === null) return;
    const update = (): void => {
      const measure = list.getBoundingClientRect();
      if (measure.height === 0 || area.clientHeight === 0) return;
      const top = area.getBoundingClientRect().top - measure.top;
      const rowHeight = measure.height / count;
      const start = Math.max(0, Math.floor(top / rowHeight) - OVERSCAN);
      const end = Math.min(
        count,
        Math.ceil((top + area.clientHeight) / rowHeight) + OVERSCAN,
      );
      setWindow((previous) =>
        previous.start === start && previous.end === end
          ? previous
          : { start, end },
      );
    };
    update();
    const resize = new ResizeObserver(update);
    resize.observe(area);
    resize.observe(list);
    area.addEventListener("scroll", update, { passive: true });
    return () => {
      resize.disconnect();
      area.removeEventListener("scroll", update);
    };
  }, [region, count]);
  return window;
}

export function ArtifactIndexTreePanelBody(props: {
  readonly epicId: string;
  readonly tabId: string;
}) {
  const index = useSidebarArtifactIndexTree();
  if (index === null) return null;
  const { outstandingCreateCount } = index;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {outstandingCreateCount > 0 ? (
        <div
          role="status"
          data-testid="epic-sidebar-create-progress"
          className="shrink-0 px-2 py-1 text-ui-xs text-muted-foreground"
        >
          {outstandingCreateCount === 1
            ? "Creating artifact…"
            : "Creating artifacts…"}
        </div>
      ) : null}
      <ArtifactPanelSearchShell epicId={props.epicId} tabId={props.tabId}>
        <IndexTreeViewport index={index} tabId={props.tabId} />
      </ArtifactPanelSearchShell>
    </div>
  );
}

interface RowAnchor {
  readonly session: ArtifactIndexSession;
  readonly hold: IndexLevelHold;
  readonly offset: number;
}

function IndexViewportRow(props: {
  readonly index: SidebarIndexTree;
  readonly tabId: string;
  readonly row: ArtifactIndexTreeRow;
  readonly offset: number;
  readonly pinMount: (rowKey: string) => () => void;
}) {
  const { index, row, offset, pinMount } = props;
  const { tree, session } = index;
  const ref = useRef<HTMLDivElement>(null);
  const leases = useRef(0);
  const anchor = useRef<RowAnchor | null>(null);
  const focusHold = useRef<(() => void) | null>(null);
  const placement = useRef(tree.layout);
  const key = row.key;
  const syncAnchor = useCallback(() => {
    const previous = anchor.current;
    const picked =
      leases.current > 0 ? placement.current.loadedByKey.get(key) : undefined;
    const level =
      picked === undefined
        ? undefined
        : placement.current.levels.get(picked.level)?.level.key;
    if (level === undefined || picked === undefined) {
      previous?.hold.release();
      anchor.current = null;
      return;
    }
    if (
      previous?.session === session &&
      previous.hold.canonicalKey === picked.level
    ) {
      if (previous.offset === picked.offset) return;
      previous.hold.setAnchors([picked.offset]);
      anchor.current = { ...previous, offset: picked.offset };
      return;
    }
    const hold = session.holdLevel(level);
    hold.setAnchors([picked.offset]);
    previous?.hold.release();
    anchor.current = { session, hold, offset: picked.offset };
  }, [key, session]);
  useLayoutEffect(() => {
    placement.current = tree.layout;
    syncAnchor();
  }, [syncAnchor, tree.layout]);
  const hold = useCallback(() => {
    leases.current += 1;
    syncAnchor();
    const releaseMount = pinMount(key);
    return () => {
      leases.current -= 1;
      syncAnchor();
      releaseMount();
    };
  }, [key, pinMount, syncAnchor]);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    return registerOverlayAnchor(element, hold);
  }, [hold]);
  useEffect(() => () => focusHold.current?.(), []);
  return (
    <div
      ref={ref}
      onFocus={() => {
        focusHold.current ??= hold();
      }}
      onBlur={(event) => {
        if (
          event.relatedTarget instanceof Node &&
          event.currentTarget.contains(event.relatedTarget)
        )
          return;
        focusHold.current?.();
        focusHold.current = null;
      }}
      className="absolute inset-x-0 h-7"
      data-row-key={row.key}
      style={{ top: `${offset * ROW_REM}rem` }}
    >
      <OverlayAnchorHoldContext.Provider value={hold}>
        <IndexedRow index={index} tabId={props.tabId} row={row} />
      </OverlayAnchorHoldContext.Provider>
    </div>
  );
}

function IndexTreeViewport(props: {
  readonly index: SidebarIndexTree;
  readonly tabId: string;
}) {
  const { index, tabId } = props;
  const { session, sort, tree, expand } = index;
  const list = useRef<HTMLDivElement>(null);
  const window = useTreeWindow(list, tree.count);
  const [heldRows, setHeldRows] = useState<ReadonlyMap<symbol, string>>(
    () => new Map(),
  );
  const pinMount = useCallback((row: string) => {
    const id = Symbol();
    setHeldRows((previous) => new Map(previous).set(id, row));
    return () =>
      setHeldRows((previous) => {
        const next = new Map(previous);
        next.delete(id);
        return next;
      });
  }, []);
  const { setWindow } = tree;
  const { reveal, restart } = useArtifactIndexReveal(
    session,
    sort,
    tabId,
    expand,
  );

  useEffect(() => {
    const end = Math.min(tree.count, window.end);
    setWindow(end <= window.start ? null : { start: window.start, end });
  }, [setWindow, tree.count, window]);
  useEffect(() => () => setWindow(null), [setWindow]);

  const searchOpen = usePanelHeaderSearchOpen(tabId, "artifacts");
  const revealIndex =
    reveal === null ? null : tree.indexOf(reveal.level, reveal.offset);
  useLayoutEffect(() => {
    if (reveal === null) return;
    if (searchOpen) {
      usePanelHeaderSearchStore.getState().closeSearch(tabId, "artifacts");
      return;
    }
    const status = revealOffsetStatus(reveal);
    if (status === "moved") restart();
    if (status !== "ready") return;
    const region = list.current;
    if (region === null || revealIndex === null) return;
    const { nodeId, nonce } = reveal.request;
    if (revealSidebarNode(region, nodeId, nonce)) {
      completeArtifactIndexReveal(tabId, reveal.request);
      return;
    }
    const area = region.closest<HTMLElement>(AREA_SELECTOR);
    if (area === null || area.clientHeight === 0 || tree.count === 0) return;
    const measure = region.getBoundingClientRect();
    area.scrollTop +=
      measure.top -
      area.getBoundingClientRect().top +
      (revealIndex * measure.height) / tree.count;
  }, [restart, reveal, revealIndex, searchOpen, tabId, tree, window]);

  if (tree.rootTotal !== null && tree.count === 0) return <EmptyArtifacts />;
  if (tree.rootTotal === null && tree.count === 0) {
    return <Skeleton aria-busy="true" className="mx-2 my-1 h-7" />;
  }
  const visibleOffsets = new Set<number>();
  for (let at = window.start; at < Math.min(window.end, tree.count); at += 1) {
    visibleOffsets.add(at);
  }
  for (const key of heldRows.values()) {
    const held = tree.layout.loadedByKey.get(key);
    if (held === undefined) continue;
    const offset = artifactIndexTreeIndexOf(
      tree.layout,
      held.level,
      held.offset,
    );
    if (offset !== null) visibleOffsets.add(offset);
  }
  const rows = [...visibleOffsets]
    .sort((left, right) => left - right)
    .map((offset) => {
      const row = tree.rowAt(offset);
      return row === null ? null : (
        <IndexViewportRow
          key={row.key}
          index={index}
          tabId={tabId}
          row={row}
          offset={offset}
          pinMount={pinMount}
        />
      );
    });
  return (
    <div role="tree" aria-label="Task artifacts tree">
      <div
        ref={list}
        className="relative"
        style={{ height: `${tree.count * ROW_REM}rem` }}
      >
        {rows}
      </div>
    </div>
  );
}

interface IndexedRowProps {
  readonly index: SidebarIndexTree;
  readonly tabId: string;
  readonly row: ArtifactIndexTreeRow;
}

function IndexedRow(props: IndexedRowProps) {
  const { index, row, tabId } = props;
  const level = index.tree.layout.levels.get(row.level);
  if (level === undefined) return null;
  if (row.kind === "loading") {
    return (
      <Skeleton
        aria-hidden="true"
        className="my-1 h-5 ml-(--artifact-row-indent)"
        style={{ "--artifact-row-indent": `${row.depth}rem` } as CSSProperties}
      />
    );
  }
  if (row.kind === "pending")
    return (
      <PendingCreateRow depth={row.depth} gapAbove={false} name={row.name} />
    );
  if (row.kind === "artifact")
    return <IndexedArtifactRow {...props} row={row} />;
  const toggle = (): void => {
    if (row.expanded) index.collapse(row.position);
    else if (row.current) index.expand(row.position);
  };
  return (
    <ArtifactFolderRow
      epicId={index.session.epicId}
      tabId={tabId}
      folderKey={row.expansionKey}
      path={row.row.path}
      name={row.row.name}
      depth={row.depth}
      posInSet={row.offset + 1}
      setSize={level.level.size}
      gapAbove={false}
      expanded={row.expanded}
      count={row.row.childCount}
      onToggleExpanded={toggle}
    />
  );
}

/**
 * The selection chain a row is shown and toggled through: the level the lane
 * serves it in, which is what a bulk action reads, not where a move in
 * flight draws it. In order:
 * - the level a current range lists it in;
 * - for a row a move in flight names, the level its pin lists it in, laid
 *   out, else as the selection keeps it while it is not, which it does only
 *   while the nearest level laid out above it has the same ancestry, so the
 *   row shows what a bulk action sends;
 * - for any other row, the level it is drawn in;
 * - the chain of a pick the selection keeps for it.
 */
function rowSelectionChain(
  index: SidebarIndexTree,
  artifactId: string,
  drawnLevel: string,
  pinned: EpicIndexPinnedRow | null,
): readonly string[] | null {
  const served = index.tree.servedLayout;
  const position = pinned === null ? null : pinnedPosition(pinned);
  const level =
    served.currentArtifacts.get(artifactId)?.level ??
    (position === null
      ? drawnLevel
      : canonicalIndexLevelKey({ position, sort: index.sort }));
  const kept =
    position === null
      ? undefined
      : index.state.positions.get(epicIndexSelectionPositionKey(position));
  return (
    served.levels.get(level)?.selectionChain ??
    kept?.chain ??
    index.state.picks.get(artifactId)?.chain ??
    null
  );
}

function IndexedArtifactRow(
  props: IndexedRowProps & {
    readonly row: Extract<ArtifactIndexTreeRow, { kind: "artifact" }>;
  },
) {
  const { index, row, tabId } = props;
  const edit = isEditableRole(useEpicPermissionRole());
  const disconnected = useEpicConnectionStatus() === "closed";
  const artifact = row.row.artifact;
  const id = artifact.id;
  // The queue admits a rename on the index lane's record mode, or against
  // the artifact's row in the projection.
  const renameAvailable = useEpicStore(
    (state) =>
      state.artifactRecordMode?.pair === "state2Index1" ||
      Object.hasOwn(state.artifacts.byId, id),
  );
  const pinned = useEpicStore(
    (state) => state.indexWrites.pinnedRows.get(id) ?? null,
  );
  const level = index.tree.layout.levels.get(row.level);
  const position: EpicIndexPosition = { kind: "artifact", artifactId: id };
  const canEdit = edit && row.current;
  const canMutate = canEdit && !disconnected;
  const childPending = index.childCreates.get(id) ?? null;
  if (level === undefined) return null;
  const selectionChain = rowSelectionChain(index, id, row.level, pinned);
  const positionKey = selectionChain?.at(-1);
  const toggleSelection = (): void => {
    if (canMutate && selectionChain !== null)
      index.dispatch({ type: "toggle", id, chain: selectionChain });
  };
  const toggleExpanded = (): void => {
    if (row.expanded) index.collapse(position);
    else if (row.current) index.expand(position);
  };
  return (
    <ArtifactSidebarRow
      epicId={index.session.epicId}
      tabId={tabId}
      nodeId={id}
      depth={row.depth}
      posInSet={row.offset + 1}
      setSize={level.level.size}
      gapAbove={false}
      hasChildren={
        row.row.childCount > 0 || row.expanded || index.pendingCreates.has(id)
      }
      expanded={row.expanded}
      pendingChildName={childPending}
      canEdit={canEdit}
      canMutate={canMutate}
      renameAvailable={renameAvailable}
      isDisconnected={disconnected}
      selectionMode={index.state.active}
      isSelected={
        positionKey !== undefined &&
        isArtifactIndexRowSelected(index.state, id, positionKey)
      }
      onToggleSelection={toggleSelection}
      onToggleExpanded={toggleExpanded}
      onEnsureExpanded={() => index.expand(position)}
      onPendingChildChange={index.onPendingChildChange}
      onChildCreated={index.onChildCreated}
      facts={{
        title: artifact.title,
        kind: artifact.kind,
        status: indexArtifactStatus(artifact),
        fileLayout: artifact.layout === "file",
        fileViewer: indexArtifactFileViewer(artifact, null),
      }}
    />
  );
}
