import {
  isFieldRecord,
  type PreferenceFieldRecord,
  type PreferenceFieldValue,
} from "@traycer-clients/shared/preference-field-edits";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import {
  pendingLandingRecordAccountValid,
  pendingLandingRecordHostsValid,
} from "@/lib/sandboxes/pending-landing-issue-record";
import { pendingLandingDisplayMatches } from "@/lib/composer/composer-display-plain-text";
import {
  parsePendingLandingSourceRef,
  type PendingLandingSourceRef,
} from "@/lib/sandboxes/pending-landing-source-ref";
import { parseStagedTarget } from "@/lib/sandboxes/returned-sandbox-target";
import type { StagedSandboxTarget } from "@/stores/composer/staged-sandbox-store";

export interface PendingLandingReturnRecord {
  readonly id: string;
  readonly accountId: string;
  readonly epicId: string;
  readonly content: unknown;
  /** `null`: the draft keeps no sandbox (a confirmed marked send's own choice). */
  readonly target: StagedSandboxTarget | null;
  readonly clientRequestId: string | null;
  readonly createTaskId?: string | null;
  readonly landingSource?: PendingLandingSourceRef;
  readonly raw: Readonly<Record<string, unknown>>;
}

const fields = new Set([
  "id",
  "userId",
  "epicId",
  "request",
  "content",
  "text",
  "settings",
  "accountFollowsDefault",
  "createdAt",
  "epicConfirmed",
  "delivery",
  "dispatch",
  "returnRequested",
  "createdSandbox",
  "observationRequestedAt",
  "sandboxSetupFixFile",
  "sandboxSetupOrigin",
  "sandboxSetupStage",
  "intro",
  "landingSource",
  "taskHostId",
  "sourceMirrorHostId",
  "retryHandledId",
  "stopRequested",
  "stopRequestedAt",
  "stopStage",
]);

function exactKeys(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): boolean {
  return (
    Object.keys(record).length === keys.length &&
    keys.every((key) => Object.hasOwn(record, key))
  );
}

/**
 * Only a recorded landing return can use this recovery route: an unconfirmed
 * one, or a confirmed marked one whose claim main ended or never made.
 */
export function pendingLandingReturnRecord(
  text: string,
  id: string,
  accountId: string,
): PendingLandingReturnRecord | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    !isFieldRecord(raw) ||
    !ownedReturnRecord(raw, id, accountId) ||
    !nonBlank(raw.epicId) ||
    typeof raw.text !== "string" ||
    !undeliveredChatRecord(raw) ||
    !isFieldRecord(raw.returnRequested) ||
    !savesInDrafts(raw.returnRequested) ||
    !markedReturnFieldsAdmitted(raw, raw.returnRequested.destination)
  )
    return null;
  const destination = raw.returnRequested.destination;
  const landingSource = optionalLandingSource(raw);
  if (
    landingSource === null ||
    !pendingLandingDisplayMatches(
      raw.content,
      raw.text,
      Object.hasOwn(raw, "intro"),
    )
  )
    return null;
  if (!createdSandboxAdmitted(raw) || !observationAdmitted(raw)) return null;
  const returned = returnDestination(destination);
  if (returned === null) return null;
  return {
    id,
    accountId,
    epicId: raw.epicId,
    content: raw.content,
    ...returned,
    ...(landingSource === undefined ? {} : { landingSource }),
    raw,
  };
}

function nonBlank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** Only known fields, and this account's send under this id. */
function ownedReturnRecord(
  raw: PreferenceFieldRecord,
  id: string,
  accountId: string,
): boolean {
  return (
    nonBlank(id) &&
    nonBlank(accountId) &&
    !Object.keys(raw).some((key) => !fields.has(key)) &&
    raw.id === id &&
    raw.userId === accountId &&
    pendingLandingRecordHostsValid(raw) &&
    pendingLandingRecordAccountValid(raw)
  );
}

/** A first chat send, neither delivered nor dispatched, that still holds its content. */
function undeliveredChatRecord(raw: PreferenceFieldRecord): boolean {
  return (
    typeof raw.createdAt === "number" &&
    Number.isFinite(raw.createdAt) &&
    raw.delivery === null &&
    raw.dispatch === null &&
    isFieldRecord(raw.request) &&
    exactKeys(raw.request, ["kind", "parentId", "placement"]) &&
    raw.request.kind === "chat" &&
    raw.request.parentId === null &&
    raw.request.placement === null &&
    Object.hasOwn(raw, "content") &&
    Object.hasOwn(raw, "settings")
  );
}

function savesInDrafts(returnRequested: PreferenceFieldRecord): boolean {
  return (
    exactKeys(returnRequested, ["saveInDrafts", "destination"]) &&
    returnRequested.saveInDrafts === true
  );
}

