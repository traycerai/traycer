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
  type RefCallback,
  type RefObject,
} from "react";
import { Minimize2, MoreHorizontal } from "lucide-react";
import { useMobileEpicTiles } from "@/components/epic-canvas/mobile/use-mobile-epic-tiles";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  EpicConnectionStatusDot,
  EpicConnectionStatusLine,
  EpicConnectionStatusReader,
  type EpicConnectionSeverity,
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
import { NoGitWorktreesActionContext } from "@/components/epic-canvas/git-diff/empty-states/no-git-worktrees-action";
import {
  listEveryPanel,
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
  SoundtrackMenuButton,
  SoundtrackMenuItems,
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
  TaskPanelDrawerContext,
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

function keepOpen(): void {}

/**
 * The panel's Bots list on its own, for the phone's tab switcher sheet, which
 * lists it among its categories (threads are reached under their bot there).
 * `onClose` is the sheet's: a row that opens a chat closes the sheet as it
 * closes the task's drawer.
 */
export function TaskPanelBotsList(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly onClose: () => void;
}): ReactNode {
  const chats = useOpenTaskChatRows();
  useCloseOnShownTileChange(props.tabId, props.onClose);
  return (
    <TaskChatIndicatorScope epicId={props.epicId} chats={chats}>
      <TaskPanelCanvasScreenProvider>
        <TaskPanelDrawerContext value={props.onClose}>
          <TaskPanelBotsListBody epicId={props.epicId} tabId={props.tabId} />
        </TaskPanelDrawerContext>
      </TaskPanelCanvasScreenProvider>
    </TaskChatIndicatorScope>
  );
}

/**
 * Closes the sheet once a row put a different tile on screen, in either of the
 * phone's two slots, as the task's drawer closes on it: the Bots rows open a
 * chat without a close of their own.
 */
function useCloseOnShownTileChange(tabId: string, close: () => void): void {
  const { currentInstanceId } = useMobileEpicTiles(tabId);
  const secondId = useEpicCanvasStore(
    (state) => state.mobileSecondaryTileByTabId[tabId]?.instanceId ?? null,
  );
  const shown = `${currentInstanceId ?? ""}|${secondId ?? ""}`;
  const previous = useRef(shown);
  useEffect(() => {
    if (previous.current === shown) return;
    previous.current = shown;
    close();
  }, [close, shown]);
}

function TaskPanelBotsListBody(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const { epicId, tabId } = props;
  const handle = useOpenEpicHandle();
  const bots = useOpenTaskBots(epicId);
  const teammateBots = useTeammateTaskBots(epicId);
  const frontBotId = useFrontBotChatId(tabId);
  const addFolder = useAddFolderAction({
    epicId,
    sessionHostId: handle.hostId,
    bots,
    frontBotId,
  });
  // State, not a ref: a list drawn as a window of its rows needs the scroller
  // in its first layout pass.
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  return (
    <LinkTargetProvider epicId={epicId} viewTabId={tabId}>
      <NoGitWorktreesActionContext value={addFolder}>
        <div
          ref={setScroller}
          data-testid="switcher-task-panel-bots"
          className="min-h-0 flex-1 overflow-y-auto px-2 pt-1.5 pb-2"
        >
          <TaskPanelScrollerContext value={scroller}>
            <TeammateTaskBotsContext value={teammateBots}>
              <TaskPanelPanelBody
                epicId={epicId}
                tabId={tabId}
                panelId="bots"
                sessionHostId={handle.hostId}
                bots={bots}
                frontBotId={frontBotId}
              />
            </TeammateTaskBotsContext>
          </TaskPanelScrollerContext>
        </div>
      </NoGitWorktreesActionContext>
    </LinkTargetProvider>
  );
}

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
  const [folds, observeFolds] = useHeaderFolds();
  const alerting =
    status.severity === "warning" || status.severity === "danger";
  const closeDialog = (open: boolean): void => {
    if (!open) setDialog(null);
  };
  const menu = (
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
  );
  return (
    <>
      {props.inColumnHeader ? (
        <div
          // A fold or an unfold remounts the tools, so the layout leaving
          // the screen takes whatever it had open with it.
          key={folds}
          data-testid="task-column-header-tools"
          className={COLUMN_HEADER_TOOLS_CLASS}
        >
          <TaskColumnHeaderIcons
            epicId={epicId}
            tabId={tabId}
            snapshotLoaded={snapshotLoaded}
            status={status}
            onDialog={setDialog}
            ref={observeFolds}
          />
          {menu}
        </div>
      ) : (
        menu
      )}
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
 * The column header's tools: the menu's entries as icons where the row holds
 * them beside about eight characters of the task's name, and the one "…"
 * where it does not, decided by CSS alone. The tools' width is the icons'
 * width while the row's width (`100cqw`, the row being the nearest container)
 * leaves the name its minimum after everything else the row holds: the
 * task's chip and padding (7.75rem with the name's 4rem minimum), the rename
 * button when drawn (`--header-rename`), the team's chip as measured
 * (`--header-team`, `HeaderTeamChip`), and one 1.75rem icon per entry shown
 * with its gap (`--header-icons`, counted from the icons drawn). Otherwise
 * the tools are the "…" alone. The tools are a container themselves, and a
 * width of more than 1.75rem shows the icons and hides the "…".
 */
