import { useNewTaskHandoff } from "@/stores/epics/use-new-task-handoff";
import { markOpenGate } from "@/lib/perf/open-timing";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { closeCopiesBesideTheirChat } from "@/lib/canvas/tile-open/replace-published-copy-tabs";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  findFixedPane,
  sizesForGroup,
  type TileLayoutNode,
  type TilePane,
} from "@/stores/epics/canvas/tile-tree";
import { useAuthStore } from "@/stores/auth/auth-store";
import type {
  EpicCanvasState,
  SizesByGroupId,
} from "@/stores/epics/canvas/types";
import {
  SplitContainer,
  type SplitPaneComponentProps,
} from "@/components/epic-canvas/canvas/split-container";
import {
  useSnapshotLoading,
  useSnapshotShown,
} from "@/components/epic-canvas/snapshots/snapshot-loading-context-value";
import { SnapshotErrorBanner } from "@/components/epic-canvas/snapshots/snapshot-error-banner";
import type { SnapshotFetchError } from "@/stores/epics/open-epic/store";
import {
  selectShowsInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { CanvasSkeleton } from "@/components/epic-canvas/skeletons/canvas-skeleton";
import {
  MergedTabGroupView,
  TabGroupView,
} from "@/components/epic-canvas/canvas/tab-group-view";
import { EpicCanvasDragInteractionShield } from "@/components/epic-canvas/dnd/drag-interaction-shield";
import { MobileEpicTileView } from "@/components/epic-canvas/mobile/mobile-epic-tile-view";
import { SideBySideTaskPanelDrawer } from "@/components/epic-canvas/mobile/side-by-side-task-panel-drawer";
import { EpicSurfaceContainerContext } from "@/components/epic-tabs/epic-surface-container-context";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useEpicChatRecordListFailed } from "@/lib/epic-selectors";
import { useArrangementValue } from "@/lib/layout-overrides";
import { useEpicTabInTopLevelSplit } from "@/stores/tabs/tab-split-mode";
import { PendingSandboxSendStrip } from "@/components/sandboxes/pending-sandbox-sends";
import { useTabOpeningSendIds } from "@/components/epic-canvas/hooks/use-tab-openings";
import { remeasureTileSurfaceGeometry } from "@/components/epic-canvas/surface-host/tile-surface-geometry-coordinator";
import { TileSurfaceSlot } from "@/components/epic-canvas/surface-host/tile-surface-slot";
import { SelectedRestoredChatDraftContext } from "@/lib/composer/restored-chat-draft";
import { BotTabStatesScope } from "@/components/task-bots/bot-tab-states-scope";

interface TileCanvasPaneContextValue {
  readonly epicId: string;
  readonly tabId: string;
  /** Side by side, every pane but the fixed one, which are drawn as one. */
  readonly merged: TileLayoutNode | null;
}

const TileCanvasPaneContext = createContext<TileCanvasPaneContextValue | null>(
  null,
);

/** Stands in the drawn layout for the panes {@link MergedTabGroupView} draws. */
const MERGED_PANE: TilePane = {
  kind: "pane",
  id: "merged",
  tabInstanceIds: [],
  activeTabId: null,
  previewTabId: null,
  activationHistory: [],
};

interface TileCanvasProps {
  readonly epicId: string;
  readonly tabId: string;
}

/**
 * Epic-scoped tab-group canvas. Recursively renders the binary split
 * tree via `ResizablePanelGroup` / `ResizablePanel`. A canvas with no layout
 * gets an empty root pane, which draws the in-pane fuzzy opener and takes
 * drops like any other pane.
 */
