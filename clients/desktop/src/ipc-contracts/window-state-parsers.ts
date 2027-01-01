import { landingReturnSchema } from "@traycer-clients/shared/landing-send-operations";
import { MAX_EARLIER_KEPT_EDITS } from "./window-types";
import { parseLandingMirrorSaves } from "@traycer-clients/shared/landing-draft-projection";
/**
 * Pure parsers for the per-window state shapes in `window-types.ts`. They
 * live with the contracts (no electron imports) so the IPC boundary
 * (`electron-main/ipc/ipc-parsers.ts`) and the disk persistence layer
 * (`electron-main/windows/desktop-state-store.ts`) validate snapshots with
 * the same code instead of drifting copies.
 */
import type { JsonValue, PerWindowLandingDraft } from "./window-types";

const MAX_JSON_VALUE_DEPTH = 64;

/**
 * Separates the two reasons a value can fail to parse, because they call for
 * opposite handling inside an object.
 *
 * `undefined` tells the object parser to omit the property. This includes
 * functions, undefined values and non-finite numbers.
 *
 * `DEPTH_EXCEEDED` means the value was well-formed but too deep to walk. That
 * one must fail the WHOLE value: dropping the property instead would let a
 * silently truncated `tabStripLayout` be acknowledged and persisted as if it
 * were the layout the renderer sent. Callers store `null` on a parse failure,
 * which is recoverable; a partial layout is not.
 */
const DEPTH_EXCEEDED = Symbol("json-depth-exceeded");

type ParsedJsonValue = JsonValue | undefined | typeof DEPTH_EXCEEDED;

export function parseJsonValue(value: unknown): JsonValue | undefined {
  const parsed = parseJsonValueAtDepth(value, 0);
  return parsed === DEPTH_EXCEEDED ? undefined : parsed;
}

function parseJsonValueAtDepth(value: unknown, depth: number): ParsedJsonValue {
  if (depth > MAX_JSON_VALUE_DEPTH) return DEPTH_EXCEEDED;
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (Array.isArray(value)) {
    const parsed = value.map((entry) =>
      parseJsonValueAtDepth(entry, depth + 1),
    );
    if (parsed.some((entry) => entry === DEPTH_EXCEEDED)) {
      return DEPTH_EXCEEDED;
    }
    // An array cannot drop a bad entry the way an object drops a key without
    // shifting every later index, so one unrepresentable entry fails it whole.
    if (parsed.some((entry) => entry === undefined)) {
      return undefined;
    }
    return parsed.filter(
      (entry): entry is JsonValue =>
        entry !== undefined && entry !== DEPTH_EXCEEDED,
    );
  }
  if (typeof value === "object") {
    const out: Record<string, JsonValue> = {};
    for (const [key, entry] of Object.entries(
      value as Record<string, unknown>,
    )) {
      const parsed = parseJsonValueAtDepth(entry, depth + 1);
      if (parsed === DEPTH_EXCEEDED) return DEPTH_EXCEEDED;
      if (parsed !== undefined) {
        assignJsonProperty(out, key, parsed);
      }
    }
    return out;
  }
  return undefined;
}

export function parseJsonRecord(
  value: unknown,
): Readonly<Record<string, JsonValue>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, JsonValue> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const parsed = parseJsonValue(entry);
    if (parsed !== undefined) {
      assignJsonProperty(out, key, parsed);
    }
  }
  return out;
}

/**
 * `__proto__` is an own data property when the sender kept one. Assignment
 * would set the prototype instead, and `JSON.stringify` would then drop it.
 */
