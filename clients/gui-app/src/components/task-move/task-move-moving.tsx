import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Dialog as DialogPrimitive } from "radix-ui";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { useInertEpicShell } from "@/components/epic-canvas/dialogs/use-inert-epic-shell";
import { useBlockingLayerClaim } from "@/components/layout/shell/blocking-layer-claim";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { BackdropDimSource } from "@/components/ui/backdrop-dim-source";
import { Button } from "@/components/ui/button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { invalidateTaskLists } from "@/hooks/chats/use-chat-continue-here";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { invalidateTaskListsAfterTaskChange } from "@/hooks/epic/use-epic-set-task-kind-mutation";
import { useFocusStopAgent } from "@/hooks/home-focus/use-focus-stop-agent-mutation";
import { useTaskMoveSendMutation } from "@/hooks/task-move/use-task-move-calls";
import {
  movedChatTileOffTarget,
  swapMovedTaskTabs,
  useTaskMove,
  useTaskMoveFreeze,
  useTaskMoveSurroundings,
} from "@/hooks/task-move/use-task-move-progress";
import { useSampledNowWhen } from "@/lib/relative-time";
import {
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
  useTaskMoveDialogStore,
  type WaitingTaskMoveRequest,
} from "@/stores/task-move/task-move-dialog-store";
import { useTaskMoveSetupStore } from "@/stores/task-move/task-move-setup-store";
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

