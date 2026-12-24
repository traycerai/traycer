import { Fragment, useState } from "react";
import { Check, Minus, X } from "lucide-react";
import { listWords } from "@/lib/task-move/task-move-overview";
import { cn } from "@/lib/utils";
import type { SandboxSetupVersion } from "./sandbox-setup-account";
import {
  sandboxSetupCheckCounts,
  sandboxSetupFailingChecks,
  type SandboxSetupCheck,
} from "./sandbox-setup-card-model";
import { SandboxSetupCardRow } from "./sandbox-setup-card-row";

/** Opens by itself while a check fails, until the person closes it. */
export function SandboxSetupChecksRow(props: {
  readonly content: SandboxSetupVersion["content"];
}) {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const { checks } = props.content.card;
  const failing = sandboxSetupFailingChecks(props.content);
  const others = checks.filter(({ outcome }) => outcome !== "failed");
  return (
    <SandboxSetupCardRow
      label="Checks"
      value={
        checks.length === 0 ? (
          "None"
        ) : (
          <ChecksSummary checks={checks} failing={failing} />
        )
      }
      action={null}
      body={
        checks.length === 0 ? null : (
          <ul className="flex flex-col gap-2 @md:pl-15 @max-md:-ml-3">
            {[...failing, ...others].map((check, index, shown) => {
              // Two checks may share a name.
              const namesakes = shown
                .slice(0, index)
                .filter(({ name }) => name === check.name).length;
              return (
                <CheckResult key={`${check.name} ${namesakes}`} check={check} />
              );
            })}
          </ul>
        )
      }
      open={chosen ?? failing.length > 0}
      onOpenChange={setChosen}
      stickyHeader={false}
    />
  );
}

function ChecksSummary(props: {
  readonly checks: readonly SandboxSetupCheck[];
  readonly failing: readonly SandboxSetupCheck[];
}) {
  return sandboxSetupCheckCounts(props.checks).map(
    ({ outcome, count }, index) => (
      <Fragment key={outcome}>
        {index === 0 ? null : (
          <span className="text-muted-foreground"> · </span>
        )}
        {outcome === "failed" ? (
          <span className="text-destructive">
            {count} failing: {listWords(props.failing.map(({ name }) => name))}
          </span>
        ) : (
          <span
            className={
              outcome === "passed" ? "text-success-foreground" : undefined
            }
          >
            {count} {outcome}
          </span>
        )}
      </Fragment>
    ),
  );
}

function CheckResult(props: { readonly check: SandboxSetupCheck }) {
  const { name, outcome, detail } = props.check;
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
      <CheckMark outcome={outcome} />
      <div className="min-w-0 wrap-anywhere">
        {name}
        <CheckOutcome outcome={outcome} />
        {detail === null ? null : (
          <p className="text-ui-xs text-muted-foreground">{detail}</p>
        )}
      </div>
    </li>
  );
}

function CheckMark(props: { readonly outcome: string }) {
  const place = "mt-0.5 size-4 shrink-0";
  if (props.outcome === "passed")
    return (
      <Check aria-hidden className={cn(place, "text-success-foreground")} />
    );
  if (props.outcome === "failed")
    return <X aria-hidden className={cn(place, "text-destructive")} />;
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
