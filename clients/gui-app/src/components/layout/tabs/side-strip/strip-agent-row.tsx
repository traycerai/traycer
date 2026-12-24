import type { ReactNode } from "react";
import { NestedChatStatusGlyph } from "@/components/epic-canvas/sidebar/chat-row-status-marks";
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
import { useMobileStripForm } from "../mobile-strip-form-context";
import type { StripAgent, StripAgentStatus } from "./strip-task-agents";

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
  const phone = useMobileStripForm() !== null;
  if (agent.status === "turn") {
    // No start time known (`since` is 0): no time, rather than an epoch's worth.
    return agent.since > 0 ? (
      <StripElapsedTime
        since={agent.since}
        className={STRIP_AGENT_TRAILING_CLASS}
        testId={undefined}
      />
    ) : null;
  }
  const label = (
    <span
      className={cn(
        STRIP_AGENT_TRAILING_CLASS,
        agent.status === "waiting" && "text-warning-foreground",
        agent.status === "failed" && "text-destructive",
      )}
    >
      {labelOf(agent)}
    </span>
  );
  // A waiting agent holds its request, so it holds the wait too.
  if (agent.status !== "waiting" || agent.since <= 0) return label;
  return (
    <>
      <StripElapsedTime
        since={agent.since}
        className={cn(
          STRIP_AGENT_TRAILING_CLASS,
          phone ? "text-warning-foreground/70" : "text-warning-foreground",
        )}
        testId={undefined}
        short={!phone}
      />
      {label}
    </>
  );
}

/**
 * One agent nested under its task in the Activity view: the glyph its row
 * shows in the Agents panel, the name, and the status or elapsed time. A chat
 * that is on screen, in any pane, reads in full-strength text; one that is not
 * stays muted. Presentational, so the layout editor's pictures draw this same
 * row from sample data and cannot drift from the live strip.
 */
export function StripAgentRow(props: {
  readonly agent: StripAgent;
  readonly onScreen: boolean;
  readonly onClick: (() => void) | undefined;
  readonly onHoverChange: ((hovering: boolean) => void) | undefined;
  /** The chat's mascot or mark beside the status glyph, when known. */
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
      <NestedChatStatusGlyph kind={agent.kind} />
      {props.leadMark ?? null}
      {/* Cut with an ellipsis, as the task's title above is. */}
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
