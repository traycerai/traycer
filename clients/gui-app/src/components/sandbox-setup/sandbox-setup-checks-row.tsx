import { Fragment, useState, type ReactNode } from "react";
import { Check, ChevronRight, Minus, X } from "lucide-react";
import { SegmentPanel } from "@/components/chat/segments/segment-panel";
import { Badge } from "@/components/ui/badge";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { listWords } from "@/lib/task-move/task-move-overview";
import { cn } from "@/lib/utils";
import type { SandboxSetupVersion } from "./sandbox-setup-account";
import {
  isPlainSandboxSetupCheck,
  isSandboxSetupCheckNotRun,
  sandboxSetupCheckCounts,
  sandboxSetupCheckRunners,
  sandboxSetupChecksNotRun,
  sandboxSetupFailingChecks,
  type SandboxSetupCheck,
} from "./sandbox-setup-card-model";
import { SandboxSetupCardRow } from "./sandbox-setup-card-row";

/**
 * Opens by itself while a check fails, until the person closes it. The checks
 * of a version past deciding are counted without alarm.
 */
export function SandboxSetupChecksRow(props: {
  readonly content: SandboxSetupVersion["content"];
  readonly source?: string | null;
  readonly mac?: boolean;
  readonly past: boolean;
}) {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const { checks } = props.content.card;
  const failing = sandboxSetupFailingChecks(props.content);
  const others = checks.filter(({ outcome }) => outcome !== "failed");
  let summary: ReactNode = "None";
  if (checks.length > 0) {
    summary =
      props.source &&
      !props.past &&
      checks.every((check) => check.outcome === "passed") ? (
        <span className="inline-flex items-center gap-1">
          <Check className="size-3 text-success-foreground" />
          {checks.length} passed on {props.source}
        </span>
      ) : (
        <ChecksSummary
          checks={checks}
          failing={failing}
          notRun={sandboxSetupChecksNotRun(props.content)}
          past={props.past}
        />
      );
  }
  return (
    <SandboxSetupCardRow
      label="Checks"
      stacked={props.mac === true}
      value={summary}
      action={null}
      body={
        checks.length === 0 ? null : (
          <div className="flex flex-col gap-2 @md:pl-15 @max-md:-ml-3">
            <WhoRanThem checks={checks} />
            <ul className="grid grid-cols-1 gap-x-4 gap-y-2 @md:grid-cols-2">
              {[
                ...failing,
                ...others.filter((check) => !isPlainSandboxSetupCheck(check)),
                ...others.filter(isPlainSandboxSetupCheck),
              ].map((check, index, shown) => {
                // Two checks may share a name.
                const namesakes = shown
                  .slice(0, index)
                  .filter(({ name }) => name === check.name).length;
                return (
                  <CheckResult
                    key={`${check.name} ${namesakes}`}
                    check={check}
                    past={props.past}
                  />
                );
              })}
            </ul>
          </div>
        )
      }
      open={chosen ?? (failing.length > 0 && !props.past)}
      onOpenChange={setChosen}
      stickyHeader={false}
    />
  );
}

function ChecksSummary(props: {
  readonly checks: readonly SandboxSetupCheck[];
  readonly failing: readonly SandboxSetupCheck[];
  readonly notRun: readonly SandboxSetupCheck[];
  readonly past: boolean;
}) {
  const { checks, failing, notRun } = props;
  const apart = new Set(notRun);
  const counts = sandboxSetupCheckCounts(
    checks.filter((check) => !apart.has(check)),
  );
  if (props.past)
    return (
      <span className="text-muted-foreground">
        {[
          ...counts.map(({ outcome, count }) => `${count} ${outcome}`),
          ...(notRun.length === 0 ? [] : [`${notRun.length} not run`]),
        ].join(" · ")}
      </span>
    );
  const fixed = checks.filter(
    ({ outcome, earlierFailure }) => outcome === "passed" && earlierFailure,
  ).length;
  const allPassed = checks.every(({ outcome }) => outcome === "passed");
  const runners = allPassed ? sandboxSetupCheckRunners(checks) : null;
  const parts: readonly { readonly key: string; readonly said: ReactNode }[] = [
    ...counts.map(({ outcome, count }) => ({
      key: outcome,
      said: (
        <CountedChecks
          outcome={outcome}
          count={count}
          failing={failing}
          fixed={fixed}
        />
      ),
    })),
    ...(notRun.length === 0
      ? []
      : [{ key: "not run", said: notRunWords(notRun) }]),
    ...(runners === null
      ? []
      : [
          {
            key: "runners",
            said: (
              <span className="text-muted-foreground">
                {runnersWords(runners)}
              </span>
            ),
          },
        ]),
  ];
  return (
    // Names and reasons are the bot's text, of any length: one line of them,
    // except in a narrow column, where one line would hold next to nothing.
    <span
      className={
        allPassed ? undefined : "block truncate @max-md:whitespace-normal"
      }
    >
      {parts.map(({ key, said }, index) => (
        <Fragment key={key}>
          {index === 0 ? null : (
            <span className="text-muted-foreground"> · </span>
          )}
          {said}
        </Fragment>
      ))}
    </span>
  );
}

function CountedChecks(props: {
  readonly outcome: string;
  readonly count: number;
  readonly failing: readonly SandboxSetupCheck[];
  /** How many of those that passed had failed first. */
  readonly fixed: number;
}) {
  const { outcome, count, failing, fixed } = props;
  if (outcome === "failed")
    return (
      <span className="text-destructive">
        {count} failing: {listWords(failing.map(({ name }) => name))}
      </span>
    );
  if (outcome !== "passed")
    return (
      <span>
        {count} {outcome}
      </span>
    );
  return (
    <>
      <span className="text-success-foreground">
        {count} {outcome}
      </span>
      {fixed === 0 ? null : (
        <span className="text-muted-foreground"> ({fixed} after a fix)</span>
      )}
    </>
  );
}

