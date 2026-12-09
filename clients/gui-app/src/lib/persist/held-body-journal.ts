import * as Y from "yjs";
import { appLogger, describeLogError } from "@/lib/logger";
import { persistKey } from "@/lib/persist/keys";
import { captureAccountWriteLifetime } from "@/lib/persist/preference-storage";
import type { RestoredRendererEdit } from "@/stores/epics/open-epic/runtime/worker/named-body-obligations";
import {
  encodeRendererBasis,
  type RendererBodyBasis,
  type RendererBodyCutRef,
} from "@/stores/epics/open-epic/runtime/worker/renderer-body-cut";

/**
 * The device copy of every document edit the registry owes a server: one
 * database per origin, so the next open of the task in any tab or window
 * finds it. It mirrors the registry's owed renderer cuts and is not a second
 * source of truth: a record is written in the turn its cut becomes owed and
 * deleted when a server covers it or the person discards it. A process end,
 * a sign-out and an expired sign-in delete nothing, so the words are placed
 * the next time that account opens that task on this device.
 *
 * Each app instance is one writer and holds the Web Lock
 * `held-body-writer:<writerId>` for its whole life. A record belongs to its
 * writer while that lock is held; an instance takes another writer's records
 * only once the browser has released that lock, so two live tabs never both
 * place the same words. Without Web Locks no writer can be proved gone, so an
 * instance takes only its own records and handed-off ones.
 */
export const HELD_BODY_JOURNAL_DB_NAME = persistKey("held-body-journal");

const CUTS_STORE = "cuts";
/** Pasted images whose bytes no server has committed, one per picture. */
const PENDING_IMAGES_STORE = "pending-images";
type JournalStore = typeof CUTS_STORE | typeof PENDING_IMAGES_STORE;
const JOURNAL_STORES: readonly JournalStore[] = [
  CUTS_STORE,
  PENDING_IMAGES_STORE,
];
const DATABASE_VERSION = 2;
const RECORD_VERSION = 1;
const WRITER_LOCK_PREFIX = "held-body-writer:";
/** How far back a cut's history is followed to find the previous cut of its run. */
const RUN_LINK_FRAME_LIMIT = 512;
/**
 * The wait before failed writes are made again. It doubles with each failed
 * round up to `MAX_RETRY_DELAY_MS`, and a write is made again for as long as
 * its cut is owed.
 */
const RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 30_000;
/**
 * The writer of records an instance handed off when it let their task go
 * without the person discarding it. No lock has this name, so any instance
 * may take them, and the same account's next open does when none has.
 */
const UNOWNED_WRITER = "";
/** Where an instance says it handed a task's records off. */
const HAND_OFF_CHANNEL = persistKey("held-body-journal");

type JournalKey = readonly [
  accountSubject: string,
  epicId: string,
  artifactId: string,
  writerId: string,
  cutId: string,
];

/**
 * One owed cut. The first cut of a run holds the history it was typed on
 * (`basis`); every later cut holds only the frames between the previous cut's
 * history and its own, its own previous update first, so a run stores its
 * document once.
 */
interface HeldCutRecord {
  readonly version: typeof RECORD_VERSION;
  readonly docGuid: string;
  readonly attachment: string;
  readonly sequence: number;
  readonly run: string;
  readonly order: number;
  readonly basis: Uint8Array | null;
  readonly frames: readonly Uint8Array[];
  readonly update: Uint8Array;
}

interface HeldRun {
  readonly id: string;
  readonly scope: string;
  readonly entries: HeldEntry[];
  nextOrder: number;
}

interface HeldEntry {
  readonly key: JournalKey;
  readonly id: string;
  readonly epicScope: string;
  /** Clear's revision when the cut became owed; a write racing Clear is dropped. */
  readonly clearRevision: number;
  /**
   * The journal's generation when the cut became owed. The web backend's Clear
   * revision stays 0, so this is what drops a write racing another context's
   * delete of the database.
   */
  readonly generation: number;
  readonly run: HeldRun;
  /** The in-memory history this cut was typed on; the next cut of the run links to it. */
  readonly basis: RendererBodyBasis;
  readonly fields: Omit<HeldCutRecord, "basis" | "frames">;
  /**
   * On the run's first cut, the pieces of its history, merged only when the
   * record is written: covering several cuts of a run in one turn merges the
   * document once.
   */
  basisParts: readonly Uint8Array[] | null;
  frames: readonly Uint8Array[];
  /** A server covered the cut or the person discarded it: nothing more is written. */
  released: boolean;
}

/** A restored edit and the record it was taken from. */
export interface TakenHeldEdit extends RestoredRendererEdit {
  readonly key: JournalKey;
}

export interface HeldBodyRestore {
  readonly accountSubject: string;
  readonly epicId: string;
  readonly bodies: readonly {
    readonly artifactId: string;
    readonly edits: readonly TakenHeldEdit[];
  }[];
}

/**
 * An image in an artifact's body whose bytes no server has committed: one per
 * picture, named by its content hash.
 */
/**
 * An owed image: its bytes, or for an image added from a web address the URL
 * a server fetches them from again.
 */
export type PendingArtifactImage = {
  readonly src: string;
  readonly attachmentHash: string;
} & ({ readonly bytes: Uint8Array } | { readonly remoteUrl: string });

type PendingImageRecord = PendingArtifactImage & {
  readonly version: typeof RECORD_VERSION;
};

export interface KeptPendingImage {
  /** A server committed it, refused it, or no image shows it any more. */
  forget(): void;
}

export interface TakenPendingImage {
  readonly artifactId: string;
  readonly image: PendingArtifactImage;
  /** Committed, refused or gone: the record goes. */
  forget(): void;
}

/** An image this instance kept and handed off with its task. */
export interface HandedOffImage {
  readonly accountSubject: string;
  readonly epicId: string;
  readonly artifactId: string;
  readonly attachmentHash: string;
}

