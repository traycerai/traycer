import type { ReactNode } from "react";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import { failedWords, needsYouReadingWords, needsYouWords } from "./ping-words";
import { FLAGGED_FAILURE, type TaskFailures } from "./task-failures";
import type { NeedsYouReading } from "./task-needs-you-counts";

/** A task's two counts: conversations waiting on the person, and failed. */
export interface TaskCounts {
  readonly needsYou: NeedsYouReading | null;
  readonly failed: TaskFailures | null;
}

/** A ping's tone: amber for what needs the person, red for what failed. */
type PingTone = "needs-you" | "failed";

const PING_TONE_CLASS: Record<PingTone, string> = {
  "needs-you": "bg-warning text-black",
  failed: "bg-destructive text-destructive-foreground",
};

/** Two digits at most, so the pill stays a ping: "9+" past that. */
function formatPingCount(count: number): string {
  return count > 9 ? "9+" : String(count);
}

/** The ping's disc and digit alone, never read out. */
function PingDisc(props: {
  readonly tone: PingTone;
  readonly count: number;
}): ReactNode {
  return (
    <span
      aria-hidden
      className={cn(
        "flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-overline leading-4 font-semibold tabular-nums",
        PING_TONE_CLASS[props.tone],
      )}
    >
      {formatPingCount(props.count)}
    </span>
  );
}

/**
 * A bot's or thread's unread failure, drawn as a task row draws one it knows
 * only as a flag: the red ping with one, saying "Failed".
 */
export function FailedPing(props: { readonly testId: string }): ReactNode {
  return (
    <CountPing
      tone="failed"
      count={FLAGGED_FAILURE.count}
      words={failedWords(FLAGGED_FAILURE)}
      testId={props.testId}
    />
  );
}

/** {@link FailedPing}'s disc with no name or tooltip, for a copy that is only measured. */
export function FailedPingDisc(): ReactNode {
  return <PingDisc tone="failed" count={FLAGGED_FAILURE.count} />;
}

/**
 * A count on a task row drawn as a notification ping: a small rounded pill
 * with the number, in the tone of what it counts. The number is seen only;
 * its `words` ("3 need you", "Failed") are its tooltip and what a screen
 * reader hears.
 */
function CountPing(props: {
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
        <PingDisc tone={props.tone} count={props.count} />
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

/**
 * A task row's counts, as every task row draws them: the amber ping with how
 * many conversations wait on the person, then the red ping with how many
 * failed; each only while it counts something. `testIdPrefix` names the
 * surface ("task-row", "side-tab").
 */
export function TaskCountPings(props: {
  readonly needsYou: NeedsYouReading | null;
  readonly failed: TaskFailures | null;
  readonly testIdPrefix: string;
}): ReactNode {
  const { needsYou, failed } = props;
  return (
    <>
      {needsYou === null ? null : (
        <CountPing
          tone="needs-you"
          count={needsYou.count}
          words={needsYouReadingWords(needsYou)}
          testId={`${props.testIdPrefix}-needs-you-ping`}
        />
      )}
      {failed === null ? null : (
        <CountPing
          tone="failed"
          count={failed.count}
          words={failedWords(failed)}
          testId={`${props.testIdPrefix}-failed-ping`}
        />
      )}
    </>
  );
}
