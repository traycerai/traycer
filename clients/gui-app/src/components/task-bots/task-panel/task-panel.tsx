import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  BookOpen,
  Bot,
  BotMessageSquare,
  FolderTree,
  MessageSquareText,
  MessagesSquare,
  Minimize2,
  MoreHorizontal,
  Share2,
  type LucideIcon,
} from "lucide-react";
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
import { ArtifactReadLifecycleBridge } from "@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree";
import { getLeftPanelDefinition } from "@/components/epic-canvas/sidebar/left-panel-registry";
import { LEFT_PANEL_RAIL_TAB_UNDERLINE_CLASS } from "@/components/epic-canvas/sidebar/left-panel-rail-tile";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { Button } from "@/components/ui/button";
import { DropLine } from "@/components/ui/drop-line";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { SoundtrackMenuItems } from "@/components/soundtrack/soundtrack-playback-controls";
import { FactoryMenuItem } from "@/components/task-bots/factory-offer-dialog";
import { useFactoryOfferShown } from "@/components/task-bots/use-factory-offer-shown";
import { useEpicSnapshotLoaded } from "@/lib/epic-selectors";
import type { LeftPanelId } from "@/lib/left-panel-ids";
import { usePanelVisibilityOverrides } from "@/lib/layout/rail-view";
import { LinkTargetProvider } from "@/lib/links/link-target-provider";
import { cn } from "@/lib/utils";
import {
  horizontalScrollFadeClass,
  useHorizontalScrollEdges,
} from "@/hooks/ui/use-horizontal-scroll-edges";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useChatArchiveVisibility,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import {
  railPanelForTaskPanelView,
  TASK_PANEL_TABS,
  useTaskPanelStore,
  useTaskPanelView,
  type TaskPanelTab,
  type TaskPanelView,
} from "@/stores/task-bots/task-panel-store";
import { TaskPanelBotsTab } from "./task-panel-bots-tab";
import {
  useTaskPanelDrawerClose,
  useTaskPanelDrawerFrontItems,
} from "./task-panel-drawer-context";
import { PanelFooter } from "./task-panel-parts";
import { useTaskPanelFooterText } from "./task-panel-footer-text";
import {
  TaskChangesFooter,
  TaskPanelChangesTab,
  TaskPanelOpenTab,
  TaskPanelSection,
} from "./task-panel-sections";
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

const TAB_LABELS: Readonly<Record<TaskPanelTab, string>> = {
  bots: "Bots",
  agents: "Workers",
  artifacts: "Artifacts",
  skills: "Skills",
  threads: "Threads",
  changes: "Changes",
  open: "Open",
};

/**
 * Each tab's icon, the one its rail panel wears; Changes and Open wear their
 * first panel's (Git Diff, Terminals).
 */
const TAB_ICONS: Readonly<Record<TaskPanelTab, LucideIcon>> = {
  bots: Bot,
  agents: BotMessageSquare,
  artifacts: getLeftPanelDefinition("artifacts").icon,
  skills: BookOpen,
  threads: MessagesSquare,
  changes: getLeftPanelDefinition("git-diff").icon,
  open: getLeftPanelDefinition("terminals").icon,
};

/** A body the More menu opens, which has no tab of its own. */
type TaskPanelMoreView = Exclude<TaskPanelView, TaskPanelTab>;

/** Each More body, in the menu's order, and the sidebar panel it shows. */
const MORE_VIEWS: Readonly<
  Record<
    TaskPanelMoreView,
    {
      readonly label: string;
      readonly icon: LucideIcon;
      readonly panelId: LeftPanelId;
    }
  >
> = {
  files: { label: "Files", icon: FolderTree, panelId: "file-tree" },
  comments: { label: "Comments", icon: MessageSquareText, panelId: "comments" },
  sharing: { label: "Sharing", icon: Share2, panelId: "sharing" },
};

const MORE_VIEW_ORDER: ReadonlyArray<TaskPanelMoreView> = [
  "files",
  "comments",
  "sharing",
];

function isTaskPanelTab(value: string): value is TaskPanelTab {
  return TASK_PANEL_TABS.some((tab) => tab === value);
}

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

