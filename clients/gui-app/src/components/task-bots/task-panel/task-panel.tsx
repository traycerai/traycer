import { TaskAvatarSheetMenu } from "@/components/task-bots/task-avatar-sheet-menu";
import { useHostBinding } from "@/lib/host/runtime";
import { isEditableRole } from "@/lib/epic-permissions";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { NotificationWatch } from "@/components/notifications/notification-watch-menu";
import { CopyTaskLinkMenuItem } from "@/components/epics/copy-task-link-menu-item";
import { TaskChatsMenuItem } from "@/components/chat-role-change/task-chats-window";
import { OpenTaskMoveSubmenu } from "@/components/organization/task-organization-menu";
import {
  createContext,
  use,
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
  EpicSweepAction,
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

import {
  shownCategory,
  switcherCategories,
} from "@/components/epic-canvas/mobile/switcher-categories";
import { SwitcherBrowsersList } from "@/components/epic-canvas/mobile/switcher-browsers-list";
import { SwitcherCategoryTabs } from "@/components/epic-canvas/mobile/switcher-category-tabs";
import { SwitcherCommentsList } from "@/components/epic-canvas/mobile/switcher-comments-list";
import { SwitcherLastTileRow } from "@/components/epic-canvas/mobile/switcher-last-tile-row";
import { isLeftPanelAvailable } from "@/components/epic-canvas/sidebar/left-panel-registry";
import {
  isAnyAssistantTaskId,
  useIsAssistantTask,
} from "@/hooks/epic/use-is-assistant-task";
import type { TaskActionSurface } from "@/components/epic-canvas/panels/task-action-control";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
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
  useEpicPermissionRole,
  useRegisteredEpicLocalHome,
  useEpicShown,
  useEpicSnapshotLoaded,
  useEpicWriteCommands,
  useRegisteredEpicTitle,
} from "@/lib/epic-selectors";
import { isRailPanelId, type RailPanelId } from "@/lib/left-panel-ids";
import {
  useLayoutRail,
  usePanelVisibilityOverrides,
} from "@/lib/layout/rail-view";
import type {
  EdgeSide,
  TaskTitleActionId,
} from "@/lib/layout/layout-arrangement";
import { useArrangementValue } from "@/lib/layout-overrides";
import { LinkTargetProvider } from "@/lib/links/link-target-provider";
import { HIDDEN_WHILE_TYPING_CLASS } from "@/components/epic-canvas/mobile/hidden-while-typing";
import { cn } from "@/lib/utils";

import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { openTaskChatsWindow } from "@/stores/task-bots/task-chats-window-store";
import type { TaskBotSummary } from "./task-bots-model";
import { TaskPanelBotsTab, WaitingBots } from "./task-panel-bots-tab";
import {
  TaskPanelScrollerContext,
  TaskRailBotsContext,
} from "./task-rail-context";
import {
  useTaskPanelDrawerClose,
  useTaskPanelDrawerCloseThen,
  useTaskPanelDrawerFrontItems,
} from "./task-panel-drawer-context";
import { TaskPanelSection } from "./task-panel-sections";

import { TaskPanelArtifactsTreeTab } from "./task-panel-tree-tabs";
import { TaskBotsScope } from "./task-rail-scope";

/**
 * The "In this task" panel: the task's bots, what they made, and what runs in
 * it, under the notification indicators of the task's chats, which its bots'
 * states read.
 */
