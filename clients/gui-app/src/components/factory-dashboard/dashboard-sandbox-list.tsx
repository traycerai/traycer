import type { ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  LIST_CELL,
  LIST_HEAD,
  LIST_HEAD_CELL,
  LIST_ONLY_NARROW,
  LIST_ONLY_WIDE,
  LIST_ROW,
  LIST_TABLE,
} from "@/components/factory-dashboard/dashboard-list";
import { DashboardListLoading } from "@/components/factory-dashboard/dashboard-list-loading";
import { useDashboardTabScope } from "@/components/factory-dashboard/dashboard-tab-scope";
import type { SandboxUsagePaging } from "@/components/usage-analytics/sandbox-usage-summary";
import type {
  SandboxUsageRow,
  TaskSandboxView,
} from "@/hooks/usage-analytics/use-task-sandbox-view";
import {
  sandboxCharge,
  sandboxMinutes,
  sandboxTotalNote,
} from "@/lib/factory-dashboard/dashboard-sandbox-figures";
import { openSandboxUsage } from "@/stores/sandboxes/sandbox-usage-navigation";
import { cn } from "@/lib/utils";

const MUTED_TEXT = "text-ui-sm text-muted-foreground";

/** The task's charged sandboxes, each opening its own charge, a page at a time. */
export function DashboardSandboxList(props: {
  readonly view: TaskSandboxView;
  readonly onRetry: (() => void) | null;
  readonly paging: SandboxUsagePaging;
}): ReactNode {
  const { view, onRetry, paging } = props;
  const { rows } = view;
  const firstRead = view.loading && rows.length === 0;
  const totalNote = sandboxTotalNote(view);
  return (
    <div className="flex flex-col gap-2" data-testid="dashboard-sandbox-list">
      {firstRead ? <DashboardListLoading lines="two" /> : null}
      {totalNote === null ? null : <p className={MUTED_TEXT}>{totalNote}</p>}
      <RetrySandboxes onRetry={view.loading ? null : onRetry} />
      {rows.length === 0 ? null : (
        <SandboxTable rows={rows} loading={view.loading} />
      )}
      {paging.failed && !paging.loadingMore ? (
        <p role="alert" className={MUTED_TEXT}>
          Couldn&apos;t load more sandboxes.
        </p>
      ) : null}
      {paging.hasMore && (rows.length > 0 || !view.unavailable) ? (
        <div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={view.loading || paging.loadingMore}
            data-testid="dashboard-sandboxes-more"
            data-usage-export-exclude=""
            onClick={paging.onMore}
          >
            {paging.loadingMore ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            Show more
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** "Try again" under charges that could not be read. */
export function RetrySandboxes(props: {
  readonly onRetry: (() => void) | null;
}): ReactNode {
  if (props.onRetry === null) return null;
  return (
    <div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-usage-export-exclude=""
        onClick={props.onRetry}
      >
        Try again
      </Button>
    </div>
  );
}

function SandboxTable(props: {
  readonly rows: readonly SandboxUsageRow[];
  readonly loading: boolean;
}): ReactNode {
  return (
    <table className={LIST_TABLE} aria-busy={props.loading}>
      <thead className={LIST_HEAD}>
        <tr>
          <th scope="col" className={LIST_HEAD_CELL}>
            Sandbox
          </th>
          <th scope="col" className={cn(LIST_HEAD_CELL, "text-right")}>
            Awake
          </th>
          <th scope="col" className={cn(LIST_HEAD_CELL, "text-right")}>
            Charged
          </th>
        </tr>
      </thead>
      <tbody>
        {props.rows.map((row) => (
          <SandboxRow key={row.sandboxId} row={row} loading={props.loading} />
        ))}
      </tbody>
    </table>
  );
}

const FIGURE_CELL = cn(LIST_CELL, "text-right whitespace-nowrap tabular-nums");

function SandboxRow(props: {
  readonly row: SandboxUsageRow;
  readonly loading: boolean;
}): ReactNode {
  const { row, loading } = props;
  return (
    <tr
      className={LIST_ROW}
      data-testid={`dashboard-sandbox-row-${row.sandboxId}`}
    >
      <th scope="row" className={cn(LIST_CELL, "font-normal")}>
        <span className="flex min-w-0 flex-col gap-0.5">
          <SandboxName row={row} />
          {loading ? null : <SandboxTime row={row} />}
        </span>
      </th>
      <td className={cn(FIGURE_CELL, LIST_ONLY_WIDE)}>
        {loading ? "Loading…" : sandboxMinutes(row.report?.awakeMinutes)}
      </td>
      <td className={FIGURE_CELL}>
        {loading ? "Loading…" : sandboxCharge(row.report?.settledAmountMc)}
      </td>
    </tr>
  );
}

/** Time suspended, after time awake where that has no column. */
function SandboxTime(props: { readonly row: SandboxUsageRow }): ReactNode {
  const awake = props.row.report?.awakeMinutes ?? null;
  const suspended = props.row.report?.suspendedMinutes ?? 0;
  const line = "text-ui-xs text-muted-foreground";
  const parts = [
    ...(awake === null ? [] : [`${sandboxMinutes(awake)} awake`]),
    ...(suspended === 0 ? [] : [`${sandboxMinutes(suspended)} suspended`]),
  ];
  return (
    <>
      <span className={cn(line, LIST_ONLY_NARROW)}>{parts.join(", ")}</span>
      {suspended === 0 ? null : (
        <span className={cn(line, "hidden @min-[36rem]:inline")}>
          {sandboxMinutes(suspended)} suspended
        </span>
      )}
    </>
  );
}

/** Plain text for a sandbox that has left the task, which has no detail. */
function SandboxName(props: { readonly row: SandboxUsageRow }): ReactNode {
  const { epicId } = useDashboardTabScope();
  const { name, sandboxId, selectable } = props.row;
  if (name === undefined || !selectable) {
    return <span className="block truncate">{name ?? "Sandbox"}</span>;
  }
  // A name cut short is read whole on hover.
  return (
    <span className="flex min-w-0">
      <TooltipWrapper
        label={name}
        side="top"
        sideOffset={undefined}
        align="start"
      >
        <Button
          type="button"
          variant="name-link"
          size="inline"
          className="max-w-full min-w-0"
          data-sandbox-id={sandboxId}
          onClick={() => openSandboxUsage(epicId, sandboxId, name)}
        >
          <span className="truncate">{name}</span>
        </Button>
      </TooltipWrapper>
    </span>
  );
}
