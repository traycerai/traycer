import {
  CommGraphOpenIconButton,
  CommGraphOpenMenuItem,
} from "@/components/epic-canvas/comm-graph/comm-graph-open-button";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Minimize2, MoreHorizontal } from "lucide-react";
import {
  EpicConnectionStatusDot,
  EpicConnectionStatusLine,
  EpicConnectionStatusReader,
  type EpicConnectionStatus,
} from "@/components/epic-canvas/panels/epic-connection-pill";
import { useEpicDurabilityPlane } from "@/components/epic-canvas/panels/epic-durability-plane";
import {
  EpicDurabilityRemedies,
  EpicDurabilityRemediesMenuItem,
} from "@/components/epic-canvas/panels/epic-durability-remedies";
import {
  EpicSweepIconButton,
  EpicSweepMenuFlow,
  EpicSweepMenuItem,
} from "@/components/epic-canvas/panels/epic-sweep-action";
import {
  EpicUsageIconButton,
  EpicUsageMenuDialog,
  EpicUsageMenuItem,
} from "@/components/epic-canvas/panels/epic-usage-entry-point";
import { EpicWriteCommandsDialog } from "@/components/epic-canvas/panels/epic-write-commands-dialog";
import {
  EpicWriteCommandsLabelledButton,
  EpicWriteCommandsMenuItem,
} from "@/components/epic-canvas/panels/epic-write-commands-entry-point";
import { StatusRowChromeBoundary } from "@/components/epic-canvas/panels/status-row-chrome-boundary";
import { NoGitWorktreesActionContext } from "@/components/epic-canvas/git-diff/empty-states/no-git-worktrees-action";
import {
  shownCategory,
  switcherCategories,
  type SwitcherCategories,
} from "@/components/epic-canvas/mobile/switcher-categories";
import { SwitcherBrowsersList } from "@/components/epic-canvas/mobile/switcher-browsers-list";
import { SwitcherCategoryTabs } from "@/components/epic-canvas/mobile/switcher-category-tabs";
import { SwitcherCommentsList } from "@/components/epic-canvas/mobile/switcher-comments-list";
import { SwitcherLastTileRow } from "@/components/epic-canvas/mobile/switcher-last-tile-row";
import { ArtifactReadLifecycleBridge } from "@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  SoundtrackMenuItems,
  SoundtrackMenuRows,
  useSoundtrackMenuOffered,
} from "@/components/soundtrack/soundtrack-playback-controls";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useEpicSnapshotLoaded } from "@/lib/epic-selectors";
import { isRailPanelId, type RailPanelId } from "@/lib/left-panel-ids";
import {
  useLayoutRail,
  usePanelVisibilityOverrides,
} from "@/lib/layout/rail-view";
import { LinkTargetProvider } from "@/lib/links/link-target-provider";
import { cn } from "@/lib/utils";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import type { TaskBotSummary } from "./task-bots-model";
import { TaskPanelBotsTab } from "./task-panel-bots-tab";
import { TaskPanelScrollerContext } from "./task-rail-context";
import {
  useTaskPanelDrawerClose,
  useTaskPanelDrawerFrontItems,
} from "./task-panel-drawer-context";
import { PanelFooter } from "./task-panel-parts";
import { useTaskPanelFooterText } from "./task-panel-footer-text";
import { TaskPanelSection } from "./task-panel-sections";
import { useAddFolderAction } from "./use-add-folder-action";
import { TaskPanelThreadsTab } from "./task-panel-threads-tab";
import { TaskPanelArtifactsTreeTab } from "./task-panel-tree-tabs";
import {
  TeammateTaskBotsContext,
  useTeammateTaskBots,
} from "./use-teammate-task-bots";
import { TaskChatIndicatorScope } from "./task-chat-indicator-scope";
import {
  TaskPanelCanvasScreenProvider,
  useFrontBotChatId,
  useOpenTaskBots,
  useOpenTaskChatRows,
} from "./use-task-bots";

/**
 * The "In this task" panel: the task's bots, what they made, and what runs in
 * it, under the notification indicators of the task's chats, which its bots'
 * states read.
 */
