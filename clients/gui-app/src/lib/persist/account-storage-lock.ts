import { isMobileApp } from "@/lib/mobile-app";
import { persistKey } from "./keys";

/** The installed app has a single writer. Browser tabs need an exclusive grant. */
export function supportsExclusiveDraftWrites(): boolean {
  const browser: { readonly locks?: LockManager } = navigator;
  return isMobileApp() || browser.locks !== undefined;
}

// The packaged phone app has one writer document. Copies of this module in
// that document must share the queue even during a reentrant storage write.
// Web Locks, when available, also serialize other windows.
const documentTail = Symbol.for("traycer.account-storage.tail");

function withDocumentLock<T>(run: () => T | Promise<T>): T | Promise<T> {
  const page: Document & { [documentTail]?: Promise<void> } = document;
  const previous = page[documentTail];
  let complete!: () => void;
  const turn = new Promise<void>((resolve) => {
    complete = resolve;
  });
  page[documentTail] = turn;
  const release = (): void => {
    if (page[documentTail] === turn) delete page[documentTail];
    complete();
  };
  if (previous) return previous.then(run).finally(release);

  // Retirement can remove an account's buckets before its caller rebinds.
  // Preserve the inline result for a free, synchronous critical section.
  try {
    const result = run();
    if (
      result !== null &&
      (typeof result === "object" || typeof result === "function") &&
      "then" in result &&
      typeof result.then === "function"
    )
      return Promise.resolve(result).finally(release);
    release();
    return result;
  } catch (error) {
    release();
    throw error;
  }
}

type DraftTurn = typeof withDraftStorageTurn;
const direct: DraftTurn = (_, run) => run();

/** Serializes shared browser buckets with a clear or account retirement. */
export function withAccountStorageLock<T>(
  run: (turn: DraftTurn) => T | Promise<T>,
): T | Promise<T> {
  const browser: { readonly locks?: LockManager } = navigator;
  const locks = browser.locks;
  if (locks !== undefined)
    return locks.request("traycer-account-retirement", () => run(direct));
  // The manager can appear while this request waits behind a document
  // writer. Only the route chosen on entry knows which grant it obtained.
  const turn = isMobileApp() ? direct : withDraftStorageTurn;
  return withDocumentLock(() => run(turn));
}

/** Enter immediately when possible, but always report failure to the caller's promise. */
export function requireAccountStorageLock<T>(
  run: (turn: DraftTurn) => T | Promise<T>,
): Promise<T> {
  try {
    // Return the browser's own promise so a refusal is observed before
    // subsequent requests settle.
    return Promise.resolve(withAccountStorageLock(run));
  } catch (error) {
    return Promise.reject(
      error instanceof Error || error instanceof DOMException
        ? error
        : new Error("Storage request failed", { cause: error }),
    );
  }
}

// Called inside the account queue. Only a successful request on the shared
// readwrite transaction serializes cooperating browser documents. No draft
// bytes or lock records are stored here. Keep the callback synchronous.
function withDraftStorageTurn<T>(
  operation: "save" | "delete" | "clear",
  run: () => T,
): T | Promise<T> {
  // Preserve the existing document-only save and Clear paths when storage
  // is disabled. Neither can promise exclusion from an IDB-capable sibling.
  const unavailable = (): T => {
    if (operation === "delete")
      throw new Error("Draft arbitration unavailable");
    return run();
  };
  let open: IDBOpenDBRequest;
  try {
    open = globalThis.indexedDB.open(persistKey("draft-turns"), 1);
  } catch {
    return unavailable();
  }

  return new Promise<T>((resolve, reject) => {
    let finished = false;
    const enter = (work: () => T) => {
      if (finished) return;
      // A later transaction abort cannot roll back a localStorage append.
      // Its completion (including pending Retry) remains the caller's own.
      finished = true;
      try {
        resolve(work());
      } catch (error) {
        reject(
          error instanceof Error
            ? error
            : new Error("Draft operation failed", { cause: error }),
        );
      }
    };
    const refuse = () => {
      // Clear already stopped the editors. Even an aborted grant must let
      // the original token rotation and sweep finish exactly once.
      if (operation === "clear") return enter(run);
      if (finished) return;
      finished = true;
      reject(new Error("Draft storage turn interrupted"));
    };
    open.onblocked = refuse;
    open.onerror = () => enter(unavailable);
    open.onupgradeneeded = () => {
      if (finished) open.transaction?.abort();
      else open.result.createObjectStore("turns");
    };
    open.onsuccess = () => {
      const db = open.result;
      try {
        if (finished) return;
        const turn = db.transaction("turns", "readwrite");
        turn.onabort = refuse;
        const request = turn.objectStore("turns").count();
        request.onerror = refuse;
        request.onsuccess = () => enter(run);
      } catch {
        refuse();
      } finally {
        // close waits for an existing transaction and never holds up upgrades.
        db.close();
      }
    };
  });
}