export function TileCanvas(props: TileCanvasProps) {
  const { epicId, tabId } = props;
  const presentation = use(EpicSessionPresentationContext);
  const readOnly =
    presentation?.kind === "establishing" || presentation?.kind === "failed";
  const { snapshotFetchError } = useSnapshotLoading();
  const shown = useSnapshotShown();
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const hasActiveHandoff = useInitialChatHandoffStore((state) =>
    selectShowsInitialChatHandoff(state, epicId, userId),
  );
  const isMobile = useIsMobileViewport();
  const inTopLevelSplit = useEpicTabInTopLevelSplit(tabId);
  const inSideBySide = !isMobile && inTopLevelSplit;
  const sidebarSide = useArrangementValue("sidebarSide");
  const surfaceContainer = use(EpicSurfaceContainerContext);
  const [canvasElement, setCanvasElement] = useState<HTMLDivElement | null>(
    null,
  );
  // Only the window that just sent a new task can show its first chat before
  // the snapshot, also while that chat waits for its computer. A saved
  // delivery in a reopened tab or a second window leaves the canvas on its
  // ordinary loading path. Adding a chat to an existing task still uses its
  // active handoff.
  const holdsOpening = useTabOpeningSendIds(tabId).length > 0;
  const renderLive = shown || hasActiveHandoff || holdsOpening;
  // Once the task's records are in, its canvas is drawn from them alone: a
  // first chat the person closed leaves the task's own empty canvas.
  const newTaskSent = useNewTaskHandoff(epicId) !== null;
  const holdsForEagerTab = hasActiveHandoff && !newTaskSent;
  const openingTask = newTaskSent && !shown;
  return (
    <div
      ref={setCanvasElement}
      className="canvas-token-scope relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-canvas text-canvas-foreground"
      data-testid="tile-canvas"
    >
      {/* A message sent to a staged sandbox waits here, behind its setup
          line, until the agent on the sandbox takes it. */}
      <div inert={readOnly}>
        <PendingSandboxSendStrip epicId={epicId} tabId={tabId} />
      </div>
      <div className="relative min-h-0 w-full flex-1">
        <TileCanvasBody
          epicId={epicId}
          tabId={tabId}
          snapshotFetchError={snapshotFetchError}
          renderLive={renderLive}
          hasActiveHandoff={holdsForEagerTab}
          openingTask={openingTask}
          openingChat={hasActiveHandoff || holdsOpening || newTaskSent}
        />
      </div>
      {inSideBySide ? (
        <SideBySideTaskPanelDrawer
          epicId={epicId}
          tabId={tabId}
          container={surfaceContainer ?? canvasElement}
          side={sidebarSide}
        />
      ) : null}
      <EpicCanvasDragInteractionShield />
    </div>
  );
}

function TileCanvasBody(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly snapshotFetchError: SnapshotFetchError | null;
  readonly renderLive: boolean;
  readonly hasActiveHandoff: boolean;
  readonly openingTask: boolean;
  readonly openingChat: boolean;
}) {
  if (props.snapshotFetchError !== null) {
    return (
      <SnapshotErrorBanner
        error={props.snapshotFetchError}
        className={undefined}
      />
    );
  }
  if (props.renderLive) {
    return (
      <TileCanvasLive
        epicId={props.epicId}
        tabId={props.tabId}
        hasActiveHandoff={props.hasActiveHandoff}
        openingTask={props.openingTask}
        openingChat={props.openingChat}
      />
    );
  }
  return <RestoredCanvasGeometry epicId={props.epicId} tabId={props.tabId} />;
}

const EMPTY_SIZES: SizesByGroupId = {};

export function RestoredCanvasGeometry(props: TileCanvasProps) {
  const restored = use(SelectedRestoredChatDraftContext);
  if (
    restored?.tile.epicId !== props.epicId ||
    restored.tile.viewTabId !== props.tabId
  )
    return <CanvasSkeleton />;
  return (
    <>
      <CanvasSkeleton />
      <div
        className="pointer-events-none invisible absolute inset-0"
        aria-hidden
      >
        <TileCanvasLive
          {...props}
          hasActiveHandoff={false}
          openingTask={false}
          openingChat={false}
          restoreGeometryOnly
        />
      </div>
    </>
  );
}

function countChatsNamingTheirOwner(
  canvas: EpicCanvasState | undefined,
): number {
  return Object.values(canvas?.tilesByInstanceId ?? {}).filter(
    (tile) => tile?.type === "chat" && tile.ownerUserId !== undefined,
  ).length;
}