export function TaskPanel(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const chats = useOpenTaskChatRows();
  return (
    <TaskChatIndicatorScope epicId={props.epicId} chats={chats}>
      <TaskPanelCanvasScreenProvider>
        <TaskPanelBody epicId={props.epicId} tabId={props.tabId} />
      </TaskPanelCanvasScreenProvider>
    </TaskChatIndicatorScope>
  );
}

/** The drawer lists every rail panel, Bots and Threads included. */
function listEveryPanel(): boolean {
  return true;
}

function keepOpen(): void {}

/**
 * The panel's row is the person's rail: one tab per panel in their rail
 * order, those they switched off under its More, as the phone's tab switcher
 * lists them, under the tile last open beside the one on screen. The shown
 * panel is the task's active one, which the desktop column shares; until one
 * is chosen, the rail's first.
 */
function TaskPanelBody(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const { epicId, tabId } = props;
  const handle = useOpenEpicHandle();
  const close = useTaskPanelDrawerClose() ?? keepOpen;
  const setActivePanelId = useLeftPanelStore((state) => state.setActivePanelId);
  const rail = useLayoutRail();
  const visibilityOverrides = usePanelVisibilityOverrides();
  const categories = useMemo(
    () => switcherCategories(rail, visibilityOverrides, listEveryPanel),
    [rail, visibilityOverrides],
  );
  // A task whose panel no one has chosen opens on the default panel, as the
  // rail does; one whose chosen panel this build does not list opens on the
  // first listed.
  const chosenPanelId = useLeftPanelStore((state) =>
    state.getActivePanelId(tabId),
  );
  const panelId = shownCategory(categories, chosenPanelId);
  const select = useCallback(
    (value: string) => {
      if (isRailPanelId(value)) setActivePanelId(tabId, value);
    },
    [setActivePanelId, tabId],
  );
  const tabRow = useRef<HTMLDivElement>(null);
  useFocusFollowsPanel(tabRow, panelId);
  useShownTabInView(tabRow, panelId, categories);
  const bots = useOpenTaskBots(epicId);
  const teammateBots = useTeammateTaskBots(epicId);
  const frontBotId = useFrontBotChatId(tabId);
  const addFolder = useAddFolderAction({
    epicId,
    sessionHostId: handle.hostId,
    bots,
    frontBotId,
  });
  return (
    <TaskPanelFrame
      epicId={epicId}
      tabId={tabId}
      sessionReady
      menu={
        <TaskPanelMoreMenu
          epicId={epicId}
          tabId={tabId}
          inColumnHeader={false}
        />
      }
    >
      <ArtifactReadLifecycleBridge epicId={epicId} tabId={tabId} />
      {/* Pull request rows and comment bodies carry links that need an
          in-app destination outside any tile. */}
      <LinkTargetProvider epicId={epicId} viewTabId={tabId}>
        <NoGitWorktreesActionContext value={addFolder}>
          <Tabs
            value={panelId ?? ""}
            onValueChange={select}
            className="min-h-0 flex-1 gap-0"
          >
            <SwitcherLastTileRow
              epicId={epicId}
              tabId={tabId}
              onClose={close}
            />
            <div ref={tabRow} className="shrink-0 border-b border-border/60">
              <SwitcherCategoryTabs
                categories={categories}
                activeCategory={panelId}
                onSelect={select}
                trailing={null}
              />
            </div>
            {[...categories.bar, ...categories.more].map((definition) => (
              <TaskPanelPanelContent
                key={definition.id}
                panelId={definition.id}
              >
                <TeammateTaskBotsContext value={teammateBots}>
                  <TaskPanelPanelBody
                    epicId={epicId}
                    tabId={tabId}
                    panelId={definition.id}
                    sessionHostId={handle.hostId}
                    bots={bots}
                    frontBotId={frontBotId}
                  />
                </TeammateTaskBotsContext>
              </TaskPanelPanelContent>
            ))}
          </Tabs>
        </NoGitWorktreesActionContext>
        {panelId === "threads" ? <TaskPanelFooter tabId={tabId} /> : null}
      </LinkTargetProvider>
    </TaskPanelFrame>
  );
}

/** The bots-era lists, which scroll as a whole under the row. */
function scrollsAsList(panelId: RailPanelId): boolean {
  return panelId === "bots" || panelId === "threads";
}

