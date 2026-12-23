import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  canEditHistoryItemTitle,
  historyRowTimeLabel,
  type HistoryItem,
} from "@/components/home/data/home-page.data";
import { HistoryTaskRow } from "@/components/epics/history-task-row";
import { useIsEpicDeleteInFlight } from "@/hooks/epic/use-epic-batch-delete-mutation";
import { historyItemDisplayTitle } from "@/components/epics/history-item-title";
import { EpicsListLoading } from "@/components/epics/epics-list-shared";
import { useHistoryOpenItem } from "@/components/epics/use-history-open-item";
import {
  useHistoryOpenInNewWindowFlow,
  type HistoryNewWindowFlow,
} from "@/components/epics/use-history-open-in-new-window";
import { HistoryOpenMenuItems } from "@/components/epics/history-row-open-menu-items";
import { openHistoryItemInBackground } from "@/components/epics/open-history-item-in-background";
import { UnsyncedEpicMoveDialog } from "@/components/layout/dialogs/unsynced-epic-move-dialog";
import { PARTIAL_ACTIVITY_NOTICE } from "@/components/notifications/notification-indicator-icon";
import { NotificationIndicatorsProvider } from "@/components/notifications/notification-indicators-provider";
import { HistoryTaskOrganizationMenu } from "@/components/organization/task-organization-menu";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { ShortcutHint } from "@/components/ui/shortcut-hint";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  useEpicSetPinned,
  usePendingSetPinnedEpicIds,
} from "@/hooks/epic/use-epic-set-pinned-mutation";
import {
  useCurrentTasks,
  type CurrentTasks,
} from "@/hooks/home/use-current-tasks";
import {
  withoutListedTasks,
  type CurrentTaskGroups,
} from "@/lib/home/current-tasks";
import { useNotificationIndicators } from "@/hooks/notifications/use-notification-indicators-query";
import { useOrganizationTasks } from "@/hooks/organization/organization-context";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useTaskWorktreeMetadataForClient } from "@/hooks/worktree/use-task-worktree-metadata-query";
import {
  LIST_CLOUD_TASKS_REQUEST,
  readHistoryPagePeerId,
} from "@/lib/cloud-epic-tasks-query/query";
import {
  historyActionScopeMatches,
  historyRowEvidence,
  historyRowPeerId,
} from "@/lib/history-composition/history-row-peer";
import { useHostClient } from "@/lib/host";
import { readServingTierHostId } from "@/lib/host/app-serving-decision";
import {
  servingPeerHostIdOf,
  useServingPeerHostId,
} from "@/lib/host/serving-decision";
import { onMiddleClick } from "@/lib/dom/on-middle-click";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { listNavigationKey } from "@/lib/keybindings/list-navigation-key";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { fitWholeRows } from "@/lib/dom/fit-whole-rows";
import { cn } from "@/lib/utils";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useShownChord } from "@/stores/settings/keybinding-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

const GROUP_PREVIEW_COUNT = 5;
const EMPTY_WORKTREES: readonly WorktreeHostEntryV12[] = [];
const ROW_SELECTOR = "[data-current-task-id]";
const MORE_CLASS_NAME =
  "mt-2 self-start rounded-sm bg-foreground/6 px-3 py-1.25 text-ui-xs text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground active:press-scrim focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2";

/**
 * Home's Current tasks. Beside the side task list it lists only the tasks that
 * list has no row for, such as one running with no tab open; when there are
 * none it draws the way to History alone.
 */
export function CurrentTasksSection(props: {
  /** Whether the side task list is on screen, expanded. */
  readonly besideTaskList: boolean;
  /** Told before paint, so the page lays itself out for what is drawn. */
  readonly onHasTasksChange: (hasTasks: boolean) => void;
}): ReactNode {
  const { besideTaskList, onHasTasksChange } = props;
  const tasks = useCurrentTasks();
  const groups = useMemo(
    () =>
      besideTaskList
        ? withoutListedTasks(tasks.groups, tasks.sideListEpicIds)
        : tasks.groups,
    [besideTaskList, tasks.groups, tasks.sideListEpicIds],
  );
  const hasTasks =
    groups.inProgress.length + groups.pinned.length + groups.open.length > 0;
  useLayoutEffect(() => {
    onHasTasksChange(hasTasks);
  }, [hasTasks, onHasTasksChange]);
  if (besideTaskList && !hasTasks)
    return (
      <TooltipProvider>
        <div className="mt-3 flex justify-end px-3.75">
          <ViewHistoryButton buttonRef={null} />
        </div>
      </TooltipProvider>
    );
  return <CurrentTasksList tasks={tasks} groups={groups} />;
}

