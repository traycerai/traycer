import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useSurfaceNotificationIndicatorState } from "@/components/notifications/notification-indicator-context";
import { ComputerNeededState } from "@/components/host/computer-needed-state";
import { useNavigatorResourceMetrics } from "@/hooks/resources/use-navigator-resource-metrics";
import { useSidebarCopyIdMenuEntry } from "@/components/epic-canvas/sidebar/use-sidebar-copy-id-menu-entry";
import {
  useColumnOverlayGeometry,
  useColumnOverlayPlacement,
} from "@/components/layout/column-edge-context";
/**
 * Host-driven raw-terminal list rendered as a left-panel rail entry. Durable
 * rows come from the authoritative `terminal.plain.list` collection stream;
 * `terminal.list` supplies compatibility rows such as setup/provider-login
 * shells (terminals do not live in the Y.Doc). Click a row to open or focus
 * that session as a canvas tab; the "+" action opens a fresh terminal whose
 * tile creates the underlying PTY on mount.
 *
 * Rows, states and per-row mutations all come from `useEpicTerminalsPanel` /
 * `useEpicTerminalRowActions`, which the phone switcher's Terminals category
 * mounts too; this file owns only the desktop chrome around them (drag to a
 * pane, hover "…", context menu, inline rename).
 *
 * Exports `TerminalsPanelBody` and `TerminalsPanelActions` consumed by
 * `epic-sidebar.tsx`'s `PANEL_COMPONENTS["terminals"]`.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { v4 as uuidv4 } from "uuid";
import { useDraggable } from "@dnd-kit/core";
import { MoreHorizontal, Terminal as TerminalIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Input } from "@/components/ui/input";
import {
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
} from "@/components/ui/sidebar";
import type { LeftPanelSlotProps } from "@/components/epic-canvas/sidebar/left-panel-registry";
import { NewTerminalButton } from "@/components/epic-canvas/sidebar/new-terminal-button";
import { NewTerminalPicker } from "@/components/epic-canvas/sidebar/new-terminal-picker";
import { useNewTaskHandoff } from "@/stores/epics/use-new-task-handoff";
import { SnapshotGate } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { TerminalsPanelSkeleton } from "@/components/epic-canvas/skeletons/terminals-panel-skeleton";
import {
  getTerminalTileDragId,
  getPaneScopedDndId,
  TERMINAL_TILE_DND_TYPE,
  type EpicCanvasTerminalTileDragData,
} from "@/components/epic-canvas/dnd/dnd";
import { useDragSourceDisabled } from "@/components/epic-canvas/dnd/use-drag-source-disabled";
import { modifiersFromMouseEvent } from "@/lib/canvas/tile-open/intent";
import { useTaskPanelDrawerClose } from "@/components/task-bots/task-panel/task-panel-drawer-context";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { NavigatorResourceHotspotChip } from "@/components/resources/resource-usage-chip";
import { cn } from "@/lib/utils";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useIsActiveTile } from "@/stores/epics/canvas/store";
import {
  SidebarContextMenuItems,
  SidebarDropdownMenuItems,
} from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";
import { terminalRowMenuEntries } from "@/components/epic-canvas/sidebar/terminal-row-menu-entries";
import {
  useEpicTerminalRowActions,
  useEpicTerminalsPanel,
  type EpicTerminalRowAuthority,
  type EpicTerminalsPanel,
} from "@/components/epic-canvas/sidebar/use-epic-terminals-panel";
import {
  FailedTerminalCreateRow,
  TerminalsEmptyState,
  TerminalsErrorState,
  TerminalsLoadingState,
} from "@/components/epic-canvas/sidebar/terminal-list-states";
import { epicTerminalUiIdentityKey } from "@/lib/terminals/pending-create-identity";
import { makeListedEpicTerminalRef } from "@/lib/terminals/listed-epic-terminal-ref";
import {
  SIDEBAR_REVEAL_HIGHLIGHT_CLASS,
  revealSidebarNode,
} from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import {
  clearSidebarNodeRevealRequest,
  useSidebarNodeRevealRequest,
} from "@/stores/epics/sidebar-node-reveal-store";
import type {
  ListedTerminalSidebarSession,
  TerminalSidebarSessionRow,
} from "@/lib/terminals/reconcile-terminal-sidebar-sessions";
import {
  LIST_ROW_HOVER_CLASS,
  LIST_ROW_SELECTED_CLASS,
} from "@/components/ui/list-row";

const TERMINALS_PANEL_SKELETON = <TerminalsPanelSkeleton />;

/** Every test id this panel's shared states and rows are grabbed by. */
const TERMINALS_TEST_ID_PREFIX = "epic-terminal-sidebar";

