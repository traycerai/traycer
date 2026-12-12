import { vi } from "vitest";

/**
 * Makes this device's storage refuse, with a quota error, the writes of the
 * Detailed view's two records and no other key. Call the returned function to
 * let them through again.
 */
export function refuseViewStorage(): () => void {
  // oxlint-disable-next-line typescript/unbound-method -- called back with the storage as `this` below
  const write = Storage.prototype.setItem;
  const refusing = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(function (this: Storage, key, value) {
      if (
        key.includes("courier-detailed-view") ||
        key.includes("courier-new-bots-view")
      ) {
        throw new DOMException("full", "QuotaExceededError");
      }
      write.call(this, key, value);
    });
  return () => {
    refusing.mockRestore();
  };
}
