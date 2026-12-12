import { use, useEffect, useId, useRef, useState } from "react";
import { BotMessageSquare, Hourglass } from "lucide-react";
import { AgentStopButton } from "@/components/chat/agent-stop-button";
import { ChatDockCompactChip } from "@/components/chat/chat-dock-compact-chip";
import { ChatDockChipIcon } from "@/components/chat/chat-dock-compact-strip";
import {
  courierWorkingLineState,
  courierWorkingLineText,
  workersPhrase,
  type CourierWorkingLineState,
} from "@/components/courier/courier-bot-doing";
import { useCourierBotDoing } from "@/components/courier/courier-skin-context";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import type { AgentRow } from "@/hooks/agent/use-agent-stop-controls";
import { useEpicAgentActivity } from "@/stores/agent-activity-store";
import { openTaskChat } from "@/components/task-bots/task-panel/task-panel-open";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import {
  setWorkingAgentsOpen,
  useWorkingAgentsOpen,
} from "@/stores/task-bots/working-agents-open-store";

/**
 * The least time one wording of the line stays up, so a turn moving quickly
 * between steps reads as steps rather than flicker.
 */
const COURIER_WORKING_LINE_HOLD_MS = 600;

/**
 * Above a bot's message box while it works, leading the dock's chip row: a
 * line saying what the bot is doing now ("Thinking…", "Running a command…"),
 * or, once its own turn has ended while workers it started still run, a
 * quieter "Waiting on N workers…". While workers run, a chip at the head of
 * the row's chips counts them and opens their list under the row, above the
 * box; Escape closes it. Each row of the list names the worker and what it is
 * doing, opens the worker's own chat as its tab beside this one, and, from a
 * Stop shown while the row is hovered or holds focus, stops it with
 * everything it started.
 *
 * The line is not a live region: a screen reader is not told each step, and
 * reads the line where it stands.
 */