export interface HeldBodyJournal {
  /** Keep `cut` on the device: the registry owes it from this turn. */
  hold(accountSubject: string, epicId: string, cut: RendererBodyCutRef): void;
  /** A server covered `cut`, or the person discarded it. */
  release(cut: RendererBodyCutRef): void;
  /**
   * The person discarded this task's unsaved words, or the task was deleted
   * or is no longer accessible: delete the records whose words this instance
   * placed (typed, restored, or handed off from here), as they are now. A
   * take not yet placed is not among them; nor is any record another
   * instance wrote or handed off.
   */
  releaseEpic(accountSubject: string, epicId: string): void;
  /**
   * This instance let the task go without the person discarding it (a window
   * transfer, a draft swap, an identity change): its records of the task stay,
   * those it placed and those a take gave back, and any instance may take them.
   * Instances with the task open are told.
   */
  handOff(accountSubject: string, epicId: string): void;
  /**
   * Hands off only the task's records a take here gave back unplaced. Their
   * words were never shown here; the records whose words were stay this
   * instance's.
   */
  handOffGivenBack(accountSubject: string, epicId: string): void;
  /**
   * Called when a task's records may have become takeable: another instance
   * handed them off, or a writer whose records a take here skipped let its
   * lock go.
   */
  observeHandOffs(
    listener: (accountSubject: string, epicId: string) => void,
  ): () => void;
  /** The records of this account's task no live instance holds, taken over by this one. */
  take(accountSubject: string, epicId: string): Promise<HeldBodyRestore | null>;
  /**
   * `cuts[i]` now owes `edits[i]` again, or is null when it could not be
   * owed. A record moves to its restored cut only once that cut is held.
   */
  settle(
    edits: readonly TakenHeldEdit[],
    cuts: readonly (RendererBodyCutRef | null)[],
  ): void;
  /**
   * Nothing placed the taken records; they stay this instance's, and a later
   * take here, or another window after a hand-off, may take them again.
   */
  abandon(restore: HeldBodyRestore): void;
  /**
   * The cuts in memory were dropped without being covered (sign-out, an
   * expired sign-in): their records stay, and this instance may take them on
   * a later open. Kept images stay held here: their owner entries outlive a
   * sign-out.
   */
  forgetHeld(): void;
  /**
   * Keep an image whose bytes are owed. Keeping the same picture again
   * replaces its record. Each image is written in its own transaction, and
   * one the device's storage has no room for is kept in memory only.
   */
  keepImage(
    accountSubject: string,
    epicId: string,
    artifactId: string,
    image: PendingArtifactImage,
  ): KeptPendingImage;
  /**
   * Called for each image this instance kept and a hand-off of its task just
   * handed off: another instance now owes it.
   */
  observeImagesHandedOff(listener: (image: HandedOffImage) => void): () => void;
  /**
   * The pending images of this account's task no live instance holds, taken
   * over by this one. An image whose artifact still has kept words being
   * placed here, or given back unplaced, is left for the take that places
   * them: its node may be only in those words.
   */
  takeImages(
    accountSubject: string,
    epicId: string,
  ): Promise<readonly TakenPendingImage[]>;
}

/**
 * A write. Deletes and hand-offs name the exact records they act on, fixed when
 * they are issued, so a retry acts on the same records and nothing written
 * later.
 */
type JournalOp =
  /** The entry's record as it is when its transaction runs. */
  | { readonly kind: "put"; readonly entry: HeldEntry }
  | { readonly kind: "delete"; readonly refs: readonly RecordRef[] }
  | HandOffOp;

/** What a flush handed off: tasks to announce, and image records it moved. */
interface HandedOff {
  readonly tasks: { accountSubject: string; epicId: string }[];
  readonly images: JournalKey[];
}

/** An image's record, written in a transaction of its own. */
interface ImagePut {
  readonly ref: RecordRef;
  readonly record: PendingImageRecord;
  readonly clearRevision: number;
  /** The journal's generation when the image was kept. */
  readonly generation: number;
}

interface HandOffOp {
  readonly kind: "hand-off";
  readonly accountSubject: string;
  readonly epicId: string;
  /**
   * This instance's records, each rewritten under `UNOWNED_WRITER`, by
   * `refId`. A take here before the op lands takes a record back out of it.
   */
  readonly refs: Map<string, RecordRef>;
}

/** A record: the store that holds it and its key there. */
interface RecordRef {
  readonly store: JournalStore;
  readonly key: JournalKey;
}

function refId({ store, key }: RecordRef): string {
  return JSON.stringify([store, ...key]);
}

/** A record this instance wrote, took or handed off, and its task. */
interface KnownRecord {
  readonly ref: RecordRef;
  readonly epicScope: string;
}

function currentClearRevision(): number {
  return captureAccountWriteLifetime().clearRevision;
}

function isHandOffMessage(
  value: unknown,
): value is { readonly accountSubject: string; readonly epicId: string } {
  if (typeof value !== "object" || value === null) return false;
  const message: Record<string, unknown> = { ...value };
  return (
    typeof message.accountSubject === "string" &&
    typeof message.epicId === "string"
  );
}

function indexedDBFactory(): IDBFactory | undefined {
  return globalThis.indexedDB;
}

function webLocks(): LockManager | null {
  if (typeof navigator === "undefined") return null;
  const navigatorWithLocks: { readonly locks?: LockManager } = navigator;
  return navigatorWithLocks.locks ?? null;
}

function keyId(key: JournalKey): string {
  return JSON.stringify(key);
}

function epicScope(accountSubject: string, epicId: string): string {
  return JSON.stringify([accountSubject, epicId]);
}

function epicRange(accountSubject: string, epicId: string): IDBKeyRange {
  // An array sorts after every string, so this bounds every artifact's keys.
  return IDBKeyRange.bound(
    [accountSubject, epicId],
    [accountSubject, epicId, []],
  );
}

function isJournalKey(value: unknown): value is JournalKey {
  return (
    Array.isArray(value) &&
    value.length === 5 &&
    value.every((part) => typeof part === "string")
  );
}

/**
 * The bytes a stored value holds, as this realm's `Uint8Array`: a database
 * can answer with an array built in another realm, which `instanceof` refuses.
 */
function readBytes(value: unknown): Uint8Array | null {
  if (!ArrayBuffer.isView(value)) return null;
  if (Object.prototype.toString.call(value) !== "[object Uint8Array]")
    return null;
  return value instanceof Uint8Array
    ? value
    : new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
}

/**
 * A stored record this app can place, or null. A record of a version this app
 * does not know is never taken or rewritten: it stays for the app that wrote it.
 */
