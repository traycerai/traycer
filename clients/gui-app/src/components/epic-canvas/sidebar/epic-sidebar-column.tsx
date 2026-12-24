import {
  readTaskTitleBusy,
  useTaskTitleBusy,
} from "@/hooks/epic/use-write-field-busy";
import { SidebarArtwork } from "@/components/layout/sidebar-artwork";
/**
 * Per-pane Epic sidebar. It is mounted beneath the same `EpicSessionProvider`
 * as its canvas, so split Epics retain independent sidebar/session ownership.
 *
 * The column draws the task's header across its top, the rail of the task's
 * panels under it, and the panel (or stack) the rail has open. Collapse is
 * CSS-only for the panel column (`hidden`, stays mounted) so expanding is
 * instant and panel DOM/scroll state survives; nothing in the canvas is
 * touched, so the canvas can never remount from a collapse. The rails still
 * swap (a vertical strip of the same icons at the pane's edge when collapsed,
 * horizontal when expanded) because both orientations register the same
 * dnd-kit droppable ids and must never be mounted together.
 *
 * Width is a single global persisted px value (`sidebarWidthPx`); the
 * resize handle mutates `style.width` per frame (zero React renders during
 * the drag) and commits once on pointer-up. The render-time `max-w-[50vw]`
 * cap matches the drag-time cap of half the layout row, so a persisted
 * width never starves the canvas on a small window. A window that has no room
 * for it folds the panel to its strip (`useDesktopRailFold`); one opened again
 * there leaves the canvas a pane's width and scrolls its icons.
 */
import { memo, useCallback, useMemo, useRef, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SidebarProvider } from "@/components/ui/sidebar";
import {
  EpicLeftPanelHost,
  EpicLeftPanelLoadingHost,
} from "@/components/epic-canvas/sidebar/epic-sidebar";
import {
  EpicLeftPanelRail,
  EpicLeftPanelStaticRail,
} from "@/components/epic-canvas/sidebar/epic-sidebar-rail";
import {
  ColumnTaskMenu,
  type ColumnTaskRename,
} from "@/components/epic-canvas/sidebar/column-task-menu";
import { SidebarKeybindingBridge } from "@/components/epic-canvas/sidebar/sidebar-keybinding-bridge";
import { ColumnEdgeContext } from "@/components/layout/column-edge-context";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { useHeaderTabTitle } from "@/components/layout/tabs/header-tab-presentation";
import { useNewTaskHandoff } from "@/stores/epics/use-new-task-handoff";
import { OpeningTaskMore } from "@/components/task-bots/task-panel/task-panel";
import { TaskBotsSearchDraftScope } from "@/components/task-bots/task-panel/task-bots-search-draft-scope";
import { TaskRailScope } from "@/components/task-bots/task-panel/task-rail-scope";
import { PanelTaskHeaderBody } from "@/components/epic-canvas/sidebar/panel-task-header-body";
import { TeamTaskChip } from "@/components/epics/team-task-chip";
import { useEpicOwningTeamId } from "@/hooks/epics/use-epic-owning-team";
import { MonogramChip } from "@/components/layout/tabs/monogram-chip";
import {
  sideTabTileOf,
  tabAutoTint,
} from "@/components/layout/tabs/tab-identity";
import { useHeaderTabAppearance } from "@/hooks/appearance/use-header-tab-appearance";
import {
  useEpicSnapshotFetchError,
  useEpicSnapshotLoaded,
  useRegisteredEpicLocalHome,
  useRegisteredEpicPermissionRole,
  useRegisteredEpicTitleGenerating,
} from "@/lib/epic-selectors";
import {
  SIDE_TAB_TITLE_CLASS,
  SIDE_TAB_TITLE_INPUT_CLASS,
} from "@/components/layout/tabs/side-strip/side-strip-tokens";
import {
  useInlineRename,
  type InlineRename,
} from "@/hooks/ui/use-inline-rename";
import { isEditableRole } from "@/lib/epic-permissions";
import { getEpicSessionHandleHostClient } from "@/lib/registries/epic-session-registry";
import { reconcileAuthoritativeEpicTitleInCloudTaskCaches } from "@/lib/cloud-epic-tasks-query/cache";
import {
  settleDetachedEpicTitleCommit,
  settleEpicTitleWrite,
} from "@/lib/epic-title-write-settlement";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { useHeaderTabForRef } from "@/stores/tabs/use-header-tabs";
import { tabAppearance, type HeaderTab } from "@/stores/tabs/types";
import {
  GROUND_RESIZE_HANDLE_LINE_CLASS,
  pointerDragHandleAxisClassName,
  usePointerDragCommit,
} from "@/components/epic-canvas/canvas/use-pointer-drag-commit";
import type { EdgeSide } from "@/lib/layout/layout-arrangement";
import { NotificationWatchDialog } from "@/components/notifications/notification-watch-dialog";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  DEFAULT_SIDEBAR_WIDTH_PX,
  MAX_SIDEBAR_WIDTH_PX,
  MIN_SIDEBAR_WIDTH_PX,
  useLeftPanelStore,
  useMainPanelCollapsed,
  useMinSidebarWidthPx,
  useSidebarWidthPx,
} from "@/stores/epics/left-panel-store";
import { steerPanelFold } from "@/stores/layout/rail-fold-store";
import { cn } from "@/lib/utils";

