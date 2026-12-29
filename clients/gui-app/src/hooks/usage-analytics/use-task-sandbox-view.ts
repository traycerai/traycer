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
  readonly epicId: string | null;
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

interface RetainedSandboxRow {
  readonly sandboxId: string;
  readonly label: string | null;
}

const NO_RETAINED_ROWS: readonly RetainedSandboxRow[] = [];

/** What retained rows keep across a reload: ids, order, and server labels. */
function retainedKey(rows: readonly RetainedSandboxRow[]): string {
  return JSON.stringify(rows.map((row) => [row.sandboxId, row.label]));
}

/**
 * The rows last answered keep their order while the report reloads, while
 * their names and openability rederive from current live rows and task
 * membership so a rename, removal or ended host takes effect at once.
 */
function useTaskRows(
  report: TaskSandboxReport,
  summary: HostSandboxUsageSummaryResponse | null,
): readonly SandboxUsageRow[] {
  const [retained, setRetained] =
    useState<readonly RetainedSandboxRow[]>(NO_RETAINED_ROWS);
  if (summary === null) {
    return report.loading ? deriveTaskRows(report, retained, false) : [];
  }
  const nextRetained: readonly RetainedSandboxRow[] = summary.sandboxes.map(
    (entry) => ({ sandboxId: entry.sandboxId, label: entry.label }),
  );
  if (retainedKey(nextRetained) !== retainedKey(retained)) {
    setRetained(nextRetained);
  }
  return deriveTaskRows(report, summary.sandboxes, true);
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

/**
 * Matches `SandboxUsageDetail`'s binding rule: an existing sandbox opens detail
 * only when it is live, its host is not marked ended on the task, and it either
 * runs a chat on an active task host or was created by this task.
 */
function canOpenTaskSandboxDetail(
  sandbox: SandboxSummary | undefined,
  activeTaskRowIds: ReadonlySet<string>,
  ended: ReadonlySet<string>,
  epicId: string | null,
): boolean {
  if (sandbox === undefined || ended.has(sandbox.hostId)) return false;
  if (activeTaskRowIds.has(sandbox.id)) return true;
  return epicId !== null && sandbox.createdByTaskId === epicId;
}

function deriveTaskRows(
  report: TaskSandboxReport,
  entries:
    | readonly HostSandboxUsageSummaryResponse["sandboxes"][number][]
    | readonly RetainedSandboxRow[],
  includeReport: boolean,
): readonly SandboxUsageRow[] {
  const { taskRows, taskHosts, epicId } = report;
  const byId = sandboxesById(report.sandboxes);
  const ended = endedHostIds(taskHosts);
  const activeTaskRowIds = new Set(taskRows?.map((sandbox) => sandbox.id));
  return entries.map((entry) => {
    const sandbox = byId.get(entry.sandboxId);
    return {
      sandboxId: entry.sandboxId,
      name: resolveSandboxUsageName(sandbox?.displayName, entry.label),
      report: includeReport && "days" in entry ? entry : undefined,
      selectable:
        taskRows === undefined
          ? false
          : canOpenTaskSandboxDetail(sandbox, activeTaskRowIds, ended, epicId),
    };
  });
}
