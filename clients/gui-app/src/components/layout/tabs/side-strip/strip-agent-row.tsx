import type { ReactNode } from "react";
import { displayTitle } from "@/lib/display-title";
import { cn } from "@/lib/utils";
import {
  STRIP_AGENT_ON_SCREEN_CLASS,
  STRIP_AGENT_ROW_CLASS,
  STRIP_AGENT_TRAILING_CLASS,
  UNREAD_NAME_CLASS,
} from "./side-strip-tokens";
import { StripElapsedTime } from "./strip-elapsed-time";
import { NEEDS_YOU_VERB } from "./strip-sections";
import type { StripAgent, StripAgentStatus } from "./strip-task-agents";
import { FailedIcon, NeedsYouDot, WorkingDots } from "./task-list-row";

/** Each status's name, the row's accessible name after its title. */
const STATUS_LABEL: Readonly<Record<StripAgentStatus, string>> = {
  waiting: "needs you",
  failed: "failed",
  turn: "running",
  background: "background",
};

/** A waiting agent says what it asks, "Reply" or "Approve". */
function labelOf(agent: StripAgent): string {
  if (agent.kind === "approval") return NEEDS_YOU_VERB.approval;
  if (agent.kind === "interview") return NEEDS_YOU_VERB.reply;
  return STATUS_LABEL[agent.status];
}

function Trailing(props: { readonly agent: StripAgent }): ReactNode {
  const { agent } = props;
  if (agent.status === "turn") {
    // No start time known (`since` is 0): no time, rather than an epoch's worth.
    return (
      <>
        <WorkingDots />
        {agent.since > 0 ? (
          <StripElapsedTime
            since={agent.since}
            className={STRIP_AGENT_TRAILING_CLASS}
            testId={undefined}
          />
        ) : null}
      </>
    );
  }
  const label = (
    <span
      className={cn(
        STRIP_AGENT_TRAILING_CLASS,
        "flex items-center gap-1",
        agent.status === "waiting" && "text-warning-foreground",
        agent.status === "failed" && "text-destructive",
      )}
    >
      {agent.status === "waiting" ? <NeedsYouDot /> : null}
      {agent.status === "failed" ? <FailedIcon /> : null}
      {labelOf(agent)}
    </span>
  );
  // A waiting agent holds its request, so it holds the wait too.
  if (agent.status !== "waiting" || agent.since <= 0) return label;
  return (
    <>
      <StripElapsedTime
        since={agent.since}
        className={cn(STRIP_AGENT_TRAILING_CLASS, "text-warning-foreground/70")}
        testId={undefined}
      />
      {label}
    </>
  );
}

/**
 * One bot or thread nested under its task: its picture, the name, and its
 * state in the marks the Bots panel uses (the typing dots while it works, the
 * amber dot with what it asks, the failure icon), with the time beside them. A chat
 * that is on screen, in any pane, reads in full-strength text; one that is not
 * stays muted. Presentational, so the layout editor's pictures draw this same
 * row from sample data and cannot drift from the live strip.
 */
export function StripAgentRow(props: {
  readonly agent: StripAgent;
  readonly onScreen: boolean;
  readonly onClick: (() => void) | undefined;
  readonly onHoverChange: ((hovering: boolean) => void) | undefined;
  /** The chat's mascot or mark before its name, when known. */
  readonly leadMark?: ReactNode;
}): ReactNode {
  const { agent, onScreen, onHoverChange } = props;
  const name = displayTitle(agent.title ?? "", agent.titleKind);
  const label = agent.unread
    ? `${name}, unread, ${labelOf(agent)}`
    : `${name}, ${labelOf(agent)}`;
  return (
    <button
      type="button"
      data-sidebar-pick=""
      data-testid={`strip-agent-${agent.id}`}
      data-status={agent.status}
      aria-label={onScreen ? `${label}, on screen` : label}
      onClick={props.onClick}
      onPointerEnter={() => {
        onHoverChange?.(true);
      }}
      onPointerLeave={() => {
        onHoverChange?.(false);
      }}
      className={cn(
        STRIP_AGENT_ROW_CLASS,
        onScreen && STRIP_AGENT_ON_SCREEN_CLASS,
      )}
    >
      {props.leadMark ?? null}
      {/* Fades at the edge, as the task's title above does. */}
      <span
        className={cn(
          "header-tab-title-text min-w-0 flex-1",
          agent.unread && UNREAD_NAME_CLASS,
        )}
      >
        {name}
      </span>
      <Trailing agent={agent} />
    </button>
  );
}
