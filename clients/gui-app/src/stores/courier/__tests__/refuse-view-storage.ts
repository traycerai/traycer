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

/**
 * Makes this device's storage refuse, with a quota error, the writes of the
 * per-chat record that `refuses` names, given what the record holds now and
 * the value being written. Every other key, and the new-bots default, is
 * written as usual. Call the returned function to let writes through again.
 */
export function refuseChatViewStorage(
  refuses: (current: string | null, next: string) => boolean,
): () => void {
  // oxlint-disable-next-line typescript/unbound-method -- called back with the storage as `this` below
  const write = Storage.prototype.setItem;
  const refusing = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(function (this: Storage, key, value) {
      if (
        key.includes("courier-detailed-view") &&
        refuses(this.getItem(key), value)
      ) {
        throw new DOMException("full", "QuotaExceededError");
      }
      write.call(this, key, value);
    });
  return () => {
    refusing.mockRestore();
  };
}
