import { taskArtifactModeUsesIndex } from "@/stores/epics/open-epic/artifact-record";
import { shallow } from "zustand/shallow";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { renameBaselineOf } from "@/hooks/epic/use-opened-artifact";
import { useEpicIndexConfirmation } from "@/hooks/epic/use-epic-index-question";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type CSSProperties,
} from "react";
import type {
  EpicIndexPinnedRow,
  EpicIndexPosition,
} from "@traycer/protocol/host/epic/index-subscribe";
import { OverlayAnchorHoldContext } from "@/components/ui/overlay-anchor-hold";
import {
  useArtifactIndexViewportRow,
  useArtifactIndexViewportRows,
} from "@/components/epic-canvas/use-artifact-index-viewport";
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
import {
  canonicalIndexLevelKey,
  indexLevelOf,
} from "@/stores/epics/artifact-index/artifact-index-store";
import { pinnedPosition } from "@/stores/epics/artifact-index/index-write-overlay";
import type { ArtifactIndexTreeRow } from "@/stores/epics/artifact-index/artifact-index-tree";
import {
  usePanelHeaderSearchOpen,
  usePanelHeaderSearchStore,
} from "@/stores/epics/panel-header-search-store";
import { cn } from "@/lib/utils";
import { useArtifactRowHeight } from "./artifact-tree-surface";
import { PagedArtifactReadError } from "./epic-sidebar-artifact-type-results";
import { ArtifactPanelSearchShell } from "./epic-sidebar-artifact-search";
import {
  ArtifactFolderRow,
  ArtifactSidebarRow,
  EmptyArtifacts,
  PendingCreateRow,
} from "./epic-sidebar-artifact-tree";
import {
  FirstArtifactPageContext,
  useArtifactIndexSelection,
  useSidebarArtifactIndexTree,
  type SidebarIndexTree,
} from "./artifact-index-selection-context";
import {
  completeArtifactIndexReveal,
  revealOffsetStatus,
  useArtifactIndexReveal,
} from "./use-artifact-index-reveal";
import { usePagedSidebarScrollAnchor } from "./use-paged-sidebar-scroll-anchor";
import { revealSidebarNode } from "./epic-sidebar-tree-shared";
import { useScrollAreaWindow } from "@/components/epic-canvas/use-scroll-area-window";

const AREA_SELECTOR = '[data-testid="epic-artifact-tree-region"]';

export function ArtifactIndexTreePanelBody(props: {
  readonly epicId: string;
  readonly tabId: string;
}) {
  const index = useSidebarArtifactIndexTree();
  const cancelSelection = useArtifactIndexSelection()?.cancelSelection ?? null;
  // A folded section unmounts this body but keeps its header, whose selection
  // controls would go on acting on rows nobody can see.
  useEffect(
    () => () => {
      cancelSelection?.();
    },
    [cancelSelection],
  );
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
      <ArtifactPanelSearchShell
        epicId={props.epicId}
        tabId={props.tabId}
        disableScrollAnchoring={index.paged !== null}
      >
        <IndexTreeViewport index={index} tabId={props.tabId} />
      </ArtifactPanelSearchShell>
    </div>
  );
}

