import { use, useEffect, useId, useRef, useState, type RefObject } from "react";
import { BotMessageSquare, Hourglass } from "lucide-react";
import { AgentStopButton } from "@/components/chat/agent-stop-button";
import { ChatDockCompactChip } from "@/components/chat/chat-dock-compact-chip";
import { ChatDockChipIcon } from "@/components/chat/chat-dock-compact-strip";
import {
  courierWorkingLineState,
  courierWorkingLineText,
  type CourierWorkingLineState,
} from "@/components/courier/courier-bot-doing";
import { useCourierBotDoing } from "@/components/courier/courier-skin-context";
import type {
  CourierWorker,
  CourierWorkerLists,
} from "@/components/courier/courier-worker-lists";
import { PROVIDER_ICON_CONFIG } from "@/components/home/data/harness-icon-map";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import { FAILURE_TONE } from "@/components/notifications/notification-indicator-tones";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { displayTitle } from "@/lib/display-title";
import type { AgentRow } from "@/hooks/agent/use-agent-stop-controls";
import { cn } from "@/lib/utils";
import { useEpicAgentActivity } from "@/stores/agent-activity-store";
import { openTaskChat } from "@/components/task-bots/task-panel/task-panel-open";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import {
  setWorkerListOpen,
  useWorkerListOpen,
  type WorkerList,
} from "@/stores/task-bots/working-agents-open-store";

/**
 * The least time one wording of the line stays up, so a turn moving quickly
 * between steps reads as steps rather than flicker.
 */
const COURIER_WORKING_LINE_HOLD_MS = 600;

const LIST_NAMES: Readonly<Record<WorkerList, string>> = {
  working: "Workers working",
  failed: "Workers failed",
};

/**
 * Above a bot's or a thread's message box: on the left a line saying what
 * this chat is doing now ("Thinking…", "Running a command…"), or, once its
 * own turn has ended while its workers work, a quieter "Waiting on
 * workers…". On the right, at the head of the row's chips, one chip counting
 * its workers that are working or waiting, and one counting those that
 * failed, each absent at zero. A chip opens its list under the row, above the
 * box, closing the other's; Escape closes it. Each row of a list shows the
 * worker's harness, names it, opens the worker's own chat as its tab beside
 * this one, and says what it is doing.
 *
 * In the working list a Stop, shown while the row is hovered or holds focus,
 * stops a worker with everything it started: on the workers this chat could
 * always stop from here (`stopTargets`, its own working descendants), routed
 * to each one's host as it always was. A worker counted here only through a
 * thread gets no Stop, so no one gets a Stop they did not have.
 *
 * The line is not a live region: a screen reader is not told each step, and
 * reads the line where it stands.
 */
export function CourierWorkingLine(props: {
  readonly epicId: string;
  /** The bot's or thread's own chat, whose lists these are. */
  readonly chatId: string;
  readonly workers: CourierWorkerLists;
  /** The chat's own working descendants, each with the host its Stop goes to. */
  readonly stopTargets: ReadonlyArray<AgentRow>;
  /** Whether this chat's own turn is running, or a message is queued to start one. */
  readonly working: boolean;
}) {
  const { epicId, chatId, workers } = props;
  const open = useWorkerListOpen(chatId);
  const mobileTarget = use(MobileTileOpenTargetContext);
  const botDoing = useCourierBotDoing();
  const workingChipRef = useRef<HTMLSpanElement | null>(null);
  const failedChipRef = useRef<HTMLSpanElement | null>(null);
  const listId = useId();
  const shownList: WorkerList | null =
    open !== null && workers[open].length > 0 ? open : null;
  const line = useHeldLine(
    courierWorkingLineState({
      working: props.working,
      doing: botDoing,
      workers: workers.working.length,
    }),
    workers.working.length,
  );
  const onOpenWorker = (worker: CourierWorker): void => {
    setWorkerListOpen(chatId, null);
    openTaskChat(epicId, worker.id, mobileTarget);
  };
  const toggle = (list: WorkerList): void => {
    setWorkerListOpen(chatId, shownList === list ? null : list);
  };
  return (
    // `contents`, so the line, the chips and the list lay out in the row
    // that holds them: the dock's chip row, where the line takes the slack on
    // the left, the chips stand at the head of the chips on the right, and
    // the list takes a line of its own under them.
    <div
      className="contents"
      data-testid="courier-working-line"
      // On touch each worker's Stop, 20-24px tall, gets a finger-sized hit
      // area.
      data-mobile-shell-touch-scope=""
    >
      <CourierStatusLine line={line} />
      <WorkingChip
        workers={workers.working}
        chipRef={workingChipRef}
        open={shownList === "working"}
        listId={listId}
        onToggle={() => {
          toggle("working");
        }}
      />
      <FailedChip
        count={workers.failed.length}
        chipRef={failedChipRef}
        open={shownList === "failed"}
        listId={listId}
        onToggle={() => {
          toggle("failed");
        }}
      />
      {shownList === null ? null : (
        <WorkerListPanel
          epicId={epicId}
          chatId={chatId}
          list={shownList}
          listId={listId}
          workers={workers[shownList]}
          stopTargets={props.stopTargets}
          chip={shownList === "working" ? workingChipRef : failedChipRef}
          onOpenWorker={onOpenWorker}
        />
      )}
    </div>
  );
}

