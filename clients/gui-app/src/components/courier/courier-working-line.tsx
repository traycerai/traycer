import { useEffect, useRef, type KeyboardEvent } from "react";
import { ChevronUp } from "lucide-react";
import { AgentStopButton } from "@/components/chat/agent-stop-button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import type { AgentRow } from "@/hooks/agent/use-agent-stop-controls";
import { useEpicAgentActivity } from "@/stores/agent-activity-store";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  setWorkingAgentsOpen,
  useWorkingAgentsOpen,
} from "@/stores/task-bots/working-agents-open-store";

/**
 * Above a bot's message box while it works, at the left of the row the dock's
 * chips end: one line, "Working", or while agents it started work, "Working
 * with N agents", which opens a list of them under the row, above the box;
 * Escape closes it. Each row names the agent and
 * what it is doing, switches this chat to Detailed view, where the agent's
 * work shows, and, from a Stop shown while the row is hovered or holds focus,
 * stops it with everything it started.
 */
export function CourierWorkingLine(props: {
  readonly epicId: string;
  /** The bot's own chat, whose list this is. */
  readonly chatId: string;
  readonly agents: ReadonlyArray<AgentRow>;
}) {
  const { epicId, chatId, agents } = props;
  const open = useWorkingAgentsOpen(chatId);
  const { doing } = useEpicAgentActivity(epicId);
  const lineRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const count = agents.length;
  const listShown = open && count > 0;
  // Escape from anywhere in the list closes it and puts focus back on its line.
  useEffect(() => {
    const list = listRef.current;
    if (!listShown || list === null) return undefined;
    const onListKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setWorkingAgentsOpen(chatId, false);
      lineRef.current?.focus();
    };
    list.addEventListener("keydown", onListKeyDown);
    return () => {
      list.removeEventListener("keydown", onListKeyDown);
    };
  }, [chatId, listShown]);
  const onOpenAgent = (): void => {
    setWorkingAgentsOpen(chatId, false);
    setCourierDetailedView(chatId, true);
  };
  const onLineKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== "Escape" || !open) return;
    event.preventDefault();
    setWorkingAgentsOpen(chatId, false);
  };
  if (count === 0) {
    return (
      <div className="contents" data-testid="courier-working-line">
        <span
          role="status"
          // Takes the pointer as every opaque piece of the row does, so a
          // press on it never reaches the conversation hidden behind it.
          className="pointer-events-auto flex w-fit items-center gap-1 rounded-md bg-canvas px-1.5 py-0.5 text-ui-sm font-medium text-info-foreground"
        >
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant="typing"
          />
          Working
        </span>
      </div>
    );
  }
  return (
    // `contents`, so the line and its list lay out in the row that holds the
    // line: the dock's chip row, where the list takes a line of its own under
    // the line and the chips.
    <div
      className="contents"
      data-testid="courier-working-line"
      // On touch the line and each agent's Stop, 20-24px tall, get a
      // finger-sized hit area.
      data-mobile-shell-touch-scope=""
    >
      <div
        // Opaque, as a chip is: the row it stands in has no fill of its own,
        // so the transcript scrolls behind it. Open, a tint over that fill.
        className={cn(
          "pointer-events-auto relative isolate flex w-fit items-center rounded-md bg-canvas px-1.5 py-0.5",
          open &&
            "before:pointer-events-none before:absolute before:inset-0 before:-z-10 before:rounded-md before:bg-foreground/5",
        )}
      >
        <Button
          ref={lineRef}
          type="button"
          variant="info-link"
          size="inline"
          aria-expanded={open}
          onClick={() => {
            setWorkingAgentsOpen(chatId, !open);
          }}
          onKeyDown={onLineKeyDown}
        >
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant="typing"
          />
          Working with {count} {count === 1 ? "agent" : "agents"}
          {open ? <ChevronUp aria-hidden /> : null}
        </Button>
      </div>
      {open ? (
        <div
          ref={listRef}
          role="group"
          aria-label="Agents working"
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

function CourierAgentRow(props: {
  readonly epicId: string;
  readonly agent: AgentRow;
  readonly doing: string;
  readonly onOpenAgent: () => void;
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
        label="Open the detailed view"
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
          onClick={props.onOpenAgent}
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
 * One line of what an agent is doing: the line its host reports for the tool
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
