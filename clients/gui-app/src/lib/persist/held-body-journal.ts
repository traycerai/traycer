import { appLogger, describeLogError } from "@/lib/logger";
import { persistKey } from "@/lib/persist/keys";
import { captureAccountWriteLifetime } from "@/lib/persist/preference-storage";
import type { RestoredRendererEdit } from "@/stores/epics/open-epic/runtime/worker/named-body-obligations";
import {
  encodeRendererBasis,
  type RendererBodyBasis,
  type RendererBodyCutRef,
} from "@/stores/epics/open-epic/runtime/worker/renderer-body-cut";

export const HELD_BODY_JOURNAL_DB_NAME = persistKey("held-body-journal");
const CUTS_STORE = "cuts";
const RECORD_VERSION = 2;
const WRITER_LOCK_PREFIX = "held-body-writer:";
const BATCH_LIMIT = 32;
const RUN_LINK_FRAME_LIMIT = 512;
const UNOWNED_WRITER = "";
const HAND_OFF_CHANNEL = persistKey("held-body-journal");
type JournalKey = readonly [string, string, string, string, string];

interface Frame {
  readonly sequence: number;
  readonly update: Uint8Array;
  readonly frames: readonly Uint8Array[];
  pending: boolean;
}

interface StoredBatch {
  readonly version: typeof RECORD_VERSION;
  readonly basis: Uint8Array;
  readonly docGuid: string;
  readonly attachment: string;
  readonly edits: Frame[];
}

interface Batch {
  key: JournalKey;
  storedKey: JournalKey | null;
  storedCount: number;
  readonly data: StoredBatch;
  readonly clearRevision: number;
  readonly generation: number;
  tail: RendererBodyBasis | null;
  placed: boolean;
  inCare: boolean;
  claimed: boolean;
}

interface TakenHeldEdit extends RestoredRendererEdit {
  readonly batch: Batch;
  readonly index: number;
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
   * a later open.
   */
  forgetHeld(): void;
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

function readFrame(raw: unknown, pending: unknown): Frame | null {
  if (typeof raw !== "object" || raw === null) return null;
  const frame: Record<string, unknown> = { ...raw };
  const update = readBytes(frame.update);
  if (
    !update ||
    typeof frame.sequence !== "number" ||
    typeof pending !== "boolean" ||
    !Array.isArray(frame.frames)
  )
    return null;
  const frames = frame.frames.map(readBytes);
  if (!frames.every((f): f is Uint8Array => f !== null)) return null;
  return { update, frames, sequence: frame.sequence, pending };
}

/** The batch header marks pending frames. Its immutable bytes share the key prefix. */
function readBatch(
  value: unknown,
  parts: readonly unknown[],
): StoredBatch | null {
  if (typeof value !== "object" || value === null) return null;
  const data: Record<string, unknown> = { ...value };
  if (
    data.version !== RECORD_VERSION ||
    typeof data.docGuid !== "string" ||
    typeof data.attachment !== "string" ||
    !Array.isArray(data.pending) ||
    parts.length !== data.pending.length + 1
  )
    return null;
  const basis = readBytes(parts[0]);
  if (!basis) return null;
  const edits: Frame[] = [];
  for (const [i, raw] of parts.slice(1).entries()) {
    const edit = readFrame(raw, data.pending[i]);
    if (!edit) return null;
    edits.push(edit);
  }
  return {
    version: RECORD_VERSION,
    docGuid: data.docGuid,
    attachment: data.attachment,
    basis,
    edits,
  };
}

function groupRange(key: JournalKey): IDBKeyRange {
  return IDBKeyRange.bound([...key], [...key, []]);
}

function writeBatch(
  store: IDBObjectStore,
  key: JournalKey,
  data: StoredBatch,
  start: number,
): void {
  if (start === 0) store.put(data.basis, [...key, -1]);
  for (let i = start; i < data.edits.length; i++) {
    const frame = data.edits[i];
    store.put(
      {
        sequence: frame.sequence,
        update: frame.update,
        frames: frame.frames,
      },
      [...key, i],
    );
  }
  store.put(
    {
      version: data.version,
      docGuid: data.docGuid,
      attachment: data.attachment,
      pending: data.edits.map((e) => e.pending),
    },
    [...key],
  );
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

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("transaction failed"));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("transaction aborted"));
  });
}

