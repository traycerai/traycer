import { refreshPlacedActivity } from "@/stores/agent-activity-store";
import { replaceEqualDeep } from "@tanstack/react-query";
import {
  useMovingHost,
  useReturningMove,
} from "@/stores/settings/move-activity";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useWindowMoveHostId } from "@/hooks/host/use-window-move";
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useId,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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
import {
  HistoryOpenInBackgroundMenuItem,
  HistoryOpenInNewWindowMenuItem,
} from "@/components/epics/history-row-open-menu-items";
import { openHistoryItemInBackground } from "@/components/epics/open-history-item-in-background";
import { UnsyncedEpicMoveDialog } from "@/components/layout/dialogs/unsynced-epic-move-dialog";
import { PARTIAL_ACTIVITY_NOTICE } from "@/components/notifications/notification-indicator-icon";
import { NotificationIndicatorsProvider } from "@/components/notifications/notification-indicators-provider";
import { HistoryTaskOrganizationMenu } from "@/components/organization/task-organization-menu";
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
import { cn } from "@/lib/utils";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useShownChord } from "@/stores/settings/keybinding-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

const GROUP_PREVIEW_COUNT = 5;
const EMPTY_WORKTREES: readonly WorktreeHostEntryV12[] = [];
const ROW_SELECTOR = "[data-current-task-id]";
const MORE_CLASS_NAME =
  "mt-2 ml-1 self-start rounded-sm bg-foreground/6 px-2.5 py-1.25 text-ui-xs text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground active:press-scrim focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2";

const NO_ROWS: CurrentTasks["groups"] = {
  inProgress: [],
  open: [],
  pinned: [],
};

function hasRows(groups: CurrentTasks["groups"]) {
  return (
    groups.inProgress.length + groups.open.length + groups.pinned.length > 0
  );
}

// Only the request started for this placement can release the kept rows.
// An old response, a replacement peer and an expired timer cannot.
function useTaskListHold(tasks: CurrentTasks, peerId: string | null) {
  const computer = peerId === POOL_HOST_ID ? null : peerId;
  const listHost = tasks.listPeerId ?? computer;
  const hostId = useWindowMoveHostId(
    listHost === POOL_HOST_ID ? computer : listHost,
  );
  const active = useMovingHost(hostId);
  return usePlacedTaskList(tasks, hostId, active);
}

const sources = ["list", "pins", "activity", "hydration"] as const;
type Source = (typeof sources)[number];
type Answers = Partial<Record<Source, boolean>>;

function usePlacedTaskList(
  tasks: CurrentTasks,
  hostId: string | null,
  active: string | null,
) {
  const { listPeerId, pinnedPeerId, userId } = tasks;
  const scope = active
    ? null
    : JSON.stringify([hostId, listPeerId, pinnedPeerId, userId]);
  const [read, setRead] = useState<{ scope: string | null; answers: Answers }>({
    scope,
    answers: {},
  });
  if (read.scope !== scope) setRead({ scope, answers: {} });
  const answers = read.scope === scope ? read.answers : {};
  const [tries, setTries] = useState(0);
  // Coverage decides whether the fleet is empty. A local-only reply or
  // another computer's failed owner read must not block this one's rows.
  const ready = sources.every((key) => answers[key]);
  const move = useReturningMove(hostId, ready ? "open" : null);
  const waiting = !active && move?.userId === userId ? move.attemptId : null;
  const refresh = useEffectEvent((computer: string, signal: AbortSignal) => {
    const requests = {
      list: tasks.refreshList,
      pins: tasks.refreshPins,
      activity: () => refreshPlacedActivity(computer, signal),
      hydration: () => tasks.refreshHydration(computer),
    };
    for (const key of sources) {
      if (answers[key]) continue;
      const done = (ok: boolean) => {
        if (!signal.aborted)
          setRead((prev) => ({
            ...prev,
            answers: { ...prev.answers, [key]: ok },
          }));
      };
      void requests[key]().then(done, () => done(false));
    }
  });
  useEffect(() => {
    if (!waiting || !listPeerId || !userId || !hostId) return;
    const controller = new AbortController();
    refresh(hostId, controller.signal);
    return () => controller.abort();
  }, [waiting, scope, listPeerId, userId, hostId, tries]);
  const held = move !== null && move.userId === userId;
  const retry =
    held && move.silent
      ? {
          notice: missingReadNotice(answers, tasks),
          request: () => setTries((count) => count + 1),
        }
      : null;
  return { held, retry };
}

function missingReadNotice(answers: Answers, tasks: CurrentTasks) {
  if (!answers.pins)
    return pinnedTasksUnavailableNotice(tasks.groups.pinned.length);
  if (!answers.activity) return PARTIAL_ACTIVITY_NOTICE;
  return "Couldn't load current tasks.";
}

