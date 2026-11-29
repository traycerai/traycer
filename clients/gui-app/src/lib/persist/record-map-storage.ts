import type { StateStorage } from "zustand/middleware";
import {
  recordMapStorageKey,
  recordMapStoragePrefix,
} from "@/lib/persist/keys";

interface RecordMapStorage extends StateStorage<void> {
  getItem(name: string): string | null;
  setItem(name: string, value: string): void;
  removeItem(name: string): void;
}

interface RecordMapSnapshot {
  readonly records: Readonly<Record<string, unknown>>;
  readonly version: number;
}

function parseSnapshot(value: string | null, field: string): RecordMapSnapshot {
  const parsed: unknown = value === null ? null : JSON.parse(value);
  if (typeof parsed !== "object" || parsed === null || !("state" in parsed)) {
    return { records: {}, version: 1 };
  }
  const state = parsed.state;
  const records: unknown =
    typeof state === "object" && state !== null && field in state
      ? Reflect.get(state, field)
      : null;
  return {
    records:
      typeof records === "object" && records !== null
        ? Object.fromEntries(Object.entries(records))
        : {},
    version:
      "version" in parsed && typeof parsed.version === "number"
        ? parsed.version
        : 1,
  };
}

/**
 * Persist a map by record, writing only this window's changes. Replacing a
 * whole map from a stale window must not erase another window's new records.
 * Tombstones fence late writes and simultaneous legacy-snapshot migrations.
 */
type ReconcileRecord = (
  id: string,
  observed: unknown,
  stored: unknown,
  next: unknown,
) => unknown;

export function createRecordMapStorage(field: string): RecordMapStorage {
  return recordMapStorage(field, undefined);
}

export function createGuardedRecordMapStorage(
  field: string,
  reconcile: ReconcileRecord,
): RecordMapStorage {
  return recordMapStorage(field, reconcile);
}

function recordMapStorage(
  field: string,
  reconcile: ReconcileRecord | undefined,
): RecordMapStorage {
  let observed = new Map<string, string>();
  return {
    getItem: (name) => {
      const raw = localStorage.getItem(name);
      const header: unknown = raw === null ? null : JSON.parse(raw);
      const snapshot = parseSnapshot(raw, field);
      if (
        typeof header !== "object" ||
        header === null ||
        !("recordStorage" in header) ||
        header.recordStorage !== true
      ) {
        for (const [id, record] of Object.entries(snapshot.records)) {
          const key = recordMapStorageKey(name, id);
          if (localStorage.getItem(key) === null) {
            localStorage.setItem(key, JSON.stringify(record));
          }
        }
        localStorage.setItem(
          name,
          JSON.stringify({
            state: { [field]: {} },
            version: snapshot.version,
            recordStorage: true,
          }),
        );
      }
      const prefix = recordMapStoragePrefix(name);
      const records: Record<string, unknown> = {};
      const loaded = new Map<string, string>();
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        if (key === null || !key.startsWith(prefix)) continue;
        const record = localStorage.getItem(key);
        if (record === null || record === "null") continue;
        const id = decodeURIComponent(key.slice(prefix.length));
        records[id] = JSON.parse(record);
        loaded.set(id, record);
      }
      observed = loaded;
      return JSON.stringify({
        state: { [field]: records },
        version: snapshot.version,
      });
    },
    setItem: (name, value) => {
      const snapshot = parseSnapshot(value, field);
      const next = new Map(
        Object.entries(snapshot.records).map(([id, record]) => [
          id,
          JSON.stringify(record),
        ]),
      );
      for (const [id, record] of next) {
        const previous = observed.get(id);
        if (previous === record) continue;
        const key = recordMapStorageKey(name, id);
        const current = localStorage.getItem(key);
        // A cancellation in another window wins over an old in-flight write.
        if (current === "null" || (observed.has(id) && current === null))
          continue;
        const updated =
          reconcile === undefined || current === null
            ? record
            : JSON.stringify(
                reconcile(
                  id,
                  readSnapshotRecord(previous),
                  readSnapshotRecord(current),
                  readSnapshotRecord(record),
                ),
              );
        if (updated === current && updated !== record) continue;
        localStorage.setItem(key, updated);
        observed.set(id, record);
      }
      for (const [id, previous] of observed) {
        const key = recordMapStorageKey(name, id);
        const current = localStorage.getItem(key);
        if (next.has(id) || current === null) continue;
        if (
          reconcile !== undefined &&
          reconcile(
            id,
            readSnapshotRecord(previous),
            readSnapshotRecord(current),
            undefined,
          ) !== undefined
        )
          continue;
        localStorage.setItem(key, "null");
        observed.delete(id);
      }
      localStorage.setItem(
        name,
        JSON.stringify({
          state: { [field]: {} },
          version: snapshot.version,
          recordStorage: true,
        }),
      );
      if (reconcile === undefined) observed = next;
    },
    removeItem: (name) => {
      const prefix = recordMapStoragePrefix(name);
      const keys: string[] = [];
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        if (key !== null && key.startsWith(prefix)) keys.push(key);
      }
      for (const key of keys) localStorage.removeItem(key);
      localStorage.removeItem(name);
      observed.clear();
    },
  };
}