/**
 * Live drag additionally caps the sidebar at half the layout row so the
 * canvas always keeps space; the render-time `50vw` cap mirrors it (the row
 * spans the viewport under the header).
 */
const MAX_SIDEBAR_DRAG_FRACTION = 0.5;
/**
 * What the panel leaves the canvas, a pane's width, down to its own minimum.
 * The render-time cap spells the same two numbers.
 */
const CANVAS_LEAST_PX = 360;
const KEYBOARD_RESIZE_STEP_PX = 24;
/**
 * The collapsed strip's width, nominally: its `w-12` is 3rem, 45px at the
 * default 15px root, so the collapse point it sets is approximate.
 */
const COLLAPSED_STRIP_WIDTH_PX = 48;
/** The panel's look while a release there would collapse it. */
const COLLAPSE_ARMED_OPACITY = "0.5";

export interface EpicSidebarColumnProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly side: EdgeSide;
}

// Top-level activation rerenders every retained EpicSurface with new activity
// context values. The sidebar identity does not change, and its live inputs use
// context or component-owned store subscriptions that update through this memo.
export const EpicSidebarColumn = memo(function EpicSidebarColumn(
  props: EpicSidebarColumnProps,
): ReactNode {
  return (
    <TaskBotsSearchDraftScope>
      <EpicSidebarColumnBody
        epicId={props.epicId}
        tabId={props.tabId}
        side={props.side}
      />
    </TaskBotsSearchDraftScope>
  );
});

