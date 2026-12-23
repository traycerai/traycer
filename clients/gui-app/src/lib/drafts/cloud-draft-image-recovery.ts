import { loggableDesktopStateIpcError } from "@traycer-clients/shared/platform/desktop-state-fault";
/**
 * The third and last byte source for a draft image: the cloud
 * `image-attachment` blob the owning host already published.
 *
 * ## Why this leg has to exist
 *
 * The other two legs are both *this device's*: the window's own image partition
 * and `drafts.readBlob` on a host this window holds a draft mirror on. Neither
 * can answer in the two cases the draft replica was designed for - a SECOND
 * WINDOW whose tiles are bound to a different host than the draft's owner, and
 * a SECOND DEVICE whose owner host is asleep. In both, the document arrives
 * through the cloud ingest carrying nothing but content hashes, and every local
 * source is empty by construction.
 *
 * The bytes are already in the cloud: `DraftPublicationService.publishBlobs`
 * uploads each `blobHashes` entry as `{ taskId: scopeId, chatId: draftId,
 * ref: { kind: "image-attachment", sha256 } }` before it commits the head. What
 * was missing was the client asking.
 *
 * ## The route
 *
 * The pool serves the viewer's draft blobs by hash with `drafts.readBlob`.
 * Computers use `epic.readCloudChatPayload`. The part reader
 * fetches `api/chats/part` and serves shards only; the payload reader fetches
 * `api/chats/blob` by `(blobKind, sha256)`, and `image-attachment` is one of the
 * three kinds it serves. Same byte-pipe posture as every other cloud read: the
 * request goes to whatever host THIS DEVICE runs - generally not the owning host,
 * which is exactly what makes the owner-offline case work - and the host neither
 * parses nor verifies anything it moves.
 *
 * ## Source registration and two byte readers
 *
 * - Cloud ingest records addresses without reading image bytes. After the
 *   visible landing draft paints, idle prefetch may warm its missing images.
 * - {@link recoverCloudDraftImages} fetches the legacy stash before conversion,
 *   because conversion requires verified bytes even when no row roots them yet.
 * - {@link readCloudDraftImageBytes} is the lazy leg `resolveDraftImageBytes`
 *   calls. It is what makes rendering deterministic rather than a race: a strip's
 *   own first fetch performs the cloud read, instead of hoping an idle pass
 *   lands inside `useImageBlobUrlState`'s four-attempt retry ladder.
 *
 * All byte readers go through {@link transferFor}, which is single-flight per
 * hash. The stash and idle passes hold each worker slot for its whole transfer;
 * a lazy render/submit reader waits a bounded time and then settles for a miss.
 *
 * ## Nothing here throws, and nothing unverified is kept
 *
 * `resolveDraftImageBytes` promises its callers bytes-or-null and three submit
 * continuations discard its promise, so an escaping rejection would abandon a
 * send with no message. Every failure below - a refusal, a timeout, a decode
 * fault, a host that predates the method - answers `null` and leaves the node
 * hash-only for the host's own dangling-hash guard to rule on.
 *
 * A resident write reserves the landing-image budget and is digest-verified by
 * `LandingImageRestore.putAtHash`. An unrooted or refused write remains ephemeral:
 * {@link sha256Hex} verifies it before handing it to the waiting caller. A
 * digest mismatch is stored nowhere and returned to nobody.
 */
import type { CloudChatIdentity } from "@traycer/protocol/host/epic/cloud-chat";
import {
  DRAFT_BLOB_MAX_BASE64_LENGTH,
  DRAFT_BLOB_MAX_BYTES,
} from "@traycer/protocol/host/drafts/schemas";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";

import type { ImageBytes } from "@/lib/attachments/image-bytes";
import {
  MAX_ENCODED_PAYLOAD_CHARS,
  MAX_RENDERED_PAYLOAD_BYTES,
} from "@/lib/chats/cloud-chat-payloads";
import { base64ToBytes } from "@/lib/composer/image-base64";
import {
  LandingImageRootsUnreadableError,
  landingLiveImageRootHashes,
  tryReserveLandingImageResidency,
  tryReserveLandingImageResidencyIfRooted,
  type LandingImageBudgetReservation,
} from "@/lib/composer/landing-image-budget";
import {
  getImageBytes,
  startImageRestore,
  type LandingImageRestore,
  releaseSession,
  sha256Hex,
} from "@/lib/composer/landing-image-store";
import { scheduleLandingImageReconcile } from "@/lib/composer/landing-image-gc";
import { appLogger, describeLogError } from "@/lib/logger";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { currentDraftBlobOwnerId } from "./draft-blob-transport";
import {
  claimCloudDraftTurn,
  cloudDraftReadScopeSignal,
  waitCloudDraftTurn,
} from "./cloud-draft-read-admission";

import type { DraftBlobClient } from "./draft-blob-transport";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";

/**
 * How long one blob read is waited on.
 *
 * Its own bound rather than the RPC's, because the lazy leg runs inside
 * `prepareDraftImageInlining`'s bounded reconcile loop while a submit is held
 * open: a send must not sit on the frame timeout once per unresolved image. The
 * request itself is not cancellable (`HostRequester.request` takes no signal),
 * so this stops the WAIT, not the transfer. A late answer may warm the partition
 * if its budget admits it; an ephemeral answer remains available only to a
 * caller still waiting on that transfer.
 */
