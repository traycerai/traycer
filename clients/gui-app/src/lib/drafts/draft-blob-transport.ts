import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import {
  draftMirrorRequestLifetime,
  draftMirrorWriteIsCurrent,
  draftMirrorWriteSignal,
} from "./draft-mirror-write-lifetime";
import type { ImageBlob, ImageBytes } from "@/lib/attachments/image-bytes";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import type { DraftWrite } from "@traycer/protocol/host";
import {
  DRAFT_BLOB_MAX_BASE64_LENGTH,
  DRAFT_BLOB_MAX_BYTES,
} from "@traycer/protocol/host/drafts/schemas";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostAccountFence } from "@/lib/host/host-account-fence";
import {
  getImageBytes,
  startImageRestore,
  type LandingImageRestore,
  releaseSession,
  sha256Hex,
} from "@/lib/composer/landing-image-store";
import { tryReserveLandingImageResidencyIfRooted } from "@/lib/composer/landing-image-budget";
import { scheduleLandingImageReconcile } from "@/lib/composer/landing-image-gc";
import { bytesToBase64Async, base64ToBytes } from "@/lib/composer/image-base64";
import { DRAFT_BLOB_PUT_RESPONSE_TIMEOUT_MS } from "./draft-blob-transport-budget";
import { sniffImageMimeType } from "@/lib/attachments/image-mime-signature";
import { appLogger, describeLogError } from "@/lib/logger";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { blobHashesOfWrite } from "./draft-write-codec";
import { isDraftsCapabilityMissing } from "./draft-capability";

const blobUnsupportedHosts = new Set<string>();

/**
 * ## The once-per-host upload memo
 *
 * Every debounced draft write re-sent every image the draft still carries. The
 * bytes are content-addressed and the host already had them, so each repeat was
 * a megabyte of base64 on the wire to be told "yes, still there" - which is most
 * of what made a large draft's editing traffic unbearable even after the row
 * itself got small.
 *
 * Three maps, all keyed by host first, because every one of these facts is
 * about a particular host and nothing generalizes across two of them.
 *
 *  - `confirmedBlobOwners`: digest -> the owner it was confirmed FOR. Keyed by
 *    owner and not merely present/absent, because the host's draft blob store
 *    is owner-partitioned: the same digest confirmed under account A says
 *    nothing about whether account B's partition holds it, and treating it as
 *    confirmed would send a bare hash into a partition that cannot resolve it.
 *
 *    ONE slot per digest, not a set of owners, and the consequence is stated
 *    here so it is not read later as an oversight: confirming under B REPLACES
 *    A's record, so after an account switch A re-uploads once per digest. That
 *    is the fail-safe direction - an extra upload, never a bare hash the host
 *    cannot answer - and it is the chosen shape. Widen it to a
 *    per-digest owner SET only if switching accounts on one host turns out to
 *    be common enough for the churn to matter.
 *  - `inFlightBlobUploads`: upload key -> the upload already running for it, so
 *    two concurrent first writes of the same image issue ONE request.
 *    Registered before the local byte read, not after: the read is itself an
 *    await, and two callers that both got past it before either registered
 *    would both upload. The key carries the OWNER as well as the digest,
 *    because the host's blob store is owner-partitioned: a joiner under a
 *    different account would be handed an answer about bytes that landed in
 *    somebody else's partition, and that answer feeds the landing draft's
 *    eviction gate.
 *  - `unbridgeableBlobs`: digests this host answered `unsupported-format` for.
 *    Deliberately NOT owner-keyed - what a host's writer can decode is a
 *    property of the host BUILD, so a different account cannot change the
 *    answer. Only `forgetBlobUnsupportedHost` clears it, which is the
 *    host-may-have-upgraded signal: acquisition, and the mirror's re-bootstrap,
 *    since the host that answers a reconnect can be one that came back on a
 *    NEW build.
 *
 * ## Why an epoch, and why not the session's own generation
 *
 * A confirmation is only worth keeping if the host that gave it is still the
 * host we are talking to. `drafts.putBlob` can be acknowledged after a
 * reconnect has already re-listed against a host that restarted and lost the
 * blob - recording it then would leave the gate confident about bytes nothing
 * holds, and the send would go out bare.
 *
 * So each upload captures the host's epoch when it STARTS and reports success
 * only if that epoch still stands. Both consumers of the answer need the same
 * fence, which is why the retired-epoch arm reports FAILURE rather than "the
 * wire call succeeded but we did not memoize it":
 *
 *  - the send gate reads the memo, and a stale confirmation would send a bare
 *    hash to a host that no longer holds it;
 *  - `rememberLandingBlobsOnHost` reads `putDraftBlobs`' return, and
 *    `landingDraftPinsLocalImageBytes` stops pinning a landing draft's local
 *    bytes once every hash in it is "confirmed on the host". A stale
 *    acknowledgement there authorizes `evictAdoptedLandingMirrors` to discard
 *    the draft holding the only copy of the image.
 *
 * The second is the one that costs bytes rather than a round trip, and it is
 * exactly the host-restart case: the old conversation's ack cannot establish
 * custody on the new one. Reporting failure re-uploads on the new conversation,
 * which is the fail-safe direction.
 *
 * `DraftMirrorSession`'s own `bootGeneration` looks like the right counter and
 * is not: it bumps only in `close()`, so the reconnect re-bootstrap - the case
 * that matters here - reuses it. Bumping it there instead would also change
 * when `runBootstrap`'s two early-return guards fire, which is not this
 * change's to move.
 */
