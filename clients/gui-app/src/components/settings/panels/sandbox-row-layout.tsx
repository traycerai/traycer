import type { ReactNode } from "react";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import type {
  SandboxRowCost,
  SandboxRowLine,
  SandboxRowPurpose,
  SandboxRowStatus,
} from "@/lib/sandboxes/sandbox-row-lines";
import { cn } from "@/lib/utils";

const DOT: Record<SandboxRowStatus["dot"], string> = {
  awake: "bg-success",
  moving: "border-2 border-warning",
  resting: "border-2 border-muted-foreground/70",
  warning: "bg-warning",
  failed: "bg-destructive",
};

const TONE: Record<Exclude<SandboxRowLine["tone"], "plain">, string> = {
  warning: "text-warning-foreground",
  destructive: "text-destructive",
};

/**
 * One line of the list on the grid every row shares: which sandbox, what it is
 * doing and what happens next, what it costs, and its menu. Where the list is
 * narrow, what it is for has a line of its own under the name, and the two
 * status lines become one under that. Columns are counted from the row's end,
 * where they are the same whatever the list puts in front of the dot.
 */
export function SandboxRowLayout(props: {
  readonly name: string;
  readonly purpose: SandboxRowPurpose;
  readonly status: SandboxRowStatus;
  readonly cost: SandboxRowCost;
  readonly menu: ReactNode;
}): ReactNode {
  const { status, cost } = props;
  return (
    <div className="grid grid-cols-[0.5rem_minmax(0,1fr)_auto_1.75rem] items-center gap-x-3 gap-y-0.5 py-2.5 pr-1.5 pl-3.5 @min-[40rem]/sandboxes:min-h-15 @min-[40rem]/sandboxes:grid-cols-[0.5rem_minmax(0,1fr)_13rem_7.5rem_1.75rem] @min-[40rem]/sandboxes:gap-x-3.5 @min-[40rem]/sandboxes:pr-2.5 @min-[40rem]/sandboxes:pl-4">
      <span
        aria-hidden
        data-testid="sandboxes-row-dot"
        className={cn(
          "-col-start-5 row-start-1 size-2 rounded-full @min-[40rem]/sandboxes:-col-start-6",
          DOT[status.dot],
        )}
      />
      <div className="contents @min-[40rem]/sandboxes:-col-start-5 @min-[40rem]/sandboxes:row-start-1 @min-[40rem]/sandboxes:block @min-[40rem]/sandboxes:min-w-0">
        <p
          className="-col-start-4 row-start-1 min-w-0 text-ui-sm font-medium text-foreground"
          data-testid="sandboxes-row-name"
        >
          <TruncatedTextWithTooltip
            text={props.name}
            className="block truncate"
          />
        </p>
        <RowPurpose {...props.purpose} />
      </div>
      <div
        // A new element for each announcement: a live region that only gains
        // its role with its text is not read out.
        key={status.role}
        role={status.role ?? undefined}
        className="-col-start-4 -col-end-1 row-start-3 flex min-w-0 gap-x-1.5 @min-[40rem]/sandboxes:-col-end-3 @min-[40rem]/sandboxes:row-start-1 @min-[40rem]/sandboxes:block"
      >
        <p
          className={cn(
            "max-w-full shrink-0 text-ui-xs text-foreground @min-[40rem]/sandboxes:text-ui-sm",
            toneClass(status.state),
          )}
          data-testid="sandboxes-row-state"
        >
          <TruncatedTextWithTooltip
            text={status.state.text}
            className="block truncate"
          />
        </p>
        {status.next === null ? null : (
          <p
            className={cn(
              "flex min-w-0 text-ui-xs text-muted-foreground before:mr-1.5 before:content-['·'] @min-[40rem]/sandboxes:before:content-none",
              toneClass(status.next),
            )}
            data-testid="sandboxes-row-next"
          >
            <TruncatedTextWithTooltip
              text={status.next.text}
              className="min-w-0 truncate"
            />
          </p>
        )}
      </div>
      <p
        className={cn(
          "-col-start-3 row-start-1 text-right text-ui-sm whitespace-nowrap tabular-nums",
          !cost.hourly && "text-muted-foreground",
        )}
        data-testid="sandboxes-row-cost"
      >
        {cost.figure}
        {cost.hourly ? (
          <span className="text-muted-foreground"> /h</span>
        ) : null}
      </p>
      <div className="-col-start-2 row-start-1 -my-1 @min-[40rem]/sandboxes:my-0">
        {props.menu}
      </div>
    </div>
  );
}

function toneClass(line: SandboxRowLine): string | null {
  return line.tone === "plain" ? null : TONE[line.tone];
}

function RowPurpose(props: SandboxRowPurpose): ReactNode {
  const { starter, purpose } = props;
  if (starter === null && purpose === null) return null;
  return (
    <p
      className="-col-start-4 -col-end-1 row-start-2 flex min-w-0 text-ui-xs text-muted-foreground"
      data-testid="sandboxes-row-purpose"
    >
      {starter === null ? null : (
        <TruncatedTextWithTooltip
          text={starter}
          className="min-w-0 truncate font-medium text-foreground"
        />
      )}
      {starter === null || purpose === null ? null : (
        <span className="shrink-0 whitespace-pre"> · </span>
      )}
      {purpose === null ? null : (
        // Gives way first, so who started it stays readable.
        <TruncatedTextWithTooltip
          text={purpose}
          className="min-w-0 flex-1 truncate"
        />
      )}
    </p>
  );
}
