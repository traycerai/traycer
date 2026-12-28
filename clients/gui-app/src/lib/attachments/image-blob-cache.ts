/**
 * Content-addressed blob-URL cache, keyed on an opaque string identity.
 *
 * Image attachments key on their content hash TOGETHER with the subject that
 * hash is authorized against (`buildScopedImageCacheKey`); their bytes are
 * fetched once per subject-and-hash and exposed as a single shared `blob:`
 * URL. Every message generation, React fiber, and surface that renders the
 * same image within that subject shares that one URL instead of carrying its
 * own base64 copy, so a given image occupies the heap exactly once regardless
 * of how many places reference it. Workspace/git file assets
 * (`useFileAsset`) key on a composite `hostId + source + path +
 * contentIdentity` string built by `buildFileAssetCacheKey` instead - the
 * cache itself is agnostic to what the key encodes, so both callers share the
 * same lifecycle unchanged.
 *
 * The subject is in the key because the cache is REACHED BEFORE the fetcher:
 * a hit (or a join onto an in-flight entry) returns bytes without the second
 * acquirer's byte source ever running, so a bare-hash key would let one
 * subject's authorization stand in for another's. See
 * {@link ScopedImageBytesFetcher}. The cost is that two subjects referencing
 * genuinely identical bytes now fetch and hold them twice, which is the right
 * side of that trade: deduplication across an authorization boundary IS the
 * boundary failing.
 *
 * Lifecycle is reference-counted: a `"grace"`-retention URL is revoked once
 * nothing holds it, after a short grace window so scroll/remount churn
 * reuses the live blob; a `"session"`-retention URL (an immutable git
 * object) is never revoked once created,
 * only ever dropped by a page reload. The same grace applies while a fetch
 * is still in flight, including `"session"`: last-ref drop schedules abort
 * instead of cancelling immediately, so a remount joins the live request,
 * and a transfer nobody re-acquires is cancelled. The `"while-mounted"`
 * policy aborts a pending fetch at last release and retains a resolved blob
 * for the usual grace window. A failed fetch leaves the entry retryable.
 *
 * `acquire()` returns a LEASE bound to the exact entry instance it was
 * issued against, not a hash string a caller separately remembers. This
 * closes an ABA hole a bare `release(hash)` had: `discard()` can delete an
 * entry out from under still-mounted holders (a decode failure force-drops
 * regardless of who else references it) and a LATER `acquire()` for the
 * same hash then creates a genuinely new entry: a stale holder's release
 * must affect only the (now orphaned, unreachable) entry it actually leased,
 * never a same-hash replacement that happens to occupy the map afterward.
 * `lease.release()` captures that entry directly, so it is a no-op the
 * moment the map's occupant at that hash is no longer the same object -
 * whether from `discard()`, `clear()`, or a prior `release()` already
 * having dropped it.
 */

export type ImageBlobRetention = "grace" | "session" | "while-mounted";

/**
 * The blob URL, plus the media type it was ACTUALLY created with.
 *
 * The second field exists because the type a caller declared at `acquire()`
 * time is a claim about bytes it has not seen: for a chat attachment it comes
 * off the stored message model, written by whichever composer produced the
 * message. The byte source can know better - `epic.readChatAttachment` sniffs
 * the delivered bytes' magic bytes and is documented as host-authoritative -
 * and when it does, that verdict is what typed the Blob. Consumers that branch
 * on format (the SVG sanitization gate) must branch on THIS, not on the claim
 * they passed in, or they decide about one file while the browser renders
 * another.
 */
export interface ImageBlobResolution {
  readonly url: string;
  readonly mediaType: string;
}

export interface ImageBlobLease {
  /** Resolves to the shared blob URL once the fetch (or cache hit) settles. */
  readonly promise: Promise<ImageBlobResolution>;
  /**
   * Releases exactly the reference this lease represents. Idempotent, and a
   * no-op once the entry it was issued against is no longer the hash's live
   * occupant (see the file-level doc comment).
   */
  readonly release: () => void;
}