function notRunWords(notRun: readonly SandboxSetupCheck[]): string {
  const names = listWords(notRun.map(({ name }) => name));
  const reason = notRun.length === 1 ? notRun[0].detail : null;
  return `${notRun.length} not run: ${names}${reason ? `, ${reason}` : ""}`;
}

function runnersWords(runners: {
  readonly bot: number;
  readonly host: number;
}): string {
  const { bot, host } = runners;
  if (host === 0) return "run by the bot";
  if (bot === 0) return "run by the host";
  return `${bot} run by the bot, ${host} by the host`;
}

function WhoRanThem(props: { readonly checks: readonly SandboxSetupCheck[] }) {
  const ran = props.checks.filter((check) => !isSandboxSetupCheckNotRun(check));
  const runners = sandboxSetupCheckRunners(ran);
  if (runners === null || ran.length === 0) return null;
  const { bot, host } = runners;
  const these = ran.length === props.checks.length ? "these" : "the rest";
  return (
    <p className="text-ui-xs text-muted-foreground">
      {bot === 0
        ? `The host ran ${these}.`
        : `The bot ran ${these} and reported the results.`}
      {bot > 0 && host > 0 ? ' The host ran the ones tagged "host".' : null}
      {props.checks.every(opensToOutput)
        ? " Each opens to its command and output."
        : null}
    </p>
  );
}

function opensToOutput({ command, output }: SandboxSetupCheck): boolean {
  return Boolean(command) || Boolean(output);
}

function CheckResult(props: {
  readonly check: SandboxSetupCheck;
  readonly past: boolean;
}) {
  const { check } = props;
  const { name, outcome, detail, ranBy, earlierFailure } = check;
  const [open, setOpen] = useState(false);
  const line = (
    <>
      <CheckMark outcome={outcome} past={props.past} />
      <span className="min-w-0 flex-1 wrap-anywhere">
        {name}
        <CheckOutcome outcome={outcome} />
        {ranBy === "host" && !isSandboxSetupCheckNotRun(check) ? (
          <Badge variant="muted" size="xs" className="ms-1.5">
            host
          </Badge>
        ) : null}
      </span>
    </>
  );
  const notes =
    earlierFailure || detail ? (
      <div className="pl-6 text-ui-xs text-muted-foreground wrap-anywhere">
        {earlierFailure ? (
          <p>
            {outcome === "passed" ? "Failed, then passed after a fix. " : null}
            {earlierFailure}
          </p>
        ) : null}
        {detail ? <p>{detail}</p> : null}
      </div>
    ) : null;
  // What has more to show than its name takes the whole width.
  const wide = open || !isPlainSandboxSetupCheck(check);
  return (
    <li className={cn("min-w-0", wide ? "col-span-full" : null)}>
      {opensToOutput(check) ? (
        // A finger's 44px row holds the list's gap inside it.
        <Collapsible
          open={open}
          onOpenChange={setOpen}
          className="@max-md:-my-1"
        >
          <CollapsibleTrigger className="group/check flex w-full min-w-0 items-start text-left @max-md:min-h-11 @max-md:items-center">
            {line}
            <ChevronRight
              aria-hidden
              className="mt-0.75 size-3.5 shrink-0 text-muted-foreground/65 transition-[transform,color] group-hover/check:text-foreground group-data-[state=open]/check:rotate-90"
            />
          </CollapsibleTrigger>
          {notes === null ? null : <div className="@max-md:-mt-2">{notes}</div>}
          <CollapsibleContent>
            <CheckOutput check={check} />
          </CollapsibleContent>
        </Collapsible>
      ) : (
        <>
          <div className="flex min-w-0 gap-2">{line}</div>
          {notes}
        </>
      )}
    </li>
  );
}

function CheckOutput(props: { readonly check: SandboxSetupCheck }) {
  const { command, output } = props.check;
  return (
    <div className="flex min-w-0 flex-col gap-2 py-1.5 pl-6">
      {command ? <PrintedText label="Command" text={command} /> : null}
      {output ? <PrintedText label="Output" text={output} /> : null}
    </div>
  );
}

function PrintedText(props: { readonly label: string; readonly text: string }) {
  return (
    <SegmentPanel
      label={props.label}
      copyValue={props.text}
      tone="default"
      bodyChrome="framed"
      className={undefined}
    >
      <pre className="m-0 px-3 py-2 font-mono text-code-sm whitespace-pre-wrap text-foreground/90 wrap-anywhere">
        {props.text}
      </pre>
    </SegmentPanel>
  );
}

function CheckMark(props: {
  readonly outcome: string;
  readonly past: boolean;
}) {
  const place = "mt-0.5 size-4 shrink-0";
  if (props.outcome === "passed")
    return (
      <Check aria-hidden className={cn(place, "text-success-foreground")} />
    );
  if (props.outcome === "failed")
    return (
      <X
        aria-hidden
        className={cn(
          place,
          props.past ? "text-muted-foreground" : "text-destructive",
        )}
      />
    );
  return <Minus aria-hidden className={cn(place, "text-muted-foreground")} />;
}

/** The mark says passed or failed; any other outcome reads as itself. */
function CheckOutcome(props: { readonly outcome: string }) {
  const marked = props.outcome === "passed" || props.outcome === "failed";
  return (
    <span className={marked ? "sr-only" : "text-muted-foreground"}>
      {" "}
      {props.outcome}
    </span>
  );
}