function TaskPanelPanelContent(props: {
  readonly panelId: RailPanelId;
  readonly children: ReactNode;
}): ReactNode {
  // State, not a ref: a list drawn as a window of its rows needs the scroller
  // in its first layout pass.
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  return (
    <TabsContent
      ref={setScroller}
      value={props.panelId}
      data-testid={`task-panel-view-${props.panelId}`}
      className={
        scrollsAsList(props.panelId)
          ? "min-h-0 overflow-y-auto px-2 pt-1.5 pb-2"
          : "flex min-h-0 flex-col"
      }
    >
      <TaskPanelScrollerContext value={scroller}>
        {props.children}
      </TaskPanelScrollerContext>
    </TabsContent>
  );
}

/**
 * One rail panel's body: the bots-era lists for Bots and Threads, the
 * desktop column's tree for Artifacts, the phone's own lists for
 * Browsers and Comments, and every other panel's desktop body under its
 * header.
 */
function TaskPanelPanelBody(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly panelId: RailPanelId;
  readonly sessionHostId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly frontBotId: string | null;
}): ReactNode {
  const { epicId, tabId, panelId, sessionHostId, bots, frontBotId } = props;
  const close = useTaskPanelDrawerClose() ?? keepOpen;
  switch (panelId) {
    case "bots":
      return (
        <TaskPanelBotsTab
          epicId={epicId}
          tabId={tabId}
          sessionHostId={sessionHostId}
          bots={bots}
          frontBotId={frontBotId}
        />
      );
    case "threads":
      return <TaskPanelThreadsTab epicId={epicId} tabId={tabId} bots={bots} />;
    case "artifacts":
      return <TaskPanelArtifactsTreeTab epicId={epicId} tabId={tabId} />;
    // The phone's own lists, as its tab switcher drew them: Browsers with its
    // search, and Comments for the artifact on screen.
    case "browsers":
      return (
        <SwitcherBrowsersList epicId={epicId} tabId={tabId} onClose={close} />
      );
    case "comments":
      return <SwitcherCommentsList epicId={epicId} tabId={tabId} />;
    case "terminals":
    case "simulators":
    case "git-diff":
    case "pull-requests":
    case "file-tree":
    case "sharing":
      return (
        <TaskPanelSection epicId={epicId} tabId={tabId} panelId={panelId} />
      );
  }
}

/** The panel while the task's session is still opening. */
export function TaskPanelLoading(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  return (
    <TaskPanelFrame
      epicId={props.epicId}
      tabId={props.tabId}
      sessionReady={false}
      menu={null}
    >
      <div aria-busy="true" className="flex flex-col gap-3 px-3 py-2">
        <Skeleton className="h-3 w-2/3 rounded" />
        <Skeleton className="h-3 w-full rounded" />
        <Skeleton className="h-3 w-5/6 rounded" />
      </div>
    </TaskPanelFrame>
  );
}

function TaskPanelFrame(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionReady: boolean;
  /** The header's More menu; null while the task is still opening. */
  readonly menu: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      className="group/task-panel flex h-full min-h-0 w-full flex-col"
      data-testid="task-panel"
      data-epic-id={props.epicId}
      data-session-ready={props.sessionReady ? "true" : "false"}
    >
      <TaskPanelHeader tabId={props.tabId} menu={props.menu} />
      {props.children}
    </div>
  );
}

function TaskPanelHeader(props: {
  readonly tabId: string;
  readonly menu: ReactNode;
}): ReactNode {
  const { tabId } = props;
  const drawerClose = useTaskPanelDrawerClose();
  return (
    <div
      className={cn(
        "flex shrink-0 items-center gap-1 ps-3.5",
        // The phone's drawer heads at its header's height.
        drawerClose === null ? "min-h-11 pe-2" : "min-h-12 py-1 pe-1.5",
      )}
    >
      <h2 className="min-w-0 flex-1 truncate text-ui-sm font-semibold text-foreground">
        In this task
      </h2>
      {props.menu}
      <TooltipWrapper
        label="Close panel"
        side="bottom"
        sideOffset={undefined}
        align={undefined}
      >
        <Button
          type="button"
          variant="muted"
          size="icon-sm"
          aria-label="Close panel"
          data-testid="task-panel-close"
          className={
            drawerClose === null ? undefined : DRAWER_HEAD_BUTTON_CLASS
          }
          onClick={() => {
            if (drawerClose !== null) {
              drawerClose();
              return;
            }
            useLeftPanelStore.getState().setMainCollapsed(tabId, true);
          }}
        >
          <Minimize2 />
        </Button>
      </TooltipWrapper>
    </div>
  );
}