function createHeldBodyJournal(): HeldBodyJournal {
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
  let chain: Promise<void> = Promise.resolve();
  const batches = new Set<Batch>();
  const open = new Map<string, Batch>();
  const dirty = new Set<Batch>();
  let entries = new WeakMap<
    RendererBodyCutRef,
    { batch: Batch; index: number }
  >();
  let draining = false;
  let wake = 0;
  /** Writers whose lock a take found held, watched until it is let go. */
  const watchedWriters = new Map<string, Set<string>>();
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
      const request = factory.open(HELD_BODY_JOURNAL_DB_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(CUTS_STORE))
          request.result.createObjectStore(CUTS_STORE);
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

  function forgetCleared(): void {
    generation++;
    batches.clear();
    open.clear();
    dirty.clear();
    entries = new WeakMap();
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
      return db.transaction(CUTS_STORE, mode);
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

  async function writeChanged(changed: readonly Batch[]): Promise<void> {
    if (!(await ensureWriter().ready)) return;
    const transaction = await openTransaction("readwrite");
    if (transaction === null) return;
    const store = transaction.objectStore(CUTS_STORE);
    const revision = currentClearRevision();
    const saved = changed
      .filter(
        (b) => b.generation === generation && b.clearRevision === revision,
      )
      .map((batch) => ({
        batch,
        key: batch.data.edits.some((e) => e.pending) ? batch.key : null,
        count: batch.data.edits.length,
      }));
    const done = transactionDone(transaction);
    try {
      for (const { batch, key } of saved) {
        if (batch.storedKey !== null && key !== batch.storedKey)
          store.delete(groupRange(batch.storedKey));
        if (key !== null)
          writeBatch(
            store,
            key,
            batch.data,
            key === batch.storedKey ? batch.storedCount : 0,
          );
      }
    } catch (error: unknown) {
      transaction.abort();
      await done.catch(() => undefined);
      throw error;
    }
    await done;
    for (const { batch, key, count } of saved) {
      batch.storedKey = key;
      batch.storedCount = count;
      if (key === null && !dirty.has(batch)) batches.delete(batch);
      if (key?.[3] === UNOWNED_WRITER)
        handOffs?.postMessage({
          accountSubject: key[0],
          epicId: key[1],
        });
    }
  }

  function scheduleDrain(): void {
    wake++;
    if (draining) return;
    draining = true;
    void serially(async () => {
      let retry = true;
      try {
        while (dirty.size > 0) {
          const started = wake;
          const changed = [...dirty];
          dirty.clear();
          try {
            await writeChanged(changed);
            retry = true;
          } catch (error: unknown) {
            appLogger.warn("[held-body-journal] write failed", {
              error: describeLogError(error),
            });
            for (const batch of changed.filter(
              (b) => b.generation === generation,
            ))
              dirty.add(batch);
            if (!retry && started === wake) break;
            retry = started !== wake;
          }
        }
      } finally {
        draining = false;
      }
    });
  }

  function mark(batch: Batch): void {
    dirty.add(batch);
    scheduleDrain();
  }

  if (typeof document !== "undefined")
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden" && dirty.size > 0)
        scheduleDrain();
    });

  function handOff(account: string, epic: string, unplacedOnly: boolean): void {
    for (const batch of batches) {
      const [a, e, artifact, writerId, id] = batch.key;
      if (
        a !== account ||
        e !== epic ||
        writerId === UNOWNED_WRITER ||
        batch.claimed ||
        (unplacedOnly && batch.placed)
      )
        continue;
      batch.tail = null;
      batch.inCare = false;
      batch.key = [a, e, artifact, UNOWNED_WRITER, id];
      mark(batch);
    }
  }

  return {
    hold(account, epic, cut) {
      if (indexedDBFactory() === undefined || entries.has(cut)) return;
      const held = cut.readHeld?.();
      if (!held) return;
      const writerId = ensureWriter().id;
      const scope = JSON.stringify([account, epic, cut.artifactId]);
      let batch = open.get(scope);
      const frames =
        batch?.tail &&
        batch.key[3] === writerId &&
        batch.data.edits.length < BATCH_LIMIT &&
        batch.data.docGuid === held.docGuid &&
        batch.data.attachment === cut.attachment
          ? framesSince(held.basis, batch.tail)
          : null;
      if (batch === undefined || frames === null) {
        batch = {
          key: [account, epic, cut.artifactId, writerId, cut.cutId],
          storedKey: null,
          storedCount: 0,
          clearRevision: currentClearRevision(),
          generation,
          data: {
            version: RECORD_VERSION,
            basis: encodeRendererBasis(held.basis),
            docGuid: held.docGuid,
            attachment: cut.attachment,
            edits: [],
          },
          tail: null,
          placed: true,
          inCare: true,
          claimed: false,
        };
        batches.add(batch);
        open.set(scope, batch);
      }
      batch.tail = held.basis;
      entries.set(cut, { batch, index: batch.data.edits.length });
      batch.data.edits.push({
        sequence: cut.sequence,
        frames: frames ?? [],
        update: held.update,
        pending: true,
      });
      mark(batch);
    },

    release(cut) {
      const ref = entries.get(cut);
      if (ref === undefined) return;
      entries.delete(cut);
      const edit = ref.batch.data.edits[ref.index];
      if (ref.batch.claimed || !edit.pending) return;
      edit.pending = false;
      if (!ref.batch.data.edits.some((e) => e.pending)) ref.batch.tail = null;
      mark(ref.batch);
    },

    releaseEpic(account, epic) {
      for (const batch of batches) {
        if (!batch.placed || batch.key[0] !== account || batch.key[1] !== epic)
          continue;
        for (const edit of batch.data.edits) edit.pending = false;
        batch.tail = null;
        mark(batch);
      }
    },

    handOff(account, epic) {
      handOff(account, epic, false);
    },
    handOffGivenBack(account, epic) {
      handOff(account, epic, true);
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
      return serially(async () => {
        if (!(await own.ready)) return null;
        const locks = webLocks();
        const live =
          locks === null
            ? null
            : new Set(((await locks.query()).held ?? []).map((l) => l.name));
        const tx = await openTransaction("readwrite");
        if (!tx) return null;
        const store = tx.objectStore(CUTS_STORE);
        const found: Batch[] = [];
        const known = new Map(
          [...batches]
            .filter((b) => b.storedKey !== null)
            .map((b) => [JSON.stringify(b.storedKey), b]),
        );
        const cursor = store.openCursor(epicRange(accountSubject, epicId));
        cursor.onsuccess = () => {
          const at = cursor.result;
          if (!at) {
            if (tx.error !== null) return;
            for (const batch of found) {
              if (batch.storedKey === batch.key || batch.storedKey === null)
                continue;
              store.delete(groupRange(batch.storedKey));
              writeBatch(store, batch.key, batch.data, 0);
              batch.storedKey = batch.key;
            }
            return;
          }
          const key = at.primaryKey;
          if (isJournalKey(key)) {
            const batch = known.get(keyId(key));
            const writerId = key[3];
            if (
              writerId !== own.id &&
              writerId !== UNOWNED_WRITER &&
              (live === null || live.has(WRITER_LOCK_PREFIX + writerId))
            ) {
              if (locks !== null)
                watchWriter(locks, writerId, epicScope(accountSubject, epicId));
            } else if (
              !(batch && (batch.claimed || batch.inCare || dirty.has(batch)))
            ) {
              const header: unknown = at.value;
              const parts = store.getAll(
                IDBKeyRange.bound([...key], [...key, []], true),
              );
              parts.onsuccess = () => {
                const data = readBatch(header, parts.result);
                if (data && !(batch && dirty.has(batch))) {
                  const owned: JournalKey =
                    writerId === own.id
                      ? key
                      : [key[0], key[1], key[2], own.id, key[4]];
                  found.push({
                    key: owned,
                    storedKey: key,
                    storedCount: data.edits.length,
                    data,
                    clearRevision: currentClearRevision(),
                    generation,
                    claimed: true,
                    placed: false,
                    inCare: false,
                    tail: null,
                  });
                }
              };
            }
          }
          at.continue();
        };
        await transactionDone(tx);
        const bodies = new Map<string, TakenHeldEdit[]>();
        for (const batch of found.sort(
          (a, b) =>
            (a.data.edits[0]?.sequence ?? 0) - (b.data.edits[0]?.sequence ?? 0),
        )) {
          for (const previous of batches) {
            if (
              previous.key[4] === batch.key[4] &&
              previous.key[0] === accountSubject &&
              previous.key[1] === epicId &&
              !dirty.has(previous)
            )
              batches.delete(previous);
          }
          batches.add(batch);
          const artifact = batch.key[2];
          const edits = bodies.get(artifact) ?? [];
          bodies.set(artifact, edits);
          let basis: RendererBodyBasis = {
            update: batch.data.basis,
            previous: null,
          };
          for (const [index, edit] of batch.data.edits.entries()) {
            for (const frame of edit.frames)
              basis = { update: frame, previous: basis };
            if (edit.pending)
              edits.push({
                batch,
                index,
                bindDeviceCopy: (cut) => entries.set(cut, { batch, index }),
                source: {
                  docGuid: batch.data.docGuid,
                  attachment: batch.data.attachment,
                },
                basis,
                update: edit.update,
              });
          }
        }
        return {
          accountSubject,
          epicId,
          bodies: [...bodies].map(([artifactId, edits]) => ({
            artifactId,
            edits,
          })),
        };
      });
    },

    settle(edits, cuts) {
      for (const [i, { batch, index }] of edits.entries()) {
        batch.claimed = false;
        const cut = cuts[i];
        if (!cut) continue;
        batch.placed = true;
        batch.inCare = true;
        // Coverage may arrive in the install before its placement promise settles.
        if (!entries.has(cut)) {
          batch.data.edits[index].pending = false;
          mark(batch);
        }
      }
    },

    abandon(restore) {
      for (const body of restore.bodies)
        for (const edit of body.edits) edit.batch.claimed = false;
    },

    forgetHeld() {
      entries = new WeakMap();
      open.clear();
      for (const batch of batches) {
        batch.tail = null;
        batch.inCare = false;
      }
    },
  };
}

export const heldBodyJournal: HeldBodyJournal = createHeldBodyJournal();
