import { Fragment, type ReactNode } from "react";
import {
  SandboxStateDot,
  SandboxStatusElapsed,
} from "@/components/sandboxes/sandbox-status-row";
import type {
  SandboxStatusPill,
  SandboxStatusTimer,
  SandboxStatusTone,
} from "@/lib/sandboxes/sandbox-status-row";
import { cn } from "@/lib/utils";

const DOT_TONE: Record<SandboxStatusTone, string> = {
  success: "text-success-foreground",
  info: "text-info-foreground",
  warning: "text-warning-foreground",
  destructive: "text-destructive",
  muted: "text-muted-foreground",
};

/** The states that need the person; every other one reads as plain text. */
const WORD_TONE: Record<SandboxStatusTone, string | null> = {
  success: null,
  info: null,
  muted: null,
  warning: "text-warning-foreground",
  destructive: "text-destructive",
};

/**
 * One sandbox as a tile of the chat's sandbox card: its name, the worker on
 * it, then its state and cost. The tile fills the share of the row its list
 * gives it, and takes a row of its own while it has a notice to show.
 */
export function SandboxTile(props: {
  readonly name: string;
  /** The state, and any condition beside it; empty where the state is not known. */
  readonly pills: readonly SandboxStatusPill[];
  readonly timer: SandboxStatusTimer | null;
  /** The worker on the sandbox, or what stands in its line. */
  readonly worker: ReactNode;
  /** The size, where the card's tiles do not share one. */
  readonly shape: string | null;
  readonly cost: string | null;
  readonly onSelect: (() => void) | null;
  readonly actions: ReactNode;
  /** What the sandbox's last action came to, such as a failure. */
  readonly notice: ReactNode;
  readonly quiet: boolean;
}): ReactNode {
  const { pills, timer, quiet } = props;
  const state = pills.at(0);
  return (
    <div
      data-testid="sandbox-tile"
      className={cn(
        "relative flex h-full min-w-0 flex-col gap-0.5 rounded-md border border-border/50 bg-background py-1.5 pr-1.5 pl-2.5 hover:border-border",
        state?.tone === "destructive" &&
          "border-destructive/50 hover:border-destructive/70",
      )}
    >
      {props.onSelect === null ? null : (
        <button
          type="button"
          aria-label={`View usage for ${props.name}`}
          aria-haspopup="dialog"
          className="absolute inset-0 z-10 rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
          onClick={props.onSelect}
        />
      )}
      <div className="flex min-h-6 min-w-0 flex-wrap items-center gap-x-2">
        {state === undefined ? null : (
          <span className={cn("flex shrink-0", DOT_TONE[state.tone])}>
            <SandboxStateDot dot={state.dot} />
          </span>
        )}
        <span
          data-testid="sandbox-status-row-name"
          className={cn(
            "min-w-0 flex-1 basis-24 text-ui-sm wrap-anywhere",
            quiet
              ? "font-medium text-muted-foreground"
              : "font-semibold text-foreground",
          )}
        >
          {props.name}
        </span>
        {props.actions === null ? null : (
          <div className="relative z-20 flex max-w-full items-center">
            {props.actions}
          </div>
        )}
      </div>
      <div className="flex min-h-5 min-w-0 items-center text-ui-sm">
        {props.worker}
      </div>
      <div className="flex min-h-4 min-w-0 items-baseline justify-between gap-2 pr-1 text-ui-xs text-muted-foreground">
        <span className="min-w-0">
          {pills.map((pill, index) => (
            <Fragment key={pill.word}>
              {index === 0 ? null : " · "}
              <span
                data-testid="sandbox-status-row-state"
                className={cn(WORD_TONE[pill.tone])}
              >
                {pill.word}
              </span>
              {/* How long it has been in its state, which comes first. */}
              {index === 0 && timer !== null ? (
                <>
                  {timer.resolution === "seconds" ? " · " : " "}
                  <SandboxStatusElapsed timer={timer} />
                </>
              ) : null}
            </Fragment>
          ))}
          {props.shape === null ? null : (
            <span data-testid="sandbox-tile-shape">
              {pills.length === 0 ? null : " · "}
              {props.shape}
            </span>
          )}
        </span>
        {props.cost === null ? null : (
          <span
            data-testid="sandbox-tile-cost"
            className="shrink-0 tabular-nums"
          >
            {props.cost}
          </span>
        )}
      </div>
      {props.notice === null ? null : (
        <div
          data-sandbox-tile-notice=""
          className="relative z-20 min-w-0 pt-1 pr-1"
        >
          {props.notice}
        </div>
      )}
    </div>
  );
}
