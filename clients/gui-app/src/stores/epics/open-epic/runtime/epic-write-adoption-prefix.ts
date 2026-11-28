import type { AdoptedCommand } from "@traycer-clients/shared/replica-runtime";
import {
  readWriteCommandIntent,
  type EpicWriteCommandIntent,
} from "./epic-write-command";
import {
  readEpicWriteAdoptionBaseline,
  type EpicWriteAdoptionBaseline,
} from "./epic-write-adoption-baseline";

export interface EpicWriteAdoptionCandidate {
  readonly command: AdoptedCommand<EpicWriteCommandIntent>;
  readonly baseline: EpicWriteAdoptionBaseline;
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

export function readEpicWriteAdoptionPrefix(
  value: unknown,
): EpicWriteAdoptionCandidate[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const prefix: EpicWriteAdoptionCandidate[] = [];
  const rows: readonly unknown[] = value;
  for (const row of rows) {
    if (typeof row !== "object" || row === null) return null;
    const command = readAdoptedCommand(Reflect.get(row, "command"));
    const baseline = readEpicWriteAdoptionBaseline(
      Reflect.get(row, "baseline"),
    );
    if (
      command === null ||
      baseline === null ||
      baseline.kind !== command.intent.kind
    ) {
      return null;
    }
    prefix.push({ command, baseline });
  }
  return prefix;
}