function assignJsonProperty(
  out: Record<string, JsonValue>,
  key: string,
  value: JsonValue,
): void {
  Object.defineProperty(out, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export function parseLandingDraft(
  value: unknown,
): PerWindowLandingDraft | null {
  if (value === null) {
    return null;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const obj = value as Record<string, unknown>;
  const source = parseJsonRecord(obj.keptSource);
  const earlier = Array.isArray(source?.earlier)
    ? source.earlier
        .slice(-MAX_EARLIER_KEPT_EDITS)
        .filter(
          (value): value is string =>
            typeof value === "string" && /^[a-f0-9]{64}$/.test(value),
        )
    : [];
  if (typeof obj.id !== "string") {
    return null;
  }
  // Legacy prompt-only drafts lack `content` and are rejected.
  const content = parseJsonValue(obj.content);
  // A device-only draft keeps its text in `deviceOnly`, its `content` null.
  const deviceOnly = parseJsonValue(obj.deviceOnly) ?? null;
  const deviceOnlyRow =
    content === null &&
    deviceOnly !== null &&
    typeof deviceOnly === "object" &&
    !Array.isArray(deviceOnly);
  if (
    !deviceOnlyRow &&
    (content === undefined ||
      content === null ||
      typeof content !== "object" ||
      Array.isArray(content))
  ) {
    return null;
  }
  const returnedSandbox = parseJsonValue(obj.returnedSandbox) ?? null;
  const keptWorkspace = parseJsonValue(obj.keptWorkspace) ?? null;
  const sandboxSetupFixFile = parseJsonValue(obj.sandboxSetupFixFile);
  const sandboxSetupOrigin = parseJsonValue(obj.sandboxSetupOrigin);
  const sandboxSetupStage = parseJsonValue(obj.sandboxSetupStage);
  return {
    id: obj.id,
    content: content ?? null,
    selection: parseJsonValue(obj.selection) ?? null,
    lastTouchedAt:
      typeof obj.lastTouchedAt === "number" &&
      Number.isFinite(obj.lastTouchedAt)
        ? obj.lastTouchedAt
        : 0,
    settings: parseJsonValue(obj.settings) ?? null,
    workspace: parseJsonValue(obj.workspace) ?? null,
    closed: typeof obj.closed === "boolean" ? obj.closed : null,
    ...(returnedSandbox === null ? {} : { returnedSandbox }),
    ...(typeof obj.workspaceSeedPending === "boolean"
      ? { workspaceSeedPending: obj.workspaceSeedPending }
      : {}),
    ...(typeof obj.ownershipEpoch === "string" && obj.ownershipEpoch.length > 0
      ? { ownershipEpoch: obj.ownershipEpoch }
      : {}),
    ...(typeof obj.runSettingsKey === "string" && obj.runSettingsKey.length > 0
      ? { runSettingsKey: obj.runSettingsKey }
      : {}),
    ...(obj.accountFollowsDefault === true
      ? { accountFollowsDefault: true }
      : {}),
    ...(typeof obj.namedHostId === "string" && obj.namedHostId.length > 0
      ? { namedHostId: obj.namedHostId }
      : {}),
    ...(typeof obj.heldComputerId === "string" && obj.heldComputerId.length > 0
      ? { heldComputerId: obj.heldComputerId }
      : {}),
    ...(obj.computerChoice === "folder" || obj.computerChoice === "model"
      ? { computerChoice: obj.computerChoice }
      : {}),
    ...(typeof obj.ruleHostId === "string" && obj.ruleHostId.length > 0
      ? { ruleHostId: obj.ruleHostId }
      : {}),
    ...(keptWorkspace === null ? {} : { keptWorkspace }),
    ...(typeof obj.mirrorHostId === "string" && obj.mirrorHostId.length > 0
      ? { mirrorHostId: obj.mirrorHostId }
      : {}),
    ...parseLandingMirrorSaves(obj),
    ...(typeof obj.authoredDigest === "string" &&
    /^[a-f0-9]{64}$/.test(obj.authoredDigest)
      ? { authoredDigest: obj.authoredDigest }
      : {}),
    ...(source &&
    typeof source.draftId === "string" &&
    typeof source.digest === "string" &&
    /^[a-f0-9]{64}$/.test(source.digest)
      ? {
          keptSource: {
            draftId: source.draftId,
            digest: source.digest,
            ...(earlier.length ? { earlier } : {}),
          },
        }
      : {}),
    ...(obj.keepSubmittedContent === true
      ? { keepSubmittedContent: true }
      : {}),
    ...(obj.closedOnThisDevice === true ? { closedOnThisDevice: true } : {}),
    ...(obj.localContentEdit === true ? { localContentEdit: true } : {}),
    ...(typeof obj.localContentEditId === "string" &&
    obj.localContentEditId.length > 0
      ? { localContentEditId: obj.localContentEditId }
      : {}),
    ...(typeof obj.sendDuringEdit === "number" &&
    Number.isSafeInteger(obj.sendDuringEdit)
      ? { sendDuringEdit: obj.sendDuringEdit }
      : {}),
    ...(obj.retainedEdit === true ? { retainedEdit: true } : {}),
    ...(sandboxSetupFixFile === undefined ? {} : { sandboxSetupFixFile }),
    ...(deviceOnlyRow ? { deviceOnly } : {}),
    ...(sandboxSetupOrigin === undefined ? {} : { sandboxSetupOrigin }),
    ...(sandboxSetupStage === undefined ? {} : { sandboxSetupStage }),
  };
}

export function parseLandingDrafts(value: unknown) {
  return readLandingDrafts(value, "renderer");
}
export function parseSavedLandingDrafts(value: unknown) {
  return readLandingDrafts(value, "disk");
}
function readLandingDrafts(
  value: unknown,
  source: "disk" | "renderer",
): readonly PerWindowLandingDraft[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((entry) => {
    const parsed = parseLandingDraft(entry);
    // The same parser also accepts renderer updates. Only main can mint proof.
    if (
      parsed &&
      source === "disk" &&
      entry &&
      typeof entry === "object" &&
      "returnedMirror" in entry
    ) {
      const marker = landingReturnSchema.safeParse(entry.returnedMirror);
      if (marker.success) return [{ ...parsed, returnedMirror: marker.data }];
    }
    return parsed === null ? [] : [parsed];
  });
}
