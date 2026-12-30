import { equalBytes } from "@/lib/equal-bytes";
import { z } from "zod";
import { promisifyRequest } from "idb-keyval";
import { appLogger } from "@/lib/logger";
import { persistKey } from "@/lib/persist/keys";
import { captureAccountWriteLifetime } from "@/lib/persist/preference-storage";
import type { RestoredRendererEdit } from "@/stores/epics/open-epic/runtime/worker/named-body-obligations";
import type {
  EditPlacement,
  PlacedEditNotes,
} from "@/stores/epics/open-epic/runtime/worker/owed-body-work";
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
/** An edit placed more often than this keeps its latest places. */
const PLACEMENT_LIMIT = 16;

// The five-part key holds the pending flags. Numeric children hold the immutable
// basis (-1) and frames (0 onward). One transaction installs or deletes a group.
type JournalKey = readonly [string, string, string, string, string];

/**
 * The third part of the key that says a task's access is in question. It lies
 * in the task's range, so a purge takes it along, and a reader of the batches
 * passes over it, also in an app that doesn't know it.
 */
const ACCESS_QUESTION = 0;

interface Frame {
  readonly sequence: number;
  readonly update: Uint8Array;
  readonly frames: readonly Uint8Array[];
  pending: boolean;
  placed: readonly EditPlacement[];
}

interface StoredBatch {
  readonly version: typeof RECORD_VERSION;
  readonly basis: Uint8Array;
  readonly docGuid: string;
  readonly attachment: string;
  /**
   * An edit of this record is placed in another document only after that is
   * noted. Only then does the absence of a note say that it never was.
   */
  notesEveryPlace: boolean;
  readonly edits: Frame[];
}

interface Batch {
  readonly key: JournalKey;
  storedCount: number;
  writeFailed: boolean;
  readonly data: StoredBatch;
  readonly clearRevision: number;
  readonly generation: number;
  tail: RendererBodyBasis | null;
  // Discard removes only edits authored or already placed in this window.
  custody: "held" | "claimed" | "unplaced" | "abandoned";
  readonly liveCuts: Set<RendererBodyCutRef>;
}

interface TakenHeldEdit extends RestoredRendererEdit {
  readonly batch: Batch;
  readonly index: number;
}

export interface ClaimedBody {
  readonly artifactId: string;
  readonly edits: readonly TakenHeldEdit[];
}

interface JournalObserver {
  /**
   * Kept edits of the task are free to be read: another window let go of them,
   * or a record of this one is given back and the device has it.
   */
  writerReleased(account: string, epic: string): void;
  stored(): void;
  faulted(): void;
  cleared(): void;
}

export interface HeldBodyJournal {
  /** Keep `cut` on the device: the registry owes it from this turn. */
  hold(accountSubject: string, epicId: string, cut: RendererBodyCutRef): void;
  /** Where the kept `cut` was placed: before this run, and from now on. */
  placements(cut: RendererBodyCutRef): PlacedEditNotes;
  /**
   * Notes that the artifact's kept edits are about to be placed in `docGuid`,
   * also those kept from now on. Settles once the device holds the notes, or
   * says that it does not. Null when there is nothing to wait for.
   */
  beginPlacing(
    accountSubject: string,
    body: { readonly epicId: string; readonly artifactId: string },
    docGuid: string,
  ): Promise<void> | null;
  /**
   * The task's kept edits are placed although the device has not taken the
   * notes. Until it has, they go without their deletions (`areLost`), and no
   * attempt waits for it again.
   */
  distrustPlaces(accountSubject: string, epicId: string): void;
  isStored(cut: RendererBodyCutRef): boolean;
  isWriteFailed(cut: RendererBodyCutRef): boolean;
  /** A server covered `cut`, or the person discarded it. */
  release(cut: RendererBodyCutRef): void;
  /**
   * A binding fence retired `cut` without a server covering it or the person
   * discarding it: keep its device copy and release custody once no live cut
   * references its batch so the task can restore again.
   */
  abandonCut(cut: RendererBodyCutRef): void;
  releaseEpic(accountSubject: string, epicId: string): void;
  purgeEpic(account: string, epic: string): void;
  /**
   * Notes on the device that the account may have lost the task. Its edits stay
   * until that is answered: by `closeAccessQuestion`, or by a purge.
   */
  openAccessQuestion(accountSubject: string, epicId: string): void;
  closeAccessQuestion(accountSubject: string, epicId: string): void;
  /**
   * The account's tasks with an open question, from this run and earlier ones.
   * A question about a task without kept edits is dropped: nothing hangs on it.
   */
  tasksWithOpenAccessQuestion(
    accountSubject: string,
  ): Promise<readonly string[]>;
  /** Whether any pending draft for `(accountSubject, epicId)` exists in memory or IndexedDB. */
  hasStoredTask(accountSubject: string, epicId: string): Promise<boolean>;
  closeTask(account: string, epic: string, keepHeld: boolean): void;
  observe(listener: JournalObserver): () => void;
  take(accountSubject: string, epicId: string): Promise<readonly ClaimedBody[]>;
  settle(
    edits: readonly TakenHeldEdit[],
    cuts: readonly (RendererBodyCutRef | null)[],
  ): void;
  abandon(body: ClaimedBody): void;
  forgetHeld(): void;
  flush(): Promise<void>;
}