function readRecord(value: unknown): HeldCutRecord | null {
  if (typeof value !== "object" || value === null) return null;
  const record: Record<string, unknown> = { ...value };
  if (record.version !== RECORD_VERSION) return null;
  const basis = record.basis === null ? null : readBytes(record.basis);
  const update = readBytes(record.update);
  const frames: readonly (Uint8Array | null)[] | null = Array.isArray(
    record.frames,
  )
    ? record.frames.map(readBytes)
    : null;
  if (
    typeof record.docGuid !== "string" ||
    typeof record.attachment !== "string" ||
    typeof record.sequence !== "number" ||
    typeof record.run !== "string" ||
    typeof record.order !== "number" ||
    (record.basis !== null && basis === null) ||
    update === null ||
    frames === null ||
    !frames.every((frame): frame is Uint8Array => frame !== null)
  )
    return null;
  return {
    version: RECORD_VERSION,
    docGuid: record.docGuid,
    attachment: record.attachment,
    sequence: record.sequence,
    run: record.run,
    order: record.order,
    basis,
    frames,
    update,
  };
}

/** The frames from `anchor` to `basis`, oldest first, or null when `basis` does not follow it. */
function framesSince(
  basis: RendererBodyBasis,
  anchor: RendererBodyBasis,
): Uint8Array[] | null {
  const frames: Uint8Array[] = [];
  let at: RendererBodyBasis | null = basis;
  for (let step = 0; at !== null && step <= RUN_LINK_FRAME_LIMIT; step += 1) {
    if (at === anchor) return frames.reverse();
    frames.push(at.update);
    at = at.previous;
  }
  return null;
}

function requestDone(request: IDBRequest): Promise<void> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve();
    request.onerror = () =>
      reject(request.error ?? new Error("request failed"));
  });
}

/** A stored image this app can finish, or null; see {@link readRecord}. */
function readPendingImage(value: unknown): PendingArtifactImage | null {
  if (typeof value !== "object" || value === null) return null;
  const record: Record<string, unknown> = { ...value };
  if (
    record.version !== RECORD_VERSION ||
    typeof record.src !== "string" ||
    typeof record.attachmentHash !== "string"
  )
    return null;
  const named = { src: record.src, attachmentHash: record.attachmentHash };
  if (typeof record.remoteUrl === "string")
    return { ...named, remoteUrl: record.remoteUrl };
  const bytes = readBytes(record.bytes);
  return bytes === null ? null : { ...named, bytes };
}

function requestValue(request: IDBRequest): Promise<unknown> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("request failed"));
  });
}

/** Where a hand-off moves the record at `key`. */
function unownedKey(key: JournalKey): JournalKey {
  return [key[0], key[1], key[2], UNOWNED_WRITER, key[4]];
}

function cutRef(key: JournalKey): RecordRef {
  return { store: CUTS_STORE, key };
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("transaction failed"));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("transaction aborted"));
  });
}

interface TakenRecord {
  readonly key: JournalKey;
  readonly record: HeldCutRecord;
}

interface RestoredRun<Edit> {
  readonly artifactId: string;
  /** The first cut's sequence: runs of one writer's binding are placed in typing order. */
  readonly sequence: number;
  readonly edits: readonly Edit[];
}

/**
 * The edits of one run, in order, each on the history it was typed on; null
 * for a run that lacks its first cut.
 */
function restoreRun(
  records: readonly TakenRecord[],
): RestoredRun<{ taken: TakenRecord; edit: RestoredRendererEdit }> | null {
  const ordered = [...records].sort((a, b) => a.record.order - b.record.order);
  const head = ordered.at(0);
  const headBasis = head?.record.basis ?? null;
  if (head === undefined || headBasis === null) return null;
  let basis: RendererBodyBasis = { update: headBasis, previous: null };
  const edits = ordered.map((taken) => {
    const { record } = taken;
    if (taken !== head)
      for (const frame of record.frames)
        basis = { update: frame, previous: basis };
    return {
      taken,
      edit: {
        source: { docGuid: record.docGuid, attachment: record.attachment },
        basis,
        update: record.update,
      },
    };
  });
  return { artifactId: head.key[2], sequence: head.record.sequence, edits };
}

