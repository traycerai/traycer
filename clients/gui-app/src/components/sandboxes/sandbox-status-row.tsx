import type { ReactNode } from "react";
import { Grid2x2, SquareTerminal } from "lucide-react";
import type { SandboxOs } from "@traycer/protocol/host/sandbox-control";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useElapsedSeconds } from "@/hooks/use-elapsed-seconds";
import { formatClockDuration } from "@/lib/format-duration";
import { useSampledNow } from "@/lib/relative-time";
import { formatSandboxDuration } from "@/lib/sandboxes/sandbox-row-lines";
import type {
  SandboxStatusDot,
  SandboxStatusPill,
  SandboxStatusTimer,
} from "@/lib/sandboxes/sandbox-status-row";
import { cn } from "@/lib/utils";

/** `card` is the chat's sandbox card; `row` is a line of the Sandboxes panel. */
export type SandboxStatusRowDensity = "card" | "row";

export interface SandboxStatusRowProps {
  readonly density: SandboxStatusRowDensity;
  readonly os: SandboxOs;
  readonly name: string;
  /** The state, and any condition beside it; empty where the state is not known. */
  readonly pills: readonly SandboxStatusPill[];
  readonly timer: SandboxStatusTimer | null;
  /** Tags on a card; one line joined with `·` on a row. */
  readonly details: readonly string[];
  /** The buttons at the right edge, which wrap under the body on a narrow surface. */
  readonly actions: ReactNode | null;
  /** A line under the whole row, such as an action's failure. */
  readonly notice: ReactNode | null;
  /** A sandbox that is gone or failed: its name and icon recede. */
  readonly quiet: boolean;
  /** Placement and padding, which belong to the surface the row sits in. */
  readonly className: string | undefined;
  readonly testId: string | undefined;
}

/**
 * One sandbox as the chat card and the Sandboxes panel both draw it: an OS
 * icon tile, the name with its state and how long, a line of details, and
 * the actions. It draws what it is given and reads nothing, so the two
 * surfaces cannot drift.
 */
export function SandboxStatusRow(props: SandboxStatusRowProps): ReactNode {
  const { density, quiet } = props;
  const OsIcon = props.os === "windows" ? Grid2x2 : SquareTerminal;
  return (
    <div className="@container min-w-0" data-testid={props.testId}>
      <div
        className={cn(
          "grid grid-cols-[auto_minmax(0,1fr)] items-center @md:grid-cols-[auto_minmax(0,1fr)_auto]",
          density === "card" ? "gap-x-3 gap-y-2.5" : "gap-x-2.5 gap-y-2",
          props.className,
        )}
      >
        <span
          aria-hidden
          className={cn(
            "flex shrink-0 items-center justify-center rounded-md border border-border/60 bg-foreground/5",
            density === "card" ? "size-9" : "size-7",
            quiet ? "text-muted-foreground" : "text-foreground",
          )}
        >
          <OsIcon className={density === "card" ? "size-4.5" : "size-4"} />
        </span>
        <div
          className={cn(
            "flex min-w-0 flex-col",
            density === "card" ? "gap-1.5" : "gap-0.5",
          )}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span
              data-testid="sandbox-status-row-name"
              className={cn(
                "min-w-0 text-ui-sm wrap-anywhere",
                quiet
                  ? "font-medium text-muted-foreground"
                  : "font-semibold text-foreground",
              )}
            >
              {props.name}
            </span>
            {props.pills.map((pill) => (
              <Badge
                key={pill.word}
                variant={pill.tone}
                className="rounded-full"
                data-testid="sandbox-status-row-state"
              >
                <StatusDot dot={pill.dot} />
                {pill.word}
              </Badge>
            ))}
            {props.timer === null ? null : (
              <SandboxStatusElapsed timer={props.timer} />
            )}
          </div>
          <SandboxStatusDetails density={density} details={props.details} />
        </div>
        {props.actions === null ? null : (
          <div className="col-span-full flex flex-wrap items-center justify-end gap-1.5 @md:col-span-1">
            {props.actions}
          </div>
        )}
        {props.notice === null ? null : (
          <div className="col-span-full min-w-0">{props.notice}</div>
        )}
      </div>
    </div>
  );
}

