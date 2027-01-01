import { appServerClock } from "@/lib/clock/app-server-clock";
import {
  QueryClientContext,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { Dialog as DialogPrimitive } from "radix-ui";
import { useInertEpicShell } from "@/components/epic-canvas/dialogs/use-inert-epic-shell";
import { useBlockingLayerClaim } from "@/components/layout/shell/blocking-layer-claim";
import { BackdropDimSource } from "@/components/ui/backdrop-dim-source";
import { XIcon } from "lucide-react";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { useShallow } from "zustand/react/shallow";
import type {
  TaskMove,
  TaskMovePlace,
} from "@traycer/protocol/host/epic/task-move-cloud";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { DialogDescription } from "@/components/ui/dialog";
import { invalidateTaskLists } from "@/hooks/chats/use-chat-continue-here";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { invalidateTaskListsAfterTaskChange } from "@/hooks/epic/use-epic-set-task-kind-mutation";
import { useStopAgentOnHost } from "@/hooks/agent/use-stop-agent-on-host";
import { useFollowMovedTask } from "@/hooks/task-move/use-follow-moved-task";
import { useRequestDeadline } from "@/hooks/task-move/use-task-move-request";
import {
  useTaskMoveQuery,
  useTaskMoveSendMutation,
} from "@/hooks/task-move/use-task-move-calls";
import {
  movedChatOwnersOf,
  movedChatTileOffTarget,
  swapMovedTaskTabs,
  useMovedChatPlacements,
  useTaskMove,
  useTaskMoveFreeze,
  useTaskMoveSurroundings,
  type ChatMoveHostLineage,
  type MovedChatTabRecords,
  type TaskMoveProgressContext,
} from "@/hooks/task-move/use-task-move-progress";
import { useRegisteredEpicTitle } from "@/lib/epic-selectors";
import { useEpicParked } from "@/lib/epics/epic-parking";
import { useSampledNowWhen } from "@/lib/relative-time";
import {
  personalMovePlace,
  teamPlace,
  type MovePlaceLabel,
  taskMoveRefusalSentence,
  taskMoveRequestRefusalSentence,
} from "@/lib/task-move/task-move-overview";
import {
  buildTaskMoveMovingModel,
  taskMoveEndedLine,
  taskMoveFreezes,
  taskMoveHiddenLine,
  taskMoveRequestLine,
  taskMoveSlowLines,
  type TaskMoveMovingModel,
  type TaskMoveSlowSteps,
  type TaskMoveSurroundings,
} from "@/lib/task-move/task-move-progress";
import { cn } from "@/lib/utils";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  taskMoveInstanceKey,
  useTaskMoveDialogStore,
  type WaitingTaskMoveRequest,
} from "@/stores/task-move/task-move-dialog-store";
import { tellMoveOnce } from "@/stores/task-move/task-move-told-store";
import {
  taskMoveSetupRecordKey,
  useTaskMoveSetupStore,
} from "@/stores/task-move/task-move-setup-store";
import {
  MoveRoute,
  MoveStrip,
  TaskMoveFrame,
  moveDialogSize,
  type TaskMoveRoute,
} from "./task-move-frame";
import { TaskMoveRequestBarView } from "./task-move-request";

/** Every read a moved chat's old owner or computer shows. */
const MOVED_TASK_READS = [
  "epic.listCloudChats",
  "epic.listTaskHosts",
  "epic.listCollaborators",
  "epic.listChatRecords",
];

/** Delay before showing the task-scoped progress modal so fast cloud moves don't flash. */
const SURFACE_DEBOUNCE_MS = 250;

/**
 * Coordinates focus handoff from `Hide` to `Show` when unmounting Radix's
 * `TaskMoveSurfaceLayer` restores focus to a non-body element.
 */
let pendingFocusShowKey: string | null = null;

interface TaskMoveMovingActions {
  readonly onCancel: () => void;
  readonly onHide: () => void;
  readonly onStop: (chatId: string) => void;
}

function WorkingDots(): ReactNode {
  return (
    <AgentSpinningDots
      className={undefined}
      testId={undefined}
      variant={undefined}
      tone="muted"
    />
  );
}