const CLOUD_DRAFT_IMAGE_READ_TIMEOUT_MS = 10_000;

/**
 * The transfer's own hard cap - a leak guard, not a responsiveness bound.
 *
 * Deliberately far above the caller's wait. Its only job is to stop a wedged
 * socket or a blocked IndexedDB from parking a stash/idle worker for the life
 * of the renderer. If this ever fires on a
 * healthy connection the constant is wrong, not the design.
 */
const CLOUD_DRAFT_IMAGE_TRANSFER_TIMEOUT_MS = 60_000;

/** What {@link waitBounded} answers when the wait, not the work, ended. */
const READ_TIMED_OUT = Symbol("cloud-draft-image-read-timed-out");

/** Simultaneous blob reads in one stash or idle visible-draft pass. */
const CLOUD_DRAFT_IMAGE_RECOVERY_CONCURRENCY = 4;

/**
 * How many hashes keep a remembered cloud source.
 *
 * The map exists so the LAZY leg can name a draft it was told about minutes
 * ago; it is not a cache of bytes and holds none. Bounded so a long session
 * that ingests many drafts cannot grow it without limit - eviction costs at
 * worst one image that falls back to hash-only, which is this leg's ordinary
 * miss.
 */
const CLOUD_DRAFT_IMAGE_SOURCE_LIMIT = 512;

/**
 * Where one hash's published bytes can be asked for.
 *
 * `client` is the requester of the host that INGESTED the draft - the byte pipe,
 * not the owner. It is captured rather than looked up so this module stays a
 * leaf the resolver can import without dragging in the mirror coordinator; a
 * re-ingest replaces it with whatever mirror is mounted then, and a requester
 * whose host has gone simply fails the read.
 */
interface CloudDraftImageSource {
  readonly identity: CloudChatIdentity;
  readonly hostId: string;
  readonly client: DraftBlobClient;
}

/**
 * How many distinct addresses one digest keeps.
 *
 * More than one because a cloud read is addressed by a DRAFT's identity, not by
 * the digest: two drafts can name the same image and only one of them have a
 * retrievable blob behind it. Publication is advisory - it is skipped when the
 * publishing host no longer held the bytes, and a blob can be swept later - so
 * the newest address is not the likeliest to answer, it is only the newest.
 * Small because the list is a fallback chain walked on a miss, not an index.
 */
const CLOUD_DRAFT_IMAGE_SOURCES_PER_HASH = 3;

const sourcesByHash = new Map<string, CloudDraftImageSource[]>();
let sourceVersion = 0;
const sourceListeners = new Set<() => void>();

export function subscribeCloudDraftImageSources(
  listener: () => void,
): () => void {
  sourceListeners.add(listener);
  return () => sourceListeners.delete(listener);
}

export function cloudDraftImageSourceVersion(): number {
  return sourceVersion;
}

function publishCloudDraftImageSourcesChanged(): void {
  sourceVersion += 1;
  for (const listener of sourceListeners) listener();
}
interface CloudDraftImageFlight {
  readonly owner: string | null;
  readonly scope: AbortSignal;
  /** Each caller holds its own priority until it stops waiting on this flight. */
  readonly waiters: Set<() => boolean>;
  readonly work: Promise<ImageBytes | null>;
}

const inFlightByHash = new Map<string, CloudDraftImageFlight>();
/** Hosts that answered `E_HOST_UNSUPPORTED`: never re-probed per image. */
const payloadUnsupportedHosts = new Set<string>();

/**
 * Per-host generation of the payload-capability verdict, bumped by every
 * re-probe signal.
 *
 * A cloud payload request cannot be cancelled, so one started before a
 * re-bootstrap can reject with `E_HOST_UNSUPPORTED` after the reset has already
 * cleared the old verdict. Re-recording it there would undo the re-probe with
 * the very answer the re-probe existed to discard, and every candidate on that
 * host would be skipped again until the next reconnect. So a refusal is
 * recorded only if the generation it started under still stands - the same
 * fence `uploadOneDraftBlob` applies to its own late results, for the same
 * reason and on the same signal.
 */
const payloadCapabilityEpochs = new Map<string, number>();

function payloadCapabilityEpochOf(hostId: string): number {
  return payloadCapabilityEpochs.get(hostId) ?? 0;
}

export function resetCloudDraftImageRecoveryForTests(): void {
  sourcesByHash.clear();
  inFlightByHash.clear();
  payloadUnsupportedHosts.clear();
  payloadCapabilityEpochs.clear();
  sourceVersion += 1;
}

/**
 * Re-point every remembered address on `hostId` at a new requester.
 *
 * A recorded source captures the requester of the mirror that ingested the
 * draft, and a mirror is acquired and released as tiles mount - so when a host
 * gets a new session, every address still naming the CLOSED requester is dead.
 *
 * The ingest hook cannot repair that on its own: `useCloudDraftsIngest` keeps
 * an already-applied head in its `ingested` set, so a client change does not
 * re-run the ingest for it and the registry keeps the closed requester until a
 * new head arrives or the tree remounts. Both idle prefetch and later lazy
 * reads stay unavailable in between.
 *
 * Fresh records deliberately: the record object is the attempt identity in
 * `readAndStoreFromAnyCloudSource`, so re-pointing makes a walk that already
 * tried the dead requester dispatch against the live one - which is exactly
 * what should happen here, and the same reason a genuinely replaced client is
 * not deduped in `recordCloudDraftImageSources`.
 */