const confirmedBlobOwners = new Map<string, Map<string, string>>();
interface BlobUploadFlight {
  readonly lifetime: AbortSignal;
  readonly result: Promise<boolean>;
}
const inFlightBlobUploads = new Map<string, Map<string, BlobUploadFlight>>();
const unbridgeableBlobs = new Map<string, Set<string>>();
const blobEpochs = new Map<string, number>();

/**
 * ## The per-host upload gate
 *
 * At most {@link DRAFT_BLOB_UPLOAD_CONCURRENCY} `drafts.putBlob` requests in
 * flight per host, counted across EVERY caller in this renderer rather than
 * per call. A per-call pool bounded one submit's burst and nothing else:
 * `adoptUnadoptedLandingDraftsForHost` starts one `putDraftBlobs` per restored
 * draft and awaits them together, a draft write and a submit can overlap, and
 * each of those would have brought its own three workers - so restoring twenty
 * image-bearing drafts could open sixty FileReader encodes and sixty
 * multi-megabyte requests at once. One counter per host is what actually
 * limits the renderer's live encodes and the host's inbound frames.
 *
 * Slots hand over FIFO: a released slot goes to the longest waiter, so a call
 * that arrived first finishes first and a progress listener sees its own
 * digests settle in order. A holder never waits on the gate (it waits only on
 * its request, or on another holder's flight when it joins one), so the gate
 * cannot deadlock.
 */
interface UploadGate {
  inFlight: number;
  readonly waiters: Array<() => void>;
}

const uploadGates = new Map<string, UploadGate>();

/**
 * Takes a slot SYNCHRONOUSLY when one is free (`null`), else returns the
 * promise that resolves once a released slot has been handed to this caller.
 *
 * Synchronous on purpose, not `await`ed through a resolved promise: the
 * flight that follows captures the host's blob epoch at its START and
 * registers itself for de-duplication before its first await, and the
 * callers that bump the epoch or re-bootstrap right after starting a put rely
 * on the flight having begun in the same tick as the call (see the module
 * doc's ordering argument). One extra microtask between the call and the
 * flight would move that capture to after the caller's next synchronous
 * step.
 */
function acquireUploadSlot(hostId: string): Promise<void> | null {
  const existing = uploadGates.get(hostId);
  const gate: UploadGate = existing ?? { inFlight: 0, waiters: [] };
  if (existing === undefined) uploadGates.set(hostId, gate);
  if (gate.inFlight < DRAFT_BLOB_UPLOAD_CONCURRENCY) {
    gate.inFlight += 1;
    return null;
  }
  return new Promise((resolve) => {
    gate.waiters.push(resolve);
  });
}

function releaseUploadSlot(hostId: string): void {
  const gate = uploadGates.get(hostId);
  if (gate === undefined) return;
  const next = gate.waiters.shift();
  if (next !== undefined) {
    // The slot passes straight to the waiter; `inFlight` is unchanged.
    next();
    return;
  }
  gate.inFlight -= 1;
  if (gate.inFlight === 0) uploadGates.delete(hostId);
}

/** How many uploads one host has in flight right now; for tests. */
export function draftBlobUploadsInFlight(hostId: string): number {
  return uploadGates.get(hostId)?.inFlight ?? 0;
}

export function resetDraftBlobTransportForTests(): void {
  blobUnsupportedHosts.clear();
  confirmedBlobOwners.clear();
  inFlightBlobUploads.clear();
  unbridgeableBlobs.clear();
  blobEpochs.clear();
  uploadGates.clear();
  verdictWaiters.clear();
}

/**
 * The account a confirmation is recorded under, and the one the send gate asks
 * about. One reader for both so they can never key on different things - a gate
 * asking under a different id than the upload recorded would simply never fire,
 * silently, and every send would re-inline.
 *
 * `null` (signed out, or the context metadata not yet projected) records and
 * confirms nothing rather than falling back to a placeholder id, which would
 * pool two accounts into one bucket.
 */
export function currentDraftBlobOwnerId(): string | null {
  return useAuthStore.getState().contextMetadata?.userId ?? null;
}

/**
 * Whether a read that began under `owner` may still write into this window's
 * partition.
 *
 * The owner id ALONE is not enough, and the gap is not theoretical:
 * `setSigningIn` moves the status to `signing-in` without clearing
 * `contextMetadata`, so throughout a fresh sign-in attempt this window keeps
 * reporting the previous account's id. A read that started under A therefore
 * passes an id-only check for the whole attempt, and if that attempt settles
 * as B, A's bytes are already in B's partition - and rooted there by the
 * session entry `LandingImageRestore.putAtHash` seeds on its way through.
 *
 * The cloud leg has always paired the two, checking `authorizesCloudCapability`
 * beside its owner comparison. This is the host leg catching up to it.
 *
 * A false negative costs one wasted fetch, which is the trade the call sites
 * were already written around.
 */
