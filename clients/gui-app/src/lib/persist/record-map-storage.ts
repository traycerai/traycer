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

export interface RecordMapSnapshot {
  readonly records: Readonly<Record<string, unknown>>;
  readonly version: number;
}

export function parseRecordMapSnapshot(
  value: string | null,
  field: string,
): RecordMapSnapshot {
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

/** A failed migration leaves the original map as the only complete copy.
 * A later write must finish that migration before publishing a header. */
function ensureRecordMap(name: string, field: string, version: number): number {
  const raw = localStorage.getItem(name);
  const header: unknown = raw === null ? null : JSON.parse(raw);
  const snapshot = parseRecordMapSnapshot(raw, field);
  if (
    typeof header === "object" &&
    header !== null &&
    "recordStorage" in header &&
    header.recordStorage === true
  )
    return snapshot.version;
  for (const [id, record] of Object.entries(snapshot.records)) {
    const key = recordMapStorageKey(name, id);
    // A newer record or a tombstone wins over the legacy snapshot.
    const existing = localStorage.getItem(key);
    if (existing !== null) {
      try {
        JSON.parse(existing);
        continue;
      } catch {
        // The legacy map still holds the only readable copy.
      }
    }
    const text = JSON.stringify(record);
    localStorage.setItem(key, text);
    if (localStorage.getItem(key) !== text)
      throw new Error("Pending sandbox record was not migrated");
  }
  const nextVersion = raw === null ? version : snapshot.version;
  const text = JSON.stringify({
    state: { [field]: {} },
    version: nextVersion,
    recordStorage: true,
  });
  localStorage.setItem(name, text);
  if (localStorage.getItem(name) !== text)
    throw new Error("Pending sandbox map was not saved");
  return nextVersion;
}

/** Hold space at a new record's real key while a prerequisite is in flight.
 * A reader cannot act on a reservation. Cleanup cannot erase a published record. */
export function reserveRecordMapEntry(
  name: string,
  field: string,
  id: string,
  payload: unknown,
): () => void {
  ensureRecordMap(name, field, 1);
  const key = recordMapStorageKey(name, id);
  const text = JSON.stringify({ reservedRecord: payload });
  if (localStorage.getItem(key) !== null)
    throw new Error("Pending record already exists");
  localStorage.setItem(key, text);
  if (localStorage.getItem(key) !== text)
    throw new Error("Pending record was not reserved");
  return () => {
    if (localStorage.getItem(key) === text) localStorage.removeItem(key);
  };
}

/**
 * Persist a map by record, writing only this window's changes. Replacing a
 * whole map from a stale window must not erase another window's new records.
 * Tombstones fence late writes and simultaneous legacy-snapshot migrations.
 */
export function createRecordMapStorage(field: string): RecordMapStorage {
  let observed = new Map<string, string>();
  return {
    getItem: (name) => {
      // An empty store can be read even under a policy that rejects writes.
      const version =
        localStorage.getItem(name) === null
          ? 1
          : ensureRecordMap(name, field, 1);
      const prefix = recordMapStoragePrefix(name);
      const records: Record<string, unknown> = {};
      // A partial scan must never become the deletion baseline.
      const seen = new Map<string, string>();
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        if (key === null || !key.startsWith(prefix)) continue;
        const record = localStorage.getItem(key);
        if (record === null || record === "null") continue;
        const id = decodeURIComponent(key.slice(prefix.length));
        const value: unknown = JSON.parse(record);
        if (
          typeof value === "object" &&
          value !== null &&
          "reservedRecord" in value
        )
          continue;
        records[id] = value;
        seen.set(id, record);
      }
      observed = seen;
      return JSON.stringify({
        state: { [field]: records },
        version,
      });
    },
    setItem: (name, value) => {
      const snapshot = parseRecordMapSnapshot(value, field);
      const next = new Map(
        Object.entries(snapshot.records).map(([id, record]) => [
          id,
          JSON.stringify(record),
        ]),
      );
      // A composer pick changes only memory. Avoid a storage write until a
      // record changes, and never fail a header write after publishing a send.
      if (
        next.size === observed.size &&
        Array.from(next).every(([id, record]) => observed.get(id) === record)
      )
        return;
      ensureRecordMap(name, field, snapshot.version);
      for (const [id, record] of next) {
        if (observed.get(id) === record) continue;
        const key = recordMapStorageKey(name, id);
        const current = localStorage.getItem(key);
        // A cancellation in another window wins over an old in-flight write.
        if (current === "null" || (observed.has(id) && current === null))
          continue;
        localStorage.setItem(key, record);
        // If a later write in the batch fails, a rollback must see what this
        // one left in storage, a replacement as much as a new record.
        observed.set(id, record);
      }
      for (const id of observed.keys()) {
        const key = recordMapStorageKey(name, id);
        if (!next.has(id) && localStorage.getItem(key) !== null) {
          localStorage.setItem(key, "null");
        }
      }
      observed = next;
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