export function rebindCloudDraftImageClientForHost(
  hostId: string,
  client: DraftBlobClient,
): void {
  const stale = (source: CloudDraftImageSource): boolean =>
    source.hostId === hostId && source.client !== client;
  let changed = false;
  for (const [hash, sources] of sourcesByHash) {
    if (!sources.some(stale)) continue;
    changed = true;
    sourcesByHash.set(
      hash,
      sources.map((source) =>
        stale(source)
          ? { identity: source.identity, hostId: source.hostId, client }
          : source,
      ),
    );
  }
  if (changed) publishCloudDraftImageSourcesChanged();
}

/**
 * Re-probe a host that answered `E_HOST_UNSUPPORTED`.
 *
 * Same signal and same reason as `forgetBlobUnsupportedHost`: a new mirror
 * session is a new host connection, so a host that UPGRADED while this renderer
 * stayed up must not be stuck payload-less until the app restarts. Kept as a
 * sibling of that call rather than folded into it - the two memos are about
 * different method families and a host can perfectly well have one and not the
 * other.
 */
export function forgetCloudDraftPayloadUnsupportedHost(hostId: string): void {
  payloadCapabilityEpochs.set(hostId, payloadCapabilityEpochOf(hostId) + 1);
  payloadUnsupportedHosts.delete(hostId);
  for (const sources of sourcesByHash.values()) {
    if (!sources.some((source) => source.hostId === hostId)) continue;
    publishCloudDraftImageSourcesChanged();
    break;
  }
}

export interface CloudDraftImageRecoveryInput {
  /** The draft's cloud identity: drafts scope, draft id, owning user. */
  readonly identity: CloudChatIdentity;
  /** The host the read is piped through. Keys the unsupported memo. */
  readonly hostId: string;
  readonly client: DraftBlobClient;
  readonly hashes: readonly string[];
}

/**
 * Remember where these hashes can be fetched from, without fetching anything.
 *
 * Re-recording moves a hash to the back of the eviction order on purpose: the
 * draft it belongs to was just heard from, which is the best evidence available
 * that it is the one a reader will ask about.
 */
export function recordCloudDraftImageSources(
  input: CloudDraftImageRecoveryInput,
): void {
  // Refuse a source whose draft belongs to an account this window no longer
  // serves. The candidate list is shared per digest and capped, so a stale
  // publication is not inert: several abandoned ingests for one hash can fill
  // it and evict the address of the account actually being served, which then
  // reads `null` without issuing a single request. Filtering at the READ was
  // not enough - by then the usable address is already gone.
  if (input.identity.ownerUserId !== currentDraftBlobOwnerId()) {
    appLogger.warn(
      "[cloud-draft-image] refused a source from another account",
      {
        hostId: input.hostId,
      },
    );
    return;
  }
  const source: CloudDraftImageSource = {
    identity: input.identity,
    hostId: input.hostId,
    client: input.client,
  };
  for (const hash of input.hashes) {
    // Newest FIRST, older addresses kept behind it. Re-recording still moves
    // the hash to the back of the eviction order (delete-then-set on the outer
    // map), which is the freshness signal the doc above describes; what it no
    // longer does is discard the address a previous draft published under.
    const existing = sourcesByHash.get(hash) ?? [];
    // The record OBJECT is the attempt identity in `readAndStoreFromAnyCloudSource`,
    // so minting a fresh one for an UNCHANGED address makes an in-flight walk
    // treat it as untried and repeat the request it is already waiting on -
    // ahead of the older addresses that might actually answer, and against the
    // attempt cap and the caller's 10 s deadline. Two `useCloudDraftsIngest`
    // instances on one host ingest the same head with the coordinator's shared
    // requester, so this is the ordinary case, not a corner.
    //
    // Reused only when the requester is the same OBJECT too: a replaced client
    // is exactly the case a re-dispatch is for.
    const unchanged = existing.find(
      (candidate) =>
        sameCloudDraftImageSource(candidate, source) &&
        candidate.client === source.client,
    );
    const head = unchanged ?? source;
    const kept = existing.filter(
      (candidate) => !sameCloudDraftImageSource(candidate, head),
    );
    sourcesByHash.delete(hash);
    sourcesByHash.set(
      hash,
      [head, ...kept].slice(0, CLOUD_DRAFT_IMAGE_SOURCES_PER_HASH),
    );
  }
  evictUnrootedOverflow();
  publishCloudDraftImageSourcesChanged();
}

/**
 * Whether `hostId` is currently a recorded source for EVERY one of `hashes`
 * under this identity. The registry is the truth about what it holds: a
 * candidate it evicted (more than `CLOUD_DRAFT_IMAGE_SOURCES_PER_HASH` hosts
 * for one hash) is no longer a source, whatever a caller remembered about
 * having recorded it, so a caller deciding whether to record again asks here
 * rather than keeping its own list. An empty `hashes` is recorded.
 */