export function TaskMoveMovingView(props: {
  readonly taskTitle: string;
  readonly route: TaskMoveRoute;
  readonly taskId: string;
  readonly model: TaskMoveMovingModel;
  readonly slowLines: ReadonlyArray<string>;
  readonly cancelling: boolean;
  readonly stoppingChatId: string | null;
  readonly actions: TaskMoveMovingActions;
}): ReactNode {
  const { model, actions } = props;
  const percent =
    model.total === 0 ? 0 : Math.round((100 * model.moved) / model.total);
  return (
    <TaskMoveSurfaceLayer onHide={model.undoing ? null : actions.onHide}>
      <TaskMoveFrame
        title={`Move “${props.taskTitle}”`}
        subtitle={<MoveRoute {...props.route} />}
        bodyTestId="task-move-moving"
        strip={
          <MoveStrip>{model.finishing ? "Finishing the move" : null}</MoveStrip>
        }
        footer={
          <>
            {model.canCancel || model.undoing ? (
              <Button
                type="button"
                variant="muted"
                disabled={model.undoing || props.cancelling}
                onClick={actions.onCancel}
                data-testid="task-move-cancel"
              >
                {props.cancelling ? <WorkingDots /> : null}
                <span>Cancel move</span>
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              disabled={model.undoing}
              onClick={actions.onHide}
            >
              Hide
            </Button>
          </>
        }
      >
        <DialogDescription
          className="flex items-center gap-2"
          role={model.undoing ? "status" : undefined}
        >
          {model.undoing ? <WorkingDots /> : null}
          {model.description}
        </DialogDescription>
        <div className="flex flex-col gap-1.5">
          <div
            aria-hidden
            className="h-1.5 w-full overflow-hidden rounded-full bg-foreground/8"
          >
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-500 ease-out motion-reduce:transition-none"
              style={{ width: `${String(percent)}%` }}
            />
          </div>
          <p
            className="text-ui-xs text-muted-foreground"
            aria-live="polite"
            data-testid="task-move-moved-count"
          >
            {model.moved} of {model.total} chats ready
          </p>
        </div>
        <ul className="divide-y rounded-md border">
          {model.rows.map((row) => (
            <li key={row.chatId} className="flex items-center gap-3 px-3 py-2">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <BotMascot
                  chatId={row.chatId}
                  appearance={row.appearance}
                  taskId={props.taskId}
                  size="xs"
                />
                <p className="truncate font-medium">{row.title}</p>
              </div>
              <span
                className={cn(
                  "flex shrink-0 items-center gap-2 text-ui-xs",
                  row.statusTone === "success"
                    ? "text-success-foreground"
                    : "text-muted-foreground",
                )}
              >
                {row.working ? <WorkingDots /> : null}
                <span data-testid="task-move-agent-status">{row.status}</span>
                {row.canStop ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={props.stoppingChatId !== null}
                    onClick={() => actions.onStop(row.chatId)}
                  >
                    {props.stoppingChatId === row.chatId ? (
                      <WorkingDots />
                    ) : null}
                    Stop now
                  </Button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
        {props.slowLines.map((line) => (
          <p
            key={line}
            className="text-ui-sm text-muted-foreground"
            data-testid="task-move-slow"
          >
            {line}
          </p>
        ))}
      </TaskMoveFrame>
    </TaskMoveSurfaceLayer>
  );
}

/** Only the task behind progress is inert. Other tasks remain usable. */
export function TaskMoveSurfaceLayer(props: {
  readonly children: ReactNode;
  readonly onHide: (() => void) | null;
}): ReactNode {
  const layerRef = useRef<HTMLDivElement>(null);
  useInertEpicShell(layerRef, true);
  useBlockingLayerClaim(true);
  const phone = useIsMobileViewport();
  return (
    <DialogPrimitive.Root open modal={false}>
      <div
        ref={layerRef}
        data-overlay-scope="task"
        data-testid="task-move-layer"
        className="absolute inset-0 isolate z-40"
      >
        <div
          data-slot="dialog-overlay"
          data-overlay-scope="surface"
          data-state="open"
          className="absolute inset-0 bg-black/40 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0"
        >
          <BackdropDimSource strength="40" />
        </div>
        <DialogPrimitive.Content
          data-layout="banded"
          data-fills-screen={phone || undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            layerRef.current
              ?.querySelector<HTMLElement>('[data-slot="dialog-title"]')
              ?.focus();
          }}
          onEscapeKeyDown={(event) => {
            const { target } = event;
            if (
              target === document.body ||
              (target instanceof Node && layerRef.current?.contains(target))
            ) {
              event.preventDefault();
              props.onHide?.();
            }
          }}
          onPointerDownOutside={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
          className={cn(
            "group/dialog-content absolute top-1/2 left-1/2 z-10 flex -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden bg-popover text-ui-sm text-popover-foreground outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95",
            phone
              ? "size-full"
              : [moveDialogSize, "rounded-xl ring-1 ring-foreground/10"],
          )}
        >
          {props.children}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="absolute top-3 right-3"
            aria-label="Close"
            disabled={props.onHide === null}
            onClick={props.onHide ?? undefined}
          >
            <XIcon />
          </Button>
        </DialogPrimitive.Content>
      </div>
    </DialogPrimitive.Root>
  );
}

/**
 * Debounces showing the progress modal (~250ms) so fast cloud-only moves land
 * directly with their toast and setup strip without flashing an overlay.
 */
function useDebouncedSurfaceVisible(
  moveId: string | null,
  active: boolean,
): boolean {
  const [visibleForId, setVisibleForId] = useState<string | null>(null);
  useEffect(() => {
    if (!active || moveId === null) return;
    const timer = window.setTimeout(() => {
      setVisibleForId(moveId);
    }, SURFACE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [active, moveId]);
  return active && moveId !== null && visibleForId === moveId;
}

/**
 * Owns every open task's move lifecycle observer independently from
 * `TopLevelTabHost`'s five-surface LRU and renderer parking so freeze guards,
 * request bars, completion toasts, setup snapshots, and tab swaps survive both
 * surface eviction and idle parking.
 */
export function TaskMoveControllerHost(): ReactNode {
  const queryClient = useContext(QueryClientContext);
  const { openTabOrder, tabsById } = useEpicCanvasStore(
    useShallow((state) => ({
      openTabOrder: state.openTabOrder,
      tabsById: state.tabsById,
    })),
  );
  const activeStartedTaskId = useTaskMoveDialogStore((state) => {
    const started = state.started;
    if (started === null) return null;
    return state.moveEnds.get(
      taskMoveInstanceKey(started.taskId, started.moveId),
    ) === "told"
      ? null
      : started.taskId;
  });
  const epicIds = useMemo(() => {
    const unique = new Set<string>();
    for (const tabId of openTabOrder) {
      const tab = tabsById[tabId];
      if (tab !== undefined && tab.epicId.length > 0) {
        unique.add(tab.epicId);
      }
    }
    if (activeStartedTaskId !== null && activeStartedTaskId.length > 0) {
      unique.add(activeStartedTaskId);
    }
    return [...unique];
  }, [activeStartedTaskId, openTabOrder, tabsById]);

  if (queryClient === undefined) return null;

  return (
    <>
      {epicIds.map((epicId) => (
        <TaskMoveObserver key={epicId} epicId={epicId} />
      ))}
    </>
  );
}

/**
 * Non-visual lifecycle observer for one open task: polls cloud move state,
 * publishes freeze/request/completion state, and swaps moved chat tabs without
 * retaining or decoding parked Yjs rooms.
 */
export function TaskMoveObserver(props: {
  readonly epicId: string;
}): ReactNode {
  const { epicId } = props;
  const parked = useEpicParked(epicId);
  const sessionActive = !parked;
  const move = useTaskMove(epicId);
  const started = useTaskMoveDialogStore((state) =>
    state.started?.taskId === epicId ? state.started : null,
  );
  const surroundings = useTaskMoveSurroundings(
    epicId,
    move,
    started,
    sessionActive,
  );
  const moveOwners = useMemo(() => movedChatOwnersOf(move), [move]);
  const tabRecords = useMovedChatPlacements(epicId, sessionActive, moveOwners);
  usePersistedMoveHostLineage(epicId, move, tabRecords.hostLineage);
  const frozen = taskMoveFreezes(move);
  const movingModel =
    move !== null && frozen
      ? buildTaskMoveMovingModel(move, surroundings)
      : null;
  usePublishedFreeze(epicId, move, movingModel, surroundings.toName);
  usePublishedRequest(epicId, move, surroundings);
  usePublishedCompletedMove(epicId, move, surroundings);
  useWatchedMoveEnd(epicId, move, surroundings.toName);
  useFollowMovedTask(epicId, surroundings.toName);
  useMovedTabSwap({
    epicId,
    move,
    titles: surroundings.agentTitles,
    tabRecords,
  });
  return null;
}

/**
 * Active-tab progress dialog surface only. Non-visual freeze/completion/tab-swap
 * watching lives in `TaskMoveControllerHost` so evicting this surface never
 * drops `frozenTasks` or stops move completion watching.
 */
export function TaskMoveLayer(props: { readonly epicId: string }): ReactNode {
  const { epicId } = props;
  const move = useTaskMove(epicId);
  const moveKey =
    move === null ? null : taskMoveInstanceKey(epicId, move.moveId);
  const started = useTaskMoveDialogStore((state) =>
    state.started?.taskId === epicId ? state.started : null,
  );
  const hidden = useTaskMoveDialogStore(
    (state) => moveKey !== null && state.hiddenMoveIds.has(moveKey),
  );
  const surroundings = useTaskMoveSurroundings(epicId, move, started, true);
  const frozen = taskMoveFreezes(move);
  const movingModel =
    move !== null && frozen
      ? buildTaskMoveMovingModel(move, surroundings)
      : null;
  const showSurface = useDebouncedSurfaceVisible(
    move?.moveId ?? null,
    movingModel !== null && !hidden,
  );
  if (move === null || movingModel === null || !showSurface) return null;
  return (
    <TaskMoveActiveSurface
      epicId={epicId}
      move={move}
      movingModel={movingModel}
      route={{
        from: progressPlace(move.from, surroundings),
        to:
          move.to.kind === "team" && started?.moveId === move.moveId
            ? { kind: "team", name: surroundings.toName }
            : progressPlace(move.to, surroundings),
      }}
      surroundings={surroundings}
    />
  );
}

function TaskMoveActiveSurface(props: {
  readonly epicId: string;
  readonly move: TaskMove;
  readonly movingModel: TaskMoveMovingModel;
  readonly route: TaskMoveRoute;
  readonly surroundings: TaskMoveSurroundings;
}): ReactNode {
  const moving = useMovingActions(props.epicId, props.move, props.surroundings);
  const slow = useSlowMoveSteps(props.move);
  const taskTitle = useRegisteredEpicTitle(props.epicId);
  return (
    <TaskMoveMovingView
      taskTitle={taskTitle ?? "this task"}
      route={props.route}
      taskId={props.epicId}
      model={props.movingModel}
      slowLines={taskMoveSlowLines(props.move, props.surroundings, slow)}
      cancelling={moving.cancelling}
      stoppingChatId={moving.stoppingChatId}
      actions={moving.actions}
    />
  );
}

function progressPlace(
  place: TaskMovePlace,
  surroundings: TaskMoveProgressContext,
): MovePlaceLabel | null {
  if (place.kind === "unknown") return null;
  const { names, viewer } = surroundings;
  if (place.kind === "personal")
    return (
      personalMovePlace(place.userId, viewer.userId, names) ??
      (surroundings.loadingPeople ? { kind: "loading" } : null)
    );
  const name = names.get(place.environmentId);
  return teamPlace(name ?? (surroundings.loadingTeams ? undefined : null));
}

const SLOW_STEP_MS = 2 * 60 * 1000;

function useSlowMoveSteps(move: TaskMove | null): TaskMoveSlowSteps {
  const waitingKey =
    move === null
      ? ""
      : move.chats
          .filter((chat) => chat.state === "pending")
          .map((chat) => chat.chatId)
          .join("\n");
  const undoKey = move?.state === "rolling_back" ? `undo\n${move.moveId}` : "";
  const finishKey =
    move !== null &&
    move.state !== "rolling_back" &&
    move.chats.length > 0 &&
    move.chats.every(
      (chat) => chat.state === "copied" || chat.state === "rekeyed",
    )
      ? `finish\n${move.moveId}`
      : "";
  const key = `${waitingKey}\n\n${undoKey}\n\n${finishKey}`;
  const [tracked, setTracked] = useState<{
    readonly key: string;
    readonly since: ReadonlyMap<string, number>;
  }>({ key: "", since: new Map() });
  if (tracked.key !== key) {
    const keys = [
      ...(waitingKey.length === 0 ? [] : waitingKey.split("\n")),
      ...(undoKey.length === 0 ? [] : [undoKey]),
      ...(finishKey.length === 0 ? [] : [finishKey]),
    ];
    setTracked((held) => ({
      key,
      since: new Map(
        keys.map((step) => [step, held.since.get(step) ?? Date.now()]),
      ),
    }));
  }
  const { since } = tracked;
  const now = useSampledNowWhen(since.size > 0);
  const slow = (step: string) => {
    const at = since.get(step);
    return at !== undefined && now - at > SLOW_STEP_MS;
  };
  return {
    waitingChatIds: new Set([...since.keys()].filter(slow)),
    undoingLong: undoKey.length > 0 && slow(undoKey),
    finishingLong: finishKey.length > 0 && slow(finishKey),
  };
}

function useMovingActions(
  epicId: string,
  move: TaskMove | null,
  surroundings: TaskMoveSurroundings,
): {
  readonly actions: TaskMoveMovingActions;
  readonly cancelling: boolean;
  readonly stoppingChatId: string | null;
} {
  const setMoveHidden = useTaskMoveDialogStore((state) => state.setMoveHidden);
  const stop = useStopAgentOnHost();
  const send = useTaskMoveSendMutation((answer) => {
    if (answer.kind === "refused") {
      toast(taskMoveRefusalSentence(answer.code, surroundings.toName));
    }
  });
  const moveId = move?.moveId ?? null;
  const actions: TaskMoveMovingActions = {
    onCancel: () => {
      if (moveId !== null) {
        send.mutate({ op: "cancel", body: { taskId: epicId, moveId } });
      }
    },
    onHide: () => {
      if (moveId !== null) {
        pendingFocusShowKey = taskMoveInstanceKey(epicId, moveId);
        setMoveHidden(epicId, moveId, true);
      }
    },
    onStop: (chatId) => {
      const hostId = surroundings.agentHosts.get(chatId);
      if (hostId === undefined || stop.isPending) return;
      stop.mutate({ hostId, epicId, agentId: chatId, cascade: false });
    },
  };
  return {
    actions,
    cancelling: send.isPending,
    stoppingChatId: stop.isPending ? stop.variables.agentId : null,
  };
}

/**
 * Top bar above the task's tabs while a move is hidden or a transfer request
 * is waiting on its recipient.
 */
export function TaskMoveHiddenBar(props: {
  readonly epicId: string;
}): ReactNode {
  const frozen = useTaskMoveFreeze(props.epicId);
  const frozenKey =
    frozen === null ? null : taskMoveInstanceKey(props.epicId, frozen.moveId);
  const hidden = useTaskMoveDialogStore(
    (state) => frozenKey !== null && state.hiddenMoveIds.has(frozenKey),
  );
  const request = useTaskMoveDialogStore(
    (state) => state.requests.get(props.epicId) ?? null,
  );
  const setMoveHidden = useTaskMoveDialogStore((state) => state.setMoveHidden);
  const forceFocusShow =
    hidden && frozenKey !== null && pendingFocusShowKey === frozenKey;
  useEffect(() => {
    if (forceFocusShow && pendingFocusShowKey === frozenKey) {
      pendingFocusShowKey = null;
    }
  }, [forceFocusShow, frozenKey]);
  if (frozen === null && request !== null) {
    return <TaskMoveRequestBar epicId={props.epicId} request={request} />;
  }
  if (frozen === null || !hidden) return null;
  return (
    <TaskMoveHiddenBarView
      line={frozen.line}
      forceFocusShow={forceFocusShow}
      onShow={() => {
        if (pendingFocusShowKey === frozenKey) pendingFocusShowKey = null;
        setMoveHidden(props.epicId, frozen.moveId, false);
      }}
    />
  );
}

export function TaskMoveHiddenBarView(props: {
  readonly line: string;
  readonly forceFocusShow: boolean;
  readonly onShow: () => void;
}): ReactNode {
  const showRef = useRef<HTMLButtonElement>(null);
  const { forceFocusShow } = props;
  useEffect(() => {
    if (forceFocusShow) {
      showRef.current?.focus();
      return;
    }
    const active = document.activeElement;
    if (active === null || active === document.body) showRef.current?.focus();
  }, [forceFocusShow]);
  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-2 border-b bg-background py-1.5 pr-2 pl-4"
      data-testid="task-move-hidden-bar"
    >
      <p className="min-w-0 flex-1 truncate text-ui-xs text-muted-foreground">
        {props.line}
      </p>
      <Button
        ref={showRef}
        type="button"
        variant="ghost"
        size="sm"
        onClick={props.onShow}
      >
        Show
      </Button>
    </div>
  );
}

function TaskMoveRequestBar(props: {
  readonly epicId: string;
  readonly request: WaitingTaskMoveRequest;
}): ReactNode {
  const { epicId, request } = props;
  const current = useTaskMoveQuery(
    request.action === "cancel" ? epicId : null,
    false,
  );
  const openAccept = useTaskMoveDialogStore((state) => state.openAccept);
  const send = useTaskMoveSendMutation((answer) => {
    if (answer.kind !== "refused") return;
    toast(taskMoveRequestRefusalSentence(answer.code, request.teamName));
  });
  return (
    <TaskMoveRequestBarView
      line={request.line}
      action={request.action}
      onReview={() =>
        openAccept({ taskId: epicId, moveId: request.moveId, taskTitle: null })
      }
      onCancel={() => {
        void current.refetch().then(({ data, isError }) => {
          const latest = data?.kind === "move" ? data.move : null;
          if (
            !isError &&
            latest?.moveId === request.moveId &&
            latest.state === "requested" &&
            (latest.expiresAt === null ||
              latest.expiresAt >
                Date.now() + (appServerClock.currentState().offsetMs ?? 0)) &&
            useTaskMoveDialogStore.getState().requests.get(epicId) === request
          )
            send.mutate({
              op: "cancel",
              body: { taskId: epicId, moveId: request.moveId },
            });
        });
      }}
      pending={current.isFetching || send.isPending}
    />
  );
}

function requestSource(move: TaskMove | null): string | null {
  return move?.from.kind === "team" ? move.from.environmentId : null;
}
function usePublishedRequest(
  epicId: string,
  move: TaskMove | null,
  surroundings: TaskMoveSurroundings,
): void {
  const setTaskRequest = useTaskMoveDialogStore(
    (state) => state.setTaskRequest,
  );
  const taskTitle = useRegisteredEpicTitle(
    move?.state === "requested" || move?.state === "cancelled" ? epicId : null,
  );
  const waiting =
    move === null ? null : taskMoveRequestLine(move, surroundings, taskTitle);
  const moveId = move?.moveId ?? null;
  const late = useRequestDeadline(move);
  const sourceEnvironmentId = requestSource(move);
  const line = late ? "The deadline has passed." : (waiting?.line ?? null);
  const action = late ? null : (waiting?.action ?? null);
  const teamName = waiting?.teamName ?? "";
  useEffect(() => {
    setTaskRequest(
      epicId,
      moveId === null || line === null
        ? null
        : { moveId, line, action, teamName, sourceEnvironmentId },
    );
  }, [
    epicId,
    moveId,
    line,
    action,
    teamName,
    sourceEnvironmentId,
    setTaskRequest,
  ]);
  useEffect(() => () => setTaskRequest(epicId, null), [epicId, setTaskRequest]);
}

function usePublishedFreeze(
  epicId: string,
  move: TaskMove | null,
  model: TaskMoveMovingModel | null,
  toName: string,
): void {
  const setFrozenTask = useTaskMoveDialogStore((state) => state.setFrozenTask);
  const moveId = move?.moveId ?? null;
  const line = model === null ? null : taskMoveHiddenLine(model);
  useEffect(() => {
    setFrozenTask(
      epicId,
      moveId === null || line === null ? null : { moveId, toName, line },
    );
  }, [epicId, moveId, line, toName, setFrozenTask]);
  useEffect(() => () => setFrozenTask(epicId, null), [epicId, setFrozenTask]);
}

function usePublishedCompletedMove(
  epicId: string,
  move: TaskMove | null,
  surroundings: TaskMoveSurroundings,
): void {
  const viewerId = useCloudChatViewerId();
  const setCompletedMove = useTaskMoveDialogStore(
    (state) => state.setCompletedMove,
  );
  const markLanded = useTaskMoveSetupStore((state) => state.markLanded);
  const discardPending = useTaskMoveSetupStore((state) => state.discardPending);
  const targetHostLabel =
    move?.targetHostId !== null && move?.targetHostId !== undefined
      ? (surroundings.hostLabels.get(move.targetHostId) ?? "your computer")
      : "your computer";
  useEffect(() => {
    if (move === null) {
      setCompletedMove(epicId, null);
      return;
    }
    if (move.state === "cancelled") {
      setCompletedMove(epicId, null);
      if (viewerId.length > 0) {
        discardPending(viewerId, epicId, move.moveId);
      }
      return;
    }
    if (move.state !== "done") {
      setCompletedMove(epicId, null);
      return;
    }
    if (viewerId.length > 0) {
      const saved = useTaskMoveSetupStore
        .getState()
        .records.get(taskMoveSetupRecordKey(viewerId, epicId, move.moveId));
      if (saved && saved.targetHostId !== move.targetHostId)
        discardPending(viewerId, epicId, move.moveId);
      else
        markLanded({
          userId: viewerId,
          taskId: epicId,
          moveId: move.moveId,
          pausedThreads: move.pausedThreads,
        });
    }
    setCompletedMove(epicId, {
      moveId: move.moveId,
      to: move.to,
      toName: surroundings.toName,
      targetHostId: move.targetHostId,
      targetHostLabel,
      pausedThreads: move.pausedThreads,
      agentTitles: surroundings.agentTitles,
      agentAppearances: surroundings.agentAppearances,
      endReason: move.endReason,
    });
  }, [
    discardPending,
    epicId,
    markLanded,
    move,
    setCompletedMove,
    surroundings.agentAppearances,
    surroundings.agentTitles,
    surroundings.toName,
    targetHostLabel,
    viewerId,
  ]);
  useEffect(
    () => () => setCompletedMove(epicId, null),
    [epicId, setCompletedMove],
  );
}

/** Watches a move this window started or saw freeze and posts one completion toast. */
function useWatchedMoveEnd(
  epicId: string,
  move: TaskMove | null,
  toName: string,
): void {
  const queryClient = useQueryClient();
  const userId = useCloudChatViewerId();
  const started = useTaskMoveDialogStore((state) => state.started);
  const moveKey =
    move === null ? null : taskMoveInstanceKey(epicId, move.moveId);
  const end = useTaskMoveDialogStore((state) =>
    moveKey === null ? undefined : state.moveEnds.get(moveKey),
  );
  const setMoveEnd = useTaskMoveDialogStore((state) => state.setMoveEnd);
  const ownStart =
    started !== null &&
    started.taskId === epicId &&
    started.moveId === move?.moveId;
  useEffect(() => {
    if (move === null) return;
    if (taskMoveFreezes(move)) {
      if (end === undefined) setMoveEnd(epicId, move.moveId, "watched");
      return;
    }
    if (end === "told") return;
    if (end !== "watched" && !ownStart) {
      if (move.state === "done" || move.state === "cancelled") {
        setMoveEnd(epicId, move.moveId, "told");
        rereadMovedTask(queryClient, epicId, userId);
      }
      return;
    }
    setMoveEnd(epicId, move.moveId, "told");
    if (move.state === "done") {
      rereadMovedTask(queryClient, epicId, userId);
      tellMoveOnce(userId, epicId, move.moveId, () => {
        toast(`Moved to ${toName}`);
      });
    } else if (move.state === "cancelled") {
      toast(taskMoveEndedLine(move, toName));
    }
  }, [move, toName, end, ownStart, epicId, userId, queryClient, setMoveEnd]);
}

function rereadMovedTask(
  queryClient: QueryClient,
  epicId: string,
  userId: string,
): void {
  invalidateTaskListsAfterTaskChange(
    queryClient,
    userId.length === 0 ? null : userId,
    epicId,
  );
  invalidateTaskLists(queryClient, epicId, MOVED_TASK_READS);
}

function usePersistedMoveHostLineage(
  epicId: string,
  move: TaskMove | null,
  hostLineage: ReadonlyMap<string, ChatMoveHostLineage>,
): void {
  const recordChatMoveSwap = useTaskMoveDialogStore(
    (state) => state.recordChatMoveSwap,
  );
  const activeMove =
    move !== null && move.state !== "cancelled" && move.state !== "requested"
      ? move
      : null;
  useEffect(() => {
    if (activeMove === null || hostLineage.size === 0) return;
    for (const chat of activeMove.chats) {
      const observed = hostLineage.get(chat.chatId);
      if (
        observed === undefined ||
        (observed.lineageHostIds.size === 0 &&
          observed.foreignHostIds.size === 0)
      ) {
        continue;
      }
      recordChatMoveSwap(epicId, activeMove.moveId, chat.chatId, {
        verifiedHostId: null,
        verifiedEpoch: null,
        fallbackApplied: false,
        lineageHostIds: observed.lineageHostIds,
        foreignHostIds: observed.foreignHostIds,
      });
    }
  }, [activeMove, epicId, hostLineage, recordChatMoveSwap]);
}

function useMovedTabSwap(input: {
  readonly epicId: string;
  readonly move: TaskMove | null;
  readonly titles: ReadonlyMap<string, string>;
  readonly tabRecords: MovedChatTabRecords;
}): void {
  const { epicId, move, titles, tabRecords } = input;
  const { placements, hostLineage, recordsLoaded } = tabRecords;
  const queryClient = useQueryClient();
  const userId = useCloudChatViewerId();
  const done = move?.state === "done" ? move : null;
  const offTarget = useEpicCanvasStore(
    (state) =>
      done !== null && movedChatTileOffTarget(state, epicId, done, tabRecords),
  );
  const placed =
    done === null
      ? ""
      : `${recordsLoaded ? "1" : "0"}\n${done.chats
          .filter((chat) => chat.state === "rekeyed")
          .map((chat) => {
            const record = placements.get(chat.chatId);
            const lineage = hostLineage.get(chat.chatId);
            const lineageKey =
              lineage === undefined
                ? ""
                : `${[...lineage.lineageHostIds].sort().join(",")}|${[...lineage.foreignHostIds].sort().join(",")}`;
            return `${chat.chatId}@${record?.hostId ?? ""}:${record?.ownerUserId ?? ""}:${record?.ownerEpoch ?? ""}:${lineageKey}`;
          })
          .join("\n")}`;
  const swap = useEffectEvent(() => {
    if (done === null) return;
    if (
      swapMovedTaskTabs({
        epicId,
        move: done,
        titles,
        records: placements,
        hostLineage,
        recordsLoaded,
      })
    ) {
      rereadMovedTask(queryClient, epicId, userId);
    }
  });
  const doneId = done?.moveId ?? "";
  useEffect(() => {
    swap();
  }, [doneId, placed, offTarget]);
}