/**
 * Body for the "terminals" left-panel rail entry. Lists raw host
 * terminals only.
 */
export function TerminalsPanelBody(props: LeftPanelSlotProps) {
  // Live body is split out so `useTerminalList` (a host RPC) is only
  // mounted post-snapshot, not while the epic store is still hydrating.
  const opening = useNewTaskHandoff(props.epicId);
  // The snapshot starts the terminal query. Keep the visible empty list until
  // that separate inventory answers, even if the bot arrived in the snapshot.
  const [emptyUntilListed, setEmptyUntilListed] = useState(
    opening?.epicId ?? null,
  );
  const listed = useCallback(() => setEmptyUntilListed(null), []);
  return (
    <SnapshotGate
      skeleton={
        opening === null ? TERMINALS_PANEL_SKELETON : <EmptyTaskTerminals />
      }
    >
      <TerminalsPanelBodyLive
        epicId={props.epicId}
        tabId={props.tabId}
        onFirstList={emptyUntilListed === props.epicId ? listed : null}
      />
    </SnapshotGate>
  );
}

function EmptyTaskTerminals() {
  return (
    <TerminalPanelFrame>
      <TerminalsEmptyState testIdPrefix={TERMINALS_TEST_ID_PREFIX} />
    </TerminalPanelFrame>
  );
}

function TerminalPanelFrame({
  children,
}: {
  readonly children: React.ReactNode;
}) {
  return (
    <SidebarContent className="min-h-0">
      <SidebarGroup className="min-h-0 flex-1">
        <SidebarGroupContent className="flex min-h-0 flex-1 flex-col">
          {children}
        </SidebarGroupContent>
      </SidebarGroup>
    </SidebarContent>
  );
}

function TerminalsPanelBodyLive(props: {
  readonly onFirstList: (() => void) | null;
  readonly epicId: string;
  readonly tabId: string;
}) {
  const { epicId, tabId } = props;
  const panel = useEpicTerminalsPanel({ epicId });
  const { openTile } = useEpicTileNavigation();
  const closeDrawer = useTaskPanelDrawerClose();

  const { onFirstList } = props;
  const firstListPending =
    panel.isLoading &&
    !panel.isError &&
    panel.rows.length === 0 &&
    panel.failedCreates.length === 0;
  useEffect(() => {
    if (!firstListPending) onFirstList?.();
  }, [firstListPending, onFirstList]);

  const prepareOpenRow = panel.prepareOpenRow;
  const openExisting = useCallback(
    (row: TerminalSidebarSessionRow, event: MouseEvent<HTMLElement>) => {
      const tile = prepareOpenRow(row);
      if (tile === null) return;
      openTile(
        {
          node: tile,
          target: { tabId },
          // Explicit, not `single`: double-click on a terminal row is RENAME, so
          // no gesture would ever promote a previewed terminal tile and clicking
          // row A then row B would evict A.
          gesture: "explicit",
          modifiers: modifiersFromMouseEvent(event),
          placement: null,
          dedupe: true,
          source: "direct_ui",
        },
        "user",
      );
      // The phone's drawer gets out of the way even of the terminal already in
      // front, whose tile does not change.
      closeDrawer?.();
    },
    [closeDrawer, openTile, prepareOpenRow, tabId],
  );

  return (
    <TerminalPanelFrame>
      <TerminalSidebarBody
        panel={panel}
        showLoading={onFirstList === null && panel.isLoading}
        epicId={epicId}
        tabId={tabId}
        onOpen={openExisting}
      />
    </TerminalPanelFrame>
  );
}

/**
 * Header actions for the "terminals" left panel: "+" opens a terminal in the
 * task's folder, and the chevron beside it opens the host + folder picker,
 * which is all the phone has. Subscribes to nothing but the open-action, so it
 * does not re-render on every host list update.
 */
