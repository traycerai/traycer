import type { ReactNode } from "react";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { NeedsYouDot } from "@/components/needs-you-dot";
import { useMobileStripForm } from "../mobile-strip-form-context";
import { useTaskListInDrawer } from "./task-list-in-drawer";
import { cn } from "@/lib/utils";
import { failedWords, needsYouReadingWords, needsYouWords } from "./ping-words";
import type { TaskFailures } from "./task-failures";
import type { NeedsYouReading } from "./task-needs-you-counts";

/** A task's two counts: conversations waiting on the person, and failed. */
export interface TaskCounts {
  readonly needsYou: NeedsYouReading | null;
  readonly failed: TaskFailures | null;
}

/** What a ping counts: what needs the person, or what failed. */
type PingTone = "needs-you" | "failed";

/** Two digits at most, so the pill stays a ping: "9+" past that. */
function formatPingCount(count: number): string {
  return count > 9 ? "9+" : String(count);
}

/**
 * A count on a task row, or a dot in the collapsed rail.
 * The mark is seen only; its `words` ("3 need you", "Failed") are its tooltip
 * and what a screen reader hears.
 */
function CountPing(props: {
  readonly tone: PingTone;
  readonly count: number;
  readonly words: string;
  readonly dotOnly: boolean;
  readonly counted: boolean;
  readonly testId: string;
}): ReactNode {
  const mobileForm = useMobileStripForm();
  const inDrawer = useTaskListInDrawer();
  const mobile = mobileForm !== null || inDrawer;
  const showDot = props.dotOnly || !props.counted || mobile;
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
        {props.tone === "needs-you" ? (
          <span
            aria-hidden
            className={cn(
              "flex h-4 min-w-4 shrink-0 items-center text-overline leading-4 font-semibold tabular-nums",
              showDot
                ? cn(
                    "gap-0.5 text-warning-foreground",
                    props.dotOnly ? "justify-center" : "justify-end",
                  )
                : "justify-center rounded-full bg-warning px-1 text-black",
            )}
          >
            {showDot ? (
              <>
                <NeedsYouDot />
                {mobile && !props.dotOnly && props.counted && props.count > 1
                  ? formatPingCount(props.count)
                  : null}
              </>
            ) : (
              formatPingCount(props.count)
            )}
          </span>
        ) : (
          <span
            aria-hidden
            className="flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-destructive px-1 text-overline leading-4 font-semibold text-destructive-foreground tabular-nums"
          >
            {formatPingCount(props.count)}
          </span>
        )}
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
 * A task row's counts, as every task row draws them: the amber mark with how
 * many conversations wait on the person, then the red ping with how many
 * failed; each only while it counts something. `testIdPrefix` names the
 * surface ("task-row", "side-tab").
 */
export function TaskCountPings(props: {
  readonly needsYou: NeedsYouReading | null;
  readonly failed: TaskFailures | null;
  /** A rail tile has no room for a number beside the Needs you dot. */
  readonly dotOnly: boolean;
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
          dotOnly={props.dotOnly}
          counted={needsYou.counted}
          testId={`${props.testIdPrefix}-needs-you-ping`}
        />
      )}
      {failed === null ? null : (
        <CountPing
          tone="failed"
          count={failed.count}
          words={failedWords(failed)}
          dotOnly={false}
          counted
          testId={`${props.testIdPrefix}-failed-ping`}
        />
      )}
    </>
  );
}