/** `null`: a landing source is present and malformed; `undefined`: there is none. */
function optionalLandingSource(
  raw: PreferenceFieldRecord,
): PendingLandingSourceRef | null | undefined {
  return Object.hasOwn(raw, "landingSource")
    ? parsePendingLandingSourceRef(raw.landingSource)
    : undefined;
}

function createdSandboxAdmitted(raw: PreferenceFieldRecord): boolean {
  if (!Object.hasOwn(raw, "createdSandbox")) return true;
  const created = raw.createdSandbox;
  return (
    isFieldRecord(created) &&
    exactKeys(created, ["sandboxId", "rowSeen"]) &&
    nonBlank(created.sandboxId) &&
    typeof created.rowSeen === "boolean"
  );
}

function observationAdmitted(raw: PreferenceFieldRecord): boolean {
  return (
    !Object.hasOwn(raw, "observationRequestedAt") ||
    (typeof raw.observationRequestedAt === "number" &&
      Number.isFinite(raw.observationRequestedAt))
  );
}

/**
 * The sandbox a returned draft keeps, exactly as the GUI reader would read it
 * back; no destination keeps none.
 */
function returnDestination(destination: PreferenceFieldValue): {
  readonly target: StagedSandboxTarget | null;
  readonly clientRequestId: string | null;
  readonly createTaskId?: string | null;
} | null {
  if (destination === null) return { target: null, clientRequestId: null };
  if (!isFieldRecord(destination)) return null;
  const clientRequestId = destination.clientRequestId;
  if (
    clientRequestId !== null &&
    (typeof clientRequestId !== "string" || clientRequestId.trim().length === 0)
  )
    return null;
  const target = parseStagedTarget(destination.target);
  if (
    target === null ||
    !jsonValuesEqual(target, destination.target) ||
    !pendingLandingTargetValid(target) ||
    (target.kind === "existing" && clientRequestId !== null)
  )
    return null;
  if (!Object.hasOwn(destination, "createTaskId"))
    return { target, clientRequestId };
  const { createTaskId } = destination;
  if (
    clientRequestId === null ||
    (createTaskId !== null && !nonBlank(createTaskId))
  )
    return null;
  return { target, clientRequestId, createTaskId };
}

/**
 * A confirmed record goes back only if marked. Only a marked record may go
 * back with no sandbox (another host); only a confirmed one after a Stop, or
 * after main handled its Retry.
 */
function markedReturnFieldsAdmitted(
  raw: PreferenceFieldRecord,
  destination: PreferenceFieldValue,
): boolean {
  const marked = Object.hasOwn(raw, "landingSource");
  if (raw.epicConfirmed !== false && !(raw.epicConfirmed === true && marked))
    return false;
  // Past the check above, a confirmed record is a marked one.
  const confirmedMarked = raw.epicConfirmed;
  if (destination === null) {
    if (!marked) return false;
  } else if (
    !isFieldRecord(destination) ||
    !exactKeys(
      destination,
      Object.hasOwn(destination, "createTaskId")
        ? ["target", "clientRequestId", "createTaskId"]
        : ["target", "clientRequestId"],
    )
  ) {
    return false;
  }
  if (!stopFieldsAdmitted(raw, confirmedMarked)) return false;
  return (
    !Object.hasOwn(raw, "retryHandledId") ||
    (confirmedMarked &&
      typeof raw.retryHandledId === "string" &&
      raw.retryHandledId.trim().length > 0)
  );
}

/** A Stop's intent: all three fields, on a confirmed marked record only. */
function stopFieldsAdmitted(
  raw: PreferenceFieldRecord,
  confirmedMarked: boolean,
): boolean {
  const stopped =
    Object.hasOwn(raw, "stopRequested") ||
    Object.hasOwn(raw, "stopRequestedAt") ||
    Object.hasOwn(raw, "stopStage");
  return (
    !stopped ||
    (confirmedMarked &&
      raw.stopRequested === true &&
      typeof raw.stopRequestedAt === "number" &&
      Number.isFinite(raw.stopRequestedAt) &&
      isFieldRecord(raw.stopStage))
  );
}

/** Reject identities and numeric values that the permissive GUI reader can normalize. */
export function pendingLandingTargetValid(
  target: StagedSandboxTarget,
): boolean {
  if (
    target.configuration.kind === "team" &&
    target.configuration.teamId.trim().length === 0
  )
    return false;
  if (target.kind === "existing")
    return (
      target.hostId.trim().length > 0 && target.sandboxId.trim().length > 0
    );
  const shape = target.shape;
  return (
    Number.isFinite(shape.cpus) &&
    Number.isFinite(shape.memoryMb) &&
    Number.isFinite(shape.idleMinutes) &&
    (shape.diskMb === null || Number.isFinite(shape.diskMb)) &&
    (shape.destroyAfterRestingMinutes === null ||
      Number.isFinite(shape.destroyAfterRestingMinutes)) &&
    shape.region.trim().length > 0
  );
}
