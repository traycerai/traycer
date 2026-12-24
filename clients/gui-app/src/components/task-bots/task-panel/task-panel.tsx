import { NotificationWatch } from "@/components/notifications/notification-watch-menu";
import { CommGraphOpenMenuItem } from "@/components/epic-canvas/comm-graph/comm-graph-open-button";
import {
  useCallback,
  useEffect,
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
  type EpicConnectionSeverity,
  type EpicConnectionStatus,
} from "@/components/epic-canvas/panels/epic-connection-pill";
import { useEpicDurabilityPlane } from "@/components/epic-canvas/panels/epic-durability-plane";
import { EpicDurabilityRemediesMenuItem } from "@/components/epic-canvas/panels/epic-durability-remedies";
import {
  EpicSweepMenuFlow,
  EpicSweepMenuItem,
} from "@/components/epic-canvas/panels/epic-sweep-action";
import {
  TaskDashboardAction,
  TaskDashboardMenuDialog,
  EpicUsageMenuDialog,
  EpicUsageMenuItem,
} from "@/components/epic-canvas/panels/epic-usage-entry-point";
import { EpicWriteCommandsDialog } from "@/components/epic-canvas/panels/epic-write-commands-dialog";
import { EpicWriteCommandsMenuItem } from "@/components/epic-canvas/panels/epic-write-commands-entry-point";
import { pendingChangesLabel } from "@/components/epic-canvas/panels/pending-changes-label";
import { NoGitWorktreesActionContext } from "@/components/epic-canvas/git-diff/empty-states/no-git-worktrees-action";
import {
  shownCategory,
  switcherCategories,
} from "@/components/epic-canvas/mobile/switcher-categories";
import { SwitcherBrowsersList } from "@/components/epic-canvas/mobile/switcher-browsers-list";
import { SwitcherCategoryTabs } from "@/components/epic-canvas/mobile/switcher-category-tabs";
import { SwitcherCommentsList } from "@/components/epic-canvas/mobile/switcher-comments-list";
import { SwitcherLastTileRow } from "@/components/epic-canvas/mobile/switcher-last-tile-row";
import { ArtifactReadLifecycleBridge } from "@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { SoundtrackMenuItems } from "@/components/soundtrack/soundtrack-playback-controls";
import {
  useEpicSnapshotLoaded,
  useEpicWriteCommands,
} from "@/lib/epic-selectors";
import { isRailPanelId, type RailPanelId } from "@/lib/left-panel-ids";
import {
  useLayoutRail,
  usePanelVisibilityOverrides,
} from "@/lib/layout/rail-view";
import { LinkTargetProvider } from "@/lib/links/link-target-provider";
import { cn } from "@/lib/utils";
import { useNewTaskHandoff } from "@/stores/epics/use-new-task-handoff";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import type { TaskBotSummary } from "./task-bots-model";
import { TaskPanelBotsTab } from "./task-panel-bots-tab";
import { TaskPanelScrollerContext } from "./task-rail-context";
import {
  useTaskPanelDrawerClose,
  useTaskPanelDrawerFrontItems,
} from "./task-panel-drawer-context";
import { TaskPanelSection } from "./task-panel-sections";
import { useAddFolderAction } from "./use-add-folder-action";
import { TaskPanelArtifactsTreeTab } from "./task-panel-tree-tabs";
import {
  TeammateTaskBotsContext,
  TeammateThreadsOfOwnBotsContext,
  useTeammateTaskBots,
  useTeammateThreadsOfOwnBots,
} from "./use-teammate-task-bots";
import { TaskAttentionScope } from "./task-attention-scope";
import { TaskBotsSearchDraftScope } from "./task-bots-search-draft-scope";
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
    <TaskBotsSearchDraftScope>
      <TaskChatIndicatorScope epicId={props.epicId} chats={chats}>
        <TaskPanelCanvasScreenProvider>
          <TaskAttentionScope epicId={props.epicId} tabId={props.tabId}>
            <TaskPanelBody epicId={props.epicId} tabId={props.tabId} />
          </TaskAttentionScope>
        </TaskPanelCanvasScreenProvider>
      </TaskChatIndicatorScope>
    </TaskBotsSearchDraftScope>
  );
}

