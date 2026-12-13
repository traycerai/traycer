import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";

/** Evidence identifying the source, never authority to remove or issue. */
export interface PendingLandingSourceRef {
  readonly draftId: string;
  readonly windowId: string;
  readonly ownershipEpoch: string | null;
  readonly clearRevision: number;
}

export function parsePendingLandingSourceRef(value: unknown): PendingLandingSourceRef | null {
  if (!isFieldRecord(value) || Object.keys(value).length !== 4 ||
      !Object.hasOwn(value, "draftId") || !Object.hasOwn(value, "windowId") ||
      !Object.hasOwn(value, "ownershipEpoch") || !Object.hasOwn(value, "clearRevision") ||
      typeof value.draftId !== "string" || value.draftId.trim().length === 0 || value.draftId.length > 1024 ||
      typeof value.windowId !== "string" || value.windowId.trim().length === 0 || value.windowId.length > 1024 ||
      (value.ownershipEpoch !== null && (typeof value.ownershipEpoch !== "string" ||
        value.ownershipEpoch.trim().length === 0 || value.ownershipEpoch.length > 1024)) ||
      typeof value.clearRevision !== "number" || !Number.isSafeInteger(value.clearRevision) || value.clearRevision < 0)
    return null;
  return { draftId: value.draftId, windowId: value.windowId,
    ownershipEpoch: value.ownershipEpoch, clearRevision: value.clearRevision };
}
