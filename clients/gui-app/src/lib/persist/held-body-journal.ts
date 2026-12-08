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
 * place the same words.
 */
export const HELD_BODY_JOURNAL_DB_NAME = persistKey("held-body-journal");

const CUTS_STORE = "cuts";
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

export interface HeldBodyJournal {
  /** Keep `cut` on the device: the registry owes it from this turn. */
  hold(accountSubject: string, epicId: string, cut: RendererBodyCutRef): void;
  /** A server covered `cut`, or the person discarded it. */
  release(cut: RendererBodyCutRef): void;
  /**
   * The person discarded this task's unsaved words, or the task was deleted
   * or is no longer accessible: delete every record of it this instance
   * holds, and every handed-off one.
   */
  releaseEpic(accountSubject: string, epicId: string): void;
  /**
   * This instance let the task go without the person discarding it (a window
   * transfer, a draft swap, an identity change): its records stay, and any
   * instance may take them. Instances with the task open are told.
   */
  handOff(accountSubject: string, epicId: string): void;
  /** Called when another instance hands a task's records off. */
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
  /** Nothing restored the taken records; a later open may take them again. */
  abandon(restore: HeldBodyRestore): void;
  /**
   * The cuts in memory were dropped without being covered (sign-out, an
   * expired sign-in): their records stay, and this instance may take them on
   * a later open.
   */
  forgetHeld(): void;
}

/** An op on every record of one account's task. */
interface EpicOp {
  readonly kind: "delete-epic" | "hand-off";
  readonly accountSubject: string;
  readonly epicId: string;
  /** Records a take is still settling; neither deleted nor handed off. */
  readonly kept: ReadonlySet<string>;
  /**
   * When the op was issued. A record this instance wrote or took from then on
   * is newer than the op, so a retried op leaves it alone.
   */
  readonly epoch: number;
}

type JournalOp =
  /** The entry's record as it is when its transaction runs. */
  | { readonly kind: "put"; readonly entry: HeldEntry }
  | { readonly kind: "delete"; readonly key: JournalKey }
  | EpicOp;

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

/**
 * Visits every record in `range`, in the transaction that opened `store`, and
 * settles once the last one is visited.
 */
function eachRecord(
  store: IDBObjectStore,
  range: IDBKeyRange,
  visit: (at: IDBCursorWithValue) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const cursor = store.openCursor(range);
    cursor.onerror = () => {
      reject(cursor.error ?? new Error("cursor failed"));
    };
    cursor.onsuccess = () => {
      const at = cursor.result;
      if (at === null) {
        resolve();
        return;
      }
      visit(at);
      at.continue();
    };
  });
}

