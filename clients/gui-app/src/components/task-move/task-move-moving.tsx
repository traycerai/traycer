import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Dialog as DialogPrimitive } from "radix-ui";
import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { useInertEpicShell } from "@/components/epic-canvas/dialogs/use-inert-epic-shell";
import { useBlockingLayerClaim } from "@/components/layout/shell/blocking-layer-claim";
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
import { useTaskMoveSendMutation } from "@/hooks/task-move/use-task-move-calls";
import {
  movedChatTileOffTarget,
  swapMovedTaskTabs,
  useTaskMove,
  useTaskMoveFreeze,
  useTaskMoveNudge,
  useTaskMoveSurroundings,
} from "@/hooks/task-move/use-task-move-progress";
import { useHostBinding } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { toastFromHostError } from "@/lib/host-error-toast";
import { useSampledNowWhen } from "@/lib/relative-time";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  taskMoveRefusalSentence,
  taskMoveRequestRefusalSentence,
} from "@/lib/task-move/task-move-overview";
import {
  buildTaskMoveFinalModel,
  buildTaskMoveMovingModel,
  taskMoveEndedLine,
  taskMoveFreezes,
  taskMoveHiddenLine,
  taskMoveRequestLine,
  type TaskMoveFinalModel,
  type TaskMoveFolderProblem,
  type TaskMoveMovingModel,
  type TaskMoveSurroundings,
  taskMoveSlowLines,
  type TaskMoveSlowSteps,
} from "@/lib/task-move/task-move-progress";
import {
  useTaskMoveDialogStore,
  type WaitingTaskMoveRequest,
} from "@/stores/task-move/task-move-dialog-store";
import { TaskMoveRequestBarView } from "./task-move-request";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";

/** Every read a moved chat's old owner or computer shows. */
const MOVED_TASK_READS = [
  "epic.listCloudChats",
  "epic.listTaskHosts",
  "epic.listCollaborators",
  "epic.listChatRecords",
];

export interface TaskMoveMovingActions {
  readonly onCancel: () => void;
  readonly onHide: () => void;
  readonly onStop: (chatId: string) => void;
  readonly onProblem: (
    problem: TaskMoveFolderProblem,
    answer: "retry" | "without-code",
  ) => void;
}