/**
 * The line on the left. It takes the row's slack and no pointer, so the
 * conversation behind it still scrolls; a long wording truncates here. It
 * keeps room for its first word, so where the chips and an open list's
 * actions leave less than that, the chips take a line of their own under it
 * rather than leaving a line with no words. With nothing to say it still
 * takes the slack, so the chips keep to the right.
 */
function CourierStatusLine(props: { readonly line: HeldLine }) {
  const { line } = props;
  return (
    <div className="pointer-events-none mr-1.5 flex min-w-20 flex-1 basis-0">
      {line.text === null ? null : (
        <span
          data-testid="courier-working-status"
          data-waiting={line.waiting ? "" : undefined}
          // Opaque, as a chip is: the row it stands in has no fill of its
          // own, so the transcript scrolls behind it. It takes the pointer as
          // every opaque piece of the row does, so a press on it never
          // reaches the conversation hidden behind it.
          className={cn(
            "pointer-events-auto flex min-w-0 max-w-full items-center gap-1 rounded-md bg-canvas px-1.5 py-0.5 text-ui-sm font-medium",
            line.waiting ? "text-muted-foreground" : "text-info-foreground",
          )}
        >
          {/* The chat's own work moves; waiting on its workers stands still. */}
          {line.waiting ? (
            <Hourglass className="size-3 shrink-0" aria-hidden />
          ) : (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant="typing"
            />
          )}
          <span className="truncate">{line.text}</span>
        </span>
      )}
    </div>
  );
}

/** The chip counting the workers working or waiting; none at zero. */
function WorkingChip(props: {
  readonly workers: ReadonlyArray<CourierWorker>;
  readonly chipRef: RefObject<HTMLSpanElement | null>;
  readonly open: boolean;
  readonly listId: string;
  readonly onToggle: () => void;
}) {
  const count = props.workers.length;
  if (count === 0) return null;
  // The icon moves only while a worker is in a turn.
  const inTurn = props.workers.some((worker) => worker.activity === "working");
  return (
    <span
      ref={props.chipRef}
      className="pointer-events-auto inline-flex shrink-0 items-center"
    >
      <ChatDockCompactChip
        icon={<ChatDockChipIcon icon={BotMessageSquare} working={inTurn} />}
        text={`${count}`}
        working={inTurn}
        tone="default"
        lineDeltas={null}
        awake={false}
        label={`${count} working`}
        tooltipLines={{ name: "Workers", detail: `${count} working` }}
        pulseToken={null}
        expanded={props.open}
        controls={props.open ? props.listId : null}
        testId="courier-workers-chip"
        onClick={props.onToggle}
      />
    </span>
  );
}

/** The chip counting the workers that failed, in the failure tone; none at zero. */
function FailedChip(props: {
  readonly count: number;
  readonly chipRef: RefObject<HTMLSpanElement | null>;
  readonly open: boolean;
  readonly listId: string;
  readonly onToggle: () => void;
}) {
  const { count } = props;
  if (count === 0) return null;
  return (
    <span
      ref={props.chipRef}
      className="pointer-events-auto inline-flex shrink-0 items-center"
    >
      <ChatDockCompactChip
        icon={
          <FAILURE_TONE.Icon
            className={cn("size-3.5 shrink-0", FAILURE_TONE.className)}
            aria-hidden
          />
        }
        text={`${count}`}
        working={false}
        tone="failure"
        lineDeltas={null}
        awake={false}
        label={`${count} failed`}
        tooltipLines={{ name: "Workers", detail: `${count} failed` }}
        pulseToken={null}
        expanded={props.open}
        controls={props.open ? props.listId : null}
        testId="courier-failed-workers-chip"
        onClick={props.onToggle}
      />
    </span>
  );
}

