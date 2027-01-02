import { app, session } from "electron";
import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile, rename } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import {
  browserCookieKeySchema,
  browserRemovedCookieKeySchema,
  type BrowserRemotePartitionCookiesDelta,
  type BrowserRemovedCookieKey,
  type BrowserStorageCookie,
} from "@traycer/protocol/host/browser/contracts";
import { describeLogError, log } from "../../app/logger";
import {
  createJsonFileStore,
  type StrictJsonFileStore,
} from "../../app/json-file-store";
import { isBrowserSavedLoginsEnabled } from "../storage/browser-saved-logins";
import { cookieKeyId } from "../storage/browser-storage-state";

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
/** A damaged index is kept beside the index as `<index>.damaged-<ms>`. */
const DAMAGED_INDEX_INFIX = ".damaged-";
/** Appended to a kept damaged index once the partitions it lost are swept. */
const SWEPT_SUFFIX = ".swept";
const PERSISTED_PREFIX = "persist:traycer-remote-";
const IN_MEMORY_PREFIX = "traycer-remote-mem-";
const REMOTE_ISOLATED_PARTITION_PREFIX = `${IN_MEMORY_PREFIX}isolated-`;
/**
 * Distinct pending removals kept per home while it is unreachable: far more
 * cookies than one browser profile holds, so in practice none is ever
 * dropped. Past it the oldest go first, and the attach snapshot does not
 * delete by absence, so a dropped removal would come back at the home.
 */
export const MAX_PENDING_REMOTE_REMOVALS = 16_384;
/** Removed keys per replayed delta frame, so no single frame grows with the queue. */
export const PENDING_REMOVAL_DELTA_BATCH = 500;

// The released row shape: a desktop older than `browser.sessions@2.7` reads
// these rows strictly, so the value digest a removal names is kept apart (see
// REMOVAL_DIGESTS_FILE_NAME).
const pendingRemovalSchema = z.strictObject({
  domain: z.string().min(1),
  key: browserCookieKeySchema,
  capturedAt: z.number(),
});
type PendingRemotePartitionRemoval = z.infer<typeof pendingRemovalSchema>;
/**
 * A pending removal with the values it names, as the two files hold them:
 * `null` names no value, so it ends any copy of its key.
 */
interface PendingRemovalCopy {
  readonly removal: PendingRemotePartitionRemoval;
  readonly valueDigests: readonly string[] | null;
}

/**
 * The value digest each pending removal names (`browser.sessions@2.7`), kept
 * beside the index rather than in its rows. A desktop older than 2.7 reads
 * the index strictly: a row with a field it does not know is unreadable, and
 * an unreadable row costs that home's sign-ins on this Mac. It never reads
 * this file. A row with no digest here names no value, as every removal did
 * before 2.7, so a lost or stale file only makes a removal unconditional.
 * Keyed by {@link pendingRemovalDigestId}.
 */
const REMOVAL_DIGESTS_FILE_NAME =
  "browser-remote-partition-removal-digests.json";
const removalDigestsSchema = z.strictObject({
  /**
   * The values a row names: one as a string, as a desktop before lists wrote
   * and still reads, or several as a list, when one window ended several
   * copies of its key (a rotation and a sign-out).
   */
  digests: z.record(z.string(), z.union([z.string(), z.array(z.string())])),
});
type RemovalDigests = z.infer<typeof removalDigestsSchema>;
const EMPTY_REMOVAL_DIGESTS: RemovalDigests = { digests: {} };

/**
 * The removals this desktop named and sent a home on `browser.sessions@2.7`,
 * each kept until that home answers `remotePartitionRemovalApplied` for it:
 * only the answer proves the home's slice holds it. Kept apart from the
 * index, which an older desktop reads strictly. Keys and value digests only;
 * no cookie value is kept.
 *
 * Losing or corrupting this file fails open: a removal it held is not sent
 * again, and no longer holds back a sign-in its home sends for that site.
 */
const UNANSWERED_REMOVALS_FILE_NAME =
  "browser-remote-partition-unanswered-removals.json";
/**
 * Unanswered removals kept per home. A newer removal of a copy of a key (the
 * same value, or any when it names none) retires an older one's claim on that
 * copy, and a removal naming no copy it still claims goes, so only removals
 * of distinct copies count. Past it the oldest goes first.
 */
const MAX_UNANSWERED_REMOTE_REMOVALS = 1_024;
const unansweredRemovalSchema = z.strictObject({
  userId: z.string().min(1),
  hostId: z.string().min(1),
  removalId: z.string().min(1),
  domain: z.string().min(1),
  removedKeys: z.array(browserRemovedCookieKeySchema),
  capturedAt: z.number(),
});
type UnansweredRemoval = z.infer<typeof unansweredRemovalSchema>;
const unansweredRemovalsSchema = z.strictObject({
  removals: z.array(unansweredRemovalSchema),
});
type UnansweredRemovals = z.infer<typeof unansweredRemovalsSchema>;
const EMPTY_UNANSWERED_REMOVALS: UnansweredRemovals = { removals: [] };

/**
 * This desktop install's id, named on every Remove all it sends a home on
 * `browser.sessions@2.7` (`writerId`), so the home keeps each desktop's
 * Remove all apart. Minted once, the same for every home and window, and
 * kept across restarts; Clear local app state mints a new one. A lost or
 * unreadable file mints a new one too, which can only make a Remove all sent
 * again apply again.
 */