function ViewHistoryButton({
  buttonRef,
}: {
  readonly buttonRef: RefObject<HTMLButtonElement | null> | null;
}): ReactNode {
  const { openHistory } = useSystemTabModalActions();
  const chord = useShownChord("app.history.open");
  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={openHistory}
      className="-mr-2 inline-flex min-h-7 items-center gap-2 rounded-sm px-2 py-1 text-ui-xs text-muted-foreground transition-colors hover:bg-foreground/6 hover:text-foreground active:press-scrim focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2"
    >
      View history
      {chord === null ? null : (
        <ShortcutHint>
          <Kbd size="xs">{formatChordForDisplay(chord)}</Kbd>
        </ShortcutHint>
      )}
    </button>
  );
}

function CurrentTasksList(props: {
  readonly tasks: CurrentTasks;
  readonly groups: CurrentTaskGroups;
}): ReactNode {
  const { groups } = props;
  const {
    isPending,
    pinsComplete,
    activityCoverage,
    retryActivity,
    listPeerId,
    pinnedPeerId,
    userId,
  } = props.tasks;
  const { openHistory } = useSystemTabModalActions();
  const setPinned = useEpicSetPinned();
  const pendingPinIds = usePendingSetPinnedEpicIds();
  const client = useHostClient();
  const peerId = useServingPeerHostId();
  const poolConfigured = readProcessHostRpcTierPlan().pool !== null;
  const fromPinnedList = (item: HistoryItem): boolean =>
    pinnedPeerId !== null &&
    pinnedPeerId !== listPeerId &&
    item.listedByPeerId === pinnedPeerId;
  const pinPeerFor = (item: HistoryItem): string | null =>
    historyRowPeerId(
      fromPinnedList(item) ? pinnedPeerId : listPeerId,
      peerId,
      historyRowEvidence(item),
      false,
    );
  const onSetPinned = (item: HistoryItem, pinned: boolean): void => {
    const rowPeer = poolConfigured ? pinPeerFor(item) : (item.hostId ?? null);
    const usesPinnedScope = fromPinnedList(item);
    const capturedListPeerId = usesPinnedScope ? pinnedPeerId : listPeerId;
    const currentListPeerId = usesPinnedScope
      ? readServingTierHostId(
          "epic.listPinned",
          client.getActiveHostId(),
          null,
          null,
        )
      : readHistoryPagePeerId(
          client,
          client.getActiveHostId(),
          LIST_CLOUD_TASKS_REQUEST,
        );
    if (
      poolConfigured &&
      (rowPeer === null ||
        !historyActionScopeMatches(
          { userId, peerId, listPeerId: capturedListPeerId },
          {
            userId: client.getRequestContextUserId(),
            peerId: servingPeerHostIdOf(
              useSelectionAuthorityStore.getState().servingPeer,
            ),
            listPeerId: currentListPeerId,
          },
        ))
    )
      return;
    setPinned.mutate({
      epicId: item.epicId,
      pinned,
      isLocalHome: poolConfigured
        ? historyRowEvidence(item).home === "local"
        : item.isLocalHome === true,
      hostId: rowPeer,
    });
  };
  const headingId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const historyRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list === null) return;
    return fitWholeRows(list, "li, section > button");
  }, []);
  const onRowKeyDown = useCurrentTaskFocus(sectionRef, historyRef);
  const epicIds = useMemo(
    () =>
      [...groups.inProgress, ...groups.pinned, ...groups.open].map(
        (item) => item.epicId,
      ),
    [groups],
  );
  const indicators = useNotificationIndicators({
    hostId: null,
    epicIds,
    chatIds: [],
    enabled: epicIds.length > 0,
  });
  const newWindowFlow = useHistoryOpenInNewWindowFlow();
  const groupRowProps = {
    canSetPinned: (item: HistoryItem) =>
      !poolConfigured || pinPeerFor(item) !== null,
    onRowKeyDown,
    onSetPinned,
    pendingPinIds,
    newWindowFlow,
  };
  const isEmpty = epicIds.length === 0;
  const confirmedEmpty =
    isEmpty && !isPending && pinsComplete && activityCoverage === "fleet";
  return (
    <TooltipProvider>
      <NotificationIndicatorsProvider indicators={indicators}>
        <section
          ref={sectionRef}
          data-testid="current-tasks-section"
          aria-labelledby={headingId}
          className="mt-7 flex min-h-0 flex-1 flex-col px-0.75"
        >
          <div className="mb-3 flex shrink-0 items-center justify-between gap-3 px-3">
            <h2
              id={headingId}
              className="text-ui-sm font-semibold text-foreground/85"
            >
              Current tasks
            </h2>
            <ViewHistoryButton buttonRef={historyRef} />
          </div>
          <div
            ref={listRef}
            // The scrollbar stands outside the column, so ages keep its edge.
            className="-mr-2.5 min-h-0 overflow-y-auto [scrollbar-gutter:stable]"
          >
            <div>
              {confirmedEmpty ? (
                <div className="flex flex-col items-center gap-1.5 px-4 py-9 text-center">
                  <p className="text-ui-sm font-medium">No current tasks</p>
                  <p className="max-w-xl text-pretty text-ui-xs leading-relaxed text-muted-foreground">
                    Your pinned, running and open tasks show up here.
                  </p>
                  <button
                    type="button"
                    onClick={openHistory}
                    className="mt-2.5 rounded-sm bg-foreground/6 px-2.5 py-1.25 text-ui-xs text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground active:press-scrim focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
                  >
                    View history
                  </button>
                </div>
              ) : (
                <>
                  {isEmpty && isPending ? <EpicsListLoading /> : null}
                  <CurrentTaskGroup
                    title="In progress"
                    items={groups.inProgress}
                    {...groupRowProps}
                    notice={
                      // Nothing has answered or failed while `pending`: a
                      // cold start is still asking, which is no failure.
                      activityCoverage === "fleet" ||
                      activityCoverage === "pending"
                        ? null
                        : PARTIAL_ACTIVITY_NOTICE
                    }
                    onNoticeRetry={retryActivity}
                  />
                  <CurrentTaskGroup
                    title="Pinned"
                    items={groups.pinned}
                    {...groupRowProps}
                    notice={
                      !isPending && !pinsComplete
                        ? pinnedTasksUnavailableNotice(groups.pinned.length)
                        : null
                    }
                    onNoticeRetry={null}
                  />
                  <CurrentTaskGroup
                    title="Open"
                    items={groups.open}
                    {...groupRowProps}
                    notice={null}
                    onNoticeRetry={null}
                  />
                </>
              )}
            </div>
          </div>
        </section>
      </NotificationIndicatorsProvider>
      <UnsyncedEpicMoveDialog flow={newWindowFlow.epicFlow} />
    </TooltipProvider>
  );
}