function IndexViewportRow(props: {
  readonly index: SidebarIndexTree;
  readonly tabId: string;
  readonly row: ArtifactIndexTreeRow;
  readonly offset: number;
  readonly pinMount: (rowKey: string) => () => void;
}) {
  const { index, row, offset, pinMount } = props;
  const rowHeight = useArtifactRowHeight();
  const { ref, hold, onFocus, onBlur } = useArtifactIndexViewportRow({
    session: index.paged === null ? index.session : null,
    layout: index.tree.layout,
    rowKey: row.key,
    pinMount,
  });
  return (
    <div
      ref={ref}
      onFocus={onFocus}
      onBlur={onBlur}
      className={cn("absolute inset-x-0", rowHeight.className)}
      data-row-key={row.key}
      style={{ top: `${offset * rowHeight.rem}rem` }}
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
  const rowHeight = useArtifactRowHeight();
  const list = useRef<HTMLDivElement>(null);
  const readErrorRow = useRef<HTMLDivElement>(null);
  const usesPages = index.paged !== null;
  const window = useScrollAreaWindow(
    list,
    tree.count,
    { selector: AREA_SELECTOR, readErrorRow },
    usesPages ? tree.setWindow : null,
  );
  const { offsets, pinMount } = useArtifactIndexViewportRows(tree, window);
  const report = use(FirstArtifactPageContext);
  useLayoutEffect(() => {
    if (report === null || window.start === window.end) return;
    // An expanded child can exhaust its own watch retry while the root
    // stays covered. Only levels needed for this page can release the chat.
    let missing = false;
    for (let i = window.start; i < window.end; i++) {
      const row = tree.rowAt(i);
      if (row === null) {
        missing = true;
        continue;
      }
      if (row.kind !== "loading") continue;
      missing = true;
      if (usesPages) continue;
      const coverage = indexLevelOf(
        session.store.getState(),
        row.level,
      )?.coverage;
      if (coverage?.state === "uncovered" && !coverage.acquiring) {
        report(session, "unavailable");
        return;
      }
    }
    if (!missing) report(session, "presented");
  }, [report, session, tree, usesPages, window]);
  const { reveal: streamReveal, restart } = useArtifactIndexReveal(
    index.paged === null ? session : null,
    sort,
    tabId,
    expand,
  );

  const searchOpen = usePanelHeaderSearchOpen(tabId, "artifacts");
  const pagedReveal = index.paged?.reveal ?? null;
  const reveal = pagedReveal ?? streamReveal;
  const unreachable = index.paged?.unreachable ?? null;
  const cancelRevealOnScroll = index.paged?.cancelRevealOnScroll;
  const hasList = tree.count > 0;
  useLayoutEffect(() => {
    const area = list.current?.closest(AREA_SELECTOR);
    if (
      area === null ||
      area === undefined ||
      cancelRevealOnScroll === undefined
    )
      return;
    const scrollKey = (event: Event) => {
      if (!(event instanceof KeyboardEvent) || event.defaultPrevented) return;
      if (
        event.target instanceof HTMLElement &&
        (event.target.isContentEditable ||
          event.target.matches("input, textarea"))
      )
        return;
      if (
        [
          "ArrowDown",
          "ArrowUp",
          "PageDown",
          "PageUp",
          "Home",
          "End",
          " ",
        ].includes(event.key)
      )
        cancelRevealOnScroll();
    };
    const scrollbarPress = (event: Event) => {
      if (!(area instanceof HTMLElement) || !(event instanceof PointerEvent))
        return;
      const { left } = area.getBoundingClientRect();
      if (event.target === area && event.clientX - left >= area.clientWidth)
        cancelRevealOnScroll();
    };
    area.addEventListener("wheel", cancelRevealOnScroll, { passive: true });
    area.addEventListener("touchmove", cancelRevealOnScroll, { passive: true });
    area.addEventListener("pointerdown", scrollbarPress);
    area.addEventListener("keydown", scrollKey);
    return () => {
      area.removeEventListener("wheel", cancelRevealOnScroll);
      area.removeEventListener("touchmove", cancelRevealOnScroll);
      area.removeEventListener("pointerdown", scrollbarPress);
      area.removeEventListener("keydown", scrollKey);
    };
  }, [cancelRevealOnScroll, hasList]);
  useEffect(() => {
    if (unreachable !== null) completeArtifactIndexReveal(tabId, unreachable);
  }, [tabId, unreachable]);
  usePagedSidebarScrollAnchor(
    list,
    tree,
    index.paged !== null && reveal === null,
    AREA_SELECTOR,
  );
  const revealIndex =
    reveal === null ? null : tree.indexOf(reveal.level, reveal.offset);
  useLayoutEffect(() => {
    if (reveal === null) return;
    if (searchOpen) {
      usePanelHeaderSearchStore.getState().closeSearch(tabId, "artifacts");
      return;
    }
    const status =
      pagedReveal?.ready === true
        ? "ready"
        : streamReveal !== null && revealOffsetStatus(streamReveal);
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
  }, [
    pagedReveal,
    restart,
    reveal,
    revealIndex,
    searchOpen,
    streamReveal,
    tabId,
    tree,
    window,
  ]);

  if (tree.rootTotal !== null && tree.count === 0) return <EmptyArtifacts />;
  if (tree.rootTotal === null && tree.count === 0) {
    return (
      <PagedArtifactReadError
        session={session}
        fallback={<Skeleton aria-busy="true" className="mx-2 my-1 h-7" />}
      />
    );
  }
  const rows = offsets.map((offset) => {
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
    <>
      <PagedArtifactReadError
        session={session}
        fallback={null}
        ref={readErrorRow}
      />
      <div role="tree" aria-label="Task artifacts tree">
        <div
          ref={list}
          className={cn(
            "relative",
            index.paged !== null && "[overflow-anchor:none]",
          )}
          style={{ height: `${tree.count * rowHeight.rem}rem` }}
        >
          {rows}
        </div>
      </div>
    </>
  );
}

interface IndexedRowProps {
  readonly index: SidebarIndexTree;
  readonly tabId: string;
  readonly row: ArtifactIndexTreeRow;
}

function IndexedRow(props: IndexedRowProps) {
  const { index, row } = props;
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
  return <IndexedFolderRow {...props} row={row} size={level.level.size} />;
}

function samePosition(a: EpicIndexPosition, b: EpicIndexPosition): boolean {
  return epicIndexSelectionPositionKey(a) === epicIndexSelectionPositionKey(b);
}

function IndexedFolderRow(
  props: IndexedRowProps & {
    readonly row: Extract<ArtifactIndexTreeRow, { kind: "folder" }>;
    readonly size: number;
  },
) {
  const { index, row, tabId, size } = props;
  const { collapse, expand } = index;
  const { expanded } = row;
  const canExpand = row.current || index.paged !== null;
  const position = useStableValue(row.position, samePosition);
  const toggle = useCallback(() => {
    if (expanded) collapse(position);
    else if (canExpand) expand(position);
  }, [canExpand, collapse, expand, expanded, position]);
  return (
    <ArtifactFolderRow
      epicId={index.session.epicId}
      tabId={tabId}
      folderKey={row.expansionKey}
      path={row.row.path}
      name={row.row.name}
      depth={row.depth}
      posInSet={row.offset + 1}
      setSize={size}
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
      taskArtifactModeUsesIndex(state.artifactRecordMode) ||
      Object.hasOwn(state.artifacts.byId, id),
  );
  const pinned = useEpicStore(
    (state) => state.indexWrites.pinnedRows.get(id) ?? null,
  );
  const level = index.tree.layout.levels.get(row.level);
  const position = useMemo<EpicIndexPosition>(
    () => ({ kind: "artifact", artifactId: id }),
    [id],
  );
  const confirmation = useEpicIndexConfirmation(
    index.paged === null ? index.session : null,
  );
  const canMutate =
    edit &&
    (row.current || index.paged !== null) &&
    !disconnected &&
    (index.paged === null
      ? confirmation !== null
      : index.paged.status !== "detached");
  const childPending = index.childCreates.get(id) ?? null;
  const { collapse, dispatch, expand } = index;
  const { expanded } = row;
  const canExpand = row.current || index.paged !== null;
  const selectionChain = useStableValue(
    rowSelectionChain(index, id, row.level, pinned),
    shallow,
  );
  const positionKey = selectionChain?.at(-1);
  const toggleSelection = useCallback(() => {
    if (canMutate && selectionChain !== null)
      dispatch({ type: "toggle", id, chain: selectionChain });
  }, [canMutate, dispatch, id, selectionChain]);
  const toggleExpanded = useCallback(() => {
    if (expanded) collapse(position);
    else if (canExpand) expand(position);
  }, [canExpand, collapse, expand, expanded, position]);
  const ensureExpanded = useCallback(
    () => expand(position),
    [expand, position],
  );
  const { title, kind, createdAt } = artifact;
  const status = indexArtifactStatus(artifact);
  const fileLayout = artifact.layout === "file";
  const fileViewer = indexArtifactFileViewer(artifact, null);
  const facts = useMemo(
    () => ({
      title,
      kind,
      renameBaseline: renameBaselineOf({ title, kind, createdAt }),
      status,
      fileLayout,
      fileViewer,
    }),
    [title, kind, createdAt, status, fileLayout, fileViewer],
  );
  if (level === undefined) return null;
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
      canEdit={edit}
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
      onEnsureExpanded={ensureExpanded}
      onPendingChildChange={index.onPendingChildChange}
      onChildCreated={index.onChildCreated}
      facts={facts}
    />
  );
}