export function CourierWorkingLine(props: {
  readonly epicId: string;
  /** The bot's own chat, whose list this is. */
  readonly chatId: string;
  readonly agents: ReadonlyArray<AgentRow>;
  /** Whether the bot's own turn is running, or a message is queued to start one. */
  readonly working: boolean;
}) {
  const { epicId, chatId, agents } = props;
  const open = useWorkingAgentsOpen(chatId);
  const mobileTarget = use(MobileTileOpenTargetContext);
  const { doing } = useEpicAgentActivity(epicId);
  const botDoing = useCourierBotDoing();
  const chipRef = useRef<HTMLSpanElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const listId = useId();
  const count = agents.length;
  const listShown = open && count > 0;
  const line = useHeldLine(
    courierWorkingLineState({
      working: props.working,
      doing: botDoing,
      workers: count,
    }),
    count,
  );
  // Escape from anywhere in the list, or on the chip, closes the list and
  // leaves focus on the chip.
  useEffect(() => {
    const list = listRef.current;
    const chip = chipRef.current;
    if (!listShown || list === null || chip === null) return undefined;
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setWorkingAgentsOpen(chatId, false);
      chip.querySelector("button")?.focus();
    };
    list.addEventListener("keydown", onKeyDown);
    chip.addEventListener("keydown", onKeyDown);
    return () => {
      list.removeEventListener("keydown", onKeyDown);
      chip.removeEventListener("keydown", onKeyDown);
    };
  }, [chatId, listShown]);
  const onOpenAgent = (agent: AgentRow): void => {
    setWorkingAgentsOpen(chatId, false);
    openTaskChat(epicId, agent.id, mobileTarget);
  };
  const workersWorking = agents.some((agent) => agent.activity === "turn");
  return (
    // `contents`, so the line, the chip and the list lay out in the row that
    // holds them: the dock's chip row, where the line takes the slack on the
    // left, the chip stands at the head of the chips on the right, and the
    // list takes a line of its own under them.
    <div
      className="contents"
      data-testid="courier-working-line"
      // On touch each worker's Stop, 20-24px tall, gets a finger-sized hit
      // area.
      data-mobile-shell-touch-scope=""
    >
      {/* Takes the row's slack and no pointer, so the conversation behind it
          still scrolls; a long wording truncates here. It keeps room for its
          first word, so where the chips and an open list's actions leave less
          than that, the chips take a line of their own under it rather than
          leaving a line with no words. */}
      <div className="pointer-events-none mr-1.5 flex min-w-20 flex-1 basis-0">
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
          {/* The bot's own work moves; waiting on its workers stands still. */}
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
      </div>
      {count > 0 ? (
        <span
          ref={chipRef}
          className="pointer-events-auto inline-flex shrink-0 items-center"
        >
          <ChatDockCompactChip
            icon={
              <ChatDockChipIcon
                icon={BotMessageSquare}
                working={workersWorking}
              />
            }
            text={`${count}`}
            working={workersWorking}
            lineDeltas={null}
            awake={false}
            label={workersPhrase(count)}
            tooltipLines={{ name: "Workers", detail: `${count} running` }}
            pulseToken={null}
            expanded={open}
            controls={listShown ? listId : null}
            testId="courier-workers-chip"
            onClick={() => {
              setWorkingAgentsOpen(chatId, !open);
            }}
          />
        </span>
      ) : null}
      {listShown ? (
        <div
          ref={listRef}
          id={listId}
          role="group"
          aria-label="Workers working"
          // Capped, so a long list leaves the conversation and the message
          // box in view and scrolls on its own.
          className="pointer-events-auto order-last flex max-h-[40vh] basis-full flex-col overflow-y-auto rounded-2xl border border-input bg-card p-1.25"
        >
          {agents.map((agent) => (
            <CourierAgentRow
              key={agent.id}
              epicId={epicId}
              agent={agent}
              doing={agentDoing(doing, agent)}
              onOpenAgent={onOpenAgent}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

interface HeldLine {
  readonly text: string;
  readonly waiting: boolean;
}

/**
 * The line as drawn: a new wording replaces one that has been up for
 * {@link COURIER_WORKING_LINE_HOLD_MS}, and waits out the rest of that time
 * otherwise, landing on whatever is latest by then. "Working…", the line
 * between steps, has to last that long itself before it shows, so the gap
 * between two steps, or between the bot's last step and its wait on its
 * workers, never flashes it.
 *
 * The wait is the exception, because it describes the workers chip beside
 * it: while it is drawn it reads the chip's live count, a new count being the
 * same wording, and it goes the moment the last worker does, so it never
 * stands without its chip. Leaving it for the bot's own turn waits only the
 * rest of its time, so the muted line does not outlast the wait.
 */
function useHeldLine(
  state: CourierWorkingLineState,
  workers: number,
): HeldLine {
  const text = courierWorkingLineText(state);
  const waiting = state.kind === "waiting";
  const between = state.kind === "bot" && state.doing === "working";
  const [shown, setShown] = useState<HeldLine>(() => ({ text, waiting }));
  if (shown.waiting) {
    const live: HeldLine =
      workers === 0
        ? { text, waiting }
        : {
            text: courierWorkingLineText({ kind: "waiting", workers }),
            waiting: true,
          };
    if (live.text !== shown.text) setShown(live);
  }
  // When the shown wording began: a new count on the wait is not a new one.
  const shownKey = shown.waiting ? WAITING_KEY : shown.text;
  const shownAtRef = useRef<number | null>(null);
  useEffect(() => {
    shownAtRef.current = Date.now();
  }, [shownKey]);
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

/** {@link useHeldLine}'s key for the wait, whatever its count. */
const WAITING_KEY = "waiting";

function CourierAgentRow(props: {
  readonly epicId: string;
  readonly agent: AgentRow;
  readonly doing: string;
  readonly onOpenAgent: (agent: AgentRow) => void;
}) {
  const { epicId, agent } = props;
  return (
    <div className="group/agent-row flex min-h-8.5 min-w-0 items-center gap-2.5 rounded-md pr-1 pl-2.5 hover:bg-foreground/5">
      <span className="flex shrink-0 text-muted-foreground">
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant="typing"
        />
      </span>
      <TooltipWrapper
        label="Open this worker"
        side="top"
        sideOffset={undefined}
        align="start"
      >
        <Button
          type="button"
          variant="ghost"
          size="inline-xs-wrap"
          // A long name wraps in its half, leaving the rest for what it does.
          className="max-w-1/2"
          onClick={() => {
            props.onOpenAgent(agent);
          }}
        >
          {agent.title}
        </Button>
      </TooltipWrapper>
      <TooltipWrapper
        label={props.doing}
        side="top"
        sideOffset={undefined}
        align="start"
      >
        {/* Wraps on touch, where the tooltip that holds the rest cannot
            open. */}
        <small className="min-w-0 flex-1 truncate text-ui-xs text-muted-foreground pointer-coarse:whitespace-normal">
          {props.doing}
        </small>
      </TooltipWrapper>
      <span className="flex shrink-0 opacity-0 transition-opacity group-hover/agent-row:opacity-100 group-focus-within/agent-row:opacity-100 pointer-coarse:opacity-100">
        <AgentStopButton
          epicId={epicId}
          agentId={agent.id}
          hostId={agent.hostId}
          label="Stop"
          iconOnly
          testId={undefined}
        />
      </span>
    </div>
  );
}

/**
 * One line of what a worker is doing: the line its host reports for the tool
 * it is running, else its state.
 */
function agentDoing(
  doing: ReadonlyMap<string, string>,
  agent: AgentRow,
): string {
  const line = doing.get(agent.id);
  if (line !== undefined) return line;
  return agent.activity === "background"
    ? "Running in the background"
    : "Working";
}