function stillServingBlobIdentity(owner: string | null): boolean {
  return (
    currentDraftBlobOwnerId() === owner &&
    authorizesCloudCapability(useAuthStore.getState().status)
  );
}

function blobEpochOf(hostId: string): number {
  return blobEpochs.get(hostId) ?? 0;
}

/**
 * A new mirror bootstrap for this host: the confirmations it gave belong to the
 * conversation that just ended. Called on the re-bootstrap path too, which
 * acquisition alone does not cover - `draft-mirror-session.ts` re-lists on a
 * reconnect without re-acquiring, and that is exactly when a restarted host has
 * silently dropped its blobs.
 *
 * The unbridgeable set survives, per the module doc.
 */
export function forgetConfirmedDraftBlobs(hostId: string): void {
  blobEpochs.set(hostId, blobEpochOf(hostId) + 1);
  confirmedBlobOwners.delete(hostId);
  inFlightBlobUploads.delete(hostId);
}

/** Whether this host is known to hold `sha256` for `ownerUserId`. */
export function isDraftBlobConfirmed(
  hostId: string,
  sha256: string,
  ownerUserId: string | null,
): boolean {
  if (ownerUserId === null) return false;
  return confirmedBlobOwners.get(hostId)?.get(sha256) === ownerUserId;
}

/**
 * The subset of `hashes` this host holds for this owner - the send gate's
 * question. Answered as a set rather than a per-hash predicate so the caller
 * builds one union and the "every node is covered" test is a single pass.
 */
export function confirmedDraftBlobHashes(
  hostId: string,
  ownerUserId: string | null,
  hashes: ReadonlyArray<string>,
): ReadonlySet<string> {
  const held = new Set<string>();
  if (ownerUserId === null) return held;
  const perHost = confirmedBlobOwners.get(hostId);
  if (perHost === undefined) return held;
  for (const sha256 of hashes) {
    if (perHost.get(sha256) === ownerUserId) held.add(sha256);
  }
  return held;
}

/**
 * Drop these digests' confirmations for this host - the host says it does not
 * have them after all (`not-on-host`). The next write re-uploads.
 */
export function invalidateDraftBlobConfirmations(
  hostId: string,
  hashes: ReadonlyArray<string>,
): void {
  const perHost = confirmedBlobOwners.get(hostId);
  if (perHost === undefined) return;
  for (const sha256 of hashes) perHost.delete(sha256);
  if (perHost.size === 0) confirmedBlobOwners.delete(hostId);
}

/**
 * This host's writer refuses this digest's format. The node re-inlines from now
 * on, with no further round trip to be told the same thing.
 */
export function markDraftBlobUnbridgeable(
  hostId: string,
  sha256: string,
): void {
  const perHost = unbridgeableBlobs.get(hostId);
  if (perHost === undefined) {
    unbridgeableBlobs.set(hostId, new Set([sha256]));
    return;
  }
  perHost.add(sha256);
}

export function isDraftBlobUnbridgeable(
  hostId: string,
  sha256: string,
): boolean {
  return unbridgeableBlobs.get(hostId)?.has(sha256) === true;
}

/**
 * Drop the "this host withholds blob methods" cache so the next put/read
 * re-probes. Same shape as the scope-cache invalidate: a reconnecting
 * session (host upgraded mid-lifetime) is the signal, not a timer.
 */
export function forgetBlobUnsupportedHost(hostId: string): void {
  blobUnsupportedHosts.delete(hostId);
  // A host that may have upgraded is a host whose every cached verdict is
  // suspect, including which formats it refuses - that is the one signal that
  // can change the unbridgeable answer.
  unbridgeableBlobs.delete(hostId);
  forgetConfirmedDraftBlobs(hostId);
}

export function hostWithholdsDraftBlobs(hostId: string): boolean {
  return blobUnsupportedHosts.has(hostId);
}

/**
 * Calls waiting on a host's capability verdict; see
 * `putDraftBlobsWithProgress`. Per HOST, like the gate and the flag it is
 * the notification for: the verdict is one fact about the host, and every
 * call with digests up on it is entitled to it the moment it is known, not
 * only the call whose own request happened to be the one refused.
 */
const verdictWaiters = new Map<string, Set<() => void>>();

function markBlobUnsupported(hostId: string): void {
  blobUnsupportedHosts.add(hostId);
  const waiters = verdictWaiters.get(hostId);
  if (waiters === undefined) return;
  verdictWaiters.delete(hostId);
  for (const wake of waiters) wake();
}

function awaitVerdict(hostId: string, wake: () => void): () => void {
  const waiters = verdictWaiters.get(hostId) ?? new Set<() => void>();
  verdictWaiters.set(hostId, waiters);
  waiters.add(wake);
  return () => {
    waiters.delete(wake);
    if (waiters.size === 0 && verdictWaiters.get(hostId) === waiters) {
      verdictWaiters.delete(hostId);
    }
  };
}

function isBlobUnsupported(error: unknown): boolean {
  return (
    isDraftsCapabilityMissing(error) ||
    (error instanceof HostRpcError && error.code === "E_HOST_UNSUPPORTED")
  );
}

/**
 * Upload every `blobHashes` entry the local landing partition still holds.
 * Missing local bytes and digest-mismatch skip that hash (fail closed
 * per-image). A host that withholds the methods is treated as an old host:
 * hash-only content, never an error surface.
 */
