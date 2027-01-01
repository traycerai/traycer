import type { StateStorage } from "zustand/middleware";
import { appLogger, describeLogError } from "@/lib/logger";
import { isWebApp } from "@/lib/mobile-app";
import { storageIsFull, writeSetting } from "@/lib/persist/setting-storage";
import {
  recordMapStorageKey,
  recordMapStoragePrefix,
} from "@/lib/persist/keys";

function recordsHaveOwnKeys(header: unknown): boolean {
  return (
    typeof header === "object" &&
    header !== null &&
    "recordStorage" in header &&
    header.recordStorage === true
  );
}

/**
 * For a map whose steps read storage back before they rely on a record: a full
 * storage of the website must not throw into a screen that only notes progress.
 */
export function keptInMemoryWhenFull(
  storage: StateStorage<void>,
): StateStorage<void> {
  return {
    ...storage,
    setItem: (name, value) => {
      try {
        storage.setItem(name, value);
      } catch (error) {
        if (!isWebApp() || !storageIsFull(error)) throw error;
        appLogger.warn("[persist] storage refused a record", {
          error: describeLogError(error),
        });
      }
    },
  };
}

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

/**
 * Persist a map by record, writing only this window's changes. Replacing a
 * whole map from a stale window must not erase another window's new records.
 * Tombstones fence late writes and simultaneous legacy-snapshot migrations.
 * Only records `owns` names belong to the map: `getItem` and `setItem`
 * ignore any other record in its namespace, which its own owner writes.
 * `removeItem` still clears the whole namespace.
 */
export function createRecordMapStorage(
  field: string,
  owns: (id: string) => boolean,
): RecordMapStorage {
  // A handoff slot can host a later chat. Only a window that saw the
  // tombstone can register there again. Other maps have single-use ids.
  const reusable = field === "handoffs";
  let observed = new Map<string, string>();
  function saveHandoffs(name: string, next: ReadonlyMap<string, string>): void {
    for (const id of new Set([...observed.keys(), ...next.keys()])) {
      const value = next.get(id) ?? "null";
      const prior = observed.get(id) ?? null;
      if (value === prior) continue;
      const key = recordMapStorageKey(name, id);
      if (localStorage.getItem(key) !== prior) continue;
      localStorage.setItem(key, value);
      observed.set(id, value);
    }
  }
  return {
    getItem: (name) => {
      const raw = localStorage.getItem(name);
      const header: unknown = raw === null ? null : JSON.parse(raw);
      const snapshot = parseRecordMapSnapshot(raw, field);
      if (!recordsHaveOwnKeys(header)) {
        for (const [id, record] of Object.entries(snapshot.records)) {
          const key = recordMapStorageKey(name, id);
          if (
            localStorage.getItem(key) === null &&
            !writeSetting(key, JSON.stringify(record))
          )
            // Read as it was. The next start moves the records.
            return raw;
        }
        writeSetting(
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
      observed = new Map();
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        if (key === null || !key.startsWith(prefix)) continue;
        const record = localStorage.getItem(key);
        const id = decodeURIComponent(key.slice(prefix.length));
        if (record === null || !owns(id)) continue;
        if (record !== "null") records[id] = JSON.parse(record);
        if (record !== "null" || reusable) observed.set(id, record);
      }
      return JSON.stringify({
        state: { [field]: records },
        version: snapshot.version,
      });
    },
    setItem: (name, value) => {
      const snapshot = parseRecordMapSnapshot(value, field);
      const next = new Map(
        Object.entries(snapshot.records)
          .filter(([id]) => owns(id))
          .map(([id, record]) => [id, JSON.stringify(record)]),
      );
      const header = JSON.stringify({
        state: { [field]: {} },
        version: snapshot.version,
        recordStorage: true,
      });
      const saveHeader = (): void => {
        const current = localStorage.getItem(name);
        // The apps write the header at every full save. A website asks for no
        // room it can do without: none when unchanged, none for an empty map.
        if (current === header && (reusable || isWebApp())) return;
        if (current === null && next.size === 0 && isWebApp()) return;
        // Reading does without it: each record is found by its own key.
        writeSetting(name, header);
      };
      if (reusable) {
        // No fallible header write after a handoff has accepted a message.
        saveHeader();
        saveHandoffs(name, next);
        return;
      }
      // What storage holds after this write. A write it dropped is not
      // remembered as made, so the next save makes it again.
      const held = new Map(next);
      for (const [id, record] of next) {
        if (observed.get(id) === record) continue;
        const key = recordMapStorageKey(name, id);
        const current = localStorage.getItem(key);
        // A cancellation in another window wins over an old in-flight write.
        if (current === "null" || (observed.has(id) && current === null))
          continue;
        localStorage.setItem(key, record);
        const stored = localStorage.getItem(key);
        if (stored === null || stored === "null") held.delete(id);
        else held.set(id, stored);
      }
      for (const id of observed.keys()) {
        const key = recordMapStorageKey(name, id);
        if (!next.has(id) && localStorage.getItem(key) !== null) {
          localStorage.setItem(key, "null");
          const stored = localStorage.getItem(key);
          if (stored !== null && stored !== "null") held.set(id, stored);
        }
      }
      observed = held;
      saveHeader();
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
