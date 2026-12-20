/** Serializes shared browser buckets with a clear or account retirement. */
export function withAccountStorageLock<T>(
  run: () => T | Promise<T>,
): T | Promise<T> {
  const browser: { readonly locks?: LockManager } = navigator;
  return browser.locks === undefined
    ? run()
    : browser.locks.request("traycer-account-retirement", run);
}

export function requireAccountStorageLock<T>(
  run: () => T | Promise<T>,
): Promise<T> {
  const browser: { readonly locks?: LockManager } = navigator;
  if (browser.locks === undefined)
    return Promise.reject(
      new Error("Exclusive browser storage is unavailable"),
    );
  return browser.locks.request("traycer-account-retirement", run);
}
