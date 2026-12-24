import type { AdoptedCommand } from "@traycer-clients/shared/replica-runtime";
import {
  carriedLaneAdmission,
  isLaneWriteIntent,
  readWriteCommandIntent,
  type EpicWriteCommandIntent,
} from "./epic-write-command";
import {
  readEpicWriteAdoptionProof,
  type EpicWriteAdoptionProof,
} from "./epic-write-adoption-baseline";

export interface EpicWriteAdoptionCandidate {
  readonly command: AdoptedCommand<EpicWriteCommandIntent>;
  readonly baseline: EpicWriteAdoptionProof;
}

/** A candidate as the replacement session posts it to its write queue. */
export interface EpicWriteAdoptionRow extends EpicWriteAdoptionCandidate {
  /**
   * For a lane write, the authority the replacement session binds its
   * execution to: the one its status, records and index lane all answer for
   * as it prepares. `null` where they agree on none, which abandons it, and
   * for every other write.
   */
  readonly laneAuthority: string | null;
}

function readAdoptedCommand(
  value: unknown,
): AdoptedCommand<EpicWriteCommandIntent> | null {
  if (typeof value !== "object" || value === null) return null;
  const commandId: unknown = Reflect.get(value, "commandId");
  const issuedAtMs: unknown = Reflect.get(value, "issuedAtMs");
  const attempts: unknown = Reflect.get(value, "attempts");
  const expectedEntityVersion: unknown = Reflect.get(
    value,
    "expectedEntityVersion",
  );
  if (
    typeof commandId !== "string" ||
    commandId.length === 0 ||
    typeof issuedAtMs !== "number" ||
    !Number.isFinite(issuedAtMs) ||
    typeof attempts !== "number" ||
    !Number.isSafeInteger(attempts) ||
    attempts < 0 ||
    (expectedEntityVersion !== null &&
      (typeof expectedEntityVersion !== "number" ||
        !Number.isFinite(expectedEntityVersion)))
  ) {
    return null;
  }
  const intent = readWriteCommandIntent(Reflect.get(value, "intent"));
  return intent === null
    ? null
    : { commandId, issuedAtMs, attempts, expectedEntityVersion, intent };
}

function precedeInPrefixOrder(
  predecessorIds: readonly string[],
  positions: ReadonlyMap<string, number>,
): boolean {
  let previous = -1;
  for (const id of predecessorIds) {
    const position = positions.get(id);
    if (position === undefined || position <= previous) return false;
    previous = position;
  }
  return true;
}

/**
 * Whether the row's proof fits its write: a lane proof only on a lane write
 * whose enqueue evidence is complete, and a projection proof only on a write
 * that carries none.
 */
function provesItsWrite(
  command: AdoptedCommand<EpicWriteCommandIntent>,
  baseline: EpicWriteAdoptionProof,
  laneAuthority: string | null,
  structuralPredecessors: ReadonlyMap<string, number>,
): boolean {
  const { intent } = command;
  if (baseline.kind === "lane") return carriedLaneAdmission(intent) !== null;
  if (
    laneAuthority !== null ||
    (isLaneWriteIntent(intent) && intent.lane !== undefined)
  ) {
    return false;
  }
  const witness = baseline.kind === "dependent" ? baseline.witness : baseline;
  return (
    witness.kind === intent.kind &&
    (baseline.kind !== "dependent" ||
      precedeInPrefixOrder(baseline.predecessorIds, structuralPredecessors))
  );
}

export function readEpicWriteAdoptionPrefix(
  value: unknown,
): EpicWriteAdoptionRow[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const prefix: EpicWriteAdoptionRow[] = [];
  const structuralPredecessors = new Map<string, number>();
  const rows: readonly unknown[] = value;
  for (const row of rows) {
    if (typeof row !== "object" || row === null) return null;
    const command = readAdoptedCommand(Reflect.get(row, "command"));
    const baseline = readEpicWriteAdoptionProof(Reflect.get(row, "baseline"));
    const laneAuthority: unknown = Reflect.get(row, "laneAuthority");
    if (
      command === null ||
      baseline === null ||
      (laneAuthority !== null &&
        (typeof laneAuthority !== "string" || laneAuthority.length === 0)) ||
      !provesItsWrite(command, baseline, laneAuthority, structuralPredecessors)
    ) {
      return null;
    }
    prefix.push({ command, baseline, laneAuthority });
    // A lane move is no projection write: no dependent proof names it.
    if (
      baseline.kind !== "lane" &&
      (command.intent.kind === "reparent-artifact" ||
        command.intent.kind === "delete-artifact")
    ) {
      structuralPredecessors.set(command.commandId, prefix.length - 1);
    }
  }
  return prefix;
}
