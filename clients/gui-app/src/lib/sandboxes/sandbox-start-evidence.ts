import type {
  SandboxOperationEvidence,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";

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
