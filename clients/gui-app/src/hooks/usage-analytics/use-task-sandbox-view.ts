import { useState } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { HostSandboxUsageSummaryResponse } from "@traycer/protocol/host/usage-analytics/schemas";
import type { TaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import { resolveSandboxUsageName } from "@/lib/usage-analytics/sandbox-display-name";

/** One sandbox of a usage report, by the name its viewer may read. */
export interface SandboxUsageRow {
  readonly sandboxId: string;
  readonly name: string | undefined;
  readonly report:
    | HostSandboxUsageSummaryResponse["sandboxes"][number]
    | undefined;
  readonly selectable: boolean;
}

interface TaskSandboxReport {
  readonly summary: HostSandboxUsageSummaryResponse | null;
  readonly loading: boolean;
  /** Pages follow the ones read so far. */
  readonly hasMore: boolean;
  /** The task's own sandboxes: `null` until known, absent when never read. */
  readonly taskRows?: readonly SandboxSummary[] | null;
  readonly taskHosts?: TaskHostsView;
  /** Every sandbox the viewer may name. */
  readonly sandboxes: readonly SandboxSummary[];
}

/** A task's charged sandboxes, as every list of them draws it. */
export interface TaskSandboxView {
  readonly rows: readonly SandboxUsageRow[];
  readonly loading: boolean;
  readonly unavailable: boolean;
  /** Charges are still arriving, said even before the first one settles. */
  readonly catchingUp: boolean;
  /** Nothing was charged that is known of yet. */
  readonly empty: boolean;
  /** The charge of all of them, not only the rows read so far. */
  readonly chargedMc: number | null;
}

/** A report that may be read, else `null`. */
export function readableSummary(
  summary: HostSandboxUsageSummaryResponse | null,
): HostSandboxUsageSummaryResponse | null {
  return summary?.coverage === "unavailable" ? null : summary;
}

/**
 * A task's sandboxes that were charged in the period, in the report's order.
 * `null` for a task no sandbox was charged to, and until its hosts are known.
 */
export function useTaskSandboxView(
  report: TaskSandboxReport,
): TaskSandboxView | null {
  const { loading } = report;
  const summary = loading ? null : readableSummary(report.summary);
  const rows = useTaskRows(report, summary);
  if (!hostsKnown(report)) return null;
  const catchingUp = summary?.coverage === "partial";
  const awaited = summary === null && (report.taskRows ?? []).length > 0;
  const moreToRead = summary !== null && report.hasMore;
  if (rows.length === 0 && !catchingUp && !awaited && !moreToRead) return null;
  return {
    rows,
    loading,
    unavailable: summary === null,
    catchingUp,
    empty: !loading && rows.length === 0 && !moreToRead,
    chargedMc: summary?.totals?.settledAmountMc ?? null,
  };
}

const NO_DRAWN_ROWS: readonly SandboxUsageRow[] = [];

/** What retained rows draw while their report reloads. */
function drawnKey(rows: readonly SandboxUsageRow[]): string {
  return JSON.stringify(
    rows.map((row) => [row.sandboxId, row.name ?? null, row.selectable]),
  );
}

/**
 * The rows last drawn stay while the report reloads, so a focused row and the
 * list's order survive a change of period or task hosts.
 */
function useTaskRows(
  report: TaskSandboxReport,
  summary: HostSandboxUsageSummaryResponse | null,
): readonly SandboxUsageRow[] {
  const [drawn, setDrawn] = useState<readonly SandboxUsageRow[]>(NO_DRAWN_ROWS);
  if (summary === null) return report.loading ? drawn : [];
  const rows = taskSummaryRows(report, summary);
  if (drawnKey(rows) !== drawnKey(drawn)) setDrawn(rows);
  return rows;
}

/** Whether the task's hosts and live sandbox list are known. */
function hostsKnown(report: TaskSandboxReport): boolean {
  return report.taskRows !== null;
}

function endedHostIds(hosts: TaskHostsView | undefined): ReadonlySet<string> {
  return new Set(
    hosts?.kind === "hosts"
      ? hosts.hosts
          .filter((host) => host.sandboxEnd !== null)
          .map((host) => host.hostId)
      : [],
  );
}

function sandboxesById(
  sandboxes: readonly SandboxSummary[],
): ReadonlyMap<string, SandboxSummary> {
  return new Map(
    [...sandboxes].reverse().map((sandbox) => [sandbox.id, sandbox]),
  );
}

function taskSummaryRows(
  report: TaskSandboxReport,
  summary: HostSandboxUsageSummaryResponse,
): readonly SandboxUsageRow[] {
  const { taskRows, taskHosts } = report;
  const byId = sandboxesById(report.sandboxes);
  const ended = endedHostIds(taskHosts);
  return summary.sandboxes.map((entry) => {
    const sandbox = byId.get(entry.sandboxId);
    return {
      sandboxId: entry.sandboxId,
      name: resolveSandboxUsageName(sandbox?.displayName, entry.label),
      report: entry,
      selectable:
        taskRows === undefined
          ? true
          : sandbox !== undefined && !ended.has(sandbox.hostId),
    };
  });
}