export type DraftBlobClient = {
  readonly request: HostRequester<HostRpcRegistry>["request"];
  /**
   * `drafts.putBlob` rides this, never the plain `request` above, because it
   * needs an idempotency key and a budget the default 30s unary one cannot
   * give a multi-megabyte body.
   *
   * Widened on the TYPE rather than at the call site so every provider - the
   * draft mirror, tab recovery, the composer - hands over a client that can
   * make that call. A `request`-only client was enough while uploads rode the
   * default budget with no key; it is not enough now, and a type that still
   * said so would push the choice back to whichever caller happened to be
   * first.
   */
  readonly requestWithOptions: HostRequester<HostRpcRegistry>["requestWithOptions"];
  /** The account an upload's fence is checked against (`HostAccountFence`). */
  readonly getRequestContextUserId: HostRequester<HostRpcRegistry>["getRequestContextUserId"];
};

/**
 * The account the upload is for and the Clear it belongs to. The fence's
 * account owns the bytes on the host, and an upload is sent only while that
 * account is still signed in.
 */
interface BlobUploadScope {
  readonly fence: HostAccountFence;
  readonly lifetime: AbortSignal;
}

export async function putDraftBlobsForWrite(
  hostId: string,
  client: DraftBlobClient,
  write: DraftWrite,
  scope: BlobUploadScope,
): Promise<ReadonlyArray<string>> {
  return putDraftBlobsWithProgress({
    hostId,
    client,
    hashes: blobHashesOfWrite(write),
    fence: scope.fence,
    writeSignal: scope.lifetime,
    onProgress: null,
  });
}

export async function putDraftBlobs(
  hostId: string,
  client: DraftBlobClient,
  hashes: readonly string[],
  fence: HostAccountFence,
): Promise<ReadonlyArray<string>> {
  return putDraftBlobsWithProgress({
    hostId,
    client,
    hashes,
    fence,
    onProgress: null,
  });
}

/**
 * How many `drafts.putBlob` requests one call keeps in flight at once.
 *
 * Uploads used to be strictly serial, and a fifteen-image submit was fifteen
 * round trips end to end - on a local host that is ~40 ms each, on a remote
 * host it is a relay session's worth of pacing each. Three at a time keeps a
 * burst's wall clock near the slowest single upload without asking a remote
 * session to interleave more bodies than its per-session pacer can drain, and
 * without the renderer holding more than three base64 copies of an image at
 * once (each is ~5 MiB for a prepared image).
 */
export const DRAFT_BLOB_UPLOAD_CONCURRENCY = 3;

/** Where an upload burst is, for a surface that wants to show it. */
export interface DraftBlobUploadProgress {
  /** Digests answered so far, confirmed or not. */
  readonly completed: number;
  /** Digests this call had to send - the memo hits are not counted. */
  readonly total: number;
}

export type DraftBlobUploadProgressListener = (
  progress: DraftBlobUploadProgress,
) => void;

/**
 * {@link putDraftBlobs} with a progress listener. The listener is called once
 * before the first request with `completed: 0` and once after every digest
 * settles, on the same tick, so a caller rendering "k of N" sees every step.
 * `null` reports nothing and is what the plain entry point passes.
 *
 * Digests are de-duplicated first: two nodes carrying one image are one upload,
 * and with several in flight at once the in-flight join below would otherwise
 * report the same digest twice.
 */
