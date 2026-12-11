/** Serializes shared browser buckets with a clear or account retirement. */
export function withAccountStorageLock<T>(
  run: () => T | Promise<T>,
): T | Promise<T> {
  const browser: { readonly locks?: LockManager } = navigator;
  return browser.locks === undefined
    ? run()
    : browser.locks.request("traycer-account-retirement", run);
}