/**
 * The open list, under the row. Escape anywhere in it, or on the chip that
 * opened it, closes it and leaves focus on that chip, in one press: a
 * worker's title shows a tooltip while it holds focus, and the tooltip's own
 * dismissal of the same key does not keep the list open.
 */
function WorkerListPanel(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly list: WorkerList;
  readonly listId: string;
  readonly workers: ReadonlyArray<CourierWorker>;
  readonly stopTargets: ReadonlyArray<AgentRow>;
  readonly chip: RefObject<HTMLSpanElement | null>;
  readonly onOpenWorker: (worker: CourierWorker) => void;
}) {
  const { chatId, chip: chipRef, list } = props;
  const { doing } = useEpicAgentActivity(props.epicId);
  const listRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const listNode = listRef.current;
    const chip = chipRef.current;
    if (listNode === null || chip === null) return undefined;
    // Listened to on the list and the chip alone, so only a key pressed in
    // them closes it; a dialog elsewhere keeps its own Escape.
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setWorkerListOpen(chatId, null);
      chip.querySelector("button")?.focus();
    };
    listNode.addEventListener("keydown", onKeyDown);
    chip.addEventListener("keydown", onKeyDown);
    return () => {
      listNode.removeEventListener("keydown", onKeyDown);
      chip.removeEventListener("keydown", onKeyDown);
    };
  }, [chatId, chipRef, list]);
  return (
    <div
      ref={listRef}
      id={props.listId}
      role="group"
      aria-label={LIST_NAMES[list]}
      data-worker-list={list}
      // Capped, so a long list leaves the conversation and the message box
      // in view and scrolls on its own.
      className="pointer-events-auto order-last flex max-h-[40vh] basis-full flex-col overflow-y-auto rounded-2xl border border-input bg-card p-1.25"
    >
      {props.workers.map((worker) => (
        <CourierWorkerRow
          key={worker.id}
          epicId={props.epicId}
          worker={worker}
          list={list}
          doing={doing.get(worker.id) ?? null}
          stopTarget={
            list === "working"
              ? (props.stopTargets.find((agent) => agent.id === worker.id) ??
                null)
              : null
          }
          onOpenWorker={props.onOpenWorker}
        />
      ))}
    </div>
  );
}

interface HeldLine {
  /** `null` while the line has nothing to say. */
  readonly text: string | null;
  readonly waiting: boolean;
}

/**
 * The line as drawn: a new wording replaces one that has been up for
 * {@link COURIER_WORKING_LINE_HOLD_MS}, and waits out the rest of that time
 * otherwise, landing on whatever is latest by then. "Working…", the line
 * between steps, has to last that long itself before it shows, so the gap
 * between two steps, or between the chat's last step and its wait on its
 * workers, never flashes it.
 *
 * Three exceptions, none of which is a wording to hold. Having nothing to say
 * shows at once, and so does the first wording after it. And the wait goes
 * the moment the last worker does, since it describes the working chip beside
 * it and must never stand without it. Leaving the wait for the chat's own turn
 * waits only the rest of its time, so the muted line does not outlast it.
 */
function useHeldLine(
  state: CourierWorkingLineState,
  workers: number,
): HeldLine {
  const text = courierWorkingLineText(state);
  const waiting = state.kind === "waiting";
  const between = state.kind === "bot" && state.doing === "working";
  const [shown, setShown] = useState<HeldLine>(() => ({ text, waiting }));
  if (
    shown.text !== text &&
    (text === null || shown.text === null || (shown.waiting && workers === 0))
  ) {
    setShown({ text, waiting });
  }
  // When the shown wording began.
  const shownAtRef = useRef<number | null>(null);
  useEffect(() => {
    shownAtRef.current = Date.now();
  }, [shown.text]);
  const leavingWait = shown.waiting;
  useEffect(() => {
    if (text === shown.text) return undefined;
    const shownAt = shownAtRef.current ?? Date.now();
    const rest = Math.max(
      0,
      COURIER_WORKING_LINE_HOLD_MS - (Date.now() - shownAt),
    );
    const timer = setTimeout(
      () => {
        setShown({ text, waiting });
      },
      between && !leavingWait ? COURIER_WORKING_LINE_HOLD_MS : rest,
    );
    return () => {
      clearTimeout(timer);
    };
  }, [text, waiting, between, shown.text, leavingWait]);
  return shown;
}