function useTaskListView(tasks: CurrentTasks, peerId: string | null) {
  const { held, retry } = useTaskListHold(tasks, peerId);
  const { groups, userId, isPending, pinsComplete, activityCoverage } = tasks;
  const [last, setLast] = useState({ userId, groups: NO_ROWS });
  const previous = last.userId === userId ? last.groups : NO_ROWS;
  if (held) {
    if (last.userId !== userId) setLast({ userId, groups: NO_ROWS });
    return {
      groups: previous,
      kind: hasRows(previous) ? "kept" : "loading",
      held,
      retry,
    };
  }
  const rows = hasRows(groups);
  // Hydration may rebuild the same groups on each render.
  const drawn = rows ? replaceEqualDeep(previous, groups) : NO_ROWS;
  if (last.userId !== userId || last.groups !== drawn)
    setLast({ userId, groups: drawn });
  if (!rows && (isPending || (pinsComplete && activityCoverage === "pending")))
    return { groups, kind: "loading", held, retry };
  if (!rows && pinsComplete && activityCoverage === "fleet")
    return { groups, kind: "empty", held, retry };
  return { groups, kind: "answered", held, retry };
}

export function CurrentTasksSection(): ReactNode {
  const tasks = useCurrentTasks();
  const {
    isPending,
    pinsComplete,
    activityCoverage,
    retryActivity,
    listPeerId,
    pinnedPeerId,
    userId,
  } = tasks;
  const { openHistory } = useSystemTabModalActions();
  const setPinned = useEpicSetPinned();
  const pendingPinIds = usePendingSetPinnedEpicIds();
  const client = useHostClient();
  const peerId = useServingPeerHostId();
  const { groups, kind, held, retry } = useTaskListView(tasks, peerId);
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
  const chord = useShownChord("app.history.open");
  const headingId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const historyRef = useRef<HTMLButtonElement>(null);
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
  return (
    <TooltipProvider>
      <NotificationIndicatorsProvider indicators={indicators}>
        <section
          ref={sectionRef}
          data-testid="current-tasks-section"
          aria-labelledby={headingId}
          className="mt-7 flex min-h-0 flex-col"
        >
          <div className="mb-3 flex shrink-0 items-center justify-between gap-3 px-1">
            <h2
              id={headingId}
              className="text-overline font-semibold uppercase tracking-[0.06em] text-muted-foreground"
            >
              Current tasks
            </h2>
            <button
              ref={historyRef}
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
          </div>
          {retry ? (
            <TaskListNotice notice={retry.notice} retry={retry.request} />
          ) : null}
          <div inert={held} className="min-h-0 overflow-y-auto">
            {kind === "empty" ? (
              <div className="flex flex-col items-center gap-1.5 px-4 py-9 text-center">
                <p className="text-ui-sm font-medium">No current tasks</p>
                <p className="max-w-xl text-pretty text-ui-xs leading-relaxed text-muted-foreground">
                  Pinned tasks, tasks in progress, and open tabs appear here.
                  Start one above, or pin a task from History to keep it in
                  reach.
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
                {kind === "loading" ? <EpicsListLoading /> : null}
                <CurrentTaskGroup
                  title="In progress"
                  items={groups.inProgress}
                  {...groupRowProps}
                  notice={
                    // Nothing has answered or failed while `pending`: a
                    // cold start is still asking, which is no failure.
                    held ||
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
                    !held && !isPending && !pinsComplete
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
  const remaining = props.items.length - GROUP_PREVIEW_COUNT;
  if (props.items.length === 0 && props.notice === null) return null;
  const visible = expanded
    ? props.items
    : props.items.slice(0, GROUP_PREVIEW_COUNT);
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col [&+section]:mt-4.5"
    >
      <h3
        id={headingId}
        className="mb-1 flex items-baseline gap-2 px-2.5 text-overline font-semibold uppercase tracking-[0.06em] text-muted-foreground"
      >
        {props.title}
        <span className="text-micro font-normal tracking-normal tabular-nums opacity-80">
          {props.items.length}
        </span>
      </h3>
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
      {remaining > 0 ? (
        <button
          type="button"
          className={MORE_CLASS_NAME}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Show less" : `Show ${remaining} more`}
        </button>
      ) : null}
      {props.notice === null ? null : (
        <TaskListNotice notice={props.notice} retry={props.onNoticeRetry} />
      )}
    </section>
  );
}

function TaskListNotice({
  notice,
  retry,
}: {
  notice: string;
  retry: (() => void) | null;
}) {
  return (
    <p className="flex items-baseline gap-2 px-2.5 py-1 text-ui-xs text-muted-foreground">
      {notice}
      {retry === null ? null : (
        <button
          type="button"
          onClick={retry}
          className="rounded-sm text-foreground underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
        >
          Retry
        </button>
      )}
    </p>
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
      contextMenuItems={
        isPhase ? null : (
          <>
            <HistoryTaskOrganizationMenu
              item={item}
              canEdit={canEdit}
              dropdown={false}
            />
            <HistoryOpenInBackgroundMenuItem item={item} isOpen={isOpen} />
          </>
        )
      }
      openInNewWindowControl={
        props.newWindowFlow.isAvailable ? (
          <HistoryOpenInNewWindowMenuItem
            onSelect={() => props.newWindowFlow.requestOpen(item)}
          />
        ) : null
      }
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