export async function putDraftBlobsWithProgress(input: {
  readonly hostId: string;
  readonly client: DraftBlobClient;
  readonly hashes: readonly string[];
  readonly fence: HostAccountFence;
  readonly writeSignal?: AbortSignal;
  readonly onProgress: DraftBlobUploadProgressListener | null;
}): Promise<ReadonlyArray<string>> {
  const { hostId, client, hashes, fence, onProgress } = input;
  const ownerUserId = fence.account;
  const lifetime = input.writeSignal ?? draftMirrorWriteSignal();
  const scope = { fence, lifetime };
  if (!draftMirrorWriteIsCurrent(lifetime) || hashes.length === 0) return [];
  if (blobUnsupportedHosts.has(hostId)) return [];
  const confirmed: string[] = [];
  const pending: string[] = [];
  for (const sha256 of new Set(hashes)) {
    // The memo hit, and the whole point: no local read, no
    // base64, no request.
    if (isDraftBlobConfirmed(hostId, sha256, ownerUserId)) {
      confirmed.push(sha256);
      continue;
    }
    pending.push(sha256);
  }
  if (pending.length === 0) return confirmed;
  const total = pending.length;
  let completed = 0;
  let settled = false;
  onProgress?.({ completed, total });
  // The capability verdict ends the call on its own. Once one request has
  // answered that the host withholds the method, every digest not yet sent
  // is skipped - but the siblings already on the wire are still awaited by
  // a plain `Promise.all`, and a sibling whose response is delayed or lost
  // would hold an old-host fallback that is already decided until its own
  // budget expired. The serial loop returned at the first refusal; this
  // does the same by racing the fan-out against the verdict. The siblings
  // finish on their own (their flights never reject and release their slots
  // in `finally`), and nothing they settle after this returns is reported.
  //
  // The verdict is the HOST's, delivered by `markBlobUnsupported` to every
  // call waiting on that host - not only to the call whose own request was
  // the refused one. Overlapping calls share the gate and the flag, so a
  // call whose requests are all delayed, with no digest left in its queue
  // to observe the flag, would otherwise wait its whole budget on a
  // fallback another call had already decided for it.
  let resolveVerdict: () => void = () => undefined;
  const verdict = new Promise<void>((resolve) => {
    resolveVerdict = resolve;
  });
  const stopAwaitingVerdict = awaitVerdict(hostId, resolveVerdict);
  // Every digest queues on the HOST's gate (see "The per-host upload gate"),
  // not on a pool of this call's own, so the limit holds across overlapping
  // callers. Each digest still settles into this call's own progress count.
  const fanOut = Promise.all(
    pending.map(async (sha256) => {
      let acknowledged = false;
      // A flight already going up for this digest is joined WITHOUT a slot:
      // the slot is the initiator's for the flight's duration, and a joiner
      // holding a second one would charge the host's limit for a request it
      // never sends - three joiners of one flight would fill the gate and
      // park a fourth caller's genuinely new digest behind them.
      const joined = joinBlobUploadInFlight(hostId, sha256, scope);
      if (joined !== null) {
        acknowledged = await joined;
      } else {
        const slot = acquireUploadSlot(hostId);
        if (slot !== null) await slot;
        // A flight for this digest that another caller started while this
        // one waited: joined AFTER the slot is given back, so the slot is
        // only ever held by a caller whose own request is on the wire. Held
        // through the join, an initiator and two late joiners of one slow
        // body would fill the gate while issuing a single request.
        let joinedAfterWait: Promise<boolean> | null = null;
        try {
          // Re-checked once the slot is held, all three: while this digest
          // waited for a slot, another caller's flight for it may have
          // finished (the memo now holds it - a second multi-megabyte upload
          // of a confirmed digest is the waste the memo exists to prevent)
          // or may still be up (joined below, slot-free), and a sibling may
          // have learned the host withholds the method - a joined upload can
          // be the one that discovers that, and its joiner sees it only
          // through this flag. Every digest still waiting stops at the same
          // signal, so the remaining ones are never sent.
          if (!draftMirrorWriteIsCurrent(lifetime)) return;
          if (isDraftBlobConfirmed(hostId, sha256, ownerUserId)) {
            acknowledged = true;
          } else if (!blobUnsupportedHosts.has(hostId)) {
            joinedAfterWait = joinBlobUploadInFlight(hostId, sha256, scope);
            if (joinedAfterWait === null) {
              acknowledged = await joinOrStartBlobUpload(
                hostId,
                client,
                sha256,
                scope,
              );
            }
          }
        } finally {
          releaseUploadSlot(hostId);
        }
        if (joinedAfterWait !== null) acknowledged = await joinedAfterWait;
      }
      if (acknowledged && !settled && draftMirrorWriteIsCurrent(lifetime))
        confirmed.push(sha256);
      if (settled) return;
      completed += 1;
      onProgress?.({ completed, total });
    }),
  );
  try {
    await Promise.race([fanOut, verdict]);
  } finally {
    settled = true;
    stopAwaitingVerdict();
  }
  return confirmed;
}

/**
 * Undo a host-blob writeback that landed under a different account.
 *
 * Twin of `retireCrossedWrite` on the cloud leg, and the same two steps for the
 * same reasons: release the session entry synchronously because it is itself a
 * GC root, then let the root-aware reconcile decide about the durable bytes. A
 * direct delete here would re-read roots and then await a transaction, and an
 * account that acquired the digest inside that window would lose bytes it now
 * names; the sweep's `reclaimImageBytes` probes on the far side of its own
 * delete instead. *
 * BEST EFFORT, and the limits are stated rather than implied because the two
 * halves are not equally strong:
 *
 *  - the session release is a GUARANTEE. It is synchronous, and it is what
 *    removes the GC root - so the bytes stop being reachable through this
 *    window's cache the instant this returns, which is the half that matters
 *    for the account that must not see them.
 *  - the durable reclaim is NOT. The sweep reads roots and then hops inside
 *    idb-keyval before deleting, so its own outcome is racy in both directions
 *    (see the note in `landing-image-gc.reconcile`), and `getImageBytes` /
 *    `knownHashes` can still answer for a digest until a sweep succeeds.
 *
 * Closing the second properly means letting a root acquisition veto a delete
 * already enqueued, which is a change to the storage protocol and does not
 * belong in an identity helper. Until then: unreferenced, unreachable through
 * the session, and reclaimed on a later sweep.
 */
function retireCrossedBlobWrite(sha256: string): void {
  appLogger.warn("[draft-blobs] readBlob landed after an identity change", {
    sha256,
  });
  releaseSession(sha256);
  scheduleLandingImageReconcile();
}

/** The in-flight key: one upload per (host, digest, owner) at a time. */
function blobUploadKey(sha256: string, ownerUserId: string | null): string {
  // A null owner is its own bucket rather than sharing the first account's: an
  // upload made with no signed-in identity records no confirmation, so joining
  // it would hand a real owner an answer nothing memoized.
  return `${sha256}\u0000${ownerUserId ?? ""}`;
}