/** One line of the card: a name, its grey sub line, a status on the right. */
function MovingRow(props: {
  readonly title: string;
  readonly children: ReactNode;
  readonly status: ReactNode;
}): ReactNode {
  return (
    <li className="flex items-center gap-3 border-t px-3 py-2 first:border-t-0">
      <div className="min-w-0 flex-1">
        <p className="truncate">{props.title}</p>
        {props.children}
      </div>
      <span className="flex shrink-0 items-center gap-2 text-ui-xs text-muted-foreground">
        {props.status}
      </span>
    </li>
  );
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

/** The moving dialog's bands, drawn from its model alone. */
export function TaskMoveMovingView(props: {
  readonly model: TaskMoveMovingModel;
  /** Muted lines for a step that is taking long; empty otherwise. */
  readonly slowLines: ReadonlyArray<string>;
  readonly cancelling: boolean;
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
        <div className="flex items-center gap-3">
          <div
            aria-hidden
            className="h-1.5 flex-1 overflow-hidden rounded-full bg-foreground/8"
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
            {model.moved} of {model.total} agents
          </p>
        </div>
        <ul className="rounded-md border">
          {model.prep === null ? null : (
            <MovingRow
              title={model.prep.title}
              status={
                <>
                  {model.prep.working ? <WorkingDots /> : null}
                  {model.prep.status}
                </>
              }
            >
              <p className="text-ui-xs text-muted-foreground">
                {model.prep.sub}
              </p>
            </MovingRow>
          )}
          {model.problems.map((problem) => (
            <MovingRow
              key={`${problem.sourceHostId}\n${problem.folderPath}`}
              title={problem.title}
              status={null}
            >
              <p
                className="text-ui-xs text-foreground"
                data-testid="task-move-problem"
              >
                {problem.line}
              </p>
              <span className="mt-2 flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => actions.onProblem(problem, "without-code")}
                >
                  Move it without code
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => actions.onProblem(problem, "retry")}
                >
                  Try again
                </Button>
              </span>
            </MovingRow>
          ))}
          {model.rows.map((row) => (
            <MovingRow
              key={row.chatId}
              title={row.title}
              status={
                <>
                  {row.working ? <WorkingDots /> : null}
                  <span data-testid="task-move-agent-status">{row.status}</span>
                  {row.canStop ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => actions.onStop(row.chatId)}
                    >
                      Stop now
                    </Button>
                  ) : null}
                </>
              }
            >
              {null}
            </MovingRow>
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
            disabled={model.undoing || props.cancelling}
            onClick={actions.onCancel}
            data-testid="task-move-cancel"
          >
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
          disabled={model.undoing}
          onClick={actions.onHide}
        >
          Hide
        </Button>
      </DialogFooter>
    </>
  );
}

/** "Moved to <team>": who owns the task now and where its agents run. */
export function TaskMoveFinalView(props: {
  readonly model: TaskMoveFinalModel;
  readonly onDone: () => void;
}): ReactNode {
  const { model } = props;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{model.title}</DialogTitle>
        <DialogDescription>
          {model.before}
          <span className="whitespace-nowrap">{model.where}</span>
          {model.after}
        </DialogDescription>
      </DialogHeader>
      {model.paused.length === 0 ? null : (
        <div
          className="flex flex-col gap-2 px-5 pb-4 text-ui-sm text-muted-foreground"
          data-testid="task-move-paused"
        >
          {model.paused.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      )}
      <DialogFooter>
        <Button type="button" onClick={props.onDone}>
          Done
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * The blocking box over the task's surface only: the rest of the app stays
 * usable, as the schema migration's modal leaves it, and the task's shell
 * beside it is inert while it shows.
 */
export function TaskMoveSurfaceLayer(props: {
  readonly children: ReactNode;
}): ReactNode {
  const layerRef = useRef<HTMLDivElement | null>(null);
  useInertEpicShell(layerRef, true);
  // Raised with `modal={false}`, so no app-wide barrier says a surface the
  // person must answer is up; this does, as the schema migration's modal.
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
            // The box takes focus itself: no control shows a ring at rest.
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
 * The task's move over its surface: the blocking moving dialog while the move
 * freezes the task (unless hidden), then "Moved to <team>" for a move this
 * window watched. Driven by the task's own `get`, so a reopened app finds a
 * move under way. On `done` every open tab of a moved chat is swapped to its
 * new computer.
 */
export function TaskMoveLayer(props: { readonly epicId: string }): ReactNode {
  const { epicId } = props;
  const { move, readAt, switchedOff } = useTaskMove(epicId);
  const started = useTaskMoveDialogStore((state) =>
    state.started?.taskId === epicId ? state.started : null,
  );
  const hidden = useTaskMoveDialogStore(
    (state) => move !== null && state.hiddenMoveIds.has(move.moveId),
  );
  const surroundings = useTaskMoveSurroundings(epicId, move, started);
  const hostKey = moveHostKey(move, surroundings.agentHosts);
  const hostIds = useMemo(
    () => (hostKey.length === 0 ? [] : hostKey.split("\n")),
    [hostKey],
  );
  const nudge = useTaskMoveNudge(epicId, hostIds);
  const frozen = taskMoveFreezes(move);
  const movingModel =
    move !== null && frozen
      ? buildTaskMoveMovingModel(move, surroundings)
      : null;
  usePublishedFreeze(epicId, move, movingModel, surroundings.toName);
  usePublishedRequest(epicId, move, surroundings);
  useMoveNudges(move, readAt, hidden, nudge);
  const finalMoveId = useWatchedMoveEnd(
    epicId,
    move,
    hidden,
    surroundings.toName,
  );
  const ended = useSwitchedOffEnd(
    epicId,
    move,
    switchedOff,
    surroundings.toName,
  );
  useMovedTabSwap({
    epicId,
    move,
    ended,
    titles: surroundings.agentTitles,
    agentHosts: surroundings.agentHosts,
  });
  const moving = useMovingActions(epicId, move, surroundings, nudge);
  const slow = useSlowMoveSteps(move);
  const setFinalMoveId = useTaskMoveDialogStore(
    (state) => state.setFinalMoveId,
  );
  const showFinal = move?.state === "done" && move.moveId === finalMoveId;
  const blocking = (movingModel !== null && !hidden) || showFinal;
  if (move === null || !blocking) return null;
  return (
    <TaskMoveSurfaceLayer>
      {movingModel === null ? (
        <TaskMoveFinalView
          model={buildTaskMoveFinalModel(move, surroundings)}
          onDone={() => setFinalMoveId(null)}
        />
      ) : (
        <TaskMoveMovingView
          model={movingModel}
          slowLines={taskMoveSlowLines(move, surroundings, slow)}
          cancelling={moving.cancelling}
          actions={moving.actions}
        />
      )}
    </TaskMoveSurfaceLayer>
  );
}

const SLOW_STEP_MS = 2 * 60 * 1000;

/** How long a move that is still waiting goes before its computers are asked again. */
const NUDGE_AGAIN_MS = 30_000;

/**
 * When each agent was first seen waiting at its first step, and when the undo
 * was first seen, read against the app's minute clock: no timer of its own.
 */
function useSlowMoveSteps(move: TaskMove | null): TaskMoveSlowSteps {
  const waitingKey =
    move === null
      ? ""
      : move.chats
          .filter((chat) => chat.state === "pending")
          .map((chat) => chat.chatId)
          .join("\n");
  const undoKey = move?.state === "rolling_back" ? `undo\n${move.moveId}` : "";
  // Every agent arrived and every folder is settled (ready or left behind), so
  // only the owner change is left. A failed folder waits for the person and a
  // folder still being brought has its own row, so neither counts; the step is
  // new when the last of them settles, and the clock starts there. The owner
  // change waits up to a minute for the server's next pass, so two minutes is
  // past what is normal.
  const finishKey =
    move !== null &&
    move.state !== "rolling_back" &&
    move.chats.length > 0 &&
    move.chats.every(
      (chat) => chat.state === "adopted" || chat.state === "rekeyed",
    ) &&
    move.folders.every(
      (folder) => folder.state === "ready" || folder.state === "skipped",
    )
      ? `finish\n${move.moveId}`
      : "";
  const key = `${waitingKey}\n\n${undoKey}\n\n${finishKey}`;
  // When each step was first seen, kept across renders and advanced during
  // render when the steps change (the derived-state idiom). The minute clock
  // below only ever lags the time taken here, so a line can come late, never
  // early.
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

/** The move's computers, as one key so the nudge stays the same callback. */
function moveHostKey(
  move: TaskMove | null,
  agentHosts: ReadonlyMap<string, string>,
): string {
  if (move === null) return "";
  const hosts = move.chats.flatMap((chat) => {
    const hostId = agentHosts.get(chat.chatId);
    return hostId === undefined ? [] : [hostId];
  });
  if (move.targetHostId !== null) hosts.push(move.targetHostId);
  return hosts.join("\n");
}

/**
 * Asks the move's computers to catch up while the move prepares or rolls
 * back, again every `NUDGE_AGAIN_MS` on the move's own poll until it leaves
 * that state, once when it first reads `committed` or `done` (so the target
 * announces the adopted chats now, not at its next pass), and each time its
 * hidden dialog is shown again. A nudge that did not get through is tried
 * again after `NUDGE_AGAIN_MS`.
 */
function useMoveNudges(
  move: TaskMove | null,
  readAt: number,
  hidden: boolean,
  nudge: () => void,
): void {
  const last = useRef<{ readonly key: string; readonly at: number } | null>(
    null,
  );
  const repeats =
    move !== null &&
    (move.state === "preparing" || move.state === "rolling_back");
  const key =
    move !== null &&
    (repeats || move.state === "committed" || move.state === "done")
      ? `${move.moveId}:${move.state}`
      : null;
  useEffect(() => {
    if (key === null) {
      last.current = null;
      return;
    }
    const now = Date.now();
    if (
      last.current !== null &&
      last.current.key === key &&
      (!repeats || now - last.current.at < NUDGE_AGAIN_MS)
    ) {
      return;
    }
    last.current = { key, at: now };
    nudge();
  }, [key, repeats, readAt, nudge]);
  const wasHidden = useRef(hidden);
  useEffect(() => {
    if (wasHidden.current && !hidden) nudge();
    wasHidden.current = hidden;
  }, [hidden, nudge]);
}

/** Cancel, Hide, Stop now and a folder problem's answers, for the dialog. */
function useMovingActions(
  epicId: string,
  move: TaskMove | null,
  surroundings: TaskMoveSurroundings,
  nudge: () => void,
): { readonly actions: TaskMoveMovingActions; readonly cancelling: boolean } {
  const setMoveHidden = useTaskMoveDialogStore((state) => state.setMoveHidden);
  const binding = useHostBinding();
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
      const client =
        hostId === undefined ? null : resolveNamedHostClient(binding, hostId);
      if (client === null) return;
      client
        .request("agent.stop", { epicId, agentId: chatId, cascade: false })
        .then(nudge, (error: unknown) => {
          if (error instanceof HostRpcError) {
            toastFromHostError(error, "Couldn't stop the agent.");
          } else {
            toast.error("Couldn't stop the agent.");
          }
        });
    },
    onProblem: (problem, answer) => {
      if (moveId === null) return;
      send.mutate(
        {
          op: "problem",
          body: {
            taskId: epicId,
            moveId,
            sourceHostId: problem.sourceHostId,
            folderPath: problem.folderPath,
            answer,
          },
        },
        { onSuccess: nudge },
      );
    },
  };
  return { actions, cancelling: send.isPending };
}

/**
 * The quiet line above the task's tabs: the way back to a hidden moving
 * dialog ("Moving to Acme · 2 of 6 agents" and Show), or a request waiting
 * for its member's answer. Reads what the task's moving layer published.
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
  // Hide drops focus with the dialog: it lands here, on the way back.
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

/** A waiting request's line, with Open for its member and Cancel request for an Admin. */
function TaskMoveRequestBar(props: {
  readonly epicId: string;
  readonly request: WaitingTaskMoveRequest;
}): ReactNode {
  const { epicId, request } = props;
  const openAccept = useTaskMoveDialogStore((state) => state.openAccept);
  const send = useTaskMoveSendMutation((answer) => {
    if (answer.kind !== "refused") return;
    toast(
      answer.code === "MOVE_ENDED"
        ? taskMoveRequestRefusalSentence(answer.code, request.teamName)
        : taskMoveRefusalSentence(answer.code, request.teamName),
    );
  });
  let action: { readonly label: string; readonly run: () => void } | null =
    null;
  if (request.action === "open") {
    action = {
      label: "Open request",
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
      run: () =>
        send.mutate(
          { op: "cancel", body: { taskId: epicId, moveId: request.moveId } },
          {
            onError: () => {
              toast.error("Couldn't cancel the request. Try again.");
            },
          },
        ),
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

/** Publishes a request waiting on the task for its quiet line, and withdraws it. */
function usePublishedRequest(
  epicId: string,
  move: TaskMove | null,
  surroundings: TaskMoveSurroundings,
): void {
  const setTaskRequest = useTaskMoveDialogStore(
    (state) => state.setTaskRequest,
  );
  const waiting =
    move === null ? null : taskMoveRequestLine(move, surroundings);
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

/**
 * Publishes the freeze for the task's read-only surfaces (chat composer,
 * artifacts, comments, sharing, the hidden bar), and withdraws it when the
 * move ends or the layer leaves.
 */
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

/**
 * The move this window watched end: `done` answers the move id whose final
 * view shows (a hidden dialog gets a toast instead), a cancel its one line.
 * A move read only after it ended (a reopened app) shows nothing, but the
 * task's lists are read again.
 */
function useWatchedMoveEnd(
  epicId: string,
  move: TaskMove | null,
  hidden: boolean,
  toName: string,
): string | null {
  const queryClient = useQueryClient();
  const userId = useCloudChatViewerId();
  const started = useTaskMoveDialogStore((state) => state.started);
  const watched = useTaskMoveDialogStore(
    (state) => move !== null && state.watchedMoveIds.has(move.moveId),
  );
  const told = useTaskMoveDialogStore(
    (state) => move !== null && state.toldMoveIds.has(move.moveId),
  );
  const finalMoveId = useTaskMoveDialogStore((state) => state.finalMoveId);
  const setFinalMoveId = useTaskMoveDialogStore(
    (state) => state.setFinalMoveId,
  );
  const watchMove = useTaskMoveDialogStore((state) => state.watchMove);
  const markMoveTold = useTaskMoveDialogStore((state) => state.markMoveTold);
  const ownStart =
    started !== null &&
    started.taskId === epicId &&
    started.moveId === move?.moveId;
  useEffect(() => {
    if (move === null) return;
    if (taskMoveFreezes(move)) {
      watchMove(move.moveId);
      return;
    }
    // Held in the store, so a return to the task tells nothing twice.
    if (told) return;
    if (!watched && !ownStart) {
      // A move first read after it ended (a window that was hidden, a second
      // window, a reopened app): nothing to show, but the lists are stale.
      if (move.state === "done" || move.state === "cancelled") {
        markMoveTold(move.moveId);
        rereadMovedTask(queryClient, epicId, userId);
      }
      return;
    }
    markMoveTold(move.moveId);
    if (move.state === "done") {
      rereadMovedTask(queryClient, epicId, userId);
      if (hidden) toast(`Moved to ${toName}`);
      else setFinalMoveId(move.moveId);
    } else if (move.state === "cancelled") {
      toast(taskMoveEndedLine(move, toName));
    }
  }, [
    move,
    hidden,
    toName,
    told,
    watched,
    ownStart,
    epicId,
    userId,
    queryClient,
    watchMove,
    markMoveTold,
    setFinalMoveId,
  ]);
  return finalMoveId;
}

/**
 * Reads the moved task again everywhere it shows: the task lists (it is
 * filed under its new owner), its chat records, its chats' hosts and who has
 * access.
 */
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

/**
 * The task's move the app was following when the server stopped answering it
 * because moving was switched off. Such a move has ended, and the server no
 * longer says how: the moved task's lists are read again once, and a move last
 * seen committed (it can only end moved) is returned as done so its tabs are
 * swapped. A plain toast says it ended; no final view shows an outcome the app
 * cannot verify.
 */
function useSwitchedOffEnd(
  epicId: string,
  move: TaskMove | null,
  switchedOff: boolean,
  toName: string,
): TaskMove | null {
  const queryClient = useQueryClient();
  const userId = useCloudChatViewerId();
  const [followed, setFollowed] = useState<TaskMove | null>(null);
  let following = followed;
  if (move !== null) following = taskMoveFreezes(move) ? move : null;
  if (following !== followed) setFollowed(following);
  const lost = switchedOff && move === null ? followed : null;
  const told = useTaskMoveDialogStore(
    (state) => lost !== null && state.toldMoveIds.has(lost.moveId),
  );
  const markMoveTold = useTaskMoveDialogStore((state) => state.markMoveTold);
  const ended = useMemo(
    () =>
      lost?.state === "committed" ? { ...lost, state: "done" as const } : null,
    [lost],
  );
  useEffect(() => {
    if (lost === null || told) return;
    markMoveTold(lost.moveId);
    rereadMovedTask(queryClient, epicId, userId);
    toast(ended === null ? "The move ended." : `Moved to ${toName}`);
  }, [lost, told, ended, toName, epicId, userId, queryClient, markMoveTold]);
  return ended;
}

const NO_HOSTS: ReadonlyMap<string, string> = new Map();

/**
 * On `done`, every open tab of a moved chat that still sits on a computer the
 * chat has left is swapped for one on the computer its record names, and the
 * task's lists are read again so nothing shows the old owner. It runs when the
 * move ends, when a moved chat's record host changes and when such a tab
 * opens later (a notification sent before the move, a reopened closed tab, a
 * restored layout), and never touches a tab on another computer. `ended` is a
 * move that ended without the app seeing `done`.
 */
function useMovedTabSwap(input: {
  readonly epicId: string;
  readonly move: TaskMove | null;
  readonly ended: TaskMove | null;
  readonly titles: ReadonlyMap<string, string>;
  readonly agentHosts: ReadonlyMap<string, string>;
}): void {
  const { epicId, move, ended, titles, agentHosts } = input;
  const queryClient = useQueryClient();
  const userId = useCloudChatViewerId();
  const done = move?.state === "done" ? move : ended;
  // The computer each chat's record named while the move ran: the source.
  const [seen, setSeen] = useState<{
    readonly moveId: string;
    readonly hosts: ReadonlyMap<string, string>;
  }>({ moveId: "", hosts: NO_HOSTS });
  if (move !== null) {
    const kept = seen.moveId === move.moveId ? seen.hosts : NO_HOSTS;
    const added =
      move.state === "done"
        ? []
        : [...agentHosts].filter(([chatId]) => !kept.has(chatId));
    if (kept !== seen.hosts || added.length > 0) {
      setSeen({
        moveId: move.moveId,
        hosts: new Map([...kept, ...added]),
      });
    }
  }
  const sourceHosts = seen.hosts;
  const hosts = useMemo(
    () => ({ record: agentHosts, source: sourceHosts }),
    [agentHosts, sourceHosts],
  );
  const offTarget = useEpicCanvasStore(
    (state) =>
      done !== null && movedChatTileOffTarget(state, epicId, done, hosts),
  );
  // Where each moved chat's record names it: a change is a chat that moved on.
  const placed =
    done === null
      ? ""
      : done.chats
          .filter((chat) => chat.state === "rekeyed")
          .map((chat) => `${chat.chatId}@${agentHosts.get(chat.chatId) ?? ""}`)
          .join("\n");
  const judged = useRef("");
  const swap = useEffectEvent((firstLook: boolean) => {
    if (done === null) return;
    if (
      swapMovedTaskTabs({
        epicId,
        move: done,
        titles,
        hosts,
        unseenSources: firstLook,
      })
    ) {
      rereadMovedTask(queryClient, epicId, userId);
    }
  });
  const doneId = done?.moveId ?? "";
  useEffect(() => {
    // A chat whose source this window never saw is judged on the first look
    // at the move and when its record moves, not when a tab opens.
    const look = `${doneId}\n${placed}`;
    const firstLook = judged.current !== look;
    judged.current = look;
    swap(firstLook);
    // `offTarget` is read only to run this again when such a tab opens.
  }, [doneId, placed, offTarget]);
}