function TileCanvasLive(
  props: TileCanvasProps & {
    hasActiveHandoff: boolean;
    /** A task this window just sent, whose first chat it places itself. */
    openingTask: boolean;
    /** A chat sent from this window, which its records may not hold yet. */
    openingChat: boolean;
    restoreGeometryOnly?: boolean;
  },
) {
  const { epicId, tabId, hasActiveHandoff, openingTask } = props;
  // Subscribe to `root` and `sizesByGroupId` separately (NOT the whole
  // canvas state): tile-payload churn in `tilesByInstanceId` (rename, diff
  // view state) must not re-render the layout layer - per-pane views
  // subscribe to their own payloads.
  const root = useEpicCanvasStore((s) => s.canvasByTabId[tabId]?.root ?? null);
  const sizesByGroupId = useEpicCanvasStore(
    (s) => s.canvasByTabId[tabId]?.sizesByGroupId ?? EMPTY_SIZES,
  );
  const resizeSplitInTab = useEpicCanvasStore((s) => s.resizeSplitInTab);
  const isMobile = useIsMobileViewport();
  const inSideBySide = useEpicTabInTopLevelSplit(tabId);
  const restoredOnly = props.restoreGeometryOnly === true;
  const awaitsFixedChat = useAwaitsFixedChat(
    epicId,
    root,
    props.openingChat || restoredOnly,
  );
  const mergesPanes = inSideBySide && !restoredOnly;
  const besideChat = useMemo(
    () => (mergesPanes ? layoutBesideFixedChat(root, sizesByGroupId) : null),
    [mergesPanes, root, sizesByGroupId],
  );
  // Counted, not only on mount: a chat can learn its owner once it is on screen.
  const ownedChatCount = useEpicCanvasStore((s) =>
    countChatsNamingTheirOwner(s.canvasByTabId[tabId]),
  );
  useLayoutEffect(() => {
    if (ownedChatCount > 0 && !restoredOnly) closeCopiesBesideTheirChat(tabId);
  }, [ownedChatCount, restoredOnly, tabId]);
  useLayoutEffect(() => {
    if (root === null || restoredOnly) return;
    markOpenGate(epicId, tabId, "canvasLiveMs");
  }, [epicId, restoredOnly, root, tabId]);

  const onResizeGroup = useCallback(
    (groupId: string, sizes: ReadonlyArray<number>) => {
      resizeSplitInTab(tabId, groupId, besideChat?.storedSizes(sizes) ?? sizes);
    },
    [besideChat, resizeSplitInTab, tabId],
  );
  const layout = besideChat ?? { root, sizesByGroupId, merged: null };
  const { merged } = layout;
  const paneContext = useMemo(
    () => ({ epicId, tabId, merged }),
    [epicId, merged, tabId],
  );

  // Hosted chat bodies (`StableTileSurfaceHost`) paint at rects the geometry
  // coordinator reads inside a ResizeObserver callback, and a ResizeObserver
  // reports SIZE changes only. A structural change to this tree can move a
  // pane without resizing it: dropping a tab on the left edge of the only
  // other pane in a 50/50 split inserts a new pane on that side and closes
  // the emptied source, so the chat pane keeps its exact width and only its
  // `left` changes - the same position-only move `TopLevelTabHost` handles
  // for "Reverse views". The chat's `TabGroupView` is keyed by pane id and
  // never remounts, so its slot registration is not re-created either;
  // without this the hosted body stays painted at its old rect, over the pane
  // that now holds it, while the chat's own pane draws empty. Sizes matter
  // too: a middle pane between two inline (non-hosted) neighbours moves
  // without resizing when they trade width, and nothing registered resizes.
  // Layout effect, not effect: the flex geometry lands in this same commit
  // and the re-read has to see it before paint. Parent layout effects run
  // after the children's, so a slot mounted by this commit has already
  // registered and measured itself.
  useLayoutEffect(() => {
    remeasureTileSurfaceGeometry();
  }, [root, sizesByGroupId, inSideBySide]);

  if (root === null) {
    // The layout effect places the first chat before the browser paints.
    if (openingTask && !restoredOnly) return null;
    // An eager tab or restored pane is on its way. Showing the empty opener
    // would displace it for a frame.
    if (hasActiveHandoff || restoredOnly) {
      return <CanvasSkeleton />;
    }
    return <EmptyEpicRoot tabId={tabId} />;
  }
  if (awaitsFixedChat) return <CanvasSkeleton />;
  // Below the mobile breakpoint an open epic shows exactly ONE tile
  // full-screen instead of the recursively-splitting canvas. The split tree is
  // read but never mutated, so the persisted desktop layout is unchanged on
  // return. Desktop (>=768px) falls through to the merged single-pane view
  // when side-by-side, or the full SplitContainer otherwise.
  if (isMobile && props.restoreGeometryOnly !== true) {
    return <MobileEpicTileView epicId={epicId} tabId={tabId} />;
  }
  if (mergesPanes && besideChat === null) {
    return (
      <BotTabStatesScope epicId={epicId}>
        <MergedTabGroupView
          epicId={epicId}
          tabId={tabId}
          root={root}
          besideFixed={false}
        />
      </BotTabStatesScope>
    );
  }
  const split = (
    <TileCanvasPaneContext.Provider value={paneContext}>
      <SplitContainer
        root={layout.root}
        sizesByGroupId={layout.sizesByGroupId}
        PaneComponent={restoredOnly ? RestoredCanvasPane : TileCanvasPane}
        onResizeGroup={onResizeGroup}
      />
    </TileCanvasPaneContext.Provider>
  );
  // A restored geometry draws no tab strip, so it reads no bot's state.
  if (restoredOnly) return split;
  return <BotTabStatesScope epicId={epicId}>{split}</BotTabStatesScope>;
}