/** The drawer head's buttons, the size the phone's header gives its own. */
const DRAWER_HEAD_BUTTON_CLASS = "size-8.5";

/** A dialog the More menu opens, which outlives the menu closing. */
type TaskPanelDialog = "usage" | "sweep" | "write-commands";

/**
 * The task's menu, in the phone's drawer, the collapsed column's strip and at
 * the top of the desktop column: the task's own upkeep, in the panel menu
 * board's order: how its changes are syncing, first and read rather than
 * pressed, with outstanding changes and the paused export under it while
 * either applies; then, in the phone's drawer, the Detailed view of the chat
 * behind it; then Usage, the office and worktree cleanup; then the music. A
 * status that wants a person to look marks the button too.
 *
 * In the column's header (`inColumnHeader`) the entries stand in the row
 * instead ({@link TaskColumnHeaderIcons}) wherever the row holds them beside
 * the task's name, and fold back into the one "…" where it does not. The row
 * is a container and CSS picks the layout, so the fold follows the column's
 * width as it is dragged and never flickers. Both layouts are drawn, the one
 * not shown `display: none`, and they share the status, its live region and
 * the dialogs.
 */
export function TaskPanelMoreMenu(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly inColumnHeader: boolean;
}): ReactNode {
  // Usage and cleanup read host data the snapshot makes valid, and before it
  // loads the durability legs are unset: "Storage status unknown" for the
  // second a task takes to open would be a warning about nothing.
  const snapshotLoaded = useEpicSnapshotLoaded();
  const durability = useEpicDurabilityPlane();
  return (
    <EpicConnectionStatusReader
      epicId={props.epicId}
      durability={snapshotLoaded ? durability : null}
    >
      {(status) => (
        <TaskPanelMoreMenuBody
          epicId={props.epicId}
          tabId={props.tabId}
          snapshotLoaded={snapshotLoaded}
          status={status}
          inColumnHeader={props.inColumnHeader}
        />
      )}
    </EpicConnectionStatusReader>
  );
}

function TaskPanelMoreMenuBody(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly snapshotLoaded: boolean;
  readonly status: EpicConnectionStatus;
  readonly inColumnHeader: boolean;
}): ReactNode {
  const { epicId, tabId, snapshotLoaded, status } = props;
  const inDrawer = useTaskPanelDrawerClose() !== null;
  const frontItems = useTaskPanelDrawerFrontItems();
  const placement = useColumnOverlayPlacement("top");
  const [dialog, setDialog] = useState<TaskPanelDialog | null>(null);
  const alerting =
    status.severity === "warning" || status.severity === "danger";
  const closeDialog = (open: boolean): void => {
    if (!open) setDialog(null);
  };
  return (
    <>
      {props.inColumnHeader ? (
        <TaskColumnHeaderIcons
          epicId={epicId}
          tabId={tabId}
          snapshotLoaded={snapshotLoaded}
          status={status}
          onDialog={setDialog}
        />
      ) : null}
      <DropdownMenu>
        <TooltipWrapper
          label={alerting ? status.text : "More"}
          side="bottom"
          sideOffset={undefined}
          align={undefined}
        >
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="muted"
              size="icon-sm"
              aria-label="More"
              data-testid="task-panel-more"
              className={cn(
                "relative",
                inDrawer && DRAWER_HEAD_BUTTON_CLASS,
                props.inColumnHeader && COLUMN_HEADER_ROOMY_HIDDEN_CLASS,
              )}
            >
              <MoreHorizontal />
              {alerting ? (
                <EpicConnectionStatusDot
                  severity={status.severity}
                  className="absolute top-1 right-1"
                  testId="task-panel-more-status"
                />
              ) : null}
            </Button>
          </DropdownMenuTrigger>
        </TooltipWrapper>
        <DropdownMenuContent
          side={placement?.side ?? "bottom"}
          align={placement?.align ?? "end"}
          sideOffset={8}
          className="w-max max-w-64"
        >
          <EpicConnectionStatusLine status={status} />
          <EpicWriteCommandsMenuItem
            onSelect={() => setDialog("write-commands")}
          />
          {snapshotLoaded ? <EpicDurabilityRemediesMenuItem /> : null}
          {/* The chat in front's item heads its own group, and draws its
              separator only when it shows. */}
          {frontItems}
          {/* The music's group, while the Usage group, which carries the
              separator, is not drawn yet. */}
          {snapshotLoaded ? null : <DropdownMenuSeparator />}
          {snapshotLoaded ? (
            <>
              <DropdownMenuSeparator />
              <EpicUsageMenuItem onSelect={() => setDialog("usage")} />
              <CommGraphOpenMenuItem epicId={epicId} disabled={false} />
              <EpicSweepMenuItem
                epicId={epicId}
                tabId={tabId}
                onSelect={() => setDialog("sweep")}
              />
            </>
          ) : null}
          <SoundtrackMenuItems />
        </DropdownMenuContent>
      </DropdownMenu>
      <span className="sr-only" role="status" aria-live="polite">
        {status.announcement}
      </span>
      {snapshotLoaded ? (
        <>
          <EpicUsageMenuDialog
            epicId={epicId}
            open={dialog === "usage"}
            onOpenChange={closeDialog}
          />
          <EpicSweepMenuFlow
            epicId={epicId}
            tabId={tabId}
            open={dialog === "sweep"}
            onClose={() => setDialog(null)}
          />
        </>
      ) : null}
      <EpicWriteCommandsDialog
        open={dialog === "write-commands"}
        onOpenChange={closeDialog}
      />
    </>
  );
}