const WRITER_FILE_NAME = "browser-remote-partition-writer.json";
const writerSchema = z.strictObject({
  writerId: z.string().min(1).nullable(),
});
type Writer = z.infer<typeof writerSchema>;
const NO_WRITER: Writer = { writerId: null };

/**
 * When a complete read of the account's machines first lacked the machine a
 * persisted partition belongs to, by partition. Kept apart from the index,
 * whose rows an older desktop reads strictly. A lost or unreadable file starts
 * the wait again.
 */
const MISSING_MACHINES_FILE_NAME =
  "browser-remote-partition-missing-machines.json";
const missingMachinesSchema = z.strictObject({
  missingSince: z.record(z.string(), z.number()),
});
type MissingMachines = z.infer<typeof missingMachinesSchema>;
const NO_MISSING_MACHINES: MissingMachines = { missingSince: {} };
/**
 * A computer that is signed out or has been off for two weeks leaves the list
 * and can come back, so its profile outlives its row by this much.
 */
const GONE_MACHINE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

const indexEntrySchema = z.strictObject({
  userId: z.string().min(1),
  hostId: z.string().min(1),
  partition: z.string().startsWith(PERSISTED_PREFIX),
  pendingForgetAt: z.number().nullable().default(null),
  pendingRemovals: z.array(pendingRemovalSchema).default([]),
});
const indexSchema = z.strictObject({
  entries: z.array(indexEntrySchema),
});
/** The index's outer shape, with each row left to be checked on its own. */
const indexEnvelopeSchema = z.strictObject({
  entries: z.array(z.unknown()),
});
type RemotePartitionIndex = z.infer<typeof indexSchema>;
/**
 * A persisted partition's directory under the profile's `Partitions`, named
 * by {@link remotePartitionFor} without its `persist:` prefix.
 */
const PERSISTED_PARTITION_DIRECTORY = /^traycer-remote-[0-9a-f]{32}$/;
export type RemotePartitionEntry = RemotePartitionIndex["entries"][number];

export interface RemotePartitionRecordInput {
  readonly userId: string;
  readonly hostId: string;
  readonly partition: string;
}

export interface PendingRemotePartitionWriteBack {
  readonly partition: string;
  readonly pendingForgetAt: number | null;
  readonly pendingRemovalDeltas: readonly BrowserRemotePartitionCookiesDelta[];
}

const EMPTY_INDEX: RemotePartitionIndex = { entries: [] };

let store: StrictJsonFileStore<RemotePartitionIndex> | null = null;
let persisted: readonly RemotePartitionEntry[] = [];
let digestStore: StrictJsonFileStore<RemovalDigests> | null = null;
/** Every pending row's digests, as {@link REMOVAL_DIGESTS_FILE_NAME} holds them. */
let removalDigests: ReadonlyMap<string, readonly string[]> = new Map();
let unansweredStore: StrictJsonFileStore<UnansweredRemovals> | null = null;
/** Oldest first, as {@link UNANSWERED_REMOVALS_FILE_NAME} holds them. */
let unanswered: readonly UnansweredRemoval[] = [];
let missingStore: StrictJsonFileStore<MissingMachines> | null = null;
let missingSince: ReadonlyMap<string, number> = new Map();
let writerStore: StrictJsonFileStore<Writer> | null = null;
let writerId: string | null = null;
/** In-memory partitions opened this run: nothing on disk, so no index row. */
const inMemory = new Map<string, RemotePartitionEntry>();
/**
 * In-memory partitions whose clear has started and not yet succeeded: what
 * they hold is from before the removal, so no tab may be placed on one.
 */
const inMemoryOwingClear = new Set<string>();
/**
 * Runs before a partition's data is cleared: the network module closes its
 * guests, its sockets and its listener there, so nothing is still using the
 * partition when its storage goes.
 */
let beforeRemove: (partition: string) => Promise<void> = async () => {};
let afterWipe: () => void = () => {};
/** One index change at a time, so concurrent writes and removals never clobber each other. */
let storeChain: Promise<void> = Promise.resolve();
/**
 * Set while a damaged index may have left partitions on disk that no row
 * names: from this run's load, or from a kept damaged index an earlier run
 * did not sweep for. See {@link removeRemotePartitions}.
 */
let owedSweep: { readonly indexPath: string } | null = null;

export function browserRemotePartitionsFilePath(): string {
  return join(app.getPath("userData"), REMOTE_PARTITION_FILE_NAME);
}

/**
 * `on-ready`, beside the saved-logins pref the names depend on.
 *
 * Every row that still reads is kept. An index that cannot be read whole (a
 * read error, broken JSON, a row that no longer parses) is moved aside
 * before anything can write over it, and the rows recovered from it are
 * written to a new one at once. The partitions its lost rows named are left
 * on disk untracked, and a sweep for them is owed until a removal clears
 * them all (see {@link removeRemotePartitions}), across restarts.
 */
