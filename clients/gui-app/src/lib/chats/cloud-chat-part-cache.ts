import {
  InMemoryChatPartCache,
  type ChatPartCache,
} from "@traycer-clients/shared/cloud-chat/part-cache";
import {
  CHAT_PART_BUCKET_PREFIX,
  LEGACY_CHAT_PART_BUCKET,
  type AccountCacheAuthority,
  type AccountCacheLease,
  type AccountCacheLeaseResult,
} from "@traycer-clients/shared/auth/account-caches";

/**
 * The renderer's content-addressed store for published chat parts.
 *
 * ## Cache API rather than IndexedDB
 *
 * Both were viable and the Cache API wins on the two things that matter here.
 * It is built for opaque byte bodies, so a part is one `Response` rather than a
 * blob column plus a schema plus a migration story. And its eviction is the
 * browser's, under the origin's quota - which is exactly the policy this cache
 * wants, because eviction is the ONLY policy it has. A part is named by the
 * sha256 of its own bytes, so an entry can never be stale, only absent; there
 * is nothing to invalidate and nothing to version. Losing an entry costs one
 * refetch.
 *
 * ## One store for every viewer on the installation, deliberately
 *
 * Chat parts are chat CONTENT, so sharing a store across signed-in users looks
 * like a leak and is not one. A digest is unguessable and unlisted: the only
 * way to learn a part's address is to resolve a head the server authorized you
 * for, and the only way to read a cached entry is to know its address. A second
 * viewer who can name a digest is a viewer the server already let read that
 * chat. Partitioning per viewer would therefore buy no confidentiality and cost
 * the whole dedup - two accounts on one machine reading the same shared task
 * would hold two copies of every shard.
 *
 * What it does NOT survive is a deliberate sign-out: {@link clearChatPartCache}
 * exists for that, because "leave the account" reasonably means "leave the
 * content", and the cost of honoring it is a cold read next time.
 *
 * ## On the desktop, main decides
 *
 * A desktop window keeps each account's parts in a bucket named for the
 * account and its cache generation, and opens one only under a lease from main
 * ({@link startChatPartLeases}). A sign-out receipt or a Clear moves the
 * generation on: main revokes the lease, this window stops answering from the
 * bucket, waits for what it already started, and releases it. Only then does
 * main list the bucket as retired, and a window deletes it. A sign-out in this
 * window drops the adapter and leaves deletion to that receipt.
 */

/**
 * The slice of `CacheStorage` this adapter actually uses.
 *
 * Narrowed rather than taking the DOM type whole, for the reason every port in
 * this reader is narrowed: it states the real dependency, and it lets a test
 * supply a faithful stand-in without a chained cast through `unknown`. The real
 * `CacheStorage` satisfies it structurally - its methods accept WIDER request
 * types than `string` - so nothing at the call site changes.
 */
export interface ChatPartCacheStorage {
  open(name: string): Promise<ChatPartCacheStore>;
  delete(name: string): Promise<boolean>;
}

/** What the desktop sweep needs beyond the store: listing every bucket. */
export interface ChatPartCacheDirectory extends ChatPartCacheStorage {
  keys(): Promise<readonly string[]>;
}

export interface ChatPartCacheStore {
  match(request: string): Promise<Response | undefined>;
  put(request: string, response: Response): Promise<void>;
}

/**
 * Bumping this name is how a defect in what we STORE gets fixed - stale entries
 * are simply abandoned under the old name and evicted as quota demands. It is
 * not a schema version: the entries have no schema, they are the bytes.
 */
const PART_CACHE_NAME = LEGACY_CHAT_PART_BUCKET;

/**
 * The Cache API keys on requests, so a digest is spelled as a URL under a
 * reserved name. `.invalid` is guaranteed never to resolve (RFC 2606), so a
 * stray fetch of one of these keys cannot leave the machine.
 */
function requestFor(sha256: string): string {
  return `https://chat-parts.traycer.invalid/${sha256}`;
}

