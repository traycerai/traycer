import { use, type ReactNode } from "react";
import { AlertTriangle, ChevronRight } from "lucide-react";
import { chatFindSegmentUnitId } from "@/components/chat/chat-find";
import { useFailedTurnStanding } from "@/components/chat/fallback/use-last-failed-attempt";
import { ErrorSegment } from "@/components/chat/segments/error-segment";
import { FailureReasons } from "@/components/chat/segments/failure-card";
import { FailureList } from "@/components/chat/segments/failure-list";
import { FailureTime } from "@/components/chat/segments/failure-time";
import { useFailuresOpen } from "@/components/chat/segments/use-failures-open";
import {
  FailureAtEndContext,
  failureRunWords,
  type CourierFailure,
} from "@/components/courier/courier-failures";
import { useCourierWorking } from "@/components/courier/courier-skin-context";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

/**
 * Turns of a bot that failed one after another, oldest first, in its
 * conversation: a card with what the person can do while the bot is stopped on
 * them, and one quiet line once it has moved on.
 */
export function FailureRun(props: {
  readonly failures: ReadonlyArray<CourierFailure>;
}): ReactNode {
  const { failures } = props;
  const newest = failures[failures.length - 1];
  const atEnd = use(FailureAtEndContext) === failures[0].error.id;
  const working = useCourierWorking();
  const standing = useFailedTurnStanding(newest.turnId);
  // The host can offer a way back while a paused queue still counts as work.
  const stopped =
    standing === "offered" || (standing === null && atEnd && !working);
  if (!stopped) return <FailureLine failures={failures} />;
  const { error, settled } = newest;
  return (
    <ErrorSegment
      message={error.message}
      code={error.code}
      recoverable={error.recoverable}
      findUnitId={chatFindSegmentUnitId(error.id)}
      harnessId={newest.harnessId}
      failure={error.failure}
      turnId={newest.turnId}
      hostTimestamp={error.hostTimestamp}
      reportTurnId={newest.reportTurnId}
      settledNotice={settled === null ? null : settled.notice}
      settledNoticeFindUnitId={
        settled === null ? null : chatFindSegmentUnitId(settled.id)
      }
      failures={failures}
    />
  );
}

/** "Rate limit reached 8 times · 14:53 to 14:55", which opens each of them. */
function FailureLine(props: {
  readonly failures: ReadonlyArray<CourierFailure>;
}): ReactNode {
  const { failures } = props;
  const { open, setOpen, openedByFind } = useFailuresOpen(failures[0].error.id);
  const { title, reasons, broke } = failureRunWords(failures);
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      data-testid="failure-line"
      className="group/failures my-0.5 flex w-full flex-col items-start"
    >
      <CollapsibleTrigger asChild>
        <Button type="button" variant="muted" size="activity-row">
          <AlertTriangle
            aria-hidden
            className={cn(
              "size-3.5 shrink-0",
              broke ? "text-destructive" : "text-warning-foreground",
            )}
          />
          <span className="min-w-0 truncate">
            <span className="text-foreground/75">{title}</span>
            {reasons.length === 0 ? null : " · "}
            <FailureReasons reasons={reasons} />
            <FailureTime failures={failures} />
          </span>
          <ChevronRight
            aria-hidden
            className="size-3.5 shrink-0 transition-transform group-data-[state=open]/failures:rotate-90"
          />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="w-full">
        <FailureList failures={failures} openedByFind={openedByFind} />
      </CollapsibleContent>
    </Collapsible>
  );
}