const DOT_CLASS: Record<Exclude<SandboxStatusDot, "none">, string> = {
  solid: "bg-current",
  ring: "border border-current",
  pulse: "animate-pulse bg-current motion-reduce:animate-none",
};

/** Decorative: the word beside it says the state. */
function StatusDot(props: { readonly dot: SandboxStatusDot }): ReactNode {
  if (props.dot === "none") return null;
  return (
    <span
      aria-hidden
      className={cn("size-1.5 shrink-0 rounded-full", DOT_CLASS[props.dot])}
    />
  );
}

const ELAPSED_CLASS = "shrink-0 text-ui-xs text-muted-foreground tabular-nums";

/**
 * The tick lives in these leaves so only the counter re-renders: each second
 * while a sandbox comes up, and on the shared minute clock once it is awake.
 */
function SandboxStatusElapsed(props: {
  readonly timer: SandboxStatusTimer;
}): ReactNode {
  return props.timer.resolution === "seconds" ? (
    <ElapsedSeconds since={props.timer.since} />
  ) : (
    <ElapsedMinutes since={props.timer.since} />
  );
}

function ElapsedSeconds(props: { readonly since: number }): ReactNode {
  const seconds = useElapsedSeconds(props.since, 0, null);
  return (
    <span data-testid="sandbox-status-row-timer" className={ELAPSED_CLASS}>
      {formatClockDuration(seconds)}
    </span>
  );
}

function ElapsedMinutes(props: { readonly since: number }): ReactNode {
  const now = useSampledNow();
  return (
    <span data-testid="sandbox-status-row-timer" className={ELAPSED_CLASS}>
      {formatSandboxDuration(now - props.since)}
    </span>
  );
}

function SandboxStatusDetails(props: {
  readonly density: SandboxStatusRowDensity;
  readonly details: readonly string[];
}): ReactNode {
  if (props.details.length === 0) return null;
  if (props.density === "row") {
    return (
      <p
        data-testid="sandbox-status-row-details"
        className="text-ui-xs text-muted-foreground wrap-anywhere"
      >
        {props.details.join(" · ")}
      </p>
    );
  }
  return (
    <ul
      data-testid="sandbox-status-row-details"
      className="flex min-w-0 flex-wrap gap-x-1.5 gap-y-1"
    >
      {props.details.map((detail) => (
        <li key={detail} className="flex min-w-0">
          <Badge variant="muted" wrap>
            {detail}
          </Badge>
        </li>
      ))}
    </ul>
  );
}

/**
 * Open and Stop as the row's actions draw them, reading nothing: the listed
 * row wires them to a sandbox, and a surface with sample data draws the same
 * two buttons over handlers of its own.
 */
export function SandboxOpenStopButtonsView(props: {
  readonly name: string;
  readonly openOffered: boolean;
  readonly stopOffered: boolean;
  /** An action on this sandbox is in flight: both buttons hold. */
  readonly pending: boolean;
  /** That action is Stop, which shows it on its own button. */
  readonly stopPending: boolean;
  readonly onOpen: () => void;
  readonly onStop: () => void;
}): ReactNode {
  return (
    <>
      {props.openOffered ? (
        <Button
          type="button"
          // The one filled button on the row while there is a second action
          // beside it; alone, Open is the quiet outline every resting row has.
          variant={props.stopOffered ? "default" : "outline"}
          size="sm"
          disabled={props.pending}
          aria-label={`Open ${props.name}`}
          data-testid="sandbox-status-row-open"
          onClick={props.onOpen}
        >
          Open
        </Button>
      ) : null}
      {props.stopOffered ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={props.pending}
          aria-label={`Stop ${props.name}`}
          data-testid="sandbox-status-row-stop"
          onClick={props.onStop}
        >
          {props.stopPending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          Stop
        </Button>
      ) : null}
    </>
  );
}