/**
 * One upload per host, digest, owner and Clear lifetime. A new lifetime
 * never joins an upload that Clear ended.
 *
 * The owner is in the key because the host partitions blobs by it. Keyed by
 * digest alone, owner B joining owner A's flight was told `true` while
 * `uploadOneDraftBlob` recorded the confirmation only for A - and that `true`
 * is what `rememberLandingBlobsOnHost` turns into permission to evict B's local
 * bytes, in a partition that may not hold them. Same shape as the retired-epoch
 * bug one function down: an answer about one conversation used for another.
 *
 * The registration is synchronous with the decision to start - before
 * `uploadOneDraftBlob`'s first await - which is the only ordering that actually
 * dedupes. Registering after the local byte read would let two callers both
 * finish that read, both find the map empty, and both upload.
 */
function joinOrStartBlobUpload(
  hostId: string,
  client: DraftBlobClient,
  sha256: string,
  scope: BlobUploadScope,
): Promise<boolean> {
  const { fence, lifetime } = scope;
  const joined = joinBlobUploadInFlight(hostId, sha256, scope);
  if (joined !== null) return joined;
  const key = blobUploadKey(sha256, fence.account);
  // Never rejects - every failure is contained into `false` - so the cleanup
  // below and the joiners above need no rejection handling of their own.
  const flight = {
    lifetime,
    result: uploadOneDraftBlob(hostId, client, sha256, scope),
  };
  const perHost = inFlightBlobUploads.get(hostId);
  if (perHost === undefined) {
    inFlightBlobUploads.set(hostId, new Map([[key, flight]]));
  } else {
    perHost.set(key, flight);
  }
  void flight.result.finally(() => {
    const live = inFlightBlobUploads.get(hostId);
    // Identity-checked: `forgetConfirmedDraftBlobs` may have dropped this
    // host's map and a NEWER upload of the same digest may already own the
    // slot. Deleting by key alone would evict that one and un-dedupe it.
    if (live?.get(key) !== flight) return;
    live.delete(key);
    if (live.size === 0) inFlightBlobUploads.delete(hostId);
  });
  return flight.result;
}

/** The flight already going up for `(host, digest, owner)`, or `null`. */
function joinBlobUploadInFlight(
  hostId: string,
  sha256: string,
  scope: BlobUploadScope,
): Promise<boolean> | null {
  const { fence, lifetime } = scope;
  const flight = inFlightBlobUploads
    .get(hostId)
    ?.get(blobUploadKey(sha256, fence.account));
  return flight?.lifetime === lifetime ? flight.result : null;
}

/** Resolves `true` when the host acknowledged holding the digest. Never rejects. */
async function uploadOneDraftBlob(
  hostId: string,
  client: DraftBlobClient,
  sha256: string,
  scope: BlobUploadScope,
): Promise<boolean> {
  const { fence, lifetime } = scope;
  const ownerUserId = fence.account;
  // Captured at the START, per the module doc: what matters is whether the
  // conversation this upload belongs to is still the live one by the time it
  // is answered.
  const epoch = blobEpochOf(hostId);
  try {
    // Inside the try, not before it. The local read is IndexedDB and can
    // reject; outside the containment that rejection escaped as the flight's
    // own, and the cleanup `.finally` chained onto it - which nothing awaits -
    // became a SECOND, detached unhandled rejection even when the caller
    // handled the first. The "never rejects" claim above has to be true across
    // the whole operation for that discarded promise to be safe.
    if (!draftMirrorWriteIsCurrent(lifetime)) return false;
    const bytes = await untilAborted(getImageBytes(sha256), lifetime);
    if (bytes === undefined || !draftMirrorWriteIsCurrent(lifetime))
      return false;
    // Encoded off the main thread: this is a prepared image of up to 3.75 MiB,
    // and the synchronous helper spends ~70 ms of renderer time per image on
    // it - jank the composer shows as a stutter for every image in a burst.
    const bytesBase64 = await untilAborted(bytesToBase64Async(bytes), lifetime);
    // The read and encode above can outlast the account the upload is for.
    if (!draftMirrorWriteIsCurrent(lifetime) || !fence.admits()) return false;
    const response = await client.requestWithOptions(
      "drafts.putBlob",
      { sha256, bytesBase64 },
      {
        // The blob's OWN digest. A `putBlob` the transport replays - because a
        // relay leg died mid-body and the retrying messenger re-sent it - is by
        // construction the same upload: the params are byte-identical and the
        // host stores content-addressed bytes, so the second arrival resolves
        // to the same file rather than a second copy.
        //
        // It is NOT what keeps two concurrent callers to one body: the key
        // deduplicates a TRANSPORT replay of one submission, while two
        // submissions are two flights. That is `inFlightBlobUploads`' job.
        idempotencyKey: sha256,
        // The default unary budget is 30s, sized for a few KB of JSON crossing
        // a relay. A prepared image is ~5 MiB once base64 has inflated it and
        // rides ONE request, so under the default a genuinely-succeeding
        // upload is discarded client-side while the host stores the bytes.
        responseTimeoutMs: DRAFT_BLOB_PUT_RESPONSE_TIMEOUT_MS,
        // No floor: the method has existed since `drafts@1.0`, and a host that
        // withholds it is already handled as an old host below.
        requiredHostMethodVersion: null,
        // Joiners share this Clear lifetime. A new lifetime owns its own flight.
        ...draftMirrorRequestLifetime(lifetime),
      },
    );
    if (!draftMirrorWriteIsCurrent(lifetime)) return false;
    if (!response.ok) {
      appLogger.warn("[draft-blobs] putBlob digest-mismatch", { sha256 });
      return false;
    }
    if (blobEpochOf(hostId) !== epoch) {
      // Unconfirmed, not "confirmed but unmemoized". This acknowledgement
      // describes a mirror conversation that has since been replaced, so it
      // establishes nothing about the one now running - see the epoch section
      // of the module doc for why BOTH consumers need that answer.
      appLogger.warn("[draft-blobs] putBlob acknowledged after re-bootstrap", {
        sha256,
      });
      return false;
    }
    if (ownerUserId === null) {
      // Acknowledged, and still UNCONFIRMED - the third case of the same rule
      // as the two arms above. With no signed-in identity there is nothing to
      // memoize against, so `isDraftBlobConfirmed` will keep answering false;
      // returning `true` here would put the digest in
      // `confirmedHostBlobHashes` anyway, and `landingDraftPinsLocalImageBytes`
      // would stop pinning the local bytes on the strength of a claim no memo
      // can corroborate. The two consumers must agree, and the memo is the one
      // that can be asked again.
      appLogger.warn("[draft-blobs] putBlob acknowledged with no owner", {
        sha256,
      });
      return false;
    }
    recordConfirmedBlob(hostId, sha256, ownerUserId);
    return true;
  } catch (error: unknown) {
    if (!draftMirrorWriteIsCurrent(lifetime)) return false;
    if (isBlobUnsupported(error)) {
      // Fenced on the SAME epoch as a success, and for the mirror reason. A
      // refusal is a verdict about the host BUILD, and the re-bootstrap that
      // moved the epoch is the signal that the build may have changed - so a
      // refusal from the previous connection, landing after that reset, would
      // re-mark an upgraded host unsupported and short-circuit every blob call
      // until the next reconnect. Undoing the re-probe with the very answer it
      // was meant to discard.
      if (blobEpochOf(hostId) === epoch) markBlobUnsupported(hostId);
      else {
        appLogger.warn("[draft-blobs] putBlob refused after re-bootstrap", {
          sha256,
        });
      }
      return false;
    }
    appLogger.warn("[draft-blobs] putBlob failed", {
      sha256,
      error: describeLogError(error),
    });
    return false;
  }
}