function EpicSidebarColumnBody(props: EpicSidebarColumnProps): ReactNode {
  const { epicId, tabId, side } = props;
  const mainCollapsed = useMainPanelCollapsed(tabId);
  const sessionReady = useMaybeOpenEpicHandle() !== null;
  const handoff = useNewTaskHandoff(epicId);
  const showPanels = sessionReady || handoff !== null;
  const sidebarWidthPx = useSidebarWidthPx();
  // Widened past the persisted preference when this (or another open) tab's
  // rail currently needs more room than that (`sidebar-rail-width-store.ts`).
  // The persisted value itself is untouched; narrowing the rail's content
  // (closing panels, another tab taking over) lets the panel settle back to it
  // without a second write.
  const minWidthPx = useMinSidebarWidthPx();
  const effectiveWidthPx = Math.max(sidebarWidthPx, minWidthPx);

  // The collapsed strip heads its icons with the task's menu, whose entries
  // the header holds while the column is open: its dot and live status keep
  // warning about the task's sync, and its actions stay one press away.
  const collapsedRail = mainCollapsed ? (
    <div className="flex shrink-0 flex-col overflow-clip bg-background">
      {showPanels ? (
        <div
          data-testid="epic-sidebar-collapsed-menu"
          className="flex w-12 shrink-0 justify-center pt-2"
        >
          {sessionReady ? (
            <SidebarSnapshotScope>
              <ColumnTaskMenu epicId={epicId} tabId={tabId} rename={null} />
            </SidebarSnapshotScope>
          ) : (
            <OpeningTaskMore />
          )}
        </div>
      ) : null}
      <div className="min-h-0 flex-1">
        <ColumnRail
          epicId={epicId}
          tabId={tabId}
          orientation="vertical"
          showPanels={showPanels}
        />
      </div>
    </div>
  ) : null;

  const panel = (
    <div
      data-epic-sidebar-panel
      data-testid="epic-sidebar-column"
      data-epic-id={epicId}
      data-collapsed={mainCollapsed ? "true" : "false"}
      data-session-ready={sessionReady ? "true" : "false"}
      className={cn(
        "flex h-full min-h-0 max-w-[min(50vw,max(200px,calc(100%-360px)))] shrink-0 flex-col overflow-hidden bg-background",
        mainCollapsed && "hidden",
      )}
      style={{ width: effectiveWidthPx }}
    >
      <SidebarArtwork />
      <SidebarProvider defaultOpen className="h-full min-h-0 w-full flex-col">
        {/* The task's name heads the column, over the rail of its panels.
            It sits outside the session's scopes below so the rail keeps its
            own place in the tree. */}
        {!mainCollapsed && (
          <SidebarSnapshotScope>
            <ColumnTaskHeader
              epicId={epicId}
              tabId={tabId}
              sessionReady={sessionReady}
            />
          </SidebarSnapshotScope>
        )}
        {mainCollapsed ? null : (
          <ColumnRail
            epicId={epicId}
            tabId={tabId}
            orientation="horizontal"
            showPanels={showPanels}
          />
        )}
        <SidebarKeybindingBridge tabId={tabId} />
        {showPanels ? (
          <div className="min-h-0 flex-1">
            <EpicLeftPanelHost epicId={epicId} tabId={tabId} />
          </div>
        ) : (
          <div className="min-h-0 flex-1">
            <EpicLeftPanelLoadingHost
              key={epicId}
              epicId={epicId}
              tabId={tabId}
            />
          </div>
        )}
      </SidebarProvider>
    </div>
  );

  const handle = (
    <SidebarWidthResizeHandle
      tabId={tabId}
      side={side}
      hidden={mainCollapsed}
    />
  );

  const column = (
    <ColumnEdgeContext.Provider value={side}>
      {/* Fragment order is DOM order, never CSS `order`: the collapsed
          vertical rail has to sit at the PANE's outer edge, and the handle
          has to be adjacent to the panel on the side matching `side` so
          `SidebarWidthResizeHandle` can find it through a sibling lookup. */}
      {side === "right" ? (
        <>
          {handle}
          {panel}
          {collapsedRail}
        </>
      ) : (
        <>
          {collapsedRail}
          {panel}
          {handle}
        </>
      )}
    </ColumnEdgeContext.Provider>
  );
  return showPanels ? (
    <SidebarSnapshotScope>
      <TaskRailScope key={epicId} epicId={epicId} tabId={tabId}>
        {column}
      </TaskRailScope>
    </SidebarSnapshotScope>
  ) : (
    column
  );
}

/**
 * A fresh Send already knows which panels to show. Other task opens
 * use the static rail until the session arrives. The vertical and horizontal
 * variants are never mounted together: both register the same dnd-kit
 * droppable ids.
 */
function ColumnRail(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly orientation: "vertical" | "horizontal";
  readonly showPanels: boolean;
}) {
  if (props.showPanels) {
    return (
      <EpicLeftPanelRail
        epicId={props.epicId}
        tabId={props.tabId}
        orientation={props.orientation}
      />
    );
  }
  return (
    <EpicLeftPanelStaticRail
      epicId={props.epicId}
      tabId={props.tabId}
      orientation={props.orientation}
    />
  );
}

/**
 * The row at the top of the column, over the rail: the task's chip and title,
 * then the task's menu once its session is open. The column collapses to its
 * strip of icons from the lit rail icon, its shortcut or the palette.
 */
function ColumnTaskHeader(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionReady: boolean;
}) {
  const { epicId, tabId } = props;
  const handoff = useNewTaskHandoff(epicId);
  return (
    <div className="flex min-w-0 shrink-0 items-center gap-0.5 pe-2">
      <PanelTaskHeader
        epicId={epicId}
        tabId={tabId}
        renderMenu={(rename) =>
          props.sessionReady ? (
            <ColumnTaskMenu epicId={epicId} tabId={tabId} rename={rename} />
          ) : null
        }
      />
      {!props.sessionReady && handoff !== null && <OpeningTaskMore />}
    </div>
  );
}

