import { app, session } from "electron";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { describeLogError, log } from "../../app/logger";
import {
  createJsonFileStore,
  type StrictJsonFileStore,
} from "../../app/json-file-store";
import { isBrowserSavedLoginsEnabled } from "../storage/browser-saved-logins";
import type { RemoteEgressMode } from "./remote-destination";

/**
 * The browser profile of one (account, home computer): the partition a real
 * tab of that computer is drawn in, on this Mac, whose `localhost` is the
 * computer's.
 *
 * Its name is a function of main's own record of the connection and nothing
 * else: the verified account main holds and the host id of the directory row
 * main resolved. No field of a host-sent frame reaches it.
 *
 * It is a `persist:` partition while saved logins are on, so a sign-in made in
 * a real tab survives an app restart like any browser profile, and an
 * in-memory one while they are off. Every persisted one is written to an index
 * before it is first opened, because a partition not opened in this run can be
 * found to be removed by nothing else.
 */
const REMOTE_PARTITION_FILE_NAME = "browser-remote-partitions.json";
const PERSISTED_PREFIX = "persist:traycer-remote-";
const IN_MEMORY_PREFIX = "traycer-remote-mem-";
const REMOTE_ISOLATED_PARTITION_PREFIX = `${IN_MEMORY_PREFIX}isolated-`;

const indexSchema = z.strictObject({
  entries: z.array(
    z.strictObject({
      userId: z.string().min(1),
      hostId: z.string().min(1),
      partition: z.string().startsWith(PERSISTED_PREFIX),
      mode: z.enum(["direct", "home-only"]).optional(),
    }),
  ),
});
type RemotePartitionIndex = z.infer<typeof indexSchema>;
export type RemotePartitionEntry = RemotePartitionIndex["entries"][number];

const EMPTY_INDEX: RemotePartitionIndex = { entries: [] };

let store: StrictJsonFileStore<RemotePartitionIndex> | null = null;
let persisted: readonly RemotePartitionEntry[] = [];
/** In-memory partitions opened this run: nothing on disk, so no index row. */
const inMemory = new Map<string, RemotePartitionEntry>();
/**
 * Runs before a partition's data is cleared: the network module closes its
 * guests, its sockets and its listener there, so nothing is still using the
 * partition when its storage goes.
 */
let beforeRemove: (partition: string) => Promise<void> = async () => {};
/** One index change at a time, so concurrent writes and removals never clobber each other. */
let storeChain: Promise<void> = Promise.resolve();

export function browserRemotePartitionsFilePath(): string {
  return join(app.getPath("userData"), REMOTE_PARTITION_FILE_NAME);
}

/** `on-ready`, beside the saved-logins pref the names depend on. */
export async function initRemotePartitionStore(
  filePath: string,
): Promise<void> {
  store = createJsonFileStore<RemotePartitionIndex>(
    filePath,
    EMPTY_INDEX,
    (value) => indexSchema.safeParse(value).data ?? EMPTY_INDEX,
  );
  persisted = (await store.load()).entries;
}

export function setRemotePartitionRemovalHook(
  hook: (partition: string) => Promise<void>,
): void {
  beforeRemove = hook;
}

export function isRemotePartition(partition: string): boolean {
  return (
    partition.startsWith(PERSISTED_PREFIX) ||
    partition.startsWith(IN_MEMORY_PREFIX)
  );
}

export function isRemoteIsolatedPartition(partition: string): boolean {
  return partition.startsWith(REMOTE_ISOLATED_PARTITION_PREFIX);
}

/**
 * Per-session in-memory partition for an `isolated` session whose home is a
 * remote computer. Not persisted and never written to the remote partition
 * index.
 */
export function remoteIsolatedPartitionFor(
  userId: string,
  hostId: string,
  sessionId: string,
): string {
  const digest = createHash("sha256")
    .update(userId)
    .update("\0")
    .update(hostId)
    .update("\0")
    .update(sessionId)
    .digest("hex")
    .slice(0, 32);
  return `${REMOTE_ISOLATED_PARTITION_PREFIX}${digest}`;
}

/**
 * The partition for one (account, computer). Hashed, so neither id is written
 * into a directory name under the app's profile folder.
 */
export function remotePartitionFor(userId: string, hostId: string): string {
  const digest = createHash("sha256")
    .update(userId)
    .update("\0")
    .update(hostId)
    .digest("hex")
    .slice(0, 32);
  return isBrowserSavedLoginsEnabled()
    ? `${PERSISTED_PREFIX}${digest}`
    : `${IN_MEMORY_PREFIX}${digest}`;
}

