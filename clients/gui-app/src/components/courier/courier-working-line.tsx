import {
  use,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { BotMessageSquare, Hourglass } from "lucide-react";
import { AgentStopButton } from "@/components/chat/agent-stop-button";
import { ChatDockCompactChip } from "@/components/chat/chat-dock-compact-chip";
import { ChatDockChipIcon } from "@/components/chat/chat-dock-compact-strip";
import {
  COURIER_WORKING_LINE_WORDINGS,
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
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";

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
 * this chat is doing now ("Thinking", "Running a command", each followed by
 * typing dots), or, once its own turn has ended while its workers work, a
 * still "Waiting on workers". All of it in the muted text colour. On the right, at the head of the row's chips, one chip counting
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
  const open = useWorkerListOpen(epicId, chatId);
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
    setWorkerListOpen(epicId, chatId, null);
    openTaskChat(epicId, worker.id, mobileTarget);
  };
  const toggle = (list: WorkerList): void => {
    setWorkerListOpen(epicId, chatId, shownList === list ? null : list);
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
 * conversation behind it still scrolls. Its words are never cut while the row
 * can hold them: it keeps room for its longest wording, the same whatever it
 * says now, so where the chips and an open list's actions leave less than
 * that, they take a line of their own under it, and do so for every step
 * alike rather than moving as the words change. Only a row too narrow for the
 * words alone cuts them, with the typing dots, or the hourglass's "…", as the
 * one sign of it. With nothing to say it still takes the slack, so the chips
 * keep to the right.
 */
function CourierStatusLine(props: { readonly line: HeldLine }) {
  const { line } = props;
  return (
    <div className="pointer-events-none mr-1.5 flex max-w-full min-w-0 flex-[1_0_auto]">
      {line.text === null ? null : (
        // The longest wording, unseen, in the line's own cell: the cell is as
        // wide as it, and the line drawn over it hugs its own words. The one
        // column can shrink below it, clipping the unseen wordings, where the
        // row is too narrow for them; the line then cuts its words to fit.
        <span className="grid max-w-full min-w-0 grid-cols-[minmax(0,1fr)] overflow-hidden">
          {COURIER_WORKING_LINE_WORDINGS.map((wording) => (
            <span
              key={wording}
              aria-hidden
              className={cn(
                STATUS_LINE_BOX,
                "invisible col-start-1 row-start-1 select-none",
              )}
            >
              <span className="whitespace-nowrap">{wording}</span>
              <span className={cn(TYPING_DOTS_WIDTH, "shrink-0")} />
            </span>
          ))}
          <span
            data-testid="courier-working-status"
            data-waiting={line.waiting ? "" : undefined}
            // Opaque, as a chip is: the row it stands in has no fill of its
            // own, so the transcript scrolls behind it. It takes the pointer
            // as every opaque piece of the row does, so a press on it never
            // reaches the conversation hidden behind it.
            // Muted, as a chat app's typing indicator is: it says the chat is
            // busy without asking to be read.
            className={cn(
              STATUS_LINE_BOX,
              "pointer-events-auto col-start-1 row-start-1 max-w-full min-w-0 justify-self-start bg-canvas",
            )}
          >
            {/* The chat's own work moves: its words, then typing dots after
                them (the words carry no "…" of their own, and are clipped,
                not given one, so the dots stay the only dots). Waiting on its
                workers stands still, behind an hourglass. */}
            {line.waiting ? (
              <Hourglass className="size-3 shrink-0" aria-hidden />
            ) : null}
            <span
              className={
                line.waiting
                  ? "truncate"
                  : "min-w-0 overflow-hidden whitespace-nowrap"
              }
            >
              {line.text}
            </span>
            {line.waiting ? null : (
              <AgentSpinningDots
                className="shrink-0"
                testId={undefined}
                variant="typing"
                restOpacity={STATUS_DOTS_REST_OPACITY}
              />
            )}
          </span>
        </span>
      )}
    </div>
  );
}

/** The line's box: its words, an icon or dots beside them, its padding. */
const STATUS_LINE_BOX =
  "flex items-center gap-1 rounded-md px-1.5 py-0.5 text-ui-sm font-medium text-muted-foreground";

/**
 * How faint the line's typing dots get, at the bottom of their pulse and when
 * motion is reduced. At this floor they keep the same 4.5:1 against the
 * line's background as its words, in both themes, where the app's usual 0.3
 * falls below 2:1; they still pulse, and they stay in the muted colour.
 */
const STATUS_DOTS_REST_OPACITY = 0.9;

/** The chip counting the workers working or waiting; none at zero. */
function WorkingChip({
  workers,
  chipRef,
  open,
  listId,
  onToggle,
}: {
  readonly workers: ReadonlyArray<CourierWorker>;
  readonly chipRef: RefObject<HTMLSpanElement | null>;
  readonly open: boolean;
  readonly listId: string;
  readonly onToggle: () => void;
}) {
  const count = workers.length;
  if (count === 0) return null;
  // The icon moves only while a worker is in a turn.
  const inTurn = workers.some((worker) => worker.activity === "working");
  return (
    <span
      ref={chipRef}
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
        expanded={open}
        controls={open ? listId : null}
        testId="courier-workers-chip"
        onClick={onToggle}
      />
    </span>
  );
}

/** The chip counting the workers that failed, in the failure tone; none at zero. */
function FailedChip({
  count,
  chipRef,
  open,
  listId,
  onToggle,
}: {
  readonly count: number;
  readonly chipRef: RefObject<HTMLSpanElement | null>;
  readonly open: boolean;
  readonly listId: string;
  readonly onToggle: () => void;
}) {
  if (count === 0) return null;
  return (
    <span
      ref={chipRef}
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
        expanded={open}
        controls={open ? listId : null}
        testId="courier-failed-workers-chip"
        onClick={onToggle}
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
  const { epicId, chatId, chip: chipRef, list } = props;
  const { doing } = useEpicAgentActivity(epicId);
  const listRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const listNode = listRef.current;
    const chip = chipRef.current;
    if (listNode === null || chip === null) return undefined;
    // Listened to on the list and the chip alone, so only a key pressed in
    // them closes it; a dialog elsewhere keeps its own Escape.
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (useEpicDndStore.getState().activeSource !== null) return;
      event.preventDefault();
      setWorkerListOpen(epicId, chatId, null);
      chip.querySelector("button")?.focus();
    };
    listNode.addEventListener("keydown", onKeyDown);
    chip.addEventListener("keydown", onKeyDown);
    return () => {
      listNode.removeEventListener("keydown", onKeyDown);
      chip.removeEventListener("keydown", onKeyDown);
    };
  }, [epicId, chatId, chipRef, list]);
  return (
    <div
      ref={listRef}
      id={props.listId}
      role="group"
      aria-label={LIST_NAMES[list]}
      data-worker-list={list}
      // Capped, so a long list leaves the conversation and the message box
      // in view and scrolls on its own. One grid whose columns every row
      // shares (each row is a subgrid of it): the harness icon; the title,
      // taking what is left; the state, as wide as the widest state up to
      // 40% of the row, so every state starts at one x; and, in the working
      // list, Stop, whose column is there on every row so the states do not
      // move when it shows. The outer columns are sized by their content:
      // a row's own padding counts as a margin on its first and last cells,
      // and a fixed column would let it run into the gap.
      className={cn(
        "pointer-events-auto order-last grid max-h-[40vh] basis-full content-start gap-x-2.5 overflow-y-auto rounded-2xl border border-input bg-card p-1.25",
        list === "working"
          ? "grid-cols-[auto_minmax(0,1fr)_fit-content(40%)_auto]"
          : "grid-cols-[auto_minmax(0,1fr)_fit-content(40%)]",
      )}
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
 * otherwise, landing on whatever is latest by then. "Working", the line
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
    // A row of the list's shared columns. Every cell is at least the row's
    // height and centres its content in it, and the row aligns them at the
    // top: with a mouse a row is one line of one height. On touch, where no
    // tooltip can hold the rest, the title and the state may each take two
    // lines; the row grows to its tallest, never over the next row, and the
    // icon, both first lines and Stop stay level. A touch row is at least 44px
    // and its first line sits in the middle of that, so the 44px a finger gets
    // around its title and its Stop stays inside it: a tap never reaches the
    // next row's worker.
    <div
      className="group/agent-row col-span-full grid grid-cols-subgrid items-start rounded-md pr-1 pl-2.5 hover:bg-foreground/5"
      data-testid="courier-worker-row"
      data-worker-state={workerState(worker, list)}
    >
      <span className={ROW_CELL}>
        <WorkerHarnessIcon harnessId={worker.harnessId} />
      </span>
      <span
        className={cn(
          ROW_CELL,
          "min-w-0 pointer-coarse:items-start",
          TOUCH_TITLE_PAD,
        )}
      >
        <TooltipWrapper
          label={
            // A worker whose chat is still being moved cannot be opened yet,
            // so its label is its name alone. Its button is disabled and takes
            // no pointer, so the label hangs on a box around it.
            worker.pendingMove ? (
              name
            ) : (
              <span className="flex flex-col">
                <span>{name}</span>
                <span>Open this worker</span>
              </span>
            )
          }
          side="top"
          sideOffset={undefined}
          align="start"
        >
          {worker.pendingMove ? (
            <span
              className="flex max-w-full min-w-0"
              data-testid="courier-worker-pending-title"
            >
              {workerTitleButton(name, true, () => {
                props.onOpenWorker(worker);
              })}
            </span>
          ) : (
            // The button itself, not a component around it: the tooltip's
            // trigger hands its hover and focus handlers to this element.
            workerTitleButton(name, false, () => {
              props.onOpenWorker(worker);
            })
          )}
        </TooltipWrapper>
      </span>
      <WorkerStateText worker={worker} list={list} doing={props.doing} />
      {list === "working" ? (
        <span className={ROW_CELL}>
          {stopTarget === null ? null : (
            <span className="flex opacity-0 transition-opacity group-hover/agent-row:opacity-100 group-focus-within/agent-row:opacity-100 pointer-coarse:opacity-100">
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
        </span>
      ) : null}
    </div>
  );
}

/**
 * The worker's title, opening its chat. One line (two on touch), cut with an
 * ellipsis where it runs out of room; the whole name is its tooltip and what a
 * screen reader reads.
 */
function workerTitleButton(
  name: string,
  disabled: boolean,
  onOpen: () => void,
): ReactNode {
  return (
    <Button
      type="button"
      variant="ghost"
      size="inline-xs"
      className="max-w-full min-w-0 shrink justify-start pointer-coarse:text-left"
      disabled={disabled}
      onClick={onOpen}
    >
      <span className="truncate pointer-coarse:line-clamp-2 pointer-coarse:whitespace-normal">
        {name}
      </span>
    </Button>
  );
}

/**
 * A cell of a worker's row: the row's height, its content centred in it. With
 * a mouse that is the dock's own row height (`min-h-8`, as every list in the
 * dock), so it scales with the app's text size. On touch it is 44 CSS pixels
 * at any text size: the 44px a finger gets around a control is measured in
 * pixels, and a row any shorter would let it reach the next row's.
 */
const ROW_CELL = "flex min-h-8 items-center pointer-coarse:min-h-[44px]";

/**
 * On touch, the padding that puts a cell's first 1rem line in the middle of
 * the row's first 44px, level with the cells {@link ROW_CELL} centres.
 */
const TOUCH_FIRST_LINE_PAD = "pointer-coarse:py-[calc((44px-1rem)/2)]";

/**
 * {@link TOUCH_FIRST_LINE_PAD} for the title, less the 1px border its button
 * draws around its line, so its text sits level with the state's.
 */
const TOUCH_TITLE_PAD = "pointer-coarse:py-[calc((44px-1rem)/2-1px)]";

/**
 * The width of the typing dots (three 0.1875rem dots, 2.5px apart, as
 * `.working-dots` in index.css draws them), for a spacer that stands where
 * they would at every text size.
 */
const TYPING_DOTS_WIDTH = "w-[calc(0.5625rem+5px)]";

/** The worker's harness, or the worker mark where it names none this app draws. */
function WorkerHarnessIcon(props: { readonly harnessId: string | null }) {
  const { harnessId } = props;
  if (harnessId !== null && Object.hasOwn(PROVIDER_ICON_CONFIG, harnessId)) {
    return <HarnessIcon harnessId={harnessId} className="size-4 shrink-0" />;
  }
  return <WorkerMark className="size-4 shrink-0" />;
}

/**
 * A row's state cell: its first line level with the row's other cells (a 1rem
 * line padded to the row's 2rem, or to 44px on touch), its text starting at
 * the column's start so every row's state starts at one x.
 */
const STATE_CELL = cn(
  "flex min-w-0 items-start py-2 text-ui-xs",
  TOUCH_FIRST_LINE_PAD,
);

/**
 * What a row says of its worker, in the state column: in the working list,
 * typing dots and the line its host reports (else "Working") while it is in a
 * turn, else "Waiting"; in the failed list, "Failed".
 */
function WorkerStateText(props: {
  readonly worker: CourierWorker;
  readonly list: WorkerList;
  readonly doing: string | null;
}) {
  const state = workerState(props.worker, props.list);
  if (state === "failed") {
    return (
      <span className={cn(STATE_CELL, "text-destructive")}>
        <small className="min-w-0 truncate text-ui-xs">Failed</small>
      </span>
    );
  }
  if (state === "waiting") {
    return (
      <span className={cn(STATE_CELL, "gap-1.5 text-muted-foreground")}>
        {/* Where a working row's typing dots stand, so its word lines up
            with theirs. */}
        <span className={cn(TYPING_DOTS_WIDTH, "shrink-0")} aria-hidden />
        <small className="min-w-0 truncate text-ui-xs">Waiting</small>
      </span>
    );
  }
  const doing = props.doing ?? "Working";
  return (
    <span className={cn(STATE_CELL, "gap-1.5 text-muted-foreground")}>
      <span className="flex h-4 shrink-0 items-center">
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
        {/* Wraps to two lines on touch, where the tooltip that holds the
            rest cannot open, then is cut. */}
        <small className="min-w-0 flex-1 truncate text-ui-xs pointer-coarse:line-clamp-2 pointer-coarse:whitespace-normal">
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
