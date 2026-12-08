import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import { preferenceEditOutcome } from "@/lib/persist/apply-preference-operation";
import type {
  DesktopPreferenceBridge,
  PreferenceRecordId,
  PreferenceRecordValue,
  PreferenceSnapshot,
} from "@/lib/persist/preference-storage";

type SetItemRequest = Parameters<DesktopPreferenceBridge["setItem"]>[0];
type ConfirmRequest = Parameters<DesktopPreferenceBridge["saveConfirmed"]>[0];

function recordKey(id: PreferenceRecordId): string {
  return `${id.accountId ?? ""}\u0000${id.key}`;
}

/**
 * The records a scripted bridge holds. A write applies its edit to the held
 * record with the applier main uses, so a fixture answers what main would.
 */
export class ScriptedPreferenceRecords {
  private readonly values = new Map<string, PreferenceRecordValue | null>();

  constructor(snapshot: PreferenceSnapshot) {
    for (const [key, record] of Object.entries(snapshot.records)) {
      const value = record.value;
      this.values.set(
        recordKey({ key, accountId: null }),
        isFieldRecord(value) ? value : null,
      );
    }
  }

  /** The record after `request`, kept for the next write to the same id. */
  write(request: SetItemRequest): PreferenceRecordValue | null {
    const key = recordKey(request.id);
    const current = this.values.get(key) ?? null;
    // Main ignores `value` when an edit is present: the edit applies to the
    // record main already holds.
    let next: PreferenceRecordValue | null =
      request.edit === undefined ? (request.value ?? current) : current;
    if (request.edit !== undefined) {
      const outcome = preferenceEditOutcome(current, request.edit);
      if (outcome.kind === "applied") next = outcome.record;
    }
    this.values.set(key, next);
    return next;
  }

  /** A clear: every record is gone. */
  clear(): void {
    this.values.clear();
  }

  /** The record after a confirmed operation, as main applies it. */
  confirm(request: ConfirmRequest): PreferenceRecordValue | null {
    return this.write({
      requestId: request.requestId,
      id: request.id,
      admissionId: null,
      edit: {
        version: request.version,
        fields: [],
        operation: request.operation,
      },
    });
  }
}
