import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chatPartBucketName,
  LEGACY_CHAT_PART_BUCKET,
} from "@traycer-clients/shared/auth/account-caches";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import {
  activeChatPartCache,
  clearChatPartCache,
  startChatPartLeases,
  type ChatPartCacheDirectory,
  type ChatPartCacheStore,
} from "@/lib/chats/cloud-chat-part-cache";
import {
  signedIn,
  startAccountCacheMain,
  type AccountCacheMain,
} from "@/lib/auth/__tests__/account-cache-main.fixture";

const ACCOUNT = "user-1";
const HASH = credentialAccountHash(ACCOUNT);
const DIGEST =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

/**
 * `CacheStorage` as a window sees it. A bucket exists once `open` resolves,
 * so an open that lands after a delete makes the name again - the way a late
 * open would recreate a retired bucket. A test can hold the next open.
 */
class FakeCacheStorage implements ChatPartCacheDirectory {
  readonly buckets = new Map<string, Map<string, Uint8Array>>();
  readonly events: string[] = [];
  /** Every open as it is asked for, before any hold. */
  readonly openRequests: string[] = [];
  holdNextOpen: Promise<void> | null = null;

  async open(name: string): Promise<ChatPartCacheStore> {
    this.openRequests.push(name);
    const held = this.holdNextOpen;
    this.holdNextOpen = null;
    if (held !== null) await held;
    this.events.push(`open ${name}`);
    const entries = this.buckets.get(name) ?? new Map<string, Uint8Array>();
    this.buckets.set(name, entries);
    return {
      match: (request) => {
        const bytes = entries.get(request);
        if (bytes === undefined) return Promise.resolve(undefined);
        const body = new ArrayBuffer(bytes.byteLength);
        new Uint8Array(body).set(bytes);
        return Promise.resolve(new Response(body));
      },
      put: async (request, response) => {
        entries.set(request, new Uint8Array(await response.arrayBuffer()));
      },
    };
  }

  keys(): Promise<readonly string[]> {
    return Promise.resolve([...this.buckets.keys()]);
  }

  delete(name: string): Promise<boolean> {
    this.events.push(`delete ${name}`);
    return Promise.resolve(this.buckets.delete(name));
  }
}

let main: AccountCacheMain | null = null;
let stop: (() => void) | null = null;

afterEach(async () => {
  stop?.();
  stop = null;
  await main?.dispose();
  main = null;
});

async function launch(storage: FakeCacheStorage): Promise<AccountCacheMain> {
  main = await startAccountCacheMain({
    published: signedIn(ACCOUNT, "user-1-token"),
    credentials: () =>
      Promise.resolve({ accountId: ACCOUNT, token: "user-1-token" }),
  });
  stop = startChatPartLeases(main.window("window-1", "document-1"), storage);
  return main;
}

