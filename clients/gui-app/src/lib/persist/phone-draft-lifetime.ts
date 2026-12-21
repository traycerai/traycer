import {
  parseStampedDraftKey,
  stampDraftKey,
} from "@traycer-clients/shared/draft-entry-operations";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import {
  composerCanvasAnnotationsKey,
  persistKey,
  retiredComposerCanvasAnnotationsKey,
} from "./keys";

export const phoneDraftLifetimeKey = persistKey("phone-draft-lifetime");
export function phoneDraftLifetime(local: Storage): string {
  const key = local.getItem(phoneDraftLifetimeKey);
  if (key?.startsWith("clearing:"))
    throw new Error("Draft storage clear is incomplete");
  return key ?? "initial";
}

/** Clear in another tab cannot sweep this session. Only the initial
 * lifetime may read or claim unversioned sidecars, including migrations.
 * A failed lookup must reach the image budget as an unreadable root. */
export function phoneCanvasAnnotationKeys(local: Storage) {
  const lifetime = phoneDraftLifetime(local);
  const session = lifetime === "initial" ? "session" : `session:${lifetime}`;
  return {
    key: composerCanvasAnnotationsKey(session),
    retiredKey: retiredComposerCanvasAnnotationsKey(session),
  };
}

// Encoded chat addresses contain no slash. The empty ID is reserved for
// annotation-only rows, which must never attach to an identified sibling.
export function boundCanvasKey(key: string, draftId: string): string {
  return `/${encodeURIComponent(draftId)}/${key}`;
}

function copiedUnassignedCards(previous: unknown, bound: unknown): boolean {
  if (
    !isFieldRecord(previous) ||
    !Array.isArray(previous.unassigned) ||
    !Array.isArray(bound)
  )
    return false;
  const ids = new Set(
    bound.filter(isFieldRecord).map((card) => card.annotationId),
  );
  return previous.unassigned.every(
    (card: unknown) =>
      isFieldRecord(card) &&
      typeof card.annotationId === "string" &&
      ids.has(card.annotationId),
  );
}

/** The journal calls this after installing the first identity, including
 * when replay finishes an interrupted grant. Keep the window copy until
 * both the new row and its bound cards are present. */
export function releaseUnassignedCanvas(
  local: Storage,
  key: string,
  draftId: string,
): void {
  const stamp = parseStampedDraftKey(key);
  if (!stamp) return;
  try {
    const session = window.sessionStorage;
    const slot = phoneCanvasAnnotationKeys(local).key;
    const raw = session.getItem(slot);
    if (raw === null) return;
    const record: unknown = JSON.parse(raw);
    if (!isFieldRecord(record) || !Object.hasOwn(record, key)) return;
    const bound = stampDraftKey(
      stamp.owner,
      boundCanvasKey(stamp.key, draftId),
    );
    if (!copiedUnassignedCards(record[key], record[bound])) return;
    const { [key]: _previous, ...rest } = record;
    session.setItem(slot, JSON.stringify(rest));
  } catch {
    // A window-only quota error must not block the shared journal.
  }
}