function currentClearRevision(): number {
  return captureAccountWriteLifetime().clearRevision;
}

function epicScope(accountSubject: string, epicId: string): string {
  return JSON.stringify([accountSubject, epicId]);
}

function lockPrefix(account: string, epic: string): string {
  return WRITER_LOCK_PREFIX + epicScope(account, epic) + "/";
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

/** Whether `store` keeps edits of the task. An access question is none. */
function hasBatch(
  store: IDBObjectStore,
  account: string,
  epic: string,
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const request = store.openKeyCursor(epicRange(account, epic));
    request.onsuccess = () => {
      const at = request.result;
      if (at === null || isJournalKey(at.primaryKey)) resolve(at !== null);
      else at.continue();
    };
    request.onerror = () =>
      reject(request.error ?? new Error("Journal lookup failed"));
  });
}

// IndexedDB may return a byte array created in another realm.
const storedBytes = z
  .custom<Uint8Array>(
    (v) =>
      ArrayBuffer.isView(v) &&
      Object.prototype.toString.call(v) === "[object Uint8Array]",
  )
  .transform((bytes) =>
    bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes),
  );
const batchHeader = z.object({
  version: z.literal(RECORD_VERSION),
  docGuid: z.string(),
  attachment: z.string(),
  pending: z.array(z.boolean()).max(BATCH_LIMIT),
  // An older app neither writes nor keeps these two. A record without them
  // counts, so they never make it unreadable.
  notesEveryPlace: z.boolean().optional().catch(undefined),
  placed: z
    .array(
      z.array(
        z.object({
          docGuid: z.string(),
          as: z.union([z.enum(["announced", "typed"]), storedBytes]),
        }),
      ),
    )
    .optional()
    .catch(undefined),
});
const batchSlots = z.tuple([storedBytes]).rest(
  z.object({
    sequence: z.number(),
    frames: z.array(storedBytes),
    update: storedBytes,
  }),
);

function readBatch(
  value: unknown,
  parts: readonly unknown[],
): StoredBatch | null {
  const header = batchHeader.safeParse(value);
  if (!header.success || parts.length !== header.data.pending.length + 1)
    return null;
  const slots = batchSlots.safeParse(parts);
  if (!slots.success) return null;
  const [basis, ...frames] = slots.data;
  const { pending, placed, notesEveryPlace, ...source } = header.data;
  return {
    ...source,
    notesEveryPlace: notesEveryPlace === true && placed !== undefined,
    basis,
    edits: frames.map((f, i) => ({
      ...f,
      pending: pending[i],
      placed: placed?.[i] ?? [],
    })),
  };
}

/**
 * Notes a place of `edit`. How it went there replaces the note that it was
 * about to. Whether anything changed.
 */
function notePlace(
  data: StoredBatch,
  edit: Frame,
  place: EditPlacement,
): boolean {
  const others = edit.placed.filter(
    ({ docGuid, as }) => docGuid !== place.docGuid || as !== "announced",
  );
  const isKnown = others.some((known) => samePlacement(known, place));
  if (isKnown && others.length === edit.placed.length) return false;
  const placed = isKnown ? others : [...others, place];
  if (placed.length > PLACEMENT_LIMIT) data.notesEveryPlace = false;
  edit.placed = placed.slice(-PLACEMENT_LIMIT);
  return true;
}