export function TerminalsPanelActions(props: LeftPanelSlotProps) {
  const mobile = useIsMobileViewport();
  const picker = (
    <NewTerminalPicker
      epicId={props.epicId}
      tabId={props.tabId}
      onLaunched={null}
      besidePlus={!mobile}
    />
  );
  if (mobile) return picker;
  return (
    <div className="flex items-center">
      <NewTerminalButton
        epicId={props.epicId}
        tabId={props.tabId}
        inline={false}
      />
      {picker}
    </div>
  );
}

interface TerminalSidebarBodyProps {
  readonly showLoading: boolean;
  readonly panel: EpicTerminalsPanel;
  readonly epicId: string;
  readonly tabId: string;
  readonly onOpen: (
    row: TerminalSidebarSessionRow,
    event: MouseEvent<HTMLElement>,
  ) => void;
}

function TerminalSidebarBody(props: TerminalSidebarBodyProps) {
  const { panel } = props;
  const mobile = useIsMobileViewport();
  const listRef = useRef<HTMLUListElement>(null);
  const navigatorResourceMetrics = useNavigatorResourceMetrics();
  const revealRequest = useSidebarNodeRevealRequest(props.tabId);
  useLayoutEffect(() => {
    if (revealRequest === null || listRef.current === null) return;
    if (
      !revealSidebarNode(
        listRef.current,
        revealRequest.nodeId,
        revealRequest.nonce,
      )
    ) {
      return;
    }
    clearSidebarNodeRevealRequest(props.tabId, revealRequest.nonce);
  }, [panel.rows, props.tabId, revealRequest]);
  if (panel.computerNeeded) {
    return (
      <ComputerNeededState
        testId={`${TERMINALS_TEST_ID_PREFIX}-computer-needed`}
      />
    );
  }
  if (props.showLoading) {
    return <TerminalsLoadingState testIdPrefix={TERMINALS_TEST_ID_PREFIX} />;
  }
  if (panel.isError) {
    return (
      <TerminalsErrorState
        message={panel.errorMessage}
        isRetrying={panel.isRetrying}
        onRetry={panel.retry}
        testIdPrefix={TERMINALS_TEST_ID_PREFIX}
      />
    );
  }
  if (panel.rows.length === 0 && panel.failedCreates.length === 0) {
    return (
      <>
        <TerminalsEmptyState testIdPrefix={TERMINALS_TEST_ID_PREFIX} />
        {mobile ? null : (
          <div className="px-2 pb-2">
            <NewTerminalButton
              epicId={props.epicId}
              tabId={props.tabId}
              inline
            />
          </div>
        )}
        <NavigatorResourceHotspotChip
          owner={null}
          metrics={navigatorResourceMetrics}
          className={undefined}
        />
      </>
    );
  }
  return (
    <ul
      ref={listRef}
      aria-label="Task terminals"
      className="space-y-0.5"
      data-testid="epic-terminal-sidebar-list"
    >
      {panel.rows.map((row) => (
        <TerminalRow
          key={epicTerminalUiIdentityKey(
            "session",
            row.hostId,
            row.session.sessionId,
          )}
          epicId={props.epicId}
          tabId={props.tabId}
          hostId={row.hostId}
          session={row.session}
          runtimeStatus={row.runtimeStatus}
          durable={row.durable}
          onOpen={(event) => props.onOpen(row, event)}
          authority={panel}
        />
      ))}
      {panel.failedCreates.map((job) => (
        <li
          key={epicTerminalUiIdentityKey(
            "failed",
            job.request.hostId,
            job.request.terminalId,
          )}
        >
          <FailedTerminalCreateRow
            job={job}
            testIdPrefix={TERMINALS_TEST_ID_PREFIX}
          />
        </li>
      ))}
    </ul>
  );
}

interface TerminalRowProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly hostId: string;
  readonly session: ListedTerminalSidebarSession;
  readonly runtimeStatus: "running" | "dormant" | "unknown";
  readonly durable: boolean;
  readonly onOpen: (event: MouseEvent<HTMLElement>) => void;
  readonly authority: EpicTerminalRowAuthority;
}

function terminalMenuTestIds(sessionId: string, context: boolean) {
  return {
    rename: {
      dropdown: `epic-terminal-sidebar-${context ? "context-rename" : "rename"}-${sessionId}`,
      context: `epic-terminal-sidebar-context-rename-${sessionId}`,
    },
    close: {
      dropdown: `epic-terminal-sidebar-${context ? "context-kill" : "kill-menu"}-${sessionId}`,
      context: `epic-terminal-sidebar-context-kill-${sessionId}`,
    },
  };
}

