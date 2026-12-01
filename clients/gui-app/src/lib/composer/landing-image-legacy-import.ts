/**
 * Moves the draft image bytes an earlier desktop build kept in IndexedDB into
 * the main process's store, once per partition.
 *
 * Every window's partition is imported, not only this one's: a bot draft
 * names images another window stored. The `draft-move:*` handoffs are not
 * partitions and are left to `landing-image-move`.
 *
 * A partition is recorded as imported only once every entry is either in
 * main or permanently refused (its bytes do not hash to its key); a failed
 * read or put leaves it for the next start. Its databases are deleted only
 * after that record is durable, and a recorded partition still present is
 * deleted again at each start. The import does not wait for a deletion,
 * which another window's open connection can hold back indefinitely.
 *
 * A clear retires every partition: their images belonged to the drafts it
 * removed. Main answers whether one was ever accepted, and waits to answer
 * until it can tell. Once one was, nothing here is read again, however long
 * a window holding a partition open keeps its deletion back. Every put and
 * the record carry the clear revision main answered; a clear accepted while
 * the import runs refuses them.
 */

import type { DraftImagesBridge } from "@traycer-clients/shared/platform/draft-images";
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

/** A clear main accepted overtook the import: nothing more of it is kept. */
class LegacyImportRetired extends Error {}

async function importPartition(
  bridge: DraftImagesBridge,
  factory: IDBFactory,
  name: string,
  clearRevision: number,
): Promise<void> {
  for (const [hash, bytes] of await readPartition(factory, name)) {
    if ((await sha256Hex(bytes)) !== hash) {
      appLogger.warn(
        "[landing-image-import] skipped an image that does not match its hash",
        {},
      );
      continue;
    }
    const outcome = await bridge.put(hash, bytes, clearRevision);
    if (outcome.kind === "fenced") throw new LegacyImportRetired();
  }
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
  if (typeof factory.databases !== "function") return [];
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

export async function importLegacyLandingImages(
  bridge: DraftImagesBridge,
): Promise<void> {
  const factory = indexedDBFactory();
  if (factory === undefined) return;
  const plan = await bridge.legacyImport();
  const imported = new Set(plan.kind === "importable" ? plan.imported : []);
  for (const partition of await legacyPartitions(factory)) {
    try {
      if (plan.kind === "importable" && !imported.has(partition)) {
        await importPartition(
          bridge,
          factory,
          `${PARTITION_PREFIX}${partition}${BYTES_SUFFIX}`,
          plan.revision,
        );
        const marked = await bridge.markImported(partition, plan.revision);
        if (marked.kind === "fenced") return;
      }
    } catch (error) {
      // A clear overtook the import: every partition is retired with it.
      if (error instanceof LegacyImportRetired) return;
      appLogger.warn(
        "[landing-image-import] partition left for the next start",
        {
          error: describeLogError(error),
        },
      );
      continue;
    }
    // Not awaited: a window holding the database open keeps its deletion
    // waiting for as long as it does, and the import is complete without it.
    void deletePartition(factory, partition).catch((error: unknown) => {
      appLogger.warn("[landing-image-import] partition deletion held back", {
        error: describeLogError(error),
      });
    });
  }
}
