import { Fragment, type ReactNode } from "react";
import { Box } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useElapsedSeconds } from "@/hooks/use-elapsed-seconds";
import { formatClockDuration } from "@/lib/format-duration";
import { useSampledNow } from "@/lib/relative-time";
import type { SandboxRowVerb } from "@/hooks/sandboxes/use-sandbox-operation";
import {
  formatSandboxDuration,
  sandboxRowActionLabel,
} from "@/lib/sandboxes/sandbox-row-lines";
import type {
  SandboxCardOffer,
  SandboxCardWake,
  SandboxStatusDot,
  SandboxStatusPill,
  SandboxStatusTimer,
} from "@/lib/sandboxes/sandbox-status-row";
import { cn } from "@/lib/utils";

export interface SandboxStatusRowProps {
  readonly name: string;
  /** The state, and any condition beside it; empty where the state is not known. */
  readonly pills: readonly SandboxStatusPill[];
  readonly timer: SandboxStatusTimer | null;
  /** One line, joined with `·`. */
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
  readonly onSelect?: (() => void) | null;
  readonly usage?: ReactNode;
}

/**
 * One sandbox as a line of the Sandboxes panel: the box every host list draws
 * a sandbox with (`HostGlyph`), the name with its state and how long, a line
 * of details (the OS among them), and the actions. It draws what it is given
 * and reads nothing, so the chat and the layout editor's sample cannot drift.
 */
export function SandboxStatusRow(props: SandboxStatusRowProps): ReactNode {
  const { quiet } = props;
  return (
    <div className="@container relative min-w-0" data-testid={props.testId}>
      {props.onSelect === null || props.onSelect === undefined ? null : (
        <button
          type="button"
          aria-label={`View usage for ${props.name}`}
          aria-haspopup="dialog"
          className="absolute inset-0 z-10 rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
          onClick={props.onSelect}
        />
      )}
      <div
        className={cn(
          "grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2.5 gap-y-2 @md:grid-cols-[auto_minmax(0,1fr)_auto]",
          props.className,
        )}
      >
        <span
          aria-hidden
          className={cn(
            "flex size-7 shrink-0 items-center justify-center rounded-md border border-border/60 bg-foreground/5",
            quiet ? "text-muted-foreground" : "text-foreground",
          )}
        >
          <Box className="size-4" />
        </span>
        <div className="flex min-w-0 flex-col gap-0.5">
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
            {props.pills.map((pill, index) => (
              <Fragment key={pill.word}>
                <Badge
                  variant={pill.tone}
                  className="rounded-full"
                  data-testid="sandbox-status-row-state"
                >
                  <SandboxStateDot dot={pill.dot} />
                  {pill.word}
                </Badge>
                {/* How long it has been in its state, which comes first. */}
                {index === 0 && props.timer !== null ? (
                  <SandboxStatusElapsed timer={props.timer} />
                ) : null}
              </Fragment>
            ))}
          </div>
          {props.details.length === 0 ? null : (
            <p
              data-testid="sandbox-status-row-details"
              className="text-ui-xs text-muted-foreground wrap-anywhere"
            >
              {props.details.join(" · ")}
            </p>
          )}
          {props.usage}
        </div>
        {props.actions === null ? null : (
          <div className="relative z-20 col-span-full flex flex-wrap items-center justify-end gap-1.5 @md:col-span-1">
            {props.actions}
          </div>
        )}
        {props.notice === null ? null : (
          <div className="relative z-20 col-span-full min-w-0">
            {props.notice}
          </div>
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
export function SandboxStateDot(props: {
  readonly dot: SandboxStatusDot;
}): ReactNode {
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
export function SandboxStatusElapsed(props: {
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

/**
 * Open, Suspend (or Stop in its place) or Resume (Start for a stopped
 * sandbox), and Destroy as the row's actions draw them, reading nothing: the
 * listed row wires them to a sandbox, and a surface with sample data draws
 * the same buttons over handlers of its own.
 */
export function SandboxStatusRowButtonsView(props: {
  readonly name: string;
  readonly offer: SandboxCardOffer;
  /**
   * The lifecycle operation in flight: its button shows it, and Suspend,
   * Stop, Resume, Start and Destroy wait for it.
   */
  readonly pendingVerb: SandboxRowVerb | null;
  readonly onOpen: () => void;
  readonly onRest: () => void;
  readonly onWake: (verb: SandboxCardWake) => void;
  readonly onDestroy: () => void;
}): ReactNode {
  const { offer, pendingVerb } = props;
  const wake = offer.wake;
  return (
    <>
      {offer.open ? (
        <Button
          type="button"
          // Filled while the sandbox is up and can be put to rest beside it;
          // on a resting row Open is the quiet outline.
          variant={offer.rest === null ? "outline" : "default"}
          size="sm"
          aria-label={`Open ${props.name}`}
          data-testid="sandbox-status-row-open"
          onClick={props.onOpen}
        >
          Open
        </Button>
      ) : null}
      {offer.rest === null ? null : (
        <SandboxVerbButton
          verb={offer.rest}
          name={props.name}
          pendingVerb={pendingVerb}
          onClick={props.onRest}
        />
      )}
      {wake === null ? null : (
        <SandboxVerbButton
          verb={wake}
          name={props.name}
          pendingVerb={pendingVerb}
          onClick={() => props.onWake(wake)}
        />
      )}
      {offer.destroy ? (
        <>
          <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" />
          <SandboxVerbButton
            verb="destroy"
            name={props.name}
            pendingVerb={pendingVerb}
            onClick={props.onDestroy}
          />
        </>
      ) : null}
    </>
  );
}

function SandboxVerbButton(props: {
  readonly verb: "suspend" | "stop" | SandboxCardWake | "destroy";
  readonly name: string;
  readonly pendingVerb: SandboxRowVerb | null;
  readonly onClick: () => void;
}): ReactNode {
  const label = sandboxRowActionLabel(props.verb);
  return (
    <Button
      type="button"
      variant={props.verb === "destroy" ? "destructive-ghost" : "outline"}
      size="sm"
      disabled={props.pendingVerb !== null}
      aria-label={`${label} ${props.name}`}
      data-testid={`sandbox-status-row-${props.verb}`}
      onClick={props.onClick}
    >
      {props.pendingVerb === props.verb ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
      {label}
    </Button>
  );
}