function CurrentTaskGroup(props: {
  readonly title: string;
  readonly items: readonly HistoryItem[];
  readonly notice: string | null;
  /** A Retry after the notice, or `null` for a notice with nothing to retry. */
  readonly onNoticeRetry: (() => void) | null;
  readonly onSetPinned: (item: HistoryItem, pinned: boolean) => void;
  readonly canSetPinned: (item: HistoryItem) => boolean;
  readonly pendingPinIds: ReadonlySet<string>;
  readonly onRowKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  readonly newWindowFlow: HistoryNewWindowFlow;
}): ReactNode {
  const headingId = useId();
  const [expanded, setExpanded] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const fewerRef = useRef<HTMLButtonElement>(null);
  const remaining = props.items.length - GROUP_PREVIEW_COUNT;
  const expand = (next: boolean): void => {
    flushSync(() => setExpanded(next));
    // The one pressed is gone, so the one that undoes it takes the focus.
    (next ? fewerRef : moreRef).current?.focus({ preventScroll: true });
  };
  if (props.items.length === 0 && props.notice === null) return null;
  const visible = expanded
    ? props.items
    : props.items.slice(0, GROUP_PREVIEW_COUNT);
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col [&+section]:mt-4.5"
    >
      <div
        className={cn(
          "mb-1 flex items-baseline justify-between gap-2 px-3",
          // A list opened to its end keeps its name and its way back in view.
          expanded && "sticky top-0 z-20 bg-canvas py-0.5",
        )}
      >
        <h3
          id={headingId}
          className="flex items-baseline gap-2 text-ui-xs font-medium text-muted-foreground"
        >
          {props.title}
          <span className="text-micro font-normal tracking-normal tabular-nums">
            {props.items.length}
          </span>
        </h3>
        {expanded && remaining > 0 ? (
          <Button
            ref={fewerRef}
            type="button"
            variant="muted"
            size="xs"
            onClick={() => expand(false)}
          >
            Show fewer
          </Button>
        ) : null}
      </div>
      <ul className="flex flex-col gap-0.5">
        {visible.map((item) => (
          <CurrentTaskRow
            key={item.id}
            item={item}
            onRowKeyDown={props.onRowKeyDown}
            onSetPinned={props.canSetPinned(item) ? props.onSetPinned : null}
            isPinPending={props.pendingPinIds.has(item.epicId)}
            newWindowFlow={props.newWindowFlow}
          />
        ))}
      </ul>
      {!expanded && remaining > 0 ? (
        <button
          ref={moreRef}
          type="button"
          className={MORE_CLASS_NAME}
          onClick={() => expand(true)}
        >
          Show {remaining} more
        </button>
      ) : null}
      {props.notice === null ? null : (
        <p className="flex items-baseline gap-2 px-3 py-1 text-ui-xs text-muted-foreground">
          {props.notice}
          {props.onNoticeRetry === null ? null : (
            <button
              type="button"
              onClick={props.onNoticeRetry}
              className="rounded-sm text-foreground underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
            >
              Retry
            </button>
          )}
        </p>
      )}
    </section>
  );
}

