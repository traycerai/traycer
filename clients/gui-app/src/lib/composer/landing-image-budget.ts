/**
 * Canonical owner of landing-composer image capacity: the byte budget, live-root
 * / measured-referenced-byte accounting, and the in-flight reservation ledger.
 * Both normal landing paste (`use-landing-composer-paste.ts`,
 * `landing-composer.tsx`) and image import (`landing-image-import.ts`)
 * admit work through the single `reserveLandingImageBudget` below - there is no
 * second budget authority.
 *
 * `landing-image-gc.ts` imports `landingLiveImageRootHashes` from here for its
 * own orphan-reconcile sweep; this module never touches storage or deletion
 * itself, only admission math.
 *
 * A candidate's `hash` is `null` when the caller hasn't computed one yet (paste
 * hashes bytes only as part of writing them via `putImage`). An unhashed
 * candidate can never be recognized as already-live or as overlapping another
 * reservation - it always gets its own ledger slot - so it costs exactly its
 * own bytes, same as before this consolidation. A hashed candidate (stash
 * import, which resolves bytes - and therefore hashes - before writing) is
 * deduped against current live roots and against every other outstanding
 * reservation for that same hash.
 *
 * This module deliberately has NO static import of `landing-draft-store.ts`.
 * That store imports `landing-image-gc.ts`, which imports this module for
 * `landingLiveImageRootHashes` - a static import back to the store here would
 * close a cycle (store → gc → budget → store) and risk a temporal-dead-zone
 * read of the store binding during startup reconcile. Instead
 * `landing-draft-store.ts` calls `registerLandingDraftRootSource` once, right
 * after its own store is constructed (mirroring how that same file wires
 * `draftRuntimeRegistry.configure` for the same reason). Before that
 * registration happens - e.g. a test that imports only this module - every
 * draft-derived read below is empty/zero: safe and deterministic, never a
 * crash or a read against a partially-initialized store.
 */
import { z } from "zod";
import { sha256HexSchema } from "@traycer/protocol/persistence/chat-sync/version";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { isJsonContent } from "@/lib/editor/prosemirror-json";

import {
  collectAnnotationImageHashes,
  parseBrowserAnnotationRecord,
} from "@/lib/browser-view/annotation/browser-annotation-record";
import { draftComposerHeadSchemaV11 } from "@traycer/protocol/persistence/draft/schemas";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";
import { readDurablePendingSends } from "@/lib/sandboxes/pending-stage-storage";
import {
  collectImageAtoms,
  hashOnlyImageHashes,
} from "@/lib/composer/image-atoms";
import { PREPARED_IMAGE_MAX_BYTES } from "@/lib/composer/composer-image-preparation-session";
import {
  hasLandingImageBytes,
  landingImageSizesHydrated,
  measuredLandingImageSize,
} from "@/lib/composer/landing-image-store";
import type { LandingDraftTab } from "@/stores/home/landing-draft-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { reportableErrorToast } from "@/lib/reportable-error-toast";

export interface LandingDraftRootSource {
  /** Every currently persisted landing draft in this window, read live. */
  drafts(): ReadonlyArray<LandingDraftTab>;
}

let draftRootSource: LandingDraftRootSource | null = null;

/**
 * Installs the live draft reader. Called exactly once, by
 * `landing-draft-store.ts` immediately after `useLandingDraftStore` is
 * constructed. See the module doc for why this is a registration rather than
 * a static import.
 */
export function registerLandingDraftRootSource(
  source: LandingDraftRootSource,
): void {
  draftRootSource = source;
}

/**
 * Extra content hashes that must survive landing GC: chat-composer annotation
 * crops (hash + filename on the draft record, not present in landing draft
 * content) and the images referenced by composer / new-chat / stash rows,
 * which live in this same partition.
 */
export interface ExtraImageRootSource {
  /**
   * Every hash the source holds. Throws where it cannot read what it holds,
   * such as storage the browser refuses: an answer missing the unread part
   * would let the sweep delete what that part names.
   */
  hashes(): ReadonlyArray<string>;
}

/**
 * A root source could not read what it holds, so which hashes are rooted is
 * unknown. Thrown by {@link landingLiveImageRootHashes}, and by every
 * admission here before it reserves anything. Unknown is never unrooted:
 * nothing is deleted, evicted or released on it, and an admission it refuses
 * is storage being unavailable, never a full budget.
 */
