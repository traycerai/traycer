import { useState } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { HostSandboxUsageSummaryResponse } from "@traycer/protocol/host/usage-analytics/schemas";
import type { TaskHostsView } from "@/hooks/epic/use-task-hosts-view";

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
  // Every row read so far can be of a sandbox this app does not place in the
  // task, with others still to read.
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

interface DrawnRows {
  readonly rows: readonly SandboxUsageRow[];
  readonly hostIds: readonly string[];
}

const NOTHING_DRAWN: DrawnRows = { rows: [], hostIds: [] };

/** What retained rows draw while their report reloads, and the hosts they were read for. */
function drawnKey(drawn: DrawnRows): string {
  return JSON.stringify([
    drawn.rows.map((row) => [row.sandboxId, row.name ?? null, row.selectable]),
    drawn.hostIds,
  ]);
}

/**
 * The rows last drawn stay while the report reloads, so a focused row and the
 * list's order survive a change of period. A sandbox that left the task
 * meanwhile is dropped at once.
 */
function useTaskRows(
  report: TaskSandboxReport,
  summary: HostSandboxUsageSummaryResponse | null,
): readonly SandboxUsageRow[] {
  const [drawn, setDrawn] = useState<DrawnRows>(NOTHING_DRAWN);
  if (summary === null) return report.loading ? stillInTask(drawn, report) : [];
  const rows = taskSummaryRows(report, summary);
  const next = { rows, hostIds: attachedHostIds(report.taskHosts) };
  if (drawnKey(next) !== drawnKey(drawn)) setDrawn(next);
  return rows;
}

/** Whether the task's hosts are known, and it has any to charge for. */
function hostsKnown(report: TaskSandboxReport): boolean {
  const { taskRows, taskHosts } = report;
  if (taskRows === null) return false;
  return !(taskHosts?.kind === "none" && taskHosts.resolved === true);
}

function attachedHostIds(hosts: TaskHostsView | undefined): readonly string[] {
  return hosts?.kind === "hosts"
    ? hosts.hosts.map((host) => host.hostId).sort()
    : [];
}

function stillInTask(
  drawn: DrawnRows,
  report: TaskSandboxReport,
): readonly SandboxUsageRow[] {
  if (report.taskRows === undefined) return drawn.rows;
  const attached = new Set(attachedHostIds(report.taskHosts));
  if (drawn.hostIds.every((hostId) => attached.has(hostId))) return drawn.rows;
  // A host left, and a sandbox missing from the list may have been on it.
  const byId = sandboxesById(report.sandboxes);
  return drawn.rows.filter((row) => {
    const sandbox = byId.get(row.sandboxId);
    return sandbox !== undefined && attached.has(sandbox.hostId);
  });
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
  const attached = new Set(attachedHostIds(taskHosts));
  const current = new Set(taskRows?.map((sandbox) => sandbox.id));
  return summary.sandboxes.flatMap((entry) => {
    const sandbox = byId.get(entry.sandboxId);
    const left =
      taskHosts !== undefined &&
      sandbox !== undefined &&
      !attached.has(sandbox.hostId);
    if (left) return [];
    return [
      {
        sandboxId: entry.sandboxId,
        name: sandbox?.displayName,
        report: entry,
        selectable: taskRows === undefined || current.has(entry.sandboxId),
      },
    ];
  });
}
