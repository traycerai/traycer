import type { ReactNode } from "react";
import { macAmount } from "@/lib/sandboxes/sandbox-row-lines";
import { Button } from "@/components/ui/button";
import {
  hoverTodayCost,
  UNPRICED_AWAKE_RATE,
} from "@/lib/sandboxes/sandbox-strings";

/** What is awake in one configuration, what it costs, and what is idle. */
export function SandboxesSummaryStrip(props: {
  readonly awake: number;
  readonly total: number;
  /** Undefined for no hourly billing, null for an unknown hourly price. */
  readonly price: string | null | undefined;
  /** `null` until the costs are read. */
  readonly todayMc: number | null;
  /** Opens the team's usage; `null` on Personal. */
  readonly onOpenTeamUsage: (() => void) | null;
  readonly nothingRunning: number;
  readonly onReview: () => void;
}): ReactNode {
  const { price, todayMc, onOpenTeamUsage } = props;
  const today =
    price === undefined
      ? (mc: number) => `${macAmount(mc)} today`
      : hoverTodayCost;
  const costNote = [
    price === null ? UNPRICED_AWAKE_RATE : null,
    todayMc === null ? null : today(todayMc),
  ]
    .filter((part) => part !== null)
    .join(" · ");
  return (
    <section
      aria-label="Right now"
      data-testid="sandboxes-summary"
      className="grid divide-y divide-border/60 rounded-xl border border-border/60 bg-card/40 @min-[40rem]/sandboxes:grid-cols-[1fr_1.4fr_1fr] @min-[40rem]/sandboxes:divide-x @min-[40rem]/sandboxes:divide-y-0"
    >
      <SummaryCell
        label={
          <>
            <span
              aria-hidden
              className="size-2 shrink-0 rounded-full bg-success"
            />
            Awake now
          </>
        }
        figure={props.awake}
        unit={`of ${props.total} ${props.total === 1 ? "sandbox" : "sandboxes"}`}
        note={null}
      />
      <SummaryCell
        label="Costing"
        figure={price ?? "—"}
        unit={typeof price === "string" ? "an hour" : null}
        note={
          costNote === "" && onOpenTeamUsage === null ? null : (
            <>
              {costNote}
              {costNote === "" || onOpenTeamUsage === null ? null : " · "}
              {onOpenTeamUsage === null ? null : (
                <Button
                  type="button"
                  variant="link"
                  size="inline-xs"
                  data-testid="sandboxes-team-usage"
                  onClick={onOpenTeamUsage}
                >
                  Team usage and credits
                </Button>
              )}
            </>
          )
        }
      />
      <SummaryCell
        label="Awake with nothing running"
        figure={props.nothingRunning}
        unit={
          props.nothingRunning === 0 ? null : (
            <Button
              type="button"
              variant="link"
              size="inline"
              onClick={props.onReview}
            >
              Review
            </Button>
          )
        }
        note={null}
      />
    </section>
  );
}

/** One figure: a line of its own where the column is narrow, a cell beside the others where it is not. */
function SummaryCell(props: {
  readonly label: ReactNode;
  readonly figure: ReactNode;
  readonly unit: ReactNode;
  readonly note: ReactNode;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 px-3.5 py-2.5 @min-[40rem]/sandboxes:flex-col @min-[40rem]/sandboxes:flex-nowrap @min-[40rem]/sandboxes:items-start @min-[40rem]/sandboxes:justify-start @min-[40rem]/sandboxes:gap-y-0.5 @min-[40rem]/sandboxes:px-4 @min-[40rem]/sandboxes:py-3.5">
      <span className="flex items-center gap-2 text-ui-xs text-muted-foreground">
        {props.label}
      </span>
      <span className="flex flex-wrap items-baseline gap-x-1.5 text-ui-md font-semibold tabular-nums @min-[40rem]/sandboxes:text-title-md">
        {props.figure}
        {props.unit === null ? null : (
          <span className="text-ui-sm font-normal text-muted-foreground">
            {props.unit}
          </span>
        )}
      </span>
      {props.note === null ? null : (
        <span className="w-full text-right text-ui-xs text-muted-foreground tabular-nums @min-[40rem]/sandboxes:text-left">
          {props.note}
        </span>
      )}
    </div>
  );
}
