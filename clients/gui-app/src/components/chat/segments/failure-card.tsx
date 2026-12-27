import type { ReactNode } from "react";
import { AlertTriangle, ChevronRight } from "lucide-react";
import type { SandboxRefusalCopy } from "@traycer/protocol/host/agent/gui/sandbox-refusal-copy";
import { chatFindSegmentUnitId } from "@/components/chat/chat-find";
import { isSandboxRefusal } from "@/components/chat/segments/error-row-words";
import { FailureList } from "@/components/chat/segments/failure-list";
import { FailureTime } from "@/components/chat/segments/failure-time";
import { useFailuresOpen } from "@/components/chat/segments/use-failures-open";
import {
  accountsTriedText,
  failureRunWords,
  type CourierFailure,
  type FailureReason,
  type FailureRunWords,
} from "@/components/courier/courier-failures";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

/** What each reason says, in the order a run names them. */
export function FailureReasons(props: {
  readonly reasons: ReadonlyArray<FailureReason>;
}): ReactNode {
  return props.reasons.map(({ text, broke }, index) => (
    <span key={text}>
      {index === 0 ? null : ", "}
      <span className={cn(broke && "text-destructive")}>{text}</span>
    </span>
  ));
}

/**
 * The failure a bot's conversation stopped on, with what the person can do
 * about it: one card, however many turns failed one after another. One failure
 * folds its provider's words under Details; several fold a list of them.
 */
export function FailureCard(props: {
  readonly failures: ReadonlyArray<CourierFailure>;
  /** The last failure's refusal, shown even when the list is folded. */
  readonly refusal: SandboxRefusalCopy | null;
  readonly message: string;
  /** The heading of a failure that stands alone. */
  readonly title: string;
  readonly reportAction: ReactNode;
  readonly remedies: ReactNode;
  readonly actions: ReactNode;
}): ReactNode {
  const { failures, refusal, message } = props;
  const firstId = failures[0].error.id;
  const { open, setOpen, find } = useFailuresOpen(firstId);
  const alone = failures.length === 1;
  const words = failureRunWords(failures);
  const folds = !alone || refusal === null;
  const foldLabel = alone ? "Details" : `All ${String(failures.length)}`;
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      data-testid="failure-card"
      data-failure-presentation={words.broke ? "error" : "interrupted"}
      data-sandbox-refusal={isSandboxRefusal(refusal) ? "true" : undefined}
      data-chat-find-unit={alone ? chatFindSegmentUnitId(firstId) : undefined}
      className="group/failures w-full"
    >
      <div
        className={cn(
          "flex w-full flex-col gap-1 rounded-md border px-3 py-2 text-ui-sm",
          words.broke
            ? "border-destructive/30 bg-destructive/5"
            : "border-warning/30 bg-warning/10",
        )}
      >
        <FailureCardHead
          failures={failures}
          words={words}
          title={props.title}
          fold={folds ? foldLabel : null}
          reportAction={props.reportAction}
        />
        <div className="flex min-w-0 flex-col gap-1 pl-5.5">
          {folds && alone ? (
            <CollapsibleContent>
              <span className="block whitespace-pre-wrap break-words text-muted-foreground">
                {message}
              </span>
            </CollapsibleContent>
          ) : null}
          {words.reasons.length === 0 ? null : (
            <span data-find-skip="" className="text-foreground/90">
              <FailureReasons reasons={words.reasons} />
            </span>
          )}
          {refusal === null ? (
            <StoppedNote failures={failures} />
          ) : (
            <RefusalNote refusal={refusal} found={alone} />
          )}
          <div data-find-skip="">
            {props.remedies}
            {props.actions}
          </div>
        </div>
        {alone ? null : (
          <CollapsibleContent>
            <FailureList failures={failures} find={find} />
          </CollapsibleContent>
        )}
      </div>
    </Collapsible>
  );
}

/** The card's first line: what happened, when, and what opens the rest. */
function FailureCardHead(props: {
  readonly failures: ReadonlyArray<CourierFailure>;
  readonly words: FailureRunWords;
  readonly title: string;
  /** What the fold's button says, or `null` with nothing to open. */
  readonly fold: string | null;
  readonly reportAction: ReactNode;
}): ReactNode {
  const { failures, words } = props;
  const alone = failures.length === 1;
  return (
    <div className="flex items-start gap-2">
      <AlertTriangle
        aria-hidden
        className={cn(
          "mt-0.5 size-3.5 shrink-0",
          words.broke ? "text-destructive" : "text-warning-foreground",
        )}
      />
      <span className="min-w-0 flex-1">
        <span
          data-find-skip={alone ? undefined : ""}
          className={cn(
            "font-medium",
            words.broke ? "text-destructive" : "text-warning-foreground",
          )}
        >
          {alone ? props.title : words.title}
        </span>
        <FailureTime failures={failures} />
      </span>
      {props.fold === null ? null : (
        <CollapsibleTrigger
          data-find-skip=""
          variant="quiet"
          className="-my-0.5 flex shrink-0 items-center text-ui-xs"
        >
          {props.fold}
          <ChevronRight
            className="size-3 transition-transform group-data-[state=open]/failures:rotate-90"
            aria-hidden
          />
        </CollapsibleTrigger>
      )}
      {alone ? props.reportAction : null}
    </div>
  );
}

/** Says of several failures that the bot gave up, and what routing tried. */
function StoppedNote(props: {
  readonly failures: ReadonlyArray<CourierFailure>;
}): ReactNode {
  const { failures } = props;
  if (failures.length === 1) return null;
  const settled = failures.findLast((failure) => failure.settled !== null);
  const tried =
    settled === undefined || settled.settled === null
      ? null
      : accountsTriedText(settled.settled);
  return (
    <span data-find-skip="" className="text-foreground/90">
      The bot stopped.
      {tried === null ? null : ` ${sentenceCase(tried)}, and none could reply.`}
    </span>
  );
}

function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function RefusalNote(props: {
  readonly refusal: SandboxRefusalCopy;
  /** Whether Find reads it here, and not in the list of failures. */
  readonly found: boolean;
}): ReactNode {
  const { refusal, found } = props;
  return (
    <div
      data-find-skip={found ? undefined : ""}
      className="flex flex-col gap-1"
    >
      <span className="whitespace-pre-wrap break-words text-foreground/90">
        {refusal.description}
      </span>
      {refusal.hostDetail === null ? null : (
        <span
          data-testid="sandbox-refusal-host-detail"
          className="whitespace-pre-wrap break-words text-muted-foreground"
        >
          <span data-find-skip="">Last setup status: </span>
          {refusal.hostDetail}
        </span>
      )}
    </div>
  );
}