export async function initRemotePartitionStore(
  filePath: string,
): Promise<void> {
  store = createJsonFileStore<RemotePartitionIndex>(
    filePath,
    EMPTY_INDEX,
    (value) => indexSchema.safeParse(value).data ?? EMPTY_INDEX,
  );
  digestStore = createJsonFileStore<RemovalDigests>(
    join(dirname(filePath), REMOVAL_DIGESTS_FILE_NAME),
    EMPTY_REMOVAL_DIGESTS,
    (value) =>
      removalDigestsSchema.safeParse(value).data ?? EMPTY_REMOVAL_DIGESTS,
  );
  removalDigests = new Map(
    Object.entries((await digestStore.load()).digests).map(([id, digests]) => [
      id,
      typeof digests === "string" ? [digests] : digests,
    ]),
  );
  unansweredStore = createJsonFileStore<UnansweredRemovals>(
    join(dirname(filePath), UNANSWERED_REMOVALS_FILE_NAME),
    EMPTY_UNANSWERED_REMOVALS,
    (value) =>
      unansweredRemovalsSchema.safeParse(value).data ??
      EMPTY_UNANSWERED_REMOVALS,
  );
  unanswered = (await unansweredStore.load()).removals;
  missingStore = createJsonFileStore<MissingMachines>(
    join(dirname(filePath), MISSING_MACHINES_FILE_NAME),
    NO_MISSING_MACHINES,
    (value) =>
      missingMachinesSchema.safeParse(value).data ?? NO_MISSING_MACHINES,
  );
  missingSince = new Map(
    Object.entries((await missingStore.load()).missingSince),
  );
  writerStore = createJsonFileStore<Writer>(
    join(dirname(filePath), WRITER_FILE_NAME),
    NO_WRITER,
    (value) => writerSchema.safeParse(value).data ?? NO_WRITER,
  );
  writerId =
    (await writerStore.load()).writerId ?? (await mintWriterId(writerStore));
  const read = await readIndexRows(filePath);
  persisted = read.entries;
  if (read.damaged && (await setDamagedIndexAside(filePath))) {
    try {
      await store.saveStrict({ entries: [...persisted] });
    } catch (error) {
      log.warn("[remote-network] recovered partition index not written", {
        error: describeLogError(error),
      });
    }
  }
  owedSweep =
    read.damaged || (await unsweptDamagedIndexes(filePath)).length > 0
      ? { indexPath: filePath }
      : null;
}

async function readIndexRows(filePath: string): Promise<{
  readonly entries: readonly RemotePartitionEntry[];
  readonly damaged: boolean;
}> {
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    if (!missing) {
      log.warn("[remote-network] partition index unreadable", {
        error: describeLogError(error),
      });
    }
    return { entries: [], damaged: !missing };
  }
  let envelope: z.infer<typeof indexEnvelopeSchema>;
  try {
    envelope = indexEnvelopeSchema.parse(JSON.parse(text));
  } catch (error) {
    log.warn("[remote-network] partition index unparseable", {
      error: describeLogError(error),
    });
    return { entries: [], damaged: true };
  }
  const entries: RemotePartitionEntry[] = [];
  let dropped = 0;
  for (const row of envelope.entries) {
    const parsed = indexEntrySchema.safeParse(row);
    if (parsed.success) entries.push(parsed.data);
    else dropped += 1;
  }
  if (dropped > 0) {
    log.warn("[remote-network] partition index rows unreadable", {
      dropped,
      kept: entries.length,
    });
  }
  return { entries, damaged: dropped > 0 };
}

/** Kept in memory when it cannot be written, so this run still names one desktop. */
async function mintWriterId(
  target: StrictJsonFileStore<Writer>,
): Promise<string> {
  const minted = randomUUID();
  try {
    await target.saveStrict({ writerId: minted });
  } catch (error) {
    log.warn("[remote-network] desktop writer id not written", {
      error: describeLogError(error),
    });
  }
  return minted;
}

/** This desktop install's id, named on every Remove all it sends a home. */
export function remotePartitionWriterId(): string {
  if (writerId === null) {
    throw new Error("remote partition store is not initialised");
  }
  return writerId;
}

/** Clear local app state: this desktop names itself anew to every home. */
export async function renewRemotePartitionWriterId(): Promise<void> {
  if (writerStore === null) {
    throw new Error("remote partition store is not initialised");
  }
  writerId = await mintWriterId(writerStore);
}

/** Keeps the damaged index for diagnosis; answers whether it was moved. */
async function setDamagedIndexAside(filePath: string): Promise<boolean> {
  try {
    await rename(filePath, `${filePath}${DAMAGED_INDEX_INFIX}${Date.now()}`);
    return true;
  } catch (error) {
    log.warn("[remote-network] damaged partition index not set aside", {
      error: describeLogError(error),
    });
    return false;
  }
}

/** The kept damaged indexes whose lost partitions have not been swept. */
async function unsweptDamagedIndexes(
  indexPath: string,
): Promise<readonly string[]> {
  const directory = dirname(indexPath);
  const prefix = `${basename(indexPath)}${DAMAGED_INDEX_INFIX}`;
  let names: string[];
  try {
    names = await readdir(directory);
  } catch (error) {
    log.warn("[remote-network] partition index directory unreadable", {
      error: describeLogError(error),
    });
    return [];
  }
  return names
    .filter((name) => name.startsWith(prefix) && !name.endsWith(SWEPT_SUFFIX))
    .map((name) => join(directory, name));
}