/**
 * The store, over a `CacheStorage`.
 *
 * Takes the storage rather than reaching for the `caches` global so a test can
 * drive it, and so the "no secure context, no Cache API" fallback below is a
 * decision at one call site instead of a `typeof` check buried in every method.
 */
export function createCacheApiChatPartCache(
  storage: ChatPartCacheStorage,
): ChatPartCache {
  // Opened once and shared. `open` on an existing name is cheap, but a read
  // burst for a p99 chat is ~165 concurrent calls and there is no reason for
  // each to pay it.
  let opened: Promise<ChatPartCacheStore> | null = null;
  const cache = (): Promise<ChatPartCacheStore> => {
    opened = opened ?? storage.open(PART_CACHE_NAME);
    return opened;
  };

  return {
    get: async (sha256) => {
      try {
        const hit = await (await cache()).match(requestFor(sha256));
        if (hit === undefined) return null;
        return new Uint8Array(await hit.arrayBuffer());
      } catch {
        // A store that cannot answer is a store that does not have it. The
        // reader refetches, which is the whole cost of every failure here.
        opened = null;
        return null;
      }
    },
    put: async (sha256, bytes) => {
      try {
        // A fresh ArrayBuffer, not the view: `bytes` may sit inside a larger
        // buffer (every subarray does), and a `Response` built from the view's
        // buffer would store the whole thing - bytes that then fail their own
        // digest on the way back out.
        const body = new ArrayBuffer(bytes.byteLength);
        new Uint8Array(body).set(bytes);
        await (await cache()).put(requestFor(sha256), new Response(body));
      } catch {
        // Quota exceeded, or a storage error. A failed `put` must never fail
        // the read that was going fine without it - see the cache contract.
        opened = null;
      }
    },
  };
}

/**
 * The store this renderer should use, or a session-scoped one when there is no
 * Cache API to use.
 *
 * The fallback is not a degradation to nothing: within one session a reader
 * that scrolls back into a chat still asks the host for no parts at all. What
 * it loses is the across-restart property, which is the interesting half.
 */
export function resolveChatPartCache(
  storage: ChatPartCacheStorage | undefined,
): ChatPartCache {
  return storage === undefined
    ? new InMemoryChatPartCache()
    : createCacheApiChatPartCache(storage);
}

/**
 * The `CacheStorage` this renderer actually has, or `undefined`.
 *
 * One spelling of the `typeof` probe, because there are now two callers with
 * opposite jobs - the reader that opens the store and the sign-out that drops it
 * - and two copies of "which storage" is how one of them ends up looking at a
 * different one. `undefined` outside a secure context (and in jsdom), which both
 * callers already handle: the reader falls back to a session-scoped store, and
 * the clear has nothing to do.
 */
export function browserChatPartCacheStorage():
  | ChatPartCacheDirectory
  | undefined {
  return typeof globalThis.caches === "undefined"
    ? undefined
    : globalThis.caches;
}

/**
 * The renderer's one store, built on first use.
 *
 * Module-level rather than per-caller for the reason the adapter opens its Cache
 * once: a p99 chat is ~165 concurrent gets and they should all reach the same
 * store. Owned HERE, next to the clear, because the two are one mechanism -
 * dropping the entries without dropping the handle that holds them clears
 * nothing (see {@link clearChatPartCache}).
 */
let activeCache: ChatPartCache | null = null;
/** The desktop adapter for `activeAccountId`; unused elsewhere. */
let activeAdapter: LeasedChatPartCache | null = null;
let activeAccountId: string | null = null;
let leasing: ChatPartLeasing | null = null;

/**
 * The store for one read of `accountId`'s chat. Elsewhere every viewer shares
 * one store (see the header). On the desktop each account reads only its own
 * bucket, and each read is pinned to the lease current when it started: if
 * that lease ends before the read is done, the rest of the read neither
 * answers from the cache nor fills it, so bytes a read fetched before a Clear
 * never reach the bucket after it. A signed-out window keeps parts for the
 * session only.
 */
