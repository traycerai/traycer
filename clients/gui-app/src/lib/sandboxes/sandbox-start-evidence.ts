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

/** An unchanged source can still have a wake in flight. Neither its previous
 * operation nor an older list can prove the fate of that wake. */
export function wakeBaseline(
  row: SandboxSummary | null | undefined,
  held: {
    readonly previousAt?: number;
    readonly source?: SandboxSummary["state"];
  } | null,
): "unchanged" | "older" | "other" {
  if (!row || !held || row.state === "awake") return "other";
  if (row.state === held.source && row.operation?.at === held.previousAt)
    return "unchanged";
  return held.previousAt !== undefined &&
    row.operation &&
    (row.operation.at < held.previousAt ||
      (held.source !== undefined && row.operation.at === held.previousAt))
    ? "older"
    : "other";
}