/** Nothing a damaged index lost is left on disk: no sweep is owed, now or after a restart. */
async function settleOwedSweep(indexPath: string): Promise<void> {
  owedSweep = null;
  for (const path of await unsweptDamagedIndexes(indexPath)) {
    try {
      await rename(path, `${path}${SWEPT_SUFFIX}`);
    } catch (error) {
      log.warn("[remote-network] damaged partition index not marked swept", {
        error: describeLogError(error),
      });
    }
  }
}

export function setRemotePartitionRemovalHook(
  hook: (partition: string) => Promise<void>,
): void {
  beforeRemove = hook;
}

/**
 * Runs once a removal has attempted every partition it chose, before its index
 * write: each wiped partition's data is gone by then, whatever another one did.
 */
export function setRemotePartitionsWipedHook(hook: () => void): void {
  afterWipe = hook;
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

export function isPersistedRemotePartition(partition: string): boolean {
  return partition.startsWith(PERSISTED_PREFIX);
}

/** See {@link removeRemotePartitions}. */
export function remotePartitionOwesClear(partition: string): boolean {
  return inMemoryOwingClear.has(partition);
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

function runSerialized<T>(action: () => Promise<T>): Promise<T> {
  const run = storeChain.then(action);
  storeChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** One pending row as both files name it: partition, domain, key and time. */
function pendingRemovalDigestId(
  partition: string,
  removal: PendingRemotePartitionRemoval,
): string {
  return [
    partition,
    removal.domain,
    cookieKeyId(removal.key),
    String(removal.capturedAt),
  ].join("\u0000");
}

/**
 * Writes the digests of the rows the index now holds, with `recorded` for rows
 * just recorded (`null` for one that names no value), and drops every other.
 * After the index, and best-effort: a digest that fails to reach disk leaves
 * its removal naming no value after a restart, never a removal lost.
 */
async function writeRemovalDigests(
  recorded: ReadonlyMap<string, readonly string[] | null>,
): Promise<void> {
  const live = new Set(
    persisted.flatMap((entry) =>
      entry.pendingRemovals.map((removal) =>
        pendingRemovalDigestId(entry.partition, removal),
      ),
    ),
  );
  const next = new Map(removalDigests);
  for (const [id, digests] of recorded) {
    if (digests === null) next.delete(id);
    else next.set(id, digests);
  }
  removalDigests = new Map([...next].filter(([id]) => live.has(id)));
  if (digestStore === null) return;
  try {
    await digestStore.saveStrict({
      digests: Object.fromEntries(
        [...removalDigests].map(([id, digests]) => [
          id,
          digests.length === 1 && digests[0] !== undefined
            ? digests[0]
            : [...digests],
        ]),
      ),
    });
  } catch (error) {
    log.warn("[remote-network] pending removal digests not written", {
      error: describeLogError(error),
    });
  }
}

function emptyEntry(entry: RemotePartitionRecordInput): RemotePartitionEntry {
  return {
    userId: entry.userId,
    hostId: entry.hostId,
    partition: entry.partition,
    pendingForgetAt: null,
    pendingRemovals: [],
  };
}

/**
 * Records a partition before it is first opened. A persisted one is on disk
 * in the index once this resolves; an in-memory one is remembered for this
 * run only.
 */
export function recordRemotePartition(
  entry: RemotePartitionRecordInput,
): Promise<void> {
  if (!entry.partition.startsWith(PERSISTED_PREFIX)) {
    inMemory.set(entry.partition, emptyEntry(entry));
    return Promise.resolve();
  }
  return runSerialized(() => recordNow(emptyEntry(entry)));
}

async function recordNow(entry: RemotePartitionEntry): Promise<void> {
  if (persisted.some((known) => known.partition === entry.partition)) return;
  if (store === null) {
    throw new Error("remote partition store is not initialised");
  }
  const next = [...persisted, entry];
  await store.saveStrict({ entries: next });
  persisted = next;
}

/** Every remote partition entry of one account this Mac holds, on disk or in memory. */
export function remotePartitionEntriesOfUser(
  userId: string,
): readonly RemotePartitionEntry[] {
  return [...persisted, ...inMemory.values()].filter(
    (entry) => entry.userId === userId,
  );
}

/** Every remote partition of one account this Mac holds, on disk or in memory. */
export function remotePartitionsOfUser(userId: string): readonly string[] {
  return remotePartitionEntriesOfUser(userId).map((entry) => entry.partition);
}

export function remotePartitionEntryFor(
  userId: string,
  hostId: string,
): RemotePartitionEntry | null {
  return (
    persisted.find(
      (entry) => entry.userId === userId && entry.hostId === hostId,
    ) ?? null
  );
}

/**
 * Queues a pending forget for `(userId, hostId)` across disconnects/restarts,
 * before it is first sent. It stays pending until the home answers
 * `remotePartitionForgetApplied` for it: a frame written to a held stream is
 * discarded if the session is rebuilt instead of resumed, so only the answer
 * proves the home holds it. Supersedes any earlier individual pending cookie
 * removals for that home.
 */
export function recordPendingRemotePartitionForget(
  userId: string,
  hostId: string,
  forgottenAt: number,
): Promise<void> {
  return runSerialized(async () => {
    const index = persisted.findIndex(
      (entry) => entry.userId === userId && entry.hostId === hostId,
    );
    if (index < 0) return;
    const existing = persisted[index];
    if (existing === undefined) return;
    if (store === null) {
      throw new Error("remote partition store is not initialised");
    }
    const nextForgetAt =
      existing.pendingForgetAt === null
        ? forgottenAt
        : Math.max(existing.pendingForgetAt, forgottenAt);
    const updated: RemotePartitionEntry = {
      ...existing,
      pendingForgetAt: nextForgetAt,
      pendingRemovals: [],
    };
    const next = persisted.map((entry, idx) =>
      idx === index ? updated : entry,
    );
    await store.saveStrict({ entries: next });
    persisted = next;
    await writeRemovalDigests(new Map());
  });
}

/**
 * The home answered `remotePartitionForgetApplied` for `forgottenAt`: its
 * slice holds that forget, so a pending forget no newer than it is retired. A
 * newer one recorded meanwhile stays pending and is sent at the next attach.
 */
export function acknowledgeRemotePartitionForget(
  userId: string,
  hostId: string,
  forgottenAt: number,
): Promise<void> {
  return runSerialized(async () => {
    const index = persisted.findIndex(
      (entry) => entry.userId === userId && entry.hostId === hostId,
    );
    if (index < 0) return;
    const existing = persisted[index];
    if (existing === undefined) return;
    if (
      existing.pendingForgetAt === null ||
      existing.pendingForgetAt > forgottenAt
    ) {
      return;
    }
    if (store === null) {
      throw new Error("remote partition store is not initialised");
    }
    const updated: RemotePartitionEntry = {
      ...existing,
      pendingForgetAt: null,
    };
    const next = persisted.map((entry, idx) =>
      idx === index ? updated : entry,
    );
    await store.saveStrict({ entries: next });
    persisted = next;
  });
}

/**
 * Each removal handed to {@link recordPendingRemotePartitionRemovals} whose
 * write has not settled: the queue's writes wait on each other, and
 * `persisted` holds it only once its own has run.
 */
const queuingRemovals = new Set<{
  readonly userId: string;
  readonly hostId: string;
  readonly site: string;
}>();

/**
 * The sites of `(userId, hostId)`'s partition with a removal waiting for a
 * connection to carry it home: queued, or on its way into the queue.
 */
export function pendingRemotePartitionRemovalSites(
  userId: string,
  hostId: string,
): readonly string[] {
  const sites = new Set<string>();
  for (const queuing of queuingRemovals) {
    if (queuing.userId === userId && queuing.hostId === hostId) {
      sites.add(queuing.site);
    }
  }
  const entry = persisted.find(
    (candidate) => candidate.userId === userId && candidate.hostId === hostId,
  );
  for (const removal of entry?.pendingRemovals ?? []) sites.add(removal.domain);
  return [...sites];
}

/**
 * Records pending cookie removals for a persisted remote partition while no
 * live write-back stream can carry them, and prunes any pending removal whose
 * key reappeared in `presentCookies`.
 */
export function recordPendingRemotePartitionRemovals(input: {
  readonly userId: string;
  readonly hostId: string;
  readonly domain: string;
  readonly removedKeys: readonly BrowserRemovedCookieKey[];
  readonly presentCookies: readonly BrowserStorageCookie[];
  readonly capturedAt: number;
}): Promise<void> {
  const recorded = runSerialized(async () => {
    const index = persisted.findIndex(
      (entry) => entry.userId === input.userId && entry.hostId === input.hostId,
    );
    if (index < 0) return;
    const existing = persisted[index];
    if (existing === undefined) return;
    if (
      existing.pendingRemovals.length === 0 &&
      input.removedKeys.length === 0
    ) {
      return;
    }
    const presentIds = new Set(
      input.presentCookies.map((cookie) => cookieKeyId(cookie)),
    );
    // The pending removals of each key, each with the value it names.
    const pendingByKey = new Map<string, PendingRemovalCopy[]>();
    let pruned = false;
    for (const item of existing.pendingRemovals) {
      const id = cookieKeyId(item.key);
      if (
        item.domain === input.domain &&
        presentIds.has(id) &&
        item.capturedAt <= input.capturedAt
      ) {
        pruned = true;
        continue;
      }
      const keyId = `${item.domain}\u0000${id}`;
      pendingByKey.set(keyId, [
        ...(pendingByKey.get(keyId) ?? []),
        {
          removal: item,
          valueDigests:
            removalDigests.get(
              pendingRemovalDigestId(existing.partition, item),
            ) ?? null,
        },
      ]);
    }
    let added = false;
    const recordedDigests = new Map<string, readonly string[] | null>();
    for (const { valueDigest, ...key } of input.removedKeys) {
      const id = cookieKeyId(key);
      if (presentIds.has(id)) continue;
      const keyId = `${input.domain}\u0000${id}`;
      const priors = pendingByKey.get(keyId) ?? [];
      // A removal ends one copy of its key, or any copy when it names no
      // value. It takes over the pending removals of the copies it also ends,
      // and their time, and leaves every other copy's: the home may still hold
      // that one. One row per key per time, so a row at the time it lands on
      // keeps every value both name; a row naming no value still names none.
      // Never collapsed to no value: a home whose own page wrote another copy
      // since keeps it.
      const remaining = (
        prior: PendingRemovalCopy,
      ): readonly string[] | null => {
        if (valueDigest === null) return [];
        if (prior.valueDigests === null) return null;
        return prior.valueDigests.filter((digest) => digest !== valueDigest);
      };
      let capturedAt = input.capturedAt;
      for (const prior of priors) {
        if (
          valueDigest === null ||
          (prior.valueDigests?.includes(valueDigest) ?? false)
        ) {
          capturedAt = Math.max(capturedAt, prior.removal.capturedAt);
        }
      }
      let valueDigests: readonly string[] | null =
        valueDigest === null ? null : [valueDigest];
      const kept: PendingRemovalCopy[] = [];
      for (const prior of priors) {
        const rest = remaining(prior);
        if (rest !== null && rest.length === 0) continue;
        if (prior.removal.capturedAt === capturedAt) {
          valueDigests =
            rest === null || valueDigests === null
              ? null
              : [...new Set([...valueDigests, ...rest])];
          continue;
        }
        kept.push({ removal: prior.removal, valueDigests: rest });
      }
      const removal = { domain: input.domain, key, capturedAt };
      const copies = [...kept, { removal, valueDigests }];
      pendingByKey.set(keyId, copies);
      for (const copy of copies) {
        recordedDigests.set(
          pendingRemovalDigestId(existing.partition, copy.removal),
          copy.valueDigests,
        );
      }
      added = true;
    }
    if (!pruned && !added) return;
    if (store === null) {
      throw new Error("remote partition store is not initialised");
    }
    const sorted = [...pendingByKey.values()]
      .flatMap((entries) => entries.map((entry) => entry.removal))
      .sort(
        (a, b) =>
          a.capturedAt - b.capturedAt || a.domain.localeCompare(b.domain),
      );
    const capped =
      sorted.length > MAX_PENDING_REMOTE_REMOVALS
        ? sorted.slice(sorted.length - MAX_PENDING_REMOTE_REMOVALS)
        : sorted;
    const updated: RemotePartitionEntry = {
      ...existing,
      pendingRemovals: capped,
    };
    const next = persisted.map((entry, idx) =>
      idx === index ? updated : entry,
    );
    await store.saveStrict({ entries: next });
    persisted = next;
    await writeRemovalDigests(recordedDigests);
  });
  if (input.removedKeys.length === 0) return recorded;
  const queuing = {
    userId: input.userId,
    hostId: input.hostId,
    site: input.domain,
  };
  queuingRemovals.add(queuing);
  return recorded.finally(() => {
    queuingRemovals.delete(queuing);
  });
}

function groupPendingRemovalsByDomain(
  partition: string,
  removals: readonly PendingRemotePartitionRemoval[],
): readonly BrowserRemotePartitionCookiesDelta[] {
  const buckets = new Map<
    string,
    {
      readonly domain: string;
      readonly capturedAt: number;
      readonly removedKeys: BrowserRemovedCookieKey[];
    }
  >();
  for (const item of removals) {
    const key = `${item.domain}\u0000${item.capturedAt}`;
    // One removal per value the row names, or one naming none.
    const digests: readonly (string | null)[] = removalDigests.get(
      pendingRemovalDigestId(partition, item),
    ) ?? [null];
    const removedKeys = digests.map((valueDigest): BrowserRemovedCookieKey => ({
      ...item.key,
      valueDigest,
    }));
    const existing = buckets.get(key);
    if (existing === undefined) {
      buckets.set(key, {
        domain: item.domain,
        capturedAt: item.capturedAt,
        removedKeys,
      });
    } else {
      existing.removedKeys.push(...removedKeys);
    }
  }
  return [...buckets.values()]
    .sort(
      (a, b) => a.capturedAt - b.capturedAt || a.domain.localeCompare(b.domain),
    )
    .flatMap((bucket) => {
      const deltas: BrowserRemotePartitionCookiesDelta[] = [];
      for (
        let start = 0;
        start < bucket.removedKeys.length;
        start += PENDING_REMOVAL_DELTA_BATCH
      ) {
        deltas.push({
          domain: bucket.domain,
          cookies: [],
          removedKeys: bucket.removedKeys.slice(
            start,
            start + PENDING_REMOVAL_DELTA_BATCH,
          ),
          capturedAt: bucket.capturedAt,
          removalId: null,
        });
      }
      return deltas;
    });
}

/**
 * Serializes delivery of any persisted pending forget and removal deltas for
 * `(userId, hostId)`. The removals are cleared from disk only when `send`
 * returns `true`; the forget stays until the home acknowledges it (see
 * {@link acknowledgeRemotePartitionForget}), so it is sent again at every
 * attach until then.
 */
export function flushPendingRemotePartitionWriteBack(
  userId: string,
  hostId: string,
  send: (pending: PendingRemotePartitionWriteBack) => boolean,
): Promise<boolean> {
  return runSerialized(async () => {
    const index = persisted.findIndex(
      (entry) => entry.userId === userId && entry.hostId === hostId,
    );
    if (index < 0) return true;
    const existing = persisted[index];
    if (existing === undefined) return true;
    const pendingRemovalDeltas = groupPendingRemovalsByDomain(
      existing.partition,
      existing.pendingRemovals,
    );
    if (
      existing.pendingForgetAt === null &&
      pendingRemovalDeltas.length === 0
    ) {
      return true;
    }
    const sent = send({
      partition: existing.partition,
      pendingForgetAt: existing.pendingForgetAt,
      pendingRemovalDeltas,
    });
    if (!sent) return false;
    if (existing.pendingRemovals.length === 0) return true;
    if (store === null) {
      throw new Error("remote partition store is not initialised");
    }
    const updated: RemotePartitionEntry = {
      ...existing,
      pendingRemovals: [],
    };
    const next = persisted.map((entry, idx) =>
      idx === index ? updated : entry,
    );
    await store.saveStrict({ entries: next });
    persisted = next;
    await writeRemovalDigests(new Map());
    return true;
  });
}

function isOfHome(
  removal: UnansweredRemoval,
  userId: string,
  hostId: string,
): boolean {
  return removal.userId === userId && removal.hostId === hostId;
}

function saveUnansweredRemovals(): Promise<void> {
  return runSerialized(async () => {
    if (unansweredStore === null) {
      throw new Error("remote partition store is not initialised");
    }
    await unansweredStore.saveStrict({ removals: [...unanswered] });
  });
}

/**
 * A removal just sent to `(userId, hostId)` under `removalId`. It is held at
 * once, so the next read of {@link unansweredRemotePartitionRemovals} names
 * it, and is on disk once this resolves.
 */
export function recordUnansweredRemotePartitionRemoval(input: {
  readonly userId: string;
  readonly hostId: string;
  readonly removalId: string;
  readonly delta: BrowserRemotePartitionCookiesDelta;
}): Promise<void> {
  const { userId, hostId, removalId, delta } = input;
  // The values this removal names per key; `null` names none, so ends any.
  const renamed = new Map<string, Set<string | null>>();
  for (const key of delta.removedKeys) {
    const id = cookieKeyId(key);
    const values = renamed.get(id) ?? new Set<string | null>();
    values.add(key.valueDigest);
    renamed.set(id, values);
  }
  // An older removal keeps its claim on a copy this one does not end.
  const endsCopyOf = (key: BrowserRemovedCookieKey): boolean => {
    const values = renamed.get(cookieKeyId(key));
    return (
      values !== undefined && (values.has(null) || values.has(key.valueDigest))
    );
  };
  const narrowed = unanswered.flatMap((removal) => {
    if (!isOfHome(removal, userId, hostId)) return [removal];
    const removedKeys = removal.removedKeys.filter((key) => !endsCopyOf(key));
    if (removedKeys.length === removal.removedKeys.length) return [removal];
    return removedKeys.length === 0 ? [] : [{ ...removal, removedKeys }];
  });
  const ofHome = narrowed.filter((removal) =>
    isOfHome(removal, userId, hostId),
  );
  const overflow = ofHome.length + 1 - MAX_UNANSWERED_REMOTE_REMOVALS;
  const dropped = new Set(overflow > 0 ? ofHome.slice(0, overflow) : []);
  unanswered = [
    ...narrowed.filter((removal) => !dropped.has(removal)),
    {
      userId,
      hostId,
      removalId,
      domain: delta.domain,
      removedKeys: [...delta.removedKeys],
      capturedAt: delta.capturedAt,
    },
  ];
  return saveUnansweredRemovals();
}

/**
 * The removals `(userId, hostId)` has not answered, oldest first, each as the
 * delta that names it, with the keys no newer one names. They carry no
 * cookies: the attach snapshot that follows them carries what the partition
 * holds now.
 */
export function unansweredRemotePartitionRemovals(
  userId: string,
  hostId: string,
): readonly (BrowserRemotePartitionCookiesDelta & {
  readonly removalId: string;
})[] {
  return unanswered
    .filter((removal) => isOfHome(removal, userId, hostId))
    .map((removal) => ({
      domain: removal.domain,
      cookies: [],
      removedKeys: removal.removedKeys,
      capturedAt: removal.capturedAt,
      removalId: removal.removalId,
    }));
}

/** The home answered `removalId`, or never can: it is no longer sent. */
export function retireRemotePartitionRemoval(
  userId: string,
  hostId: string,
  removalId: string,
): Promise<void> {
  const next = unanswered.filter(
    (removal) =>
      !isOfHome(removal, userId, hostId) || removal.removalId !== removalId,
  );
  if (next.length === unanswered.length) return Promise.resolve();
  unanswered = next;
  return saveUnansweredRemovals();
}

/**
 * Removes every remote partition `select` names: its guests and network go
 * first (the hook), then its storage, then its index row, which is on disk
 * when this resolves.
 *
 * While a damaged index owes a sweep (see {@link initRemotePartitionStore}),
 * each persisted partition directory no row names is offered to `select`
 * too, as a row whose account and computer are unknown (both empty). So a
 * reset of everything, or of every account but one, clears what the lost
 * rows named rather than reporting it gone while its logins stay on disk.
 * The first removal that clears every such directory settles the sweep;
 * after it, the emptied directory a removal leaves behind is never offered.
 *
 * Every selected partition is attempted, whatever the ones before it did, and
 * the first failure is re-thrown at the end; a partition whose clear failed
 * keeps its row, so the next removal tries it again. An in-memory one also
 * owes that clear ({@link remotePartitionOwesClear}) from the moment its
 * removal starts until one succeeds.
 */
export function removeRemotePartitions(
  select: (entry: RemotePartitionEntry) => boolean,
): Promise<void> {
  return runSerialized(async () => {
    await removeNow(
      select,
      () => false,
      () => true,
    );
  });
}

/**
 * Even a partial listing resets the clock for every named machine. Only
 * current complete reads can establish a machine has been missing for
 * {@link GONE_MACHINE_AFTER_MS}. What its home was still to forget
 * stays recorded, for a machine that comes back after all.
 */
export function followListedMachines(
  userId: string,
  listed: ReadonlySet<string>,
  now: number,
  complete: () => boolean,
): Promise<void> {
  const save = async (waiting: ReadonlyMap<string, number>): Promise<void> => {
    if (missingStore === null) {
      throw new Error("remote partition store is not initialised");
    }
    missingSince = waiting;
    await missingStore.saveStrict({
      missingSince: Object.fromEntries(waiting),
    });
  };
  return runSerialized(async () => {
    const waiting = new Map<string, number>();
    const gone = new Set<string>();
    const covered = complete();
    for (const { partition, ...entry } of persisted) {
      const since = missingSince.get(partition);
      if (entry.userId === userId && listed.has(entry.hostId)) continue;
      if (entry.userId !== userId || !covered) {
        if (since !== undefined) waiting.set(partition, since);
      } else {
        waiting.set(partition, since ?? now);
        if (now - (since ?? now) >= GONE_MACHINE_AFTER_MS) gone.add(partition);
      }
    }
    await save(waiting);
    if (gone.size === 0 || !complete()) return;
    const removed = await removeNow(
      (entry) => gone.has(entry.partition),
      owesHomeRemoval,
      complete,
    );
    await save(
      new Map([...waiting].filter(([partition]) => !removed.has(partition))),
    );
  });
}

/** Whether the home has yet to be told of, or to answer, a removal here. */
function owesHomeRemoval(entry: RemotePartitionEntry): boolean {
  return (
    entry.pendingForgetAt !== null ||
    entry.pendingRemovals.length > 0 ||
    unanswered.some((removal) => isOfHome(removal, entry.userId, entry.hostId))
  );
}

/** `keepsRow` names the entries whose index row outlives their data. */
async function removeNow(
  select: (entry: RemotePartitionEntry) => boolean,
  keepsRow: (entry: RemotePartitionEntry) => boolean,
  current: () => boolean,
): Promise<ReadonlySet<string>> {
  const sweep = owedSweep;
  const untracked = sweep === null ? [] : await untrackedPersistedPartitions();
  const chosen = [
    ...persisted,
    ...inMemory.values(),
    ...(untracked ?? []),
  ].filter(select);
  let failure: { readonly error: unknown } | null = null;
  const removed = new Set<string>();
  for (const entry of chosen) {
    if (!current()) break;
    const inMemoryEntry = !isPersistedRemotePartition(entry.partition);
    if (inMemoryEntry) inMemoryOwingClear.add(entry.partition);
    try {
      await beforeRemove(entry.partition);
      if (!current()) break;
      const partitionSession = session.fromPartition(entry.partition);
      await partitionSession.clearStorageData();
      await partitionSession.clearCache();
      removed.add(entry.partition);
      if (inMemoryEntry) inMemoryOwingClear.delete(entry.partition);
    } catch (error) {
      failure ??= { error };
      log.warn("[remote-network] partition removal failed", {
        partition: entry.partition,
        error: describeLogError(error),
      });
    }
  }
  try {
    afterWipe();
  } catch (error) {
    log.warn("[remote-network] partition wipe follow-up failed", {
      error: describeLogError(error),
    });
  }
  for (const partition of removed) inMemory.delete(partition);
  const removedRows = persisted.filter(
    (entry) => removed.has(entry.partition) && !keepsRow(entry),
  );
  const next = persisted.filter((entry) => !removedRows.includes(entry));
  if (next.length !== persisted.length) {
    if (store === null || unansweredStore === null) {
      throw new Error("remote partition store is not initialised");
    }
    await store.saveStrict({ entries: next });
    persisted = next;
    await writeRemovalDigests(new Map());
    // Its unanswered removals go with the row, as its pending ones do.
    const keptRemovals = unanswered.filter(
      (removal) =>
        !removedRows.some((entry) =>
          isOfHome(removal, entry.userId, entry.hostId),
        ),
    );
    if (keptRemovals.length !== unanswered.length) {
      unanswered = keptRemovals;
      await unansweredStore.saveStrict({ removals: [...unanswered] });
    }
  }
  if (
    sweep !== null &&
    untracked !== null &&
    untracked.every((entry) => removed.has(entry.partition))
  ) {
    await settleOwedSweep(sweep.indexPath);
  }
  if (chosen.length > 0) {
    log.info("[remote-network] removed remote partitions", {
      partitions: [...removed],
    });
  }
  if (failure !== null) throw failure.error;
  return removed;
}

/** `null` when the directories cannot be listed, so no sweep is settled blind. */
async function untrackedPersistedPartitions(): Promise<
  readonly RemotePartitionEntry[] | null
> {
  let names: string[];
  try {
    names = await readdir(join(app.getPath("userData"), "Partitions"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    log.warn("[remote-network] partition directories unreadable", {
      error: describeLogError(error),
    });
    return null;
  }
  const tracked = new Set(persisted.map((entry) => entry.partition));
  return names
    .filter((name) => PERSISTED_PARTITION_DIRECTORY.test(name))
    .map((name) => `persist:${name}`)
    .filter((partition) => !tracked.has(partition))
    .map((partition) => emptyEntry({ userId: "", hostId: "", partition }));
}
