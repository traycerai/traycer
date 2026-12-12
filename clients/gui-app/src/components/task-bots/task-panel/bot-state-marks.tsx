import type { ReactNode } from "react";
import { SideTabFailedChip } from "@/components/layout/tabs/side-strip/side-tab-failed-chip";
import {
  NeedsYouDot,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import type { TaskBotState } from "./task-bots-model";
import { needsYouAsk } from "./task-thread-state";

/**
 * A bot's three marks, left to right: what it is doing ("Working" with the
 * typing dots, "Waiting" without, else its resting words), then a "Needs you"
 * label while it waits on the person, then the Failed chip while a failure is
 * unread. Any of the labels shows beside any activity. No count anywhere.
 *
 * What it asks is the label's tooltip and, for a screen reader, part of the
 * label's own text, so it needs no action of its own. In a Bots panel row,
 * whose name covers the row, the row's own tooltip says it instead.
 */
export function BotStateMarks(props: {
  readonly state: TaskBotState;
  /** The activity's words, as the surface says them. */
  readonly activity: string;
  readonly className: string | undefined;
}): ReactNode {
  const { state } = props;
  const ask = state.needsYou === null ? null : needsYouAsk(state.needsYou);
  return (
    <span
      data-testid="bot-state-marks"
      data-bot-activity={state.activity}
      className={cn(
        "flex min-w-0 items-center gap-1.5 text-ui-xs",
        props.className,
      )}
    >
      {/* The activity gives way first: the labels keep their words. */}
      <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
        {state.activity === "working" ? <WorkingDots /> : null}
        <span className="truncate" data-testid="bot-activity-word">
          {props.activity}
        </span>
      </span>
      {ask === null ? null : (
        <TooltipWrapper
          label={`Needs you: ${ask}`}
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <span
            data-testid="bot-needs-you-label"
            className="flex shrink-0 items-center gap-1 text-warning-foreground"
          >
            <NeedsYouDot />
            Needs you
            <span className="sr-only">{`: ${ask}`}</span>
          </span>
        </TooltipWrapper>
      )}
      {state.failed ? (
        <span className="flex shrink-0">
          <SideTabFailedChip />
        </span>
      ) : null}
    </span>
  );
}