export class LandingImageRootsUnreadableError extends Error {
  constructor(cause: unknown) {
    super("The image roots could not be read.", { cause });
    this.name = "LandingImageRootsUnreadableError";
  }
}

const extraRootSources: ExtraImageRootSource[] = [];

export function registerExtraImageRootSource(
  source: ExtraImageRootSource,
): void {
  extraRootSources.push(source);
}

/**
 * A source that can also say how big its roots SAY they are.
 *
 * Separate from {@link ExtraImageRootSource} rather than a second member on it,
 * because only a source holding whole documents can answer this - a registrant
 * that knows nothing but a list of digests (an annotation crop's hash, a
 * mirror's blob list) has nothing to declare and should not be made to say so.
 *
 * ## Why this channel has to exist at all
 *
 * `rootByteCost`'s second answer is "what the CONTENT declares", and without
 * this the only content the budget can see is the landing drafts'. Every OTHER
 * holder - an open inline edit, a queue edit, a composer mid-submit - is a
 * hash-only registrant, so its roots fall through to the per-image CEILING even
 * when their nodes carry an exact `size`. That over-charges a holder's image by
 * the difference (an inline edit of a 3 MiB attachment is billed
 * {@link LANDING_IMAGE_MAX_BYTES_PER_IMAGE}), and it does it per holder, so a
 * few open edits refuse pastes that would comfortably fit.
 *
 * The failure direction is safe, which is why it survived a merge unnoticed:
 * over-charging never admits past the budget, it only refuses work. It is still
 * wrong, and it is invisible from the outside - the user sees a full store they
 * do not have.
 */
export interface ExtraImageSizeSource {
  /** Declared byte size per hash, for every root this source is holding. */
  declaredSizes(): ReadonlyMap<string, number>;
}

const extraSizeSources: ExtraImageSizeSource[] = [];

export function registerExtraImageSizeSource(
  source: ExtraImageSizeSource,
): void {
  extraSizeSources.push(source);
}

function currentDrafts(): ReadonlyArray<LandingDraftTab> {
  return draftRootSource?.drafts() ?? [];
}

/**
 * Per-partition byte budget for stored landing images. Flagged TUNABLE - shipped
 * at 64 MB, ≈ 12× {@link LANDING_IMAGE_MAX_BYTES_PER_IMAGE}. Per-runtime
 * partitioning already isolates this to the current window, so the budget is
 * scoped to this window's drafts; there is no cross-window accounting.
 */
export const LANDING_IMAGE_BUDGET_BYTES = 64 * 1024 * 1024;

/**
 * What the LEGACY prompt stash allowed a single blob to be, and therefore the
 * most `landing-image-import.ts` can still put in this partition.
 *
 * The stash plane itself is gone - #1979 replaced it with the composer Drafts
 * control and deleted the repository, codec, store and preparation policy. What
 * survives is its DATA: that change migrates existing stash entries into closed
 * start-page drafts, and the importer writes those blobs through `putImage`
 * verbatim, with no ceiling of its own. The stash kept an animated GIF/WebP at
 * full size up to this number because an animation cannot be re-encoded
 * frame-faithfully, so a migrated one can still be this large.
 *
 * It is written here, beside the budget that reasons about it, rather than left
 * in the preparer: it is no longer a preparation POLICY, it is a fact about
 * bytes already on disk. When the migration is retired and no partition can
 * still be holding one, this retires with it and the ceiling becomes the paste
 * ceiling alone.
 */
export const LEGACY_STASH_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