function TerminalRow(props: TerminalRowProps) {
  const {
    authority,
    durable,
    epicId,
    hostId,
    onOpen,
    runtimeStatus,
    session,
    tabId,
  } = props;
  // Per-row boolean subscription so selecting a session re-renders only the two
  // rows whose active state flips, not every row.
  const isActive = useIsActiveTile(tabId, session.sessionId, hostId);
  const indicator = useSurfaceNotificationIndicatorState(
    { epicId, chatId: session.sessionId },
    hostId,
  );
  const actions = useEpicTerminalRowActions({
    epicId,
    tabId,
    hostId,
    session,
    durable,
    authority,
  });
  const navigatorResourceMetrics = useNavigatorResourceMetrics();
  // On touch the row is finger-tall and so is its menu, the touch path to
  // Rename; with a mouse both keep their size at any width.
  const coarse = useCoarsePointer();
  const label = actions.label;
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const renameInputRef = useRef<HTMLInputElement>(null);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  const moreContentRef = useRef<HTMLDivElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [contextRequested, setContextRequested] = useState(false);
  const mobile = useIsMobileViewport();
  const placement = useColumnOverlayPlacement("row");
  const geometry = useColumnOverlayGeometry({
    trigger: moreTriggerRef,
    content: moreContentRef,
    preferred: mobile ? undefined : placement?.side,
    open: moreOpen,
    minimumWidthRem: 8,
  });
  const tile = useMemo(
    () =>
      makeListedEpicTerminalRef({
        session,
        hostId,
        instanceId: uuidv4(),
        durable,
        taskHome: actions.taskHome,
      }),
    [actions.taskHome, durable, hostId, session],
  );
  const dragData = useMemo<EpicCanvasTerminalTileDragData>(
    () => ({
      kind: TERMINAL_TILE_DND_TYPE,
      epicId,
      viewTabId: tabId,
      tile,
    }),
    [epicId, tabId, tile],
  );
  const dragDisabled = useDragSourceDisabled();
  const {
    attributes,
    listeners,
    setNodeRef: dragRef,
    isDragging,
  } = useDraggable({
    id: getPaneScopedDndId(
      tabId,
      getTerminalTileDragId(session.sessionId, hostId),
    ),
    data: dragData,
    disabled: isRenaming || dragDisabled,
  });

  useEffect(() => {
    if (!isRenaming) return;
    renameInputRef.current?.focus();
    renameInputRef.current?.select();
  }, [isRenaming]);

  const startRename = () => {
    if (!actions.canRename) return;
    setRenameValue(label);
    setIsRenaming(true);
  };

  const commitRename = () => {
    // Settle the editor on COMMIT, not on the ack - the same contract as the
    // two epic sidebar trees and `useInlineRename`. The optimistic cache patch
    // is the feedback. Waiting to be called back held this editor open for the
    // whole round trip, and open FOREVER on a failure or a refusal, neither of
    // which called anything back.
    //
    // But a REFUSAL still has to hold the editor open, or the typed title is
    // gone with nothing sent: rename can go unavailable while this editor is
    // up (the host stops being mutable, or another row's rename is in flight -
    // that pending flag is panel-wide). This reads a synchronous return, not a
    // `mutate`-scoped callback, so it keeps the settle on the gesture.
    // `onBlur` routes here too, and holding the editor through a blur is the
    // point: the text survives until the rename can actually be sent, and
    // Escape still discards it.
    if (actions.submitRename(renameValue)) setIsRenaming(false);
  };

  const handleRenameKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commitRename();
    } else if (event.key === "Escape") {
      event.preventDefault();
      setIsRenaming(false);
    }
  };

  const handleDoubleClick = () => {
    if (isRenaming || !actions.canRename) return;
    startRename();
  };
  const handleContextPlacement = (event: MouseEvent<HTMLDivElement>) => {
    if (
      isRenaming ||
      mobile ||
      placement === null ||
      event.currentTarget.closest("[data-epic-sidebar-panel]") === null
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    setContextRequested(true);
    setMoreOpen(true);
  };
  const copyIdEntry = useSidebarCopyIdMenuEntry(session.sessionId);
  const rowMenuEntries = terminalRowMenuEntries({
    copyIdEntry,
    closeDisabled: actions.closeDisabled,
    onStartRename: startRename,
    renameDisabled: !actions.canRename,
    onRequestClose: actions.requestClose,
    testIds: terminalMenuTestIds(session.sessionId, contextRequested),
  });

  return (
    <li>
      <ContextMenu>
        <ContextMenuTrigger asChild disabled={isRenaming}>
          <div
            onContextMenuCapture={handleContextPlacement}
            data-sidebar-node-id={epicTerminalUiIdentityKey(
              "session",
              hostId,
              session.sessionId,
            )}
            className={cn(
              "group/term-row relative",
              SIDEBAR_REVEAL_HIGHLIGHT_CLASS,
            )}
          >
            {isRenaming ? (
              <div
                className={cn(
                  "flex h-7 w-full items-center gap-1.5 rounded-md pl-2 pr-2 text-ui-sm",
                  LIST_ROW_SELECTED_CLASS,
                )}
              >
                <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground/70" />
                <Input
                  ref={renameInputRef}
                  data-testid={`epic-terminal-sidebar-rename-input-${session.sessionId}`}
                  value={renameValue}
                  onChange={(event) => setRenameValue(event.target.value)}
                  onBlur={commitRename}
                  onKeyDown={handleRenameKeyDown}
                  className="h-7 flex-1 min-w-0 px-1"
                  size="sm"
                />
              </div>
            ) : (
              <>
                <button
                  ref={dragRef}
                  {...attributes}
                  {...listeners}
                  type="button"
                  data-testid={`epic-terminal-sidebar-item-${session.sessionId}`}
                  data-terminal-host-id={hostId}
                  data-terminal-status={runtimeStatus}
                  className={cn(
                    "flex min-h-7 w-full items-center gap-1.5 rounded-md pl-2 pr-8 text-left text-ui-sm transition-colors pointer-coarse:min-h-11 pointer-coarse:pr-13",
                    "focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-2",
                    isDragging && "cursor-grabbing opacity-60",
                    isActive
                      ? cn(LIST_ROW_SELECTED_CLASS, "font-medium")
                      : cn(
                          LIST_ROW_HOVER_CLASS,
                          "text-foreground/75 hover:text-foreground",
                        ),
                  )}
                  onClick={onOpen}
                  onDoubleClick={handleDoubleClick}
                >
                  <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground/70" />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">{label}</span>
                    {indicator.unreadTerminalFailure ? (
                      <span className="text-ui-xs text-destructive">
                        Failed
                      </span>
                    ) : null}
                    {runtimeStatus === "unknown" ? (
                      <span className="truncate text-ui-xs text-muted-foreground">
                        Runtime status unavailable
                      </span>
                    ) : null}
                  </div>
                  <NavigatorResourceHotspotChip
                    owner={{
                      epicId,
                      kind: "terminal",
                      ownerId: session.sessionId,
                      hostId,
                    }}
                    metrics={navigatorResourceMetrics}
                    className={undefined}
                  />
                </button>
                {/* Shown on touch, where there is no hover to reveal it; its
                    menu is also the touch path to Rename, which a mouse
                    reaches by double-clicking the row. */}
                <div className="absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/term-row:opacity-100 pointer-coarse:opacity-100">
                  <DropdownMenu
                    open={moreOpen}
                    onOpenChange={(open) => {
                      setMoreOpen(open);
                      if (!open) setContextRequested(false);
                    }}
                  >
                    <DropdownMenuTrigger asChild>
                      <Button
                        ref={moreTriggerRef}
                        type="button"
                        variant="ghost"
                        size={coarse ? "icon-sm-touch" : "icon-xs"}
                        aria-label={`Terminal actions for ${label}`}
                        data-testid={`epic-terminal-sidebar-more-${session.sessionId}`}
                        onClick={(event) => event.stopPropagation()}
                      >
                        <MoreHorizontal className="size-3" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      ref={moreContentRef}
                      side={mobile ? undefined : geometry.side}
                      sideOffset={geometry.offset}
                      align={
                        mobile || geometry.side === "bottom"
                          ? "end"
                          : (placement?.align ?? "start")
                      }
                      className="w-max"
                    >
                      <SidebarDropdownMenuItems entries={rowMenuEntries} />
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </>
            )}
          </div>
        </ContextMenuTrigger>
        {isRenaming ? null : (
          <ContextMenuContent>
            <SidebarContextMenuItems entries={rowMenuEntries} />
          </ContextMenuContent>
        )}
      </ContextMenu>
    </li>
  );
}