/** The drawer lists every rail panel, Bots included. */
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
  const handle = useMaybeOpenEpicHandle();
  const handoff = useNewTaskHandoff(epicId);
  const sessionHostId =
    handle?.hostId ?? handoff?.hostId ?? UNKNOWN_HOST_PLACEHOLDER;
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
  const bots = useOpenTaskBots(epicId);
  const teammateBots = useTeammateTaskBots(epicId);
  const threadsOfOwnBots = useTeammateThreadsOfOwnBots(epicId);
  const frontBotId = useFrontBotChatId(tabId);
  const addFolder = useAddFolderAction({
    epicId,
    sessionHostId,
    bots,
    frontBotId,
  });
  return (
    <TaskPanelFrame
      epicId={epicId}
      tabId={tabId}
      sessionReady={handle !== null}
      menu={
        handle === null ? (
          <OpeningTaskMore />
        ) : (
          <TaskPanelMoreMenu
            epicId={epicId}
            tabId={tabId}
            renderTaskItems={null}
          />
        )
      }
    >
      {handle !== null && (
        <ArtifactReadLifecycleBridge epicId={epicId} tabId={tabId} />
      )}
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
                  <TeammateThreadsOfOwnBotsContext value={threadsOfOwnBots}>
                    <TaskPanelPanelBody
                      epicId={epicId}
                      tabId={tabId}
                      panelId={definition.id}
                      sessionHostId={sessionHostId}
                      bots={bots}
                      frontBotId={frontBotId}
                    />
                  </TeammateThreadsOfOwnBotsContext>
                </TeammateTaskBotsContext>
              </TaskPanelPanelContent>
            ))}
          </Tabs>
        </NoGitWorktreesActionContext>
      </LinkTargetProvider>
    </TaskPanelFrame>
  );
}

/** The bots-era list, which scrolls as a whole under the row. */
function scrollsAsList(panelId: RailPanelId): boolean {
  return panelId === "bots";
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
 * One rail panel's body: the bots-era list for Bots, the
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

export function OpeningTaskMore() {
  const inDrawer = useTaskPanelDrawerClose() !== null;
  return (
    <Button
      type="button"
      disabled
      retainEnabledAppearance
      variant="muted"
      size="icon-sm"
      aria-label="More"
      data-testid="task-panel-more"
      className={inDrawer ? DRAWER_HEAD_BUTTON_CLASS : undefined}
    >
      <MoreHorizontal />
    </Button>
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
      className="flex h-full min-h-0 w-full flex-col"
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
type TaskPanelDialog = "dashboard" | "usage" | "sweep" | "write-commands";

/**
 * The desktop column's rows on the task itself, over its upkeep. `afterClose`
 * runs once the menu has closed, for a row that moves the focus: the closing
 * menu would take it back.
 */
export type TaskPanelTaskItems = (
  afterClose: (action: () => void) => void,
) => ReactNode;

/**
 * The task's menu, in the phone's drawer, at the top of the desktop column
 * and at the head of its collapsed strip: the task's own upkeep, in the panel
 * menu board's order: how its changes are syncing, first and read rather than
 * pressed, with outstanding changes and the paused export under it while
 * either applies; then, in the phone's drawer, the Detailed view of the chat
 * behind it; on the desktop, Rename, Share and Pin; then Dashboard, Usage, the office and worktree cleanup; then the music. A
 * status that wants a person to look marks the button
 * ({@link useMenuMark}).
 */
export function TaskPanelMoreMenu(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly renderTaskItems: TaskPanelTaskItems | null;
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
          renderTaskItems={props.renderTaskItems}
          snapshotLoaded={snapshotLoaded}
          status={status}
        />
      )}
    </EpicConnectionStatusReader>
  );
}

function TaskMuteIndicator({ epicId }: { readonly epicId: string }) {
  return useEpicSnapshotLoaded() ? (
    <NotificationWatch
      surface="indicator"
      epicId={epicId}
      chatId={null}
      hostId={null}
    />
  ) : null;
}