export function createHeldBodyJournal(): HeldBodyJournal {
  let writer: { readonly id: string; readonly ready: Promise<void> } | null =
    null;
  let database: Promise<IDBDatabase | null> | null = null;
  /** Another context is deleting or upgrading the database: this page writes no more. */
  let closed = false;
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
  /** Counts the task-wide ops issued; see `keyEpochs`. */
  let epoch = 0;
  /** The `epoch` at which this instance last wrote or took each of its records. */
  const keyEpochs = new Map<string, number>();
  /** Task-wide ops issued and not yet landed. */
  const unlanded = new Set<EpicOp>();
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

  function ensureWriter(): {
    readonly id: string;
    readonly ready: Promise<void>;
  } {
    if (writer !== null) return writer;
    const id = crypto.randomUUID();
    const locks = webLocks();
    const ready =
      locks === null
        ? Promise.resolve()
        : new Promise<void>((granted) => {
            locks
              .request(
                `${WRITER_LOCK_PREFIX}${id}`,
                () =>
                  new Promise<never>(() => {
                    granted();
                  }),
              )
              .catch((error: unknown) => {
                appLogger.warn("[held-body-journal] writer lock refused", {
                  error: describeLogError(error),
                });
                granted();
              });
          });
    writer = { id, ready };
    openHandOffChannel();
    return writer;
  }

  function openDatabase(): Promise<IDBDatabase | null> {
    const factory = indexedDBFactory();
    if (closed || factory === undefined) return Promise.resolve(null);
    database ??= new Promise((resolve) => {
      const request = factory.open(HELD_BODY_JOURNAL_DB_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(CUTS_STORE))
          request.result.createObjectStore(CUTS_STORE);
      };
      request.onsuccess = () => {
        const db = request.result;
        // Clear local app state deletes this database; never block it.
        db.onversionchange = () => {
          closed = true;
          database = null;
          db.close();
        };
        resolve(db);
      };
      request.onerror = () => {
        appLogger.warn("[held-body-journal] database did not open", {
          error: describeLogError(request.error),
        });
        database = null;
        resolve(null);
      };
    });
    return database;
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
          for (const op of ops)
            if (op.kind === "delete-epic" || op.kind === "hand-off")
              unlanded.delete(op);
        } catch (error: unknown) {
          appLogger.warn("[held-body-journal] write failed", {
            error: describeLogError(error),
          });
          retry(ops);
        }
      });
    });
  }

  /** Whether this instance wrote or took the record at `key` after `op` was issued. */
  function isNewerThan(op: EpicOp, key: JournalKey): boolean {
    return (keyEpochs.get(keyId(key)) ?? -1) >= op.epoch;
  }

  /** Whether `op` deletes the record at `key`, written by this instance (`own`) or handed off. */
  function deletesRecord(op: EpicOp, own: string, key: JournalKey): boolean {
    return (
      (key[3] === own || key[3] === UNOWNED_WRITER) &&
      !op.kept.has(keyId(key)) &&
      !isNewerThan(op, key)
    );
  }

  /**
   * Makes a failed transaction's writes again in one round, with whatever was
   * written meanwhile, after a wait that doubles each round up to
   * `MAX_RETRY_DELAY_MS`. Nothing is given up while its cut is owed. A run
   * whose first record has not landed keeps taking cuts: their records land in
   * the same transaction as it, or after it.
   */
  function retry(ops: readonly JournalOp[]): void {
    for (const op of ops) {
      if (op.kind !== "put") queue.push(op);
      else if (!op.entry.released) dirty.add(op.entry);
    }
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

  function enqueue(op: JournalOp): void {
    if (closed) return;
    queue.push(op);
    scheduleFlush();
  }

  function markDirty(entry: HeldEntry): void {
    if (closed) return;
    dirty.add(entry);
    scheduleFlush();
  }

  async function flush(ops: readonly JournalOp[]): Promise<void> {
    const own = ensureWriter();
    await own.ready;
    const db = await openDatabase();
    if (db === null) return;
    const transaction = db.transaction(CUTS_STORE, "readwrite");
    const done = transactionDone(transaction);
    const store = transaction.objectStore(CUTS_STORE);
    const clearRevision = currentClearRevision();
    const handedOff: {
      accountSubject: string;
      epicId: string;
      count: number;
    }[] = [];
    await Promise.all([
      applyOps(store, ops, { own: own.id, clearRevision, handedOff }),
      done,
    ]);
    for (const { accountSubject, epicId, count } of handedOff)
      if (count > 0) handOffs?.postMessage({ accountSubject, epicId });
  }

  /**
   * Makes `ops` in `store`'s transaction, in order. A task-wide op visits its
   * records before the next op starts, so a discard and a hand-off of the same
   * records never both act on one record.
   */
  async function applyOps(
    store: IDBObjectStore,
    ops: readonly JournalOp[],
    {
      own,
      clearRevision,
      handedOff,
    }: {
      readonly own: string;
      readonly clearRevision: number;
      readonly handedOff: {
        accountSubject: string;
        epicId: string;
        count: number;
      }[];
    },
  ): Promise<void> {
    for (const op of ops) {
      switch (op.kind) {
        case "put":
          // A write racing Clear is dropped. A sign-out or an account switch
          // keeps it: the key names the account.
          if (!op.entry.released && op.entry.clearRevision === clearRevision)
            store.put(recordOf(op.entry), [...op.entry.key]);
          break;
        case "delete":
          store.delete([...op.key]);
          break;
        case "delete-epic":
          await eachRecord(
            store,
            epicRange(op.accountSubject, op.epicId),
            (at) => {
              const key = at.primaryKey;
              if (isJournalKey(key) && deletesRecord(op, own, key)) at.delete();
            },
          );
          break;
        case "hand-off": {
          const handed = {
            accountSubject: op.accountSubject,
            epicId: op.epicId,
            count: 0,
          };
          handedOff.push(handed);
          await eachRecord(
            store,
            epicRange(op.accountSubject, op.epicId),
            (at) => {
              const key = at.primaryKey;
              if (
                !isJournalKey(key) ||
                key[3] !== own ||
                op.kept.has(keyId(key)) ||
                isNewerThan(op, key)
              )
                return;
              store.put(at.value, [
                key[0],
                key[1],
                key[2],
                UNOWNED_WRITER,
                key[4],
              ]);
              at.delete();
              handed.count += 1;
            },
          );
        }
      }
    }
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
    keyEpochs.delete(entry.id);
    enqueue({ kind: "delete", key: entry.key });
    forgetRunIfEmpty(run);
  }

  return {
    hold(accountSubject, epicId, cut) {
      if (closed || indexedDBFactory() === undefined || entries.has(cut))
        return;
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
      keyEpochs.set(entry.id, epoch);
      markDirty(entry);
    },

    release(cut) {
      const entry = entries.get(cut);
      if (entry === undefined) return;
      entries.delete(cut);
      dropEntry(entry);
    },

    releaseEpic(accountSubject, epicId) {
      if (closed || indexedDBFactory() === undefined) return;
      forgetEpic(epicScope(accountSubject, epicId), true);
      ensureWriter();
      // A take still settling is not part of what was discarded.
      epoch += 1;
      const op: EpicOp = {
        kind: "delete-epic",
        accountSubject,
        epicId,
        kept: new Set(takenIds),
        epoch,
      };
      unlanded.add(op);
      enqueue(op);
    },

    handOff(accountSubject, epicId) {
      if (closed || indexedDBFactory() === undefined) return;
      forgetEpic(epicScope(accountSubject, epicId), false);
      ensureWriter();
      epoch += 1;
      const op: EpicOp = {
        kind: "hand-off",
        accountSubject,
        epicId,
        kept: new Set(takenIds),
        epoch,
      };
      unlanded.add(op);
      enqueue(op);
    },

    observeHandOffs(listener) {
      handOffListeners.add(listener);
      return () => {
        handOffListeners.delete(listener);
      };
    },

    take(accountSubject, epicId) {
      if (closed || indexedDBFactory() === undefined)
        return Promise.resolve(null);
      const own = ensureWriter();
      return serially(async (): Promise<HeldBodyRestore | null> => {
        await own.ready;
        const db = await openDatabase();
        if (db === null) return null;
        const locks = webLocks();
        const live =
          locks === null
            ? null
            : new Set(
                ((await locks.query()).held ?? []).flatMap((lock) =>
                  lock.name === undefined ? [] : [lock.name],
                ),
              );
        // Words a discard that has not landed yet removes are not restored.
        const discards = [...unlanded].filter(
          (op) =>
            op.kind === "delete-epic" &&
            op.accountSubject === accountSubject &&
            op.epicId === epicId,
        );
        const isFree = (key: JournalKey): boolean =>
          !discards.some((op) => deletesRecord(op, own.id, key)) &&
          (key[3] === own.id
            ? !heldIds.has(keyId(key)) && !takenIds.has(keyId(key))
            : live === null || !live.has(`${WRITER_LOCK_PREFIX}${key[3]}`));
        const transaction = db.transaction(CUTS_STORE, "readwrite");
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
              takenIds.add(keyId(owned));
              keyEpochs.set(keyId(owned), epoch);
              return { ...edit, key: owned };
            },
          );
          const artifactId = restored.artifactId;
          bodies.set(artifactId, [
            ...(bodies.get(artifactId) ?? []),
            { artifactId, sequence: restored.sequence, edits },
          ]);
        }
        await Promise.all(writes);
        await done;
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
      for (const [index, edit] of edits.entries()) {
        const id = keyId(edit.key);
        takenIds.delete(id);
        const cut = cuts[index] ?? null;
        if (cut !== null && entries.has(cut))
          enqueue({ kind: "delete", key: edit.key });
      }
    },

    abandon(restore) {
      for (const body of restore.bodies)
        for (const edit of body.edits) takenIds.delete(keyId(edit.key));
    },

    forgetHeld() {
      // Records still to be written are written: forgetting memory releases
      // nothing.
      entries = new WeakMap();
      runs.clear();
      openRuns.clear();
      heldIds.clear();
    },
  };
}

/** This app instance's journal. */
export const heldBodyJournal: HeldBodyJournal = createHeldBodyJournal();