export function activeChatPartCache(accountId: string | null): ChatPartCache {
  if (leasing === null) {
    activeCache =
      activeCache ?? resolveChatPartCache(browserChatPartCacheStorage());
    return activeCache;
  }
  if (activeAccountId !== accountId || activeCache === null) {
    dropActiveCache();
    activeAccountId = accountId;
    if (accountId === null || leasing.storage === undefined) {
      activeCache = new InMemoryChatPartCache();
    } else {
      activeAdapter = new LeasedChatPartCache(
        leasing,
        leasing.storage,
        accountId,
      );
      activeCache = activeAdapter;
    }
  }
  return activeAdapter === null ? activeCache : activeAdapter.view();
}

function dropActiveCache(): void {
  activeAdapter?.end();
  activeAdapter = null;
  activeCache = null;
  activeAccountId = null;
}

/**
 * Drops every cached part, and the adapter holding them.
 *
 * For sign-out. Deliberately a plain function rather than a method on the cache:
 * clearing is not something a reader ever does, and putting it on the interface
 * would invite one to.
 *
 * Both halves are load-bearing, and deleting the storage entry alone was neither
 * of them for two live cases. `CacheStorage.delete` unlinks a NAME: an adapter
 * that already resolved its `Cache` keeps a working handle to the deleted
 * object, so it goes on serving - and storing - the signed-out account's bytes
 * for the life of the renderer. And where there is no Cache API at all the store
 * is the in-memory fallback, which `CacheStorage` never knew about, so the clear
 * was a no-op over the very environment the fallback exists for.
 *
 * Dropping the singleton covers both: the next read builds a fresh adapter over
 * a fresh cache. Ordered first, so an account's bytes stop being reachable even
 * if the storage delete then fails.
 *
 * On the desktop it drops the adapter and its lease only: a sign-out's receipt
 * retires the account's buckets through main, and a window's own sign-out
 * without one (an outside switch, a dead credential) keeps them, as it keeps
 * the account's picks.
 */
export async function clearChatPartCache(
  storage: ChatPartCacheStorage | undefined,
): Promise<void> {
  dropActiveCache();
  if (leasing !== null || storage === undefined) return;
  try {
    await storage.delete(PART_CACHE_NAME);
  } catch {
    // Nothing a caller can do, and nothing that should fail a sign-out.
  }
}

/** The desktop's lease plumbing, shared by every adapter of this window. */
interface ChatPartLeasing {
  readonly authority: AccountCacheAuthority;
  readonly storage: ChatPartCacheDirectory | undefined;
  /**
   * Leases main revoked before this window heard it grant them. Kept only
   * while a chat-parts request is out: a revocation heard with none out is
   * for a lease already heard, or not a chat-parts one.
   */
  readonly revokedEarly: Set<string>;
  /** Chat-parts lease requests still out. */
  requesting: number;
  readonly adapters: Set<LeasedChatPartCache>;
  /** A lease was released: buckets it named may now be retired. */
  sweep(): void;
}

const SWEEP_RETRY_MS = [1_000, 5_000, 30_000] as const;

/**
 * Puts this window's part reads under main's leases and keeps its buckets
 * swept. Answers the stop. `storage` is the window's `CacheStorage`, or
 * `undefined` without one: reads then keep parts for the session only.
 */
