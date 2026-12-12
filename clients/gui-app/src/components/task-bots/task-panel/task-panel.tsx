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
import { EpicDurabilityRemediesMenuItem } from "@/components/epic-canvas/panels/epic-durability-remedies";
import {
  EpicSweepMenuFlow,
  EpicSweepMenuItem,
} from "@/components/epic-canvas/panels/epic-sweep-action";
import {
  EpicUsageMenuDialog,
  EpicUsageMenuItem,
} from "@/components/epic-canvas/panels/epic-usage-entry-point";
import { EpicWriteCommandsDialog } from "@/components/epic-canvas/panels/epic-write-commands-dialog";
import { EpicWriteCommandsMenuItem } from "@/components/epic-canvas/panels/epic-write-commands-entry-point";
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
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { SoundtrackMenuItems } from "@/components/soundtrack/soundtrack-playback-controls";
import {
  FactoryMenuItem,
  useFactoryOfferShown,
} from "@/components/task-bots/factory-offer-dialog";
import { useEpicSnapshotLoaded } from "@/lib/epic-selectors";
import { isLeftPanelId, type LeftPanelId } from "@/lib/left-panel-ids";
import {
  useLayoutRail,
  usePanelVisibilityOverrides,
} from "@/lib/layout/rail-view";
import { LinkTargetProvider } from "@/lib/links/link-target-provider";
import { cn } from "@/lib/utils";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useChatArchiveVisibility,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import {
  railPanelForTaskPanelView,
  type TaskPanelView,
} from "@/stores/task-bots/task-panel-store";
import type { TaskBotSummary } from "./task-bots-model";
import { TaskPanelBotsTab } from "./task-panel-bots-tab";
import {
  useTaskPanelDrawerClose,
  useTaskPanelDrawerFrontItems,
} from "./task-panel-drawer-context";
import { PanelFooter } from "./task-panel-parts";
import { useTaskPanelFooterText } from "./task-panel-footer-text";
import { TaskPanelSection } from "./task-panel-sections";
import { useAddFolderAction } from "./use-add-folder-action";
import { TaskPanelSkillsTab } from "./task-panel-skills-tab";
import { TaskPanelThreadsTab } from "./task-panel-threads-tab";
import {
  TaskPanelAgentsTreeTab,
  TaskPanelArtifactsTreeTab,
} from "./task-panel-tree-tabs";
import {
  TeammateTaskBotsContext,
  useTeammateTaskBots,
} from "./use-teammate-task-bots";
import { TaskChatIndicatorScope } from "./task-chat-indicator-scope";
import {
  TaskPanelCanvasScreenProvider,
  useArchivedTaskBots,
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

/** The drawer lists every rail panel, Bots, Threads and Skills included. */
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
  // A task whose panel no one has chosen opens on the rail's first panel, as
  // does one whose chosen panel this build does not list.
  const chosenPanelId = useLeftPanelStore((state) =>
    Object.hasOwn(state.activePanelIdByTabId, tabId)
      ? state.activePanelIdByTabId[tabId]
      : null,
  );
  const panelId = shownCategory(categories, chosenPanelId);
  const select = useCallback(
    (value: string) => {
      if (isLeftPanelId(value)) setActivePanelId(tabId, value);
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
      menu={<TaskPanelMoreMenu epicId={epicId} tabId={tabId} />}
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
        <TaskPanelFooter epicId={epicId} tabId={tabId} panelId={panelId} />
      </LinkTargetProvider>
    </TaskPanelFrame>
  );
}

/** The bots-era lists, which scroll as a whole under the row. */
function scrollsAsList(panelId: LeftPanelId): boolean {
  return panelId === "bots" || panelId === "threads" || panelId === "skills";
}

function TaskPanelPanelContent(props: {
  readonly panelId: LeftPanelId;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <TabsContent
      value={props.panelId}
      data-testid={`task-panel-view-${props.panelId}`}
      className={
        scrollsAsList(props.panelId)
          ? "min-h-0 overflow-y-auto px-2 pt-1.5 pb-2"
          : "flex min-h-0 flex-col"
      }
    >
      {props.children}
    </TabsContent>
  );
}

/**
 * One rail panel's body: the bots-era lists for Bots, Threads and Skills, the
 * desktop column's trees for Workers and Artifacts, the phone's own lists for
 * Browsers and Comments, and every other panel's desktop body under its
 * header.
 */
function TaskPanelPanelBody(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly panelId: LeftPanelId;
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
    case "skills":
      return (
        <TaskPanelSkillsTab
          epicId={epicId}
          sessionHostId={sessionHostId}
          bots={bots}
          frontBotId={frontBotId}
        />
      );
    case "chats":
      return <TaskPanelAgentsTreeTab epicId={epicId} tabId={tabId} />;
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
 * The desktop column's menu: the factory and archived bots, offered while
 * either applies. The task's status, pending changes, Usage, cleanup and
 * music are on the status row above the canvas.
 */
export function TaskColumnMoreMenu(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const { epicId, tabId } = props;
  const placement = useColumnOverlayPlacement("top");
  const factoryOffered = useFactoryOfferShown();
  const archivedBots = useArchivedBotsOffer(epicId);
  if (!factoryOffered && archivedBots === null) return null;
  return (
    <DropdownMenu>
      <TooltipWrapper
        label="More"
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
        <FactoryMenuItem />
        {archivedBots === null ? null : (
          <ShowArchivedBotsItem
            epicId={epicId}
            tabId={tabId}
            offer={archivedBots}
          />
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The phone drawer's menu: the task's own upkeep, in the panel menu board's
 * order: how its changes are syncing, first and read rather than pressed, with
 * outstanding changes and the paused export under it while either applies;
 * then the Detailed view of the chat behind it; then the factory; then
 * Usage, worktree cleanup and archived bots; then the music. A status that
 * wants a person to look marks the button too.
 */
export function TaskPanelMoreMenu(props: {
  readonly epicId: string;
  readonly tabId: string;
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
}): ReactNode {
  const { epicId, tabId, snapshotLoaded, status } = props;
  const inDrawer = useTaskPanelDrawerClose() !== null;
  const frontItems = useTaskPanelDrawerFrontItems();
  const placement = useColumnOverlayPlacement("top");
  const factoryOffered = useFactoryOfferShown();
  const archivedBots = useArchivedBotsOffer(epicId);
  const [dialog, setDialog] = useState<TaskPanelDialog | null>(null);
  const alerting =
    status.severity === "warning" || status.severity === "danger";
  const closeDialog = (open: boolean): void => {
    if (!open) setDialog(null);
  };
  return (
    <>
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
              className={cn("relative", inDrawer && DRAWER_HEAD_BUTTON_CLASS)}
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
          {/* Drawn only where something follows before the Usage group's own
              separator: the factory item shows only for a task that can
              become one. */}
          {factoryOffered || !snapshotLoaded ? <DropdownMenuSeparator /> : null}
          <FactoryMenuItem />
          {snapshotLoaded ? (
            <>
              <DropdownMenuSeparator />
              <EpicUsageMenuItem onSelect={() => setDialog("usage")} />
              <EpicSweepMenuItem
                epicId={epicId}
                tabId={tabId}
                onSelect={() => setDialog("sweep")}
              />
            </>
          ) : null}
          {archivedBots === null ? null : (
            <ShowArchivedBotsItem
              epicId={epicId}
              tabId={tabId}
              offer={archivedBots}
            />
          )}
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

/** Where "Show archived bots" applies: whether they show, and on desktop the panel that lists them. */
interface ArchivedBotsOffer {
  readonly showing: boolean;
  readonly railPanel: LeftPanelId | null;
}

/**
 * Offered while there is an archived bot to show, or while they show, and on
 * desktop while a panel can list them.
 */
function useArchivedBotsOffer(epicId: string): ArchivedBotsOffer | null {
  const inDrawer = useTaskPanelDrawerClose() !== null;
  const overrides = usePanelVisibilityOverrides();
  // On desktop the archived bots show in Bots, or in Agents' tree, which
  // shares the archive view, while Bots is switched off.
  const railPanel = railPanelForTaskPanelView(
    "bots",
    (panelId) => overrides[panelId] === false,
  );
  const showing =
    useChatArchiveVisibility(epicId) !== CHAT_ARCHIVE_VISIBILITY.Unarchived;
  const archivedCount = useArchivedTaskBots().length;
  if (!showing && archivedCount === 0) return null;
  if (!inDrawer && railPanel === null) return null;
  return { showing, railPanel };
}

/**
 * Lists the removed bots under the live ones in Bots, where each can be
 * restored. The view is the task's archive view, which its agent tree shares.
 */
function ShowArchivedBotsItem(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly offer: ArchivedBotsOffer;
}): ReactNode {
  const { epicId, tabId } = props;
  const { showing, railPanel } = props.offer;
  const inDrawer = useTaskPanelDrawerClose() !== null;
  return (
    <DropdownMenuCheckboxItem
      checked={showing}
      onCheckedChange={(checked) => {
        useLeftPanelStore
          .getState()
          .setChatArchiveVisibility(
            epicId,
            checked
              ? CHAT_ARCHIVE_VISIBILITY.All
              : CHAT_ARCHIVE_VISIBILITY.Unarchived,
          );
        if (!checked) return;
        if (inDrawer)
          useLeftPanelStore.getState().setActivePanelId(tabId, "bots");
        else if (railPanel !== null)
          useLeftPanelStore
            .getState()
            .setActivePanelIdAndExpand(tabId, railPanel);
      }}
    >
      Show archived bots
    </DropdownMenuCheckboxItem>
  );
}

/** The line under Threads' and Skills' lists that says what each holds. */
function TaskPanelFooter(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly panelId: LeftPanelId | null;
}): ReactNode {
  const { panelId } = props;
  if (panelId !== "threads" && panelId !== "skills") return null;
  return (
    <TaskPanelViewFooter
      epicId={props.epicId}
      tabId={props.tabId}
      view={panelId}
    />
  );
}

function TaskPanelViewFooter(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly view: TaskPanelView;
}): ReactNode {
  const text = useTaskPanelFooterText(props.epicId, props.tabId, props.view);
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
  panelId: LeftPanelId | null,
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
  panelId: LeftPanelId | null,
  categories: SwitcherCategories,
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
