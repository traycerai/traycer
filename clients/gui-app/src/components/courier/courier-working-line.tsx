import type { MouseEvent } from "react";
import { ChevronDown } from "lucide-react";
import { AgentStopButton } from "@/components/chat/agent-stop-button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import type { AgentRow } from "@/hooks/agent/use-agent-stop-controls";
import { useOpenAgentTile } from "@/hooks/agent/use-open-agent-tile";
import { sideChatPlacementForTile } from "@/lib/commands/actions/start-side-chat";
import { useEpicAgentActivity } from "@/stores/agent-activity-store";
import {
  setWorkingAgentsOpen,
  useWorkingAgentsOpen,
} from "@/stores/task-bots/working-agents-open-store";

/**
 * Above a bot's message box while it works: one line, "Working", or while
 * agents it started work, "Working with N agents", which opens a list of them
 * between itself and the box. Each row names the agent and what it is doing,
 * opens the agent's tile beside this chat, and, from a Stop shown while the
 * row is hovered or holds focus, stops it with everything it started.
 */
export function CourierWorkingLine(props: {
  readonly epicId: string;
  /** The view tab this chat's tile is in. */
  readonly viewTabId: string;
  /** The bot's own chat, whose list this is. */
  readonly chatId: string;
  readonly agents: ReadonlyArray<AgentRow>;
}) {
  const { epicId, viewTabId, chatId, agents } = props;
  const open = useWorkingAgentsOpen(chatId);
  const { doing } = useEpicAgentActivity(epicId);
  const openAgentTile = useOpenAgentTile(viewTabId);
  const onOpenAgent: CourierOpenAgent = (agent, event) => {
    // Beside this chat's pane: never a tab among the bots or the threads.
    openAgentTile(agent, event, sideChatPlacementForTile(viewTabId, chatId));
  };
  const count = agents.length;
  if (count === 0) {
    return (
      <div className="flex flex-col pb-2" data-testid="courier-working-line">
        <span
          role="status"
          className="flex w-fit items-center gap-1 px-1.5 py-0.5 text-ui-xs font-medium text-primary"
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
    <div
      className="flex flex-col gap-2 pb-2"
      data-testid="courier-working-line"
    >
      <div
        className={cn(
          "flex w-fit items-center rounded-md px-1.5 py-0.5",
          open && "bg-foreground/5",
        )}
      >
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          aria-expanded={open}
          onClick={() => {
            setWorkingAgentsOpen(chatId, !open);
          }}
        >
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant="typing"
          />
          Working with {count} {count === 1 ? "agent" : "agents"}
          {open ? <ChevronDown aria-hidden /> : null}
        </Button>
      </div>
      {open ? (
        <div
          role="group"
          aria-label="Agents working"
          // Capped, so a long list leaves the conversation and the message
          // box in view and scrolls on its own.
          className="flex max-h-[40vh] flex-col overflow-y-auto rounded-xl border border-border bg-card p-1"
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

/** Opens an agent's tile, from the click on its row. */
type CourierOpenAgent = (
  agent: AgentRow,
  event: MouseEvent<HTMLButtonElement>,
) => void;

function CourierAgentRow(props: {
  readonly epicId: string;
  readonly agent: AgentRow;
  readonly doing: string;
  readonly onOpenAgent: CourierOpenAgent;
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
        label="Open its chat"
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
          onClick={(event) => {
            props.onOpenAgent(agent, event);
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
        <small className="min-w-0 flex-1 truncate text-ui-xs text-muted-foreground">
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
