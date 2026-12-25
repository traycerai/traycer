import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";

/** Evidence identifying the source, never authority to remove or issue. */
export interface PendingLandingSourceRef {
  readonly draftId: string;
  readonly windowId: string;
  readonly ownershipEpoch: string | null;
  readonly clearRevision: number;
}

let sourceHeld: (draftId: string) => boolean = () => false;

/** The pending sends say which drafts they took; a window without them holds none. */
export function registerLandingSourceHolder(
  held: (draftId: string) => boolean,
): void {
  sourceHeld = held;
}

/**
 * Whether a send that took the Start page draft `draftId` as its message is
 * still on record. Delivery does not end the record, and main has retired the
 * draft by then.
 */
export function landingDraftHeldBySend(draftId: string): boolean {
  return sourceHeld(draftId);
}

const SOURCE_KEYS = [
  "draftId",
  "windowId",
  "ownershipEpoch",
  "clearRevision",
] as const;

export function parsePendingLandingSourceRef(
  value: unknown,
): PendingLandingSourceRef | null {
  if (
    !isFieldRecord(value) ||
    Object.keys(value).length !== 4 ||
    !SOURCE_KEYS.every((key) => Object.hasOwn(value, key))
  )
    return null;
  const { draftId, windowId, ownershipEpoch, clearRevision } = value;
  if (
    !isBoundedId(draftId) ||
    !isBoundedId(windowId) ||
    (ownershipEpoch !== null && !isBoundedId(ownershipEpoch)) ||
    typeof clearRevision !== "number" ||
    !Number.isSafeInteger(clearRevision) ||
    clearRevision < 0
  )
    return null;
  return { draftId, windowId, ownershipEpoch, clearRevision };
}

function isBoundedId(value: unknown): value is string {
  return (
    typeof value === "string" && value.trim().length > 0 && value.length <= 1024
  );
}