// A task shows the same labels, PRs, menu and middle-click here as in
// History. Renaming, deleting and worktree clean-up stay History-only: this
// list is for getting back to a task, History is where tasks are tidied up.
function CurrentTaskRow(props: {
  readonly item: HistoryItem;
  readonly onSetPinned: ((item: HistoryItem, pinned: boolean) => void) | null;
  readonly isPinPending: boolean;
  readonly onRowKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  readonly newWindowFlow: HistoryNewWindowFlow;
}): ReactNode {
  const openItem = useHistoryOpenItem({ onSelectEpic: null, onOpenItem: null });
  const { item, onSetPinned } = props;
  // Deleted from History while it is still listed here: the same in-progress
  // row, and no open (the background open below is not behind `openItem`).
  const isDeleting = useIsEpicDeleteInFlight(item.epicId);
  const worktrees = useCurrentTaskWorktrees(item);
  const isPhase = item.taskType === "phase";
  const isOpen = useEpicCanvasStore(
    (state) => state.resolveTabIdForEpic(item.epicId) !== null,
  );
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const canEdit = canEditHistoryItemTitle(item, cloudAuthorized);
  // The organization view only carries tasks some surface registered. Open
  // tabs and History register theirs, but a pinned or running task that is
  // not open is registered by nobody else, and its menu would then read no
  // group membership or labels. Same exclusions as History's registration.
  const hasTaskOrganization =
    item.taskType === "epic" &&
    item.isLocalHome !== true &&
    item.isPreservedOrphan !== true;
  useOrganizationTasks(hasTaskOrganization ? [item.epicId] : []);
  return (
    <HistoryTaskRow
      organization={{ canEdit }}
      item={item}
      timeLabel={historyRowTimeLabel(item, "recent")}
      selectionMode={false}
      selectionDisabled={false}
      selectedForDelete={false}
      selectionControl={null}
      renderInteractionTarget={(describedBy) => (
        <button
          type="button"
          data-current-task-id={item.id}
          data-history-row-target=""
          aria-label={`Open task ${historyItemDisplayTitle(item)}`}
          aria-describedby={describedBy}
          // A button, not a link: it has no destination for the browser to
          // act on, and `disabled` would take it out of keyboard traversal.
          aria-disabled={isDeleting || undefined}
          onClick={() => openItem(item)}
          onAuxClick={onMiddleClick(() => {
            // A phase has no background open, so it opens in place.
            if (isPhase) openItem(item);
            else if (!isDeleting) openHistoryItemInBackground(item, isOpen);
          })}
          onKeyDown={props.onRowKeyDown}
          className={cn(
            "absolute inset-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            isDeleting && "cursor-not-allowed",
          )}
        />
      )}
      renameEditor={null}
      deleteControl={null}
      sweepControl={null}
      hasSweepControl={false}
      openMenuItems={
        // A phase the app cannot open in a new window has only its row's press.
        isPhase && !props.newWindowFlow.isAvailable ? null : (
          <HistoryOpenMenuItems
            item={item}
            isOpen={isOpen}
            onOpen={() => openItem(item)}
            onOpenInNewWindow={
              props.newWindowFlow.isAvailable
                ? () => props.newWindowFlow.requestOpen(item)
                : null
            }
          />
        )
      }
      organizeMenuItems={
        isPhase ? null : (
          <HistoryTaskOrganizationMenu item={item} canEdit={canEdit} />
        )
      }
      removeMenuItems={null}
      onSetPinned={
        onSetPinned === null
          ? null
          : (_epicId, pinned) => onSetPinned(item, pinned)
      }
      isPinPending={props.isPinPending}
      pinAlwaysVisible
      showOpenBadge={false}
      isOpen={isOpen}
      worktrees={worktrees}
      isDeleting={isDeleting}
    />
  );
}