function samePlacement(left: EditPlacement, right: EditPlacement): boolean {
  return (
    left.docGuid === right.docGuid &&
    (left.as === right.as ||
      (left.as instanceof Uint8Array &&
        right.as instanceof Uint8Array &&
        equalBytes(left.as, right.as)))
  );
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
      notesEveryPlace: data.notesEveryPlace,
      placed: data.edits.map((e) => (e.pending ? e.placed : [])),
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

interface TaskPurge {
  readonly range: IDBKeyRange;
  readonly done: PromiseWithResolvers<void>;
}

function createHeldBodyJournal(): HeldBodyJournal {
  const instance = crypto.randomUUID();
  const browser: {
    navigator?: { locks?: LockManager };
    indexedDB?: IDBFactory;
  } = globalThis;
  const locks = browser.navigator?.locks;
  const writers = new Map<string, string>();
  const claims = new Map<
    string,
    {
      account: string;
      epic: string;
      ready: Promise<boolean>;
      acquired: boolean | undefined;
      end: () => void;
      closing: boolean;
    }
  >();
  const watched = new Set<string>();
  const activeTasks = new Set<string>();
  let database: Promise<IDBDatabase> | null = null;
  /**
   * Bumped when another context deletes the database (Clear local app state):
   * a write of a record kept before it lands nowhere.
   */
  let generation = 0;
  let chain: Promise<void> = Promise.resolve();
  // Only the transaction that actually contained the bytes can vouch for them.
  const committed = new WeakSet<EditPlacement>();
  // One short wait per drain, even when hundreds of edits move together.
  // A stalled device must not stop a working connection.
  const deadlines = new WeakMap<Promise<void>, Promise<void>>();
  function waitForNotes(): Promise<void> {
    const existing = deadlines.get(chain);
    if (existing) return existing;
    const wait = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 250);
      void chain.then(() => {
        clearTimeout(timer);
        resolve();
      });
    });
    deadlines.set(chain, wait);
    return wait;
  }
  const batches = new Map<string, Batch>();
  const open = new Map<string, Batch>();
  const dirty = new Set<Batch>();
  const purges = new Map<string, TaskPurge>();
  let entries = new WeakMap<
    RendererBodyCutRef,
    {
      batch: Batch;
      index: number;
      placedEarlier: readonly EditPlacement[];
    }
  >();
  let abandonedCuts = new WeakSet<RendererBodyCutRef>();
  /** The document each body's kept edits were last to be placed in. */
  const placing = new Map<string, string>();
  /** The batches with a place the device has not taken yet. */
  const lacking = new Set<Batch>();
  /** Those of them no attempt waits for any more. */
  const overdue = new Set<Batch>();
  let draining = false;
  let wake = 0;
  const listeners = new Set<JournalObserver>();
  /** Batches given back that an open task hasn't been told about. */
  const givenBack = new Set<Batch>();

  // Queue behind the live writer. Its release wakes any open task, including
  // after a crash; the ensuing read competes for the durable claim.
  function watch(id: string, account: string, epic: string): void {
    if (
      !locks ||
      !activeTasks.has(epicScope(account, epic)) ||
      watched.has(id) ||
      claims.has(id)
    )
      return;
    watched.add(id);
    void locks
      .request(lockPrefix(account, epic) + id, () => {
        watched.delete(id);
        for (const listener of listeners)
          listener.writerReleased(account, epic);
      })
      .catch(() => watched.delete(id));
  }

  function announced(event: StorageEvent): void {
    if (event.key !== HELD_BODY_JOURNAL_DB_NAME || !event.newValue) return;
    try {
      const value: unknown = JSON.parse(event.newValue);
      if (
        Array.isArray(value) &&
        value.length === 3 &&
        value.every((v): v is string => typeof v === "string")
      )
        watch(value[2], value[0], value[1]);
    } catch {
      // An unrecognized notice does not identify a writer to watch.
    }
  }

  function claim(
    id: string,
    account: string,
    epic: string,
    announce: boolean,
  ): Promise<boolean> {
    const existing = claims.get(id);
    // A live cut holds this scope for its whole lifetime. Replace just the
    // failed lock attempt, so its original placement can become current.
    if (existing && (existing.acquired !== false || !announce))
      return existing.ready;
    if (!locks && !id.startsWith(instance + "/")) return Promise.resolve(false);
    const granted = Promise.withResolvers<boolean>();
    const release = Promise.withResolvers<void>();
    const attempt = {
      acquired: undefined,
      ready: granted.promise,
      end: release.resolve,
    };
    const scope = existing ?? { account, epic, closing: false, ...attempt };
    if (existing) Object.assign(existing, attempt);
    else claims.set(id, scope);
    if (!locks) granted.resolve(true);
    else {
      void locks
        .request(
          lockPrefix(account, epic) + id,
          { ifAvailable: true },
          (lock) => {
            granted.resolve(lock !== null);
            if (!lock) return;
            if (announce) {
              try {
                localStorage.setItem(
                  HELD_BODY_JOURNAL_DB_NAME,
                  JSON.stringify([account, epic, id]),
                );
                localStorage.removeItem(HELD_BODY_JOURNAL_DB_NAME);
              } catch {
                /* On open peers can also discover the scope from its records. */
              }
            }
            return release.promise;
          },
        )
        .catch(() => granted.resolve(false));
    }
    void granted.promise.then((ok) => {
      scope.acquired = ok;
      if (ok || announce || claims.get(id) !== scope) return;
      claims.delete(id);
      watch(id, account, epic);
    });
    return granted.promise;
  }

  function localWriter(account: string, epic: string): string {
    const task = epicScope(account, epic);
    let id = writers.get(task);
    if (!id) {
      id = instance + "/" + crypto.randomUUID();
      writers.set(task, id);
      void claim(id, account, epic, true);
    }
    return id;
  }

  async function openTransaction(
    mode: IDBTransactionMode,
    durability: IDBTransactionDurability,
  ): Promise<IDBTransaction> {
    if (!database) {
      const request = indexedDB.open(HELD_BODY_JOURNAL_DB_NAME, 1);
      request.onupgradeneeded = () =>
        request.result.createObjectStore(CUTS_STORE);
      const opened = promisifyRequest(request).then((db) => {
        const reset = () => {
          if (database === opened) database = null;
        };
        db.onclose = reset;
        db.onversionchange = () => {
          db.close();
          reset();
          generation++;
          batches.clear();
          open.clear();
          dirty.clear();
          for (const purge of purges.values()) purge.done.resolve();
          purges.clear();
          entries = new WeakMap();
          abandonedCuts = new WeakSet();
          placing.clear();
          lacking.clear();
          overdue.clear();
          writers.clear();
          for (const scope of claims.values()) scope.end();
          claims.clear();
          for (const listener of listeners) listener.cleared();
        };
        return db;
      });
      database = opened;
    }
    const opening = database;
    try {
      return (await opening).transaction(CUTS_STORE, mode, { durability });
    } catch (error: unknown) {
      if (database === opening) database = null;
      throw error;
    }
  }

  function releaseClosed(): void {
    // An in-flight drain has temporarily taken its batches out of dirty.
    if (draining) return;
    for (const [id, scope] of claims) {
      if (
        !scope.closing ||
        [...dirty].some((b) => b.key[3] === id) ||
        purges.has(epicScope(scope.account, scope.epic))
      )
        continue;
      for (const batch of batches.values()) {
        if (batch.key[3] !== id) continue;
        batches.delete(JSON.stringify(batch.key));
        const path = JSON.stringify(batch.key.slice(0, 3));
        if (open.get(path) === batch) open.delete(path);
      }
      claims.delete(id);
      scope.end();
    }
  }

  /**
   * An edit is about to be placed on the strength of its note, so a power loss
   * must not take the note back. Typing does not wait for the disk.
   */
  function durabilityOf(changed: readonly Batch[]): IDBTransactionDurability {
    return changed.some((batch) => lacking.has(batch)) ? "strict" : "default";
  }

  async function writeChanged(changed: readonly Batch[]): Promise<Batch[]> {
    const refused = new Set<string>();
    const writable = new Set<string>();
    await Promise.all(
      [...new Set(changed.map((b) => b.key[3]))].map(async (id) => {
        const scope = claims.get(id);
        if (!scope) return;
        // Closing stops new edits but this writer still owes its last batch.
        const local = id.startsWith(instance + "/");
        const granted = local
          ? await claim(id, scope.account, scope.epic, true)
          : await scope.ready;
        if (granted) writable.add(id);
        else if (local) refused.add(id);
      }),
    );
    const failed = changed.filter((batch) => refused.has(batch.key[3]));
    changed = changed.filter((batch) => writable.has(batch.key[3]));
    if (!changed.length && !purges.size) return failed;
    const transaction = await openTransaction(
      "readwrite",
      durabilityOf(changed),
    );
    const store = transaction.objectStore(CUTS_STORE);
    const removing = new Map(purges);
    const revision = currentClearRevision();
    const saved = changed
      .filter(
        (b) => b.generation === generation && b.clearRevision === revision,
      )
      .map((batch) => ({
        batch,
        key: batch.data.edits.some((e) => e.pending) ? batch.key : null,
        count: batch.data.edits.length,
        places: batch.data.edits.flatMap((edit) =>
          edit.pending ? edit.placed : [],
        ),
      }));
    const done = promisifyRequest(transaction);
    try {
      for (const { range } of removing.values()) store.delete(range);
      for (const { batch, key } of saved) {
        if (key === null) store.delete(groupRange(batch.key));
        if (key !== null) writeBatch(store, key, batch.data, batch.storedCount);
      }
    } catch (error: unknown) {
      transaction.abort();
      await done.catch(() => undefined);
      throw error;
    }
    await done;
    for (const [task, purge] of removing) {
      if (purges.get(task) !== purge) continue;
      purges.delete(task);
      purge.done.resolve();
    }
    for (const { batch, key, count, places } of saved) {
      for (const place of places) committed.add(place);
      batch.storedCount = key === null ? 0 : count;
      batch.writeFailed = false;
      if (key === null && !dirty.has(batch)) {
        batches.delete(JSON.stringify(batch.key));
        const path = JSON.stringify(batch.key.slice(0, 3));
        if (open.get(path) === batch) open.delete(path);
      }
    }
    settlePlaces(saved.map(({ batch }) => batch));
    announceStored(saved.map(({ batch }) => batch));
    return failed;
  }

  function announceStored(saved: readonly Batch[]): void {
    for (const listener of listeners) listener.stored();
    for (const batch of saved) announceGivenBack(batch);
  }

  /** A batch can be read only once the device has its last change. */
  function announceGivenBack(batch: Batch): void {
    if (dirty.has(batch) || !givenBack.delete(batch)) return;
    if (!batch.data.edits.some((edit) => edit.pending)) return;
    const [account, epic] = batch.key;
    for (const listener of listeners) listener.writerReleased(account, epic);
  }

  /** The device has taken `saved`, with the places noted in them. */
  function settlePlaces(saved: readonly Batch[]): void {
    for (const batch of saved) {
      if (dirty.has(batch)) continue;
      lacking.delete(batch);
      overdue.delete(batch);
    }
  }

  function distrustPlaces(account: string, epic: string): void {
    for (const batch of taskBatches(account, epic))
      if (lacking.has(batch)) overdue.add(batch);
  }

  /**
   * Notes that the edits of `batch` are about to be placed in `docGuid`, also
   * where one was before: it may go there another way this time.
   */
  function announce(batch: Batch, docGuid: string): void {
    if (batch.data.docGuid === docGuid) return;
    const announced: EditPlacement = { docGuid, as: "announced" };
    const unannounced = batch.data.edits.filter(
      ({ pending, placed }) =>
        pending && !placed.some((place) => samePlacement(place, announced)),
    );
    if (unannounced.length === 0) return;
    for (const edit of unannounced) notePlace(batch.data, edit, announced);
    lacking.add(batch);
    mark(batch);
  }

  function markWriteFailed(failedBatches: readonly Batch[]): void {
    let newlyFailed = false;
    for (const batch of failedBatches) {
      if (!batch.writeFailed) {
        batch.writeFailed = true;
        newlyFailed = true;
      }
    }
    if (newlyFailed) {
      for (const listener of listeners) listener.faulted();
    }
  }

  function scheduleDrain(): void {
    wake++;
    if (draining) return;
    draining = true;
    chain = chain.then(async () => {
      let retry = true;
      try {
        while (dirty.size || purges.size) {
          const started = wake;
          const changed = [...dirty];
          dirty.clear();
          let failed: readonly Batch[];
          try {
            failed = await writeChanged(changed);
          } catch (error: unknown) {
            appLogger.warn("[held-body-journal] write failed", {
              name:
                error instanceof DOMException ? error.name : "storage error",
            });
            failed = changed;
          }
          if (failed.length === 0 && purges.size === 0) {
            retry = true;
            continue;
          }
          const failedBatches = failed.filter(
            (b) =>
              b.generation === generation &&
              b.clearRevision === currentClearRevision(),
          );
          for (const batch of failedBatches) dirty.add(batch);
          if (!retry && started === wake) {
            markWriteFailed(failedBatches);
            break;
          }
          retry = started !== wake;
        }
      } finally {
        draining = false;
        releaseClosed();
      }
    });
  }

  function mark(batch: Batch): void {
    dirty.add(batch);
    scheduleDrain();
  }

  function noteAccessQuestion(
    account: string,
    epic: string,
    isOpen: boolean,
  ): void {
    if (!browser.indexedDB) return;
    const key = [account, epic, ACCESS_QUESTION];
    const revision = currentClearRevision();
    chain = chain.then(async () => {
      if (revision !== currentClearRevision()) return;
      try {
        const transaction = await openTransaction("readwrite", "default");
        const store = transaction.objectStore(CUTS_STORE);
        if (isOpen) store.put({ version: RECORD_VERSION }, key);
        else store.delete(key);
        await promisifyRequest(transaction);
      } catch (error: unknown) {
        appLogger.warn("[held-body-journal] access question not noted", {
          name: error instanceof DOMException ? error.name : "storage error",
        });
      }
    });
  }

  if (typeof document !== "undefined")
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden" && (dirty.size || purges.size))
        scheduleDrain();
    });

  function closeTask(account: string, epic: string, keepHeld: boolean): void {
    const task = epicScope(account, epic);
    if (!keepHeld) {
      writers.delete(task);
      activeTasks.delete(task);
    }
    for (const [id, scope] of claims) {
      if (scope.account !== account || scope.epic !== epic) continue;
      if (
        keepHeld &&
        [...batches.values()].some(
          (b) =>
            b.key[3] === id &&
            (b.custody === "held" || b.custody === "claimed"),
        )
      )
        continue;
      if (writers.get(task) === id) writers.delete(task);
      scope.closing = true;
    }
    void chain.then(releaseClosed);
  }

  function taskBatches(account: string, epic: string): Batch[] {
    return [...batches.values()].filter(
      ({ key }) => key[0] === account && key[1] === epic,
    );
  }

  function canRead(key: JournalKey): boolean {
    const batch = batches.get(JSON.stringify(key));
    return (
      !batch ||
      ((batch.custody === "unplaced" || batch.custody === "abandoned") &&
        !dirty.has(batch))
    );
  }

  /** Gives back what a fence left in a batch that no live cut is in any more. */
  function giveBackLeftEdits(batch: Batch): void {
    if (
      batch.custody !== "held" ||
      batch.liveCuts.size > 0 ||
      !batch.data.edits.some((edit) => edit.pending)
    )
      return;
    batch.custody = "abandoned";
    batch.tail = null;
    const path = JSON.stringify(batch.key.slice(0, 3));
    if (open.get(path) === batch) open.delete(path);
    givenBack.add(batch);
    mark(batch);
  }

  function appendRestoredBody(
    bodies: Map<string, TakenHeldEdit[]>,
    batch: Batch,
  ): void {
    const artifact = batch.key[2];
    const edits = bodies.get(artifact) ?? [];
    bodies.set(artifact, edits);
    // Without the promise, an edit may have been placed where nothing says so.
    const restored = batch.data.notesEveryPlace ? undefined : true;
    let basis: RendererBodyBasis = {
      update: batch.data.basis,
      previous: null,
      restored,
    };
    for (const [index, edit] of batch.data.edits.entries()) {
      for (const frame of edit.frames)
        basis = { update: frame, previous: basis, restored };
      // Binding an edit can announce the whole batch for a placing of this run.
      const placedEarlier = edit.placed;
      for (const place of placedEarlier) committed.add(place);
      if (edit.pending)
        edits.push({
          batch,
          index,
          bindDeviceCopy: (cut) => {
            entries.set(cut, { batch, index, placedEarlier });
            batch.liveCuts.add(cut);
            // A placing may be under way that this edit joins.
            const next = placing.get(JSON.stringify(batch.key.slice(0, 3)));
            if (next !== undefined) announce(batch, next);
          },
          placedIn: placedEarlier.map(({ docGuid }) => docGuid),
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
    hold(account, epic, cut) {
      if (!browser.indexedDB || entries.has(cut)) return;
      const held = cut.readHeld?.();
      if (!held) return;
      const writerId = localWriter(account, epic);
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
          storedCount: 0,
          writeFailed: false,
          clearRevision: currentClearRevision(),
          generation,
          data: {
            version: RECORD_VERSION,
            basis: encodeRendererBasis(held.basis),
            docGuid: held.docGuid,
            attachment: cut.attachment,
            notesEveryPlace: true,
            edits: [],
          },
          tail: null,
          custody: "held",
          liveCuts: new Set(),
        };
        batches.set(JSON.stringify(batch.key), batch);
        open.set(scope, batch);
      }
      batch.tail = held.basis;
      entries.set(cut, {
        batch,
        index: batch.data.edits.length,
        placedEarlier: [],
      });
      batch.liveCuts.add(cut);
      const next = placing.get(scope);
      batch.data.edits.push({
        sequence: cut.sequence,
        frames: frames ?? [],
        update: held.update,
        pending: true,
        placed:
          next === undefined || next === held.docGuid
            ? []
            : [{ docGuid: next, as: "announced" }],
      });
      mark(batch);
    },

    placements(cut) {
      const ref = entries.get(cut);
      const owner = ref && claims.get(ref.batch.key[3]);
      return {
        ...(ref === undefined
          ? {}
          : {
              check(placement: EditPlacement) {
                const { batch, index } = ref;
                const edit = batch.data.edits[index];
                const noted = edit.placed.find((place) =>
                  samePlacement(place, placement),
                );
                if (!draining && dirty.has(batch)) scheduleDrain();
                const durable = () =>
                  noted !== undefined && committed.has(noted);
                const written =
                  durable() || overdue.has(batch)
                    ? Promise.resolve()
                    : waitForNotes().then(() => {
                        if (
                          !durable() &&
                          lacking.has(batch) &&
                          !batch.writeFailed
                        )
                          overdue.add(batch);
                      });
                return {
                  written,
                  current: () =>
                    entries.get(cut) === ref &&
                    owner?.acquired === true &&
                    !owner.closing &&
                    claims.get(batch.key[3]) === owner &&
                    batch.generation === generation &&
                    batch.clearRevision === currentClearRevision() &&
                    batch.liveCuts.has(cut) &&
                    edit.pending &&
                    noted !== undefined &&
                    edit.placed.includes(noted) &&
                    (durable() || batch.writeFailed || overdue.has(batch)),
                };
              },
            }),
        earlier: entries.get(cut)?.placedEarlier ?? [],
        areLost() {
          const batch = entries.get(cut)?.batch;
          return batch !== undefined && lacking.has(batch);
        },
        add(placement) {
          const kept = entries.get(cut);
          if (kept === undefined) return;
          const edit = kept.batch.data.edits[kept.index];
          if (!edit.pending) return;
          if (notePlace(kept.batch.data, edit, placement)) {
            lacking.add(kept.batch);
            mark(kept.batch);
          }
        },
      };
    },

    beginPlacing(account, { epicId, artifactId }, docGuid) {
      if (!browser.indexedDB) return null;
      placing.set(JSON.stringify([account, epicId, artifactId]), docGuid);
      const kept = taskBatches(account, epicId).filter(
        ({ key, custody }) =>
          key[2] === artifactId &&
          (custody === "held" || custody === "claimed"),
      );
      for (const batch of kept) announce(batch, docGuid);
      if (!kept.some((b) => lacking.has(b) && !overdue.has(b))) return null;
      // After a failed write nothing is under way: this attempt asks again.
      if (!draining) scheduleDrain();
      return chain;
    },

    distrustPlaces,

    isStored(cut) {
      const ref = entries.get(cut);
      return (
        !!ref &&
        ref.index < ref.batch.storedCount &&
        ref.batch.data.edits[ref.index].pending &&
        !dirty.has(ref.batch)
      );
    },

    isWriteFailed(cut) {
      const ref = entries.get(cut);
      return (
        !!ref &&
        ref.batch.data.edits[ref.index].pending &&
        ref.batch.writeFailed
      );
    },

    release(cut) {
      const ref = entries.get(cut);
      if (ref === undefined) return;
      entries.delete(cut);
      ref.batch.liveCuts.delete(cut);
      const edit = ref.batch.data.edits[ref.index];
      if (ref.batch.custody === "claimed" || !edit.pending) return;
      edit.pending = false;
      if (!ref.batch.data.edits.some((e) => e.pending)) ref.batch.tail = null;
      giveBackLeftEdits(ref.batch);
      mark(ref.batch);
    },

    abandonCut(cut) {
      const ref = entries.get(cut);
      if (ref === undefined) return;
      entries.delete(cut);
      abandonedCuts.add(cut);
      ref.batch.liveCuts.delete(cut);
      ref.batch.tail = null;
      const path = JSON.stringify(ref.batch.key.slice(0, 3));
      if (open.get(path) === ref.batch) open.delete(path);
      if (ref.batch.liveCuts.size === 0) {
        ref.batch.custody =
          ref.batch.custody === "held" ? "abandoned" : "unplaced";
      }
    },

    releaseEpic(account, epic) {
      for (const batch of taskBatches(account, epic)) {
        if (batch.custody !== "held" && batch.custody !== "abandoned") continue;
        for (const edit of batch.data.edits) edit.pending = false;
        batch.tail = null;
        mark(batch);
      }
    },

    purgeEpic(account, epic) {
      if (!browser.indexedDB) return;
      for (const batch of taskBatches(account, epic)) {
        for (const edit of batch.data.edits) edit.pending = false;
        batch.tail = null;
      }
      const task = epicScope(account, epic);
      purges.set(task, {
        range: epicRange(account, epic),
        done: purges.get(task)?.done ?? Promise.withResolvers<void>(),
      });
      scheduleDrain();
      closeTask(account, epic, false);
    },

    openAccessQuestion(account, epic) {
      noteAccessQuestion(account, epic, true);
    },

    closeAccessQuestion(account, epic) {
      noteAccessQuestion(account, epic, false);
    },

    tasksWithOpenAccessQuestion(account) {
      if (!browser.indexedDB) return Promise.resolve([]);
      return chain.then(async () => {
        const transaction = await openTransaction("readwrite", "default");
        const store = transaction.objectStore(CUTS_STORE);
        const asked = await promisifyRequest(
          store.getAllKeys(IDBKeyRange.bound([account], [account, []])),
        );
        const epics = asked.flatMap((key) =>
          Array.isArray(key) &&
          key.length === 3 &&
          key[2] === ACCESS_QUESTION &&
          typeof key[1] === "string"
            ? [key[1]]
            : [],
        );
        const open: string[] = [];
        for (const epic of epics) {
          if (await hasBatch(store, account, epic)) open.push(epic);
          else store.delete([account, epic, ACCESS_QUESTION]);
        }
        return open;
      });
    },

    hasStoredTask(accountSubject, epicId) {
      if (!browser.indexedDB) return Promise.resolve(false);
      const task = epicScope(accountSubject, epicId);
      if (
        !purges.has(task) &&
        taskBatches(accountSubject, epicId).some((batch) =>
          batch.data.edits.some((edit) => edit.pending),
        )
      ) {
        return Promise.resolve(true);
      }
      return chain.then(async () => {
        if (
          taskBatches(accountSubject, epicId).some((batch) =>
            batch.data.edits.some((edit) => edit.pending),
          )
        ) {
          return true;
        }
        try {
          const tx = await openTransaction("readonly", "default");
          return await hasBatch(
            tx.objectStore(CUTS_STORE),
            accountSubject,
            epicId,
          );
        } catch {
          return false;
        }
      });
    },

    closeTask,

    observe(listener) {
      if (!listeners.size) window.addEventListener("storage", announced);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) window.removeEventListener("storage", announced);
      };
    },

    take(accountSubject, epicId) {
      if (!browser.indexedDB) return Promise.resolve([]);
      const task = epicScope(accountSubject, epicId);
      activeTasks.add(task);
      if (dirty.size) scheduleDrain();
      return chain.then(async () => {
        await purges.get(task)?.done.promise;
        const prefix = lockPrefix(accountSubject, epicId);
        const held = (await locks?.query())?.held ?? [];
        const live = new Set(
          held.flatMap(({ name }) =>
            name?.startsWith(prefix) ? [name.slice(prefix.length)] : [],
          ),
        );
        for (const id of live) watch(id, accountSubject, epicId);
        const lookup = await openTransaction("readonly", "default");
        const headers = await new Promise<JournalKey[]>((resolve, reject) => {
          const keys: JournalKey[] = [];
          const request = lookup
            .objectStore(CUTS_STORE)
            .openKeyCursor(epicRange(accountSubject, epicId));
          request.onsuccess = () => {
            const at = request.result;
            if (!at) {
              resolve(keys);
              return;
            }
            const key: unknown = at.primaryKey;
            if (!isJournalKey(key)) {
              at.continue();
              return;
            }
            keys.push(key);
            // Skip the immutable slots belonging to this batch.
            at.continue([...key, []]);
          };
          request.onerror = () =>
            reject(request.error ?? new Error("Journal lookup failed"));
        });
        const ids = [...new Set(headers.map((k) => k[3]))];
        const available = new Set(
          await Promise.all(
            ids.map(async (id) => {
              if (!claims.has(id) && live.has(id)) return null;
              return (await claim(id, accountSubject, epicId, false))
                ? id
                : null;
            }),
          ),
        );
        const owners = new Map(claims);
        const tx = await openTransaction("readonly", "default");
        const store = tx.objectStore(CUTS_STORE);
        const found: Batch[] = [];
        for (const key of headers) {
          if (!available.has(key[3]) || !canRead(key)) continue;
          const request = store.getAll(groupRange(key));
          request.onsuccess = () => {
            const values: unknown[] = request.result;
            const [header, ...parts] = values;
            const data = readBatch(header, parts);
            if (data)
              found.push({
                key,
                data,
                storedCount: data.edits.length,
                writeFailed: false,
                clearRevision: currentClearRevision(),
                generation,
                custody: "claimed",
                tail: null,
                liveCuts: new Set(),
              });
          };
        }
        await promisifyRequest(tx);
        const bodies = new Map<string, TakenHeldEdit[]>();
        for (const batch of found.sort(
          (a, b) =>
            (a.data.edits[0]?.sequence ?? 0) - (b.data.edits[0]?.sequence ?? 0),
        )) {
          const owner = owners.get(batch.key[3]);
          if (
            !canRead(batch.key) ||
            !owner ||
            claims.get(batch.key[3]) !== owner ||
            owner.closing ||
            batch.generation !== generation
          )
            continue;
          batches.set(JSON.stringify(batch.key), batch);
          appendRestoredBody(bodies, batch);
        }
        return [...bodies].map(([artifactId, edits]) => ({
          artifactId,
          edits,
        }));
      });
    },

    settle(edits, cuts) {
      for (const [i, { batch, index }] of edits.entries()) {
        const cut = cuts[i];
        if (!cut || abandonedCuts.has(cut)) {
          if (batch.liveCuts.size === 0 && batch.custody === "claimed") {
            batch.custody = "unplaced";
          }
          continue;
        }
        batch.custody = "held";
        // Coverage may arrive in the install before its placement promise settles.
        if (!entries.has(cut)) {
          batch.data.edits[index].pending = false;
          mark(batch);
        }
      }
      for (const { batch } of edits) giveBackLeftEdits(batch);
    },

    abandon(body) {
      for (const edit of body.edits) edit.batch.custody = "unplaced";
    },

    forgetHeld() {
      entries = new WeakMap();
      abandonedCuts = new WeakSet();
      for (const batch of batches.values()) batch.liveCuts.clear();
      placing.clear();
      lacking.clear();
      overdue.clear();
      activeTasks.clear();
      for (const scope of claims.values())
        closeTask(scope.account, scope.epic, false);
    },

    flush() {
      return chain;
    },
  };
}

export const heldBodyJournal: HeldBodyJournal = createHeldBodyJournal();