/**
 * The column header's width from which the menu's entries stand in the row:
 * the task's chip, about eight characters of its name and its rename button,
 * then the status dot, three icons and the music's "…". The row is the nearest
 * container (`ColumnTaskHeader`).
 */
const COLUMN_HEADER_ROOMY_SHOWN_CLASS = "@min-[19rem]:flex";
const COLUMN_HEADER_ROOMY_HIDDEN_CLASS = "@min-[19rem]:hidden";

/**
 * The menu's entries as the column's header row draws them where it has room:
 * the sync status as a dot, then Usage, the office and worktree cleanup as
 * icons on the menu's terms, then the music behind a "…" of its own.
 */
function TaskColumnHeaderIcons(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly snapshotLoaded: boolean;
  readonly status: EpicConnectionStatus;
  readonly onDialog: (dialog: TaskPanelDialog) => void;
}): ReactNode {
  const { epicId, tabId, snapshotLoaded, onDialog } = props;
  return (
    <div
      data-testid="task-column-header-icons"
      className={cn(
        "hidden items-center gap-0.5",
        COLUMN_HEADER_ROOMY_SHOWN_CLASS,
      )}
    >
      <TaskColumnStatusDot
        status={props.status}
        snapshotLoaded={snapshotLoaded}
        onPendingChanges={() => onDialog("write-commands")}
      />
      {snapshotLoaded ? (
        <>
          <EpicUsageIconButton onSelect={() => onDialog("usage")} />
          <CommGraphOpenIconButton epicId={epicId} />
          <EpicSweepIconButton
            epicId={epicId}
            tabId={tabId}
            onSelect={() => onDialog("sweep")}
          />
        </>
      ) : null}
      <TaskColumnMusicMenu />
    </div>
  );
}

/**
 * The sync status as a dot of its colour while it asks a person to look, and
 * a quiet grey one while moves that failed across a session replacement are
 * held, which the status does not raise. Its name is the status; pressing it
 * opens the status line with outstanding changes and the paused export under
 * it, as the menu lists them.
 */
