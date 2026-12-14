import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import {
  parseBrowserAnnotationRecords,
  type BrowserAnnotationRecord,
} from "@/lib/browser-view/annotation/browser-annotation-record";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { pendingLandingDisplayMatches } from "@/lib/composer/composer-display-plain-text";
import {
  parsePendingLandingSourceRef,
  type PendingLandingSourceRef,
} from "@/lib/sandboxes/pending-landing-source-ref";

export interface PendingLandingIssueRecord {
  readonly raw: Readonly<Record<string, unknown>>;
  readonly landingSource: PendingLandingSourceRef;
}

const fields = new Set([
  "id",
  "userId",
  "epicId",
  "request",
  "content",
  "text",
  "settings",
  "createdAt",
  "epicConfirmed",
  "delivery",
  "dispatch",
  "landingSource",
  "taskHostId",
  "sourceMirrorHostId",
  "sandboxSetupFixFile",
  "sandboxSetupOrigin",
  "sandboxSetupStage",
  "intro",
]);

/**
 * The hosts a landing record names: the task's host, and the host holding a
 * copy of its source draft (`null` for none). Each is absent on older records.
 */
export function pendingLandingRecordHostsValid(
  raw: Readonly<Record<string, unknown>>,
): boolean {
  const named = (value: unknown): boolean =>
    typeof value === "string" && value.trim().length > 0;
  return (
    (!Object.hasOwn(raw, "taskHostId") || named(raw.taskHostId)) &&
    (!Object.hasOwn(raw, "sourceMirrorHostId") ||
      raw.sourceMirrorHostId === null ||
      named(raw.sourceMirrorHostId))
  );
}

/** Only an unissued guarded landing handoff may retire its source. */
export function pendingLandingIssueRecord(
  text: string,
  id: string,
  accountId: string,
  clearRevision: number,
): PendingLandingIssueRecord | null {
  return parseInitialLandingRecord(text, {
    id,
    accountId,
    clearRevision,
    confirmed: false,
  });
}

/** A confirmed, still-unclaimed handoff; this is not dispatch authority. */
export function pendingLandingConfirmedUnclaimedRecord(
  text: string,
  id: string,
  accountId: string,
  clearRevision: number,
): PendingLandingIssueRecord | null {
  return parseInitialLandingRecord(text, {
    id,
    accountId,
    clearRevision,
    confirmed: true,
  });
}

interface InitialLandingExpectation {
  readonly id: string;
  readonly accountId: string;
  readonly clearRevision: number;
  readonly confirmed: boolean;
}

function parseInitialLandingRecord(
  text: string,
  expected: InitialLandingExpectation,
): PendingLandingIssueRecord | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    !isFieldRecord(raw) ||
    !ownedInitialRecord(raw, expected.id, expected.accountId) ||
    !unsentInitialRecord(raw, expected.confirmed) ||
    !pendingLandingMessageMatches(raw)
  )
    return null;
  const landingSource = parsePendingLandingSourceRef(raw.landingSource);
  if (
    landingSource === null ||
    landingSource.clearRevision !== expected.clearRevision
  )
    return null;
  return { raw, landingSource };
}

/** Only known fields, and this account's send under this id. */
function ownedInitialRecord(
  raw: Readonly<Record<string, unknown>>,
  id: string,
  accountId: string,
): boolean {
  return (
    !Object.keys(raw).some((key) => !fields.has(key)) &&
    raw.id === id &&
    raw.userId === accountId &&
    id.trim().length > 0 &&
    accountId.trim().length > 0 &&
    typeof raw.epicId === "string" &&
    raw.epicId.trim().length > 0 &&
    pendingLandingRecordHostsValid(raw)
  );
}

/** A first chat send that has neither been delivered nor dispatched. */
function unsentInitialRecord(
  raw: Readonly<Record<string, unknown>>,
  confirmed: boolean,
): boolean {
  return (
    typeof raw.createdAt === "number" &&
    Number.isFinite(raw.createdAt) &&
    raw.epicConfirmed === confirmed &&
    raw.delivery === null &&
    raw.dispatch === null &&
    Object.hasOwn(raw, "content") &&
    Object.hasOwn(raw, "settings") &&
    Object.hasOwn(raw, "landingSource")
  );
}

/**
 * An ordinary first chat has no sidecar. An empty list still belongs to the
 * whole draft. Reject any record the renderer would drop or rewrite.
 */
export function pendingLandingChatCards(
  request: unknown,
): readonly BrowserAnnotationRecord[] | undefined | null {
  if (
    !isFieldRecord(request) ||
    !Object.hasOwn(request, "kind") ||
    !Object.hasOwn(request, "parentId") ||
    !Object.hasOwn(request, "placement") ||
    request.kind !== "chat" ||
    request.parentId !== null ||
    request.placement !== null
  )
    return null;
  const count = Object.keys(request).length;
  if (!Object.hasOwn(request, "browserAnnotations"))
    return count === 3 ? undefined : null;
  const records = request.browserAnnotations;
  if (count !== 4 || !Array.isArray(records)) return null;
  const cards = parseBrowserAnnotationRecords(records);
  if (!jsonValuesEqual(cards, records)) return null;
  const complete = cards.every(({ imageHash, imageFileName }) =>
    imageHash === null
      ? imageFileName === null
      : imageFileName !== null && /^[a-f0-9]{64}$/.test(imageHash),
  );
  return complete ? cards : null;
}

/** Only a window-owned source can return a whole draft through main. */
export function pendingLandingMessageMatches(
  raw: Readonly<Record<string, unknown>>,
): boolean {
  const cards = pendingLandingChatCards(raw.request);
  if (cards === null || typeof raw.text !== "string") return false;
  const intro = Object.hasOwn(raw, "intro");
  if (
    cards !== undefined &&
    (intro ||
      !Object.hasOwn(raw, "landingSource") ||
      (raw.sourceMirrorHostId !== undefined && raw.sourceMirrorHostId !== null))
  )
    return false;
  return pendingLandingDisplayMatches(
    raw.content,
    raw.text,
    intro || cards !== undefined,
  );
}
