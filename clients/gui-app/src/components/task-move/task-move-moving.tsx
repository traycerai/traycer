import { appServerClock } from "@/lib/clock/app-server-clock";
import {
  QueryClientContext,
  useQueryClient,
  type QueryClient,
  type MutationFilters,
} from "@tanstack/react-query";
import { Dialog as DialogPrimitive } from "radix-ui";
import { useInertEpicShell } from "@/components/epic-canvas/dialogs/use-inert-epic-shell";
import { useBlockingLayerClaim } from "@/components/layout/shell/blocking-layer-claim";
import { BackdropDimSource } from "@/components/ui/backdrop-dim-source";
import {
  Check,
  ChevronRight,
  Info,
  Move,
  TriangleAlert,
  Undo2,
  XIcon,
} from "lucide-react";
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
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { DialogDescription } from "@/components/ui/dialog";
import { invalidateTaskLists } from "@/hooks/chats/use-chat-continue-here";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { invalidateTaskListsAfterTaskChange } from "@/hooks/epic/use-epic-set-task-kind-mutation";
import {
  useIsMutatingOf,
  useMutationStateOf,
} from "@/hooks/use-mutation-state-of";
import { agentMutationKeys } from "@/lib/query-keys";
import { taskMoveMutationKeys } from "@/lib/query-keys/task-move-query-keys";
import { TaskMoveSourceActivity } from "./task-move-source-activity";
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
  MOVE_STEPS,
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

function MoveProgressBar({
  model,
}: {
  readonly model: TaskMoveMovingModel;
}): ReactNode {
  if (model.step === "unknown") return null;
  // The bar marks the current step, not an estimate of time remaining.
  const stage =
    model.step === "undo" ? undefined : MOVE_STEPS.indexOf(model.step) + 1;
  return (
    <div
      role="progressbar"
      aria-label="Move"
      aria-valuetext={model.stepTitle}
      aria-valuemin={1}
      aria-valuemax={MOVE_STEPS.length}
      aria-valuenow={stage}
      className="h-1.5 overflow-hidden rounded-full bg-foreground/8"
    >
      <div
        className={cn(
          "h-full rounded-full bg-ring transition-[width] duration-500 motion-reduce:transition-none",
          stage === 1 && (model.saved * 2 > model.total ? "w-5/12" : "w-1/5"),
          stage === 2 && "w-2/3",
          stage === 3 && "w-11/12",
          stage === undefined && "w-1/8 motion-safe:animate-pulse",
        )}
      />
    </div>
  );
}

