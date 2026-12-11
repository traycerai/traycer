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

/** Records held by a scripted bridge; edits and confirmed saves follow main's path. */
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
      const base = isFieldRecord(current) ? current : null;
      const outcome = preferenceEditOutcome(base, request.edit);
      if (outcome.kind === "applied") next = outcome.record;
    }
    this.values.set(key, next);
    return next;
  }

  /** A clear: every record is gone. */
  clear(): void {
    this.values.clear();
  }

  /** The record after a confirmed operation or whole-value save. */
  confirm(request: ConfirmRequest): PreferenceRecordValue | null {
    if ("value" in request) {
      this.values.set(recordKey(request.id), request.value);
      return request.value;
    }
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
