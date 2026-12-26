import { useState, type ReactNode } from "react";
import { ChevronRight, Settings } from "lucide-react";
import { chatFindSegmentUnitId } from "@/components/chat/chat-find";
import { useMaybeChatTranscript } from "@/components/chat/chat-transcript-context";
import { ROUTING_SETTINGS_LABEL } from "@/components/chat/fallback/fallback-copy";
import { useOpenFallbackSettings } from "@/components/chat/fallback/open-fallback-settings";
import { SettledReceipt } from "@/components/chat/fallback/routing-settled-card";
import type { SettledNoticeOnRow } from "@/components/chat/fallback/settled-notice-on-row";
import { ErrorReportAction } from "@/components/chat/segments/error-report-action";
import { failureWords } from "@/components/chat/segments/error-row-words";
import { FailureRemedies } from "@/components/chat/segments/failure-remedies";
import { useTimestampsShown } from "@/components/chat/use-timestamp-drawn";
import {
  accountsTriedText,
  type CourierFailure,
} from "@/components/courier/courier-failures";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

/**
 * Turns that failed one after another, one short row each, oldest first: when,
 * for what reason, and the report icon. A row opens what the provider said.
 */
export function FailureList(props: {
  readonly failures: ReadonlyArray<CourierFailure>;
  /** A match inside opened the list, which can be in any of its rows. */
  readonly openedByFind: boolean;
}): ReactNode {
  const { failures, openedByFind } = props;
  return (
    <ul
      data-testid="failure-list"
      className="m-0 mt-1 flex w-full list-none flex-col divide-y divide-border rounded-md border border-border p-0 text-ui-sm"
    >
      {failures.map((failure) => (
        <FailureListRow
          key={failure.error.id}
          failure={failure}
          alone={failures.length === 1}
          openedByFind={openedByFind}
        />
      ))}
    </ul>
  );
}

function FailureListRow(props: {
  readonly failure: CourierFailure;
  readonly alone: boolean;
  readonly openedByFind: boolean;
}): ReactNode {
  const { failure, alone, openedByFind } = props;
  const { error, settled, at } = failure;
  const [open, setOpen] = useState(alone);
  // A match opens it as a press would, so it stays open after find.
  const [foundBefore, setFoundBefore] = useState(false);
  if (openedByFind !== foundBefore) {
    setFoundBefore(openedByFind);
    if (openedByFind) setOpen(true);
  }
  const timesShown = useTimestampsShown();
  const { title, broke, detail } = failureWords(error);
  const tried = settled === null ? null : accountsTriedText(settled);
  // Routing's own account of the turn is what a settled one is found by.
  const names = settled === null && title.length > 0;
  return (
    <li>
      <Collapsible
        open={open}
        onOpenChange={setOpen}
        className="group/failure flex flex-col"
      >
        <div
          data-chat-find-unit={
            settled === null ? chatFindSegmentUnitId(error.id) : undefined
          }
        >
          <div className="flex min-h-8 items-center gap-1 pr-1.5 pl-2">
            <CollapsibleTrigger
              variant="quiet"
              data-find-include="true"
              className="flex min-w-0 flex-1 items-center text-left"
            >
              {timesShown ? (
                <span
                  data-find-skip=""
                  className="shrink-0 text-ui-xs tabular-nums"
                >
                  {courierClockLabel(at)}
                </span>
              ) : null}
              <span className="min-w-0 flex-1 truncate">
                <span
                  data-find-skip={names ? undefined : ""}
                  className={cn(
                    broke ? "text-destructive" : "text-foreground/90",
                  )}
                >
                  {title}
                </span>
                {tried === null ? null : (
                  <span data-find-skip="">{` · ${tried}`}</span>
                )}
              </span>
              <ChevronRight
                aria-hidden
                className="size-3 shrink-0 transition-transform group-data-[state=open]/failure:rotate-90"
              />
            </CollapsibleTrigger>
            <ErrorReportAction
              error={error}
              turnId={failure.reportTurnId}
              settledNotice={settled === null ? null : settled.notice}
              className="shrink-0"
            />
          </div>
          <CollapsibleContent>
            <div className="px-3 pb-2.5 text-ui-xs text-muted-foreground">
              {settled === null ? (
                <span className="block whitespace-pre-wrap break-words">
                  {detail}
                </span>
              ) : (
                <SettledDetail settled={settled} />
              )}
              <FailureRemedies
                code={error.code}
                harnessId={failure.harnessId}
              />
            </div>
          </CollapsibleContent>
        </div>
      </Collapsible>
    </li>
  );
}

/** Routing's account of a turn it could not save, and the way to its settings. */
function SettledDetail(props: {
  readonly settled: SettledNoticeOnRow;
}): ReactNode {
  const { id, notice } = props.settled;
  const openSettings = useOpenFallbackSettings(
    useMaybeChatTranscript()?.hostId ?? null,
  );
  return (
    <div className="flex flex-col items-start gap-1">
      <div data-chat-find-unit={chatFindSegmentUnitId(id)}>
        <span className="block">{notice.title}</span>
        {notice.message === null || notice.message.length === 0 ? null : (
          <span className="block whitespace-pre-wrap break-words">
            {notice.message}
          </span>
        )}
      </div>
      <SettledReceipt steps={notice.receipt.steps} brief />
      <Button
        type="button"
        size="xs"
        variant="muted"
        className="-ml-2"
        onClick={openSettings}
      >
        <Settings aria-hidden />
        {ROUTING_SETTINGS_LABEL}
      </Button>
    </div>
  );
}