export function startChatPartLeases(
  authority: AccountCacheAuthority,
  storage: ChatPartCacheDirectory | undefined,
): () => void {
  dropActiveCache();
  let stopped = false;
  let sweeping: Promise<void> | null = null;
  let sweepAgain = false;
  let cancelRetry: (() => void) | null = null;
  let failures = 0;
  const runSweep = async (directory: ChatPartCacheDirectory): Promise<void> => {
    const names = (await directory.keys()).filter((name) =>
      name.startsWith(CHAT_PART_BUCKET_PREFIX),
    );
    // Asked even with nothing listed: the first ask is how main learns this
    // document replaced the one before it, whose open may still land.
    for (const name of await authority.retiredBuckets(names)) {
      await directory.delete(name);
    }
  };
  const sweep = (): void => {
    if (stopped || storage === undefined) return;
    if (sweeping !== null) {
      sweepAgain = true;
      return;
    }
    cancelRetry?.();
    cancelRetry = null;
    sweeping = runSweep(storage).then(
      () => {
        failures = 0;
      },
      () => {
        // A bucket main retired is still on disk. Main lists it again on the
        // next sweep, here or at the next launch, until a delete succeeds.
        const delay =
          SWEEP_RETRY_MS[Math.min(failures, SWEEP_RETRY_MS.length - 1)];
        failures += 1;
        if (stopped) return;
        const timer = setTimeout(sweep, delay);
        cancelRetry = () => {
          clearTimeout(timer);
        };
      },
    );
    void sweeping.finally(() => {
      sweeping = null;
      if (sweepAgain) {
        sweepAgain = false;
        sweep();
      }
    });
  };
  const current: ChatPartLeasing = {
    authority,
    storage,
    revokedEarly: new Set(),
    requesting: 0,
    adapters: new Set(),
    sweep,
  };
  leasing = current;
  const stopRevoked = authority.onRevoked((leaseId) => {
    let held = false;
    for (const adapter of current.adapters) held ||= adapter.revoke(leaseId);
    if (!held && current.requesting > 0) current.revokedEarly.add(leaseId);
  });
  const stopChanged = authority.onAuthorityChanged(() => {
    for (const adapter of current.adapters) adapter.authorityChanged();
    sweep();
  });
  sweep();
  return () => {
    stopped = true;
    cancelRetry?.();
    stopRevoked();
    stopChanged();
    dropActiveCache();
    if (leasing === current) leasing = null;
  };
}

/**
 * One account's parts on the desktop, read and written only under a live
 * lease. A revoked lease answers nothing from then on: a read that resolves
 * after it is a miss and a write is dropped. Once every operation started
 * under it has settled, the handle is forgotten and the lease released, so
 * nothing in this window can open its bucket again.
 */
class LeasedChatPartCache implements ChatPartCache {
  /** One read's face: every operation under the lease current when it began. */
  view(): ChatPartCache {
    const pinned = this.currentLease();
    return {
      get: (sha256) => this.getUnder(pinned, sha256),
      put: (sha256, bytes) => this.putUnder(pinned, sha256, bytes),
    };
  }

  get(sha256: string): Promise<Uint8Array | null> {
    return this.getUnder(this.currentLease(), sha256);
  }

  put(sha256: string, bytes: Uint8Array): Promise<void> {
    return this.putUnder(this.currentLease(), sha256, bytes);
  }

  private readonly leasing: ChatPartLeasing;
  private readonly storage: ChatPartCacheStorage;
  private readonly accountId: string;
  private lease: AccountCacheLease | null = null;
  private requesting: Promise<AccountCacheLease | null> | null = null;
  /** Main held the last request; ask again only once something changes. */
  private held = false;
  private ended = false;
  private opened: Promise<ChatPartCacheStore> | null = null;
  /** Operations still running under each lease. */
  private readonly running = new Map<string, number>();
  private readonly releaseWhenIdle = new Set<string>();

  constructor(
    leasing: ChatPartLeasing,
    storage: ChatPartCacheStorage,
    accountId: string,
  ) {
    this.leasing = leasing;
    this.storage = storage;
    this.accountId = accountId;
    leasing.adapters.add(this);
  }

  private async getUnder(
    pinned: Promise<AccountCacheLease | null>,
    sha256: string,
  ): Promise<Uint8Array | null> {
    const lease = await pinned;
    if (lease === null || !this.holds(lease)) return null;
    this.begin(lease);
    try {
      const hit = await (await this.store(lease)).match(requestFor(sha256));
      if (hit === undefined || !this.holds(lease)) return null;
      const bytes = new Uint8Array(await hit.arrayBuffer());
      return this.holds(lease) ? bytes : null;
    } catch {
      this.forgetHandle(lease);
      return null;
    } finally {
      this.settle(lease);
    }
  }