const COLUMN_HEADER_TOOLS_CLASS = [
  "@container/header-tools flex shrink-0 items-center justify-end",
  "has-[>[data-header-icons]>:nth-child(1):last-child]:[--header-icons:1.75rem]",
  "has-[>[data-header-icons]>:nth-child(2):last-child]:[--header-icons:3.625rem]",
  "has-[>[data-header-icons]>:nth-child(3):last-child]:[--header-icons:5.5rem]",
  "has-[>[data-header-icons]>:nth-child(4):last-child]:[--header-icons:7.375rem]",
  "has-[>[data-header-icons]>:nth-child(5):last-child]:[--header-icons:9.25rem]",
  "w-[clamp(1.75rem,calc((100cqw_-_7.75rem_-_var(--header-rename,0rem)_-_var(--header-team,0rem)_-_var(--header-icons,0rem))_*_1000_+_1000px),calc(var(--header-icons,0rem)_+_1px))]",
].join(" ");
const COLUMN_HEADER_ROOMY_SHOWN_CLASS = "@min-[1.8rem]/header-tools:flex";
const COLUMN_HEADER_ROOMY_HIDDEN_CLASS = "@min-[1.8rem]/header-tools:hidden";

/**
 * How many times the column's header has folded or unfolded. Its icons are
 * `display: none` exactly while it is folded, so their box changes size only
 * then; the first size read is where it starts, not a change.
 */
function useHeaderFolds(): readonly [number, RefCallback<HTMLDivElement>] {
  const [folds, setFolds] = useState<{
    readonly folded: boolean | null;
    readonly count: number;
  }>({ folded: null, count: 0 });
  const observe = useCallback((icons: HTMLDivElement | null) => {
    if (icons === null) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries.at(-1);
      if (entry === undefined) return;
      const folded = entry.contentRect.width === 0;
      setFolds((previous) => {
        if (previous.folded === folded) return previous;
        return {
          folded,
          count: previous.folded === null ? previous.count : previous.count + 1,
        };
      });
    });
    observer.observe(icons);
    return () => {
      observer.disconnect();
    };
  }, []);
  return [folds.count, observe];
}

/**
 * The dot's colour beside the column's header icons, or `null` for no dot:
 * the status's while it asks a person to look, and a quiet grey while the
 * task holds records the person can still act on that raise no warning:
 * moves that failed across a session replacement, and settled writes waiting
 * to be dismissed. Writes merely on their way draw no dot.
 */
function useHeaderDotSeverity(
  status: EpicConnectionStatus,
): EpicConnectionSeverity | null {
  const recordsHeld = useEpicStore(
    (state) =>
      state.poolReplacementReparentFailures.length > 0 ||
      state.writeCommands.some((command) => command.state !== "pending"),
  );
  if (status.severity === "warning" || status.severity === "danger") {
    return status.severity;
  }
  return recordsHeld ? "activity" : null;
}

/**
 * The menu's entries as the column's header row draws them where it has room:
 * the sync status as a dot, then Usage, the office and worktree cleanup as
 * icons on the menu's terms, then the music behind a "…" of its own.
 */
function TaskColumnHeaderIcons({
  epicId,
  tabId,
  snapshotLoaded,
  status,
  onDialog,
  ref,
}: {
  readonly epicId: string;
  readonly tabId: string;
  readonly snapshotLoaded: boolean;
  readonly status: EpicConnectionStatus;
  readonly onDialog: (dialog: TaskPanelDialog) => void;
  readonly ref: RefCallback<HTMLDivElement>;
}): ReactNode {
  const placement = useColumnOverlayPlacement("top");
  const dotSeverity = useHeaderDotSeverity(status);
  return (
    <div
      ref={ref}
      data-header-icons=""
      data-testid="task-column-header-icons"
      className={cn(
        "hidden items-center gap-0.5",
        COLUMN_HEADER_ROOMY_SHOWN_CLASS,
      )}
    >
      {/* Drawn only with a dot, so a dot that goes away takes its popover
          with it, and one that comes back opens only from a press. */}
      {dotSeverity === null ? null : (
        <TaskColumnStatusDot
          status={status}
          severity={dotSeverity}
          snapshotLoaded={snapshotLoaded}
          onPendingChanges={() => onDialog("write-commands")}
        />
      )}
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
      <SoundtrackMenuButton
        side={placement?.side ?? "bottom"}
        align={placement?.align ?? "end"}
      />
    </div>
  );
}

/**
 * The sync status as a dot of `severity`'s colour. Its name is the status;
 * pressing it opens the status line with outstanding changes and the paused
 * export under it, as the menu lists them. Choosing the outstanding changes
 * hands the focus back to the dot before their dialog opens, so the dialog
 * returns it there.
 */
function TaskColumnStatusDot(props: {
  readonly status: EpicConnectionStatus;
  readonly severity: EpicConnectionSeverity;
  readonly snapshotLoaded: boolean;
  readonly onPendingChanges: () => void;
}): ReactNode {
  const { status, severity, onPendingChanges } = props;
  const [open, setOpen] = useState(false);
  const placement = useColumnOverlayPlacement("top");
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const pendingChangesChosen = useRef(false);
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
            ref={triggerRef}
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
        className="w-max max-w-64"
        data-testid="task-column-status-popover"
        onCloseAutoFocus={(event) => {
          if (!pendingChangesChosen.current) return;
          pendingChangesChosen.current = false;
          event.preventDefault();
          triggerRef.current?.focus();
          onPendingChanges();
        }}
      >
        <div className="flex flex-col p-1">
          <EpicConnectionStatusLine status={status} />
          <div className="flex flex-wrap items-center gap-1 px-1.5 pb-1 empty:hidden">
            <EpicWriteCommandsLabelledButton
              onSelect={() => {
                pendingChangesChosen.current = true;
                setOpen(false);
              }}
            />
            {props.snapshotLoaded ? <EpicDurabilityRemedies /> : null}
          </div>
        </div>
      </PopoverContent>
    </Popover>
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