export function TaskPanel(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  return (
    <TaskBotsScope {...props}>
      <TaskPanelBody {...props} />
    </TaskBotsScope>
  );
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
  const inventory = use(TaskRailBotsContext);
  const close = useTaskPanelDrawerClose() ?? keepOpen;
  const setActivePanelId = useLeftPanelStore((state) => state.setActivePanelId);
  const rail = useLayoutRail();
  const visibilityOverrides = usePanelVisibilityOverrides();
  const assistantTask = useIsAssistantTask(epicId);
  const categories = useMemo(
    () =>
      switcherCategories(rail, visibilityOverrides, (panelId) =>
        isLeftPanelAvailable(panelId, assistantTask),
      ),
    [assistantTask, rail, visibilityOverrides],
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
  return (
    <TaskPanelFrame
      epicId={epicId}
      tabId={tabId}
      sessionReady={handle !== null}
      menu={
        handle === null ? (
          <OpeningTaskMore />
        ) : (
          <TaskPanelMoreMenu epicId={epicId} tabId={tabId} titleRow={false} />
        )
      }
    >
      {/* Pull request rows and comment bodies carry links that need an
          in-app destination outside any tile. */}
      <LinkTargetProvider epicId={epicId} viewTabId={tabId}>
        <Tabs
          value={panelId ?? ""}
          onValueChange={select}
          className="min-h-0 flex-1 gap-0"
        >
          <div className={HIDDEN_WHILE_TYPING_CLASS}>
            <SwitcherLastTileRow
              epicId={epicId}
              tabId={tabId}
              onClose={close}
            />
          </div>
          <div
            ref={tabRow}
            className={cn(
              "shrink-0 border-b border-border/60",
              HIDDEN_WHILE_TYPING_CLASS,
            )}
          >
            <SwitcherCategoryTabs
              categories={categories}
              activeCategory={panelId}
              onSelect={select}
              trailing={null}
            />
          </div>
          {[...categories.bar, ...categories.more].map((definition) => (
            <TaskPanelPanelContent key={definition.id} panelId={definition.id}>
              {inventory === null ? (
                <OpeningPanelBody
                  epicId={epicId}
                  tabId={tabId}
                  panelId={definition.id}
                />
              ) : (
                <TaskPanelPanelBody
                  epicId={epicId}
                  tabId={tabId}
                  panelId={definition.id}
                  sessionHostId={inventory.sessionHostId}
                  bots={inventory.bots}
                  frontBotId={inventory.frontBotId}
                />
              )}
            </TaskPanelPanelContent>
          ))}
        </Tabs>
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
  return <TaskPanelBody {...props} />;
}

function OpeningPanelBody(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly panelId: RailPanelId;
}) {
  if (props.panelId === "bots") return <WaitingBots {...props} />;
  if (props.panelId === "artifacts")
    return <TaskPanelArtifactsTreeTab {...props} loading />;
  return (
    <div aria-busy="true" className="flex flex-col gap-3 px-3 py-2">
      <Skeleton className="h-3 w-2/3 rounded" />
      <Skeleton className="h-3 w-full rounded" />
      <Skeleton className="h-3 w-5/6 rounded" />
    </div>
  );
}

export function OpeningTaskMore() {
  const inDrawer = useTaskPanelDrawerClose() !== null;
  return (
    <Button
      type="button"
      disabled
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
        HIDDEN_WHILE_TYPING_CLASS,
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

/** A dialog the More menu or a button beside the title opens, which outlives the menu closing. */
type TaskPanelDialog = "dashboard" | "usage" | "sweep" | "write-commands";

const TaskPanelDialogContext = createContext<
  ((dialog: TaskPanelDialog) => void) | null
>(null);

/**
 * Shares one set of task dialogs between the collapsed strip's top "…" menu
 * and its bottom pinned action buttons, keeping `ColumnRail` between them in
 * DOM order without mounting duplicate dialog instances.
 */
export function TaskPanelDialogScope(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly active: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { epicId, tabId, active, children } = props;
  const [dialog, setDialog] = useState<TaskPanelDialog | null>(null);
  if (!active && dialog !== null) {
    setDialog(null);
  }
  return (
    <TaskPanelDialogContext value={active ? setDialog : null}>
      {children}
      {active ? (
        <TaskPanelDialogsHost
          epicId={epicId}
          tabId={tabId}
          dialog={dialog}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </TaskPanelDialogContext>
  );
}

/**
 * The pinned task actions drawn at the bottom of the collapsed sidebar strip.
 * Reads the shared dialog opener from {@link TaskPanelDialogScope}.
 */
export function TaskCollapsedActionButtons(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const chosen = useArrangementValue("taskTitleActions");
  const shown = useEpicShown();
  const openDialog = use(TaskPanelDialogContext);
  if (!shown || chosen.length === 0 || openDialog === null) return null;
  return (
    <div
      data-testid="epic-sidebar-collapsed-actions"
      className="flex w-full shrink-0 flex-col items-center gap-1 pb-2 empty:hidden"
    >
      {chosen.map((id) => (
        <PinnableTaskAction
          key={id}
          id={id}
          surface="collapsed"
          epicId={props.epicId}
          tabId={props.tabId}
          openDialog={openDialog}
        />
      ))}
    </div>
  );
}

function TaskPanelDialogsHost(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly dialog: TaskPanelDialog | null;
  readonly onClose: () => void;
}): ReactNode {
  const shown = useEpicShown();
  return (
    <TaskPanelDialogs
      epicId={props.epicId}
      tabId={props.tabId}
      shown={shown}
      dialog={props.dialog}
      onClose={props.onClose}
    />
  );
}

function TaskPanelDialogs(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly shown: boolean;
  readonly dialog: TaskPanelDialog | null;
  readonly onClose: () => void;
}): ReactNode {
  const { epicId, tabId, shown, dialog, onClose } = props;
  const closeDialog = (open: boolean): void => {
    if (!open) onClose();
  };
  return (
    <>
      {shown ? (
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
            viewTabId={tabId}
            open={dialog === "usage"}
            onOpenChange={closeDialog}
          />
          <EpicSweepMenuFlow
            epicId={epicId}
            tabId={tabId}
            open={dialog === "sweep"}
            onClose={onClose}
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
 * The task's menu, in the phone's drawer, at the top of the desktop column
 * and at the head of its collapsed strip: the task's own upkeep, in the panel
 * menu board's order: how its changes are syncing, first and read rather than
 * pressed, with outstanding changes and the paused export under it while
 * either applies; then, in the phone's drawer, the Detailed view of the chat
 * behind it; then Dashboard, or Usage on a computer without one,
 * the task’s chats, where the task can move, its avatar sheet and worktree
 * cleanup, then the music. A status that needs attention marks the button.
 *
 * In the column's title row (`titleRow`) the actions the person chose also
 * stand as buttons before the "…", each chosen by a pin on its row. On the
 * collapsed strip (`TaskPanelDialogScope`), those same buttons sit at the
 * bottom of the strip and the menu keeps its pins. The drawer has no place for
 * buttons, so no pins either.
 */
export function TaskPanelMoreMenu(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly titleRow: boolean;
}): ReactNode {
  // Usage and cleanup read host data the snapshot makes valid, and before it
  // loads the durability legs are unset: "Storage status unknown" for the
  // second a task takes to open would be a warning about nothing.
  const snapshotLoaded = useEpicSnapshotLoaded();
  const shown = useEpicShown();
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
          titleRow={props.titleRow}
          shown={shown}
          status={status}
        />
      )}
    </EpicConnectionStatusReader>
  );
}

function OpenTaskAvatarSheetMenu({
  epicId,
}: {
  readonly epicId: string;
}): ReactNode {
  const role = useEpicPermissionRole();
  const localHome = useRegisteredEpicLocalHome(epicId);
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const binding = useHostBinding();
  if (binding === null || isAnyAssistantTaskId(epicId)) return null;
  return (
    <TaskAvatarSheetMenu
      taskId={epicId}
      canEdit={isEditableRole(role) && (localHome || cloudAuthorized)}
      dropdown
    />
  );
}

function TaskMuteIndicator({ epicId }: { readonly epicId: string }) {
  return useEpicShown() ? (
    <NotificationWatch
      surface="indicator"
      epicId={epicId}
      chatId={null}
      hostId={null}
    />
  ) : null;
}

/** One of the actions a person can pin beside the task's title. */
function PinnableTaskAction(props: {
  readonly id: TaskTitleActionId;
  readonly surface: TaskActionSurface;
  readonly epicId: string;
  readonly tabId: string;
  readonly openDialog: (dialog: TaskPanelDialog) => void;
}): ReactNode {
  const { id, surface, epicId, tabId, openDialog } = props;
  switch (id) {
    case "dashboard":
      return (
        <TaskDashboardAction
          surface={surface}
          onSelect={() => {
            openDialog("dashboard");
          }}
        />
      );
    case "cleanUpWorktrees":
      return (
        <EpicSweepAction
          surface={surface}
          epicId={epicId}
          tabId={tabId}
          onSelect={() => {
            openDialog("sweep");
          }}
        />
      );
  }
}

/**
 * How many of the title's buttons fit, by the title row's width. They go one by
 * one from the "…" outward, so the title keeps about eight letters. A team's
 * badge takes the title's room, so a row with one needs more. Counted by
 * place, as an action the task cannot offer draws no button.
 *
 * 13.875rem holds the row's fixed parts, the title's letters and one button;
 * each further button adds 1.875rem, and a badge 6.5rem.
 */
const TITLE_BUTTONS_FIT =
  "@max-[13.875rem]/task-title:*:nth-[n+1]:hidden @max-[15.75rem]/task-title:*:nth-[n+2]:hidden @max-[17.625rem]/task-title:*:nth-[n+3]:hidden group-has-data-[slot=badge]/task-title:@max-[20.375rem]/task-title:*:nth-[n+1]:hidden group-has-data-[slot=badge]/task-title:@max-[22.25rem]/task-title:*:nth-[n+2]:hidden group-has-data-[slot=badge]/task-title:@max-[24.125rem]/task-title:*:nth-[n+3]:hidden";

function TaskTitleButtons(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly openDialog: (dialog: TaskPanelDialog) => void;
}): ReactNode {
  const chosen = useArrangementValue("taskTitleActions");
  if (chosen.length === 0) return null;
  return (
    <div
      className={cn(
        "flex shrink-0 items-center gap-0.5 empty:hidden",
        TITLE_BUTTONS_FIT,
      )}
    >
      {chosen.map((id) => (
        <PinnableTaskAction
          key={id}
          id={id}
          surface="title"
          epicId={props.epicId}
          tabId={props.tabId}
          openDialog={props.openDialog}
        />
      ))}
    </div>
  );
}

/**
 * Beside the column from its collapsed strip; under the "…" in the drawer, and
 * in the title row, which stays in view while the person pins.
 */
function useMoreMenuPlacement(titleRow: boolean): {
  readonly side: EdgeSide | "bottom";
  readonly align: "start" | "end";
} {
  const besideColumn = useColumnOverlayPlacement("top");
  return titleRow || besideColumn === null
    ? { side: "bottom", align: "end" }
    : besideColumn;
}

function TaskPanelMoreMenuBody(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly titleRow: boolean;
  readonly shown: boolean;
  readonly status: EpicConnectionStatus;
}): ReactNode {
  const { epicId, tabId, titleRow, shown, status } = props;
  const inDrawer = useTaskPanelDrawerClose() !== null;
  const closeDrawerThen = useTaskPanelDrawerCloseThen();
  const title = useRegisteredEpicTitle(epicId);
  const frontItems = useTaskPanelDrawerFrontItems();
  const placement = useMoreMenuPlacement(titleRow);
  const sharedOpenDialog = use(TaskPanelDialogContext);
  const [localDialog, setLocalDialog] = useState<TaskPanelDialog | null>(null);
  const openDialog = sharedOpenDialog ?? setLocalDialog;
  // A row that opens a dialog waits for the menu to finish closing, then
  // focuses the "…" before the dialog opens, so the dialog records the "…"
  // and hands the focus back there when it closes, not to the row, which is
  // gone by then.
  const chosenDialog = useRef<TaskPanelDialog | "chats" | (() => void) | null>(
    null,
  );
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const mark = useMenuMark(status, inDrawer);
  const canPin = titleRow || sharedOpenDialog !== null;
  const pinnableRow = (id: TaskTitleActionId): ReactNode => (
    <PinnableTaskAction
      id={id}
      surface={canPin ? "pinnable-menu" : "menu"}
      epicId={epicId}
      tabId={tabId}
      openDialog={(next) => {
        chosenDialog.current = next;
      }}
    />
  );
  return (
    <>
      {titleRow && shown ? (
        <TaskTitleButtons
          epicId={epicId}
          tabId={tabId}
          openDialog={openDialog}
        />
      ) : null}
      <DropdownMenu
        onOpenChange={(open) => {
          if (open) chosenDialog.current = null;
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
          side={placement.side}
          align={placement.align}
          sideOffset={8}
          className="w-max max-w-64"
          onCloseAutoFocus={(event) => {
            const chosen = chosenDialog.current;
            if (chosen === null) return;
            chosenDialog.current = null;
            event.preventDefault();
            triggerRef.current?.focus();
            if (typeof chosen === "function") chosen();
            else if (chosen === "chats") openTaskChatsWindow(tabId);
            else openDialog(chosen);
          }}
        >
          <EpicConnectionStatusLine status={status} />
          <EpicWriteCommandsMenuItem
            onSelect={() => {
              chosenDialog.current = "write-commands";
            }}
          />
          {shown ? <EpicDurabilityRemediesMenuItem /> : null}
          {/* The chat in front's item heads its own group, and draws its
              separator only when it shows. */}
          {frontItems}
          {/* The music's group, while the Usage group, which carries the
              separator, is not drawn yet. */}
          {shown ? null : <DropdownMenuSeparator />}
          {shown ? (
            <>
              <DropdownMenuSeparator />
              <CopyTaskLinkMenuItem epicId={epicId} menu="dropdown" />
              <NotificationWatch
                surface="dropdown"
                epicId={epicId}
                chatId={null}
                hostId={null}
              />
              {pinnableRow("dashboard")}
              <EpicUsageMenuItem
                onSelect={() => {
                  chosenDialog.current = "usage";
                }}
              />
              <TaskChatsMenuItem
                epicId={epicId}
                onSelect={() => {
                  chosenDialog.current = "chats";
                }}
              />
              <OpenTaskMoveSubmenu
                epicId={epicId}
                title={title}
                dropdown
                inBackground={false}
                launch={(open) => {
                  // The phone's drawer lies over the task's move progress.
                  chosenDialog.current =
                    closeDrawerThen === null
                      ? open
                      : () => closeDrawerThen(open);
                }}
              />
              <OpenTaskAvatarSheetMenu epicId={epicId} />
              {pinnableRow("cleanUpWorktrees")}
            </>
          ) : null}
          <SoundtrackMenuItems />
        </DropdownMenuContent>
      </DropdownMenu>
      <span className="sr-only" role="status" aria-live="polite">
        {status.announcement}
      </span>
      {sharedOpenDialog === null ? (
        <TaskPanelDialogs
          epicId={epicId}
          tabId={tabId}
          shown={shown}
          dialog={localDialog}
          onClose={() => setLocalDialog(null)}
        />
      ) : null}
    </>
  );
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