export function cloudDraftImageSourcesRecorded(
  identity: CloudChatIdentity,
  hostId: string,
  hashes: readonly string[],
): boolean {
  const wanted: CloudDraftImageSourceAddress = { identity, hostId };
  return hashes.every((hash) =>
    (sourcesByHash.get(hash) ?? []).some((candidate) =>
      sameCloudDraftImageSource(candidate, wanted),
    ),
  );
}

/**
 * Two addresses are the same when they name the same draft through the same
 * host. The `client` is deliberately not compared: a re-ingest of the same
 * draft on a remounted mirror carries a fresh requester for the same address,
 * and keeping both would spend a candidate slot on a duplicate.
 */
function cloudDraftImageSourcesFor(
  hash: string,
): ReadonlyArray<CloudDraftImageSource> {
  return sourcesByHash.get(hash) ?? [];
}

/** A source without its requester: the draft and the host it is read through. */
type CloudDraftImageSourceAddress = Pick<
  CloudDraftImageSource,
  "identity" | "hostId"
>;

function sameCloudDraftImageSource(
  left: CloudDraftImageSourceAddress,
  right: CloudDraftImageSourceAddress,
): boolean {
  return (
    left.hostId === right.hostId &&
    left.identity.taskId === right.identity.taskId &&
    left.identity.chatId === right.identity.chatId &&
    left.identity.ownerUserId === right.identity.ownerUserId
  );
}

/**
 * Trim back to the cap, oldest first, but never evict a hash a live draft row
 * still names.
 *
 * This map is not an expendable byte cache - it holds no bytes. It is the ONLY
 * mapping from a bare hash to a cloud address, so evicting an entry whose row
 * is still on screen does not cost a cache miss, it makes that image
 * permanently unrecoverable: the lazy leg answers `null` without contacting the
 * cloud, and the unchanged head is already in `useCloudDraftsIngest`'s ingested
 * set, so no directory refresh restores it. That is a transient first-pass miss
 * turned permanent by unrelated drafts being ingested afterwards.
 *
 * `landingLiveImageRootHashes` is the same set `landing-image-gc` reclaims
 * against, so "still needed" means here exactly what it means to the GC. Read
 * once: it walks every registered root source, and nothing can change it inside
 * this synchronous loop.
 *
 * When every entry is rooted the map is left ABOVE the cap, deliberately. It is
 * then bounded by the draft images that actually exist, which is the honest
 * bound - a constant that evicts live addresses is not a bound, it is a bug.
 */
function evictUnrootedOverflow(): void {
  if (sourcesByHash.size <= CLOUD_DRAFT_IMAGE_SOURCE_LIMIT) return;
  let rooted: Set<string>;
  try {
    rooted = landingLiveImageRootHashes();
  } catch (error) {
    // Roots that cannot be read evict nothing: an evicted address is not had
    // back. The next ingest over the cap tries again.
    if (error instanceof LandingImageRootsUnreadableError) return;
    throw error;
  }
  for (const hash of [...sourcesByHash.keys()]) {
    if (sourcesByHash.size <= CLOUD_DRAFT_IMAGE_SOURCE_LIMIT) return;
    if (rooted.has(hash)) continue;
    sourcesByHash.delete(hash);
  }
}

/**
 * Leg 3 of `resolveDraftImageBytes`, for a hash a cloud draft named.
 *
 * `null` for a hash no ingest has described - which is every hash that reached
 * this window some other way, and the reason this is a lookup rather than a
 * probe: there is no "is this digest anywhere" question to ask the cloud, only
 * "serve this chat's blob".
 */
export function readCloudDraftImageBytes(
  hash: string,
  signal: AbortSignal | undefined,
): Promise<ImageBytes | null> {
  if (signal?.aborted || cloudDraftImageSourcesFor(hash).length === 0)
    return Promise.resolve(null);
  return awaitTransferBounded(hash, signal);
}

/**
 * Fetch hashes explicitly requested by a visible draft or the legacy stash
 * conversion. Cloud ingest itself only registers sources.
 *
 * Stash conversion calls this before apply and receives ephemeral verified
 * bytes when the row has not yet rooted its hashes. The idle visible-draft
 * path calls the sibling below after apply, when residency may be admitted.
 *
 * Never rejects. A draft whose blobs are all missing from the cloud - publication
 * is advisory, and it skips an image whose bytes its own host no longer held -
 * simply stays hash-only, which is what the host's refusal at send is for.
 */
export async function recoverCloudDraftImages(
  input: CloudDraftImageRecoveryInput,
): Promise<ReadonlyMap<string, ImageBytes>> {
  if (input.hashes.length === 0) return new Map();
  recordCloudDraftImageSources(input);
  return fetchRecordedCloudDraftImages(input.hashes, null, null);
}

