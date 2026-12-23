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
    return applyAccountPreferenceOperationOutcome(record, edit);
  }
  return applyDevicePreferenceOperation(record, edit.version, operation);
}
