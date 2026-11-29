import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import {
  BookOpen,
  Bot,
  FolderTree,
  MessageSquareText,
  MessagesSquare,
  Minimize2,
  MoreHorizontal,
  Share2,
  type LucideIcon,
} from "lucide-react";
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
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { FactoryMenuItem } from "@/components/task-bots/factory-offer-dialog";
import { LinkTargetProvider } from "@/lib/links/link-target-provider";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useChatArchiveVisibility,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import {
  TASK_PANEL_TABS,
  useTaskPanelStore,
  useTaskPanelView,
  useTaskThreadFilter,
  type TaskPanelTab,
  type TaskPanelView,
} from "@/stores/task-bots/task-panel-store";
import { TaskPanelArtifactsTab } from "./task-panel-artifacts-tab";
import { TaskPanelBotsTab } from "./task-panel-bots-tab";
import {
  TaskPanelChangesTab,
  TaskPanelOpenTab,
  TaskPanelSection,
} from "./task-panel-sections";
import { TaskPanelSkillsTab } from "./task-panel-skills-tab";
import { TaskPanelThreadsTab } from "./task-panel-threads-tab";
import {
  useArchivedTaskBots,
  useFrontBotChatId,
  useOpenTaskBots,
} from "./use-task-bots";

const TAB_LABELS: Readonly<Record<TaskPanelTab, string>> = {
  bots: "Bots",
  artifacts: "Artifacts",
  skills: "Skills",
  threads: "Threads",
  changes: "Changes",
  open: "Open",
};

/** Each tab's icon; the three today's rail also has are drawn as the rail draws them. */
const TAB_ICONS: Readonly<Record<TaskPanelTab, LucideIcon>> = {
  bots: Bot,
  artifacts: getLeftPanelDefinition("artifacts").icon,
  skills: BookOpen,
  threads: MessagesSquare,
  changes: getLeftPanelDefinition("git-diff").icon,
  open: getLeftPanelDefinition("terminals").icon,
};

function isTaskPanelView(value: string): value is TaskPanelView {
  return (
    value === "files" ||
    value === "comments" ||
    value === "sharing" ||
    TASK_PANEL_TABS.some((tab) => tab === value)
  );
}

/** The "In this task" panel: the task's bots, what they made, and what runs in it. */
export function TaskPanel(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const { epicId, tabId } = props;
  const handle = useOpenEpicHandle();
  const view = useTaskPanelView(tabId);
  const showView = useTaskPanelStore((state) => state.showView);
  const tabList = useRef<HTMLDivElement>(null);
  useFocusFollowsView(tabList, view);
  const bots = useOpenTaskBots(epicId);
  const frontBotId = useFrontBotChatId(tabId);
  useApplyPendingView(epicId, tabId);
  return (
    <TaskPanelFrame epicId={epicId} tabId={tabId} sessionReady>
      <ArtifactReadLifecycleBridge epicId={epicId} tabId={tabId} />
      {/* Pull request rows and comment bodies carry links that need an
          in-app destination outside any tile. */}
      <LinkTargetProvider epicId={epicId} viewTabId={tabId}>
        <Tabs
          value={view}
          onValueChange={(value) => {
            if (isTaskPanelView(value)) showView(tabId, value);
          }}
          className="min-h-0 flex-1 gap-0"
        >
          <TabsList
            ref={tabList}
            variant="line"
            size="icon"
            aria-label="In this task"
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
                    aria-label={TAB_LABELS[tab]}
                    data-testid={`task-panel-tab-${tab}`}
                  >
                    <Icon />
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
          <ScrollContent value="bots">
            <TaskPanelBotsTab
              epicId={epicId}
              sessionHostId={handle.hostId}
              bots={bots}
              frontBotId={frontBotId}
            />
          </ScrollContent>
          <ScrollContent value="artifacts">
            <TaskPanelArtifactsTab
              epicId={epicId}
              sessionHostId={handle.hostId}
              bots={bots}
            />
          </ScrollContent>
          <ScrollContent value="skills">
            <TaskPanelSkillsTab
              epicId={epicId}
              sessionHostId={handle.hostId}
              bots={bots}
              frontBotId={frontBotId}
            />
          </ScrollContent>
          <ScrollContent value="threads">
            <TaskPanelThreadsTab epicId={epicId} tabId={tabId} bots={bots} />
          </ScrollContent>
          <SectionContent value="changes">
            <TaskPanelChangesTab epicId={epicId} tabId={tabId} />
          </SectionContent>
          <SectionContent value="open">
            <TaskPanelOpenTab epicId={epicId} tabId={tabId} />
          </SectionContent>
          <SectionContent value="files">
            <TaskPanelSection
              epicId={epicId}
              tabId={tabId}
              panelId="file-tree"
              fill
            />
          </SectionContent>
          <SectionContent value="comments">
            <TaskPanelSection
              epicId={epicId}
              tabId={tabId}
              panelId="comments"
              fill
            />
          </SectionContent>
          <SectionContent value="sharing">
            <TaskPanelSection
              epicId={epicId}
              tabId={tabId}
              panelId="sharing"
              fill
            />
          </SectionContent>
        </Tabs>
        <TaskPanelFooter tabId={tabId} view={view} />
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
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      className="flex h-full min-h-0 w-full flex-col"
      data-testid="task-panel"
      data-epic-id={props.epicId}
      data-session-ready={props.sessionReady ? "true" : "false"}
    >
      <TaskPanelHeader
        epicId={props.epicId}
        tabId={props.tabId}
        sessionReady={props.sessionReady}
      />
      {props.children}
    </div>
  );
}