/** The idle visible-draft path joins lazy readers through the same flight. */
export async function prefetchRecordedCloudDraftImages(
  images: ReadonlyArray<{ readonly hash: string; readonly bytes: number }>,
  signal: AbortSignal,
): Promise<void> {
  let liveRoots: Set<string>;
  try {
    liveRoots = landingLiveImageRootHashes();
  } catch (error) {
    // Nothing is warmed while the roots cannot be read; a reader still fetches
    // what it shows.
    if (error instanceof LandingImageRootsUnreadableError) return;
    throw error;
  }
  const estimates = new Map(
    images
      .filter(({ hash }) => sourcesByHash.has(hash) && liveRoots.has(hash))
      .map(({ hash, bytes }) => [hash, bytes] as const),
  );
  await fetchRecordedCloudDraftImages([...estimates.keys()], estimates, signal);
}

async function fetchRecordedCloudDraftImages(
  hashes: ReadonlyArray<string>,
  estimates: ReadonlyMap<string, number> | null,
  signal: AbortSignal | null,
): Promise<ReadonlyMap<string, ImageBytes>> {
  const pending = [...new Set(hashes)];
  const resolved = new Map<string, ImageBytes>();
  const width = Math.min(
    CLOUD_DRAFT_IMAGE_RECOVERY_CONCURRENCY,
    pending.length,
  );
  const workers: Promise<void>[] = [];
  for (let worker = 0; worker < width; worker += 1) {
    workers.push(drainCloudDraftImages(pending, resolved, estimates, signal));
  }
  await Promise.all(workers);
  return resolved;
}

async function drainCloudDraftImages(
  pending: string[],
  resolved: Map<string, ImageBytes>,
  estimates: ReadonlyMap<string, number> | null,
  signal: AbortSignal | null,
): Promise<void> {
  for (;;) {
    const hash = pending.shift();
    if (hash === undefined) return;
    // The partition first, exactly as the resolver's own leg order says. The
    // mirror leg may already have landed these bytes, and an ingest that ran
    // moments ago on another surface certainly may have.
    const local = await readLocalImageBytes(hash);
    if (local !== null) {
      if (estimates === null) resolved.set(hash, local);
      continue;
    }
    // The TRANSFER, not a caller's bounded wait on it: a worker that stopped
    // waiting early would take the next slot while its own download was still
    // running, so the pool would bound starts rather than concurrent work.
    // This pass is background warming with nobody blocked on it, so the worker
    // and its slot stay with the transfer until it ends or reaches its cap.
    // Idle warming may not spend relay bytes for a root the resident budget
    // already refuses. A render/submit reader can still fetch verified bytes
    // ephemerally on demand. The stash conversion deliberately has no early
    // admission: it needs bytes before its row exists and its importer owns
    // the eventual batch reservation.
    const estimate = estimates?.get(hash);
    let reservation: LandingImageBudgetReservation | null = null;
    if (estimate !== undefined) {
      try {
        reservation = tryReserveLandingImageResidency([
          { hash, bytes: estimate },
        ]);
      } catch (error) {
        // As a refusal: no warming while the roots cannot be read.
        if (!(error instanceof LandingImageRootsUnreadableError)) throw error;
      }
      if (reservation === null) continue;
    }
    // This is a preflight only. Holding an estimated slot while the exact
    // writer reserves the same hash would dedupe its larger actual byte count
    // against the estimate. The writer rechecks with exact bytes after fetch.
    reservation?.release();
    if (signal?.aborted) return;
    const bytes = await transferFor(hash, null).work;
    if (bytes !== null && estimates === null) resolved.set(hash, bytes);
  }
}

async function readLocalImageBytes(hash: string): Promise<ImageBytes | null> {
  try {
    return (await getImageBytes(hash)) ?? null;
  } catch (error: unknown) {
    // A broken IndexedDB reads as "not here", which is the case this whole
    // module exists for - never as a reason to skip the fetch.
    appLogger.warn("[cloud-draft-image] local image read failed", {
      error: loggableDesktopStateIpcError(error),
    });
    return null;
  }
}

/**
 * The TRANSFER for one hash: request, verify, store - alive until it settles,
 * whatever any particular caller does about waiting for it.
 *
 * ## Why this is separate from a caller's wait
 *
 * An RPC cannot be cancelled, so a deadline that ends the FLIGHT does not end
 * the transfer - it only forgets it. Bounding the flight meant the bytes were
 * still coming, nobody was listening, the next ask started a second transfer of
 * the same blob, and a background worker took another slot while the first was
 * still on the wire. On a slow connection an eight-image draft ran every read
 * at once and stored none of them.
 *
 * So the flight lives until the work settles. A caller that has waited long
 * enough stops waiting ({@link awaitTransferBounded}); the transfer carries on
 * and verifies. If residency is admitted, it writes into the partition for a
 * later local hit; otherwise the verified bytes reach only a waiting caller.
 *
 * Single-flight and the background pass's concurrency bound both apply HERE, to real
 * transfers, which is the only place a bound on concurrent work can mean
 * anything.
 *
 * Keyed by hash and OWNER, not by source. Two drafts can name one digest and
 * the bytes are the same by construction, so joining is correct within one
 * account - and the transfer walks EVERY address recorded for the digest, so a
 * joiner no longer inherits one draft's bad luck: a chat whose blob was never
 * published or has been swept is a miss on that candidate, not on the hash.
 *
 * Across accounts it is not correct, and the write fence does not cover it.
 * That fence makes the OLD account's result inert; it does nothing about the
 * new account JOINING it. A stalled flight from account A lives up to the 60 s
 * transfer cap while B's caller waits 10 s, so B reports the image missing and
 * blocks a submit with its own perfectly good source never dispatched. So a
 * flight belongs to the account that started it, and a different owner starts
 * its own.
 */