/**
 * What a byte source hands back: the bytes, and its own verdict on what they
 * are when it has one.
 *
 * `mediaType: null` means "this source cannot vouch for a type" - the epic
 * doc replica stores raw bytes with no sniffed header, and the asset stream
 * already delivered its authoritative type in the stream header (which the
 * caller passes to `acquire` directly). `null` therefore defers to the
 * caller's declared type rather than overriding it; a non-null value REPLACES
 * it, because a source that sniffed the actual bytes outranks a stored claim.
 */
export interface ImageBytesResult {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly mediaType: string | null;
}

export type ImageBytesFetcher = (
  hash: string,
  signal: AbortSignal,
) => Promise<ImageBytesResult>;

/**
 * A byte source bundled with the SUBJECT its bytes are authorized against.
 *
 * The two are one value rather than two arguments because a content hash is an
 * address, not a capability. Every hash-keyed source here authorizes against
 * something wider than the hash - `epic.fetchArtifactAttachment` proves access
 * to `(epicId, artifactId)`, `epic.readChatAttachment` to `(epicId, chatId)`
 * with the chat's ACL applied server-side, and the landing store to nothing at
 * all because it never leaves the device. Keyed on the bare hash, this cache
 * hands a resolved (or in-flight) entry to the SECOND acquirer before that
 * acquirer's fetcher runs, so the second subject's authorization never
 * executes: a reference carrying a hash learned from any other artifact, chat
 * or epic renders those bytes. `artifact-attachment-scope-context.ts` states
 * the intended property - the artifact id "is what stops a cache key from
 * becoming a capability" - and it was true of the RPC and false of the cache
 * in front of it.
 *
 * Bundled rather than passed alongside because the failure mode is omission.
 * A separate `scopeKey` argument threads through `AttachmentStrip` and
 * `BrowserAnnotationCard` props to reach the three call sites, and any of them
 * - or a fourth source added later - can leave it out and silently rejoin the
 * shared namespace. As one value the compiler asks for it: a bare function is
 * no longer assignable where a byte source is expected.
 */
export interface ScopedImageBytesFetcher {
  /**
   * Everything this source authorizes against, beyond the hash, as an opaque
   * string. Two acquirers share a blob only when these are equal.
   */
  readonly scopeKey: string;
  readonly fetch: ImageBytesFetcher;
  /** End an unobserved fetch immediately while retaining resolved URLs on grace. */
  readonly abortUnobservedFetch?: boolean;
}

/**
 * The cache identity for one hash under one subject.
 *
 * JSON-encoded rather than delimiter-joined for the reason
 * `buildImageAssetCacheKey` gives about its own key: an epic, chat or artifact
 * id is `z.string()` on the wire, so any separator this picked could appear
 * inside a component and alias two different subjects onto one entry - which
 * is the bug this function exists to close, reintroduced through the escaping.
 */
export function buildScopedImageCacheKey(
  scopeKey: string,
  hash: string,
): string {
  return JSON.stringify([scopeKey, hash]);
}

/** Object-URL seam. Real impl uses the browser `URL`/`Blob`; tests inject fakes. */
export interface ImageBlobOps {
  readonly create: (
    bytes: Uint8Array<ArrayBuffer>,
    mediaType: string,
  ) => string;
  readonly revoke: (url: string) => void;
}

const browserImageBlobOps: ImageBlobOps = {
  create: (bytes, mediaType) =>
    URL.createObjectURL(new Blob([bytes], { type: mediaType })),
  revoke: (url) => URL.revokeObjectURL(url),
};

interface CacheEntry {
  refCount: number;
  resolved: ImageBlobResolution | null;
  inFlight: Promise<ImageBlobResolution> | null;
  abort: AbortController | null;
  retention: ImageBlobRetention;
  // Cancels the pending revoke timer (null when none is scheduled). We store the
  // canceller, not the timer handle, so this shared file never names the timer
  // type - it compiles under both browser (number) and node (Timeout) lib configs.
  cancelRevoke: (() => void) | null;
}

