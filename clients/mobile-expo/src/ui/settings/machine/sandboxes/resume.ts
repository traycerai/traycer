import { sandboxRowAwake } from "@/lib/sandboxes/sandbox-row-lines";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";

/** A Resume this app sent, or saw under way in the list. */
export interface SeenResume {
  /** When the list says the operation waking it began. */
  readonly operationAt: number | null;
  /** Sent from here, and the list does not show its operation yet. */
  readonly sent: boolean;
  /** The sandbox's own host has answered since. */
  readonly reported: boolean;
}

export const sentResume = (row: SandboxSummary): SeenResume => ({
  operationAt: row.operation?.at ?? null,
  sent: true,
  reported: false,
});

/** What a newer list leaves of a Resume. Null once it is over, or for none. */
export function followResume(
  row: SandboxSummary,
  seen: SeenResume | null,
): SeenResume | null {
  if (row.kind === "automation" || row.frozen) return null;
  const { operation } = row;
  if (row.state === "resuming") {
    const operationAt = operation?.at ?? row.lastTransitionAt;
    if (seen?.sent === true) return { ...seen, operationAt, sent: false };
    return seen?.operationAt === operationAt
      ? seen
      : { operationAt, sent: false, reported: false };
  }
  if (seen === null) return null;
  if (operation !== null && operation.at !== seen.operationAt)
    return seen.sent &&
      operation.cause === "wake" &&
      operation.fromState === "suspended" &&
      operation.outcomeCause !== "failure"
      ? { ...seen, operationAt: operation.at, sent: false }
      : null;
  return row.state === "awake" || (seen.sent && !seen.reported) ? seen : null;
}

/** Listed awake after a Resume, while its host has yet to answer. */
export const resumePending = (
  row: SandboxSummary,
  seen: SeenResume | null,
): boolean =>
  seen !== null &&
  sandboxRowAwake(row) &&
  row.guestConfigured !== false &&
  (row.state === "resuming" || !seen.reported);