function transferFor(
  hash: string,
  waiter: (() => boolean) | null,
): CloudDraftImageFlight {
  const owner = currentDraftBlobOwnerId();
  const scope = cloudDraftReadScopeSignal();
  const existing = inFlightByHash.get(hash);
  if (
    existing !== undefined &&
    existing.owner === owner &&
    existing.scope === scope
  ) {
    if (waiter !== null) existing.waiters.add(waiter);
    return existing;
  }
  const waiters = new Set<() => boolean>();
  if (waiter !== null) waiters.add(waiter);
  const isServing = (): boolean =>
    !scope.aborted && stillServingIdentity(owner);
  // The transfer's OWN cap, and the reason it is not the caller's: a caller
  // gives up to keep a submit moving, while this exists only so a wedged socket
  // or a blocked IndexedDB cannot park a stash/idle worker for the life of the
  // renderer. Far longer than the
  // caller's wait, so it never fires on the merely-slow path the caller's
  // deadline is for.
  // A box, so the write in the transfer's own finally is visible to the
  // read that may still be waiting for a slot. A boolean closed over here
  // is narrowed to the value it has at this line.
  const live = { value: true };
  const turnInput = {
    chatId: null,
    identityKey: "",
    headSha256: null,
    isFocused: () => {
      for (const isWaiting of waiters) {
        if (isWaiting()) return true;
      }
      return false;
    },
    isCurrent: () => live.value && isServing(),
  };
  // Claimed before the async function awaits, so a free slot starts the
  // byte read on this turn. A resolved gate would start it one turn later.
  let turn = claimCloudDraftTurn(turnInput);
  const transfer = waitBounded(
    (async (): Promise<ImageBytes | null> => {
      turn ??= await waitCloudDraftTurn(turnInput);
      if (turn.status === "cancelled") return null;
      if (!turnInput.isCurrent()) {
        turn.release();
        return null;
      }
      return readAndStoreFromAnyCloudSource(hash, owner, isServing);
    })(),
    CLOUD_DRAFT_IMAGE_TRANSFER_TIMEOUT_MS,
    undefined,
  )
    .then((settled) => {
      if (settled !== READ_TIMED_OUT) return settled;
      appLogger.warn("[cloud-draft-image] transfer abandoned at its own cap", {
        hash,
      });
      return null;
    })
    .finally(() => {
      live.value = false;
      // The slot ends with the transfer, including at its cap: a read that
      // never answers must not hold a slot the next read is waiting for. A
      // turn granted after this point is refused by `isCurrent`.
      if (turn?.status === "go") turn.release();
      // A flight from a new scope can already own this hash.
      if (inFlightByHash.get(hash)?.work !== transfer) return;
      inFlightByHash.delete(hash);
    });
  const flight = { owner, scope, waiters, work: transfer };
  inFlightByHash.set(hash, flight);
  return flight;
}

/**
 * One caller's bounded view of {@link transferFor}.
 *
 * Timing out answers `null` and leaves the node hash-only, exactly like a miss -
 * and leaves the transfer running, so the bytes may well be local by the time
 * anything asks again. This is what a held-open submit waits on, which is why
 * the bound covers the WHOLE operation: the digest check and the IndexedDB
 * write-back are inside it, not after it. Bounding only the request left a
 * successful reply followed by a stalled write holding a send open forever.
 */
async function awaitTransferBounded(
  hash: string,
  signal: AbortSignal | undefined,
): Promise<ImageBytes | null> {
  const scope = cloudDraftReadScopeSignal();
  const lifetime =
    signal === undefined ? scope : AbortSignal.any([scope, signal]);
  const isWaiting = (): boolean => !lifetime.aborted;
  const flight = transferFor(hash, isWaiting);
  try {
    const settled = await waitBounded(
      flight.work,
      CLOUD_DRAFT_IMAGE_READ_TIMEOUT_MS,
      lifetime,
    );
    if (lifetime.aborted) return null;
    if (settled !== READ_TIMED_OUT) return settled;
    appLogger.warn("[cloud-draft-image] blob read exceeded the caller's wait", {
      hash,
    });
    return null;
  } finally {
    flight.waiters.delete(isWaiting);
  }
}

/**
 * Try each recorded address for `hash`, newest first, until one answers.
 *
 * The registry is re-read on every pass, not walked once. A transfer is
 * single-flight per hash, so a LATER draft that records a usable address while
 * a slow request to an earlier one is in flight does not get its own transfer -
 * it joins this one. Iterating a snapshot meant the joiner inherited a `null`
 * for an address that was never tried, and a mounted image whose bounded retry
 * ladder expired against that same flight stayed unavailable until a remount.
 *
 * Bounded by `tried` plus a hard attempt cap: the per-hash list is capped, so
 * the only way to keep this going is a producer recording new addresses faster
 * than they are consumed, and one RPC per new address is the right answer to
 * that right up until it is not.
 *
 * Every candidate returning `null` is an ordinary outcome - the node stays
 * hash-only and the host's guard at send is the authority.
 */
