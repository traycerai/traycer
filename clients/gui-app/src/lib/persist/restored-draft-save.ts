import {
  draftTakeRecordKey,
  type DraftTakeSource,
} from "@traycer-clients/shared/draft-take-operations";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import {
  parseMirroredDraftRow,
  serializeUnstampedMirroredDraft,
} from "@traycer-clients/shared/landing-send-operations";
import { CURRENT_PERSIST_VERSION } from "@/lib/persist/persist-options";
import { saveDurableDeviceEdit } from "@/lib/persist/preference-storage";

/**
 * Saves a draft that is about to be the only copy of a message, and answers
 * whether that draft is on disk.
 */
export async function saveRestoredDraft(
  source: DraftTakeSource,
): Promise<boolean> {
  const field =
    source.address.kind === "new-chat" ? "draftPatchesByEpicId" : "drafts";
  const saved = await saveDurableDeviceEdit(
    draftTakeRecordKey(source.address),
    {
      version: CURRENT_PERSIST_VERSION,
      fields: [
        {
          kind: "set",
          path: [field, source.address.key],
          value: source.row,
        },
      ],
    },
    source.clearRevision,
  );
  const value = saved?.value;
  const state = isFieldRecord(value) ? value.state : null;
  const drafts = isFieldRecord(state) ? state[field] : null;
  return (
    isFieldRecord(drafts) &&
    restoredDraftWasSaved(source, drafts[source.address.key])
  );
}

function restoredDraftWasSaved(
  source: DraftTakeSource,
  stored: unknown,
): boolean {
  if (source.address.kind === "new-chat") {
    // Main can move an authored edit onto the restored slot's new draft ID.
    const row = parseMirroredDraftRow(stored);
    return (
      source.observedEditId !== null &&
      row?.draftId === source.draftId &&
      row.draftEditId === source.observedEditId
    );
  }
  const expected = serializeUnstampedMirroredDraft(source.row);
  return (
    expected !== null && serializeUnstampedMirroredDraft(stored) === expected
  );
}
