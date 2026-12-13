import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import { pendingLandingDisplayMatches } from "@/lib/composer/composer-display-plain-text";
import { parsePendingLandingSourceRef, type PendingLandingSourceRef } from "@/lib/sandboxes/pending-landing-source-ref";

export interface PendingLandingIssueRecord {
  readonly raw: Readonly<Record<string, unknown>>;
  readonly landingSource: PendingLandingSourceRef;
}

const fields = new Set([
  "id", "userId", "epicId", "request", "content", "text", "settings", "createdAt",
  "epicConfirmed", "delivery", "dispatch", "landingSource", "sandboxSetupFixFile",
  "sandboxSetupOrigin", "sandboxSetupStage", "intro",
]);

/** Only an unissued guarded landing handoff may retire its source. */
export function pendingLandingIssueRecord(
  text: string, id: string, accountId: string, clearRevision: number,
): PendingLandingIssueRecord | null {
  return parseInitialLandingRecord(text, id, accountId, clearRevision, false);
}

/** A confirmed, still-unclaimed handoff; this is not dispatch authority. */
export function pendingLandingConfirmedUnclaimedRecord(
  text: string, id: string, accountId: string, clearRevision: number,
): PendingLandingIssueRecord | null {
  return parseInitialLandingRecord(text, id, accountId, clearRevision, true);
}

function parseInitialLandingRecord(
  text: string, id: string, accountId: string, clearRevision: number, confirmed: boolean,
): PendingLandingIssueRecord | null {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!isFieldRecord(raw) || Object.keys(raw).some((key) => !fields.has(key)) ||
      raw.id !== id || raw.userId !== accountId || id.trim().length === 0 ||
      accountId.trim().length === 0 || typeof raw.epicId !== "string" || raw.epicId.trim().length === 0 ||
      typeof raw.text !== "string" || typeof raw.createdAt !== "number" || !Number.isFinite(raw.createdAt) ||
      raw.epicConfirmed !== confirmed || raw.delivery !== null || raw.dispatch !== null ||
      !isFieldRecord(raw.request) || Object.keys(raw.request).length !== 3 ||
      raw.request.kind !== "chat" || raw.request.parentId !== null || raw.request.placement !== null ||
      !Object.hasOwn(raw, "content") || !Object.hasOwn(raw, "settings") ||
      !Object.hasOwn(raw, "landingSource") ||
      !pendingLandingDisplayMatches(raw.content, raw.text, Object.hasOwn(raw, "intro"))) return null;
  const landingSource = parsePendingLandingSourceRef(raw.landingSource);
  if (landingSource === null || landingSource.clearRevision !== clearRevision) return null;
  return { raw, landingSource };
}
