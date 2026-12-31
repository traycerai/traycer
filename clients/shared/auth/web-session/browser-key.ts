import { isRecord } from "../refresh-request";

/**
 * The key a web sign-in is tied to: one per browser profile, in its own small
 * IndexedDB database. The private half cannot be read out, so a stored sign-in
 * copied to another browser is of no use there. It stays after a sign-out: it
 * is worth nothing alone, and the next sign-in uses it again.
 *
 * The name keeps clear of `traycer-gui-app:`, which "clear local app state"
 * deletes.
 */
const DATABASE = "traycer-browser-key";
const STORE = "keys";
const KEY_ID = "sign-in";
const SLOT_NOTE_ID = "slot-owner";
const SLOT_NOTE_WAIT_MS = 1_000;

/** The browser does not keep the key. The message is shown to the person. */
export class BrowserKeyUnavailableError extends Error {
  constructor(cause: unknown) {
    super(
      "This browser is blocking storage that Traycer needs to keep your sign-in safe. Allow site data for this site, or use a normal window.",
      { cause },
    );
    this.name = "BrowserKeyUnavailableError";
  }
}

/** The stored key, or `null` when there is none. Rejects when unreadable. */
export function readBrowserKey(): Promise<CryptoKeyPair | null> {
  return inStore("readonly", null, (store, done) => {
    const read = store.get(KEY_ID);
    read.onsuccess = () => done(toKeyPair(read.result));
  });
}

/**
 * The stored key, made first when there is none. Two tabs making one at once
 * end with the same: the loser of the transaction uses the winner's. Rejects
 * with {@link BrowserKeyUnavailableError} in a browser that does not keep it.
 */
export async function ensureBrowserKey(): Promise<CryptoKeyPair> {
  try {
    const existing = await readBrowserKey();
    if (existing !== null) return existing;
    const made = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign", "verify"],
    );
    return await inStore<CryptoKeyPair>("readwrite", null, (store, done) => {
      const read = store.get(KEY_ID);
      read.onsuccess = () => {
        const stored = toKeyPair(read.result);
        if (stored === null) store.put(made, KEY_ID);
        done(stored ?? made);
      };
    });
  } catch (error) {
    throw new BrowserKeyUnavailableError(error);
  }
}

/**
 * The `v` a brand new sign-in is stored with: 2 when this browser holds a key.
 * The request that returned the pair was sent with that key, so the server tied
 * the sign-in to it, and a build that cannot sign must leave the pair alone.
 */
export async function newSignInVersion(): Promise<1 | 2> {
  const key = await readBrowserKey().catch(() => null);
  return key === null ? 1 : 2;
}

/** The last write of the shared slot: its number, and whose it is. */
export interface SlotNote {
  readonly seq: number;
  /** The session family stored. `null`: nobody is signed in. */
  readonly family: string | null;
}

/**
 * Kept here because this database is ordered: once a write is committed, every
 * tab reads it, which `localStorage` does not promise. `null` when nothing is
 * noted, `undefined` when the browser gives no answer.
 */
export function readSlotNote(): Promise<SlotNote | null | undefined> {
  return inTime((signal) =>
    inStore<SlotNote | null>("readonly", signal, (store, done) => {
      const read = store.get(SLOT_NOTE_ID);
      read.onsuccess = () => done(isSlotNote(read.result) ? read.result : null);
    }),
  );
}

/**
 * `true` once committed. `false` when it was given up: then nothing of it is
 * written later, when the slot's lock is somebody else's.
 */
export async function writeSlotNote(note: SlotNote): Promise<boolean> {
  const written = await inTime((signal) =>
    inStore<true>("readwrite", signal, (store, done) => {
      store.put(note, SLOT_NOTE_ID);
      done(true);
    }),
  );
  return written === true;
}

/** The slot's lock is held meanwhile: no answer must not hold every tab up. */
async function inTime<T>(
  ask: (signal: AbortSignal) => Promise<T>,
): Promise<T | undefined> {
  const giveUp = new AbortController();
  const late = Promise.withResolvers<undefined>();
  const timer = setTimeout(() => {
    giveUp.abort();
    late.resolve(undefined);
  }, SLOT_NOTE_WAIT_MS);
  try {
    return await Promise.race([ask(giveUp.signal), late.promise]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

function isSlotNote(value: unknown): value is SlotNote {
  return (
    isRecord(value) &&
    (value.family === null || typeof value.family === "string") &&
    Number.isSafeInteger(value.seq)
  );
}

/**
 * Runs `use` in one transaction and resolves with the value it hands to `done`,
 * once the transaction has committed. After `signal` aborts no transaction
 * starts, and one under way is undone. One that is already committing cannot be,
 * and need not be: every transaction started later sees it.
 */
async function inStore<T>(
  mode: IDBTransactionMode,
  signal: AbortSignal | null,
  use: (store: IDBObjectStore, done: (value: T) => void) => void,
): Promise<T> {
  const database = await openDatabase();
  try {
    signal?.throwIfAborted();
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORE, mode);
      signal?.addEventListener("abort", () => {
        try {
          transaction.abort();
        } catch {
          // Committed, or committing.
        }
      });
      let settle = (): void =>
        reject(new Error("The browser key store gave no answer."));
      transaction.oncomplete = () => settle();
      transaction.onabort = () => reject(transaction.error);
      use(transaction.objectStore(STORE), (value) => {
        settle = () => resolve(value);
      });
    });
  } finally {
    database.close();
  }
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DATABASE, 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore(STORE);
    };
    open.onsuccess = () => {
      const database = open.result;
      // Or this connection would hold up a tab that deletes the database, and
      // every open that waits behind that.
      database.onversionchange = () => database.close();
      resolve(database);
    };
    open.onerror = () => reject(open.error);
  });
}

function toKeyPair(value: unknown): CryptoKeyPair | null {
  return isKeyPair(value) ? value : null;
}

function isKeyPair(value: unknown): value is CryptoKeyPair {
  return isRecord(value) && "privateKey" in value && "publicKey" in value;
}