  private async putUnder(
    pinned: Promise<AccountCacheLease | null>,
    sha256: string,
    bytes: Uint8Array,
  ): Promise<void> {
    const lease = await pinned;
    if (lease === null || !this.holds(lease)) return;
    this.begin(lease);
    try {
      const body = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(body).set(bytes);
      const store = await this.store(lease);
      if (!this.holds(lease)) return;
      await store.put(requestFor(sha256), new Response(body));
    } catch {
      this.forgetHandle(lease);
    } finally {
      this.settle(lease);
    }
  }

  /** Main revoked `leaseId`; `true` when it was this adapter's. */
  revoke(leaseId: string): boolean {
    if (this.lease?.leaseId !== leaseId) return false;
    this.retire(this.lease);
    return true;
  }

  authorityChanged(): void {
    this.held = false;
  }

  /** This window no longer reads this account here. */
  end(): void {
    this.ended = true;
    this.leasing.adapters.delete(this);
    if (this.lease !== null) this.retire(this.lease);
  }

  private holds(lease: AccountCacheLease): boolean {
    return this.lease === lease;
  }

  private async currentLease(): Promise<AccountCacheLease | null> {
    if (this.ended) return null;
    if (this.lease !== null) return this.lease;
    if (this.held) return null;
    this.requesting ??= this.request().finally(() => {
      this.requesting = null;
    });
    return this.requesting;
  }

  private async request(): Promise<AccountCacheLease | null> {
    this.leasing.requesting += 1;
    try {
      return await this.requestOnce();
    } finally {
      this.leasing.requesting -= 1;
      if (this.leasing.requesting === 0) this.leasing.revokedEarly.clear();
    }
  }

  private async requestOnce(): Promise<AccountCacheLease | null> {
    let result: AccountCacheLeaseResult;
    try {
      result = await this.leasing.authority.lease({
        purpose: "chat-parts",
        accountId: this.accountId,
      });
    } catch {
      return null;
    }
    if (result.kind === "held") {
      this.held = true;
      return null;
    }
    const { lease } = result;
    if (this.ended || this.leasing.revokedEarly.delete(lease.leaseId)) {
      void this.release(lease);
      return null;
    }
    this.lease = lease;
    this.opened = null;
    return lease;
  }

  private store(lease: AccountCacheLease): Promise<ChatPartCacheStore> {
    if (!this.holds(lease))
      return Promise.reject(new Error("chat part lease ended"));
    if (lease.bucket === null)
      return Promise.reject(new Error("not a chat part lease"));
    this.opened ??= this.storage.open(lease.bucket);
    return this.opened;
  }

  private forgetHandle(lease: AccountCacheLease): void {
    if (this.holds(lease)) this.opened = null;
  }

  private begin(lease: AccountCacheLease): void {
    this.running.set(lease.leaseId, (this.running.get(lease.leaseId) ?? 0) + 1);
  }

  private settle(lease: AccountCacheLease): void {
    const left = (this.running.get(lease.leaseId) ?? 1) - 1;
    if (left > 0) {
      this.running.set(lease.leaseId, left);
      return;
    }
    this.running.delete(lease.leaseId);
    if (this.releaseWhenIdle.delete(lease.leaseId)) void this.release(lease);
  }

  private retire(lease: AccountCacheLease): void {
    this.lease = null;
    this.opened = null;
    if (this.running.has(lease.leaseId)) {
      this.releaseWhenIdle.add(lease.leaseId);
      return;
    }
    void this.release(lease);
  }

  private async release(lease: AccountCacheLease): Promise<void> {
    try {
      await this.leasing.authority.release(lease.leaseId);
    } catch {
      // Main releases a closed window's leases itself.
      return;
    }
    this.leasing.sweep();
  }
}