function TaskPanelHeader(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionReady: boolean;
}): ReactNode {
  const { tabId } = props;
  return (
    <div className="flex min-h-11 shrink-0 items-center gap-1 ps-3.5 pe-2">
      <h2 className="min-w-0 flex-1 truncate text-ui-sm font-semibold text-foreground">
        In this task
      </h2>
      {props.sessionReady ? (
        <TaskPanelMoreMenu epicId={props.epicId} tabId={tabId} />
      ) : null}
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
          onClick={() => {
            useLeftPanelStore.getState().setMainCollapsed(tabId, true);
          }}
        >
          <Minimize2 />
        </Button>
      </TooltipWrapper>
    </div>
  );
}

function TaskPanelMoreMenu(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const showView = useTaskPanelStore((state) => state.showView);
  const placement = useColumnOverlayPlacement("top");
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
      >
        <DropdownMenuItem
          onSelect={() => {
            showView(props.tabId, "files");
          }}
        >
          <FolderTree />
          Files
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            showView(props.tabId, "comments");
          }}
        >
          <MessageSquareText />
          Comments
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            showView(props.tabId, "sharing");
          }}
        >
          <Share2 />
          Sharing
        </DropdownMenuItem>
        <ShowArchivedBotsItem epicId={props.epicId} tabId={props.tabId} />
        <FactoryMenuItem />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Lists the removed bots under the live ones in Bots, where each can be
 * restored. Offered while there is one to show, or while they show. The view
 * is the task's archive view, which its agent tree shares.
 */
function ShowArchivedBotsItem(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const { epicId, tabId } = props;
  const showing =
    useChatArchiveVisibility(epicId) !== CHAT_ARCHIVE_VISIBILITY.Unarchived;
  const archivedCount = useArchivedTaskBots().length;
  if (!showing && archivedCount === 0) return null;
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
        if (checked) useTaskPanelStore.getState().showView(tabId, "bots");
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
  readonly tabId: string;
  readonly view: TaskPanelView;
}): ReactNode {
  const threadFilter = useTaskThreadFilter(props.tabId);
  const text = footerText(props.view, threadFilter === "mine");
  if (text === null) return null;
  return (
    <p className="shrink-0 border-t border-border/60 px-3.5 py-2.5 text-ui-xs text-muted-foreground">
      {text}
    </p>
  );
}

function footerText(view: TaskPanelView, myThreads: boolean): string | null {
  switch (view) {
    case "artifacts":
      return "What the bots made in this task. Click one to open it beside the chat.";
    case "skills":
      return "What every bot in this task knows how to do. Click one to read or change it.";
    case "threads":
      return myThreads
        ? "Threads you follow."
        : "Every thread in this task, followed or not.";
    case "open":
      return "Terminals, browsers and simulators in this task.";
    case "bots":
    case "changes":
    case "files":
    case "comments":
    case "sharing":
      return null;
  }
}

/**
 * The row's tabs show what they are focused on, so its focus is always on the
 * shown tab. A view chosen from outside the row (a reveal, a menu, the
 * palette) brings the row's focus along when the row holds it; otherwise the
 * focus ring would mark one tab while another is shown.
 */
function useFocusFollowsView(
  tabList: RefObject<HTMLDivElement | null>,
  view: TaskPanelView,
): void {
  useEffect(() => {
    const list = tabList.current;
    if (list === null || !list.contains(document.activeElement)) return;
    list
      .querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
      ?.focus();
  }, [tabList, view]);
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
