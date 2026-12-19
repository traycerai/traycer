import type { AccountPreferenceOperation } from "./account-preference-operations";
import type { DevicePreferenceOperation } from "./device-preference-operations";

export type PreferenceOperation =
  | AccountPreferenceOperation
  | DevicePreferenceOperation;

/**
 * What applying an operation to the live record did. `unchanged` and
 * `applied` both answer the operation; `refused` names why it did not apply
 * (a full list, a claim another window holds, an invalid library).
 */
export type PreferenceOperationOutcome =
  | { readonly kind: "applied"; readonly record: PreferenceFieldRecord }
  | { readonly kind: "unchanged" }
  | { readonly kind: "refused"; readonly reason: string };

export type PreferenceFieldValue =
  | string
  | number
  | boolean
  | null
  | readonly PreferenceFieldValue[]
  | PreferenceFieldRecord;

export interface PreferenceFieldRecord {
  readonly [key: string]: PreferenceFieldValue;
}

export type PreferenceFieldEdit =
  | {
      readonly kind: "set" | "set-if-missing";
      readonly path: readonly string[];
      readonly value: PreferenceFieldValue;
      readonly legacyComposerRow?: string | undefined;
    }
  | {
      readonly kind: "delete";
      readonly path: readonly string[];
      readonly draftId?: string | undefined;
    };

export interface PreferenceEdit {
  readonly version: number;
  readonly fields: readonly PreferenceFieldEdit[];
  /** State to install with an empty edit when the record does not exist. */
  readonly initialize?: PreferenceFieldRecord;
  readonly operation?: PreferenceOperation;
}

export interface StagingCutoffs {
  readonly global: number;
  readonly accounts: Readonly<Record<string, number>>;
  readonly pendingAccounts?: readonly string[];
}

export function isFieldRecord(value: unknown): value is PreferenceFieldRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function ownField(
  record: PreferenceFieldRecord,
  key: string,
): PreferenceFieldValue | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

export function preferenceFieldEdits(
  before: PreferenceFieldRecord,
  after: PreferenceFieldRecord,
  expand: (path: readonly string[]) => boolean,
): readonly PreferenceFieldEdit[] {
  const edits: PreferenceFieldEdit[] = [];
  function visit(
    path: readonly string[],
    prior: PreferenceFieldValue | undefined,
    next: PreferenceFieldValue | undefined,
  ): void {
    if (prior === next) return;
    if (
      expand(path) &&
      isFieldRecord(next) &&
      (prior === undefined || isFieldRecord(prior))
    ) {
      const previous = prior ?? {};
      const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
      for (const key of keys)
        visit([...path, key], ownField(previous, key), ownField(next, key));
      return;
    }
    if (
      typeof prior === "object" &&
      typeof next === "object" &&
      JSON.stringify(prior) === JSON.stringify(next)
    )
      return;
    edits.push(
      next === undefined
        ? { kind: "delete", path }
        : { kind: "set", path, value: next },
    );
  }
  visit([], before, after);
  return edits;
}

export function applyPreferenceFieldEdits(
  record: PreferenceFieldRecord,
  edits: readonly PreferenceFieldEdit[],
): PreferenceFieldRecord {
  function apply(
    current: PreferenceFieldRecord,
    edit: PreferenceFieldEdit,
    index: number,
  ): PreferenceFieldRecord {
    const key = edit.path[index];
    if (key === undefined) return current;
    const value = ownField(current, key);
    if (index === edit.path.length - 1) {
      if (edit.kind === "delete") {
        if (value === undefined) return current;
        const next = { ...current };
        delete next[key];
        return next;
      }
      if (edit.kind === "set-if-missing" && value !== undefined) return current;
      return value === edit.value ? current : { ...current, [key]: edit.value };
    }
    if (!isFieldRecord(value) && edit.kind === "delete") return current;
    const before = isFieldRecord(value) ? value : {};
    const after = apply(before, edit, index + 1);
    return before === after ? current : { ...current, [key]: after };
  }
  return edits.reduce((current, edit) => apply(current, edit, 0), record);
}

export function applyPreferenceEdit(
  record: PreferenceFieldRecord | null,
  edit: PreferenceEdit,
): PreferenceFieldRecord | null {
  if (edit.fields.length === 0 && edit.operation === undefined) {
    return record !== null || edit.initialize === undefined
      ? null
      : { version: edit.version, state: edit.initialize };
  }
  const state = isFieldRecord(record?.state) ? record.state : {};
  const current =
    typeof record?.version === "number" ? record.version : edit.version;
  if (current > edit.version) return null;
  const next = applyPreferenceFieldEdits(state, edit.fields);
  return { ...record, state: next, version: edit.version };
}
