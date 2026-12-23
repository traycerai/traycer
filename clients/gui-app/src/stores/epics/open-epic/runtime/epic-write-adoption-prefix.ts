import type { AdoptedCommand } from "@traycer-clients/shared/replica-runtime";
import {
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

export function readEpicWriteAdoptionPrefix(
  value: unknown,
): EpicWriteAdoptionCandidate[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const prefix: EpicWriteAdoptionCandidate[] = [];
  const structuralPredecessors = new Map<string, number>();
  const rows: readonly unknown[] = value;
  for (const row of rows) {
    if (typeof row !== "object" || row === null) return null;
    const command = readAdoptedCommand(Reflect.get(row, "command"));
    const baseline = readEpicWriteAdoptionProof(Reflect.get(row, "baseline"));
    const witness =
      baseline?.kind === "dependent" ? baseline.witness : baseline;
    if (
      command === null ||
      baseline === null ||
      witness?.kind !== command.intent.kind ||
      (baseline.kind === "dependent" &&
        !precedeInPrefixOrder(baseline.predecessorIds, structuralPredecessors))
    ) {
      return null;
    }
    prefix.push({ command, baseline });
    if (
      command.intent.kind === "reparent-artifact" ||
      command.intent.kind === "delete-artifact"
    ) {
      structuralPredecessors.set(command.commandId, prefix.length - 1);
    }
  }
  return prefix;
}
