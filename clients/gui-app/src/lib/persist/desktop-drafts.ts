import { loggableDesktopStateIpcError } from "@traycer-clients/shared/platform/desktop-state-fault";
import type {
  PreferenceEdit,
  PreferenceFieldEdit,
  PreferenceOperation,
} from "@traycer-clients/shared/preference-field-edits";
import { CURRENT_PERSIST_VERSION } from "@/lib/persist/persist-options";
import { appLogger } from "@/lib/logger";
import {
  desktopPreferencesBridged,
  preferenceStorage,
  type PreferenceSendResult,
} from "@/lib/persist/preference-storage";

/**
 * Whether this window's unsent drafts are kept by the desktop's main process,
 * in its routed draft records, rather than in Local Storage. Decided before
 * any store loads (`openDesktopPreferences`), and `false` on the web and the
 * phone, which keep Local Storage as they always have.
 */
export function draftsServedByMainProcess(): boolean {
  return desktopPreferencesBridged();
}

/**
 * Sends a named edit of a routed draft record: what a persist write's diff
 * never sends (a removal) or cannot decide (an edit conditional on the record
 * as stored). It is applied to this window's served copy now, and by the main
 * process to the record as it is when the edit reaches it.
 */
export function sendDraftEdit(
  key: string,
  edit: Pick<PreferenceEdit, "fields" | "operation">,
): void {
  sendDraftEditUnder(key, edit, preferenceStorage.editClearRevision());
}

/**
 * As {@link sendDraftEdit}, for an edit sent later than it was made: under
 * `clearRevision`, `preferenceStorage.editClearRevision()` when it was made,
 * so main refuses it once a clear has been accepted since.
 */
export function sendDraftEditUnder(
  key: string,
  edit: Pick<PreferenceEdit, "fields" | "operation">,
  clearRevision: number,
): void {
  preferenceStorage
    .sendEdit(key, { version: CURRENT_PERSIST_VERSION, ...edit }, clearRevision)
    .catch((error: unknown) => {
      // The edit stays this window's to resend (`sendEdit`); this is the log.
      appLogger.warn("[drafts] draft record edit not answered", {
        error: loggableDesktopStateIpcError(error),
      });
    });
}

/**
 * Sends a named operation on a routed draft record and answers what the main
 * process did with it.
 */
export function sendDraftOperation(
  key: string,
  operation: PreferenceOperation,
): Promise<PreferenceSendResult> {
  return preferenceStorage.sendEdit(
    key,
    { version: CURRENT_PERSIST_VERSION, fields: [], operation },
    preferenceStorage.editClearRevision(),
  );
}

/** Sends named field edits of a routed draft record (`sendDraftEdit`). */
export function sendDraftFieldEdits(
  key: string,
  fields: readonly PreferenceFieldEdit[],
): void {
  if (fields.length === 0) return;
  sendDraftEdit(key, { fields });
}

/** Resolves once this window knows the routed draft record (`servedDraftRecord`). */
export function whenDraftRecordServed(key: string): Promise<void> {
  return preferenceStorage.whenServed(key);
}

/**
 * Calls `hydrate` once the routed draft record becomes known, where this
 * window did not know it yet: a store that loaded while the open was pending
 * read no saved drafts, and reads them then, its own edits since included.
 */
export function hydrateWhenDraftRecordServed(
  key: string,
  hydrate: () => void,
): void {
  if (draftRecordKnown(key)) return;
  void preferenceStorage.whenServed(key).then(hydrate);
}

/** Whether this window knows the routed draft record yet. */
export function draftRecordKnown(key: string): boolean {
  try {
    preferenceStorage.servedItem(key);
    return true;
  } catch {
    return false;
  }
}

/**
 * The routed draft record as this window is served it, its own pending edits
 * applied, parsed; `null` where there is none. Throws while the window does
 * not know the record yet, so a reader of what it holds never takes unknown
 * for empty.
 */
export function servedDraftRecord(key: string): unknown {
  const raw = preferenceStorage.servedItem(key);
  if (raw === null) return null;
  const parsed: unknown = JSON.parse(raw);
  return parsed;
}