function TaskPanelBody(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const { epicId, tabId } = props;
  const handle = useOpenEpicHandle();
  const view = useTaskPanelView(tabId);
  const showView = useTaskPanelStore((state) => state.showView);
  const tabList = useRef<HTMLDivElement>(null);
  const moreRegion = useRef<HTMLElement>(null);
  useFocusFollowsView({ tabList, moreRegion }, view);
  // In the phone's drawer each tab carries its name, and the row scrolls
  // sideways, as the tab switcher's categories do.
  const inDrawer = useTaskPanelDrawerClose() !== null;
  const tabEdges = useHorizontalScrollEdges(tabList, tabList);
  useShownTabInView(tabList, view, inDrawer);
  const bots = useOpenTaskBots(epicId);
  const teammateBots = useTeammateTaskBots(epicId);
  const frontBotId = useFrontBotChatId(tabId);
  useApplyPendingView(epicId, tabId);
  return (
    <TaskPanelFrame
      epicId={epicId}
      tabId={tabId}
      sessionReady
      menu={
        <TaskPanelMoreMenu
          epicId={epicId}
          tabId={tabId}
          moreRegion={moreRegion}
        />
      }
    >
      <ArtifactReadLifecycleBridge epicId={epicId} tabId={tabId} />
      {/* Pull request rows and comment bodies carry links that need an
          in-app destination outside any tile. */}
      <LinkTargetProvider epicId={epicId} viewTabId={tabId}>
        {/* A More body is no tab's: none is selected while it shows, and it
            sits outside the row's roving group. */}
        <Tabs
          value={isTaskPanelTab(view) ? view : ""}
          onValueChange={(value) => {
            if (isTaskPanelTab(value)) showView(tabId, value);
          }}
          className="min-h-0 flex-1 gap-0"
        >
          <DrawerTabRow view={view}>
            <TabsList
              ref={tabList}
              variant="line"
              size="icon"
              aria-label="In this task"
              className={cn(
                inDrawer && [
                  "no-scrollbar min-w-0 flex-1 overflow-x-auto",
                  horizontalScrollFadeClass(tabEdges),
                ],
              )}
            >
              {TASK_PANEL_TABS.map((tab) => {
                const Icon = TAB_ICONS[tab];
                return (
                  <TooltipWrapper
                    key={tab}
                    label={TAB_LABELS[tab]}
                    side="bottom"
                    sideOffset={undefined}
                    align={undefined}
                  >
                    <TabsTrigger
                      value={tab}
                      variant="icon"
                      aria-label={TAB_LABELS[tab]}
                      data-testid={`task-panel-tab-${tab}`}
                      // `min-h-[44px]`, not `min-h-11`: the phone shell's root
                      // font makes a rem-based 11 short of the 44px the touch
                      // scope's hit area fits exactly.
                      className={cn(
                        inDrawer && "min-h-[44px] flex-none gap-1.5 px-2.5",
                      )}
                      // Radix focuses a trigger from script on mouse down, and
                      // Chromium shows script focus as keyboard focus: every
                      // click drew the focus ring over the underline. A click
                      // still lands focus on the tab, so the arrow keys carry
                      // on from it, but without the ring: the ring is the
                      // keyboard's alone and the underline the one active mark.
                      onMouseDown={(event) => {
                        if (event.button !== 0 || event.ctrlKey) return;
                        event.preventDefault();
                        event.currentTarget.focus({ focusVisible: false });
                        showView(tabId, tab);
                      }}
                    >
                      <Icon />
                      {inDrawer ? (
                        <span className="text-ui-xs">{TAB_LABELS[tab]}</span>
                      ) : null}
                      {view === tab ? (
                        <DropLine
                          orientation="horizontal"
                          glow={false}
                          className={LEFT_PANEL_RAIL_TAB_UNDERLINE_CLASS}
                          testId={undefined}
                        />
                      ) : null}
                    </TabsTrigger>
                  </TooltipWrapper>
                );
              })}
            </TabsList>
          </DrawerTabRow>
          <ScrollContent value="bots">
            <TeammateTaskBotsContext value={teammateBots}>
              <TaskPanelBotsTab
                epicId={epicId}
                tabId={tabId}
                sessionHostId={handle.hostId}
                bots={bots}
                frontBotId={frontBotId}
              />
            </TeammateTaskBotsContext>
          </ScrollContent>
          {/* The desktop column's own Agents and Artifacts panels, trees
              and all; each scrolls its own body under its header. */}
          <SectionContent value="agents">
            <TaskPanelAgentsTreeTab epicId={epicId} tabId={tabId} />
          </SectionContent>
          <SectionContent value="artifacts">
            <TaskPanelArtifactsTreeTab epicId={epicId} tabId={tabId} />
          </SectionContent>
          <ScrollContent value="skills">
            <TaskPanelSkillsTab
              epicId={epicId}
              sessionHostId={handle.hostId}
              bots={bots}
              frontBotId={frontBotId}
            />
          </ScrollContent>
          <ScrollContent value="threads">
            <TeammateTaskBotsContext value={teammateBots}>
              <TaskPanelThreadsTab epicId={epicId} tabId={tabId} bots={bots} />
            </TeammateTaskBotsContext>
          </ScrollContent>
          <SectionContent value="changes">
            <TaskPanelChangesTab
              epicId={epicId}
              tabId={tabId}
              sessionHostId={handle.hostId}
              bots={bots}
              frontBotId={frontBotId}
            />
          </SectionContent>
          <SectionContent value="open">
            <TaskPanelOpenTab epicId={epicId} tabId={tabId} />
          </SectionContent>
          {isTaskPanelTab(view) ? null : (
            <section
              ref={moreRegion}
              tabIndex={-1}
              aria-label={MORE_VIEWS[view].label}
              data-testid={`task-panel-view-${view}`}
              className="flex min-h-0 flex-1 flex-col text-ui-sm outline-none"
            >
              <TaskPanelSection
                epicId={epicId}
                tabId={tabId}
                panelId={MORE_VIEWS[view].panelId}
                label={null}
                fill
              />
            </section>
          )}
        </Tabs>
        <TaskPanelFooter epicId={epicId} tabId={tabId} view={view} />
      </LinkTargetProvider>
    </TaskPanelFrame>
  );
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

/**
 * The row of tabs; in the phone's drawer, with a More view's name at its end
 * while one shows, since then no tab is chosen and each tab names only
 * itself.
 */
function DrawerTabRow(props: {
  readonly view: TaskPanelView;
  readonly children: ReactNode;
}): ReactNode {
  const inDrawer = useTaskPanelDrawerClose() !== null;
  if (!inDrawer) return props.children;
  const { view } = props;
  return (
    <div className="flex min-w-0 items-center pe-3.5">
      {props.children}
      {isTaskPanelTab(view) ? null : (
        <span
          data-testid="task-panel-view-name"
          className="max-w-[40%] shrink-0 truncate ps-2 text-ui-xs font-semibold text-foreground"
        >
          {MORE_VIEWS[view].label}
        </span>
      )}
    </div>
  );
}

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
 * The phone drawer's menu: the task's views beyond the six tabs, and the
 * task's own upkeep, in the panel menu board's order: how its changes are
 * syncing, first and read rather than pressed, with outstanding changes and
 * the paused export under it while either applies; then the Detailed view of
 * the chat behind it; then Files, Comments, Sharing and the factory; then
 * Usage, worktree cleanup and archived bots; then the music. A status that
 * wants a person to look marks the button too.
 */
export function TaskPanelMoreMenu(props: {
  readonly epicId: string;
  readonly tabId: string;
  /** The body a chosen view shows in, which takes the focus the menu gives back. */
  readonly moreRegion: RefObject<HTMLElement | null>;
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
          moreRegion={props.moreRegion}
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
  readonly moreRegion: RefObject<HTMLElement | null>;
  readonly snapshotLoaded: boolean;
  readonly status: EpicConnectionStatus;
}): ReactNode {
  const { epicId, tabId, snapshotLoaded, status } = props;
  const inDrawer = useTaskPanelDrawerClose() !== null;
  const frontItems = useTaskPanelDrawerFrontItems();
  const showView = useTaskPanelStore((state) => state.showView);
  const placement = useColumnOverlayPlacement("top");
  const archivedBots = useArchivedBotsOffer(epicId);
  const chose = useRef(false);
  const [dialog, setDialog] = useState<TaskPanelDialog | null>(null);
  const alerting =
    status.severity === "warning" || status.severity === "danger";
  const closeDialog = (open: boolean): void => {
    if (!open) setDialog(null);
  };
  return (
    <>
      <DropdownMenu
        onOpenChange={(open) => {
          if (open) chose.current = false;
        }}
      >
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
          onCloseAutoFocus={(event) => {
            // A chosen body takes the focus, so the next Tab reads it rather
            // than crossing the icon row, whose tabs show what they focus.
            if (!chose.current) return;
            chose.current = false;
            const region = props.moreRegion.current;
            if (region === null) return;
            event.preventDefault();
            region.focus();
          }}
        >
          <EpicConnectionStatusLine status={status} />
          <EpicWriteCommandsMenuItem
            onSelect={() => setDialog("write-commands")}
          />
          {snapshotLoaded ? <EpicDurabilityRemediesMenuItem /> : null}
          <DropdownMenuSeparator />
          {frontItems}
          {MORE_VIEW_ORDER.map((view) => {
            const { label, icon: Icon } = MORE_VIEWS[view];
            return (
              <DropdownMenuItem
                key={view}
                onSelect={() => {
                  chose.current = true;
                  showView(tabId, view);
                }}
              >
                <Icon />
                {label}
              </DropdownMenuItem>
            );
          })}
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
        if (inDrawer) useTaskPanelStore.getState().showView(tabId, "bots");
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

function ScrollContent(props: {
  readonly value: TaskPanelView;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <TabsContent
      value={props.value}
      className="min-h-0 overflow-y-auto px-2 pt-1.5 pb-2"
    >
      {props.children}
    </TabsContent>
  );
}

function SectionContent(props: {
  readonly value: TaskPanelView;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <TabsContent value={props.value} className="flex min-h-0 flex-col">
      {props.children}
    </TabsContent>
  );
}

function TaskPanelFooter(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly view: TaskPanelView;
}): ReactNode {
  const text = useTaskPanelFooterText(props.epicId, props.tabId, props.view);
  if (props.view === "changes") {
    return <TaskChangesFooter epicId={props.epicId} />;
  }
  if (text === null) return null;
  return <PanelFooter>{text}</PanelFooter>;
}

/**
 * The row's tabs show what they are focused on, so its focus is always on the
 * shown tab. A view chosen from outside the row (a reveal, a menu, the
 * palette) brings the row's focus along when the row holds it, to the shown
 * tab or the More body; otherwise the focus ring would mark one tab while
 * something else is shown.
 */
function useFocusFollowsView(
  refs: {
    readonly tabList: RefObject<HTMLDivElement | null>;
    readonly moreRegion: RefObject<HTMLElement | null>;
  },
  view: TaskPanelView,
): void {
  const { tabList, moreRegion } = refs;
  useEffect(() => {
    const list = tabList.current;
    if (list === null || !list.contains(document.activeElement)) return;
    const shown =
      list.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ??
      moreRegion.current;
    shown?.focus();
  }, [moreRegion, tabList, view]);
}

/**
 * In the phone's drawer the row scrolls sideways and opens at its start, and
 * only its tab names a view. A view chosen from outside the row (the panel
 * opened on it, a reveal, the menu) could sit past the row's edge, named
 * nowhere on screen, so the shown tab is brought into the row's view as the
 * header's tab strip brings its active tab. The focus stays where it is.
 *
 * The row or its tabs can change width after the first layout (the web font
 * arriving widens every label), which would leave a tab brought to the row's
 * end partly cut off again, so the shown tab is brought back whenever one of
 * them is resized.
 */
function useShownTabInView(
  tabList: RefObject<HTMLDivElement | null>,
  view: TaskPanelView,
  inDrawer: boolean,
): void {
  useLayoutEffect(() => {
    const list = tabList.current;
    if (!inDrawer || list === null) return;
    const reveal = () => {
      list
        .querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    for (const tab of list.querySelectorAll('[role="tab"]')) {
      observer.observe(tab);
    }
    return () => {
      observer.disconnect();
    };
  }, [inDrawer, tabList, view]);
}

/**
 * Shows the view a hover card asked for before this task's tab existed, with
 * the Threads filter it needs, and opens the panel for it.
 */
function useApplyPendingView(epicId: string, tabId: string): void {
  const pending = useTaskPanelStore((state) =>
    Object.hasOwn(state.pendingViewByEpicId, epicId)
      ? state.pendingViewByEpicId[epicId]
      : null,
  );
  useEffect(() => {
    if (pending === null) return;
    const request = useTaskPanelStore.getState().takePendingView(epicId);
    if (request === null) return;
    if (request.threadFilter !== null) {
      useTaskPanelStore.getState().setThreadFilter(tabId, request.threadFilter);
    }
    useTaskPanelStore.getState().showView(tabId, request.view);
    useLeftPanelStore.getState().setMainCollapsed(tabId, false);
  }, [epicId, pending, tabId]);
}