export interface ImageBlobCache {
  /** A clear ends all reads begun in the outgoing account. */
  readonly generation: number;
  /** Retry once when a matching read succeeds or the delay elapses. */
  retryWhenResolved: (
    identity: string,
    delay: number | undefined,
    retry: () => void,
  ) => () => void;
  /**
   * Acquire (and ref) the shared blob URL for `hash`, fetching bytes once via
   * `fetcher`. The fetcher is passed per call because the byte source is the
   * tab-scoped host; concurrent acquirers of the same hash reuse the first
   * in-flight fetch, so only one fetcher actually runs per key. `retention`
   * is read only when this call CREATES the entry - later acquirers of the
   * same hash must agree with the first caller (the key already encodes
   * whether the content is immutable), so it is not re-applied on a hit.
   * Returns a lease bound to the exact entry acquired - release it, not a
   * remembered hash, when the caller is done (see the file-level doc
   * comment on why a bare hash is unsafe here).
   *
   * `mediaType` is the caller's DECLARED type and only a default: a fetcher
   * that returns its own (sniffed-from-bytes) type wins, and the lease reports
   * whichever one actually typed the Blob. Like `retention`, it is read only
   * when this call creates the entry - the key is content-addressed, so a
   * later acquirer's claim cannot describe different bytes.
   */
  acquire: (
    /**
     * What the byte source is asked FOR - a content hash, or the composite
     * `buildImageAssetCacheKey` string for workspace assets. NOT the cache
     * key: `acquire` derives that from this and `fetcher.scopeKey`, so a
     * caller cannot hand the fetcher a scoped identity by mistake.
     */
    subject: string,
    mediaType: string,
    fetcher: ScopedImageBytesFetcher,
    retention: ImageBlobRetention,
  ) => ImageBlobLease;
  /** Abort this acquisition if it is still the current pending entry. */
  supersedePending: (
    scopeKey: string,
    subject: string,
    pending: ImageBlobLease["promise"],
  ) => void;
  /** A mounted reader can join this scoped lease without starting another read. */
  hasEntry: (identity: string) => boolean;
  /** A matching lease may already have resolved while a sent image was hashing. */
  hasResolved: (identity: string) => boolean;
  /** Live entry count (diagnostics/tests). */
  size: () => number;
  /**
   * Force-drops exactly `hash` immediately - revoking its URL and aborting
   * any in-flight fetch - bypassing grace/session retention and IGNORING
   * `refCount`. For a genuinely undecodable-but-magic-valid asset (a decode
   * failure downstream of a successful fetch): the bytes were never wrong,
   * so a normal `release()` would correctly leave a still-referenced or
   * session-retained entry alive, but nothing will ever consume that URL
   * again. Safe to call with a hash that is not (or no longer) cached - a
   * no-op. A later `acquire()` for the same identity starts a fresh fetch.
   */
  discard: (scopeKey: string, subject: string) => void;
  /** Drop the entry only if it still holds the exact rejected resolution. */
  discardResolved: (
    scopeKey: string,
    subject: string,
    resolution: ImageBlobResolution,
  ) => void;
  /**
   * Drops every entry immediately, bypassing grace/session retention,
   * aborting in-flight fetches, and revoking every live URL. Identity
   * teardown uses this so a remount grace window cannot join the outgoing
   * account's fetch. Tests use it to isolate the singleton between cases.
   */
  clear: () => void;
}

const DEFAULT_REVOKE_GRACE_MS = 10_000;

