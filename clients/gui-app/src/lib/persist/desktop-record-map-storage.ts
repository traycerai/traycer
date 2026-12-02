import type { StateStorage } from "zustand/middleware";
import {
  UNDELIVERED_SEND_TOMBSTONE,
  undeliveredSendStoreOf,
  type UndeliveredSendStoreName,
  type UndeliveredSendWrite,
} from "@traycer-clients/shared/undelivered-sends-operations";
import {
  recordMapStorageKey,
  recordMapStoragePrefix,
} from "@/lib/persist/keys";
import { parseRecordMapSnapshot as parseSnapshot } from "@/lib/persist/record-map-storage";
import {
  listUndeliveredSends,
  markUndeliveredSendsLoaded,
  requestUndeliveredSendsReload,
  takeMintedUndeliveredSend,
  writeUndeliveredSends,
  type UndeliveredSendsWriteResult,
} from "@/lib/persist/undelivered-sends-port";

interface RecordMapStorage extends StateStorage<void> {
  getItem(name: string): string | null;
  setItem(name: string, value: string): void;
  removeItem(name: string): void;
}

function headerText(field: string, version: number): string {
  return JSON.stringify({
    state: { [field]: {} },
    version,
    recordStorage: true,
  });
}

function isRecordStorageHeader(raw: string): boolean {
  const header: unknown = JSON.parse(raw);
  return (
    typeof header === "object" &&
    header !== null &&
    "recordStorage" in header &&
    header.recordStorage === true
  );
}

/**
 * A compare-and-set against what this window saw, or a create for a record
 * whose key this gesture minted: a key no record ever held needs no list of
 * the store, so a window main has fenced still creates it.
 */
function recordWrite(
  key: string,
  value: string,
  expected: string | null,
): UndeliveredSendWrite {
  return expected === null && takeMintedUndeliveredSend(key)
    ? { kind: "create", key, value }
    : { kind: "put", key, value, expected };
}

function storeName(name: string): UndeliveredSendStoreName {
  const store = undeliveredSendStoreOf(name);
  if (store !== name) throw new Error(`not an undelivered send store: ${name}`);
  return store;
}

/**
 * The desktop's record map for an undelivered-send store: the same
 * per-record layout as `createRecordMapStorage`, kept in the main process.
 *
 * Each record is written as a compare-and-set against the text this window
 * last saw for it, judged by main against the live record. A record another
 * window changed or removed since is refused, never overwritten; the store
 * then loads again from main, and a claim's own read-back reports it failed.
 *
 * `revision` is the clear this instance last loaded under. Every write is a
 * synchronous `set()` that decides and writes in the same tick, so a write
 * from memory read before a clear main has accepted is fenced whole; the
 * reload that follows leaves no pre-clear record in memory for a later
 * continuation to act on.
 */
export function createDesktopRecordMapStorage(
  field: string,
  extraWrites: (
    name: UndeliveredSendStoreName,
  ) => readonly UndeliveredSendWrite[],
): RecordMapStorage {
  let revision = 0;
  let observed = new Map<string, string>();
  // Tombstones this window's last list showed: a new record in their place
  // is a compare-and-set against the tombstone. One it wrote itself is not
  // kept: main knows the writer, so this stays within the list main bounds.
  let removed = new Set<string>();
  let header: string | null = null;

  // What main last showed this window for a record: its text, its listed
  // tombstone, or nothing.
  const lastSeen = (id: string): string | null =>
    observed.get(id) ?? (removed.has(id) ? UNDELIVERED_SEND_TOMBSTONE : null);

  const fold = (name: string, raw: string | null, at: number): void => {
    // A whole-map value from Local Storage: one record per entry, written
    // only where none is, so two windows folding at once agree. With no
    // value it writes only the header, as the Local Storage map does.
    const snapshot = parseSnapshot(raw, field);
    const writes: UndeliveredSendWrite[] = Object.entries(snapshot.records).map(
      ([id, record]) => ({
        kind: "put",
        key: recordMapStorageKey(name, id),
        value: JSON.stringify(record),
        expected: null,
      }),
    );
    writes.push({
      kind: "put",
      key: name,
      value: headerText(field, snapshot.version),
      expected: raw,
    });
    writeUndeliveredSends(writes, at);
  };

  return {
    getItem: (name) => {
      let listing = listUndeliveredSends(name);
      const raw = Object.hasOwn(listing.entries, name)
        ? listing.entries[name]
        : null;
      if (raw === null || !isRecordStorageHeader(raw)) {
        try {
          fold(name, raw, listing.revision);
        } catch (error) {
          // Nothing to fold: the header is written again by the next change.
          if (raw !== null) throw error;
        }
        listing = listUndeliveredSends(name);
      }
      const prefix = recordMapStoragePrefix(name);
      const records: Record<string, unknown> = {};
      const seen = new Map<string, string>();
      const gone = new Set<string>();
      for (const [key, record] of Object.entries(listing.entries)) {
        if (!key.startsWith(prefix)) continue;
        const id = decodeURIComponent(key.slice(prefix.length));
        if (record === UNDELIVERED_SEND_TOMBSTONE) {
          gone.add(id);
          continue;
        }
        records[id] = JSON.parse(record);
        seen.set(id, record);
      }
      observed = seen;
      removed = gone;
      revision = listing.revision;
      header = Object.hasOwn(listing.entries, name)
        ? listing.entries[name]
        : null;
      markUndeliveredSendsLoaded(name);
      return JSON.stringify({
        state: { [field]: records },
        version: parseSnapshot(header, field).version,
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
      const writes: UndeliveredSendWrite[] = [];
      const ids: (string | null)[] = [];
      for (const [id, record] of next) {
        if (observed.get(id) === record) continue;
        writes.push(
          recordWrite(recordMapStorageKey(name, id), record, lastSeen(id)),
        );
        ids.push(id);
      }
      for (const [id, record] of observed) {
        if (next.has(id)) continue;
        writes.push({
          kind: "put",
          key: recordMapStorageKey(name, id),
          value: UNDELIVERED_SEND_TOMBSTONE,
          expected: record,
        });
        ids.push(id);
      }
      const nextHeader = headerText(field, snapshot.version);
      if (header !== nextHeader) {
        writes.push({
          kind: "put",
          key: name,
          value: nextHeader,
          expected: header,
        });
        ids.push(null);
      }
      if (writes.length === 0) return;
      writes.push(...extraWrites(storeName(name)));
      let result: UndeliveredSendsWriteResult;
      try {
        result = writeUndeliveredSends(writes, revision);
      } catch (error) {
        requestUndeliveredSendsReload(name);
        throw error;
      }
      if (result.kind === "fenced") {
        requestUndeliveredSendsReload(name);
        return;
      }
      let refused = false;
      for (const [index, id] of ids.entries()) {
        const outcome = result.outcomes[index];
        if (outcome !== "written" && outcome !== "unchanged") {
          refused = true;
        } else if (id === null) {
          header = nextHeader;
        } else {
          const record = next.get(id);
          removed.delete(id);
          if (record === undefined) observed.delete(id);
          else observed.set(id, record);
        }
      }
      if (refused) requestUndeliveredSendsReload(name);
    },
    removeItem: (name) => {
      const result = writeUndeliveredSends(
        [{ kind: "remove-store", name: storeName(name) }],
        revision,
      );
      if (result.kind === "fenced") requestUndeliveredSendsReload(name);
      observed = new Map();
      removed = new Set();
      header = null;
    },
  };
}