function ProgressSteps({
  model,
}: {
  readonly model: TaskMoveMovingModel;
}): ReactNode {
  const titles = {
    save: "Save the latest work",
    copy: "Copy the chats",
    handover: `Hand over to ${model.toName}`,
  };
  const current = MOVE_STEPS.findIndex((step) => step === model.step);
  if (current < 0) return null;
  return (
    <ol className="divide-y rounded-lg border">
      {MOVE_STEPS.map((step, index) => (
        <li
          key={step}
          aria-current={index === current ? "step" : undefined}
          className={cn(
            "flex min-h-10.5 items-center gap-2.5 px-3.5 py-1.5",
            index > current && "text-muted-foreground",
          )}
        >
          {index === current ? (
            <AgentSpinningDots
              className="size-5"
              testId={undefined}
              variant="ring"
              tone="inherit"
            />
          ) : (
            <span
              aria-hidden
              className={cn(
                "grid size-5 shrink-0 place-items-center rounded-full",
                index < current
                  ? "bg-success/20 text-success-foreground"
                  : "border",
              )}
            >
              {index < current ? <Check className="size-3.5" /> : null}
            </span>
          )}
          <span
            className={cn("min-w-0 flex-1", index === current && "font-medium")}
          >
            {titles[step]}
            {index < current ? <span className="sr-only">, done</span> : null}
          </span>
          {step === "save" && model.step === "save" ? (
            <span
              className="text-muted-foreground tabular-nums"
              data-testid="task-move-moved-count"
            >
              {model.saved} of {model.total} saved
            </span>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

interface ChatProgressProps {
  readonly taskId: string;
  readonly stoppingChatIds: readonly string[];
  readonly onStop: TaskMoveMovingActions["onStop"];
}

function ChatProgressRow({
  row,
  taskId,
  stoppingChatIds,
  onStop,
}: ChatProgressProps & {
  readonly row: TaskMoveMovingModel["rows"][number];
}): ReactNode {
  const stopping = stoppingChatIds.includes(row.chatId);
  return (
    <li className="flex min-h-10.5 flex-wrap items-center gap-x-2.5 gap-y-1 px-3.5 py-1">
      <BotMascot
        chatId={row.chatId}
        appearance={row.appearance}
        taskId={taskId}
        size="xs"
      />
      <span className="min-w-0 flex-1 basis-16 font-medium">{row.title}</span>
      <span
        className="text-[0.8125rem] text-muted-foreground"
        data-testid="task-move-agent-status"
      >
        {row.status}
      </span>
      {row.canStop ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-disabled={stopping}
          onClick={() => {
            if (!stopping) onStop(row.chatId);
          }}
        >
          {stopping ? <WorkingDots /> : null}
          Stop answer
        </Button>
      ) : null}
    </li>
  );
}

function ChatProgress({
  model,
  ...props
}: ChatProgressProps & {
  readonly model: TaskMoveMovingModel;
}): ReactNode {
  const live = model.rows.filter((row) => !row.savedCopy);
  const copies = model.rows.filter((row) => row.savedCopy);
  const primary = [];
  const more = [];
  for (const [index, row] of live.entries()) {
    if (live.length <= 3 || index < 2 || row.canStop) primary.push(row);
    else more.push(row);
  }
  if (model.rows.length === 0) return null;
  function list(
    rows: TaskMoveMovingModel["rows"],
    summary: string | null,
    source: string | null,
  ): ReactNode {
    if (rows.length === 0) return null;
    const items = (
      <ul className="divide-y">
        {rows.map((row) => (
          <ChatProgressRow key={row.chatId} row={row} {...props} />
        ))}
      </ul>
    );
    if (summary === null) return items;
    return (
      <Collapsible>
        <CollapsibleTrigger className="group flex min-h-10.5 w-full items-center">
          <span className="flex w-full items-center justify-between gap-2 px-3.5 py-1.5">
            {summary}
            {source ? (
              <span className="ml-auto text-[0.8125rem] text-muted-foreground">
                from {source}
              </span>
            ) : null}
            <ChevronRight
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground group-data-[state=open]:rotate-90"
            />
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent>{items}</CollapsibleContent>
      </Collapsible>
    );
  }
  return (
    <div className="divide-y rounded-lg border">
      {list(primary, null, null)}
      {list(more, `and ${more.length} more`, null)}
      {list(
        copies,
        copies.length > 2 ? `${copies.length} saved copies` : null,
        model.copySource,
      )}
    </div>
  );
}

function UndoSummary({
  model,
}: {
  readonly model: TaskMoveMovingModel;
}): ReactNode {
  if (!model.sourceOwner && !model.sourceComputers) return null;
  return (
    <dl className="divide-y rounded-lg border">
      {model.sourceOwner ? (
        <div className="grid grid-cols-[minmax(0,9rem)_1fr] gap-2 px-3.5 py-2">
          <dt className="text-muted-foreground">Owns and pays</dt>
          <dd className="font-medium">{model.sourceOwner}</dd>
        </div>
      ) : null}
      {model.sourceComputers ? (
        <div className="grid grid-cols-[minmax(0,9rem)_1fr] gap-2 px-3.5 py-2">
          <dt className="text-muted-foreground">Bots run on</dt>
          <dd className="font-medium">{model.sourceComputers}</dd>
        </div>
      ) : null}
    </dl>
  );
}

export function TaskMoveMovingView(props: {
  readonly taskTitle: string;
  readonly route: TaskMoveRoute;
  readonly taskId: string;
  readonly model: TaskMoveMovingModel;
  readonly returned?: string | null;
  readonly slowLines: ReadonlyArray<string>;
  readonly cancelling: boolean;
  readonly stoppingChatIds: readonly string[];
  readonly actions: TaskMoveMovingActions;
}): ReactNode {
  const { model, actions } = props;
  const undoing = model.step === "undo";
  const Icon = model.offline ? TriangleAlert : Move;
  const StatusIcon = undoing ? Undo2 : Icon;
  return (
    <TaskMoveSurfaceLayer onHide={actions.onHide}>
      <TaskMoveFrame
        title={undoing ? "Cancelling the move" : `Moving “${props.taskTitle}”`}
        subtitle={<MoveRoute {...props.route} />}
        bodyTestId="task-move-moving"
        strip={
          <MoveStrip>
            <div className="flex items-start gap-2">
              <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span>{model.note}</span>
            </div>
          </MoveStrip>
        }
        footer={
          <>
            {model.canCancel ? (
              <Button
                type="button"
                variant="ghost"
                aria-disabled={props.cancelling}
                onClick={() => {
                  if (!props.cancelling) actions.onCancel();
                }}
                data-testid="task-move-cancel"
              >
                {props.cancelling ? <WorkingDots /> : null}
                <span>Cancel move</span>
              </Button>
            ) : null}
            <Button type="button" variant="outline" onClick={actions.onHide}>
              Hide
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4.5">
          <div className="flex items-center gap-3.5 py-1">
            <span
              className={cn(
                "grid size-11 shrink-0 place-items-center rounded-xl",
                model.offline
                  ? "bg-warning/20 text-warning-foreground"
                  : "bg-foreground/8",
              )}
            >
              <StatusIcon aria-hidden className="size-5.5" />
            </span>
            <div className="min-w-0">
              <h3 className="text-[1.1875rem] leading-6.5 font-semibold text-balance">
                {model.headline}
              </h3>
              <DialogDescription>{model.description}</DialogDescription>
              <div role="status" aria-live="polite" aria-atomic="true">
                <span className="sr-only">
                  {model.stepTitle}
                  {model.offline ? `. ${model.headline}` : null}
                </span>
                {props.returned ? (
                  <span className="text-success-foreground">
                    {" "}
                    {props.returned}
                  </span>
                ) : null}
              </div>
            </div>
          </div>
          <MoveProgressBar model={model} />
          <ProgressSteps model={model} />
          {undoing ? <UndoSummary model={model} /> : null}
          <ChatProgress
            taskId={props.taskId}
            model={model}
            stoppingChatIds={props.stoppingChatIds}
            onStop={actions.onStop}
          />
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

/** An inconclusive directory read is not evidence that a computer came back. */
function useReturnedComputer(
  moveId: string | null,
  model: TaskMoveMovingModel | null,
  online: ReadonlySet<string>,
): string | null {
  const [tracked, setTracked] = useState<{
    moveId: string | null;
    offline: ReadonlyMap<string, string>;
    message: string | null;
  }>({ moveId: null, offline: new Map(), message: null });
  const offline = new Map(moveId === tracked.moveId ? tracked.offline : []);
  const back: string[] = [];
  for (const [id, label] of offline) {
    if (!online.has(id)) continue;
    offline.delete(id);
    back.push(`${label} is back.`);
  }
  if (moveId !== null && model) {
    for (const [id, label] of model.waitingFor) {
      if (!online.has(id)) offline.set(id, label);
    }
  }
  if (
    moveId !== tracked.moveId ||
    back.length > 0 ||
    offline.size !== tracked.offline.size
  ) {
    setTracked({
      moveId,
      offline,
      message: back.length > 0 ? back.join(" ") : null,
    });
  }
  const { message } = tracked;
  useEffect(() => {
    if (message === null) return;
    const timeout = window.setTimeout(
      () => setTracked((current) => ({ ...current, message: null })),
      6000,
    );
    return () => window.clearTimeout(timeout);
  }, [message]);
  return message;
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
  // The review can discover a move from another window and offer “Show the move”.
  const reviewing = useTaskMoveDialogStore(
    (state) =>
      state.target?.taskId === epicId || state.acceptTarget?.taskId === epicId,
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
  const returned = useReturnedComputer(
    move?.state === "preparing" ? moveKey : null,
    movingModel,
    surroundings.onlineHostIds,
  );
  const showSurface = useDebouncedSurfaceVisible(
    move?.moveId ?? null,
    movingModel !== null && !hidden && !reviewing,
  );
  if (move === null || movingModel === null || !showSurface) return null;
  return (
    <>
      {surroundings.localSources.map((source) => (
        <TaskMoveSourceActivity
          key={source.hostId}
          source={source}
          taskId={epicId}
          record={surroundings.recordTurns}
        />
      ))}
      <TaskMoveActiveSurface
        returned={returned}
        epicId={epicId}
        move={move}
        movingModel={movingModel}
        route={{
          from: progressPlace(move.from, surroundings),
          to:
            move.to.kind === "team" && surroundings.startedHere
              ? { kind: "team", name: surroundings.toName }
              : progressPlace(move.to, surroundings),
        }}
        surroundings={surroundings}
      />
    </>
  );
}

function TaskMoveActiveSurface(props: {
  readonly returned: string | null;
  readonly epicId: string;
  readonly move: TaskMove;
  readonly movingModel: TaskMoveMovingModel;
  readonly route: TaskMoveRoute;
  readonly surroundings: TaskMoveProgressContext;
}): ReactNode {
  const moving = useMovingActions(props.epicId, props.move, props.surroundings);
  const slow = useSlowMoveSteps(props.move, props.movingModel.step);
  const taskTitle = useRegisteredEpicTitle(props.epicId);
  return (
    <TaskMoveMovingView
      taskTitle={taskTitle ?? "this task"}
      route={props.route}
      taskId={props.epicId}
      model={props.movingModel}
      returned={props.returned}
      slowLines={taskMoveSlowLines(props.move, props.surroundings, slow)}
      cancelling={moving.cancelling}
      stoppingChatIds={moving.stoppingChatIds}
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

function useSlowMoveSteps(
  move: TaskMove,
  step: TaskMoveMovingModel["step"],
): TaskMoveSlowSteps {
  const waitingKey =
    step === "save"
      ? move.chats
          .filter(
            (chat) => chat.state === "pending" && chat.sourceHostId !== null,
          )
          .map((chat) => chat.chatId)
          .join("\n")
      : "";
  const undoKey = step === "undo" ? `undo\n${move.moveId}` : "";
  const finishKey = step === "handover" ? `finish\n${move.moveId}` : "";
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

function cancelFilter(taskId: string, moveId: string): MutationFilters {
  return {
    mutationKey: taskMoveMutationKeys.send(),
    predicate: ({ state: { variables: call } }) =>
      typeof call === "object" &&
      call !== null &&
      "op" in call &&
      call.op === "cancel" &&
      "body" in call &&
      typeof call.body === "object" &&
      call.body !== null &&
      "taskId" in call.body &&
      call.body.taskId === taskId &&
      "moveId" in call.body &&
      call.body.moveId === moveId,
  };
}

function pendingStop(
  variables: unknown,
  epicId: string,
  move: TaskMove,
): string | null {
  if (
    typeof variables !== "object" ||
    variables === null ||
    !("epicId" in variables) ||
    variables.epicId !== epicId ||
    !("agentId" in variables) ||
    !("hostId" in variables)
  )
    return null;
  return (
    move.chats.find(
      (chat) =>
        chat.chatId === variables.agentId &&
        chat.sourceHostId === variables.hostId,
    )?.chatId ?? null
  );
}

function useMovingActions(
  epicId: string,
  move: TaskMove,
  surroundings: TaskMoveProgressContext,
): {
  readonly actions: TaskMoveMovingActions;
  readonly cancelling: boolean;
  readonly stoppingChatIds: readonly string[];
} {
  const setMoveHidden = useTaskMoveDialogStore((state) => state.setMoveHidden);
  const stop = useStopAgentOnHost();
  const send = useTaskMoveSendMutation((answer) => {
    if (answer.kind === "refused") {
      toast(taskMoveRefusalSentence(answer.code, surroundings.toName));
    }
  });
  const { moveId } = move;
  const queryClient = useQueryClient();
  const cancel = cancelFilter(epicId, moveId);
  const cancelling = useIsMutatingOf(cancel) > 0;
  const stoppingChatIds = useMutationStateOf(
    { mutationKey: agentMutationKeys.stop(), status: "pending" },
    (mutation) => pendingStop(mutation.state.variables, epicId, move),
  ).filter((id) => id !== null);
  const actions: TaskMoveMovingActions = {
    onCancel: () => {
      if (!queryClient.isMutating(cancel)) {
        send.mutate({ op: "cancel", body: { taskId: epicId, moveId } });
      }
    },
    onHide: () => {
      pendingFocusShowKey = taskMoveInstanceKey(epicId, moveId);
      setMoveHidden(epicId, moveId, true);
    },
    onStop: (chatId) => {
      const hostId = move.chats.find(
        (chat) => chat.chatId === chatId,
      )?.sourceHostId;
      if (!hostId || !surroundings.canStopNow(chatId)) return;
      if (
        queryClient.isMutating({
          mutationKey: agentMutationKeys.stop(),
          predicate: (mutation) =>
            pendingStop(mutation.state.variables, epicId, move) === chatId,
        })
      )
        return;
      stop.mutate({ hostId, epicId, agentId: chatId, cascade: false });
    },
  };
  return {
    actions,
    cancelling,
    stoppingChatIds,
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
      className="mx-2 my-1 flex shrink-0 items-center gap-2 rounded-lg border bg-foreground/3 py-1.5 pr-2 pl-4"
      data-testid="task-move-hidden-bar"
    >
      <p className="min-w-0 flex-1 wrap-anywhere">{props.line}</p>
      <Button
        ref={showRef}
        type="button"
        variant="outline"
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
    started?.viewerId === userId &&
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