/**
 * The most a single resident root can possibly be costing, and therefore what
 * an UNMEASURED one is charged (see `rootByteCost`).
 *
 * DERIVED FROM THE WRITE SITES, not from one of them, because it is the only
 * honest way to state a bound: this is a fact about every path that can put
 * bytes in the partition, and there are two different ceilings among them.
 *
 *  - The paste/ingest/annotation paths all prepare under
 *    `PREPARED_IMAGE_POLICY` and land at most {@link PREPARED_IMAGE_MAX_BYTES}.
 *  - `importImagesIntoLanding` (`landing-image-import.ts`) writes bytes
 *    straight through with NO ceiling of its own. Its one per-image check is
 *    an inline comparison of the node's declared MIME and size against the
 *    blob - `atom.mimeType !== blob.mimeType || (atom.size !== null && ...)` -
 *    which rejects corruption and is not a size limit.
 *
 *    It has TWO production callers and neither adds one, so this bullet's
 *    bound comes from the POPULATION each can present, not from a check:
 *      - `stash-migration.ts` replays legacy stash blobs, bounded by the
 *        stash's own policy, whose `animationCeiling` is
 *        {@link LEGACY_STASH_IMAGE_MAX_BYTES}: an animated GIF or WebP cannot
 *        be re-encoded frame-faithfully, so it was kept VERBATIM up to that
 *        ceiling rather than compressed to the static one.
 *      - `unrecorded-prompt-handoff.ts` replays inline `b64content` nodes
 *        through `materializeInlineImages`, which filters by MIME
 *        (`isHostStorableImageMimeType`) and takes `size` FROM the bytes - no
 *        size gate at all. Those bytes are ones some earlier build already
 *        admitted under whatever paste ceiling was in force then, so they are
 *        bounded by history rather than by anything in this tree.
 *
 *    Both populations only shrink and neither is known to exceed
 *    {@link LEGACY_STASH_IMAGE_MAX_BYTES} - but that is an argument about what
 *    past builds could have written, not an invariant this file enforces. A
 *    NEW writer through this path would need a ceiling of its own.
 *  - `landing-image-move.ts` re-writes bytes an earlier site already admitted
 *    and adds no ceiling, so it cannot raise this.
 *
 * So the bound is the larger of the two, and taking the paste ceiling alone
 * would under-charge a migrated animation by 1.25 MiB per unmeasured root -
 * which on a cold start, where every root is unmeasured, is the budget admitting
 * more than {@link LANDING_IMAGE_BUDGET_BYTES} of real bytes. Written as a
 * `max` so a change to either bound moves this with it instead of silently
 * making it wrong.
 */
export const LANDING_IMAGE_MAX_BYTES_PER_IMAGE = Math.max(
  PREPARED_IMAGE_MAX_BYTES,
  LEGACY_STASH_IMAGE_MAX_BYTES,
);

export interface LandingImageBudgetCandidate {
  /**
   * Canonical content hash, or `null` when unknown at reservation time. See
   * the module doc for what `null` means for admission.
   */
  readonly hash: string | null;
  readonly bytes: number;
}

/** Opaque handle on an admitted reservation. `release` is idempotent. */
export interface LandingImageBudgetReservation {
  /**
   * Releases this call's share of every candidate it was charged for. A
   * second call is a no-op - it can never decrement another reservation's
   * share, including one for the same hash held by an overlapping caller.
   */
  release(): void;
  /**
   * Name the hash the candidate at `candidateIndex` turned out to be, once its
   * bytes are stored. Ownership of that slot's charge moves to the hash, so the
   * root sum - not this reservation - is what charges the part it covers.
   *
   * Without it a batch that stores its items one at a time charges the landed
   * ones twice, as a root AND as an outstanding slot, for as long as its
   * slowest sibling takes. Releasing the whole batch early is not the
   * alternative: the siblings still need their capacity.
   *
   * The INDEX is required rather than inferred, and that is not ceremony: the
   * writes of one batch run concurrently, so "the first unnamed slot" is
   * whichever item happens to be slowest, not the one that just landed.
   * Settling a 5 MiB slot with a 1 MiB duplicate's hash made 4 MiB of
   * outstanding work disappear.
   *
   * A no-op for an index that was never charged (an already-rooted candidate),
   * or after release.
   */
  settleStored(candidateIndex: number, hash: string): void;
}

function imageHashesOf(content: JsonContent): Set<string> {
  const hashes = new Set<string>();
  for (const atom of collectImageAtoms(content)) {
    if (atom.hash !== null) hashes.add(atom.hash);
  }
  return hashes;
}

/**
 * Every hash that must NOT be collected: union of all persisted drafts'
 * content and every keyed live runtime. Exposed (read-only) for
 * `landing-image-gc.ts`'s orphan-reconcile sweep and used internally here to
 * skip charging a reservation candidate that is already live.
 *
 * Whole or not at all: where a registered source cannot read what it holds,
 * this throws {@link LandingImageRootsUnreadableError} rather than answer
 * without it.
 */