function recordConfirmedBlob(
  hostId: string,
  sha256: string,
  ownerUserId: string,
): void {
  const perHost = confirmedBlobOwners.get(hostId);
  if (perHost === undefined) {
    confirmedBlobOwners.set(hostId, new Map([[sha256, ownerUserId]]));
    return;
  }
  perHost.set(sha256, ownerUserId);
}

/**
 * Fetch missing hashes into the window-partitioned landing-image-store.
 * Already-local hashes are left alone. `missing` / corrupt collapse to
 * skip (images render unavailable).
 */
export function readDraftBlobsIntoLocalStore(
  hostId: string,
  client: DraftBlobClient,
  hashes: readonly string[],
): Promise<ReadonlyMap<string, ImageBlob>> {
  return readDraftBlobs(hostId, client, hashes, storeRecoveredHostBlob);
}

async function storeRecoveredHostBlob(
  restore: LandingImageRestore,
  hash: string,
  bytes: ImageBytes,
): Promise<"stored" | "ephemeral" | "invalid"> {
  // An unrooted pre-apply read and a full partition may hand verified bytes
  // to this caller, but must not create a resident session/IDB entry.
  // Verify before reserving: overlapping replies for this hash can have
  // different lengths until their digests have been checked. An unverified
  // smaller reply must not reserve on behalf of a larger valid reply.
  if ((await sha256Hex(bytes)) !== hash) return "invalid";
  const reservation = tryReserveLandingImageResidencyIfRooted(
    hash,
    bytes.byteLength,
  );
  if (reservation === null) return "ephemeral";
  try {
    return (await restore.putAtHash(hash, bytes)) ? "stored" : "invalid";
  } finally {
    reservation.release();
  }
}

/** Read without storing so recovery can admit the complete byte batch first.
 * The recovery writer must validate digests before installing these bytes.
 */
export function readDraftBlobsForRecovery(
  hostId: string,
  client: DraftBlobClient,
  hashes: readonly string[],
): Promise<ReadonlyMap<string, ImageBlob>> {
  return readDraftBlobs(hostId, client, hashes, () =>
    Promise.resolve("ephemeral" as const),
  );
}

