import {
  boundSidebarRow,
  readDraggedSidebarArtifact,
  sidebarProjectionBindingHolds,
  withBoundSourcePin,
  type SidebarDragBinding,
} from "./sidebar-index-drag";
import {
  readSidebarIndexMove,
  type SidebarIndexMove,
} from "./sidebar-index-reparent";
/**
 * Drop resolution + commit logic for the single root DndContext. Every
 * function here is called from the root provider's drag handlers and reads
 * the target stores imperatively (`getState()`): the root provider mounts at
 * the app shell, outside any epic session provider, so epic/tab scope comes
 * from the drag payloads (`epicId` / `viewTabId`) instead of React context.
 *
 * Preview state is owned by `dnd-store.ts`; the commit consumes the LAST
 * resolved drop (pointer-up can race the final collision update), which the
 * provider tracks in a ref and hands in here.
 */
import { v4 as uuidv4 } from "uuid";
import {
  ACTIVE_AGENT_DND_TYPE,
  ARTIFACT_TAB_DND_TYPE,
  BROWSER_TILE_DND_TYPE,
  CHAT_ARTIFACT_DND_TYPE,
  DIFF_TILE_DND_TYPE,
  EPIC_CANVAS_DND_SOURCE_TYPES,
  LEFT_PANEL_RAIL_ITEM_DND_TYPE,
  railDragCarry,
  MANAGED_COMMAND_OUTPUT_DND_TYPE,
  PANEL_NODE_FAMILY,
  SIDEBAR_NODE_DND_TYPE,
  SIMULATOR_TILE_DND_TYPE,
  TASK_BOT_ORDER_DROP_TARGET_TYPE,
  TERMINAL_TILE_DND_TYPE,
  WORKSPACE_FILE_DND_TYPE,
  getArtifactTabDropIndexFromPoint,
  getEpicCanvasDropPreview,
  getLeftPanelSectionDropPreview,
  isBotOrderOnlySource,
  type EpicCanvasDragSourceData,
  type EpicCanvasDropPreview,
  type EpicCanvasDropTargetData,
  type EpicCanvasLeftPanelRailDragData,
  type EpicCanvasSidebarNodeDragData,
  type PointLike,
  type RectLike,
} from "@/components/epic-canvas/dnd/dnd";
import { computeTabDropIndex } from "@/components/epic-canvas/dnd/tab-strip-drop-preview";
import { notePersonTileOpening } from "@/lib/browser-view/tiles/person-tile-opening";
import { adoptIntentHtmlVersion } from "@/lib/canvas/tile-open/execute-tile-open";
import {
  chatTileInOwnHeaderTab,
  placeChatTile,
} from "@/lib/canvas/tile-open/chat-open-gate";
import { dropWaitingChatOpen } from "@/lib/canvas/tile-open/chat-open-wait";
import type {
  ExplicitTilePlacement,
  RequestedChatTile,
} from "@/lib/canvas/tile-open/intent";
import { listedChatOwner } from "@/lib/canvas/tile-open/listed-chat-owner";
import {
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import { requestSimulatorConnect } from "@/lib/simulator-view/simulator-connect-requests";
import { findOpenTileInTab } from "@/stores/epics/canvas/canvas-selectors";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { setWorkspaceFileRevealTarget } from "@/stores/epics/canvas/workspace-file-reveal-store";
import {
  findPaneById,
  findPaneHoldingTile,
} from "@/stores/epics/canvas/tile-tree";
import {
  isOpenableEpicNodeKind,
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import {
  expandJoinedPanelSections,
  type RootCreatePanelId,
} from "@/stores/epics/left-panel-store";
import { isRailPanelId } from "@/lib/left-panel-ids";
import {
  areRailsEqual,
  normalizeRail,
  type RailEntry,
} from "@/lib/layout/rail";
import {
  moveRailPanelBeside,
  moveRailPanelToEnd,
  stackRailPanels,
  type LayoutArrangement,
} from "@/lib/layout/layout-arrangement";
import { applyRail, currentLayoutArrangement } from "@/lib/layout/rail-view";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { canReparentProjected } from "@/lib/reparent-projection-rules";
import { appLogger } from "@/lib/logger";
import { noticeWriteEndedWithReplacedSession } from "@/lib/registries/notice-write-ended-with-replaced-session";
import {
  EpicSessionEndedError,
  type OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import {
  epicNodeRefForIndexArtifact,
  epicNodeRefForNodeId,
} from "@/lib/epic-selectors";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import {
  draggedTaskChatTileRef,
  droppedTaskChat,
} from "@/components/task-bots/task-panel/task-panel-open";
import { readAssistantTaskId } from "@/hooks/epic/use-is-assistant-task";
import { copyEpicSidebarTabState } from "@/lib/epics/copy-epic-sidebar-tab-state";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { readEpicTabInTopLevelSplit } from "@/stores/tabs/tab-split-mode";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";

export interface ResolvedEpicCanvasDrop {
  readonly source: EpicCanvasDragSourceData;
  readonly target: EpicCanvasDropTargetData;
  readonly preview: EpicCanvasDropPreview;
}

/** Reject cross-pane drops before preview or mutation under the root DnD tree. */
export function isCanvasDropCompatible(
  source: EpicCanvasDragSourceData,
  target: EpicCanvasDropTargetData,
): boolean {
  // Direct unit callers predate pane-scoped target data. Runtime targets are
  // parsed through `readEpicCanvasDropTargetData`, which requires this field.
  if (target.viewTabId === undefined) return true;
  if (source.kind === LEFT_PANEL_RAIL_ITEM_DND_TYPE) {
    return (
      (target.kind === "left-panel-rail-item" ||
        target.kind === "left-panel-rail-list" ||
        target.kind === "left-panel-body") &&
      target.viewTabId === source.viewTabId
    );
  }
  if (source.viewTabId !== target.viewTabId) return false;
  return true;
}

export function canDropOnHeaderStrip(
  source: EpicCanvasDragSourceData | null,
): source is Extract<
  EpicCanvasDragSourceData,
  {
    readonly kind:
      | typeof ARTIFACT_TAB_DND_TYPE
      | typeof SIDEBAR_NODE_DND_TYPE
      | typeof TERMINAL_TILE_DND_TYPE
      | typeof BROWSER_TILE_DND_TYPE
      | typeof SIMULATOR_TILE_DND_TYPE
      | typeof DIFF_TILE_DND_TYPE
      | typeof WORKSPACE_FILE_DND_TYPE
      | typeof CHAT_ARTIFACT_DND_TYPE
      | typeof ACTIVE_AGENT_DND_TYPE
      | typeof MANAGED_COMMAND_OUTPUT_DND_TYPE;
  }
> {
  // Every openable canvas source can tear off into a new header tab. The
  // self-describing chat-artifact and active-agent sources belong here beside
  // sidebar nodes / workspace files: collision already offers them the header
  // slot (via EPIC_CANVAS_DND_SOURCE_TYPES -> CANVAS_TARGET_KINDS), so omitting
  // either would leave the header strip a silent dead zone.
  // The assistant's task has one tab, so nothing of it tears off into a second.
  return (
    source !== null &&
    source.kind !== LEFT_PANEL_RAIL_ITEM_DND_TYPE &&
    EPIC_CANVAS_DND_SOURCE_TYPES.includes(source.kind) &&
    source.epicId !== readAssistantTaskId()
  );
}

/** The tile ref a sidebar artifact row's drag stands for. */
function sidebarArtifactTileRef(
  source: EpicCanvasSidebarNodeDragData,
): EpicCanvasTileRef | null {
  // An artifact row of a drag bound to the index lane: its bound row, as
  // its own tab draws it now.
  const dragged = readDraggedSidebarArtifact(source);
  if (dragged !== "projection") {
    return dragged === null || !isOpenableEpicNodeKind(dragged.kind)
      ? null
      : epicNodeRefForIndexArtifact(dragged, source.hostId);
  }
  const handle = getOpenEpicRegistry().peek(source.epicId);
  if (handle === null) return null;
  // The payload's host, never the app-wide one. The sidebar producers stamp
  // the chat owner (or the Epic session host for artifacts and legacy chats)
  // into `source.hostId`, and the ref minted here is bound for life: this
  // root provider mounts at the app shell, so during an A->B re-point the
  // app-wide client already answers B while the dragged row still belongs
  // to the A-backed Epic.
  return epicNodeRefForNodeId(
    handle.store.getState(),
    source.nodeId,
    source.hostId,
    getEpicSessionHandleHostId(handle),
  );
}

/**
 * Single source of truth for "openable (non-tab) source -> tile ref": the
 * header-strip commit, the canvas-drop commit, and the drag overlay all map
 * the same way. Sidebar nodes resolve against the live epic session via the
 * module-scoped registry (`peek`, never `acquire` - dragging must not extend
 * a session's lifetime).
 */
export function sourceToTileRef(
  source: EpicCanvasDragSourceData,
): EpicCanvasTileRef | null {
  // A teammate's bot row only reorders its list: it opens nothing.
  if (isBotOrderOnlySource(source)) return null;
  if (source.kind === SIDEBAR_NODE_DND_TYPE && source.chatRow) {
    // A task panel bot or thread row stands for the tile a click on it opens:
    // its tab already open in the drag's view, or its published copy when its
    // computer refuses the task's store. The drop itself re-reads whether the
    // chat still opens (`droppedTile`).
    return draggedTaskChatTileRef(source);
  }
  if (source.kind === SIDEBAR_NODE_DND_TYPE) {
    return sidebarArtifactTileRef(source);
  }
  if (source.kind === TERMINAL_TILE_DND_TYPE) return source.tile;
  if (source.kind === SIMULATOR_TILE_DND_TYPE) return source.tile;
  // A control carries one ref for as long as it is mounted, and its next drop
  // may open in another header tab, so a browser's, a diff's and a file's
  // instance id is fresh per call (constraint C2).
  if (source.kind === BROWSER_TILE_DND_TYPE) {
    return { ...source.tile, instanceId: uuidv4() };
  }
  if (source.kind === DIFF_TILE_DND_TYPE) {
    return { ...source.tile, instanceId: uuidv4() };
  }
  if (source.kind === WORKSPACE_FILE_DND_TYPE) {
    return { ...source.ref, instanceId: uuidv4() };
  }
  // The ref was minted at the menu row; the drop dedupes on its content id
  // (the command id), so an already-open output window moves rather than
  // doubling.
  if (source.kind === MANAGED_COMMAND_OUTPUT_DND_TYPE) return source.tile;
  if (source.kind === CHAT_ARTIFACT_DND_TYPE) {
    // Mint a FRESH instanceId per call (constraint C2): the payload carries
    // none, so two drags of the same card never reuse an instanceId and collide
    // in `tilesByInstanceId`.
    const ref = makeOpenableNodeRef({
      ...source.artifact,
      instanceId: uuidv4(),
    });
    const { shownHtmlVersion } = source.artifact;
    return shownHtmlVersion ? { ...ref, htmlVersion: shownHtmlVersion } : ref;
  }
  if (source.kind === ACTIVE_AGENT_DND_TYPE) {
    // The payload preserves the agent's bound host; never substitute the app's
    // currently selected host for a chat tile.
    return makeOpenableNodeRef({ ...source.agent, instanceId: uuidv4() });
  }
  return null;
}

/** What is dragged from a task, which a rail item is not. */
type TaskDragSourceData = Exclude<
  EpicCanvasDragSourceData,
  EpicCanvasLeftPanelRailDragData
>;

/**
 * What a drop of `source` asks for, for a commit: a task panel bot or thread
 * row opens only while its chat still opens as the row did at drag start
 * (`droppedTaskChat`); `null` leaves the layout alone.
 */
function droppedTile(source: TaskDragSourceData): RequestedChatTile | null {
  if (source.kind === SIDEBAR_NODE_DND_TYPE && source.chatRow)
    return droppedTaskChat(source);
  const node = sourceToTileRef(source);
  if (node === null) return null;
  return {
    node,
    chatOwnerUserId:
      source.kind === SIDEBAR_NODE_DND_TYPE
        ? source.ownerUserId
        : listedChatOwner(source.epicId, node),
  };
}

/**
 * Resolves the drag-overlay chip's tile ref at drag start. Artifact tabs
 * look up their live payload in the canvas store; openable sources share
 * `sourceToTileRef`; rail items have no tile (the overlay renders the panel
 * chip from the payload instead).
 */
export function resolveOverlayTileForSource(
  source: EpicCanvasDragSourceData,
): EpicCanvasTileRef | null {
  if (source.kind === ARTIFACT_TAB_DND_TYPE) {
    const canvas =
      useEpicCanvasStore.getState().canvasByTabId[source.viewTabId];
    if (canvas === undefined) return null;
    const pane = findPaneById(canvas.root, source.sourceGroupId);
    if (pane === null || !pane.tabInstanceIds.includes(source.tabId)) {
      return null;
    }
    return canvas.tilesByInstanceId[source.tabId] ?? null;
  }
  if (source.kind === SIDEBAR_NODE_DND_TYPE && isBotOrderOnlySource(source))
    return teammateBotChipTileRef(source);
  return sourceToTileRef(source);
}

/**
 * The chip a teammate's bot row drags as: its read-only copy's, a lock and
 * its name, as the copy's tab shows it. This window holds no chat for the row,
 * and the tile is only drawn: the row is dropped nowhere it would open.
 */
function teammateBotChipTileRef(
  source: EpicCanvasSidebarNodeDragData,
): EpicCanvasTileRef | null {
  if (source.ownerUserId === null) return null;
  return makePublishedChatTileRef({
    taskId: source.epicId,
    chatId: source.nodeId,
    ownerUserId: source.ownerUserId,
    ownerHostId: source.hostId,
    name: source.title ?? "",
    hostId: source.hostId,
  });
}

// ── Preview resolution ──────────────────────────────────────────────────────

export interface ResolveCanvasDropPreviewInput {
  readonly source: EpicCanvasDragSourceData;
  readonly target: EpicCanvasDropTargetData;
  readonly point: PointLike;
  readonly targetRect: RectLike | null;
  /**
   * The droppable's DOM element - read only for a `left-panel-body` target,
   * whose sections a reorder inside the stack measures; every other target
   * resolves from `targetRect` alone.
   */
  readonly targetElement: Element | null;
  /** Translated rect of the dragged chip (tab-over-tab center math). */
  readonly activeRect: RectLike | null;
}

export function resolveCanvasDropPreview(
  input: ResolveCanvasDropPreviewInput,
): EpicCanvasDropPreview {
  const { source, target, point, targetRect, targetElement, activeRect } =
    input;
  if (
    target.kind === "left-panel-body" &&
    source.kind === LEFT_PANEL_RAIL_ITEM_DND_TYPE &&
    source.origin === "panel-section" &&
    targetElement !== null
  ) {
    // A section header dragged inside the body of its OWN stack reorders it
    // (L-181): joining is meaningless there, since the panel is already a
    // member. Anything else on the body joins its stack (L-182), below.
    const sections = [
      ...targetElement.querySelectorAll("[data-left-panel-section-id]"),
    ];
    const isMember = sections.some(
      (section) =>
        section.getAttribute("data-left-panel-section-id") === source.panelId,
    );
    if (isMember) {
      return getLeftPanelSectionDropPreview(
        target.viewTabId,
        sections.flatMap((section) => {
          const panelId = section.getAttribute("data-left-panel-section-id");
          if (!isRailPanelId(panelId) || panelId === source.panelId) return [];
          const { left, top, width, height } = section.getBoundingClientRect();
          return [{ panelId, rect: { left, top, width, height } }];
        }),
        point,
      );
    }
  }
  if (
    target.kind === "artifact-tab" &&
    source.kind === ARTIFACT_TAB_DND_TYPE &&
    activeRect !== null &&
    targetRect !== null
  ) {
    // Tab-over-tab: paseo chip-center comparison instead of raw pointer x.
    return {
      kind: "artifact-tab-strip",
      groupId: target.groupId,
      index: computeTabDropIndex({
        overIndex: target.index,
        activeRect,
        overRect: targetRect,
      }),
    };
  }
  if (
    target.kind === "artifact-tab" ||
    target.kind === "artifact-tab-strip-end"
  ) {
    return {
      kind: "artifact-tab-strip",
      groupId: target.groupId,
      index: getArtifactTabDropIndexFromPoint(target, targetRect, point.x) ?? 0,
    };
  }
  if (
    target.kind === "artifact-tab-group-body" &&
    readEpicTabInTopLevelSplit(target.viewTabId)
  ) {
    return {
      kind: "artifact-tab-group-body",
      groupId: target.groupId,
      position: "center",
    };
  }
  return getEpicCanvasDropPreview(
    target,
    targetRect,
    point,
    // Product behavior: pane-body split actions are immediate across the whole
    // pane for in-task tiles, matching the pre-parity interaction. Strip
    // targets still win before this resolver runs, so tile reordering keeps its
    // precise geometry without shrinking the pane's split affordance.
    false,
  );
}

type LeftPanelRailDragSource = Extract<
  EpicCanvasDragSourceData,
  { readonly kind: typeof LEFT_PANEL_RAIL_ITEM_DND_TYPE }
>;

/**
 * Single source of truth for "left-panel drop → next rail". Both the
 * preview-time noop check and the drag-end commit resolve through this pure
 * function, so they can never disagree on what a drop does. Returns the next
 * rail (equal to `rail` for a no-op position) or null when the preview is not
 * a left-panel preview.
 *
 * A drop on a rail icon says one of three things (L-168): before it, after it,
 * or INTO it, which stacks the two panels into one body (L-166). A drop on the
 * sidebar body has the outer two only. It says the same thing whether the icon
 * came off the rail or off the panel body's own section header, which is why
 * `source.origin` does not part the branches.
 *
 * It resolves through the arrangement's own movers rather than a second copy
 * of them, so the app's rail drag and the editor's canvas drop place
 * a member by exactly the same rule.
 */
export function resolveRailForDrop(
  source: LeftPanelRailDragSource,
  preview: NonNullable<EpicCanvasDropPreview>,
  arrangement: LayoutArrangement,
): ReadonlyArray<RailEntry> | null {
  const carry = railDragCarry(source);
  if (preview.kind === "left-panel-rail" && preview.position === "combine") {
    // The middle band adds the carried panels to the target's stack (L-168,
    // L-181). `stackRailPanels` returns the arrangement it was given when
    // `railStackJoin` answers `same` - the two already stacked together - so
    // that drop reaches the "did anything change" guard and spends no undo
    // step.
    return normalizedRail(
      stackRailPanels(arrangement, source.panelId, preview.panelId, carry),
    );
  }
  if (
    preview.kind === "left-panel-rail" ||
    preview.kind === "left-panel-section"
  ) {
    return normalizedRail(
      moveRailPanelBeside(arrangement, {
        sourcePanelId: source.panelId,
        targetPanelId: preview.panelId,
        placeAfter: preview.position === "after",
        carry,
      }),
    );
  }
  if (preview.kind === "left-panel-rail-list") {
    return normalizedRail(
      moveRailPanelToEnd(arrangement, source.panelId, carry),
    );
  }
  return null;
}

/**
 * The rail a drop produces, held to the rail's own invariants.
 *
 * Normalised HERE rather than only in the store, because this function's other
 * caller is the no-op guard: a panel dropped back where it already is takes a
 * stack link out and puts it back in the same place, so comparing the raw
 * mover output against the stored rail called an identical layout a change and
 * spent an undo step on it (L-166).
 */
function normalizedRail(
  arrangement: LayoutArrangement,
): ReadonlyArray<RailEntry> {
  return normalizeRail(arrangement.rail);
}

export function isLeftPanelDropNoop(
  source: EpicCanvasDragSourceData,
  preview: EpicCanvasDropPreview,
): boolean {
  if (source.kind !== LEFT_PANEL_RAIL_ITEM_DND_TYPE) return false;
  if (preview === null) return false;
  const arrangement = currentLayoutArrangement();
  const nextRail = resolveRailForDrop(source, preview, arrangement);
  return nextRail !== null && areRailsEqual(arrangement.rail, nextRail);
}

// ── Commits ─────────────────────────────────────────────────────────────────

function commitArtifactTabDrop(
  source: Extract<
    EpicCanvasDragSourceData,
    { readonly kind: typeof ARTIFACT_TAB_DND_TYPE }
  >,
  target: EpicCanvasDropTargetData,
  preview: NonNullable<EpicCanvasDropPreview>,
  navigateNested: NavigateNestedFocus,
): boolean {
  const canvasStore = useEpicCanvasStore.getState();
  if (preview.kind === "artifact-tab-strip") {
    navigateNested(
      source.epicId,
      source.viewTabId,
      () =>
        canvasStore.prepareMoveActiveTabOnTabStripFocusTarget(
          source.viewTabId,
          {
            sourcePaneId: source.sourceGroupId,
            tabId: source.tabId,
            targetPaneId: preview.groupId,
            targetIndex: preview.index,
          },
        ),
      "user",
    );
    return true;
  }
  if (
    preview.kind === "artifact-tab-group-body" &&
    (preview.position === "center" ||
      readEpicTabInTopLevelSplit(source.viewTabId))
  ) {
    navigateNested(
      source.epicId,
      source.viewTabId,
      () =>
        canvasStore.prepareMoveActiveTabOnTabStripFocusTarget(
          source.viewTabId,
          {
            sourcePaneId: source.sourceGroupId,
            tabId: source.tabId,
            targetPaneId: preview.groupId,
            targetIndex:
              target.kind === "artifact-tab-group-body" ? target.tabCount : 0,
          },
        ),
      "user",
    );
    return true;
  }
  if (
    preview.kind === "artifact-tab-group-body" &&
    preview.position !== "center"
  ) {
    const position = preview.position;
    navigateNested(
      source.epicId,
      source.viewTabId,
      () =>
        canvasStore.prepareSplitPaneWithTabFocusTarget(source.viewTabId, {
          sourcePaneId: source.sourceGroupId,
          tabId: source.tabId,
          targetPaneId: preview.groupId,
          position,
        }),
      "user",
    );
    return true;
  }
  return false;
}

/**
 * Shared canvas placement for every "open a tile ref" source kind (sidebar
 * node, git-diff tile, workspace file). `artifact-tab` and left-panel sources
 * keep their own commit paths because they are structurally different
 * (move-vs-open / separate store).
 */
function placeResolvedCanvasTile(
  resolved: {
    readonly epicId: string;
    readonly requested: RequestedChatTile;
    readonly selectedInstanceId: string | null;
    readonly target: EpicCanvasDropTargetData;
    readonly preview: NonNullable<EpicCanvasDropPreview>;
    /** The open-tile move's {@link TileOpenIntent.adoptHtmlVersion}. */
    readonly adoptHtmlVersion: boolean;
  },
  navigateNested: NavigateNestedFocus,
): boolean {
  const {
    epicId,
    requested,
    selectedInstanceId,
    target,
    preview,
    adoptHtmlVersion,
  } = resolved;
  const { node: tile } = requested;
  // A Bots list's own drop is its own (`TaskBotOrderDropTargetData.drop`).
  if (
    preview.kind === "left-panel-rail" ||
    preview.kind === "left-panel-rail-list" ||
    preview.kind === "left-panel-section" ||
    preview.kind === TASK_BOT_ORDER_DROP_TARGET_TYPE
  ) {
    return false;
  }
  // A drop position IS the placement decision, so it travels as the intent's
  // explicit placement - center lands as a tab at the drop index, an
  // edge splits. Everything else (focus, route, analytics) is the resolver's.
  //
  // A ref ALREADY OPEN in this canvas moves to the drop target instead of
  // opening: dedupe would otherwise resolve to focus-existing and ignore the
  // position the user dropped at. This is the same resolution the pre-intent
  // `insertNodeOnTabStrip` / `splitPaneAtEdge` did for a `node` source, only
  // spelled at the call site now that placement travels in the intent.
  // A drop names a tab slot or an edge, never a `beside` placement - that one
  // defers its shape to a setting, and a drop position has no shape to defer.
  const openAt = (
    viewTabId: string,
    placement: Exclude<ExplicitTilePlacement, { kind: "beside" }>,
  ): boolean => {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[viewTabId];
    const selectedPane =
      selectedInstanceId === null
        ? undefined
        : findPaneHoldingTile(canvas?.root ?? null, selectedInstanceId);
    if (selectedInstanceId !== null && selectedPane === undefined) return false;
    const existing =
      selectedPane !== undefined && selectedInstanceId !== null
        ? { paneId: selectedPane.id, instanceId: selectedInstanceId }
        : findOpenTileInTab(viewTabId, tile);
    if (existing !== null) {
      const canvasStore = useEpicCanvasStore.getState();
      adoptIntentHtmlVersion(
        { node: tile, store: canvasStore, adoptHtmlVersion },
        viewTabId,
        existing.instanceId,
      );
      notePersonTileOpening(existing.instanceId);
      const landed = navigateNested(
        epicId,
        viewTabId,
        () => {
          if (placement.kind === "split") {
            return canvasStore.prepareSplitPaneWithTabFocusTarget(viewTabId, {
              sourcePaneId: existing.paneId,
              tabId: existing.instanceId,
              targetPaneId: placement.paneId,
              position: placement.edge,
            });
          }
          canvasStore.prepareMoveActiveTabOnTabStripFocusTarget(viewTabId, {
            sourcePaneId: existing.paneId,
            tabId: existing.instanceId,
            targetPaneId: placement.paneId,
            targetIndex: placement.index ?? 0,
          });
          // The move names no target unless the tile was in front already, and
          // it often is not: a press inside a chat fronts the chat. The moved
          // tile comes to the front either way, as one the drop opened would.
          return canvasStore.prepareSetActiveTileTabFocusTarget(
            viewTabId,
            placement.paneId,
            existing.instanceId,
          );
        },
        "user",
      );
      return (
        selectedInstanceId === null ||
        landed?.tileInstanceId === existing.instanceId
      );
    }
    openTileWithNavigation(
      {
        ...requested,
        target: { tabId: viewTabId },
        gesture: "explicit",
        modifiers: null,
        placement,
        dedupe: true,
        source: "direct_ui",
      },
      navigateNested,
      // A drag is the person's hand.
      { ...MANUAL_TILE_OPEN, provenance: "user" },
    );
    return true;
  };
  if (
    target.kind === "left-panel-rail-item" ||
    target.kind === "left-panel-rail-list" ||
    target.kind === "left-panel-body"
  ) {
    return false;
  }
  if (preview.kind === "artifact-tab-strip") {
    return openAt(target.viewTabId, {
      kind: "tab",
      paneId: preview.groupId,
      index: preview.index,
    });
  }
  if (preview.position === "center") {
    return openAt(target.viewTabId, {
      kind: "tab",
      paneId: preview.groupId,
      index: target.kind === "artifact-tab-group-body" ? target.tabCount : 0,
    });
  }
  return openAt(target.viewTabId, {
    kind: "split",
    paneId: preview.groupId,
    edge: preview.position,
  });
}

export function commitResolvedCanvasDrop(
  drop: ResolvedEpicCanvasDrop,
  navigateNested: NavigateNestedFocus,
): boolean {
  if (drop.preview === null) return false;
  if (!isCanvasDropCompatible(drop.source, drop.target)) return false;
  if (drop.source.kind === ARTIFACT_TAB_DND_TYPE) {
    return commitArtifactTabDrop(
      drop.source,
      drop.target,
      drop.preview,
      navigateNested,
    );
  }
  if (drop.source.kind === LEFT_PANEL_RAIL_ITEM_DND_TYPE) {
    const arrangement = currentLayoutArrangement();
    const nextRail = resolveRailForDrop(drop.source, drop.preview, arrangement);
    if (nextRail !== null && !areRailsEqual(arrangement.rail, nextRail)) {
      applyRail(nextRail);
      // A joining member opens with its section showing (L-170). Said at the
      // COMMIT rather than inside the resolver, which is pure: the resolver
      // answers what the rail becomes, and this is a fact about the two
      // panels' own drawing state.
      if (
        drop.preview.kind === "left-panel-rail" &&
        drop.preview.position === "combine"
      ) {
        expandJoinedPanelSections(drop.source.panelId, drop.preview.panelId);
      }
      return true;
    }
    return false;
  }
  const requested = droppedTile(drop.source);
  if (requested === null) return false;
  dropWaitingChatOpen(drop.source.viewTabId);
  return openDroppedTile(
    { source: drop.source, target: drop.target, preview: drop.preview },
    requested,
    navigateNested,
  );
}

/** Opens what was dropped, at once or when the computer it asks has answered. */
function openDroppedTile(
  drop: {
    readonly source: TaskDragSourceData;
    readonly target: EpicCanvasDropTargetData;
    readonly preview: NonNullable<EpicCanvasDropPreview>;
  },
  requested: RequestedChatTile,
  navigateNested: NavigateNestedFocus,
): boolean {
  const { source, target, preview } = drop;
  // Before a tab that is already open is looked for, to be moved.
  const selected = placeChatTile(
    { ...requested, tabId: source.viewTabId, fresh: false },
    (publication) => {
      openDroppedTile(drop, { ...requested, publication }, navigateNested);
    },
    true,
  );
  if (selected === null) return true;
  const { tile, selectedInstanceId, onOpened } = selected;
  const placed = placeResolvedCanvasTile(
    {
      epicId: source.epicId,
      requested: { ...requested, node: tile },
      selectedInstanceId,
      target,
      preview,
      adoptHtmlVersion:
        source.kind === CHAT_ARTIFACT_DND_TYPE &&
        source.artifact.shownHtmlVersion !== undefined,
    },
    navigateNested,
  );
  if (placed) {
    requestConnectForDroppedSimulator(source);
    onOpened?.(tile.instanceId);
    goToDroppedPlace(source, tile, selectedInstanceId, source.viewTabId);
  }
  return placed;
}

export interface HeaderStripDropResult {
  readonly epicId: string;
  readonly tabId: string;
}

/**
 * Drop of a canvas source onto the header tab strip. An existing artifact
 * tab tears off into a fresh header tab (MOVE semantics: `tearOffTabIntoNew
 * HeaderTab` preserves the tile's own instanceId, only the new header tab
 * record gets a fresh id; sidebar state is copied); every other openable
 * source opens in a new header tab at the insertion index. Returns the new
 * header tab for navigation.
 */
export function commitHeaderStripDrop(
  source: EpicCanvasDragSourceData,
  insertIndex: number,
): HeaderStripDropResult | null {
  if (!canDropOnHeaderStrip(source)) return null;
  const canvasStore = useEpicCanvasStore.getState();
  if (source.kind === ARTIFACT_TAB_DND_TYPE) {
    const tabId = canvasStore.tearOffTabIntoNewHeaderTab({
      sourceTabId: source.viewTabId,
      sourcePaneId: source.sourceGroupId,
      sourceTileTabId: source.tabId,
      insertIndex,
    });
    if (tabId === null) return null;
    copyEpicSidebarTabState(source.viewTabId, tabId);
    return { epicId: source.epicId, tabId };
  }
  const requested = droppedTile(source);
  if (requested === null) return null;
  const tile = chatTileInOwnHeaderTab({
    ...requested,
    tabId: source.viewTabId,
  });
  // Single store write: the new header tab lands directly at `insertIndex`
  // (mirrors `tearOffTabIntoNewHeaderTab`), so the tab-sync subscriber never
  // observes a transient appended-at-the-end order.
  const tabId = canvasStore.openTileInNewTab(source.epicId, tile, insertIndex);
  if (tabId === null) return null;
  notePersonTileOpening(tile.instanceId);
  copyEpicSidebarTabState(source.viewTabId, tabId);
  requestConnectForDroppedSimulator(source);
  goToDroppedPlace(source, tile, tile.instanceId, tabId);
  return { epicId: source.epicId, tabId };
}

/**
 * A dropped link to a line of a file, or name of a chat whose click goes to a
 * message in it, goes there, as its click does. Only in the tile the drop
 * opened: a drop on a pane that has just closed opens none, and a chat's
 * published copy takes no jump, so either would go there whenever it was next
 * opened; and another tab showing the same chat would take the jump first.
 */
function goToDroppedPlace(
  source: EpicCanvasDragSourceData,
  tile: EpicCanvasTileRef,
  selectedInstanceId: string | null,
  viewTabId: string,
): void {
  const instanceId =
    selectedInstanceId ?? findOpenTileInTab(viewTabId, tile)?.instanceId;
  if (instanceId === undefined) return;
  if (source.kind === WORKSPACE_FILE_DND_TYPE && source.reveal) {
    const { line, col } = source.reveal;
    setWorkspaceFileRevealTarget(viewTabId, tile.id, line, col);
  }
  if (
    source.kind === SIDEBAR_NODE_DND_TYPE &&
    source.jump &&
    tile.type === "chat"
  ) {
    useChatTranscriptJumpStore
      .getState()
      .requestTileJump(tile.hostId, tile.id, instanceId, source.jump);
  }
}

/**
 * A dropped simulator row said "watch this" as a row click does, so its tile
 * connects without asking again. Filed once the drop has placed the tile: a
 * refused drop must leave no request for a later tile to act on.
 */
function requestConnectForDroppedSimulator(
  source: EpicCanvasDragSourceData,
): void {
  if (source.kind !== SIMULATOR_TILE_DND_TYPE) return;
  requestSimulatorConnect(source.tile.id);
}

export interface SidebarReparentDropInput {
  readonly epicId: string;
  readonly sourceNodeId: string;
  /** The new parent (a row's nodeId) or null to un-nest to root. */
  readonly newParentId: string | null;
  /** The panel the drop landed in - gates a root (un-nest) drop by family. */
  readonly panelId: RootCreatePanelId;
  /** The canvas tab the drop happened in - scopes the new-parent expand. */
  readonly viewTabId: string;
  /** What the drag was bound to when it began (`sidebarDragBinding`). */
  readonly binding: SidebarDragBinding;
}

/**
 * Whether a released sidebar drop still holds (Decision D: this re-check
 * closes the drag-over->drag-end TOCTOU), read from what the drag was bound
 * to when it began: for the index, its bound row (`boundSidebarRow`, which
 * also pins the move to the handle `handle` must be) and the tab's sidebar
 * drawing the bound session; else the projected tree. A drag bound to the
 * index never reads the projection here, which holds no artifact rows; the
 * write queue then admits the move on that session's own pins and listed
 * rows. Only an artifact moves: a chat is never nested under another, nor
 * moved to the top level, by a drag (the preview offers no such drop either).
 */
function sidebarReparentDrop(
  handle: OpenEpicStoreHandle,
  input: SidebarReparentDropInput,
): SidebarIndexMove | "projection" | null {
  const { binding } = input;
  if (binding.kind === "refused") return null;
  if (binding.kind === "index") {
    const drag = {
      epicId: input.epicId,
      viewTabId: input.viewTabId,
      nodeId: input.sourceNodeId,
    };
    if (boundSidebarRow(binding, drag) === null) return null;
    return readSidebarIndexMove({
      session: binding.session,
      tabId: input.viewTabId,
      panelId: input.panelId,
      sourceId: input.sourceNodeId,
      nextParent: input.newParentId,
    });
  }
  if (
    !sidebarProjectionBindingHolds(binding, {
      epicId: input.epicId,
      viewTabId: input.viewTabId,
      nodeId: input.sourceNodeId,
    })
  )
    return null;
  const evaluation = canReparentProjected(
    handle.store.getState().tree,
    input.sourceNodeId,
    input.newParentId,
  );
  return evaluation.ok &&
    evaluation.node.family === "artifact" &&
    (input.newParentId !== null ||
      evaluation.node.family === PANEL_NODE_FAMILY[input.panelId])
    ? "projection"
    : null;
}

/**
 * Imperative reparent commit for a `sidebar-node` released on a reparent
 * target. Resolves the live epic session via the registry (`peek`, never
 * `acquire`), re-checks the drop (`sidebarReparentDrop`), then enqueues
 * the artifact's `reparent-artifact` write command.
 *
 * Silent no-op when the session is gone or the re-check fails - matching the
 * "invalid drop = silent cancel" rule. `handleDragEnd` ends the drag in a
 * `finally`, so no escape from this function can strand the session.
 */
export function commitSidebarReparentDrop(
  input: SidebarReparentDropInput,
): void {
  const handle = getOpenEpicRegistry().peek(input.epicId);
  if (handle === null) return;
  const drop = sidebarReparentDrop(handle, input);
  if (drop === null) return;
  // Artifacts, whose pointer lives in the doc, move through the write-command
  // queue. A rejection is logged, never toasted: an invalid drop is a silent
  // cancel by this file's own rule, and two reads of one tree disagreeing is
  // an internal invariant mismatch the user cannot act on.
  //
  // The surface reacts to the projected write-command list; the RESULT, the
  // id the queue mints over the bridge, is read only to follow the move
  // across a session replaced under it, which ends the move's wait
  // unanswered and is never listed by the successor's sync status. The
  // REJECTION is handled in the same `then`: the submission is async and
  // rejects on a worker-handler or bridge-response fault, and a bare `void`
  // turned every one of those into an unhandled rejection that also lost the
  // only record that this drop recorded no command at all.
  const { binding } = input;
  const drawnMove =
    drop !== "projection" && binding.kind === "index"
      ? {
          source: {
            identity: binding.identity,
            value: drop.source.artifact.parentId,
          },
          sourcePath: drop.sourcePath,
          destination: drop.destination,
        }
      : undefined;
  const submit = (): "busy" | Promise<string | null> =>
    handle.store.getState().submitWriteCommand({
      kind: "reparent-artifact",
      artifactId: input.sourceNodeId,
      parentId: input.newParentId,
      ...(drawnMove === undefined ? {} : { drawnMove }),
    });
  const submission =
    binding.kind === "index"
      ? withBoundSourcePin(binding, input.sourceNodeId, submit)
      : submit();
  if (submission === "busy") return;
  void submission.then(
    (commandId) => {
      if (commandId === null) return;
      void handle.store
        .getState()
        .waitForWriteCommand(commandId)
        .catch((error: unknown) => {
          if (error instanceof EpicSessionEndedError)
            noticeWriteEndedWithReplacedSession(handle);
        });
    },
    (error: unknown) => {
      // No teardown arm here, deliberately. Teardown is already absorbed
      // UPSTREAM: the submission runs through `callOrNullOnTeardown`, which
      // maps `BridgeDisposedError` to a `null` answer and rethrows
      // everything else. So a rejection that reaches this point is by
      // construction a genuine fault - a worker handler that threw, a bridge
      // response that did not match - and every one of them is worth the
      // log. (`EpicSessionEndedError` is raised only by
      // `waitForWriteCommand`, handled above.)
      //
      // Logged, never toasted - this file's own rule for a reparent that
      // does not commit, stated in the comment above.
      appLogger.error(
        "[epic-dnd] artifact reparent enqueue rejected",
        {
          epicId: input.epicId,
          sourceNodeId: input.sourceNodeId,
          newParentId: input.newParentId,
        },
        error,
      );
    },
  );
  // Reveal the moved node under its new parent: a quick drop onto a collapsed
  // or previously-leaf row only flips `parentId`, and spring-load only fires
  // after a 450ms hover on rows that already had children - so without this the
  // node would appear to vanish until the user manually expands the parent.
  // `expand` is idempotent (no-op for an already-expanded parent); a root
  // (un-nest) drop has no parent to expand.
  if (input.newParentId !== null) {
    useEpicSidebarExpansionStore
      .getState()
      .expand(input.viewTabId, input.panelId, input.newParentId);
  }
}