/**
 * The panel sheet's header: the task's rail tile chip and its title, so
 * the panel says which task it belongs to. The chip is the strip's own, in
 * the tab colour or else the epic's auto tint. The menu after it starts the
 * title's own rename.
 */
export function PanelTaskHeader(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly renderMenu: (rename: ColumnTaskRename | null) => ReactNode;
}) {
  const tab = useHeaderTabAppearance(
    useHeaderTabForRef({ kind: "epic", id: props.tabId }),
  );
  if (tab === null) {
    return (
      <>
        <div className="min-w-0 flex-1" />
        {props.renderMenu(null)}
      </>
    );
  }
  return (
    <PanelTaskHeaderRow
      epicId={props.epicId}
      tab={tab}
      renderMenu={props.renderMenu}
    />
  );
}

function PanelTaskHeaderRow(props: {
  readonly epicId: string;
  readonly tab: HeaderTab;
  readonly renderMenu: (rename: ColumnTaskRename | null) => ReactNode;
}) {
  const { resolvedTabName, displayName } = useHeaderTabTitle(props.tab);
  const rename = usePanelTaskTitleRename(props.epicId, resolvedTabName);
  const titleGenerating = useRegisteredEpicTitleGenerating(props.epicId);
  const handoff = useNewTaskHandoff(props.epicId);
  const teamId = useEpicOwningTeamId(props.epicId);
  const appearance = tabAppearance(props.tab);
  const Icon = props.tab.icon;
  const tile = sideTabTileOf({
    title: resolvedTabName,
    titleGenerating,
    fallback: Icon === null ? null : <Icon className="size-3.5" />,
  });
  const header = (
    <PanelTaskHeaderBody
      teamChip={teamId === null ? null : <TeamTaskChip teamId={teamId} />}
      testId="epic-sidebar-task-header"
      chip={
        <MonogramChip
          tile={tile}
          tint={appearance?.colors.at(0) ?? tabAutoTint(props.epicId)}
          tinted={tile.kind !== "generating"}
          unread={false}
        />
      }
      title={displayName}
      titleEditor={
        rename.isEditing ? (
          <input
            {...rename.inputProps}
            aria-label="Edit task title"
            data-testid="epic-sidebar-task-header-title-input"
            className={cn(
              SIDE_TAB_TITLE_INPUT_CLASS,
              SIDE_TAB_TITLE_CLASS,
              "font-semibold",
            )}
          />
        ) : null
      }
      titleAction={
        <>
          <NotificationWatchDialog
            epicId={props.epicId}
            taskTitle={displayName}
          />
          {rename.canEdit || handoff !== null ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Rename task"
              data-testid="epic-sidebar-task-header-rename"
              disabled={!rename.canEdit || rename.titleBusy}
              onClick={rename.startEditing}
            >
              <Pencil />
            </Button>
          ) : null}
        </>
      }
    />
  );
  return (
    <>
      <div className="min-w-0 flex-1">{header}</div>
      {props.renderMenu(
        rename.canEdit
          ? { start: rename.startEditing, busy: rename.titleBusy }
          : null,
      )}
    </>
  );
}

/**
 * Inline rename for the panel's task title. The panel sits inside the task's
 * session, so the rename is that session's own write command - it reaches the
 * host serving the task, and the title overlay shows it at once - exactly as
 * the tab strip and the mobile header write it. The admission rule is theirs
 * too: an editable role, and a cloud verdict unless the task is local-homed.
 * `title` is the RAW title, so the "Untitled task" fallback is never seeded
 * into the input.
 */