/** Lean task-scoped progress modal (~24 words, genuine BotMascot per row). */
export function TaskMoveMovingView(props: {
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
    <>
      <DialogHeader>
        <DialogTitle>{model.title}</DialogTitle>
        <DialogDescription
          className="flex items-center gap-2"
          role={model.undoing ? "status" : undefined}
        >
          {model.undoing ? <WorkingDots /> : null}
          {model.description}
        </DialogDescription>
      </DialogHeader>
      <div
        className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4"
        data-testid="task-move-moving"
      >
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
                      <AgentSpinningDots
                        className={undefined}
                        testId={undefined}
                        variant={undefined}
                        tone="muted"
                      />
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
      </div>
      <DialogFooter className="items-center sm:justify-start">
        {model.canCancel || model.undoing ? (
          <Button
            type="button"
            variant="muted"
            size="sm"
            disabled={model.undoing || props.cancelling}
            onClick={actions.onCancel}
            data-testid="task-move-cancel"
          >
            {props.cancelling ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
                tone="muted"
              />
            ) : null}
            Cancel move
          </Button>
        ) : null}
        {model.finishing ? (
          <p className="text-ui-xs text-muted-foreground">Finishing the move</p>
        ) : null}
        <span className="flex-1" />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={model.undoing}
          onClick={actions.onHide}
        >
          Hide
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * The blocking box over the task's surface only: the rest of the app stays
 * usable, and the task's shell beside it is inert while it shows.
 */
export function TaskMoveSurfaceLayer(props: {
  readonly children: ReactNode;
}): ReactNode {
  const layerRef = useRef<HTMLDivElement | null>(null);
  useInertEpicShell(layerRef, true);
  useBlockingLayerClaim(true);
  return (
    <DialogPrimitive.Root open modal={false}>
      <div
        ref={layerRef}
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
          data-close-button="false"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            if (event.currentTarget instanceof HTMLElement) {
              event.currentTarget.focus();
            }
          }}
          onEscapeKeyDown={(event) => event.preventDefault()}
          onPointerDownOutside={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
          className="group/dialog-content absolute top-1/2 left-1/2 z-10 flex max-h-[min(85%,48rem)] w-[min(92%,40rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl bg-popover text-ui-sm text-popover-foreground shadow-2xl ring-1 ring-foreground/10 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95"
        >
          {props.children}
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
 * The task's move over its surface: debounced task-scoped progress modal while
 * moving (unless hidden). On `done`: swaps moved chat tabs, refreshes lists,
 * fires one `Moved to {Destination}` toast, and publishes completion for the
 * persistent `TaskMoveSetupStrip` — never blocking with a Done modal.
 */
export function TaskMoveLayer(props: { readonly epicId: string }): ReactNode {
  const { epicId } = props;
  const move = useTaskMove(epicId);
  const started = useTaskMoveDialogStore((state) =>
    state.started?.taskId === epicId ? state.started : null,
  );
  const hidden = useTaskMoveDialogStore(
    (state) => move !== null && state.hiddenMoveIds.has(move.moveId),
  );
  const surroundings = useTaskMoveSurroundings(epicId, move, started);
  const frozen = taskMoveFreezes(move);
  const movingModel =
    move !== null && frozen
      ? buildTaskMoveMovingModel(move, surroundings)
      : null;
  usePublishedFreeze(epicId, move, movingModel, surroundings.toName);
  usePublishedRequest(epicId, move, surroundings);
  usePublishedCompletedMove(epicId, move, surroundings);
  useWatchedMoveEnd(epicId, move, surroundings.toName);
  useMovedTabSwap({
    epicId,
    move,
    titles: surroundings.agentTitles,
    agentHosts: surroundings.agentHosts,
  });
  const moving = useMovingActions(epicId, move, surroundings);
  const slow = useSlowMoveSteps(move);
  const showSurface = useDebouncedSurfaceVisible(
    move?.moveId ?? null,
    movingModel !== null && !hidden,
  );
  if (move === null || movingModel === null || !showSurface) return null;
  return (
    <TaskMoveSurfaceLayer>
      <TaskMoveMovingView
        model={movingModel}
        slowLines={taskMoveSlowLines(move, surroundings, slow)}
        cancelling={moving.cancelling}
        stoppingChatId={moving.stoppingChatId}
        actions={moving.actions}
      />
    </TaskMoveSurfaceLayer>
  );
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
  const stop = useFocusStopAgent();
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
      if (moveId !== null) setMoveHidden(moveId, true);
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
 * The `38.5px` line above the task's tabs: shown ONLY when Hide was clicked
 * during a move (`TaskMoveHiddenBarView`), or while a transfer request waits
 * for its member (`TaskMoveRequestBar`). Never renders behind an open dialog.
 */
export function TaskMoveHiddenBar(props: {
  readonly epicId: string;
}): ReactNode {
  const frozen = useTaskMoveFreeze(props.epicId);
  const hidden = useTaskMoveDialogStore(
    (state) => frozen !== null && state.hiddenMoveIds.has(frozen.moveId),
  );
  const request = useTaskMoveDialogStore(
    (state) => state.requests.get(props.epicId) ?? null,
  );
  const setMoveHidden = useTaskMoveDialogStore((state) => state.setMoveHidden);
  if (frozen === null && request !== null) {
    return <TaskMoveRequestBar epicId={props.epicId} request={request} />;
  }
  if (frozen === null || !hidden) return null;
  return (
    <TaskMoveHiddenBarView
      line={frozen.line}
      onShow={() => setMoveHidden(frozen.moveId, false)}
    />
  );
}

export function TaskMoveHiddenBarView(props: {
  readonly line: string;
  readonly onShow: () => void;
}): ReactNode {
  const showRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const active = document.activeElement;
    if (active === null || active === document.body) showRef.current?.focus();
  }, []);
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
  const openAccept = useTaskMoveDialogStore((state) => state.openAccept);
  const send = useTaskMoveSendMutation((answer) => {
    if (answer.kind !== "refused") return;
    toast(taskMoveRequestRefusalSentence(answer.code, request.teamName));
  });
  let action: {
    readonly label: string;
    readonly primary: boolean;
    readonly run: () => void;
  } | null = null;
  if (request.action === "open") {
    action = {
      label: "Open request",
      primary: true,
      run: () =>
        openAccept({
          taskId: epicId,
          moveId: request.moveId,
          taskTitle: null,
          atOverview: false,
        }),
    };
  } else if (request.action === "cancel") {
    action = {
      label: "Cancel request",
      primary: false,
      run: () =>
        send.mutate({
          op: "cancel",
          body: { taskId: epicId, moveId: request.moveId },
        }),
    };
  }
  return (
    <TaskMoveRequestBarView
      line={request.line}
      action={action}
      pending={send.isPending}
    />
  );
}

function usePublishedRequest(
  epicId: string,
  move: TaskMove | null,
  surroundings: TaskMoveSurroundings,
): void {
  const setTaskRequest = useTaskMoveDialogStore(
    (state) => state.setTaskRequest,
  );
  const now = useSampledNowWhen(move?.state === "requested");
  const waiting =
    move === null ? null : taskMoveRequestLine(move, surroundings, now);
  const moveId = move?.moveId ?? null;
  const line = waiting?.line ?? null;
  const action = waiting?.action ?? null;
  const teamName = waiting?.teamName ?? "";
  useEffect(() => {
    setTaskRequest(
      epicId,
      moveId === null || line === null
        ? null
        : { moveId, line, action, teamName },
    );
  }, [epicId, moveId, line, action, teamName, setTaskRequest]);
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
    if (move === null || move.state !== "done") {
      setCompletedMove(epicId, null);
      return;
    }
    if (move.endReason !== "moved") {
      setCompletedMove(epicId, null);
      if (viewerId.length > 0) {
        discardPending(viewerId, epicId, move.moveId);
      }
      return;
    }
    if (viewerId.length > 0) {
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

/**
 * Watches a move this window started or saw freeze. On `done`: refreshes task
 * lists and fires a single non-blocking `Moved to {Destination}` toast (no
 * blocking Done modal). On cancel: fires its one-time notice toast.
 */
function useWatchedMoveEnd(
  epicId: string,
  move: TaskMove | null,
  toName: string,
): void {
  const queryClient = useQueryClient();
  const userId = useCloudChatViewerId();
  const started = useTaskMoveDialogStore((state) => state.started);
  const end = useTaskMoveDialogStore((state) =>
    move === null ? undefined : state.moveEnds.get(move.moveId),
  );
  const setMoveEnd = useTaskMoveDialogStore((state) => state.setMoveEnd);
  const ownStart =
    started !== null &&
    started.taskId === epicId &&
    started.moveId === move?.moveId;
  useEffect(() => {
    if (move === null) return;
    if (taskMoveFreezes(move)) {
      if (end === undefined) setMoveEnd(move.moveId, "watched");
      return;
    }
    if (end === "told") return;
    if (end !== "watched" && !ownStart) {
      if (move.state === "done" || move.state === "cancelled") {
        setMoveEnd(move.moveId, "told");
        rereadMovedTask(queryClient, epicId, userId);
      }
      return;
    }
    setMoveEnd(move.moveId, "told");
    if (move.state === "done") {
      rereadMovedTask(queryClient, epicId, userId);
      toast(`Moved to ${toName}`);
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

function useMovedTabSwap(input: {
  readonly epicId: string;
  readonly move: TaskMove | null;
  readonly titles: ReadonlyMap<string, string>;
  readonly agentHosts: ReadonlyMap<string, string>;
}): void {
  const { epicId, move, titles, agentHosts } = input;
  const queryClient = useQueryClient();
  const userId = useCloudChatViewerId();
  const done = move?.state === "done" ? move : null;
  const offTarget = useEpicCanvasStore(
    (state) =>
      done !== null && movedChatTileOffTarget(state, epicId, done, agentHosts),
  );
  const placed =
    done === null
      ? ""
      : done.chats
          .filter((chat) => chat.state === "rekeyed")
          .map((chat) => `${chat.chatId}@${agentHosts.get(chat.chatId) ?? ""}`)
          .join("\n");
  const swap = useEffectEvent(() => {
    if (done === null) return;
    if (
      swapMovedTaskTabs({ epicId, move: done, titles, records: agentHosts })
    ) {
      rereadMovedTask(queryClient, epicId, userId);
    }
  });
  const doneId = done?.moveId ?? "";
  useEffect(() => {
    swap();
  }, [doneId, placed, offTarget]);
}