/** Main's revocations and changes arrive after the replies sent before them. */
function delivered(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

describe("desktop chat parts under main's leases", () => {
  it("stops answering from a bucket a receipt retired, and deletes it once released", async () => {
    const storage = new FakeCacheStorage();
    const running = await launch(storage);
    const before = chatPartBucketName(HASH, 0);
    await activeChatPartCache(ACCOUNT).put(DIGEST, new Uint8Array([1]));
    expect(storage.buckets.get(before)?.size).toBe(1);

    await running.retireByReceipt(ACCOUNT, "receipt-1");
    await vi.waitFor(() => {
      expect(storage.buckets.has(before)).toBe(false);
    });
    expect(await activeChatPartCache(ACCOUNT).get(DIGEST)).toBeNull();
    expect([...storage.buckets.keys()]).toEqual([chatPartBucketName(HASH, 1)]);
  });

  it("lets an open held across the retirement finish before the bucket is deleted, so it cannot come back", async () => {
    const storage = new FakeCacheStorage();
    const running = await launch(storage);
    const before = chatPartBucketName(HASH, 0);
    const openGate = Promise.withResolvers<undefined>();
    storage.holdNextOpen = openGate.promise;
    const reading = activeChatPartCache(ACCOUNT).get(DIGEST);

    await running.retireByReceipt(ACCOUNT, "receipt-1");
    // The lease is revoked while its open is still out.
    await delivered();
    expect(storage.events).toEqual([]);
    openGate.resolve(undefined);

    expect(await reading).toBeNull();
    await vi.waitFor(() => {
      expect(storage.events).toEqual([`open ${before}`, `delete ${before}`]);
    });
    expect(storage.buckets.has(before)).toBe(false);
  });

  it("keeps a read begun before a Clear from filling the bucket after it", async () => {
    const storage = new FakeCacheStorage();
    const running = await launch(storage);
    const read = activeChatPartCache(ACCOUNT);
    expect(await read.get(DIGEST)).toBeNull();

    // The read's host fetch is still out when the Clear is proven.
    await running.service.clear({ requestId: "clear" });
    await delivered();
    const after = chatPartBucketName(HASH, 1);
    expect(await activeChatPartCache(ACCOUNT).get(DIGEST)).toBeNull();
    expect(storage.buckets.has(after)).toBe(true);

    await read.put(DIGEST, new Uint8Array([1]));
    expect(storage.buckets.get(after)?.size).toBe(0);
    expect(await activeChatPartCache(ACCOUNT).get(DIGEST)).toBeNull();
  });

  it("lets a runtime restarted in the same window delete the old bucket only after the old one's open settles", async () => {
    const storage = new FakeCacheStorage();
    const running = await launch(storage);
    const before = chatPartBucketName(HASH, 0);
    const openGate = Promise.withResolvers<undefined>();
    storage.holdNextOpen = openGate.promise;
    const reading = activeChatPartCache(ACCOUNT).get(DIGEST);
    await vi.waitFor(() => {
      expect(storage.openRequests).toEqual([before]);
    });

    stop?.();
    stop = startChatPartLeases(
      running.window("window-1", "document-1"),
      storage,
    );
    await running.retireByReceipt(ACCOUNT, "receipt-1");
    await delivered();
    expect(storage.events).toEqual([]);

    openGate.resolve(undefined);
    expect(await reading).toBeNull();
    await vi.waitFor(() => {
      expect(storage.events).toEqual([`open ${before}`, `delete ${before}`]);
    });
  });

  it("deletes a bucket the page held when it reloaded, once the reloaded page sweeps", async () => {
    const storage = new FakeCacheStorage();
    const before = chatPartBucketName(HASH, 0);
    storage.buckets.set(before, new Map());
    const running = await launch(storage);
    const openGate = Promise.withResolvers<undefined>();
    storage.holdNextOpen = openGate.promise;
    void activeChatPartCache(ACCOUNT).get(DIGEST);
    await vi.waitFor(() => {
      expect(storage.openRequests).toEqual([before]);
    });
    await running.service.clear({ requestId: "clear" });
    await delivered();
    // The page's open never settles: the reload took the page with it.
    expect(storage.buckets.has(before)).toBe(true);

    stop?.();
    stop = startChatPartLeases(
      running.window("window-1", "document-2"),
      storage,
    );

    await vi.waitFor(() => {
      expect(storage.buckets.has(before)).toBe(false);
    });
    openGate.resolve(undefined);
  });

  it("ends a reloaded page's lease though the new page lists no bucket and asks for none, and deletes what its open makes long after", async () => {
    const storage = new FakeCacheStorage();
    const running = await launch(storage);
    const before = chatPartBucketName(HASH, 0);
    const openGate = Promise.withResolvers<undefined>();
    storage.holdNextOpen = openGate.promise;
    void activeChatPartCache(ACCOUNT).get(DIGEST);
    await vi.waitFor(() => {
      expect(storage.openRequests).toEqual([before]);
    });
    await running.service.clear({ requestId: "clear" });
    stop?.();
    stop = startChatPartLeases(
      running.window("window-1", "document-2"),
      storage,
    );
    await delivered();
    // Past the fast retries, with the old page's open still out.
    for (let step = 0; step < 5; step += 1) {
      running.runScheduled();
      await delivered();
    }
    expect(storage.events).toEqual([]);

    openGate.resolve(undefined);
    await vi.waitFor(() => {
      expect(storage.buckets.has(before)).toBe(true);
    });
    running.runScheduled();
    await vi.waitFor(() => {
      expect(storage.buckets.has(before)).toBe(false);
    });
  });

  it("keeps the account's bucket when only this window signs out", async () => {
    const storage = new FakeCacheStorage();
    await launch(storage);
    const current = chatPartBucketName(HASH, 0);
    await activeChatPartCache(ACCOUNT).put(DIGEST, new Uint8Array([1]));

    await clearChatPartCache(storage);
    await delivered();

    expect(storage.buckets.get(current)?.size).toBe(1);
  });

  it("deletes only what main proves retired when it starts", async () => {
    const storage = new FakeCacheStorage();
    const other = chatPartBucketName(credentialAccountHash("user-2"), 0);
    const foreign = `${LEGACY_CHAT_PART_BUCKET}:unknown`;
    for (const name of [LEGACY_CHAT_PART_BUCKET, other, foreign])
      storage.buckets.set(name, new Map());

    await launch(storage);

    await vi.waitFor(() => {
      expect([...storage.buckets.keys()].sort()).toEqual(
        [foreign, other].sort(),
      );
    });
  });
});
