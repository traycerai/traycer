import { isMobileApp } from "@/lib/mobile-app";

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

/** Serializes shared browser buckets with a clear or account retirement. */
export function withAccountStorageLock<T>(
  run: () => T | Promise<T>,
): T | Promise<T> {
  const browser: { readonly locks?: LockManager } = navigator;
  const locks = browser.locks;
  return locks === undefined
    ? withDocumentLock(run)
    : locks.request("traycer-account-retirement", run);
}

/** Enter immediately when possible, but always report failure to the caller's promise. */
export function requireAccountStorageLock<T>(
  run: () => T | Promise<T>,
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
