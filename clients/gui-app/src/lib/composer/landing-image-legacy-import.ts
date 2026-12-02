import { loggableDesktopStateIpcError } from "@traycer-clients/shared/platform/desktop-state-fault";
/**
 * Moves the draft image bytes an earlier desktop build kept in IndexedDB into
 * the main process's store, once, through the legacy import's `images`
 * family.
 *
 * Every window's partition is read, not only this one's: a bot draft names
 * images another window stored. The `draft-move:*` handoffs are not
 * partitions and are left to `landing-image-move`.
 *
 * Main answers first whether the family is decided. Once it is (taken in, or
 * retired by a clear), the partitions are deleted unread. Otherwise every
 * partition is read whole and each image that matches its hash is put under
 * the clear revision main answered; one that cannot be read reports the
 * source unavailable, which holds image collection this launch and decides
 * nothing. Main then pins what was put until the drafts that may name it are
 * decided, and answers `done`; only then are the partitions deleted. The
 * deletion is not awaited: another window's open connection can hold it back
 * indefinitely.
 */

import type { DraftImagesBridge } from "@traycer-clients/shared/platform/draft-images";
import type { LegacyImportBridge } from "@/lib/persist/legacy-import-bridge";
import { PERSIST_PREFIX } from "@/lib/persist/keys";
import { appLogger, describeLogError } from "@/lib/logger";

const BYTES_SUFFIX = ":landing-images";
const SIZES_SUFFIX = ":landing-image-sizes";
const PARTITION_PREFIX = `${PERSIST_PREFIX}:`;
const MOVE_PARTITION_PREFIX = "draft-move:";
const BYTES_OBJECT_STORE = "bytes";

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function openExisting(factory: IDBFactory, name: string): Promise<IDBDatabase> {
  return requestResult(factory.open(name));
}

function deleteDatabase(factory: IDBFactory, name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onblocked = () =>
      reject(new Error(`Database deletion blocked: ${name}`));
    request.onerror = () =>
      reject(request.error ?? new Error(`deleteDatabase failed: ${name}`));
  });
}

/** Every `[hash, bytes]` in a legacy partition; the connection is closed after. */
async function readPartition(
  factory: IDBFactory,
  name: string,
): Promise<ReadonlyArray<readonly [string, Uint8Array<ArrayBuffer>]>> {
  const db = await openExisting(factory, name);
  try {
    if (!db.objectStoreNames.contains(BYTES_OBJECT_STORE)) return [];
    const store = db
      .transaction(BYTES_OBJECT_STORE, "readonly")
      .objectStore(BYTES_OBJECT_STORE);
    const [keys, values] = await Promise.all([
      requestResult(store.getAllKeys()),
      requestResult(store.getAll()),
    ]);
    const entries: Array<readonly [string, Uint8Array<ArrayBuffer>]> = [];
    keys.forEach((key, index) => {
      const value: unknown = values[index];
      if (typeof key !== "string" || !ArrayBuffer.isView(value)) return;
      entries.push([
        key,
        new Uint8Array(
          new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
        ),
      ]);
    });
    return entries;
  } finally {
    db.close();
  }
}

/**
 * Puts a partition's images under `clearRevision`; answers their hashes, or
 * `null` once a clear overtook the import.
 */
async function importPartition(
  bridge: DraftImagesBridge,
  factory: IDBFactory,
  name: string,
  clearRevision: number,
): Promise<readonly string[] | null> {
  const hashes: string[] = [];
  for (const [hash, bytes] of await readPartition(factory, name)) {
    if ((await sha256Hex(bytes)) !== hash) {
      appLogger.warn(
        "[landing-image-import] skipped an image that does not match its hash",
        {},
      );
      continue;
    }
    const outcome = await bridge.put(hash, bytes, clearRevision);
    if (outcome.kind === "fenced") return null;
    hashes.push(hash);
  }
  return hashes;
}

async function deletePartition(
  factory: IDBFactory,
  partition: string,
): Promise<void> {
  for (const suffix of [BYTES_SUFFIX, SIZES_SUFFIX]) {
    await deleteDatabase(factory, `${PARTITION_PREFIX}${partition}${suffix}`);
  }
}

/** The legacy partitions this runtime can enumerate, by partition name. */
async function legacyPartitions(
  factory: IDBFactory,
): Promise<ReadonlyArray<string>> {
  if (typeof factory.databases !== "function") {
    throw new Error("this runtime cannot list its IndexedDB databases");
  }
  const partitions = new Set<string>();
  for (const { name } of await factory.databases()) {
    if (name === undefined || !name.startsWith(PARTITION_PREFIX)) continue;
    const suffix = [BYTES_SUFFIX, SIZES_SUFFIX].find((candidate) =>
      name.endsWith(candidate),
    );
    if (suffix === undefined) continue;
    const partition = name.slice(PARTITION_PREFIX.length, -suffix.length);
    if (partition.startsWith(MOVE_PARTITION_PREFIX)) continue;
    partitions.add(partition);
  }
  return [...partitions];
}

// The DOM lib declares `indexedDB` always present; a runtime can lack it.
function indexedDBFactory(): IDBFactory | undefined {
  return globalThis.indexedDB;
}

function deletePartitions(
  factory: IDBFactory,
  partitions: ReadonlyArray<string>,
): void {
  for (const partition of partitions) {
    // Not awaited: a window holding the database open keeps its deletion
    // waiting for as long as it does, and the import is complete without it.
    void deletePartition(factory, partition).catch((error: unknown) => {
      appLogger.warn("[landing-image-import] partition deletion held back", {
        error: describeLogError(error),
      });
    });
  }
}

export async function importLegacyLandingImages(
  bridge: DraftImagesBridge,
  legacy: LegacyImportBridge,
): Promise<void> {
  const factory = indexedDBFactory();
  if (factory === undefined) return;
  const status = await legacy.importLegacy({
    family: "images",
    scan: { kind: "status" },
  });
  // Nothing is copied or deleted until main's ledger is proven.
  if (status.kind === "unsettled") return;
  let partitions: ReadonlyArray<string>;
  try {
    partitions = await legacyPartitions(factory);
  } catch (error) {
    appLogger.warn("[landing-image-import] partitions could not be listed", {
      error: describeLogError(error),
    });
    if (status.kind === "kept") {
      await legacy.importLegacy({
        family: "images",
        scan: { kind: "unavailable" },
      });
    }
    return;
  }
  // After the mark, nothing reads a partition except to delete it.
  if (status.kind === "done") {
    deletePartitions(factory, partitions);
    return;
  }
  const hashes: string[] = [];
  for (const partition of partitions) {
    let put: readonly string[] | null;
    try {
      put = await importPartition(
        bridge,
        factory,
        `${PARTITION_PREFIX}${partition}${BYTES_SUFFIX}`,
        status.revision,
      );
    } catch (error) {
      appLogger.warn(
        "[landing-image-import] partition left for the next start",
        {
          error: loggableDesktopStateIpcError(error),
        },
      );
      await legacy.importLegacy({
        family: "images",
        scan: { kind: "unavailable" },
      });
      return;
    }
    // A clear overtook the import: it retired every partition with it.
    if (put === null) return;
    hashes.push(...put);
  }
  const answer = await legacy.importLegacy({
    family: "images",
    scan: { kind: "complete", batch: { hashes } },
  });
  if (answer.kind === "done") deletePartitions(factory, partitions);
}
