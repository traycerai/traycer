import type { ReactNode } from "react";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import { failedWords, needsYouWords } from "./ping-words";
import type { TaskFailures } from "./task-failures";

/** A ping's tone: amber for what needs the person, red for what failed. */
export type PingTone = "needs-you" | "failed";

const PING_TONE_CLASS: Record<PingTone, string> = {
  "needs-you": "bg-warning text-black",
  failed: "bg-destructive text-destructive-foreground",
};

/** Two digits at most, so the pill stays a ping: "9+" past that. */
function formatPingCount(count: number): string {
  return count > 9 ? "9+" : String(count);
}

/**
 * A count on a task row drawn as a notification ping: a small rounded pill
 * with the number, in the tone of what it counts. The number is seen only;
 * its `words` ("3 need you", "Failed") are its tooltip and what a screen
 * reader hears.
 */
export function CountPing(props: {
  readonly tone: PingTone;
  readonly count: number;
  readonly words: string;
  readonly testId: string;
}): ReactNode {
  return (
    <TooltipWrapper
      label={props.words}
      side="bottom"
      sideOffset={undefined}
      align={undefined}
    >
      <span
        data-testid={props.testId}
        data-ping-count={props.count}
        className="flex shrink-0 items-center"
      >
        <span
          aria-hidden
          className={cn(
            "flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-overline leading-4 font-semibold tabular-nums",
            PING_TONE_CLASS[props.tone],
          )}
        >
          {formatPingCount(props.count)}
        </span>
        <span className="sr-only">{props.words}</span>
      </span>
    </TooltipWrapper>
  );
}

/**
 * A task row's pings in words, for its hover card: the pings yield their
 * place to the row's close while it is hovered, so the card says them. `null`
 * with nothing to say.
 */
export function TaskCountWords(props: {
  readonly needsYouCount: number;
  readonly failed: TaskFailures | null;
}): ReactNode {
  const { needsYouCount, failed } = props;
  if (needsYouCount <= 0 && failed === null) return null;
  return (
    <div
      data-testid="task-hover-card-counts"
      className="flex min-w-0 items-center gap-1.5 ps-3 pe-3 pb-1.5 text-ui-xs"
    >
      {needsYouCount > 0 ? (
        <span className="text-warning-foreground">
          {needsYouWords(needsYouCount)}
        </span>
      ) : null}
      {needsYouCount > 0 && failed !== null ? (
        <span aria-hidden className="text-muted-foreground">
          ·
        </span>
      ) : null}
      {failed === null ? null : (
        <span className="text-destructive">{failedWords(failed)}</span>
      )}
    </div>
  );
}