function CourierWorkerRow(props: {
  readonly epicId: string;
  readonly worker: CourierWorker;
  readonly list: WorkerList;
  /** The line its host reports for the tool it is running, if any. */
  readonly doing: string | null;
  /**
   * The worker as this chat could always stop it, with the host its Stop goes
   * to; `null` draws no Stop.
   */
  readonly stopTarget: AgentRow | null;
  readonly onOpenWorker: (worker: CourierWorker) => void;
}) {
  const { epicId, worker, list, stopTarget } = props;
  const name = displayTitle(worker.title, "agent");
  return (
    <div
      className="group/agent-row flex min-h-8.5 min-w-0 items-center gap-2.5 rounded-md pr-1 pl-2.5 hover:bg-foreground/5"
      data-testid="courier-worker-row"
      data-worker-state={workerState(worker, list)}
    >
      <WorkerHarnessIcon harnessId={worker.harnessId} />
      <TooltipWrapper
        label={worker.pendingMove ? name : "Open this worker"}
        side="top"
        sideOffset={undefined}
        align="start"
      >
        <Button
          type="button"
          variant="ghost"
          size="inline-xs-wrap"
          // A long name wraps in its half, leaving the rest for its state.
          className="max-w-1/2"
          // A worker whose chat is still being moved cannot be opened yet.
          disabled={worker.pendingMove}
          onClick={() => {
            props.onOpenWorker(worker);
          }}
        >
          {name}
        </Button>
      </TooltipWrapper>
      <WorkerStateText worker={worker} list={list} doing={props.doing} />
      {stopTarget === null ? null : (
        <span className="flex shrink-0 opacity-0 transition-opacity group-hover/agent-row:opacity-100 group-focus-within/agent-row:opacity-100 pointer-coarse:opacity-100">
          <AgentStopButton
            epicId={epicId}
            agentId={stopTarget.id}
            hostId={stopTarget.hostId}
            label="Stop"
            iconOnly
            testId={undefined}
          />
        </span>
      )}
    </div>
  );
}

/** The worker's harness, or the worker mark where it names none this app draws. */
function WorkerHarnessIcon(props: { readonly harnessId: string | null }) {
  const { harnessId } = props;
  if (harnessId !== null && Object.hasOwn(PROVIDER_ICON_CONFIG, harnessId)) {
    return <HarnessIcon harnessId={harnessId} className="size-4" />;
  }
  return <WorkerMark className="size-4" />;
}

/**
 * What a row says of its worker: in the working list, typing dots and the
 * line its host reports (else "Working") while it is in a turn, else
 * "Waiting"; in the failed list, "Failed".
 */
function WorkerStateText(props: {
  readonly worker: CourierWorker;
  readonly list: WorkerList;
  readonly doing: string | null;
}) {
  const state = workerState(props.worker, props.list);
  if (state === "failed") {
    return (
      <small className="min-w-0 flex-1 truncate text-ui-xs text-destructive">
        Failed
      </small>
    );
  }
  if (state === "waiting") {
    return (
      <small className="min-w-0 flex-1 truncate text-ui-xs text-muted-foreground">
        Waiting
      </small>
    );
  }
  const doing = props.doing ?? "Working";
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1.5 text-muted-foreground">
      <span className="flex shrink-0">
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant="typing"
        />
      </span>
      <TooltipWrapper
        label={doing}
        side="top"
        sideOffset={undefined}
        align="start"
      >
        {/* Wraps on touch, where the tooltip that holds the rest cannot
            open. */}
        <small className="min-w-0 flex-1 truncate text-ui-xs pointer-coarse:whitespace-normal">
          {doing}
        </small>
      </TooltipWrapper>
    </span>
  );
}

function workerState(
  worker: CourierWorker,
  list: WorkerList,
): "working" | "waiting" | "failed" {
  if (list === "failed") return "failed";
  return worker.activity === "working" ? "working" : "waiting";
}