// Current tasks spans every host, so each row reads its own task's worktrees
// (where its PRs come from) from the host that owns the task, falling back to
// the window's host for a cloud task. Reading per row also means a row hidden
// behind "Show more" probes nothing until it is shown. Expanding is one-way.
function useCurrentTaskWorktrees(
  item: HistoryItem,
): readonly WorktreeHostEntryV12[] {
  const client = useHostClientForHostId(item.hostId ?? null);
  const epicIds = useMemo(() => [item.epicId], [item.epicId]);
  const { worktreesByEpicId } = useTaskWorktreeMetadataForClient(
    client,
    epicIds,
  );
  return worktreesByEpicId.get(item.epicId) ?? EMPTY_WORKTREES;
}

function pinnedTasksUnavailableNotice(pinnedCount: number): string {
  return pinnedCount > 0
    ? "Some pinned tasks couldn't load."
    : "Can't load your pinned tasks right now.";
}

function currentTaskTargets(scope: HTMLElement): HTMLElement[] {
  return Array.from(scope.querySelectorAll<HTMLElement>(ROW_SELECTOR));
}

function useCurrentTaskFocus(
  sectionRef: RefObject<HTMLElement | null>,
  historyRef: RefObject<HTMLButtonElement | null>,
): (event: KeyboardEvent<HTMLElement>) => void {
  const focusRef = useRef<{
    element: HTMLElement;
    id: string;
    order: string[];
  } | null>(null);
  useLayoutEffect(() => {
    const section = sectionRef.current;
    if (section === null) return;
    const rememberFocus = () => {
      const active = section.ownerDocument.activeElement;
      const row = active
        ?.closest("li")
        ?.querySelector<HTMLElement>(ROW_SELECTOR);
      if (
        !(active instanceof HTMLElement) ||
        row === null ||
        row === undefined ||
        !section.contains(row)
      ) {
        focusRef.current = null;
        return;
      }
      focusRef.current = {
        element: active,
        id: row.dataset.currentTaskId ?? "",
        order: currentTaskTargets(section).map(
          (target) => target.dataset.currentTaskId ?? "",
        ),
      };
    };
    section.ownerDocument.addEventListener("focusin", rememberFocus);
    return () =>
      section.ownerDocument.removeEventListener("focusin", rememberFocus);
  }, [sectionRef]);
  useLayoutEffect(() => {
    const section = sectionRef.current;
    const focused = focusRef.current;
    if (section === null || focused === null) return;
    const targets = currentTaskTargets(section);
    if (focused.element.isConnected) {
      focused.order = targets.map(
        (target) => target.dataset.currentTaskId ?? "",
      );
      return;
    }
    const byId = new Map(
      targets.map((target) => [target.dataset.currentTaskId, target]),
    );
    const index = focused.order.indexOf(focused.id);
    const candidates = [
      focused.id,
      ...focused.order.slice(index + 1),
      ...focused.order.slice(0, index).reverse(),
    ];
    const nextId = candidates.find((id) => byId.has(id));
    const next = nextId === undefined ? historyRef.current : byId.get(nextId);
    next?.focus();
  });
  return (event) => {
    const navigationKey = listNavigationKey(event);
    if (navigationKey !== "ArrowDown" && navigationKey !== "ArrowUp") return;
    const section = sectionRef.current;
    if (section === null) return;
    const targets = currentTaskTargets(section);
    const index = targets.indexOf(event.currentTarget);
    if (index < 0) return;
    event.preventDefault();
    const delta = navigationKey === "ArrowDown" ? 1 : -1;
    targets[Math.max(0, Math.min(index + delta, targets.length - 1))].focus();
  };
}