export function createHeldBodyJournal(): HeldBodyJournal {
  let writer: {
    readonly id: string;
    /** False when the browser refused this writer's lock. */
    readonly ready: Promise<boolean>;
  } | null = null;
  let database: Promise<IDBDatabase | null> | null = null;
  /**
   * Bumped when another context deletes the database (Clear local app state):
   * a write of a record kept before it lands nowhere.
   */
  let generation = 0;
  let queue: JournalOp[] = [];
  let flushQueued = false;
  let chain: Promise<void> = Promise.resolve();
  let entries = new WeakMap<RendererBodyCutRef, HeldEntry>();
  /** Entries whose record changed this turn; written when the turn's transaction is. */
  const dirty = new Set<HeldEntry>();
  const runs = new Set<HeldRun>();
  const openRuns = new Map<string, HeldRun>();
  const heldIds = new Set<string>();
  const takenIds = new Set<string>();
  /**
   * Every record this instance wrote, took or handed off and has not deleted,
   * by key id, kept through a sign-out (`forgetHeld`). A discard deletes
   * exactly these for its task.
   */
  const known = new Map<string, KnownRecord>();
  /** Records a delete still to land removes: no take restores them. */
  const deleting = new Set<string>();
  /** Hand-offs issued and not yet landed. */
  const handingOff = new Set<HandOffOp>();
  /**
   * Images an owed entry in this instance holds, by `refId`. A put lands only
   * for an image still held, so one forgotten or handed off meanwhile is not
   * written back.
   */
  const heldImages = new Set<string>();
  const takenImages = new Set<string>();
  /**
   * Images whose record is on the device under this writer, by `refId`: a
   * hand-off carries only these. One kept in memory only (no room, or a put
   * still to land) stays owed here.
   */
  const imagesOnDevice = new Set<string>();
  let imagePuts: ImagePut[] = [];
  let imageFlushQueued = false;
  let imageRetryTimer: number | null = null;
  let imageRetryRound = 0;
  const imageHandOffListeners = new Set<(image: HandedOffImage) => void>();
  /**
   * Records a take here read and gave back unplaced, by `refId`. Their words
   * were never shown here, so a discard leaves them; a hand-off hands them
   * off with the rest, so another window can place them.
   */
  const givenBack = new Map<string, KnownRecord>();
  /** Writers whose lock a take found held, watched until it is let go. */
  const watchedWriters = new Map<string, Set<string>>();
  let retryTimer: number | null = null;
  let retryRound = 0;
  let handOffs: BroadcastChannel | null = null;
  const handOffListeners = new Set<
    (accountSubject: string, epicId: string) => void
  >();

  function openHandOffChannel(): void {
    if (handOffs !== null || typeof BroadcastChannel !== "function") return;
    handOffs = new BroadcastChannel(HAND_OFF_CHANNEL);
    handOffs.onmessage = (event: MessageEvent<unknown>) => {
      const message = event.data;
      if (!isHandOffMessage(message)) return;
      for (const listener of [...handOffListeners])
        listener(message.accountSubject, message.epicId);
    };
  }

  /**
   * This instance's writer. A writer whose lock the browser refuses keeps the
   * words in memory only: a record no held lock names reads as free to every
   * other instance while this one lives, so writing or taking any would let
   * two instances place the same words.
   */
  function ensureWriter(): {
    readonly id: string;
    readonly ready: Promise<boolean>;
  } {
    if (writer !== null) return writer;
    const id = crypto.randomUUID();
    const locks = webLocks();
    const ready =
      locks === null
        ? Promise.resolve(true)
        : new Promise<boolean>((granted) => {
            locks
              .request(
                `${WRITER_LOCK_PREFIX}${id}`,
                () =>
                  new Promise<never>(() => {
                    granted(true);
                  }),
              )
              .catch((error: unknown) => {
                appLogger.warn("[held-body-journal] writer lock refused", {
                  error: describeLogError(error),
                });
                granted(false);
              });
          });
    writer = { id, ready };
    openHandOffChannel();
    return writer;
  }

  function openDatabase(): Promise<IDBDatabase | null> {
    const factory = indexedDBFactory();
    if (factory === undefined) return Promise.resolve(null);
    if (database !== null) return database;
    const opened = new Promise<IDBDatabase | null>((resolve) => {
      const request = factory.open(HELD_BODY_JOURNAL_DB_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        for (const name of JOURNAL_STORES)
          if (!request.result.objectStoreNames.contains(name))
            request.result.createObjectStore(name);
      };
      request.onsuccess = () => {
        const db = request.result;
        // Clear local app state, in this window or another, deletes this
        // database: never block it, and keep words owed after it.
        db.onversionchange = () => {
          db.close();
          if (database === opened) database = null;
          forgetCleared();
        };
        // The browser closed the connection (a storage fault): the next
        // write opens it again.
        db.onclose = () => {
          if (database === opened) database = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        appLogger.warn("[held-body-journal] database did not open", {
          error: describeLogError(request.error),
        });
        if (database === opened) database = null;
        resolve(null);
      };
    });
    database = opened;
    return opened;
  }

  /**
   * Another context deleted the database: the records it held are gone, so
   * this instance forgets every one it knew and every write still to make,
   * and cuts owed before the delete stay in memory only. A cut that becomes
   * owed after it is kept again, in the database the next write opens.
   */
  function forgetCleared(): void {
    generation += 1;
    for (const run of runs)
      for (const entry of run.entries) entry.released = true;
    runs.clear();
    openRuns.clear();
    entries = new WeakMap();
    heldIds.clear();
    dirty.clear();
    queue = [];
    takenIds.clear();
    known.clear();
    givenBack.clear();
    deleting.clear();
    handingOff.clear();
    heldImages.clear();
    takenImages.clear();
    imagesOnDevice.clear();
    imagePuts = [];
  }

  /**
   * A transaction on the journal's store, or null when the page has no
   * IndexedDB.
   * A database that did not open, or a connection that cannot start one,
   * throws: a write is then made again in the next round.
   */
  async function openTransaction(
    mode: IDBTransactionMode,
  ): Promise<IDBTransaction | null> {
    const db = await openDatabase();
    if (db === null) {
      if (indexedDBFactory() === undefined) return null;
      throw new Error("The held-body journal's database did not open");
    }
    try {
      return db.transaction([...JOURNAL_STORES], mode);
    } catch (error: unknown) {
      database = null;
      throw error;
    }
  }

  /** Runs `task` after every journal operation issued before it. */
  function serially<T>(task: () => Promise<T>): Promise<T> {
    const result = chain.then(task, task);
    chain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  function recordOf(entry: HeldEntry): HeldCutRecord {
    const parts = entry.basisParts;
    if (parts !== null && parts.length > 1)
      entry.basisParts = [Y.mergeUpdates([...parts])];
    return {
      ...entry.fields,
      basis: entry.basisParts?.at(0) ?? null,
      frames: entry.frames,
    };
  }

  function scheduleFlush(): void {
    // After a failed round, writes wait for the next round together.
    if (flushQueued || retryTimer !== null) return;
    flushQueued = true;
    // One transaction for every write of this turn. The records go first, so
    // a hand-off in the same turn hands off what was just typed.
    queueMicrotask(() => {
      flushQueued = false;
      const ops: JournalOp[] = [
        ...Array.from(dirty, (entry): JournalOp => ({ kind: "put", entry })),
        ...queue,
      ];
      dirty.clear();
      queue = [];
      if (ops.length === 0) return;
      // A failed op is queued again before the next serial task reads the
      // database, so a take sees a discard that has not landed yet.
      void serially(async () => {
        try {
          await flush(ops);
          retryRound = 0;
          for (const op of ops) {
            if (op.kind === "delete")
              for (const ref of op.refs) deleting.delete(refId(ref));
            if (op.kind === "hand-off") handingOff.delete(op);
          }
        } catch (error: unknown) {
          appLogger.warn("[held-body-journal] write failed", {
            error: describeLogError(error),
          });
          retry(ops);
        }
      });
    });
  }

  /**
   * Makes a failed transaction's writes again in one round, with whatever was
   * written meanwhile, after a wait that doubles each round up to
   * `MAX_RETRY_DELAY_MS`. Nothing is given up while its cut is owed. A run
   * whose first record has not landed keeps taking cuts: their records land in
   * the same transaction as it, or after it.
   */
  function retry(ops: readonly JournalOp[]): void {
    // Deletes and hand-offs keep the order they were issued in, ahead of any
    // issued since.
    queue = [...ops.filter((op) => op.kind !== "put"), ...queue];
    for (const op of ops)
      if (op.kind === "put" && !op.entry.released) dirty.add(op.entry);
    if (retryTimer !== null) return;
    const delay = Math.min(
      RETRY_DELAY_MS * 2 ** retryRound,
      MAX_RETRY_DELAY_MS,
    );
    retryRound += 1;
    retryTimer = window.setTimeout(() => {
      retryTimer = null;
      scheduleFlush();
    }, delay);
  }

  /**
   * Writes each kept image in a transaction of its own, ahead of the words'
   * writes of the same turn, with its own retry rounds: a failed image never
   * holds back the words.
   */
  function scheduleImageFlush(): void {
    if (imageFlushQueued || imageRetryTimer !== null) return;
    imageFlushQueued = true;
    queueMicrotask(() => {
      imageFlushQueued = false;
      const puts = imagePuts;
      imagePuts = [];
      for (const put of puts) void serially(() => writeImage(put));
    });
  }

  async function writeImage(put: ImagePut): Promise<void> {
    const own = ensureWriter();
    if (!(await own.ready)) return;
    try {
      const transaction = await openTransaction("readwrite");
      if (transaction === null) return;
      if (
        put.clearRevision === currentClearRevision() &&
        put.generation === generation &&
        heldImages.has(refId(put.ref))
      ) {
        const written = await Promise.allSettled([
          requestDone(
            transaction
              .objectStore(PENDING_IMAGES_STORE)
              .put(put.record, [...put.ref.key]),
          ),
          transactionDone(transaction),
        ]);
        const failed = written.find(
          (result): result is PromiseRejectedResult =>
            result.status === "rejected",
        );
        // An abort fails the put first; its cause is the transaction's error.
        if (failed !== undefined) {
          const reason: unknown = failed.reason;
          throw transaction.error ?? reason;
        }
        imagesOnDevice.add(refId(put.ref));
      }
      imageRetryRound = 0;
    } catch (error: unknown) {
      // The browser has no room for it: the owner still owes the image in
      // this run of the app, so it is kept in memory only, not tried again.
      if (
        error instanceof DOMException &&
        error.name === "QuotaExceededError"
      ) {
        appLogger.warn("[held-body-journal] an owed image was not kept", {
          reason: "storage quota",
        });
        return;
      }
      appLogger.warn("[held-body-journal] image write failed", {
        error: describeLogError(error),
      });
      retryImage(put);
    }
  }

  function retryImage(put: ImagePut): void {
    imagePuts = [put, ...imagePuts];
    if (imageRetryTimer !== null) return;
    const delay = Math.min(
      RETRY_DELAY_MS * 2 ** imageRetryRound,
      MAX_RETRY_DELAY_MS,
    );
    imageRetryRound += 1;
    imageRetryTimer = window.setTimeout(() => {
      imageRetryTimer = null;
      scheduleImageFlush();
    }, delay);
  }

  /** Artifacts of this task with kept words a take here holds or gave back. */
  function artifactsWithPendingWords(scope: string): Set<string> {
    const artifacts = new Set<string>();
    for (const id of takenIds) {
      const key: unknown = JSON.parse(id);
      if (isJournalKey(key) && epicScope(key[0], key[1]) === scope)
        artifacts.add(key[2]);
    }
    for (const { ref, epicScope: of } of givenBack.values())
      if (ref.store === CUTS_STORE && of === scope) artifacts.add(ref.key[2]);
    return artifacts;
  }

  function enqueue(op: JournalOp): void {
    queue.push(op);
    scheduleFlush();
  }

  function markDirty(entry: HeldEntry): void {
    dirty.add(entry);
    scheduleFlush();
  }

  async function flush(ops: readonly JournalOp[]): Promise<void> {
    const own = ensureWriter();
    // A refused writer lock keeps the words in memory only.
    if (!(await own.ready)) return;
    const transaction = await openTransaction("readwrite");
    if (transaction === null) return;
    const done = transactionDone(transaction);
    const handedOff: HandedOff = { tasks: [], images: [] };
    await Promise.all([
      applyOps(transaction, ops, currentClearRevision(), handedOff),
      done,
    ]);
    for (const message of handedOff.tasks) handOffs?.postMessage(message);
    // Another instance owes these images now: their owner entries here
    // stand down.
    for (const image of handedOff.images) {
      heldImages.delete(refId({ store: PENDING_IMAGES_STORE, key: image }));
      const handed: HandedOffImage = {
        accountSubject: image[0],
        epicId: image[1],
        artifactId: image[2],
        attachmentHash: image[4],
      };
      for (const listener of [...imageHandOffListeners]) listener(handed);
    }
  }

  /** Makes `ops` in `transaction`, in the order they were issued. */
  async function applyOps(
    transaction: IDBTransaction,
    ops: readonly JournalOp[],
    clearRevision: number,
    handedOff: HandedOff,
  ): Promise<void> {
    for (const op of ops) {
      switch (op.kind) {
        case "put":
          // A write racing Clear is dropped. A sign-out or an account switch
          // keeps it: the key names the account.
          if (
            !op.entry.released &&
            op.entry.clearRevision === clearRevision &&
            op.entry.generation === generation
          )
            transaction
              .objectStore(CUTS_STORE)
              .put(recordOf(op.entry), [...op.entry.key]);
          break;
        case "delete":
          for (const { store, key } of op.refs)
            transaction.objectStore(store).delete([...key]);
          break;
        case "hand-off": {
          let moved = 0;
          for (const { store, key } of [...op.refs.values()]) {
            const records = transaction.objectStore(store);
            const value: unknown = await requestValue(records.get([...key]));
            if (value === undefined) continue;
            records.put(value, [...unownedKey(key)]);
            records.delete([...key]);
            moved += 1;
            if (store === PENDING_IMAGES_STORE) handedOff.images.push(key);
          }
          if (moved > 0)
            handedOff.tasks.push({
              accountSubject: op.accountSubject,
              epicId: op.epicId,
            });
        }
      }
    }
  }

  /** Deletes `refs`, which no take restores while the delete is pending. */
  function enqueueDelete(refs: readonly RecordRef[]): void {
    if (refs.length === 0) return;
    for (const ref of refs) {
      known.delete(refId(ref));
      deleting.add(refId(ref));
      imagesOnDevice.delete(refId(ref));
    }
    enqueue({ kind: "delete", refs });
  }

  /** The records of a task this instance knows. */
  function recordsOf(scope: string): RecordRef[] {
    return [...known.values()].flatMap((record) =>
      record.epicScope === scope ? [record.ref] : [],
    );
  }

  /** The task's given-back records, which a hand-off of them now carries. */
  function takeGivenBack(scope: string): RecordRef[] {
    const refs = [...givenBack.values()].flatMap((record) =>
      record.epicScope === scope ? [record.ref] : [],
    );
    for (const ref of refs) givenBack.delete(refId(ref));
    return refs;
  }

  function enqueueHandOff(
    accountSubject: string,
    epicId: string,
    refs: readonly RecordRef[],
  ): void {
    if (refs.length === 0) return;
    const op: HandOffOp = {
      kind: "hand-off",
      accountSubject,
      epicId,
      refs: new Map(refs.map((ref) => [refId(ref), ref])),
    };
    handingOff.add(op);
    enqueue(op);
  }

  /** A taken record nothing placed: off the discard list, on the next hand-off. */
  function giveBack(ref: RecordRef): void {
    givenBack.set(refId(ref), {
      ref,
      epicScope: epicScope(ref.key[0], ref.key[1]),
    });
  }

  /**
   * Whether a take by writer `own` may take the record at `ref` (`live`: the
   * writer locks held, or null without Web Locks), as far as its writer and a
   * pending delete go. A writer found live is added to `liveWriters`.
   */
  function freeRecord(
    ref: RecordRef,
    own: string,
    live: ReadonlySet<string> | null,
    liveWriters: Set<string>,
  ): boolean {
    const writerId = ref.key[3];
    if (deleting.has(refId(ref))) return false;
    if (writerId === own || writerId === UNOWNED_WRITER) return true;
    // Without Web Locks no other writer can be proved gone.
    if (live === null) return false;
    if (!live.has(`${WRITER_LOCK_PREFIX}${writerId}`)) return true;
    liveWriters.add(writerId);
    return false;
  }

  /**
   * A take moves the record at `from` to this writer's `owned`: it leaves a
   * hand-off of this instance's not landed yet, and it is neither placed nor
   * given back here until its restore settles. `undo` gets the steps that put
   * all of that back, for a take whose transaction does not land.
   */
  function takeBack(
    owned: RecordRef,
    from: RecordRef,
    undo: (() => void)[],
  ): void {
    const ownedId = refId(owned);
    for (const handOff of handingOff) {
      const ref = handOff.refs.get(ownedId);
      if (ref === undefined) continue;
      handOff.refs.delete(ownedId);
      undo.push(() => {
        handOff.refs.set(ownedId, ref);
      });
    }
    for (const id of [
      refId({ ...owned, key: unownedKey(owned.key) }),
      refId(from),
    ]) {
      const record = known.get(id);
      if (record === undefined) continue;
      known.delete(id);
      undo.push(() => {
        known.set(id, record);
      });
    }
    const given = givenBack.get(ownedId);
    if (given === undefined) return;
    givenBack.delete(ownedId);
    undo.push(() => {
      givenBack.set(ownedId, given);
    });
  }

  /** Marks `id` taken in `taken`, with the step that unmarks it. */
  function markTaken(
    taken: Set<string>,
    id: string,
    undo: (() => void)[],
  ): void {
    taken.add(id);
    undo.push(() => {
      taken.delete(id);
    });
  }

  /**
   * Retakes a task's records once a writer whose lock a take found held lets
   * it go (its tab closed or crashed), as a hand-off would.
   */
  function watchWriter(locks: LockManager, writerId: string, scope: string) {
    const scopes = watchedWriters.get(writerId);
    if (scopes !== undefined) {
      scopes.add(scope);
      return;
    }
    const watching = new Set([scope]);
    watchedWriters.set(writerId, watching);
    void locks
      .request(`${WRITER_LOCK_PREFIX}${writerId}`, () => {
        watchedWriters.delete(writerId);
        for (const watched of watching) {
          const parsed: unknown = JSON.parse(watched);
          if (
            !Array.isArray(parsed) ||
            typeof parsed[0] !== "string" ||
            typeof parsed[1] !== "string"
          )
            continue;
          for (const listener of [...handOffListeners])
            listener(parsed[0], parsed[1]);
        }
      })
      .catch(() => {
        watchedWriters.delete(writerId);
      });
  }

  /** Forgets this task's cuts in memory; `released` stops their writes too. */
  function forgetEpic(scope: string, released: boolean): void {
    for (const run of [...runs]) {
      if (run.entries.at(0)?.epicScope !== scope) continue;
      for (const entry of run.entries) {
        heldIds.delete(entry.id);
        if (!released) continue;
        entry.released = true;
        dirty.delete(entry);
      }
      run.entries.length = 0;
      forgetRunIfEmpty(run);
    }
  }

  function forgetRunIfEmpty(run: HeldRun): void {
    if (run.entries.length > 0) return;
    runs.delete(run);
    if (openRuns.get(run.scope) === run) openRuns.delete(run.scope);
  }

  function dropEntry(entry: HeldEntry): void {
    if (entry.released) return;
    entry.released = true;
    heldIds.delete(entry.id);
    dirty.delete(entry);
    const { run } = entry;
    const index = run.entries.indexOf(entry);
    run.entries.splice(index, 1);
    // The next cut's history is this cut's plus the frames it holds.
    const next = run.entries.at(index);
    if (next !== undefined) {
      if (entry.basisParts === null) {
        next.frames = [...entry.frames, ...next.frames];
      } else {
        next.basisParts = [...entry.basisParts, ...next.frames];
        next.frames = [];
      }
      markDirty(next);
    }
    enqueueDelete([cutRef(entry.key)]);
    forgetRunIfEmpty(run);
  }

  return {
    hold(accountSubject, epicId, cut) {
      if (indexedDBFactory() === undefined || entries.has(cut)) return;
      // An archive carries words a previous server acknowledged: they are
      // durable on that server and come back with it.
      const held = cut.readHeld?.() ?? null;
      if (held === null) return;
      const own = ensureWriter();
      const scope = JSON.stringify([accountSubject, epicId, cut.artifactId]);
      const open = openRuns.get(scope);
      const tail = open?.entries.at(-1);
      const frames =
        tail === undefined ? null : framesSince(held.basis, tail.basis);
      const run: HeldRun =
        open !== undefined && frames !== null
          ? open
          : { id: cut.cutId, scope, entries: [], nextOrder: 0 };
      if (run !== open) {
        runs.add(run);
        openRuns.set(scope, run);
      }
      const key: JournalKey = [
        accountSubject,
        epicId,
        cut.artifactId,
        own.id,
        cut.cutId,
      ];
      const first = run.entries.length === 0;
      const entry: HeldEntry = {
        key,
        id: keyId(key),
        epicScope: epicScope(accountSubject, epicId),
        clearRevision: currentClearRevision(),
        generation,
        run,
        basis: held.basis,
        fields: {
          version: RECORD_VERSION,
          docGuid: held.docGuid,
          attachment: cut.attachment,
          sequence: cut.sequence,
          run: run.id,
          order: run.nextOrder,
          update: held.update,
        },
        basisParts: first ? [encodeRendererBasis(held.basis)] : null,
        frames: first ? [] : (frames ?? []),
        released: false,
      };
      run.nextOrder += 1;
      run.entries.push(entry);
      entries.set(cut, entry);
      heldIds.add(entry.id);
      known.set(refId(cutRef(key)), {
        ref: cutRef(key),
        epicScope: entry.epicScope,
      });
      markDirty(entry);
    },

    release(cut) {
      const entry = entries.get(cut);
      if (entry === undefined) return;
      entries.delete(cut);
      dropEntry(entry);
    },

    releaseEpic(accountSubject, epicId) {
      if (indexedDBFactory() === undefined) return;
      const scope = epicScope(accountSubject, epicId);
      forgetEpic(scope, true);
      const records = recordsOf(scope);
      for (const ref of records)
        if (ref.store === PENDING_IMAGES_STORE) heldImages.delete(refId(ref));
      // Exactly the records whose words or images this instance placed. A
      // take not yet placed is not among them: it was never shown here.
      enqueueDelete(records);
    },

    handOff(accountSubject, epicId) {
      if (indexedDBFactory() === undefined) return;
      const scope = epicScope(accountSubject, epicId);
      forgetEpic(scope, false);
      ensureWriter();
      // An image kept in memory only has no record to hand off: it stays
      // owed here.
      const placed = recordsOf(scope).filter(
        (ref) =>
          ref.key[3] !== UNOWNED_WRITER &&
          (ref.store !== PENDING_IMAGES_STORE ||
            imagesOnDevice.has(refId(ref))),
      );
      for (const ref of placed) {
        known.delete(refId(ref));
        imagesOnDevice.delete(refId(ref));
        const handed: RecordRef = { ...ref, key: unownedKey(ref.key) };
        known.set(refId(handed), { ref: handed, epicScope: scope });
      }
      // The owner entries of the images it moves stand down once it lands.
      enqueueHandOff(accountSubject, epicId, [
        ...placed,
        ...takeGivenBack(scope),
      ]);
    },

    observeImagesHandedOff(listener) {
      imageHandOffListeners.add(listener);
      return () => {
        imageHandOffListeners.delete(listener);
      };
    },

    handOffGivenBack(accountSubject, epicId) {
      if (indexedDBFactory() === undefined) return;
      ensureWriter();
      enqueueHandOff(
        accountSubject,
        epicId,
        takeGivenBack(epicScope(accountSubject, epicId)),
      );
    },

    observeHandOffs(listener) {
      handOffListeners.add(listener);
      return () => {
        handOffListeners.delete(listener);
      };
    },

    take(accountSubject, epicId) {
      if (indexedDBFactory() === undefined) return Promise.resolve(null);
      const own = ensureWriter();
      const scope = epicScope(accountSubject, epicId);
      return serially(async (): Promise<HeldBodyRestore | null> => {
        if (!(await own.ready)) return null;
        const locks = webLocks();
        const live =
          locks === null
            ? null
            : new Set(
                ((await locks.query()).held ?? []).flatMap((lock) =>
                  lock.name === undefined ? [] : [lock.name],
                ),
              );
        const liveWriters = new Set<string>();
        const isFree = (key: JournalKey): boolean =>
          freeRecord(cutRef(key), own.id, live, liveWriters) &&
          (key[3] !== own.id ||
            (!heldIds.has(keyId(key)) && !takenIds.has(keyId(key))));
        const transaction = await openTransaction("readwrite");
        if (transaction === null) return null;
        const done = transactionDone(transaction);
        const store = transaction.objectStore(CUTS_STORE);
        const free: TakenRecord[] = [];
        const cursor = store.openCursor(epicRange(accountSubject, epicId));
        await new Promise<void>((resolve, reject) => {
          cursor.onerror = () =>
            reject(cursor.error ?? new Error("cursor failed"));
          cursor.onsuccess = () => {
            const at = cursor.result;
            if (at === null) {
              resolve();
              return;
            }
            const key = at.primaryKey;
            const record = readRecord(at.value);
            if (isJournalKey(key) && record !== null && isFree(key))
              free.push({ key, record });
            at.continue();
          };
        });
        const byRun = new Map<string, TakenRecord[]>();
        for (const taken of free) {
          const run = JSON.stringify([
            taken.key[2],
            taken.key[3],
            taken.record.run,
          ]);
          byRun.set(run, [...(byRun.get(run) ?? []), taken]);
        }
        const bodies = new Map<string, RestoredRun<TakenHeldEdit>[]>();
        const writes: Promise<void>[] = [];
        const undo: (() => void)[] = [];
        for (const records of byRun.values()) {
          const restored = restoreRun(records);
          if (restored === null) continue;
          const edits = restored.edits.map(
            ({ taken: { key, record }, edit }) => {
              // Rewritten under this writer in the read's own transaction, so
              // no other instance takes the same words meanwhile.
              const owned: JournalKey = [
                key[0],
                key[1],
                key[2],
                own.id,
                key[4],
              ];
              if (key[3] !== own.id) {
                writes.push(requestDone(store.delete([...key])));
                writes.push(requestDone(store.put(record, [...owned])));
              }
              takeBack(cutRef(owned), cutRef(key), undo);
              markTaken(takenIds, keyId(owned), undo);
              return { ...edit, key: owned };
            },
          );
          const artifactId = restored.artifactId;
          bodies.set(artifactId, [
            ...(bodies.get(artifactId) ?? []),
            { artifactId, sequence: restored.sequence, edits },
          ]);
        }
        try {
          await Promise.all([...writes, done]);
        } catch (error: unknown) {
          // The records stay where they were, and so does what this instance
          // knew of them.
          for (const step of undo.reverse()) step();
          throw error;
        }
        if (locks !== null)
          for (const writerId of liveWriters)
            watchWriter(locks, writerId, scope);
        return {
          accountSubject,
          epicId,
          bodies: [...bodies].map(([artifactId, runs]) => ({
            artifactId,
            edits: runs
              .sort((a, b) => a.sequence - b.sequence)
              .flatMap((run) => run.edits),
          })),
        };
      });
    },

    settle(edits, cuts) {
      const moved: RecordRef[] = [];
      for (const [index, edit] of edits.entries()) {
        takenIds.delete(keyId(edit.key));
        const cut = cuts[index] ?? null;
        // Its words are placed and held under the restored cut's own record.
        if (cut !== null && entries.has(cut)) moved.push(cutRef(edit.key));
        else giveBack(cutRef(edit.key));
      }
      enqueueDelete(moved);
    },

    abandon(restore) {
      for (const body of restore.bodies)
        for (const edit of body.edits) {
          takenIds.delete(keyId(edit.key));
          giveBack(cutRef(edit.key));
        }
    },

    forgetHeld() {
      // Records still to be written are written: forgetting memory releases
      // nothing.
      entries = new WeakMap();
      runs.clear();
      openRuns.clear();
      heldIds.clear();
    },

    keepImage(accountSubject, epicId, artifactId, image) {
      if (indexedDBFactory() === undefined) return { forget() {} };
      const own = ensureWriter();
      const ref: RecordRef = {
        store: PENDING_IMAGES_STORE,
        key: [accountSubject, epicId, artifactId, own.id, image.attachmentHash],
      };
      const id = refId(ref);
      heldImages.add(id);
      known.set(id, { ref, epicScope: epicScope(accountSubject, epicId) });
      imagePuts.push({
        ref,
        record: { ...image, version: RECORD_VERSION },
        clearRevision: currentClearRevision(),
        generation,
      });
      scheduleImageFlush();
      return {
        forget() {
          if (!heldImages.delete(id)) return;
          enqueueDelete([ref]);
        },
      };
    },

    takeImages(accountSubject, epicId) {
      if (indexedDBFactory() === undefined) return Promise.resolve([]);
      const own = ensureWriter();
      const scope = epicScope(accountSubject, epicId);
      return serially(async (): Promise<readonly TakenPendingImage[]> => {
        if (!(await own.ready)) return [];
        const locks = webLocks();
        const live =
          locks === null
            ? null
            : new Set(
                ((await locks.query()).held ?? []).flatMap((lock) =>
                  lock.name === undefined ? [] : [lock.name],
                ),
              );
        const liveWriters = new Set<string>();
        const waiting = artifactsWithPendingWords(scope);
        const isFree = (ref: RecordRef): boolean => {
          if (waiting.has(ref.key[2])) return false;
          const id = refId(ref);
          return (
            freeRecord(ref, own.id, live, liveWriters) &&
            (ref.key[3] !== own.id ||
              (!heldImages.has(id) && !takenImages.has(id)))
          );
        };
        const transaction = await openTransaction("readwrite");
        if (transaction === null) return [];
        const done = transactionDone(transaction);
        const store = transaction.objectStore(PENDING_IMAGES_STORE);
        // Keys first: only a free record's bytes are read.
        const freeRefs: RecordRef[] = [];
        await new Promise<void>((resolve, reject) => {
          const cursor = store.openKeyCursor(epicRange(accountSubject, epicId));
          cursor.onerror = () =>
            reject(cursor.error ?? new Error("cursor failed"));
          cursor.onsuccess = () => {
            const at = cursor.result;
            if (at === null) {
              resolve();
              return;
            }
            const key = at.primaryKey;
            if (isJournalKey(key)) {
              const ref: RecordRef = { store: PENDING_IMAGES_STORE, key };
              if (isFree(ref)) freeRefs.push(ref);
            }
            at.continue();
          };
        });
        const free = (
          await Promise.all(
            freeRefs.map(async (ref) => ({
              ref,
              image: readPendingImage(
                await requestValue(store.get([...ref.key])),
              ),
            })),
          )
        ).flatMap(({ ref, image }) => (image === null ? [] : [{ ref, image }]));
        const writes: Promise<void>[] = [];
        const undo: (() => void)[] = [];
        const taken = free.map(({ ref, image }): TakenPendingImage => {
          const { key } = ref;
          // Rewritten under this writer in the read's own transaction, as a
          // take of words is.
          const owned: RecordRef = {
            store: PENDING_IMAGES_STORE,
            key: [key[0], key[1], key[2], own.id, key[4]],
          };
          if (key[3] !== own.id) {
            writes.push(requestDone(store.delete([...key])));
            writes.push(
              requestDone(
                store.put({ version: RECORD_VERSION, ...image }, [
                  ...owned.key,
                ]),
              ),
            );
          }
          takeBack(owned, ref, undo);
          const id = refId(owned);
          markTaken(takenImages, id, undo);
          if (!imagesOnDevice.has(id)) markTaken(imagesOnDevice, id, undo);
          return {
            artifactId: key[2],
            image,
            forget() {
              if (!takenImages.delete(id)) return;
              enqueueDelete([owned]);
            },
          };
        });
        try {
          await Promise.all([...writes, done]);
        } catch (error: unknown) {
          // As for a take of words: nothing it changed here survives.
          for (const step of undo.reverse()) step();
          throw error;
        }
        if (locks !== null)
          for (const writerId of liveWriters)
            watchWriter(locks, writerId, scope);
        return taken;
      });
    },
  };
}

/** This app instance's journal. */
export const heldBodyJournal: HeldBodyJournal = createHeldBodyJournal();