function usePanelTaskTitleRename(
  epicId: string,
  title: string,
): InlineRename & { readonly canEdit: boolean; readonly titleBusy: boolean } {
  const handle = useMaybeOpenEpicHandle();
  const titleBusy = useTaskTitleBusy(epicId, handle);
  const queryClient = useQueryClient();
  const permissionRole = useRegisteredEpicPermissionRole(epicId);
  const localHome = useRegisteredEpicLocalHome(epicId);
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const canEdit =
    handle !== null &&
    isEditableRole(permissionRole) &&
    (localHome || cloudAuthorized);
  const commit = useCallback(
    async (next: string) => {
      if (handle === null) return;
      // Re-checked at COMMIT: an edit opened before a demotion must not land
      // on the retained credential afterwards.
      if (
        !localHome &&
        !authorizesCloudCapability(useAuthStore.getState().status)
      ) {
        return;
      }
      const sessionClient = getEpicSessionHandleHostClient(handle);
      const hostId = sessionClient?.getActiveHostId() ?? null;
      const userId = sessionClient?.getRequestContextUserId() ?? null;
      const state = handle.store.getState();
      const submission = state.submitWriteCommand({
        kind: "update-epic-title",
        title: next,
        updatedAt: Date.now(),
      });
      if (submission === "busy") return;
      const commandId = await submission;
      if (commandId === null) return;
      settleEpicTitleWrite(state.waitForWriteCommand(commandId), {
        onCommitted: () => {
          if (userId === null) return;
          reconcileAuthoritativeEpicTitleInCloudTaskCaches(
            queryClient,
            { hostId, userId },
            epicId,
            next,
          );
        },
        source: "Task panel header",
        handle,
      });
    },
    [epicId, handle, localHome, queryClient],
  );
  const rename = useInlineRename({
    value: title,
    canEdit,
    isBlocked: () => readTaskTitleBusy(epicId, handle),
    onCommit: (next: string) => {
      settleDetachedEpicTitleCommit(commit(next), "Task panel header");
    },
  });
  return { ...rename, canEdit, titleBusy };
}

/**
 * Panel bodies gate on snapshot state via `SnapshotGate`; this scope feeds
 * them the same snapshot and error state as the canvas in `epic-shell.tsx`.
 */
function SidebarSnapshotScope(props: { readonly children: ReactNode }) {
  const snapshotLoaded = useEpicSnapshotLoaded();
  const snapshotFetchError = useEpicSnapshotFetchError();
  const value = useMemo(
    () => ({ snapshotLoaded, snapshotFetchError }),
    [snapshotLoaded, snapshotFetchError],
  );
  return (
    <SnapshotLoadingProvider value={value}>
      {props.children}
    </SnapshotLoadingProvider>
  );
}

interface SidebarDragState {
  readonly startWidth: number;
  readonly minWidth: number;
  readonly maxWidth: number;
  readonly panelElement: HTMLElement;
  /** Inline style string at drag start, restored on cancel and on collapse. */
  readonly initialStyleWidth: string;
  /** A pointer dragged below this width collapses the panel on release. */
  readonly collapseBelowPx: number;
  latestWidth: number;
  collapses: boolean;
}

/**
 * One drag position, `growPx` already signed so toward the canvas is positive:
 * the panel's width, never under its floor or over its cap, and the dim while
 * the pointer is past the collapse point. Direct DOM mutation - zero React
 * renders while the pointer moves.
 */
function applySidebarDrag(drag: SidebarDragState, growPx: number): void {
  const draggedWidth = drag.startWidth + growPx;
  const nextWidth = Math.min(
    drag.maxWidth,
    Math.max(drag.minWidth, draggedWidth),
  );
  drag.latestWidth = nextWidth;
  drag.panelElement.style.width = `${nextWidth}px`;
  const collapses = draggedWidth < drag.collapseBelowPx;
  if (collapses !== drag.collapses) {
    drag.collapses = collapses;
    drag.panelElement.style.opacity = collapses ? COLLAPSE_ARMED_OPACITY : "";
  }
}

function isSidebarPanelElement(
  element: Element | null,
): element is HTMLElement {
  return (
    element instanceof HTMLElement &&
    element.dataset.epicSidebarPanel !== undefined
  );
}

/**
 * Custom sidebar-width handle on the shared `usePointerDragCommit` state
 * machine: per-frame direct `style.width` mutation on the panel element,
 * one store commit on release, `traycer-panel-resizing` freeze for the
 * drag's duration. Double-click resets to the default width; arrow keys
 * nudge by a fixed step (committed immediately). Cancel restores the
 * inline width string captured at drag start (the canvas handle instead
 * recomputes from its committed fractions).
 *
 * The panel never draws narrower than its floor. A pointer that goes on
 * past it, below the midpoint of the floor and the collapsed strip (the task
 * strip's snap rule), dims the panel, and a release there collapses it to
 * the strip instead of storing a width: reopening it from the rail brings
 * back the width it had before the drag.
 *
 * `side` decides which sibling is the panel (previous for a left sidebar,
 * next for a right one, matching the fragment order `EpicSidebarColumnBody`
 * renders) and negates the drag delta and the arrow nudge for a right
 * sidebar, so both read as "toward the canvas grows the panel" regardless
 * of which edge the canvas is on.
 */
