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
const SLOT_OWNER_ID = "slot-owner";
const SLOT_OWNER_WAIT_MS = 1_000;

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
  return inStore("readonly", (store, done) => {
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
    return await inStore<CryptoKeyPair>("readwrite", (store, done) => {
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

/** Which sign-in the shared slot belongs to, and since when (epoch ms). */
export interface SlotOwner {
  /** Its session family. `null`: nobody is signed in. */
  readonly family: string | null;
  readonly at: number;
}

/**
 * Kept here because this database is ordered: once a write is committed, every
 * tab reads it, which `localStorage` does not promise. `null` when nothing is
 * noted, or the browser gives no answer.
 */
export function readSlotOwner(): Promise<SlotOwner | null> {
  return inTime(
    inStore<SlotOwner | null>("readonly", (store, done) => {
      const read = store.get(SLOT_OWNER_ID);
      read.onsuccess = () =>
        done(isSlotOwner(read.result) ? read.result : null);
    }),
  );
}

export async function writeSlotOwner(owner: SlotOwner): Promise<void> {
  await inTime(
    inStore<null>("readwrite", (store, done) => {
      store.put(owner, SLOT_OWNER_ID);
      done(null);
    }),
  );
}

/** The slot's lock is held meanwhile: no answer must not hold every tab up. */
async function inTime<T>(answer: Promise<T>): Promise<T | null> {
  const late = Promise.withResolvers<null>();
  const timer = setTimeout(() => late.resolve(null), SLOT_OWNER_WAIT_MS);
  try {
    return await Promise.race([answer, late.promise]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function isSlotOwner(value: unknown): value is SlotOwner {
  return (
    isRecord(value) &&
    (value.family === null || typeof value.family === "string") &&
    typeof value.at === "number"
  );
}

/**
 * Runs `use` in one transaction and resolves with the value it hands to `done`,
 * once the transaction has committed.
 */
async function inStore<T>(
  mode: IDBTransactionMode,
  use: (store: IDBObjectStore, done: (value: T) => void) => void,
): Promise<T> {
  const database = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORE, mode);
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
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

function toKeyPair(value: unknown): CryptoKeyPair | null {
  return isKeyPair(value) ? value : null;
}

function isKeyPair(value: unknown): value is CryptoKeyPair {
  return isRecord(value) && "privateKey" in value && "publicKey" in value;
}
