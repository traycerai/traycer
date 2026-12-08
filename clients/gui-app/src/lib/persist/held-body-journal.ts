import * as Y from "yjs";
import { appLogger, describeLogError } from "@/lib/logger";
import { persistKey } from "@/lib/persist/keys";
import {
  accountWriteLifetimeCurrent,
  captureAccountWriteLifetime,
  type AccountWriteLifetime,
} from "@/lib/persist/preference-storage";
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
  readonly lifetime: AccountWriteLifetime;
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
  /** Delete every record of this task this instance holds: discarded, deleted or no longer accessible. */
  releaseEpic(accountSubject: string, epicId: string): void;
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

type JournalOp =
  | {
      readonly kind: "put";
      readonly key: JournalKey;
      readonly record: HeldCutRecord;
      readonly lifetime: AccountWriteLifetime;
    }
  | { readonly kind: "delete"; readonly key: JournalKey }
  | {
      readonly kind: "delete-epic";
      readonly accountSubject: string;
      readonly epicId: string;
      readonly kept: ReadonlySet<string>;
    };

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

  function writeDirty(): void {
    for (const entry of dirty)
      queue.push({
        kind: "put",
        key: entry.key,
        record: recordOf(entry),
        lifetime: entry.lifetime,
      });
    dirty.clear();
  }

  function scheduleFlush(): void {
    if (flushQueued) return;
    flushQueued = true;
    // One transaction for every write of this turn.
    queueMicrotask(() => {
      flushQueued = false;
      writeDirty();
      const ops = queue;
      queue = [];
      if (ops.length === 0) return;
      void serially(() => flush(ops)).catch((error: unknown) => {
        appLogger.warn("[held-body-journal] write failed", {
          error: describeLogError(error),
        });
      });
    });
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
    for (const op of ops) {
      if (op.kind === "put") {
        // A write racing Clear or an account switch is dropped.
        if (accountWriteLifetimeCurrent(op.lifetime))
          store.put(op.record, [...op.key]);
      } else if (op.kind === "delete") {
        store.delete([...op.key]);
      } else {
        const cursor = store.openCursor(
          epicRange(op.accountSubject, op.epicId),
        );
        cursor.onsuccess = () => {
          const at = cursor.result;
          if (at === null) return;
          const key = at.primaryKey;
          if (
            isJournalKey(key) &&
            key[3] === own.id &&
            !op.kept.has(keyId(key))
          )
            at.delete();
          at.continue();
        };
      }
    }
    await done;
  }

  function forgetRunIfEmpty(run: HeldRun): void {
    if (run.entries.length > 0) return;
    runs.delete(run);
    if (openRuns.get(run.scope) === run) openRuns.delete(run.scope);
  }

  function dropEntry(entry: HeldEntry): void {
    if (!heldIds.delete(entry.id)) return;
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
    enqueue({ kind: "delete", key: entry.key });
    forgetRunIfEmpty(run);
  }

  return {
    hold(accountSubject, epicId, cut) {
      if (closed || indexedDBFactory() === undefined || entries.has(cut))
        return;
      // An archive repeats words its renderer cut already holds here.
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
        lifetime: captureAccountWriteLifetime(),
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
      };
      run.nextOrder += 1;
      run.entries.push(entry);
      entries.set(cut, entry);
      heldIds.add(entry.id);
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
      const scope = epicScope(accountSubject, epicId);
      for (const run of [...runs]) {
        if (run.entries.at(0)?.epicScope !== scope) continue;
        for (const entry of run.entries) {
          heldIds.delete(entry.id);
          dirty.delete(entry);
        }
        run.entries.length = 0;
        forgetRunIfEmpty(run);
      }
      ensureWriter();
      // A take still settling is not part of what was discarded.
      enqueue({
        kind: "delete-epic",
        accountSubject,
        epicId,
        kept: new Set(takenIds),
      });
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
        const isFree = (key: JournalKey): boolean =>
          key[3] === own.id
            ? !heldIds.has(keyId(key)) && !takenIds.has(keyId(key))
            : live === null || !live.has(`${WRITER_LOCK_PREFIX}${key[3]}`);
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
      // This turn's words are written before memory lets them go.
      if (dirty.size > 0) {
        writeDirty();
        scheduleFlush();
      }
      entries = new WeakMap();
      runs.clear();
      openRuns.clear();
      heldIds.clear();
    },
  };
}

/** This app instance's journal. */
export const heldBodyJournal: HeldBodyJournal = createHeldBodyJournal();