export function createImageBlobCache(
  ops: ImageBlobOps,
  graceMs: number,
): ImageBlobCache {
  let generation = 0;
  const entries = new Map<string, CacheEntry>();
  // A failed entry is evicted, but a mounted thumbnail may still want to
  // acquire the next successful read (for example, from the image viewer).
  const listeners = new Map<string, Set<(shouldRetry: boolean) => void>>();
  const retryWhenResolved: ImageBlobCache["retryWhenResolved"] = (
    identity,
    delay,
    retry,
  ) => {
    const group =
      listeners.get(identity) ?? new Set<(shouldRetry: boolean) => void>();
    listeners.set(identity, group);
    const finish = (shouldRetry: boolean) => {
      if (!group.delete(finish)) return;
      if (timer !== undefined) clearTimeout(timer);
      if (group.size === 0) listeners.delete(identity);
      if (shouldRetry) retry();
    };
    const timer =
      delay === undefined ? undefined : setTimeout(() => finish(true), delay);
    group.add(finish);
    return () => finish(false);
  };

  const scheduleRevoke = (identity: string, entry: CacheEntry): void => {
    // Session retention (immutable git object bytes) keeps a
    // RESOLVED blob for the rest of the app session. An in-flight session
    // fetch still gets this grace: last-ref remount joins it, and if nothing
    // re-acquires, the transfer is cancelled instead of pinning a stream.
    if (entry.retention === "session" && entry.inFlight === null) return;
    if (entry.cancelRevoke !== null) return;
    const handle = setTimeout(() => {
      entry.cancelRevoke = null;
      if (entry.refCount > 0) return;
      if (entries.get(identity) !== entry) return;
      if (entry.inFlight !== null) {
        entry.abort?.abort();
        entry.abort = null;
        entry.inFlight = null;
        entries.delete(identity);
        return;
      }
      if (entry.retention === "session") return;
      if (entry.resolved !== null) ops.revoke(entry.resolved.url);
      entries.delete(identity);
    }, graceMs);
    entry.cancelRevoke = () => clearTimeout(handle);
  };

  // Releases exactly `target` - the entry instance a lease was issued
  // against - never whatever the map's CURRENT occupant of `hash` happens
  // to be. This is the ABA fix: a `discard()`/prior-`release()` can already
  // have removed `target` from `entries` and a later `acquire()` can already
  // have installed an unrelated replacement there by the time this runs; the
  // `entries.get(identity) !== target` check below is what stops this stale
  // release from touching that live replacement.
  const releaseEntry = (identity: string, target: CacheEntry): void => {
    if (target.refCount > 0) target.refCount -= 1;
    if (target.refCount > 0) return;
    if (entries.get(identity) !== target) return;
    if (target.retention === "while-mounted" && target.inFlight !== null) {
      // A pending artifact read can poll the host. Stop it when its final
      // reader leaves, while giving resolved blobs their normal reuse window.
      dropEntry(identity, target);
      return;
    }
    scheduleRevoke(identity, target);
  };

  const acquire = (
    subject: string,
    mediaType: string,
    fetcher: ScopedImageBytesFetcher,
    retention: ImageBlobRetention,
  ): ImageBlobLease => {
    // The map key is DERIVED here, never taken from the caller, and the byte
    // source is asked for `subject` - the two roles used to share one `hash`
    // parameter, and a caller that correctly passed a scoped key for the first
    // role thereby asked its RPC for `["scope","sha256..."]` instead of the
    // hash. Deriving it is what makes the two impossible to disagree: there is
    // no argument that can carry a scope into the fetcher, and none that can
    // reach the map without one.
    const identity = buildScopedImageCacheKey(fetcher.scopeKey, subject);
    let entry = entries.get(identity);
    if (entry === undefined) {
      entry = {
        refCount: 0,
        resolved: null,
        inFlight: null,
        abort: null,
        retention,
        cancelRevoke: null,
      };
      entries.set(identity, entry);
    }
    entry.refCount += 1;
    if (entry.cancelRevoke !== null) {
      entry.cancelRevoke();
      entry.cancelRevoke = null;
    }

    const target = entry;
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      releaseEntry(identity, target);
    };

    if (target.resolved !== null) {
      return { promise: Promise.resolve(target.resolved), release };
    }
    if (target.inFlight !== null) {
      return { promise: target.inFlight, release };
    }

    const controller = new AbortController();
    target.abort = controller;
    // `entries.get(identity) === target` guards every late callback: once an entry
    // is released/replaced, its stale fetch must not resurrect or clobber it.
    target.inFlight = fetcher.fetch(subject, controller.signal).then(
      (result) => {
        if (entries.get(identity) !== target) {
          throw new Error("image blob fetch superseded");
        }
        // The byte source's own verdict outranks the caller's declared type:
        // the caller described bytes it had not seen, the source sniffed the
        // ones it is handing over. `null` means the source has no verdict, so
        // the declared type stands.
        const effectiveMediaType = result.mediaType ?? mediaType;
        const resolved: ImageBlobResolution = {
          url: ops.create(result.bytes, effectiveMediaType),
          mediaType: effectiveMediaType,
        };
        target.resolved = resolved;
        target.inFlight = null;
        target.abort = null;
        // Released while the fetch was in flight: restart grace from the
        // moment the blob exists, so a remount still has a full window.
        if (target.refCount === 0) {
          target.cancelRevoke?.();
          target.cancelRevoke = null;
          scheduleRevoke(identity, target);
        }
        listeners.get(identity)?.forEach((finish) => finish(true));
        return resolved;
      },
      (error) => {
        if (entries.get(identity) === target) {
          target.inFlight = null;
          target.abort = null;
          target.cancelRevoke?.();
          target.cancelRevoke = null;
          // Never leave a poisoned entry: drop it so a later acquire retries.
          entries.delete(identity);
        }
        throw error;
      },
    );
    return { promise: target.inFlight, release };
  };

  const dropEntry = (hash: string, entry: CacheEntry): void => {
    entry.cancelRevoke?.();
    entry.abort?.abort();
    if (entry.resolved !== null) ops.revoke(entry.resolved.url);
    entries.delete(hash);
  };

  const supersedePending: ImageBlobCache["supersedePending"] = (
    scopeKey,
    subject,
    pending,
  ) => {
    const identity = buildScopedImageCacheKey(scopeKey, subject);
    const entry = entries.get(identity);
    if (entry?.inFlight === pending) dropEntry(identity, entry);
  };

  const discard = (scopeKey: string, subject: string): void => {
    // Same derivation as `acquire`, for the same reason: the map is keyed by
    // the scoped identity, so a bare subject matches nothing. `discard` is
    // documented as a safe no-op on an absent key, which means a mismatch here
    // fails SILENTLY - the undecodable entry stays live and its URL is never
    // revoked - so it derives rather than accepting a key.
    const identity = buildScopedImageCacheKey(scopeKey, subject);
    const entry = entries.get(identity);
    if (entry === undefined) return;
    dropEntry(identity, entry);
  };

  const discardResolved: ImageBlobCache["discardResolved"] = (
    scopeKey,
    subject,
    resolution,
  ) => {
    const identity = buildScopedImageCacheKey(scopeKey, subject);
    const entry = entries.get(identity);
    if (entry?.resolved === resolution) dropEntry(identity, entry);
  };

  const clear = (): void => {
    generation += 1;
    for (const group of listeners.values())
      group.forEach((finish) => finish(false));
    for (const [hash, entry] of entries) dropEntry(hash, entry);
  };

  return {
    get generation() {
      return generation;
    },
    acquire,
    retryWhenResolved,
    supersedePending,
    hasEntry: (identity) => entries.has(identity),
    hasResolved: (identity) => Boolean(entries.get(identity)?.resolved),
    size: () => entries.size,
    discard,
    discardResolved,
    clear,
  };
}

/**
 * App-wide singleton. Blob URLs are process-global, so a single cache keyed by
 * content hash guarantees one blob per unique image across every tab, surface,
 * and message generation.
 */
export const imageBlobCache: ImageBlobCache = createImageBlobCache(
  browserImageBlobOps,
  DEFAULT_REVOKE_GRACE_MS,
);