function TaskPanelMoreMenuBody(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly renderTaskItems: TaskPanelTaskItems | null;
  readonly snapshotLoaded: boolean;
  readonly status: EpicConnectionStatus;
}): ReactNode {
  const { epicId, tabId, snapshotLoaded, status } = props;
  const inDrawer = useTaskPanelDrawerClose() !== null;
  const frontItems = useTaskPanelDrawerFrontItems();
  const [dialog, setDialog] = useState<TaskPanelDialog | null>(null);
  // A row that opens a dialog waits for the menu to finish closing, then
  // focuses the "…" before the dialog opens, so the dialog records the "…"
  // and hands the focus back there when it closes, not to the row, which is
  // gone by then.
  const chosenDialog = useRef<TaskPanelDialog | null>(null);
  const chosenAction = useRef<(() => void) | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const mark = useMenuMark(status, inDrawer);
  const closeDialog = (open: boolean): void => {
    if (!open) setDialog(null);
  };
  const sweepItem = (
    <EpicSweepMenuItem
      epicId={epicId}
      tabId={tabId}
      onSelect={() => {
        chosenDialog.current = "sweep";
      }}
    />
  );
  return (
    <>
      <DropdownMenu
        onOpenChange={(open) => {
          if (!open) return;
          chosenDialog.current = null;
          chosenAction.current = null;
        }}
      >
        <TaskMuteIndicator epicId={epicId} />
        <TooltipWrapper
          label={mark?.text ?? "More"}
          side="bottom"
          sideOffset={undefined}
          align={undefined}
        >
          <DropdownMenuTrigger asChild>
            <Button
              ref={triggerRef}
              type="button"
              variant="muted"
              size="icon-sm"
              aria-label={
                mark === null || inDrawer ? "More" : `More: ${mark.text}`
              }
              data-testid="task-panel-more"
              className={cn("relative", inDrawer && DRAWER_HEAD_BUTTON_CLASS)}
            >
              <MoreHorizontal />
              {mark === null ? null : (
                <EpicConnectionStatusDot
                  severity={mark.severity}
                  className="absolute top-1 right-1"
                  testId="task-panel-more-status"
                />
              )}
            </Button>
          </DropdownMenuTrigger>
        </TooltipWrapper>
        <DropdownMenuContent
          align="end"
          className="w-max max-w-64"
          onCloseAutoFocus={(event) => {
            const action = chosenAction.current;
            if (action !== null) {
              chosenAction.current = null;
              event.preventDefault();
              action();
              return;
            }
            const chosen = chosenDialog.current;
            if (chosen === null) return;
            chosenDialog.current = null;
            event.preventDefault();
            triggerRef.current?.focus();
            setDialog(chosen);
          }}
        >
          <EpicConnectionStatusLine status={status} />
          <EpicWriteCommandsMenuItem
            onSelect={() => {
              chosenDialog.current = "write-commands";
            }}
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
              {props.renderTaskItems === null ? null : (
                <>
                  <TaskItems
                    render={props.renderTaskItems}
                    afterClose={(action) => {
                      chosenAction.current = action;
                    }}
                  />
                  <DropdownMenuSeparator />
                </>
              )}
              <NotificationWatch
                surface="dropdown"
                epicId={epicId}
                chatId={null}
                hostId={null}
              />
              <TaskDashboardAction
                surface="menu"
                onSelect={() => {
                  chosenDialog.current = "dashboard";
                }}
              />
              <EpicUsageMenuItem
                onSelect={() => {
                  chosenDialog.current = "usage";
                }}
              />
              <CommGraphOpenMenuItem epicId={epicId} disabled={false} />
              {props.renderTaskItems === null ? sweepItem : null}
            </>
          ) : null}
          <SoundtrackMenuItems />
          {/* Below every row the menu had before the task's own rows joined
              it: none of them is pressed in its old place and opens this. */}
          {snapshotLoaded && props.renderTaskItems !== null ? (
            <>
              <DropdownMenuSeparator />
              {sweepItem}
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <span className="sr-only" role="status" aria-live="polite">
        {status.announcement}
      </span>
      {snapshotLoaded ? (
        <>
          {dialog === "dashboard" ? (
            <TaskDashboardMenuDialog
              viewTabId={tabId}
              epicId={epicId}
              open
              onOpenChange={closeDialog}
            />
          ) : null}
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

/** A component of its own: `afterClose` writes a ref, which a render may not. */
function TaskItems(props: {
  readonly render: TaskPanelTaskItems;
  readonly afterClose: (action: () => void) => void;
}): ReactNode {
  return props.render(props.afterClose);
}

/** The dot on the "…" and the words that say it, where the button shows one. */
interface MenuMark {
  readonly severity: EpicConnectionSeverity;
  readonly text: string;
}

/**
 * What marks the "…": the status's colour and words while it asks a person to
 * look. On the desktop also a quiet grey while the task holds records the
 * person can still act on that raise no warning: moves that failed across a
 * session replacement, and refused writes waiting to be dismissed; its words
 * are the menu's own row for them. Writes merely on their way mark nothing.
 */
function useMenuMark(
  status: EpicConnectionStatus,
  inDrawer: boolean,
): MenuMark | null {
  const changes = useEpicWriteCommands();
  if (status.severity === "warning" || status.severity === "danger") {
    return { severity: status.severity, text: status.text };
  }
  if (inDrawer || changes.every((change) => change.state === "pending")) {
    return null;
  }
  return { severity: "activity", text: pendingChangesLabel(changes.length) };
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