export function landingLiveImageRootHashes(): Set<string> {
  const roots = new Set<string>();
  for (const draft of currentDrafts()) {
    for (const hash of imageHashesOf(draft.content)) roots.add(hash);
    for (const hash of collectAnnotationImageHashes(
      draft.wholeDraftAnnotations ?? draft.localAnnotations ?? [],
    ))
      roots.add(hash);
  }
  for (const hash of draftRuntimeRegistry.liveImageRoots()) roots.add(hash);
  for (const source of extraRootSources) {
    let hashes: ReadonlyArray<string>;
    try {
      hashes = source.hashes();
    } catch (cause) {
      throw new LandingImageRootsUnreadableError(cause);
    }
    for (const hash of hashes) roots.add(hash);
  }
  return roots;
}

function storedRootRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Unreadable draft image roots");
  return Object.fromEntries(Object.entries(value));
}

function addStoredCardRoots(roots: Set<string>, value: unknown): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) throw new Error("Unreadable stored annotations");
  for (const entry of value) {
    const card = parseBrowserAnnotationRecord(entry);
    if (card === null) throw new Error("Unreadable stored annotation");
    if (card.imageHash !== null) roots.add(card.imageHash);
  }
}

const stagedImageHashesSchema = z.array(sha256HexSchema).optional();

function addStoredSendRoots(roots: Set<string>, value: unknown): void {
  const send = storedRootRecord(value);
  if (send.delivery !== null && send.delivery !== undefined) return;
  addStoredCardRoots(roots, storedRootRecord(send.request).browserAnnotations);
  if (send.returnRequested === undefined) return;

  const intent = storedRootRecord(send.returnRequested);
  if (intent.save !== undefined) {
    const save = storedRootRecord(intent.save);
    const head = draftComposerHeadSchemaV11.parse(save.head);
    for (const hash of head.portable.blobHashes) roots.add(hash);
    return;
  }
  for (const hash of stagedImageHashesSchema
    .optional()
    .parse(intent.stagedImageHashes) ?? [])
    roots.add(hash);
  if (send.content === undefined) return;
  if (!isJsonContent(send.content, 0))
    throw new Error("Unreadable pending Send content");
  for (const hash of hashOnlyImageHashes(send.content)) roots.add(hash);
}

function addStoredPoolComposerRoots(
  roots: Set<string>,
  accounts: unknown,
): void {
  if (accounts === undefined) return;
  for (const rows of Object.values(storedRootRecord(accounts))) {
    for (const row of Object.values(storedRootRecord(rows))) {
      const record = storedRootRecord(row);
      addStoredCardRoots(roots, record.browserAnnotations);
      if (!isJsonContent(record.content, 0))
        throw new Error("Unreadable pool composer draft content");
      for (const hash of hashOnlyImageHashes(record.content)) roots.add(hash);
    }
  }
}

/** These roots can be committed by a renderer this window has not observed. */
export function landingReclaimImageRootHashes(): Set<string> {
  const roots = landingLiveImageRootHashes();
  try {
    for (const [key, field, cards] of [
      [STORE_KEYS.composerDraft, "drafts", "browserAnnotations"],
      [
        STORE_KEYS.newConversationDraft,
        "draftPatchesByEpicId",
        "browserAnnotations",
      ],
      [STORE_KEYS.landingDraft, "drafts", "localAnnotations"],
      [STORE_KEYS.landingDraft, "wholeDraftEdits", "wholeDraftAnnotations"],
    ] as const) {
      const raw = localStorage.getItem(persistKey(key));
      if (raw === null) continue;
      const snapshot = storedRootRecord(JSON.parse(raw));
      const state = storedRootRecord(snapshot.state);
      if (key === STORE_KEYS.composerDraft)
        addStoredPoolComposerRoots(roots, state.poolDraftsByAccount);
      const rowsValue = state[field];
      if (field === "wholeDraftEdits" && rowsValue === undefined) continue;
      const rows =
        key === STORE_KEYS.landingDraft && Array.isArray(rowsValue)
          ? rowsValue
          : Object.values(storedRootRecord(rowsValue));
      for (const row of rows) {
        const record = storedRootRecord(row);
        addStoredCardRoots(roots, record[cards]);
        if (field !== "wholeDraftEdits") continue;
        if (!isJsonContent(record.content, 0))
          throw new Error("Unreadable retained whole draft content");
        for (const hash of hashOnlyImageHashes(record.content)) roots.add(hash);
      }
    }
    for (const value of readDurablePendingSends())
      addStoredSendRoots(roots, value);
  } catch (cause) {
    throw new LandingImageRootsUnreadableError(cause);
  }
  return roots;
}

