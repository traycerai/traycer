import { claimLegacyComposerRow } from "@traycer-clients/shared/draft-entry-operations";
import { isAccountPreferenceOperation } from "@traycer-clients/shared/account-preference-operations";
import type {
  PreferenceEdit,
  PreferenceFieldRecord,
  PreferenceOperationOutcome,
} from "@traycer-clients/shared/preference-field-edits";
import { applyAccountPreferenceOperationOutcome } from "./apply-account-preference-operation";
import { applyDevicePreferenceOperation } from "./apply-device-preference-operation";

/**
 * What an edit does to a record: its field edits, or its named operation,
 * account or device. The one rule the main process applies to the live
 * record and a window to its copy.
 */
export function preferenceEditOutcome(
  record: PreferenceFieldRecord | null,
  edit: PreferenceEdit,
): PreferenceOperationOutcome {
  const { operation } = edit;
  if (operation === undefined || isAccountPreferenceOperation(operation)) {
    let live = record;
    for (const field of edit.fields) {
      if (field.kind === "delete" || field.legacyComposerRow === undefined)
        continue;
      if (field.path.length !== 2 || field.path[0] !== "drafts") {
        return { kind: "refused", reason: "invalid-composer-claim" };
      }
      live = claimLegacyComposerRow(
        live,
        field.path[1],
        field.legacyComposerRow,
      );
      if (live === null)
        return { kind: "refused", reason: "legacy-composer-changed" };
    }
    return applyAccountPreferenceOperationOutcome(live, edit);
  }
  return applyDevicePreferenceOperation(record, edit.version, operation);
}
