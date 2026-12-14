import type {
  SandboxOperationEvidence,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";

const MOVING_STATES: ReadonlySet<SandboxSummary["state"]> = new Set([
  "creating",
  "starting",
  "resuming",
  "suspending",
  "stopping",
  "destroying",
]);

/** The row's operation is newer than `previousAt` and has landed where the row is. */
export function settledNewerOperation(
  row: SandboxSummary,
  previousAt: number | null | undefined,
): boolean {
  const operation = row.operation;
  return (
    operation !== null &&
    (previousAt === null ||
      previousAt === undefined ||
      operation.at > previousAt) &&
    operation.state === row.state &&
    !MOVING_STATES.has(row.state)
  );
}

/**
 * How a newer operation that settled at rest with no proof of its own
 * ended: a rolled-back wake failed, any other rest just rested.
 */
export function restedWithoutEvidence(
  row: SandboxSummary,
  previousAt: number | null | undefined,
): "failed" | "rested" | null {
  if (
    !settledNewerOperation(row, previousAt) ||
    row.operation?.evidence ||
    !(
      row.state === "suspended" ||
      row.state === "stopped" ||
      row.state === "released"
    )
  )
    return null;
  return row.operation?.outcomeCause === "failure" ? "failed" : "rested";
}

/** A failed stop or suspension says nothing about the current wake. */
export function sandboxStartEvidence(
  row: SandboxSummary,
): SandboxOperationEvidence | null {
  const evidence = row.operation?.evidence;
  return evidence?.verb === "start" || evidence?.verb === "resume"
    ? evidence
    : null;
}

/** An older list is inconclusive. Only the same source and operation prove
 * that no new attempt began after the last one. */
export function wakeBaseline(
  row: SandboxSummary | null | undefined,
  held: {
    readonly previousAt?: number;
    readonly source?: SandboxSummary["state"];
  } | null,
): "unchanged" | "older" | "other" {
  if (
    held?.previousAt === undefined ||
    !row?.operation ||
    row.state === "awake"
  )
    return "other";
  if (row.operation.at === held.previousAt && row.state === held.source)
    return "unchanged";
  return row.operation.at <= held.previousAt ? "older" : "other";
}
