import { plainTerminalFleetIdentityKey } from "@traycer/protocol/host/terminal/plain-schemas";
import type {
  BrowserSessionTileRef,
  DropPosition,
  EpicTerminalRef,
  GitDiffTileRef,
  ManagedCommandOutputTileRef,
  PrDiffTileRef,
  SimulatorTileRef,
  SnapshotDiffTileRef,
  WorkspaceFileRef,
} from "@/stores/epics/canvas/types";
import {
  isBrowserSessionTileRef,
  isDiffTileRef,
  isManagedCommandOutputTileRef,
  isPrDiffTileRef,
  isSimulatorTileRef,
  isWorkspaceFileRef,
} from "@/stores/epics/canvas/types";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  htmlArtifactVersionSelectionSchema,
  type HtmlArtifactVersionSelection,
} from "@traycer/protocol/host/epic/html-artifact-versions";
import { isEpicArtifactKind } from "@/lib/artifacts/node-display";
import { parseTileRef } from "@/stores/epics/canvas/tile-schema";
import { resolveSplitDropPosition } from "@/components/epic-canvas/dnd/pane-drop-geometry";
import { resolvePaneCorridorPosition } from "@/components/epic-canvas/dnd/pane-corridor-geometry";
import {
  ROOT_CREATE_PANEL_IDS,
  type RootCreatePanelId,
} from "@/stores/epics/left-panel-store";
import { isRailPanelId, type RailPanelId } from "@/lib/left-panel-ids";
import type { RailDragCarry } from "@/lib/layout/layout-arrangement";
import type { ChatTranscriptJumpTarget } from "@/stores/chats/chat-transcript-jump-store";
import type { NodeFamily } from "@/lib/reparent-rules";

/**
 * Each root-create panel owns exactly one node family. Single source of truth
 * for the panel→family mapping shared by the reparent preview gate
 * (`root-dnd-provider`) and the drag-end commit re-check (`root-dnd-commits`),
 * so the two cannot drift.
 */
export const PANEL_NODE_FAMILY: Readonly<
  Record<RootCreatePanelId, NodeFamily>
> = {
  chats: "agent",
  artifacts: "artifact",
};

/**
 * How far (px) a finger may drift while it holds a task panel row and still
 * lift it (`EpicCanvasTouchSensor`). It lives here, apart from the sensor, so
 * a row reads it without loading the sensor.
 */
export const TOUCH_HOLD_DRAG_TOLERANCE = 8;

export const ARTIFACT_TAB_DND_TYPE = "artifact-tab";
export const SIDEBAR_NODE_DND_TYPE = "sidebar-node";
export const TERMINAL_TILE_DND_TYPE = "terminal-tile";
export const BROWSER_TILE_DND_TYPE = "browser-tile";
export const SIMULATOR_TILE_DND_TYPE = "simulator-tile";
export const DIFF_TILE_DND_TYPE = "diff-tile";
export const WORKSPACE_FILE_DND_TYPE = "workspace-file";
export const WORKSPACE_FOLDER_DND_TYPE = "workspace-folder";
export const CHAT_ARTIFACT_DND_TYPE = "chat-artifact";
export const ACTIVE_AGENT_DND_TYPE = "active-agent";
export const MANAGED_COMMAND_OUTPUT_DND_TYPE = "managed-command-output";
export const LEFT_PANEL_RAIL_ITEM_DND_TYPE = "left-panel-rail-item";
export const COMPOSER_ATTACHMENT_DROP_TARGET_TYPE =
  "composer-attachment-drop-target";
export const TASK_BOT_ORDER_DROP_TARGET_TYPE = "task-bot-order";
export const EPIC_CANVAS_DND_SOURCE_TYPES = [
  ARTIFACT_TAB_DND_TYPE,
  SIDEBAR_NODE_DND_TYPE,
  TERMINAL_TILE_DND_TYPE,
  BROWSER_TILE_DND_TYPE,
  SIMULATOR_TILE_DND_TYPE,
  DIFF_TILE_DND_TYPE,
  WORKSPACE_FILE_DND_TYPE,
  CHAT_ARTIFACT_DND_TYPE,
  ACTIVE_AGENT_DND_TYPE,
  MANAGED_COMMAND_OUTPUT_DND_TYPE,
];