function readSnapshotRecord(raw: string | undefined): unknown {
  return raw === undefined ? undefined : JSON.parse(raw);
}

/** Read both formats without migrating or touching tombstones. */
export function readDurableRecordMap(
  name: string,
  field: string,
): ReadonlyArray<unknown> {
  const raw = localStorage.getItem(name);
  const snapshot = readSnapshot(raw);
  const records = new Map(
    Object.entries(
      snapshot.recordStorage === true ? {} : parseSnapshot(raw, field).records,
    ),
  );
  const prefix = recordMapStoragePrefix(name);
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key === null || !key.startsWith(prefix)) continue;
    const record = localStorage.getItem(key);
    const id = decodeURIComponent(key.slice(prefix.length));
    if (record === null || record === "null") records.delete(id);
    else records.set(id, readSnapshotRecord(record));
  }
  return [...records.values()];
}

type StoredFields = Record<string, unknown>;

interface SharedRows {
  readonly field: string;
  readonly idField?: string;
  readonly protectedFields?: readonly string[];
  readonly guardRow?: (row: StoredFields) => boolean;
}

function fields(value: unknown): StoredFields {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

function readSnapshot(raw: string | null): StoredFields {
  if (raw === null) return {};
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new Error("Stored draft snapshot is not an object");
  return fields(parsed);
}

function indexedRows(
  value: unknown,
  idField: string | undefined,
): StoredFields {
  if (idField === undefined || !Array.isArray(value)) return fields(value);
  const rows: StoredFields = {};
  for (const candidate of value) {
    const row = fields(candidate);
    const id = row[idField];
    if (typeof id === "string") rows[id] = row;
  }
  return rows;
}

function sameValue(left: unknown, right: unknown): boolean {
  return left === right || JSON.stringify(left) === JSON.stringify(right);
}

function mergeRow(
  rule: SharedRows,
  {
    before,
    current,
    next,
  }: {
    readonly before: unknown;
    readonly current: unknown;
    readonly next: unknown;
  },
  explicitlyRead: boolean,
): unknown {
  const saved = fields(current);
  const known = fields(before);
  // A writer may replace or remove what it read. An unseen durable marker
  // belongs to the stored row, even when the writer explicitly changed this ID.
  if (rule.guardRow?.(saved) && !explicitlyRead) return current;
  if (current === undefined) return next;
  const unseen = (rule.protectedFields ?? []).filter(
    (field) => !sameValue(known[field], saved[field]),
  );
  if (unseen.length === 0) return next;
  if (next === undefined) return current;
  const merged = fields(next);
  for (const field of unseen) {
    if (Object.hasOwn(saved, field)) merged[field] = saved[field];
    else delete merged[field];
  }
  return merged;
}

function packedRows(
  rows: ReadonlyMap<string, unknown>,
  idField: string | undefined,
) {
  return idField === undefined ? Object.fromEntries(rows) : [...rows.values()];
}

function mergeSharedRows(
  rule: SharedRows,
  {
    previous,
    known,
    current,
    next,
  }: {
    readonly previous: unknown;
    readonly known: unknown;
    readonly current: unknown;
    readonly next: unknown;
  },
  readRows: ReadonlyMap<string, unknown>,
) {
  const { field, idField } = rule;
  const beforeRows = indexedRows(previous, idField);
  const nextRows = indexedRows(next, idField);
  const storedRows = indexedRows(current, idField);
  const knownRows = indexedRows(known, idField);
  const rows = new Map(Object.entries(storedRows));
  const base = new Map(Object.entries(beforeRows));
  const observations = new Map(Object.entries(knownRows));
  for (const id of new Set([
    ...Object.keys(beforeRows),
    ...Object.keys(nextRows),
  ])) {
    const nextRow = nextRows[id];
    if (sameValue(beforeRows[id], nextRow)) continue;
    const readKey = JSON.stringify([field, id]);
    const explicitlyRead = readRows.has(readKey);
    const observed = explicitlyRead ? readRows.get(readKey) : knownRows[id];
    const stored = storedRows[id];
    if (explicitlyRead && !sameValue(stored, observed)) {
      throw new Error("The stored draft changed before the write");
    }
    // Keep a newer incarnation and never recreate an observed row merely
    // because this window edited the memory it still has of that row.
    if (stored === undefined && observed !== undefined) continue;
    if (nextRow === undefined && !sameValue(stored, observed)) continue;
    const row = mergeRow(
      rule,
      { before: observed, current: stored, next: nextRow },
      explicitlyRead,
    );
    if (row === stored && !sameValue(row, nextRow)) continue;
    if (row === undefined) {
      rows.delete(id);
      base.delete(id);
      observations.delete(id);
    } else {
      rows.set(id, row);
      base.set(id, nextRow);
      observations.set(id, nextRow);
    }
  }
  return {
    stored: packedRows(rows, idField),
    base: packedRows(base, idField),
    observed: packedRows(observations, idField),
  };
}

/**
 * Retain the existing snapshot format while making the renderer's last
 * observed snapshot the base of a row-wise merge, never the new disk state.
 */
export function createSharedRowsStorage(
  rules: readonly SharedRows[],
  canWrite: (() => boolean) | undefined,
  rowPointer: { readonly field: string; readonly target: string } | undefined,
) {
  let previous: StoredFields = {};
  let observed: StoredFields = {};
  const readRows = new Map<string, unknown>();
  const storage: RecordMapStorage = {
    getItem: (name) => {
      const raw = localStorage.getItem(name);
      observed = fields(readSnapshot(raw).state);
      previous = observed;
      return raw;
    },
    setItem: (name, value) => {
      if (canWrite?.() === false) return;
      const incoming = readSnapshot(value);
      const next = fields(incoming.state);
      const disk = readSnapshot(localStorage.getItem(name));
      const current = fields(disk.state);
      const before =
        disk.version !== undefined && disk.version !== incoming.version
          ? observed
          : previous;
      const merged = { ...current };
      const base = { ...next };
      const known = { ...observed };
      for (const [field, value] of Object.entries(next)) {
        if (!sameValue(before[field], value)) merged[field] = value;
      }
      for (const rule of rules) {
        const field = rule.field;
        const result = mergeSharedRows(
          rule,
          {
            previous: before[field],
            known: observed[field],
            current: current[field],
            next: next[field],
          },
          readRows,
        );
        merged[field] = result.stored;
        base[field] = result.base;
        known[field] = result.observed;
      }
      if (rowPointer !== undefined) {
        const id = merged[rowPointer.field];
        const rows = merged[rowPointer.target];
        if (
          typeof id === "string" &&
          Array.isArray(rows) &&
          !rows.some((row) => fields(row).id === id)
        ) {
          const oldPointer = current[rowPointer.field];
          merged[rowPointer.field] = rows.some(
            (row) => fields(row).id === oldPointer,
          )
            ? oldPointer
            : null;
          base[rowPointer.field] = before[rowPointer.field];
        }
      }
      localStorage.setItem(
        name,
        JSON.stringify({ ...incoming, state: merged }),
      );
      previous = base;
      observed = known;
    },
    removeItem: (name) => {
      localStorage.removeItem(name);
      previous = {};
      observed = {};
    },
  };
  return {
    storage,
    // A store's hydration may normalise a legacy value before the first edit.
    // Observe that decoded projection so normalization alone writes no rows.
    observe: (state: object) => {
      previous = readSnapshot(JSON.stringify(state));
    },
    withReadRow: <T>(
      field: string,
      id: string,
      stored: unknown,
      write: () => T,
    ): T => {
      const key = JSON.stringify([field, id]);
      readRows.set(key, stored);
      try {
        return write();
      } finally {
        readRows.delete(key);
      }
    },
  };
}