/** Read a complete head's bytes from its serving peer before admitting it. */
export async function readWholeDraftBlobs(input: {
  readonly client: DraftBlobClient;
  readonly hashes: readonly string[];
  readonly signal: AbortSignal;
}): Promise<ReadonlyMap<string, ImageBlob> | null> {
  const { client, hashes, signal } = input;
  const owner = currentDraftBlobOwnerId();
  if (owner === null || !stillServingBlobIdentity(owner)) return null;
  const images = new Map<string, ImageBlob>();
  try {
    for (const sha256 of new Set(hashes)) {
      if (signal.aborted || !stillServingBlobIdentity(owner)) return null;
      // A renderer cache hit does not establish custody in this peer's scope.
      const response = await client.requestWithOptions(
        "drafts.readBlob",
        { sha256 },
        {
          idempotencyKey: null,
          responseTimeoutMs: null,
          requiredHostMethodVersion: {
            method: "drafts.readBlob",
            version: { major: 1, minor: 1 },
          },
          signal,
        },
      );
      if (!response.ok) return null;
      const image = await verifyWholeDraftImage(sha256, response.bytesBase64);
      if (image === null) return null;
      images.set(sha256, image);
    }
  } catch (error: unknown) {
    if (!signal.aborted) {
      appLogger.warn("[draft-blobs] whole draft read failed", {
        error: describeLogError(error),
      });
    }
    return null;
  }
  return signal.aborted || !stillServingBlobIdentity(owner) ? null : images;
}

async function verifyWholeDraftImage(
  sha256: string,
  bytesBase64: string,
): Promise<ImageBlob | null> {
  if (bytesBase64.length > DRAFT_BLOB_MAX_BASE64_LENGTH) return null;
  const bytes = base64ToBytes(bytesBase64);
  if (bytes === null || bytes.byteLength > DRAFT_BLOB_MAX_BYTES) return null;
  const mimeType = sniffImageMimeType(bytes);
  if (mimeType === null || (await sha256Hex(bytes)) !== sha256) return null;
  return { bytes, mimeType };
}

async function readDraftBlobs(
  hostId: string,
  client: DraftBlobClient,
  hashes: readonly string[],
  store: (
    restore: LandingImageRestore,
    hash: string,
    bytes: ImageBytes,
  ) => Promise<"stored" | "ephemeral" | "invalid">,
): Promise<ReadonlyMap<string, ImageBlob>> {
  const images = new Map<string, ImageBlob>();
  if (hashes.length === 0) return images;
  if (blobUnsupportedHosts.has(hostId)) return images;
  // Captured before the first request, exactly as `uploadOneDraftBlob` does.
  // A read is as able to outlive its connection as a write, and a refusal is a
  // verdict about the host BUILD - so a `drafts.readBlob` still in flight when
  // a re-bootstrap re-probes would otherwise restore the verdict that reset
  // just cleared, and short-circuit every blob call on an upgraded host until
  // the next reconnect.
  const epoch = blobEpochOf(hostId);
  // And the ACCOUNT, for the writeback below. `drafts.readBlob` has no
  // cancellation signal and the landing-image store it writes into is
  // window-global and NOT account-partitioned, so bytes fetched for account A
  // and answered after a sign-out or a switch would be seeded into the session
  // cache and IndexedDB that account B is now using - and the session entry is
  // itself a GC root, so they would stay. The cloud-payload sibling fences the
  // same boundary; this is the host leg of it.
  const owner = currentDraftBlobOwnerId();
  // And the clear lifetime: a clear adopted while a read is out refuses its write.
  const restore = startImageRestore();
  for (const sha256 of hashes) {
    // Contained, and the containment is the point: an unavailable or failing
    // IndexedDB makes this reject, and OUTSIDE a catch that rejection escaped
    // the whole read - taking the `drafts.readBlob` request below with it, so
    // a host that had the bytes was never asked. A local-store fault is "not
    // here", which is exactly the case the host leg exists for.
    const existing = await getImageBytes(sha256).catch((error: unknown) => {
      appLogger.warn("[draft-blobs] local image read failed", {
        sha256,
        error: describeLogError(error),
      });
      return undefined;
    });
    if (existing !== undefined) {
      const mimeType = sniffImageMimeType(existing) ?? "image/png";
      images.set(sha256, { bytes: existing, mimeType });
      continue;
    }
    try {
      const response = await client.request("drafts.readBlob", { sha256 });
      if (!response.ok) continue;
      const bytes = base64ToBytes(response.bytesBase64);
      if (bytes === null) continue;
      // Checked immediately before the write, and again after it: `store`
      // hashes and awaits IndexedDB, so a check on only one side leaves the
      // other half of that window open. Losing this race costs one wasted
      // fetch; winning it wrongly costs an image in the wrong account's
      // partition.
      if (!stillServingBlobIdentity(owner)) return images;
      const disposition = await store(restore, sha256, bytes);
      if (disposition === "invalid") continue;
      if (!stillServingBlobIdentity(owner)) {
        if (disposition === "stored") retireCrossedBlobWrite(sha256);
        return images;
      }
      const mimeType = sniffImageMimeType(bytes) ?? "image/png";
      images.set(sha256, { bytes, mimeType });
    } catch (error: unknown) {
      if (isBlobUnsupported(error)) {
        if (blobEpochOf(hostId) === epoch) markBlobUnsupported(hostId);
        else {
          appLogger.warn("[draft-blobs] readBlob refused after re-bootstrap", {
            sha256,
          });
        }
        // Returning either way: this host answered "no such method" on the
        // connection that served this request, so there is nothing to gain by
        // asking it for the remaining hashes on that same connection.
        return images;
      }
      appLogger.warn("[draft-blobs] readBlob failed", {
        sha256,
        error: describeLogError(error),
      });
    }
  }
  return images;
}