/**
 * Records a partition before it is first opened. A persisted one is on disk
 * in the index once this resolves; an in-memory one is remembered for this
 * run only.
 */
export function recordRemotePartition(
  entry: RemotePartitionEntry,
): Promise<void> {
  if (!entry.partition.startsWith(PERSISTED_PREFIX)) {
    inMemory.set(entry.partition, entry);
    return Promise.resolve();
  }
  const run = storeChain.then(() => recordNow(entry));
  storeChain = run.catch(() => undefined);
  return run;
}

async function recordNow(entry: RemotePartitionEntry): Promise<void> {
  const known = persisted.find((item) => item.partition === entry.partition);
  if (known !== undefined) {
    if (entry.mode === undefined || known.mode === entry.mode) return;
    if (store === null) {
      throw new Error("remote partition store is not initialised");
    }
    const next = persisted.map((item) =>
      item.partition === entry.partition ? { ...item, mode: entry.mode } : item,
    );
    await store.saveStrict({ entries: next });
    persisted = next;
    return;
  }
  if (store === null) {
    throw new Error("remote partition store is not initialised");
  }
  const next = [...persisted, entry];
  await store.saveStrict({ entries: next });
  persisted = next;
}

/**
 * Last egress mode recorded for `partition`, or `null` for an unseen
 * partition or a Step 2 disk entry created before mode tracking existed.
 */
export function recordedRemotePartitionMode(
  partition: string,
): RemoteEgressMode | null {
  if (!partition.startsWith(PERSISTED_PREFIX)) {
    return inMemory.get(partition)?.mode ?? null;
  }
  return persisted.find((entry) => entry.partition === partition)?.mode ?? null;
}

/** Persists `mode` on an already-recorded partition entry. */
export function setRemotePartitionMode(
  partition: string,
  mode: RemoteEgressMode,
): Promise<void> {
  if (!partition.startsWith(PERSISTED_PREFIX)) {
    const existing = inMemory.get(partition);
    if (existing !== undefined) {
      inMemory.set(partition, { ...existing, mode });
    }
    return Promise.resolve();
  }
  const run = storeChain.then(() => setModeNow(partition, mode));
  storeChain = run.catch(() => undefined);
  return run;
}

async function setModeNow(
  partition: string,
  mode: RemoteEgressMode,
): Promise<void> {
  const existing = persisted.find((entry) => entry.partition === partition);
  if (existing === undefined || existing.mode === mode) return;
  if (store === null) {
    throw new Error("remote partition store is not initialised");
  }
  const next = persisted.map((entry) =>
    entry.partition === partition ? { ...entry, mode } : entry,
  );
  await store.saveStrict({ entries: next });
  persisted = next;
}

/** Every remote partition of one account this Mac holds, on disk or in memory. */
export function remotePartitionsOfUser(userId: string): readonly string[] {
  return [...persisted, ...inMemory.values()]
    .filter((entry) => entry.userId === userId)
    .map((entry) => entry.partition);
}

/**
 * Removes every remote partition `select` names: its guests and network go
 * first (the hook), then its storage, then its index row, which is on disk
 * when this resolves.
 *
 * Every selected partition is attempted, whatever the ones before it did, and
 * the first failure is re-thrown at the end; a partition whose clear failed
 * keeps its row, so the next removal tries it again.
 */
export function removeRemotePartitions(
  select: (entry: RemotePartitionEntry) => boolean,
): Promise<void> {
  const run = storeChain.then(() => removeNow(select));
  storeChain = run.catch(() => undefined);
  return run;
}

async function removeNow(
  select: (entry: RemotePartitionEntry) => boolean,
): Promise<void> {
  const chosen = [...persisted, ...inMemory.values()].filter(select);
  if (chosen.length === 0) return;
  let failure: { readonly error: unknown } | null = null;
  const removed = new Set<string>();
  for (const entry of chosen) {
    try {
      await beforeRemove(entry.partition);
      const partitionSession = session.fromPartition(entry.partition);
      await partitionSession.clearStorageData();
      await partitionSession.clearCache();
      removed.add(entry.partition);
    } catch (error) {
      failure ??= { error };
      log.warn("[remote-network] partition removal failed", {
        partition: entry.partition,
        error: describeLogError(error),
      });
    }
  }
  for (const partition of removed) inMemory.delete(partition);
  const next = persisted.filter((entry) => !removed.has(entry.partition));
  if (next.length !== persisted.length) {
    if (store === null) {
      throw new Error("remote partition store is not initialised");
    }
    await store.saveStrict({ entries: next });
    persisted = next;
  }
  log.info("[remote-network] removed remote partitions", {
    partitions: [...removed],
  });
  if (failure !== null) throw failure.error;
}