/**
 * Sizes DECLARED by content this module can read - landing drafts and the live
 * runtimes. Bytes are content-addressed, so a hash present in N documents
 * occupies the store ONCE and is recorded once here. Base64-only atoms (no hash)
 * are not in the store and are skipped.
 */
function declaredSizeByHash(
  drafts: ReadonlyArray<LandingDraftTab>,
): Map<string, number> {
  const sizeByHash = new Map<string, number>();
  for (const draft of drafts) {
    for (const atom of collectImageAtoms(draft.content)) {
      if (atom.hash === null) continue;
      if (!sizeByHash.has(atom.hash)) sizeByHash.set(atom.hash, atom.size ?? 0);
    }
  }
  for (const content of draftRuntimeRegistry.liveContents()) {
    for (const atom of collectImageAtoms(content)) {
      if (atom.hash === null) continue;
      if (!sizeByHash.has(atom.hash)) sizeByHash.set(atom.hash, atom.size ?? 0);
    }
  }
  // First writer wins throughout, including here, so a draft's own declaration
  // is never displaced by a holder's. Both are the same node's `size` in
  // practice; the order only decides which copy answers.
  for (const source of extraSizeSources) {
    for (const [hash, size] of source.declaredSizes()) {
      if (!sizeByHash.has(hash)) sizeByHash.set(hash, size);
    }
  }
  return sizeByHash;
}

/**
 * What one root costs. The three answers, in order:
 *
 *  1. what the STORE measured when it wrote or read those bytes - exact, and the
 *     only answer available for a hash-only root (an annotation crop, a composer
 *     or new-chat row, a stash entry), which is most of them;
 *  2. what the CONTENT declares, for a root whose bytes this partition has never
 *     held - a restored draft naming a digest the recovery legs have not fetched
 *     yet. Recovery also reserves at its resident write site; charging declared
 *     bytes here keeps ordinary paste admission aware of the pending root;
 *  3. the per-image ceiling, for a root this partition HOLDS but has not
 *     measured. Unknown is not free while the bytes are there, and it is not
 *     permanent either: the store measures what it has not seen at startup, so
 *     this answer converges to (1) within a moment of a cold start.
 *
 * Zero is the answer only for a root this partition demonstrably does not hold
 * - a dangling reference, typically an annotation record whose crop was
 * reclaimed. Charging the ceiling for one of those would be a permanent tax for
 * bytes nobody holds, and no measurement could ever retire it.
 *
 * "Demonstrably" is why the hydration gate is here and not an afterthought.
 * Before the startup pass finishes, the presence set is EMPTY - it is seeded by
 * that same pass - so asking it produces "no bytes here" for every restored
 * image in the partition, and a cold start would admit a paste on top of a full
 * store. Unknown-because-not-looked-yet has to read as the ceiling, not as
 * free.
 */
function rootByteCost(hash: string, declared: Map<string, number>): number {
  const measured = measuredLandingImageSize(hash);
  if (measured !== null) return measured;
  const fromContent = declared.get(hash);
  if (fromContent !== undefined && fromContent > 0) return fromContent;
  if (!landingImageSizesHydrated()) return LANDING_IMAGE_MAX_BYTES_PER_IMAGE;
  return hasLandingImageBytes(hash) ? LANDING_IMAGE_MAX_BYTES_PER_IMAGE : 0;
}

/**
 * Current usage: every hash the sweep would REFUSE to collect, charged once.
 *
 * The root union and the usage sum have to be the same set, and for a long time
 * they were not: roots included the extra registrants, usage counted only
 * landing drafts and live runtimes. So bytes an extra root was protecting were
 * free, and admission - which skips a candidate that is already a root - handed
 * out the same allowance twice.
 */
function referencedBytesOverRoots(
  liveRoots: ReadonlySet<string>,
  declared: Map<string, number>,
): number {
  let total = 0;
  for (const hash of liveRoots) {
    total += rootByteCost(hash, declared);
  }
  return total;
}

interface LedgerEntry {
  readonly bytes: number;
  refCount: number;
}

/**
 * In-flight reservation ledger, keyed by content hash for hash-aware
 * candidates or a fresh synthetic key per call for unhashed ones. Module-level
 * singleton state, mirroring `landing-image-store.ts`'s session cache: this is
 * process-local contention hygiene, not a durability boundary. It never
 * persists and is rebuilt as empty on reload.
 */
