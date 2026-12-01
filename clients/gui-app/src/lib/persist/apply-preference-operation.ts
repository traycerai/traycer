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
  const { initialize, ...change } = edit;
  if (record === null && initialize !== undefined) {
    // An absent record starts as the writer held it, then takes the change.
    const seeded = { version: edit.version, state: initialize };
    if (change.fields.length === 0 && change.operation === undefined) {
      return { kind: "applied", record: seeded };
    }
    const outcome = changeOutcome(seeded, change);
    return outcome.kind === "unchanged"
      ? { kind: "applied", record: seeded }
      : outcome;
  }
  return changeOutcome(record, change);
}

function changeOutcome(
  record: PreferenceFieldRecord | null,
  edit: PreferenceEdit,
): PreferenceOperationOutcome {
  const { operation } = edit;
  if (operation === undefined || isAccountPreferenceOperation(operation)) {
    return applyAccountPreferenceOperationOutcome(record, edit);
  }
  return applyDevicePreferenceOperation(record, edit.version, operation);
}