export interface RectLike {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface PointLike {
  readonly x: number;
  readonly y: number;
}

/**
 * Every canvas-openable source carries the epic + view-tab it is dragged
 * FROM. The root DndContext lives at the app shell (outside any epic
 * session provider), so commits resolve their epic/tab scope from the
 * payloads instead of from React context.
 */
export interface EpicCanvasArtifactTabDragData {
  readonly kind: typeof ARTIFACT_TAB_DND_TYPE;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly sourceGroupId: string;
  readonly tabId: string;
  readonly isPreview: boolean;
}

export interface EpicCanvasSidebarNodeDragData {
  readonly kind: typeof SIDEBAR_NODE_DND_TYPE;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly hostId: string;
  readonly nodeId: string;
  /**
   * The owner of the chat the row stood for at drag start, `null` for an
   * artifact or a row that names none. With `hostId` it tells the dragged
   * chat from another person's chat under the same id (a fork keeps its
   * source's id).
   */
  readonly ownerUserId: string | null;
  /** `RequestedChatTile`'s, where the row's list knows it. */
  readonly publishedChatId?: string;
  /**
   * A chat of the task, dragged from its task panel row or from its name
   * anywhere else: on a message box it becomes the chip the box's @-menu gives
   * for that chat, and on the canvas it opens the tile a click on it opens.
   * `false` for an artifact row.
   */
  readonly chatRow: boolean;
  /**
   * The row can only be mentioned: a task panel chat row that a click does
   * not open (set aside, or a bot being moved), whose only drop is a message
   * box.
   */
  readonly mentionOnly: boolean;
  /**
   * Which task panel row was dragged, `null` for any other row. A `bot` row
   * can also be dropped on a gap in its own Bots list to reorder it; a
   * `teammate-bot` row can only be (see {@link isBotOrderOnlySource}).
   */
  readonly rowKind: TaskPanelDragRowKind | null;
  /** The row's title, for the chip of a row this window holds no chat for. */
  readonly title: string | null;
  /** Where in the chat a click on the dragged name goes. */
  readonly jump?: ChatNameJump;
}

/** The message a Sent or Received card is about, in the other chat. */
export type ChatNameJump = Extract<
  ChatTranscriptJumpTarget,
  { readonly kind: "message" | "receipt" }
>;

export const TASK_PANEL_DRAG_ROW_KINDS = [
  "bot",
  "thread",
  "teammate-bot",
] as const;
export type TaskPanelDragRowKind = (typeof TASK_PANEL_DRAG_ROW_KINDS)[number];

/**
 * A teammate's bot row in the Bots list: its only drop is a gap in that list,
 * which reorders it in the person's own Bots order. It is never mentioned,
 * opened on the canvas or put in a tab.
 */
export function isBotOrderOnlySource(
  source: EpicCanvasDragSourceData | null,
): boolean {
  return (
    source?.kind === SIDEBAR_NODE_DND_TYPE && source.rowKind === "teammate-bot"
  );
}

export interface EpicCanvasTerminalTileDragData {
  readonly kind: typeof TERMINAL_TILE_DND_TYPE;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly tile: EpicTerminalRef;
}

export interface EpicCanvasBrowserTileDragData {
  readonly kind: typeof BROWSER_TILE_DND_TYPE;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly tile: BrowserSessionTileRef;
}

/**
 * A Simulators-panel row dragged out. The ref names the row's instance, and
 * the drop files a connect request for it: the placed tile attaches to the
 * person's session, or opens one, as a row click's tile does.
 */
export interface EpicCanvasSimulatorTileDragData {
  readonly kind: typeof SIMULATOR_TILE_DND_TYPE;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly tile: SimulatorTileRef;
}

/** A changed file or a whole diff, carrying the tile a click on it opens. */
export interface EpicCanvasDiffTileDragData {
  readonly kind: typeof DIFF_TILE_DND_TYPE;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly tile: GitDiffTileRef | SnapshotDiffTileRef | PrDiffTileRef;
}

/**
 * A shell's Background-panel row or transcript-card door, dragged out to give
 * that shell's output window a place on the canvas. The tile ref is minted at the source (like a
 * terminal row), and one-window-per-command survives it: the ref's content id
 * IS the command id, so the drop resolves to a MOVE of the existing window
 * whenever one is already open.
 */
export interface EpicCanvasManagedCommandOutputDragData {
  readonly kind: typeof MANAGED_COMMAND_OUTPUT_DND_TYPE;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly tile: ManagedCommandOutputTileRef;
}

export interface EpicCanvasWorkspaceFileDragData {
  readonly kind: typeof WORKSPACE_FILE_DND_TYPE;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly ref: WorkspaceFileRef;
  /** The line a link to the file names, which a drop scrolls to. */
  readonly reveal?: {
    readonly line: number;
    readonly col: number | null;
  };
}

/**
 * A workspace directory row is mentionable but not canvas-openable, so it has
 * its own source shape instead of pretending to be a `WorkspaceFileRef`.
 * `folderPath` is the host-canonical, workspace-relative token (including its
 * trailing slash) used by the existing @-mention contract.
 */
export interface EpicCanvasWorkspaceFolderDragData {
  readonly kind: typeof WORKSPACE_FOLDER_DND_TYPE;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly hostId: string;
  readonly workspacePath: string;
  readonly folderPath: string;
  readonly name: string;
}

export interface EpicCanvasLeftPanelRailDragData {
  readonly kind: typeof LEFT_PANEL_RAIL_ITEM_DND_TYPE;
  readonly viewTabId: string;
  readonly panelId: RailPanelId;
  readonly origin: "rail" | "panel-section";
}

/**
 * What a rail drag carries (L-181): the rail's icon stands for its whole
 * stack, and a section header is one panel, which is how a member leaves.
 */
export function railDragCarry(
  source: EpicCanvasLeftPanelRailDragData,
): RailDragCarry {
  return source.origin === "rail" ? "stack" : "panel";
}

/**
 * A same-epic artifact reference dragged out of a chat message (a block
 * card or an inline chip). Self-describing: it carries the artifact's
 * IDENTITY so `sourceToTileRef` builds the tile ref directly, with no
 * lookup against the sidebar-tree projection or open-epic registry. No
 * `instanceId` - that is minted per drop at commit time (constraint C2).
 */
export interface EpicCanvasChatArtifactDragData {
  readonly kind: typeof CHAT_ARTIFACT_DND_TYPE;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly artifact: {
    readonly id: string;
    readonly type: EpicArtifactKind;
    readonly name: string;
    readonly hostId: string;
    /**
     * The HTML version the source has on show, `null` for Latest. A drop shows
     * it, also in a tile already open on another one. Absent from a source that
     * shows no version: its drop leaves an open tile on the one its reader
     * picked.
     */
    readonly shownHtmlVersion?: HtmlArtifactVersionSelection | null;
  };
}

/**
 * An agent row rendered outside the sidebar tree. Unlike `sidebar-node`, this
 * source carries its bound host explicitly: chat projections do not own host
 * identity, and resolving against the app's active host would violate the
 * tab-for-life host binding when another device is selected.
 */
export interface EpicCanvasActiveAgentDragData {
  readonly kind: typeof ACTIVE_AGENT_DND_TYPE;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly agent: {
    readonly id: string;
    readonly type: "chat";
    readonly name: string;
    readonly hostId: string;
  };
}

export type EpicCanvasDragSourceData =
  | EpicCanvasArtifactTabDragData
  | EpicCanvasSidebarNodeDragData
  | EpicCanvasTerminalTileDragData
  | EpicCanvasBrowserTileDragData
  | EpicCanvasSimulatorTileDragData
  | EpicCanvasDiffTileDragData
  | EpicCanvasWorkspaceFileDragData
  | EpicCanvasWorkspaceFolderDragData
  | EpicCanvasChatArtifactDragData
  | EpicCanvasActiveAgentDragData
  | EpicCanvasManagedCommandOutputDragData
  | EpicCanvasLeftPanelRailDragData;

/**
 * Ephemeral composer target data. The callbacks deliberately live in dnd-kit
 * `data`: the root DndContext is outside every composer/editor provider, while
 * the target owns the exact editor instance that must receive the attachment.
 */
export interface ComposerAttachmentDropTargetData {
  readonly kind: typeof COMPOSER_ATTACHMENT_DROP_TARGET_TYPE;
  readonly viewTabId: string;
  readonly accepts: (source: EpicCanvasDragSourceData) => boolean;
  /**
   * A drop the box takes without acting on it and without showing that it
   * accepts: it lands nowhere else, so nothing moves. A dragged chat the
   * box's @-menu does not offer is one, and the box says why while over it.
   */
  readonly swallows: (source: EpicCanvasDragSourceData) => boolean;
  readonly attach: (source: EpicCanvasDragSourceData) => void;
}

/**
 * Where a bot row dropped on its Bots list lands: before the bot whose rank
 * key is `before`, or at the end (`null`). The insertion line is drawn on the
 * `lineEdge` of the row `lineRowKey`. For a thread, "inside" highlights
 * the parent row itself and never changes the bot order.
 */
export interface TaskBotOrderDrop {
  readonly before: string | null;
  readonly lineRowKey: string;
  readonly lineEdge: "top" | "bottom" | "inside";
}

/**
 * A task's Bots list as the target of a bot row dragged to reorder it. Like a
 * message box, the list owns what a drop does, so its data carries the calls
 * the root context makes, read again at every pointer move and at release.
 */
export interface TaskBotOrderDropTargetData {
  readonly kind: typeof TASK_BOT_ORDER_DROP_TARGET_TYPE;
  readonly viewTabId: string;
  readonly epicId: string;
  /**
   * The mounted list: one task's list can be drawn twice in a view tab, and
   * only the one under the pointer draws the line.
   */
  readonly listId: string;
  /** Whether the list takes this drag as a reorder now. */
  readonly accepts: (source: EpicCanvasDragSourceData) => boolean;
  /**
   * The part of the screen the list's rows are seen in, `null` when it is
   * not laid out: a point outside it is not over the list.
   */
  readonly viewport: () => RectLike | null;
  /**
   * Where a release at `point` would land, `null` where it moves nothing:
   * the place the line is drawn at.
   */
  readonly preview: (
    source: EpicCanvasDragSourceData,
    point: PointLike,
  ) => TaskBotOrderDrop | null;
  /**
   * Releases the drag at `point`. It saves only the place the line was
   * showing (`displayed`), and only if a fresh look at `point` lands there.
   */
  readonly drop: (
    source: EpicCanvasDragSourceData,
    displayed: TaskBotOrderDrop | null,
    point: PointLike | null,
  ) => void;
  /** The drag left the list, or ended. */
  readonly leave: () => void;
}

/**
 * What a drop on a rail icon means (L-168).
 *
 * `before` and `after` only reorder. `combine` is the middle band: it adds the
 * carried panel to the target's STACK, which shares the sidebar body (L-166,
 * L-181), or makes a stack of the two.
 */
export type LeftPanelRailDropPosition = "before" | "after" | "combine";

/**
 * Which way a rail lays its slots out. The drop bands run along that axis, so
 * a rail item has to say which one it is: read down a row of icons and every
 * sideways drag stays inside the band it started in, which reads as a nest
 * rather than the reorder the gesture asked for.
 */
export type LeftPanelRailOrientation = "horizontal" | "vertical";

/**
 * Canvas drop targets carry the view-tab that owns them so the root-level
 * commit can address the right canvas without React context.
 */
export type EpicCanvasDropTargetData =
  | {
      readonly kind: "artifact-tab";
      readonly viewTabId: string;
      readonly groupId: string;
      readonly tabId: string;
      readonly index: number;
    }
  | {
      readonly kind: "artifact-tab-strip-end";
      readonly viewTabId: string;
      readonly groupId: string;
      readonly index: number;
    }
  | {
      readonly kind: "artifact-tab-group-body";
      readonly viewTabId: string;
      readonly groupId: string;
      readonly tabCount: number;
    }
  | {
      readonly kind: "left-panel-rail-item";
      readonly viewTabId?: string;
      readonly panelId: RailPanelId;
      readonly orientation: LeftPanelRailOrientation;
    }
  | {
      readonly kind: "left-panel-rail-list";
      readonly viewTabId?: string;
    }
  | {
      readonly kind: "left-panel-body";
      readonly viewTabId?: string;
      readonly panelId: RailPanelId;
    }
  | {
      /**
       * A sidebar tree row as a reparent drop target. `nodeId` is the new
       * parent; `panelId` scopes the spring-load `expand(viewTabId, panelId,
       * nodeId)` to the row's tree (chats vs artifacts). Same-family validity
       * is decided by the preview-time `canReparent` pre-flight, NOT here.
       */
      readonly kind: "sidebar-reparent-row";
      readonly epicId: string;
      readonly viewTabId: string;
      readonly nodeId: string;
      readonly panelId: RootCreatePanelId;
    }
  | {
      /** A panel body's empty space → un-nest the dragged node to root. */
      readonly kind: "sidebar-reparent-panel";
      readonly epicId: string;
      readonly viewTabId: string;
      readonly panelId: RootCreatePanelId;
    }
  | {
      /**
       * A display-only folder row in the artifacts tree. It is not an
       * artifact, so nothing is dropped into it, and it covers the panel
       * behind it: a drop here moves nothing. Hovering it opens it, as it
       * does a row's children, so the drag can reach the rows inside.
       */
      readonly kind: "sidebar-reparent-folder";
      readonly epicId: string;
      readonly viewTabId: string;
      readonly folderKey: string;
      readonly panelId: RootCreatePanelId;
    };

type EpicCanvasLeftPanelDropTargetData =
  | {
      readonly kind: "left-panel-rail-item";
      readonly viewTabId?: string;
      readonly panelId: RailPanelId;
      readonly orientation: LeftPanelRailOrientation;
    }
  | {
      readonly kind: "left-panel-rail-list";
      readonly viewTabId?: string;
    }
  | {
      readonly kind: "left-panel-body";
      readonly viewTabId?: string;
      readonly panelId: RailPanelId;
    };

export type EpicCanvasDropPreview =
  | {
      readonly kind: "artifact-tab-strip";
      readonly groupId: string;
      readonly index: number;
    }
  | {
      readonly kind: "artifact-tab-group-body";
      readonly groupId: string;
      readonly position: DropPosition;
    }
  | {
      readonly kind: "left-panel-rail";
      readonly viewTabId?: string;
      readonly panelId: RailPanelId;
      readonly position: LeftPanelRailDropPosition;
    }
  | {
      readonly kind: "left-panel-rail-list";
      readonly viewTabId?: string;
    }
  | {
      /**
       * A stacked section's header dropped inside its own stack's body: it
       * changes place in the stack, before or after `panelId` (L-181).
       */
      readonly kind: "left-panel-section";
      readonly viewTabId?: string;
      readonly panelId: RailPanelId;
      readonly position: Exclude<LeftPanelRailDropPosition, "combine">;
    }
  | ({
      /** A bot row over a gap in its own Bots list (`listId`). */
      readonly kind: typeof TASK_BOT_ORDER_DROP_TARGET_TYPE;
      readonly viewTabId: string;
      readonly listId: string;
    } & TaskBotOrderDrop)
  | null;

/** One section of the sidebar body, measured, for a reorder inside it. */
export interface LeftPanelSectionRect {
  readonly panelId: RailPanelId;
  readonly rect: RectLike;
}

/**
 * Where a section dropped inside its own stack's body lands: at the section
 * boundary nearest the pointer, among the OTHER sections (the dragged one is
 * left out, so the slot it leaves is not a place to aim at). `null` when there
 * is no other section to land beside.
 */
export function getLeftPanelSectionDropPreview(
  viewTabId: string | undefined,
  sections: ReadonlyArray<LeftPanelSectionRect>,
  point: PointLike,
): EpicCanvasDropPreview {
  const last = sections.at(-1);
  if (last === undefined) return null;
  const bottom = (rect: RectLike): number => rect.top + rect.height;
  const boundaries = [
    // Between two sections the boundary is the middle of whatever separates
    // them - the dragged section's own slot included.
    ...sections.map((section, index) => {
      const above = index === 0 ? null : sections[index - 1];
      return {
        panelId: section.panelId,
        position: "before" as const,
        y:
          above === null
            ? section.rect.top
            : (bottom(above.rect) + section.rect.top) / 2,
      };
    }),
    {
      panelId: last.panelId,
      position: "after" as const,
      y: bottom(last.rect),
    },
  ];
  const nearest = boundaries.reduce((best, boundary) =>
    Math.abs(boundary.y - point.y) < Math.abs(best.y - point.y)
      ? boundary
      : best,
  );
  return {
    kind: "left-panel-section",
    viewTabId,
    panelId: nearest.panelId,
    position: nearest.position,
  };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

export function getArtifactTabDragId(groupId: string, tabId: string): string {
  return `artifact-tab:${groupId}:${tabId}`;
}

export function getArtifactTabDropId(groupId: string, tabId: string): string {
  return `artifact-tab-target:${groupId}:${tabId}`;
}

export function getArtifactTabStripEndDropId(groupId: string): string {
  return `artifact-tab-strip-end:${groupId}`;
}

export function getArtifactTabGroupBodyDropId(groupId: string): string {
  return `artifact-tab-group-body:${groupId}`;
}

export function getSidebarNodeDragId(nodeId: string): string {
  return `sidebar-node:${nodeId}`;
}

/**
 * Active-agent rows are a second rendering of nodes already registered by the
 * sidebar. Key them by occurrence rather than node id so dnd-kit's registry
 * never collides with the sidebar row (or another open tile showing the same
 * active-agent list).
 */
export function getActiveAgentDragId(occurrenceKey: string): string {
  return `active-agent:${occurrenceKey}`;
}

export function getTerminalTileDragId(
  sessionId: string,
  hostId: string,
): string {
  return `terminal-tile:${plainTerminalFleetIdentityKey({ hostId, terminalId: sessionId })}`;
}

export function getBrowserTileDragId(
  hostId: string,
  sessionId: string,
  tabId: string,
): string {
  return `browser-tile:${JSON.stringify([hostId, sessionId, tabId])}`;
}

export function getSimulatorTileDragId(
  hostId: string,
  instanceKey: string,
): string {
  return `simulator-tile:${JSON.stringify([hostId, instanceKey])}`;
}

export function getDiffTileDragId(key: string): string {
  return `diff-tile:${key}`;
}

export function getManagedCommandOutputDragId(commandId: string): string {
  return `managed-command-output:${commandId}`;
}

export function getWorkspaceFileDragId(fileId: string): string {
  return `workspace-file:${fileId}`;
}

/**
 * The same artifact can appear many times in one thread (repeated update
 * cards, multiple inline mentions), so the drag id keys on a per-occurrence
 * value the caller supplies (a `useId()`), NOT the artifact id - otherwise
 * dnd-kit's registry collides on duplicate ids (constraint C3).
 */
export function getChatArtifactDragId(occurrenceKey: string): string {
  return `chat-artifact:${occurrenceKey}`;
}

/**
 * Keyed by the mounted row's occurrence, like an active-agent row: the same
 * chat can have a row in more than one mounted list at once.
 */
export function getTaskPanelChatDragId(occurrenceId: string): string {
  return `task-panel-chat:${occurrenceId}`;
}

/** Prevent one root dnd-kit registry from colliding across retained Epic panes. */
export function getPaneScopedDndId(viewTabId: string, id: string): string {
  return `${id}:pane:${viewTabId}`;
}

export function getLeftPanelRailDragId(panelId: string): string {
  return `left-panel-rail:${panelId}`;
}

export function getLeftPanelSectionDragId(panelId: string): string {
  return `left-panel-section:${panelId}`;
}

export function getLeftPanelRailDropId(panelId: string): string {
  return `left-panel-rail-target:${panelId}`;
}

export function getLeftPanelRailListDropId(epicId: string): string {
  return `left-panel-rail-list-target:${epicId}`;
}

export function getLeftPanelBodyDropId(
  epicId: string,
  panelId: string,
): string {
  return `left-panel-body-target:${epicId}:${panelId}`;
}

export function getSidebarReparentRowDropId(nodeId: string): string {
  return `sidebar-reparent-row:${nodeId}`;
}

export function getSidebarReparentPanelDropId(
  panelId: RootCreatePanelId,
): string {
  return `sidebar-reparent-panel:${panelId}`;
}

export function getSidebarReparentFolderDropId(folderKey: string): string {
  return `sidebar-reparent-folder:${folderKey}`;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isRootCreatePanelId(value: unknown): value is RootCreatePanelId {
  return ROOT_CREATE_PANEL_IDS.some((panelId) => panelId === value);
}

function isLeftPanelRailDragOrigin(
  value: unknown,
): value is EpicCanvasLeftPanelRailDragData["origin"] {
  return value === "rail" || value === "panel-section";
}

function isLeftPanelRailOrientation(
  value: unknown,
): value is LeftPanelRailOrientation {
  return value === "horizontal" || value === "vertical";
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

interface CanvasSourceScope {
  readonly epicId: string;
  readonly viewTabId: string;
}

function readCanvasSourceScope(
  value: Record<string, unknown>,
): CanvasSourceScope | null {
  if (!isNonEmptyString(value.epicId) || !isNonEmptyString(value.viewTabId)) {
    return null;
  }
  return { epicId: value.epicId, viewTabId: value.viewTabId };
}

function readArtifactTabSource(
  value: Record<string, unknown>,
): EpicCanvasDragSourceData | null {
  const scope = readCanvasSourceScope(value);
  if (
    scope === null ||
    !isNonEmptyString(value.sourceGroupId) ||
    !isNonEmptyString(value.tabId) ||
    typeof value.isPreview !== "boolean"
  ) {
    return null;
  }
  return {
    kind: ARTIFACT_TAB_DND_TYPE,
    ...scope,
    sourceGroupId: value.sourceGroupId,
    tabId: value.tabId,
    isPreview: value.isPreview,
  };
}

function readSidebarNodeSource(
  value: Record<string, unknown>,
): EpicCanvasDragSourceData | null {
  const scope = readCanvasSourceScope(value);
  if (
    scope === null ||
    !isNonEmptyString(value.hostId) ||
    !isNonEmptyString(value.nodeId)
  ) {
    return null;
  }
  return {
    kind: SIDEBAR_NODE_DND_TYPE,
    ...scope,
    hostId: value.hostId,
    nodeId: value.nodeId,
    ownerUserId: isNonEmptyString(value.ownerUserId) ? value.ownerUserId : null,
    publishedChatId: isNonEmptyString(value.publishedChatId)
      ? value.publishedChatId
      : undefined,
    chatRow: value.chatRow === true,
    mentionOnly: value.mentionOnly === true,
    rowKind: readTaskPanelDragRowKind(value.rowKind),
    title: typeof value.title === "string" ? value.title : null,
    jump: readChatNameJump(value.jump),
  };
}

function readChatNameJump(value: unknown): ChatNameJump | undefined {
  if (!isRecord(value)) return undefined;
  const { kind, messageId } = value;
  if (kind !== "message" && kind !== "receipt") return undefined;
  return isNonEmptyString(messageId) ? { kind, messageId } : undefined;
}

function readTaskPanelDragRowKind(value: unknown): TaskPanelDragRowKind | null {
  return TASK_PANEL_DRAG_ROW_KINDS.find((kind) => kind === value) ?? null;
}

function readDiffTileSource(
  value: Record<string, unknown>,
): EpicCanvasDragSourceData | null {
  const scope = readCanvasSourceScope(value);
  const ref = parseTileRef(value.tile);
  if (scope === null || ref === null) return null;
  if (!isDiffTileRef(ref) && !isPrDiffTileRef(ref)) return null;
  return { kind: DIFF_TILE_DND_TYPE, ...scope, tile: ref };
}

function readTerminalTileSource(
  value: Record<string, unknown>,
): EpicCanvasDragSourceData | null {
  const scope = readCanvasSourceScope(value);
  const ref = parseTileRef(value.tile);
  if (scope === null || ref === null || ref.type !== "terminal") return null;
  return { kind: TERMINAL_TILE_DND_TYPE, ...scope, tile: ref };
}

function readBrowserTileSource(
  value: Record<string, unknown>,
): EpicCanvasDragSourceData | null {
  const scope = readCanvasSourceScope(value);
  const ref = parseTileRef(value.tile);
  if (scope === null || ref === null || !isBrowserSessionTileRef(ref)) {
    return null;
  }
  return { kind: BROWSER_TILE_DND_TYPE, ...scope, tile: ref };
}

function readSimulatorTileSource(
  value: Record<string, unknown>,
): EpicCanvasDragSourceData | null {
  const scope = readCanvasSourceScope(value);
  const ref = parseTileRef(value.tile);
  if (scope === null || ref === null || !isSimulatorTileRef(ref)) return null;
  return { kind: SIMULATOR_TILE_DND_TYPE, ...scope, tile: ref };
}

function readManagedCommandOutputSource(
  value: Record<string, unknown>,
): EpicCanvasDragSourceData | null {
  const scope = readCanvasSourceScope(value);
  const ref = parseTileRef(value.tile);
  if (scope === null || ref === null || !isManagedCommandOutputTileRef(ref)) {
    return null;
  }
  return { kind: MANAGED_COMMAND_OUTPUT_DND_TYPE, ...scope, tile: ref };
}

function readWorkspaceFileSource(
  value: Record<string, unknown>,
): EpicCanvasDragSourceData | null {
  const scope = readCanvasSourceScope(value);
  const ref = parseTileRef(value.ref);
  if (scope === null || ref === null || !isWorkspaceFileRef(ref)) return null;
  return {
    kind: WORKSPACE_FILE_DND_TYPE,
    ...scope,
    ref,
    reveal: readFileReveal(value.reveal),
  };
}

function readFileReveal(
  value: unknown,
): EpicCanvasWorkspaceFileDragData["reveal"] {
  if (!isRecord(value) || typeof value.line !== "number") return undefined;
  return {
    line: value.line,
    col: typeof value.col === "number" ? value.col : null,
  };
}

function readWorkspaceFolderSource(
  value: Record<string, unknown>,
): EpicCanvasDragSourceData | null {
  const scope = readCanvasSourceScope(value);
  if (
    scope === null ||
    !isNonEmptyString(value.hostId) ||
    !isNonEmptyString(value.workspacePath) ||
    !isNonEmptyString(value.folderPath) ||
    !value.folderPath.endsWith("/") ||
    !isNonEmptyString(value.name)
  ) {
    return null;
  }
  return {
    kind: WORKSPACE_FOLDER_DND_TYPE,
    ...scope,
    hostId: value.hostId,
    workspacePath: value.workspacePath,
    folderPath: value.folderPath,
    name: value.name,
  };
}

const shownHtmlVersionSchema = lazySchema(() =>
  htmlArtifactVersionSelectionSchema.nullish(),
);

function readChatArtifactSource(
  value: Record<string, unknown>,
): EpicCanvasDragSourceData | null {
  const scope = readCanvasSourceScope(value);
  if (scope === null || !isRecord(value.artifact)) return null;
  const artifact = value.artifact;
  if (
    !isNonEmptyString(artifact.id) ||
    !isNonEmptyString(artifact.name) ||
    !isNonEmptyString(artifact.hostId) ||
    typeof artifact.type !== "string" ||
    !isEpicArtifactKind(artifact.type)
  ) {
    return null;
  }
  const shownHtmlVersion = shownHtmlVersionSchema.safeParse(
    artifact.shownHtmlVersion,
  );
  if (!shownHtmlVersion.success) return null;
  return {
    kind: CHAT_ARTIFACT_DND_TYPE,
    ...scope,
    artifact: {
      id: artifact.id,
      type: artifact.type,
      name: artifact.name,
      hostId: artifact.hostId,
      shownHtmlVersion: shownHtmlVersion.data,
    },
  };
}

function readActiveAgentSource(
  value: Record<string, unknown>,
): EpicCanvasDragSourceData | null {
  const scope = readCanvasSourceScope(value);
  if (scope === null || !isRecord(value.agent)) return null;
  const agent = value.agent;
  if (
    !isNonEmptyString(agent.id) ||
    !isNonEmptyString(agent.name) ||
    !isNonEmptyString(agent.hostId) ||
    agent.type !== "chat"
  ) {
    return null;
  }
  return {
    kind: ACTIVE_AGENT_DND_TYPE,
    ...scope,
    agent: {
      id: agent.id,
      type: agent.type,
      name: agent.name,
      hostId: agent.hostId,
    },
  };
}

function readLeftPanelRailItemSource(
  value: Record<string, unknown>,
): EpicCanvasDragSourceData | null {
  if (!isNonEmptyString(value.viewTabId)) return null;
  if (!isRailPanelId(value.panelId)) return null;
  if (!isLeftPanelRailDragOrigin(value.origin)) return null;
  return {
    kind: LEFT_PANEL_RAIL_ITEM_DND_TYPE,
    viewTabId: value.viewTabId,
    panelId: value.panelId,
    origin: value.origin,
  };
}

export function readEpicCanvasDragSourceData(
  value: unknown,
): EpicCanvasDragSourceData | null {
  if (!isRecord(value)) return null;
  if (value.kind === ARTIFACT_TAB_DND_TYPE) return readArtifactTabSource(value);
  if (value.kind === SIDEBAR_NODE_DND_TYPE) return readSidebarNodeSource(value);
  if (value.kind === TERMINAL_TILE_DND_TYPE)
    return readTerminalTileSource(value);
  if (value.kind === BROWSER_TILE_DND_TYPE) return readBrowserTileSource(value);
  if (value.kind === SIMULATOR_TILE_DND_TYPE)
    return readSimulatorTileSource(value);
  if (value.kind === DIFF_TILE_DND_TYPE) return readDiffTileSource(value);
  if (value.kind === WORKSPACE_FILE_DND_TYPE)
    return readWorkspaceFileSource(value);
  if (value.kind === WORKSPACE_FOLDER_DND_TYPE)
    return readWorkspaceFolderSource(value);
  if (value.kind === CHAT_ARTIFACT_DND_TYPE)
    return readChatArtifactSource(value);
  if (value.kind === ACTIVE_AGENT_DND_TYPE) return readActiveAgentSource(value);
  if (value.kind === MANAGED_COMMAND_OUTPUT_DND_TYPE)
    return readManagedCommandOutputSource(value);
  if (value.kind === LEFT_PANEL_RAIL_ITEM_DND_TYPE)
    return readLeftPanelRailItemSource(value);
  return null;
}

function isComposerAttachmentDropTargetData(
  value: unknown,
): value is ComposerAttachmentDropTargetData {
  if (!isRecord(value)) return false;
  return (
    value.kind === COMPOSER_ATTACHMENT_DROP_TARGET_TYPE &&
    isNonEmptyString(value.viewTabId) &&
    typeof value.accepts === "function" &&
    typeof value.swallows === "function" &&
    typeof value.attach === "function"
  );
}

export function readComposerAttachmentDropTargetData(
  value: unknown,
): ComposerAttachmentDropTargetData | null {
  return isComposerAttachmentDropTargetData(value) ? value : null;
}

function isTaskBotOrderDropTargetData(
  value: unknown,
): value is TaskBotOrderDropTargetData {
  if (!isRecord(value)) return false;
  return (
    value.kind === TASK_BOT_ORDER_DROP_TARGET_TYPE &&
    isNonEmptyString(value.viewTabId) &&
    isNonEmptyString(value.epicId) &&
    isNonEmptyString(value.listId) &&
    typeof value.accepts === "function" &&
    typeof value.viewport === "function" &&
    typeof value.preview === "function" &&
    typeof value.drop === "function" &&
    typeof value.leave === "function"
  );
}

export function readTaskBotOrderDropTargetData(
  value: unknown,
): TaskBotOrderDropTargetData | null {
  return isTaskBotOrderDropTargetData(value) ? value : null;
}

export function readEpicCanvasDropTargetData(
  value: unknown,
): EpicCanvasDropTargetData | null {
  if (!isRecord(value)) return null;
  const sidebarReparentTarget = readSidebarReparentDropTargetData(value);
  if (sidebarReparentTarget !== null) return sidebarReparentTarget;
  const leftPanelTarget = readLeftPanelDropTargetData(value);
  if (leftPanelTarget !== null) return leftPanelTarget;
  if (!isNonEmptyString(value.groupId) || !isNonEmptyString(value.viewTabId)) {
    return null;
  }

  if (value.kind === "artifact-tab") {
    if (!isNonEmptyString(value.tabId) || !isNonNegativeInteger(value.index)) {
      return null;
    }
    return {
      kind: "artifact-tab",
      viewTabId: value.viewTabId,
      groupId: value.groupId,
      tabId: value.tabId,
      index: value.index,
    };
  }

  if (value.kind === "artifact-tab-strip-end") {
    if (!isNonNegativeInteger(value.index)) return null;
    return {
      kind: "artifact-tab-strip-end",
      viewTabId: value.viewTabId,
      groupId: value.groupId,
      index: value.index,
    };
  }

  if (value.kind === "artifact-tab-group-body") {
    if (!isNonNegativeInteger(value.tabCount)) return null;
    return {
      kind: "artifact-tab-group-body",
      viewTabId: value.viewTabId,
      groupId: value.groupId,
      tabCount: value.tabCount,
    };
  }

  return null;
}

type EpicCanvasSidebarReparentDropTargetData = Extract<
  EpicCanvasDropTargetData,
  {
    readonly kind:
      | "sidebar-reparent-row"
      | "sidebar-reparent-panel"
      | "sidebar-reparent-folder";
  }
>;

function readSidebarReparentDropTargetData(
  value: Record<string, unknown>,
): EpicCanvasSidebarReparentDropTargetData | null {
  if (
    !isNonEmptyString(value.epicId) ||
    !isNonEmptyString(value.viewTabId) ||
    !isRootCreatePanelId(value.panelId)
  ) {
    return null;
  }
  const scope = {
    epicId: value.epicId,
    viewTabId: value.viewTabId,
    panelId: value.panelId,
  };
  switch (value.kind) {
    case "sidebar-reparent-row":
      return isNonEmptyString(value.nodeId)
        ? { kind: "sidebar-reparent-row", ...scope, nodeId: value.nodeId }
        : null;
    case "sidebar-reparent-folder":
      return isNonEmptyString(value.folderKey)
        ? {
            kind: "sidebar-reparent-folder",
            ...scope,
            folderKey: value.folderKey,
          }
        : null;
    case "sidebar-reparent-panel":
      return { kind: "sidebar-reparent-panel", ...scope };
    default:
      return null;
  }
}

function readLeftPanelDropTargetData(
  value: Record<string, unknown>,
): EpicCanvasLeftPanelDropTargetData | null {
  if (value.kind === "left-panel-rail-item") {
    if (
      !isNonEmptyString(value.viewTabId) ||
      !isRailPanelId(value.panelId) ||
      !isLeftPanelRailOrientation(value.orientation)
    ) {
      return null;
    }
    return {
      kind: "left-panel-rail-item",
      viewTabId: value.viewTabId,
      panelId: value.panelId,
      orientation: value.orientation,
    };
  }
  if (value.kind === "left-panel-rail-list") {
    if (!isNonEmptyString(value.viewTabId)) return null;
    return {
      kind: "left-panel-rail-list",
      viewTabId: value.viewTabId,
    };
  }
  if (value.kind === "left-panel-body") {
    if (!isNonEmptyString(value.viewTabId)) return null;
    if (!isRailPanelId(value.panelId)) return null;
    return {
      kind: "left-panel-body",
      viewTabId: value.viewTabId,
      panelId: value.panelId,
    };
  }
  return null;
}

/** Edge-side drop positions - the four half-splits (canonical in tile-tree.ts). */
export type { EdgeDropPosition } from "@/stores/epics/canvas/types";

/**
 * Optional corridor-aware pane-body resolution.
 *
 * Unlike `getEdgeDropPositionFromPoint`, this can answer "no target": the
 * neutral corridor is inert. The in-task tile interaction does not opt into
 * this geometry: its split feedback and commit remain immediate across the
 * full pane.
 */
export function getPaneCorridorPositionFromPoint(
  point: PointLike,
  rect: RectLike,
): DropPosition | null {
  const resolved = resolvePaneCorridorPosition({
    width: rect.width,
    height: rect.height,
    x: point.x - rect.left,
    y: point.y - rect.top,
  });
  return resolved === "corridor" ? null : resolved;
}

/**
 * Drop-zone detection over a pane body. Delegates to the paseo-ported
 * 15%-edge / 40%-center hit testing (`pane-drop-geometry.ts`). Never
 * returns `null` - every point inside the group's body resolves to one of
 * the five zones.
 */
export function getEdgeDropPositionFromPoint(
  point: PointLike,
  rect: RectLike,
): DropPosition {
  return resolveSplitDropPosition({
    width: rect.width,
    height: rect.height,
    x: point.x - rect.left,
    y: point.y - rect.top,
  });
}

export function getArtifactTabDropIndexFromPoint(
  target: EpicCanvasDropTargetData,
  rect: RectLike | null,
  pointerX: number,
): number | null {
  if (target.kind === "artifact-tab-group-body") return null;
  if (target.kind === "left-panel-rail-item") return null;
  if (target.kind === "left-panel-rail-list") return null;
  if (target.kind === "left-panel-body") return null;
  if (target.kind === "sidebar-reparent-row") return null;
  if (target.kind === "sidebar-reparent-panel") return null;
  if (target.kind === "sidebar-reparent-folder") return null;
  if (target.kind === "artifact-tab-strip-end") return target.index;
  if (rect === null) return target.index;
  if (pointerX < rect.left + rect.width / 2) return target.index;
  return target.index + 1;
}

/**
 * The rail's own drop bands, along whichever axis the slots are laid out on:
 * the outer 30% at each end reorders, the middle 40% stacks (L-168).
 *
 * The third band is back because the thing it commits is back: not the group
 * model L-155 deleted, but one explicit join between two adjacent panels
 * (L-166). Every surface that lays those slots out resolves through here - the
 * rail down a column (`"y"`) or across a row (`"x"`) - so the same gesture
 * reads the same way wherever it is made.
 */
export function getLeftPanelRailDropPositionOnAxis(
  point: PointLike,
  rect: RectLike,
  axis: "x" | "y",
): LeftPanelRailDropPosition {
  const offset = axis === "x" ? point.x - rect.left : point.y - rect.top;
  const extent = axis === "x" ? rect.width : rect.height;
  if (offset < extent * 0.3) return "before";
  if (offset > extent * 0.7) return "after";
  return "combine";
}

export function getEpicCanvasDropPreview(
  target: EpicCanvasDropTargetData,
  rect: RectLike | null,
  point: PointLike,
  /**
   * Opt-in corridor geometry can answer "no target". The production in-task
   * tile interaction passes `false` to retain the immediate five-position
   * pane split affordance.
   *
   * Required rather than defaulted: repo convention bans default parameters
   * (`fn(x = 1)`), and a silent `false` here is the difference between the
   * corridor being inert and ~84% of a pane committing a split.
   */
  useNeutralCorridor: boolean,
): EpicCanvasDropPreview {
  if (target.kind === "artifact-tab-group-body") {
    if (rect === null) {
      return {
        kind: "artifact-tab-group-body",
        groupId: target.groupId,
        position: "center",
      };
    }
    if (useNeutralCorridor) {
      const position = getPaneCorridorPositionFromPoint(point, rect);
      // Inert corridor: no preview at all, so nothing can be committed that
      // was never shown.
      if (position === null) return null;
      return {
        kind: "artifact-tab-group-body",
        groupId: target.groupId,
        position,
      };
    }
    return {
      kind: "artifact-tab-group-body",
      groupId: target.groupId,
      position: getEdgeDropPositionFromPoint(point, rect),
    };
  }
  if (target.kind === "left-panel-rail-item") {
    // A slot nothing has measured yet answers NO preview rather than a side:
    // committing "before" from a position the function could not
    // read is a reorder the user did not aim, and `resolveRailForDrop`
    // already treats a null preview as "commit nothing".
    if (rect === null) return null;
    const position = getLeftPanelRailDropPositionOnAxis(
      point,
      rect,
      target.orientation === "horizontal" ? "x" : "y",
    );
    // Whether the middle band joins is the rail's answer, not the target's:
    // it depends on the source too, so the rail draws the join from
    // `railStackJoin` and the commit obeys the same answer (L-181).
    return {
      kind: "left-panel-rail",
      viewTabId: target.viewTabId,
      panelId: target.panelId,
      position,
    };
  }
  if (target.kind === "left-panel-rail-list") {
    return {
      kind: "left-panel-rail-list",
      viewTabId: target.viewTabId,
    };
  }
  if (target.kind === "left-panel-body") {
    // The open body is the stack it draws, so a drop anywhere on it means
    // INTO that stack (L-182): the same middle-band join its rail icon takes,
    // aimed at the stack's top panel, which is the icon that stands for it.
    // What the join does with what is carried (join, or already there) is
    // the rail's own `railStackJoin`, read by the rail, the body and the
    // commit alike.
    return {
      kind: "left-panel-rail",
      viewTabId: target.viewTabId,
      panelId: target.panelId,
      position: "combine",
    };
  }
  // Sidebar reparent targets render their own row/panel highlight (via the
  // dnd-store reparent selectors), never a canvas drop preview.
  if (target.kind === "sidebar-reparent-row") return null;
  if (target.kind === "sidebar-reparent-panel") return null;
  if (target.kind === "sidebar-reparent-folder") return null;
  return {
    kind: "artifact-tab-strip",
    groupId: target.groupId,
    index: getArtifactTabDropIndexFromPoint(target, rect, point.x) ?? 0,
  };
}