const inFlight = new Map<string, LedgerEntry>();

let anonymousReservationSeq = 0;

const ANON_PREFIX = "landing-image-budget:anon:";

/** A fresh key for a candidate with no hash - never dedupes against anything. */
function nextAnonymousKey(): string {
  anonymousReservationSeq += 1;
  return `${ANON_PREFIX}${anonymousReservationSeq}`;
}

/**
 * Outstanding reservations, each minus what the root sum is ALREADY charging
 * for the same hash.
 *
 * A reservation covers bytes that are not fully accounted for yet. Once they
 * land and something references them they become a root, and a root is charged
 * by `currentReferencedBytes` - so a hashed reservation still held at that
 * point would be the same bytes counted twice, which refuses work that fits.
 *
 * SUBTRACTED, not skipped, and the difference is the whole point: a root whose
 * bytes this partition does not hold is charged ZERO (see `rootByteCost`), so
 * dropping its reservation on the grounds that "a root exists" made those bytes
 * free - a stash restoring a missing crop could then be admitted twice over.
 * What the reservation is for is exactly the part the root sum is not charging.
 *
 * An ANONYMOUS slot (a paste that reserves before it has hashed the bytes) is
 * never a root key, so it stays charged in full until it is settled or
 * released.
 */
function outstandingReservedBytes(rootCharge: (key: string) => number): number {
  let total = 0;
  for (const [key, entry] of inFlight) {
    total += Math.max(0, entry.bytes - rootCharge(key));
  }
  return total;
}

/**
 * The refusal copy, shared so a caller that admits through
 * `tryReserveLandingImageResidency` tells the user the same thing the ordinary
 * path does rather than failing silently.
 */
export function showLandingImageBudgetExceededToast(
  draftId: string | null,
): void {
  showBudgetExceededToast(draftId);
}

function showBudgetExceededToast(draftId: string | null): void {
  reportableErrorToast(
    "Couldn't add the image.",
    {
      description:
        draftId === null
          ? "Create a draft or remove images before trying again."
          : "Remove images or close a draft yourself, then try again.",
    },
    {
      title: "Could not add image",
      message: "The image storage budget was exceeded.",
      code: null,
      source: "Chat composer",
    },
  );
}

/**
 * Reserves capacity for every candidate, charged against current live usage
 * PLUS every other outstanding reservation. A candidate whose hash is already
 * a live root costs nothing. A candidate whose hash matches another
 * outstanding reservation (or another candidate in THIS same call) is
 * refcounted onto one ledger entry rather than double-charged - overlapping
 * reservations for the same hash reserve its bytes once. A candidate with no
 * hash always gets its own ledger slot and can never be deduped. All-or-
 * nothing: on rejection nothing is reserved and the shared budget-exceeded
 * toast is shown.
 *
 * Returns `null` when combined usage would exceed the cap. Otherwise returns
 * an opaque reservation; the caller must call `release()` on it exactly once,
 * after it either commits the reserved content or discovers it will not be
 * committed (rejected, stale destination, or a thrown write).
 *
 * Throws {@link LandingImageRootsUnreadableError}, having reserved nothing
 * and shown nothing, where the roots cannot be read.
 */
export function reserveLandingImageBudget(
  draftId: string | null,
  candidates: ReadonlyArray<LandingImageBudgetCandidate>,
): LandingImageBudgetReservation | null {
  const reservation = tryReserveLandingImageBudget(candidates);
  if (reservation === null) showBudgetExceededToast(draftId);
  return reservation;
}

/** Silent admission for callers that provide their own retryable failure UI.
 * Admission never deletes drafts or recovery history, including on rejection.
 * Throws as `reserveLandingImageBudget` does.
 */
export function tryReserveLandingImageBudget(
  candidates: ReadonlyArray<LandingImageBudgetCandidate>,
): LandingImageBudgetReservation | null {
  return reserve(candidates, true);
}

/**
 * Admission for bytes that are about to become RESIDENT under a hash that is
 * already a root - a stash restore writing an annotation crop back into the
 * partition.
 *
 * The ordinary path charges such a candidate nothing, and it is right to: a
 * rooted hash is already counted. But a rooted hash whose bytes this partition
 * does NOT hold is counted at zero (see `rootByteCost`), so writing those bytes
 * is a real increase that the root sum only learns about afterwards. Skipping
 * the charge here let a restore push the partition past a cap that had just
 * refused a 68-byte paste.
 * Throws as `reserveLandingImageBudget` does.
 */