function TaskColumnStatusDot(props: {
  readonly status: EpicConnectionStatus;
  readonly snapshotLoaded: boolean;
  readonly onPendingChanges: () => void;
}): ReactNode {
  const { status } = props;
  const [open, setOpen] = useState(false);
  const placement = useColumnOverlayPlacement("top");
  const failedMovesHeld = useEpicStore(
    (state) => state.poolReplacementReparentFailures.length > 0,
  );
  const alerting =
    status.severity === "warning" || status.severity === "danger";
  if (!alerting && !failedMovesHeld) return null;
  const severity = alerting ? status.severity : "activity";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <TooltipWrapper
        label={status.text}
        side="bottom"
        sideOffset={undefined}
        align={undefined}
      >
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="muted"
            size="icon-sm"
            aria-label={status.text}
            data-testid="task-column-status-dot"
            data-severity={severity}
          >
            <EpicConnectionStatusDot
              severity={severity}
              className="size-2"
              testId={undefined}
            />
          </Button>
        </PopoverTrigger>
      </TooltipWrapper>
      <PopoverContent
        side={placement?.side ?? "bottom"}
        align={placement?.align ?? "end"}
        sideOffset={8}
        layout="bare"
        className="w-max max-w-64 p-1"
        data-testid="task-column-status-popover"
      >
        <EpicConnectionStatusLine status={status} />
        <div className="flex flex-wrap items-center gap-1 px-1.5 pb-1 empty:hidden">
          <EpicWriteCommandsLabelledButton
            onSelect={() => {
              setOpen(false);
              props.onPendingChanges();
            }}
          />
          {props.snapshotLoaded ? <EpicDurabilityRemedies /> : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** The music's own "…" in the column's header, drawn only while it offers the music. */
function TaskColumnMusicMenu(): ReactNode {
  return (
    <StatusRowChromeBoundary label="music menu">
      <TaskColumnMusicMenuBody />
    </StatusRowChromeBoundary>
  );
}

function TaskColumnMusicMenuBody(): ReactNode {
  const offered = useSoundtrackMenuOffered();
  const placement = useColumnOverlayPlacement("top");
  if (!offered) return null;
  return (
    <DropdownMenu>
      <TooltipWrapper
        label="Music"
        side="bottom"
        sideOffset={undefined}
        align={undefined}
      >
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="muted"
            size="icon-sm"
            aria-label="Music"
            data-testid="task-column-music-more"
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
      </TooltipWrapper>
      <DropdownMenuContent
        side={placement?.side ?? "bottom"}
        align={placement?.align ?? "end"}
        sideOffset={8}
        className="w-max max-w-64"
      >
        <DropdownMenuGroup data-testid="soundtrack-menu-items">
          <SoundtrackMenuRows />
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The line under the Threads list that says what it holds. */
function TaskPanelFooter(props: { readonly tabId: string }): ReactNode {
  const text = useTaskPanelFooterText(props.tabId, "threads");
  if (text === null) return null;
  return <PanelFooter>{text}</PanelFooter>;
}

/**
 * The row's tabs show what they are focused on, so its focus is always on the
 * shown tab. A panel chosen from outside the row (a reveal, a menu, the
 * palette) brings the row's focus along when the row holds it; otherwise the
 * focus ring would mark one tab while another panel is shown.
 */
function useFocusFollowsPanel(
  tabRow: RefObject<HTMLDivElement | null>,
  panelId: RailPanelId | null,
): void {
  useEffect(() => {
    const row = tabRow.current;
    if (row === null || !row.contains(document.activeElement)) return;
    row
      .querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
      ?.focus();
  }, [panelId, tabRow]);
}

/**
 * The row scrolls sideways and opens at its start, and only its tab names a
 * panel. A panel chosen from outside the row (the drawer opened on it, a
 * reveal, the menu) could sit past the row's edge, named nowhere on screen,
 * so the shown tab is brought into the row's view as the header's tab strip
 * brings its active tab. The focus stays where it is.
 *
 * The row or its tabs can change width after the first layout (the web font
 * arriving widens every label), which would leave a tab brought to the row's
 * end partly cut off again, so the shown tab is brought back whenever one of
 * them is resized, and whenever the rail reorders or hides the tabs.
 */
function useShownTabInView(
  tabRow: RefObject<HTMLDivElement | null>,
  panelId: RailPanelId | null,
  categories: SwitcherCategories<RailPanelId>,
): void {
  useLayoutEffect(() => {
    const row = tabRow.current;
    if (row === null) return;
    const reveal = () => {
      row
        .querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(row);
    for (const tab of row.querySelectorAll('[role="tab"]')) {
      observer.observe(tab);
    }
    return () => {
      observer.disconnect();
    };
  }, [categories, panelId, tabRow]);
}
