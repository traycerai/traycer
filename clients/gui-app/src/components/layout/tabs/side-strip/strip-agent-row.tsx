import type { ReactNode } from "react";
import { BotStateMarks } from "@/components/task-bots/task-panel/bot-state-marks";
import {
  idleIsSaid,
  needsYouAsk,
  type BotActivityParts,
} from "@/components/task-bots/task-panel/task-thread-state";
import { useBuyingOffer } from "@/hooks/buying/use-buying-offer";
import type { BuyingOffer } from "@/lib/buying/buying-offer";
import { displayTitle } from "@/lib/display-title";
import { cn } from "@/lib/utils";
import {
  STRIP_AGENT_ON_SCREEN_CLASS,
  STRIP_AGENT_ROW_CLASS,
  UNREAD_NAME_CLASS,
} from "./side-strip-tokens";
import type { StripAgent, StripAgentMarks } from "./strip-task-agents";

const ACTIVITY_WORD: Readonly<Record<StripAgentMarks["activity"], string>> = {
  working: "Working",
  waiting: "Waiting",
  idle: "Idle",
};

/** The activity as the Bots panel words it; a listed row's time is not said. */
function activityOf(marks: StripAgentMarks): BotActivityParts {
  return { word: ACTIVITY_WORD[marks.activity], detail: null };
}

/** The row's marks in words, its accessible name after the title. */
function marksLabel(
  marks: StripAgentMarks,
  activity: BotActivityParts,
  offer: BuyingOffer,
): string {
  const otherMark = marks.needsYou !== null || marks.failed;
  return [
    ...(idleIsSaid(activity, otherMark) ? [] : [activity.word.toLowerCase()]),
    ...(marks.needsYou === null
      ? []
      : [`needs you: ${needsYouAsk(marks.needsYou, offer)}`]),
    ...(marks.failed ? ["failed"] : []),
  ].join(", ");
}

/**
 * One bot or thread nested under its task, drawn as its row in the Bots panel
 * is: its picture, the name, and its three marks (what it is doing, "Needs
 * you", Failed), which fold to their glyphs as the row narrows. A chat
 * that is on screen, in any pane, reads in full-strength text; one that is not
 * stays muted. Presentational, so the layout editor's pictures draw this same
 * row from sample data and cannot drift from the live strip.
 */
export function StripAgentRow(props: {
  readonly agent: StripAgent;
  readonly move?: {
    readonly state: StripAgentMarks;
    readonly activity: BotActivityParts;
  } | null;
  readonly pausedService?: string | null;
  readonly onScreen: boolean;
  readonly onClick: (() => void) | undefined;
  readonly onHoverChange: ((hovering: boolean) => void) | undefined;
  /** The chat's mascot or mark before its name, when known. */
  readonly leadMark?: ReactNode;
}): ReactNode {
  const { agent, onScreen, onHoverChange } = props;
  const name = displayTitle(agent.title ?? "", agent.titleKind);
  const paused = props.pausedService;
  const marks = props.move?.state ?? agent.marks;
  const activity = props.move?.activity ?? activityOf(marks);
  const offer = useBuyingOffer();
  const said =
    marksLabel(marks, activity, offer) + (paused ? `, ${paused} paused` : "");
  const label = agent.unread ? `${name}, unread, ${said}` : `${name}, ${said}`;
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
      {/* Gives way with the marks, which fold to their glyphs and then hold. */}
      <span
        className={cn(
          "min-w-0 flex-auto truncate",
          agent.unread && UNREAD_NAME_CLASS,
        )}
      >
        {name}
      </span>
      {/* The row is the button: the marks let a press through to it. */}
      <BotStateMarks
        state={marks}
        pausedService={paused ?? null}
        activity={activity}
        className="pointer-events-none"
      />
    </button>
  );
}