export function tryReserveLandingImageResidency(
  candidates: ReadonlyArray<LandingImageBudgetCandidate>,
): LandingImageBudgetReservation | null {
  return reserve(candidates, false);
}

function reserve(
  candidates: ReadonlyArray<LandingImageBudgetCandidate>,
  skipLiveRoots: boolean,
): LandingImageBudgetReservation | null {
  const liveRoots = landingLiveImageRootHashes();
  const declared = declaredSizeByHash(currentDrafts());
  const rootCharge = (key: string): number =>
    liveRoots.has(key) ? rootByteCost(key, declared) : 0;
  // One slot per CANDIDATE, positionally - `null` where nothing was charged.
  // `settleStored` addresses these by index, so the array cannot be compacted.
  const slots: Array<{ key: string; readonly bytes: number } | null> = [];
  const seenThisCall = new Set<string>();
  let additionalBytes = 0;
  for (const candidate of candidates) {
    if (
      skipLiveRoots &&
      candidate.hash !== null &&
      liveRoots.has(candidate.hash)
    ) {
      slots.push(null);
      continue;
    }
    const key = candidate.hash ?? nextAnonymousKey();
    slots.push({ key, bytes: candidate.bytes });
    if (!inFlight.has(key) && !seenThisCall.has(key)) {
      additionalBytes += Math.max(0, candidate.bytes - rootCharge(key));
    }
    seenThisCall.add(key);
  }

  // Residency admission must reject an already-overfull root set too. A
  // missing hash can have its declared bytes fully charged (additional = 0)
  // while other resident roots have since filled the remaining capacity.
  if (additionalBytes > 0 || !skipLiveRoots) {
    const projected =
      referencedBytesOverRoots(liveRoots, declared) +
      outstandingReservedBytes(rootCharge) +
      additionalBytes;
    if (projected > LANDING_IMAGE_BUDGET_BYTES) {
      return null;
    }
  }

  for (const slot of slots) {
    if (slot === null) continue;
    const existing = inFlight.get(slot.key);
    if (existing === undefined) {
      inFlight.set(slot.key, { bytes: slot.bytes, refCount: 1 });
    } else {
      existing.refCount += 1;
    }
  }

  let released = false;
  function dropSlot(key: string): void {
    const existing = inFlight.get(key);
    if (existing === undefined) return;
    existing.refCount -= 1;
    if (existing.refCount <= 0) inFlight.delete(key);
  }
  return {
    release: () => {
      if (released) return;
      released = true;
      for (const slot of slots) {
        if (slot === null) continue;
        dropSlot(slot.key);
      }
    },
    settleStored: (candidateIndex: number, hash: string) => {
      if (released) return;
      // `.at` rather than an index read: an out-of-range index is `undefined`
      // by contract here rather than by a compiler setting, and `null` marks a
      // candidate that was never charged. Neither is a caller error worth
      // throwing over - the charge simply is not this reservation's to move.
      const slot = slots.at(candidateIndex) ?? null;
      if (slot === null) return;
      if (slot.key === hash) return;
      dropSlot(slot.key);
      const named = inFlight.get(hash);
      if (named === undefined) {
        inFlight.set(hash, { bytes: slot.bytes, refCount: 1 });
      } else {
        named.refCount += 1;
      }
      slot.key = hash;
    },
  };
}

/**
 * Residency for verified bytes about to be written under `hash`, admitted only
 * while something roots it. `null` where the bytes stay with the caller alone:
 * nothing roots the hash, the budget refuses them, or the roots cannot be
 * read.
 */
export function tryReserveLandingImageResidencyIfRooted(
  hash: string,
  bytes: number,
): LandingImageBudgetReservation | null {
  try {
    return landingLiveImageRootHashes().has(hash)
      ? tryReserveLandingImageResidency([{ hash, bytes }])
      : null;
  } catch (error) {
    if (error instanceof LandingImageRootsUnreadableError) return null;
    throw error;
  }
}

export function resetLandingImageBudgetReservationsForTesting(): void {
  inFlight.clear();
  anonymousReservationSeq = 0;
}