const MAX_CLOUD_SOURCE_ATTEMPTS = CLOUD_DRAFT_IMAGE_SOURCES_PER_HASH * 2;

/**
 * Is this window still serving the account a read was dispatched for?
 *
 * BOTH halves, and the second is not redundant: a signed-out window has no
 * `contextMetadata`, so its owner id is `null` - and if the read started before
 * any identity was established, `owner` is `null` too and the comparison alone
 * sees nothing. Sign-out is the case this fence is most for, so it is asked
 * directly rather than inferred from the id.
 */
function stillServingIdentity(owner: string | null): boolean {
  return (
    currentDraftBlobOwnerId() === owner &&
    authorizesCloudCapability(useAuthStore.getState().status)
  );
}

/**
 * Undo a write that landed under a different account than the one that asked.
 *
 * The session entry goes first and SYNCHRONOUSLY: it is itself a GC root, so
 * while it stands the bytes stay reachable no matter what follows.
 *
 * The durable reclaim is then handed to the root-aware reconcile rather than
 * done here with a bare delete. A delete of our own would read the roots and
 * then await an IndexedDB transaction, and an account that legitimately acquired
 * the same digest inside that window lost bytes it now names - content
 * addressing is exactly why a root check belongs here at all, and a check that
 * stale is not a check. `scheduleLandingImageReconcile` re-reads the live roots
 * when it actually runs, and its `reclaimImageBytes` re-probes them again on the
 * far side of the delete, so a root acquired in the meantime protects the digest
 * and a genuine orphan is still reclaimed. *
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
function retireCrossedWrite(hash: string): void {
  appLogger.warn("[cloud-draft-image] identity changed during the write", {
    hash,
  });
  releaseSession(hash);
  scheduleLandingImageReconcile();
}

async function readAndStoreFromAnyCloudSource(
  hash: string,
  walkOwner: string | null,
  isServing: () => boolean,
): Promise<ImageBytes | null> {
  // Tried by OBJECT identity, not by address. `recordCloudDraftImageSources`
  // mints a fresh record every time and `sameCloudDraftImageSource` - which
  // deliberately ignores `client` - has the new one REPLACE the old for the
  // same draft. So a re-ingest that installs a fresh requester for an address
  // already tried produces a different object, and this loop dispatches it; an
  // address key would have skipped it as "already tried" while the requester
  // that failed was the only one ever asked. The replacement is usually the
  // point: the old requester's host connection is what went away.
  // Every candidate shares the flight's account fence and the walk's clear
  // lifetime, including addresses registered while the walk is in progress.
  const restore = startImageRestore();
  // It stores only hashes already rooted (`verifyAndMaybeStoreCloudImage`),
  // so it holds them only until the walk returns.
  try {
    const tried = new Set<CloudDraftImageSource>();
    while (tried.size < MAX_CLOUD_SOURCE_ATTEMPTS) {
      // Before SELECTING the next candidate, not only before writing: a walk
      // that has outlived its account should stop asking, not ask and discard.
      if (!isServing()) return null;
      const next = cloudDraftImageSourcesFor(hash).find(
        (source) => !tried.has(source),
      );
      if (next === undefined) return null;
      // A retained record can name an account this window no longer serves -
      // normal teardown does not clear the registry - so the SOURCE's own owner
      // has to match too, not just the window's.
      if (next.identity.ownerUserId !== walkOwner) {
        tried.add(next);
        continue;
      }
      tried.add(next);
      const bytes = await readAndStoreCloudDraftImage(
        hash,
        next,
        isServing,
        restore,
      );
      if (bytes !== null) return bytes;
    }
    appLogger.warn("[cloud-draft-image] gave up after every candidate", {
      hash,
    });
    return null;
  } finally {
    restore.end();
  }
}

function decodeBoundedCloudImage(
  byteLength: number,
  bytesBase64: string,
): ImageBytes | null {
  if (byteLength > MAX_RENDERED_PAYLOAD_BYTES) return null;
  if (bytesBase64.length > MAX_ENCODED_PAYLOAD_CHARS) return null;
  const bytes = base64ToBytes(bytesBase64);
  return bytes !== null && bytes.byteLength === byteLength ? bytes : null;
}

async function verifyAndMaybeStoreCloudImage(
  restore: LandingImageRestore,
  hash: string,
  bytes: ImageBytes,
): Promise<"stored" | "ephemeral" | "invalid"> {
  // Stash conversion has no root yet. A full partition also cannot gain a
  // session/IDB entry. Both get verified bytes for the waiting caller only.
  // Verify before reserving so a concurrent corrupt reply cannot claim this
  // hash's residency at a smaller size than the valid bytes would need.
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

async function readPublishedImage(
  source: CloudDraftImageSource,
  hash: string,
): Promise<ImageBytes | null> {
  if (source.hostId === POOL_HOST_ID) {
    const response = await source.client.requestWithOptions(
      "drafts.readBlob",
      { sha256: hash },
      {
        idempotencyKey: null,
        responseTimeoutMs: null,
        requiredHostMethodVersion: {
          method: "drafts.readBlob",
          version: { major: 1, minor: 1 },
        },
        signal: cloudDraftReadScopeSignal(),
      },
    );
    if (
      !response.ok ||
      response.bytesBase64.length > DRAFT_BLOB_MAX_BASE64_LENGTH
    )
      return null;
    const bytes = base64ToBytes(response.bytesBase64);
    return bytes !== null && bytes.byteLength <= DRAFT_BLOB_MAX_BYTES
      ? bytes
      : null;
  }
  const { outcome } = await source.client.request("epic.readCloudChatPayload", {
    ...source.identity,
    ref: { kind: "image-attachment", sha256: hash },
  });
  return outcome.status === "ok"
    ? decodeBoundedCloudImage(outcome.byteLength, outcome.bytesBase64)
    : null;
}

async function readAndStoreCloudDraftImage(
  hash: string,
  source: CloudDraftImageSource,
  isServing: () => boolean,
  restore: LandingImageRestore,
): Promise<ImageBytes | null> {
  if (payloadUnsupportedHosts.has(source.hostId)) return null;
  // Captured at the start, like the blob transport's: what matters is whether
  // the verdict this request is about to produce describes the connection that
  // is still live by the time it answers.
  const capabilityEpoch = payloadCapabilityEpochOf(source.hostId);
  // Re-read at DISPATCH, not once at construction: the idle pass and the held
  // submit both run long after the ingest decided this device could read the
  // cloud, and a session demoted in between must not spend the retained host
  // credential. Same rule `createHostCloudChatReadPort` applies per call.
  if (!isServing()) return null;
  try {
    const bytes = await readPublishedImage(source, hash);
    if (bytes === null) return null;
    // Re-checked immediately before the write, against the identity captured
    // at dispatch. Both halves matter: a signed-out window must not write at
    // all, and a window that has moved to another account must not write THIS
    // account's bytes.
    if (!isServing()) {
      appLogger.warn(
        "[cloud-draft-image] payload arrived after an identity change",
        {
          hash,
        },
      );
      return null;
    }
    const disposition = await verifyAndMaybeStoreCloudImage(
      restore,
      hash,
      bytes,
    );
    if (disposition === "invalid") return null;
    // And AGAIN, after the write. The check above is not the commit point:
    // `LandingImageRestore.putAtHash` awaits a SHA-256 digest and then IndexedDB, and it
    // seeds the window-global session cache on the way - so a switch landing
    // inside those awaits puts account A's bytes in account B's partition and
    // roots them there through the session entry. A check before the last await
    // you can see is one layer too shallow; this is the layer.
    //
    // Retired rather than merely disowned, and only when nothing live names the
    // digest: content addressing means the new account may legitimately hold
    // the same image, and deleting it then would take away bytes that are
    // properly theirs.
    if (!isServing()) {
      if (disposition === "stored") retireCrossedWrite(hash);
      return null;
    }
    // This write can outlive the row it was fetched FOR. The payload request
    // and the IndexedDB write are both non-cancellable, so a draft deleted or
    // replaced while they were in flight has already had its reconciliation
    // run - and this write then seeds bytes AND a session entry (itself a GC
    // root) after the last sweep looked, with nothing scheduled to look again.
    // Repeated late transfers accumulate that way, outside the live-root
    // budget rather than against it.
    //
    // The sweep is root-aware and re-reads the live roots when it runs, so a
    // write whose row IS still live costs nothing here: it finds the hash
    // rooted and leaves it. Same call the paste and migration paths make
    // after their own writes.
    if (disposition === "stored") scheduleLandingImageReconcile();
    return bytes;
  } catch (error: unknown) {
    if (error instanceof HostRpcError && isUnservedMethodCode(error.code)) {
      // The cloud-chat surface is an optional capability. A host that predates
      // it answers this for every image, so remember it once rather than
      // spending a refused request per hash for the life of the session - but
      // only for the connection that produced the refusal. See
      // `payloadCapabilityEpochs`.
      if (!isServing()) return null;
      if (payloadCapabilityEpochOf(source.hostId) === capabilityEpoch) {
        payloadUnsupportedHosts.add(source.hostId);
      } else {
        appLogger.warn("[cloud-draft-image] payload refused after re-probe", {
          hash,
        });
      }
      return null;
    }
    appLogger.warn("[cloud-draft-image] blob read failed", {
      hash,
      error: describeLogError(error),
    });
    return null;
  }
}

/**
 * `work`, null on abort, or {@link READ_TIMED_OUT} after `timeoutMs`.
 *
 * Stops the WAIT and never the work - `work` runs to completion either way,
 * which is the whole basis of the two lifetimes above. A sentinel rather than
 * `null` so a `work` that legitimately answers `null` cannot be confused with
 * one that never answered. A rejection still propagates, and one arriving after
 * the race has settled is handled by `Promise.race`'s own listener, so a slow
 * failure is never an unhandled rejection.
 */
function waitBounded(
  work: Promise<ImageBytes | null>,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<ImageBytes | null | typeof READ_TIMED_OUT> {
  const { promise, resolve } = Promise.withResolvers<
    null | typeof READ_TIMED_OUT
  >();
  const timer = window.setTimeout(() => resolve(READ_TIMED_OUT), timeoutMs);
  const onAbort = (): void => resolve(null);
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  return Promise.race([work, promise]).finally(() => {
    window.clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  });
}