function RestoredCanvasPane({ pane }: SplitPaneComponentProps) {
  const context = use(TileCanvasPaneContext);
  const restored = use(SelectedRestoredChatDraftContext);
  const node = useEpicCanvasStore((state) =>
    context === null || pane.activeTabId === null
      ? null
      : (state.canvasByTabId[context.tabId]?.tilesByInstanceId[
          pane.activeTabId
        ] ?? null),
  );
  const holdsRestoredChat =
    node !== null && node.instanceId === restored?.tile.tileInstanceId;
  if (context === null || node === null || !holdsRestoredChat) return null;
  return (
    <TileSurfaceSlot
      node={node}
      epicId={context.epicId}
      paneId={pane.id}
      viewTabId={context.tabId}
      tabSelected
      canvasPaneActive
      restoreGeometryOnly
    />
  );
}

function EmptyEpicRoot(props: { readonly tabId: string }) {
  const ensureEmptyPaneInTab = useEpicCanvasStore(
    (s) => s.ensureEmptyPaneInTab,
  );

  useEffect(() => {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[props.tabId];
    if (canvas !== undefined && canvas.root !== null) return;
    ensureEmptyPaneInTab(props.tabId);
  }, [ensureEmptyPaneInTab, props.tabId]);

  return <CanvasSkeleton />;
}

/**
 * Whether the assistant's task still has to put its bot's chat in a fixed pane.
 * Until its records name that bot, any chat of a saved layout can be a worker's.
 * While reading them has failed, the layout is drawn as any task's.
 */
function useAwaitsFixedChat(
  epicId: string,
  root: TileLayoutNode | null,
  shownAnyway: boolean,
): boolean {
  const assistantTask = useIsAssistantTask(epicId);
  const listFailed = useEpicChatRecordListFailed();
  return (
    assistantTask && !shownAnyway && !listFailed && findFixedPane(root) === null
  );
}

/**
 * What a side-by-side task draws of a canvas with a fixed chat: the chat and,
 * to its right, one pane for all the others. `null` without a fixed chat. The
 * stored tree is only read, as in {@link MergedTabGroupView}.
 */
function layoutBesideFixedChat(
  root: TileLayoutNode | null,
  sizesByGroupId: SizesByGroupId,
) {
  if (root === null || findFixedPane(root) === null) return null;
  if (root.kind === "pane") {
    return {
      root,
      sizesByGroupId,
      merged: null,
      storedSizes: (sizes: ReadonlyArray<number>) => sizes,
    };
  }
  const [chat, ...others] = root.children;
  const [chatSize, ...otherSizes] = sizesForGroup(sizesByGroupId, root);
  return {
    root: { ...root, children: [chat, MERGED_PANE] },
    sizesByGroupId: { [root.id]: [chatSize, 1 - chatSize] },
    merged: { ...root, children: others },
    storedSizes: ([nextChat, next]: ReadonlyArray<number>) => [
      nextChat,
      ...otherSizes.map((size) => (size * next) / (1 - chatSize)),
    ],
  };
}

function TileCanvasPane(props: SplitPaneComponentProps) {
  const context = use(TileCanvasPaneContext);
  if (context === null) return null;
  if (context.merged !== null && props.pane.fixed !== true) {
    return (
      <MergedTabGroupView
        epicId={context.epicId}
        tabId={context.tabId}
        root={context.merged}
        besideFixed
      />
    );
  }
  return (
    <TabGroupView
      epicId={context.epicId}
      tabId={context.tabId}
      pane={props.pane}
    />
  );
}
