import { describe, expect, it } from "vitest";

import { bytesToBase64 } from "@/lib/composer/image-base64";
import { createSentImageBytes } from "@/lib/composer/sent-image-bytes";

/**
 * A completion belongs to the twins that were mounted when the fetch started.
 * Once those are gone, a twin drawn since has its own fetch, and the old
 * response must not fill it or wake its watcher.
 */
describe("createSentImageBytes", () => {
  it("ignores a response whose twins are gone and keeps the replacement's fetch", async () => {
    const store = createSentImageBytes();
    const hash = "cd".repeat(32);
    const first = pendingBytes();
    const second = pendingBytes();
    const bytesA = new Uint8Array([1, 2, 3]);
    const bytesB = new Uint8Array([4, 5, 6]);
    let notified = 0;

    const unsubscribe = store.subscribe(hash, () => undefined);
    store.fetch(hash, () => first.promise);
    unsubscribe();

    store.subscribe(hash, () => {
      notified += 1;
    });
    store.fetch(hash, () => second.promise);

    await settle(first, bytesA);
    expect(store.read(hash)).toBeNull();
    expect(notified).toBe(0);

    await settle(second, bytesB);
    expect(store.read(hash)).toBe(bytesToBase64(bytesB));
    expect(notified).toBe(1);
  });
});

function pendingBytes(): {
  readonly promise: Promise<Uint8Array | null>;
  readonly settle: (bytes: Uint8Array | null) => void;
} {
  const pending = Promise.withResolvers<Uint8Array | null>();
  return { promise: pending.promise, settle: pending.resolve };
}

async function settle(
  pending: {
    readonly promise: Promise<Uint8Array | null>;
    readonly settle: (bytes: Uint8Array | null) => void;
  },
  bytes: Uint8Array,
): Promise<void> {
  pending.settle(bytes);
  await pending.promise;
}