export function SidebarWidthResizeHandle(props: {
  readonly tabId: string;
  readonly side: EdgeSide;
  readonly hidden: boolean;
}) {
  const { tabId, side, hidden } = props;
  const sidebarWidthPx = useSidebarWidthPx();
  const minWidthPx = useMinSidebarWidthPx();
  const setSidebarWidthPx = useLeftPanelStore((s) => s.setSidebarWidthPx);
  const setMainCollapsed = useLeftPanelStore((s) => s.setMainCollapsed);
  const dragRef = useRef<SidebarDragState | null>(null);
  const sign = side === "right" ? -1 : 1;

  const sliderProps = usePointerDragCommit({
    axis: "horizontal",
    onDragStart: (event) => {
      const handle = event.currentTarget;
      const panelElement =
        side === "right"
          ? handle.nextElementSibling
          : handle.previousElementSibling;
      const container = handle.parentElement;
      if (!isSidebarPanelElement(panelElement) || container === null) {
        return false;
      }
      const containerWidth = container.getBoundingClientRect().width;
      if (containerWidth <= 0) return false;
      const startWidth = panelElement.getBoundingClientRect().width;
      dragRef.current = {
        startWidth,
        minWidth: minWidthPx,
        maxWidth: Math.min(
          MAX_SIDEBAR_WIDTH_PX,
          containerWidth * MAX_SIDEBAR_DRAG_FRACTION,
          Math.max(MIN_SIDEBAR_WIDTH_PX, containerWidth - CANVAS_LEAST_PX),
        ),
        panelElement,
        initialStyleWidth: panelElement.style.width,
        collapseBelowPx: (minWidthPx + COLLAPSED_STRIP_WIDTH_PX) / 2,
        latestWidth: startWidth,
        collapses: false,
      };
      return true;
    },
    onDragFrame: (deltaPx) => {
      const drag = dragRef.current;
      if (drag === null) return;
      applySidebarDrag(drag, deltaPx * sign);
    },
    onDragCommit: (deltaPx) => {
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag === null) return;
      // Decided where the pointer was let go, which a release with no move
      // before it can put on the other side of the collapse point.
      applySidebarDrag(drag, deltaPx * sign);
      if (drag.collapses) {
        drag.panelElement.style.opacity = "";
        drag.panelElement.style.width = drag.initialStyleWidth;
        setMainCollapsed(tabId, true);
        return;
      }
      steerPanelFold(tabId, true);
      setSidebarWidthPx(drag.latestWidth);
    },
    onDragCancel: () => {
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag === null) return;
      drag.panelElement.style.opacity = "";
      drag.panelElement.style.width = drag.initialStyleWidth;
    },
    onReset: () => {
      steerPanelFold(tabId, true);
      setSidebarWidthPx(DEFAULT_SIDEBAR_WIDTH_PX);
    },
    onKeyNudge: (nudgeDirection) => {
      steerPanelFold(tabId, true);
      setSidebarWidthPx(
        sidebarWidthPx + nudgeDirection * sign * KEYBOARD_RESIZE_STEP_PX,
      );
    },
  });

  return (
    <div
      {...sliderProps}
      aria-valuenow={Math.max(sidebarWidthPx, minWidthPx)}
      aria-valuemin={minWidthPx}
      aria-valuemax={MAX_SIDEBAR_WIDTH_PX}
      aria-label="Resize sidebar"
      data-testid="epic-sidebar-resize-handle"
      className={cn(
        "relative z-10 shrink-0 ring-offset-background focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden",
        pointerDragHandleAxisClassName("horizontal"),
        GROUND_RESIZE_HANDLE_LINE_CLASS,
        "md:w-0",
        hidden && "hidden",
      )}
    />
  );
}
