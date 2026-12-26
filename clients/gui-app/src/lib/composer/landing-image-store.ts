import { loggableDesktopStateIpcError } from "@traycer-clients/shared/platform/desktop-state-fault";
/**
 * Per-runtime, content-addressed image store for the landing / new-epic
 * composer.
 *
 * The landing draft's persisted `content` never carries image base64 — only a
 * content `hash` per image. The bytes for each hash live here, in an
 * IndexedDB store keyed by that hash, plus an in-memory session cache that
 * also powers flash-free same-session render.
 *
 * Browser-safe: in a browser / non-desktop runtime the partition collapses to
 * `"default"`. On desktop the bytes live in the main process's store
 * (`draft-images-bridge.ts`), shared by every window and outside Chromium's
 * storage, so they survive it the way the drafts naming them do. Only main
 * deletes them there (`landing-image-gc.ts`); the IndexedDB partitions an
 * earlier build kept are imported once (`landing-image-legacy-import.ts`).
 *
 * Caller rule, on both: whoever holds bytes and will write their hash later
 * registers a holder (pending ingest, a live runtime) before its first await,
 * and whoever puts them ends its write once the hash is rooted or given up.
 * Only the live roots, the session, an open write and a put or read in flight
 * protect a hash.
 *
 * Desktop clears: "Clear local app state" removes every draft and its images
 * in every window. A write carries the clear revision its operation began
 * under (`startImageWrite`, taken before the operation's first await); main
 * refuses it once a clear has overtaken it, and so does this window once it
 * has adopted that clear. A read or list answered under another revision
 * returns and publishes nothing.
 *
 * This module is intentionally consumer-free (no React, no paste/render/submit
 * wiring) — store ops, GC, and submit all run OUTSIDE React render, so the
 * partition resolver is imperative, NOT a hook.
 */

import {
  createStore,
  del,
  entries,
  get,
  keys,
  set,
  type UseStore,
} from "idb-keyval";

import type { DraftImagesBridge } from "@traycer-clients/shared/platform/draft-images";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import { desktopDraftImages } from "@/lib/composer/draft-images-bridge";
import { desktopLegacyImport } from "@/lib/persist/legacy-import-bridge";
import { importLegacyLandingImages } from "@/lib/composer/landing-image-legacy-import";
import { appLogger } from "@/lib/logger";
import { PERSIST_PREFIX } from "@/lib/persist/keys";
import {
  appliedClearCount,
  appliedClearRevision as preferencesAppliedClear,
  subscribeAppliedClear,
} from "@/lib/persist/preference-storage";

/**
 * Session entry for a hash seen this session. Holds the bytes (so submit can
 * re-inline base64 synchronously) AND a pre-created object-URL (so a just
 * pasted image paints with no placeholder frame). The session cache is a GC
 * root, never a GC victim.
 */
interface SessionEntry {
  readonly bytes: ImageBytes;
  readonly objectUrl: string;
}

const session = new Map<string, SessionEntry>();

/**
 * Every hash whose bytes this window has seen in its partition's CURRENT
 * database: written there (`LandingImageWrite.put`), read from it (`getImageBytes`, which the
 * restored-draft fetcher drives when an image renders) or listed in it
 * (`imageHashKeys`). A deletion of that database empties it, and a reclaim or a
 * delete of the bytes takes the hash out. With the bytes held in memory it backs
 * the synchronous landing paste presence predicate (`hasLandingImageBytes`):
 * unlike the session map alone, it also reports a restored draft's
 * IndexedDB-backed hash as present once its image has rendered, so a same-window
 * copy→paste of that image is not falsely stripped.
 */
const durableHashes = new Set<string>();

/**
 * Hashes a collection is deciding on: none is present, whatever a read or
 * list reports, until the collection settles.
 */
const withheldHashes = new Set<string>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The IndexedDB partition for this runtime.
 *
 * IMPERATIVE — must NOT be a React hook; callers (GC, submit, store ops) run
 * outside render. Reads the desktop `windowId` imperatively off the global
 * runner-host bridge (`runnerHost.windows.windowId`, the same value
 * electron-main keys `desktop-windows.json` by — see `readDesktopWindowId` in
 * `traycer-app.tsx`). A browser / no-desktop runtime has no such global and
 * collapses to `"default"`.
 */
export function landingImagePartition(): string {
  const runnerHost: unknown = Reflect.get(globalThis, "runnerHost");
  if (!isRecord(runnerHost)) return "default";
  const windows = runnerHost.windows;
  if (!isRecord(windows)) return "default";
  const windowId = windows.windowId;
  return typeof windowId === "string" && windowId.length > 0
    ? windowId
    : "default";
}

function imageDbName(partition: string): string {
  return `${PERSIST_PREFIX}:${partition}:landing-images`;
}

/**
 * Sizes live in their own database rather than beside the bytes.
 *
 * Reading a size must not mean deserializing the image: idb-keyval hands back
 * the whole `Uint8Array`, so measuring a cold partition through the byte store
 * would pull every image into memory at startup - the exact cost the budget
 * exists to bound. A separate key-to-number database is enumerable in one cheap
 * read. The wipe deletes it with the bytes, by its suffix (`wipe.ts`).
 */
function imageSizeDbName(partition: string): string {
  return `${PERSIST_PREFIX}:${partition}:landing-image-sizes`;
}

// Memoize the open store per partition so repeated ops reuse a single DB
// connection instead of opening one per call. The partition is stable within a
// runtime; a change (only possible across desktop windows in tests) re-opens,
// as does a connection let go for another window (`releasingStore`).
let cachedStore: {
  readonly partition: string;
  readonly store: UseStore;
} | null = null;

let cachedSizeStore: {
  readonly partition: string;
  readonly store: UseStore;
} | null = null;

/**
 * `createStore`'s store for `name`, letting go of its connection when another
 * connection deletes or upgrades that database (`versionchange`): idb-keyval
 * never closes one, and a connection left open holds the deletion back, and
 * every later open of that database behind it, in every window, a reloaded
 * wipe's included (`wipe.ts`). `released` is told whether it was a deletion;
 * the next operation must open a new connection, so it drops this store.
 */
function releasingStore(
  name: string,
  storeName: string,
  released: (deleted: boolean) => void,
): UseStore {
  const opened = createStore(name, storeName);
  return (mode, callback) =>
    opened(mode, (objectStore) => {
      const db = objectStore.transaction.db;
      db.onversionchange = (event) => {
        db.close();
        released(event.newVersion === null);
      };
      return callback(objectStore);
    });
}

/** The idb-keyval store for this runtime's partition (`hash` → bytes). */
export function imageStore(): UseStore {
  const partition = landingImagePartition();
  if (cachedStore === null || cachedStore.partition !== partition) {
    const store = releasingStore(imageDbName(partition), "bytes", (deleted) => {
      if (cachedStore?.store === store) cachedStore = null;
      if (deleted) forgetDeletedImages();
    });
    cachedStore = { partition, store };
  }
  return cachedStore.store;
}

let measuredSizesHydrated = false;

/** The idb-keyval store for this partition's `hash` -> byte-length side table. */
function imageSizeStore(): UseStore {
  const partition = landingImagePartition();
  if (cachedSizeStore === null || cachedSizeStore.partition !== partition) {
    const store = releasingStore(imageSizeDbName(partition), "sizes", () => {
      if (cachedSizeStore?.store === store) cachedSizeStore = null;
    });
    cachedSizeStore = { partition, store };
  }
  return cachedSizeStore.store;
}

const deletedListeners = new Set<() => void>();

/**
 * Calls `listener` each time this window's image store is deleted under it
 * (another window's wipe): whatever it stored there is gone.
 */
export function onLandingImagesDeleted(listener: () => void): void {
  deletedListeners.add(listener);
}

/**
 * How many times this window's image store has been deleted under it. Closing
 * the connection lets the transactions already running on it finish, so an
 * operation queued before a deletion can end after it, holding what the
 * deleted database had. Whatever publishes what an operation found (presence,
 * a measured size, a caller's map of what the store holds) takes this count
 * when the operation starts and publishes only while it is unchanged; what the
 * operation read is still returned to its caller.
 */
let deletions = 0;

/** {@link deletions}, for a caller that keeps its own map of what the store holds. */
export function landingImageDeletions(): number {
  return deletions;
}

/**
 * An operation that started at deletion count `since` found `hash`'s bytes in
 * the database or wrote them there. That makes the hash present, with its size,
 * only if nothing was deleted since; returns whether it did.
 */
function observedDurable(
  hash: string,
  byteLength: number,
  since: number,
): boolean {
  if (since !== deletions) return false;
  // A reply to a read or list sent before a collection asked about this hash
  // must not make it present again while that collection decides.
  if (!withheldHashes.has(hash)) durableHashes.add(hash);
  rememberMeasuredSize(hash, byteLength);
  return true;
}

/**
 * Whether this window holds `hash`'s bytes in memory: the session's, or a
 * reclaim's.
 */
function heldInMemory(hash: string): boolean {
  return session.has(hash) || reclaimCustody.has(hash);
}

/**
 * This window's image store was deleted: nothing seen in it is there any more.
 * Only the bytes held in memory are still to be had, and presence reads those
 * live, so the measured sizes keep those alone.
 */
function forgetDeletedImages(): void {
  deletions += 1;
  durableHashes.clear();
  for (const hash of measuredSizes.keys()) {
    if (!heldInMemory(hash)) measuredSizes.delete(hash);
  }
  for (const listener of deletedListeners) listener();
}

/**
 * Measured byte length per resident hash - the capacity authority's input.
 *
 * The landing byte budget has to charge for every hash its GC roots PROTECT,
 * and most of those roots are hash-only: an annotation crop, a composer or
 * new-chat row, a stash entry. Nothing in that shape declares a size, so the
 * budget used to count them as zero while the GC kept their bytes alive - 60 MiB
 * of protected bytes plus a 10 MiB paste passed a 64 MiB cap. What the roots
 * cannot say, the store can: it has the bytes in its hands on every write.
 */
const measuredSizes = new Map<string, number>();

function rememberMeasuredSize(hash: string, byteLength: number): void {
  if (measuredSizes.get(hash) === byteLength) return;
  measuredSizes.set(hash, byteLength);
  // Main lists sizes with the hashes on desktop.
  if (desktopDraftImages() !== null) return;
  void set(hash, byteLength, imageSizeStore()).catch(() => undefined);
}

/**
 * The measured length of `hash`'s bytes, or `null` when this partition has
 * never measured them or does not hold them now (`hasLandingImageBytes`): a
 * size is claimed only with its bytes. `null` is NOT zero - see
 * `landing-image-budget.ts`, which charges an unmeasured root conservatively
 * rather than free.
 */
export function measuredLandingImageSize(hash: string): number | null {
  if (!hasLandingImageBytes(hash)) return null;
  return measuredSizes.get(hash) ?? null;
}

/**
 * The content address every hash in this partition is derived from. Exported
 * because a caller that has to MINT a hash node before storing the bytes -
 * `unrecorded-prompt-handoff.ts`, materializing an inline `b64content` image -
 * must arrive at the same digest `LandingImageWrite.put` would, or the node it writes names
 * a hash the store never holds.
 */
export async function sha256Hex(bytes: ImageBytes): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * Desktop: the clear revision this window's drafts live under, adopted only
 * once every draft store has emptied for it. `null` until the preferences
 * open. A new paste starts under revision zero until main can prove a Clear.
 */
let appliedClearRevision: number | null = null;
const clearRevisionWaiters: Array<() => void> = [];

/** The clear revision once this window knows it. */
function desktopClearRevisionKnown(): Promise<number> {
  return new Promise((resolve) => {
    const check = (): void => {
      if (appliedClearRevision !== null) resolve(appliedClearRevision);
      else clearRevisionWaiters.push(check);
    };
    check();
  });
}

/** Settles at the next clear this window adopts. */
let nextAdoption = Promise.withResolvers<void>();

/** The preferences' {@link appliedClearCount} this window has adopted. */
let adoptedClears = 0;

/**
 * This window lives under `revision` from now on. Where `clears` moved, a
 * clear came rather than the preferences opening: every draft in every window
 * was cleared, and the images this window holds or has seen belonged to them.
 * Nothing it began before is published again, and no deletion listener
 * re-stores what it held.
 */
function adoptDraftImageClear(revision: number, clears: number): void {
  const previous = appliedClearRevision;
  if (previous !== null && revision <= previous) return;
  appliedClearRevision = revision;
  if (clears !== adoptedClears) {
    adoptedClears = clears;
    nextAdoption.resolve();
    nextAdoption = Promise.withResolvers<void>();
    deletions += 1;
    // The clear retired the import: a read that misses from here on waits
    // for nothing.
    legacyImport = null;
    for (const hash of [...session.keys()]) releaseSession(hash);
    durableHashes.clear();
    withheldHashes.clear();
    measuredSizes.clear();
    inFlightPuts.clear();
  }
  for (const waiter of clearRevisionWaiters.splice(0)) waiter();
}

/** The write began before a clear that has since removed every draft. */
export class LandingImageWriteSuperseded extends Error {
  constructor() {
    super("draft image write began before a clear");
    this.name = "LandingImageWriteSuperseded";
  }
}

/** The lifetime a desktop write began under; `null` on the web and the phone. */
type WriteLifetime = {
  readonly desktop: DraftImagesBridge;
  readonly revision: number | null;
} | null;

function lifetimeCurrent(lifetime: WriteLifetime): boolean {
  return (
    lifetime === null ||
    (lifetime.revision !== null &&
      lifetime.revision === (appliedClearRevision ?? 0))
  );
}

/**
 * A write its operation began: it stores only within that operation's
 * lifetime, and holds what it stored until the operation ends.
 */
export interface LandingImageWrite {
  /**
   * Store `bytes` under their hash, seeding the session; answers the hash.
   * The hash is held from before the bytes are stored until {@link end}.
   */
  put(bytes: ImageBytes): Promise<string>;
  /**
   * The operation has put what this write stored into something that roots
   * it, or given it up: stop holding it. Call it on every exit, inserted,
   * abandoned, failed or aborted; a put that settles after it holds nothing.
   */
  end(): void;
}

/**
 * An operation that stores its images more than once: each time opens a write
 * of its own, under the lifetime the operation began with.
 */
export interface LandingImageWrites {
  /** A write under that lifetime, holding what it stores until its own `end`. */
  open(): LandingImageWrite;
}

/**
 * A restore its operation began: it stores bytes a document already names by
 * hash, only within that operation's lifetime, and holds what it stored until
 * the operation ends, as a write does.
 */
export interface LandingImageRestore {
  /** Store already-hashed bytes; `false`, writing nothing, on a digest mismatch. */
  putAtHash(hash: string, bytes: ImageBytes): Promise<boolean>;
  /** As {@link LandingImageWrite.end}: once the document is installed or given up. */
  end(): void;
}

/** The lifetime an operation beginning now writes under. */
function beginLifetime(allowDefault: boolean): WriteLifetime {
  const desktop = desktopDraftImages();
  return desktop === null
    ? null
    : { desktop, revision: appliedClearRevision ?? (allowDefault ? 0 : null) };
}

/**
 * Begin a write of new bytes. Call it where the operation begins, before its
 * first await: a clear adopted after that refuses the write
 * (`LandingImageWriteSuperseded`).
 */
export function startImageWrite(): LandingImageWrite {
  return openWrite(beginLifetime(true));
}

/**
 * Begin an operation that may store its images again later, as
 * `startImageWrite` begins a write: a clear adopted after this refuses every
 * write it opens.
 */
export function startImageWrites(): LandingImageWrites {
  const lifetime = beginLifetime(true);
  return { open: () => openWrite(lifetime) };
}

/**
 * Begin a write under the clear revision `revision`, which an operation that
 * spans several writes was admitted under: once this window adopts a later
 * clear, or main has accepted one, every put is refused.
 */
export function startImageWriteUnder(revision: number): LandingImageWrite {
  const desktop = desktopDraftImages();
  const lifetime: WriteLifetime =
    desktop === null ? null : { desktop, revision };
  return openWrite(lifetime);
}

/**
 * The hashes each open write or restore holds. Between a put seeding the
 * session and its caller inserting the image, nothing else roots the hash: a
 * reconcile releases a session entry no live root names, and the caller can
 * still be waiting on a sibling put or on its own next step when main polls.
 * An operation joins this set at its first put and leaves it at `end`, so one
 * that never puts costs nothing.
 */
const writeHolds = new Set<ReadonlySet<string>>();

/** One operation's holds: `hold` takes a hash until `end`, and nothing after. */
function openWriteHold(): {
  readonly hold: (hash: string) => void;
  readonly end: () => void;
} {
  const held = new Set<string>();
  let ended = false;
  return {
    hold: (hash) => {
      if (ended) return;
      held.add(hash);
      writeHolds.add(held);
    },
    end: () => {
      ended = true;
      writeHolds.delete(held);
    },
  };
}

function openWrite(lifetime: WriteLifetime): LandingImageWrite {
  const { hold, end } = openWriteHold();
  return { put: (bytes) => putUnder(lifetime, bytes, hold), end };
}

/** Stores attached files, held from their put to the end as a write's images are. */
export interface DraftFileWrite {
  /** Store a file's `bytes` under `hash`, their SHA-256. */
  put(hash: string, bytes: ImageBytes): Promise<void>;
  /** As {@link LandingImageWrite.end}. */
  end(): void;
}

/**
 * Begin a write of attached files, as `startImageWrite` begins one of images.
 * A file is up to 64 MiB, so it never joins the session: it is read back when
 * it is uploaded.
 */
export function startDraftFileWrite(): DraftFileWrite {
  const lifetime = beginLifetime(true);
  const { hold, end } = openWriteHold();
  return {
    put: async (hash, bytes) => {
      hold(hash);
      if (!lifetimeCurrent(lifetime)) throw new LandingImageWriteSuperseded();
      await writeUntilDurable(hash, bytes, lifetime);
    },
    end,
  };
}

/**
 * Keeps a file on this device while `run` is under way. It stays after that where a
 * draft or a held message names it by then.
 */
export async function withFileOnDevice<T>(
  hash: string,
  bytes: ImageBytes,
  run: () => Promise<T>,
): Promise<T> {
  const write = startDraftFileWrite();
  try {
    await write.put(hash, bytes);
    return await run();
  } finally {
    write.end();
  }
}

/** Keeps the files under `hashes` through every sweep until the returned release. */
export function holdDraftFiles(hashes: ReadonlyArray<string>): () => void {
  const { hold, end } = openWriteHold();
  hashes.forEach(hold);
  return end;
}

/** Hashes an open write, restore or file hold keeps (`LandingImageWrite.end`). */
export function writeHeldHashKeys(): string[] {
  const hashes = new Set<string>();
  for (const held of writeHolds) {
    for (const hash of held) hashes.add(hash);
  }
  return [...hashes];
}

/**
 * Begin a restore of bytes fetched for a hash a document names, as
 * `startImageWrite` begins a write.
 */
export function startImageRestore(): LandingImageRestore {
  const lifetime = beginLifetime(false);
  const { hold, end } = openWriteHold();
  return {
    putAtHash: async (hash, bytes) => {
      if ((await sha256Hex(bytes)) !== hash) return false;
      hold(hash);
      await writeImageUnderHash(hash, bytes, lifetime);
      return true;
    },
    end,
  };
}

// Single-flight writes per content hash and lifetime. Concurrent callers with
// byte-identical images (which hash equal) JOIN one in-flight write instead of
// each running their own optimistic seed + rollback. That makes the rollback
// ownership unambiguous: exactly one flight owns the seeding it added, so a
// failed durable write can't revoke session/known entries a concurrent sibling
// is relying on. A write from before a clear never joins one from after it.
const inFlightPuts = new Map<string, Promise<string>>();

/**
 * Store `bytes` under their SHA-256 hash and seed the session cache. Dedupes:
 * the durable write is skipped when the hash is already persisted, and the
 * session entry (bytes + a synchronously created object-URL) is created once.
 * Returns the content hash to embed in the image node. `hold` takes the hash in
 * the tick that seeds the session or joins the flight that seeded it.
 */
async function putUnder(
  lifetime: WriteLifetime,
  bytes: ImageBytes,
  hold: (hash: string) => void,
): Promise<string> {
  const hash = await sha256Hex(bytes);
  hold(hash);
  const key = lifetime === null ? hash : `${lifetime.revision}:${hash}`;
  const existing = inFlightPuts.get(key);
  if (existing !== undefined) return existing;
  const flight = writeImageUnderHash(hash, bytes, lifetime);
  inFlightPuts.set(key, flight);
  try {
    return await flight;
  } finally {
    if (inFlightPuts.get(key) === flight) inFlightPuts.delete(key);
  }
}

async function writeImageUnderHash(
  hash: string,
  bytes: ImageBytes,
  lifetime: WriteLifetime,
): Promise<string> {
  if (!lifetimeCurrent(lifetime)) throw new LandingImageWriteSuperseded();
  // Seed the session cache BEFORE the durable write so the invariant "bytes
  // stored ⟹ hash present in the session cache" always holds. GC reconcile
  // treats the session set as a delete-root; if the write landed first, a
  // reconcile that observed the new key without the matching session entry
  // could reap freshly pasted bytes.
  const seededSession = !session.has(hash);
  if (seededSession) {
    session.set(hash, {
      bytes,
      objectUrl: URL.createObjectURL(new Blob([bytes])),
    });
  }
  try {
    await writeUntilDurable(hash, bytes, lifetime);
  } catch (error) {
    // The durable write failed: roll back the session seed THIS call added (a
    // dedupe hit that found the hash already cached is left intact), and the
    // presence it gave. Without this, `hasLandingImageBytes` would report
    // present with no durable bytes, so a later paste of that hash would pass
    // validation into a blank preview. A clear adopted meanwhile already let
    // it go, and a seed made since belongs to a later write.
    if (seededSession && lifetimeCurrent(lifetime)) releaseSession(hash);
    throw error;
  }
  return hash;
}

/**
 * Write `bytes` under `hash`, skipped when the database already has them, until
 * a write ends in the deletion generation it started in.
 *
 * Closing the connection for another window's deletion lets the transactions
 * already running on it finish, so a write queued before the deletion can land
 * in the deleted database, or its dedupe read can find the deleted database's
 * copy and skip the write; and a write the closed connection refuses never
 * lands. Either way the new database does not have the bytes, so the write
 * goes again into it, with the bytes in hand. Only a deletion makes it go
 * again, and it ends at the first write no deletion overtook: whoever awaits
 * the write, a joiner of its flight included, gets a hash whose bytes are in
 * the current database.
 *
 * On desktop main dedupes and acknowledges once the bytes are durable, and
 * refuses a write a clear overtook; so does this window once it adopted one.
 */
async function writeUntilDurable(
  hash: string,
  bytes: ImageBytes,
  lifetime: WriteLifetime,
): Promise<void> {
  if (lifetime !== null) {
    if (lifetime.revision === null) throw new LandingImageWriteSuperseded();
    const since = deletions;
    const outcome = await lifetime.desktop.put(hash, bytes, lifetime.revision);
    if (outcome.kind === "fenced" || !lifetimeCurrent(lifetime)) {
      throw new LandingImageWriteSuperseded();
    }
    if (outcome.kind === "stored") {
      observedDurable(hash, bytes.byteLength, since);
    } else if (since === deletions) {
      // Pending ingest roots can charge the acknowledged bytes before the
      // image becomes a final file or a document declares its size.
      rememberMeasuredSize(hash, bytes.byteLength);
    }
    return;
  }
  let since: number;
  do {
    since = deletions;
    try {
      const store = imageStore();
      if ((await get(hash, store)) === undefined) {
        await set(hash, bytes, store);
      }
    } catch (error: unknown) {
      if (since === deletions) throw error;
    }
    // Measured on the dedupe path too: a hash whose bytes were already there
    // may still be unmeasured (an older build wrote them).
  } while (!observedDurable(hash, bytes.byteLength, since));
}

/**
 * Bytes for `hash`: the session cache first (covers bytes not yet flushed and
 * avoids an IndexedDB round-trip), then the partition's IndexedDB store.
 * `undefined` when neither holds them.
 */
export async function getImageBytes(
  hash: string,
): Promise<ImageBytes | undefined> {
  const fromSession = session.get(hash);
  if (fromSession !== undefined) return fromSession.bytes;
  // Custody FIRST, and before the durable read rather than after it. While a
  // reclaim holds these bytes the partition does not have them, so the read can
  // only miss - and it can do worse than miss: the case custody exists for
  // includes a database that is closing or refusing writes, where the read
  // THROWS and a reader that consults custody afterwards never gets there.
  const retained = reclaimCustody.get(hash);
  if (retained !== undefined) return retained;
  const desktop = desktopDraftImages();
  if (desktop !== null) {
    const revision = appliedClearRevision ?? 0;
    const since = deletions;
    let read = await desktop.get(hash);
    // Bytes an earlier build kept in IndexedDB arrive with the import.
    if (
      read.bytes === null &&
      read.revision === revision &&
      (await legacyImportCompleted()) &&
      (appliedClearRevision ?? 0) === revision
    ) {
      read = await desktop.get(hash);
    }
    // Read under another clear than the one this window lives under: what it
    // found is not this window's to show.
    if (
      read.bytes === null ||
      read.revision !== revision ||
      (appliedClearRevision ?? 0) !== revision
    ) {
      return undefined;
    }
    const bytes = new Uint8Array(read.bytes);
    if (!read.buffered) observedDurable(hash, bytes.byteLength, since);
    return bytes;
  }
  const since = deletions;
  const stored = await get<ImageBytes>(hash, imageStore());
  if (stored !== undefined) observedDurable(hash, stored.byteLength, since);
  return stored;
}

/**
 * Answers "is `hash` referenced by anything you know about, right now?" - live
 * for the whole reclaim, not a snapshot. `reclaimImageBytes` calls it several
 * times and the LAST call is the one that decides. A call that throws answers
 * "referenced".
 */
export type ImageRootProbe = () => boolean;

export type ImageReclaimOutcome =
  /** The bytes were deleted and stayed deleted. */
  | "reclaimed"
  /** A root appeared; the bytes are still readable (restored if need be). */
  | "kept"
  /** There were no persisted bytes to reclaim. */
  | "absent";

/**
 * Reclaim `hash`'s persisted bytes - and put them back if the hash gained a root
 * while the delete was in flight.
 *
 * ## Why the caller cannot do this itself
 *
 * A sweep reads the live roots, then calls in here, and `del` hops inside
 * idb-keyval before its transaction runs. A root acquired in that hop is
 * invisible to the caller's snapshot, so the bytes are deleted out from under a
 * live reference - and for a local paste that has never been uploaded or
 * published, deleted is GONE: there is no host mirror or cloud blob to re-fetch
 * from. No extra read on the CALLER's side can fix that, because every one of
 * them runs before the hop.
 *
 * So the protocol is here, at the storage boundary, and it is retain-and-restore
 * rather than validate-and-hope:
 *
 *  1. retain the bytes in memory before deleting, because after `del` commits
 *     they cannot be read back;
 *  2. probe once more immediately before the delete, so an already-visible root
 *     costs nothing;
 *  3. probe AFTER the delete has committed - the decisive one. A root acquired
 *     at any point up to that line is visible to it, and the delete is undone by
 *     writing the retained bytes back.
 *
 * What is left is the acquisition that lands after step 3, and custody does NOT
 * bound it: a reclaim that decides "reclaimed" drops its retained copy before
 * it returns, so a root appearing afterwards finds nothing. That window belongs
 * to the CALLER, and the rule it implies is the one the mirror's prefetch now
 * follows: whoever will root a hash must hold it from the moment it has the
 * bytes in hand, not from the moment it installs the document. A local hit held
 * only in a local map while a sibling blob is still arriving is exactly the
 * unrooted interval this protocol cannot see.
 */
export function reclaimImageBytes(
  hash: string,
  isRooted: ImageRootProbe,
): Promise<ImageReclaimOutcome> {
  // ONE reclaim per hash at a time. Sweeps are debounced, not serialized, so
  // two of them can reach the same orphan - and the custody map is keyed by
  // hash, so the first to finish deleted the entry the second was still
  // relying on: its reader answered `undefined` mid-restore, and a restore
  // that then failed left no copy anywhere while presence still said
  // present. Refcounting the entry would not fix it either; the two reclaims
  // disagree about what they are doing to the same bytes.
  //
  // A joiner takes the first flight's answer. Both are asking the same
  // question - "is anything still referencing this?" - and the answer that
  // matters is the one read at the commit point, which is the flight's own.
  // Only main deletes desktop draft images, against every window's roots.
  if (desktopDraftImages() !== null) return Promise.resolve("kept");
  const existing = reclaimFlights.get(hash);
  if (existing !== undefined) return existing;
  const flight = runImageReclaim(hash, isRooted).finally(() => {
    // Identity-checked: a later flight for the same hash must not be evicted
    // by this one's cleanup.
    if (reclaimFlights.get(hash) === flight) reclaimFlights.delete(hash);
  });
  reclaimFlights.set(hash, flight);
  return flight;
}

/** In-flight reclaims, one per hash. See `reclaimImageBytes`. */
const reclaimFlights = new Map<string, Promise<ImageReclaimOutcome>>();

async function runImageReclaim(
  hash: string,
  isRooted: ImageRootProbe,
): Promise<ImageReclaimOutcome> {
  const since = deletions;
  const store = imageStore();
  if (stillRooted(hash, isRooted)) return "kept";
  const retained = await get<ImageBytes>(hash, store);
  if (retained === undefined) {
    // Nothing durable - unless a reclaim is already holding these bytes, in
    // which case that custody IS the copy and reporting "absent" would drop it.
    if (reclaimCustody.has(hash)) return "kept";
    // A put that started during the read above has already seeded the session
    // (that ordering is `writeImageUnderHash`'s whole point) and its durable
    // write is still in flight. Erasing presence here would report the image
    // absent while the session is holding it, and the next paste of that hash
    // would be stripped as unbacked.
    if (session.has(hash)) return "kept";
    durableHashes.delete(hash);
    return "absent";
  }
  if (stillRooted(hash, isRooted)) return "kept";
  // Custody BEFORE the delete, and store-visible. A local variable is not
  // enough: between the delete and the restore the partition does not have
  // these bytes, so a read that arrives in that window answers `undefined` for
  // a hash that is about to be kept - and if the restore itself throws (a quota
  // refusal, a closing database) the only copy is a local in a rejected call.
  // If the delete or the restore throws, custody is deliberately NOT released.
  // The delete may have committed, so these bytes can be the only copy left;
  // readers, presence included, keep finding them here and
  // `flushReclaimCustody` re-attempts the durable write on the next sweep.
  reclaimCustody.set(hash, retained);
  await del(hash, store);
  if (!stillRooted(hash, isRooted)) {
    // Everything this partition knew about the hash goes with the bytes. A
    // surviving measurement is not inert: the budget charges a root by its
    // measured size, so a stale one made an ABSENT stash-only root cost the
    // size it used to have, and a restore of the very bytes that were
    // reclaimed was refused for the space it thought they still occupied.
    durableHashes.delete(hash);
    measuredSizes.delete(hash);
    void del(hash, imageSizeStore()).catch(() => undefined);
    reclaimCustody.delete(hash);
    return "reclaimed";
  }
  await set(hash, retained, store);
  // A deletion since may have taken the write back with the database: then
  // custody keeps the bytes, and the next sweep writes them again
  // (`flushReclaimCustody`).
  if (observedDurable(hash, retained.byteLength, since)) {
    reclaimCustody.delete(hash);
  }
  return "kept";
}

/**
 * Bytes a reclaim is holding while the partition does not have them. Emptied
 * only when that reclaim has decided - deleted for good, or written back.
 */
const reclaimCustody = new Map<string, ImageBytes>();

/**
 * Re-attempt the durable write for every hash still in custody, and report how
 * many are still held afterwards.
 *
 * Called at the START of a sweep rather than from the failing path itself: this
 * module cannot reach the GC (the dependency runs the other way), and a retry
 * chained onto the failure would repeat whatever refused it. A sweep is
 * debounced and runs on every release edge, so custody converges without a
 * timer of its own.
 */
export async function flushReclaimCustody(): Promise<number> {
  for (const [hash, bytes] of [...reclaimCustody]) {
    // A reclaim holding this hash owns it: it is between its own delete and
    // its own decision, and writing the bytes back underneath it would race
    // the very commit it is about to make. Its `finally` leaves custody in
    // whatever state is true, and the next sweep picks up what is left.
    if (reclaimFlights.has(hash)) continue;
    const since = deletions;
    try {
      await set(hash, bytes, imageStore());
      // As at a reclaim's restore: a deletion since may have taken the write.
      if (observedDurable(hash, bytes.byteLength, since)) {
        reclaimCustody.delete(hash);
      }
    } catch {
      // Still refused. Keep holding: dropping the entry here would destroy the
      // only copy of bytes something references.
    }
  }
  return reclaimCustody.size;
}

/** Test seam: what a reclaim is currently holding. */
export function reclaimCustodyHashesForTests(): ReadonlyArray<string> {
  return [...reclaimCustody.keys()];
}

/**
 * Delete `hash`'s persisted bytes with NO root check of any kind. Does not touch
 * the session cache, so bytes held there stay present.
 *
 * Reclaiming unreferenced bytes goes through `reclaimImageBytes`, which is this
 * plus the retain-and-restore protocol above; reach for this one only where the
 * bytes are known to be unwanted regardless of what references them - which in
 * practice means test fixtures clearing a partition.
 */
export async function deleteImageBytesUnchecked(hash: string): Promise<void> {
  // Prune presence only AFTER the durable delete succeeds. Pruning first would,
  // on a rejected `del`, report the still-present bytes as absent until a later
  // enumeration healed the set.
  await del(hash, imageStore());
  durableHashes.delete(hash);
  measuredSizes.delete(hash);
  void del(hash, imageSizeStore()).catch(() => undefined);
}

/**
 * The session cache is this module's OWN root, and the earliest signal there is:
 * `writeImageUnderHash` seeds it before the durable write, so a paste that began
 * during a sweep is visible here before its bytes are. An attached file joins no
 * session, so its open write says the same.
 */
function stillRooted(hash: string, isRooted: ImageRootProbe): boolean {
  if (session.has(hash) || writeHeldHashKeys().includes(hash)) return true;
  // A probe that cannot say has not said "unreferenced": before the delete
  // the bytes stay, and after it they are written back, or held in custody
  // while that write is refused.
  try {
    return isRooted();
  } catch {
    return true;
  }
}

/**
 * Every hash main holds, with its size measured, folded into presence; `null`
 * when the list answers another clear revision than this window's.
 */
async function listDesktopImages(
  desktop: DraftImagesBridge,
): Promise<string[] | null> {
  const revision = await desktopClearRevisionKnown();
  const since = deletions;
  const listed = await desktop.list();
  if (listed.revision !== revision || appliedClearRevision !== revision) {
    return null;
  }
  for (const { hash, size } of listed.images) {
    observedDurable(hash, size, since);
  }
  return listed.images.map(({ hash }) => hash);
}

/** Every hash with bytes persisted in this runtime's partition. */
export async function imageHashKeys(): Promise<string[]> {
  const desktop = desktopDraftImages();
  if (desktop !== null) return (await listDesktopImages(desktop)) ?? [];
  const since = deletions;
  const keysList = await keys<string>(imageStore());
  // Enumerating durable keys is the source of truth for presence, so fold them
  // into `durableHashes`, unless the database they were listed from has been
  // deleted since. This keeps `hasLandingImageBytes` honest even when a
  // restored image rendered from the app-wide blob cache (a cache hit never
  // calls the per-surface fetcher / `getImageBytes`, so that path wouldn't seed
  // it). Cheap and idempotent; the module also runs this once at init below.
  if (since === deletions) {
    for (const hash of keysList) durableHashes.add(hash);
  }
  return keysList;
}

/** The same-session object-URL for `hash`, or `null` if not seen this session. */
export function sessionObjectUrl(hash: string): string | null {
  return session.get(hash)?.objectUrl ?? null;
}

/**
 * Whether `hash` has bytes reachable in this window's landing partition (session
 * cache or IndexedDB), as observed this session. Backs the landing paste presence
 * predicate (`hasPastedImageBytes` on the landing composer): a pasted hash-only
 * node whose bytes are not landing-reachable is stripped, closing the
 * phantom-preview fail-open. Synchronous, mirroring the chat composer's predicate.
 *
 * Reflects durable IndexedDB bytes regardless of how the image was rendered:
 * `durableHashes` is seeded from the partition's stored keys at init (and on
 * every `imageHashKeys` enumeration), plus by `LandingImageWrite.put`/`getImageBytes`. So a
 * restored image whose chip reused an app-wide blob-cache URL (never calling the
 * per-surface fetcher) still reports present, and a same-window copy→paste of it
 * is not a false negative.
 *
 * Bytes held in memory count while they are held, and no longer: a hash whose
 * last copy was in memory stops being present when that copy goes.
 */
export function hasLandingImageBytes(hash: string): boolean {
  return (
    heldInMemory(hash) || (durableHashes.has(hash) && !withheldHashes.has(hash))
  );
}

/**
 * Synchronously read this session's bytes for `hash`, or `null` if the hash was
 * not seen this session. Lets submit re-inline base64 without an `await` (and so
 * keep the optimistic local-state + navigation block synchronous) whenever every
 * image was pasted in the current session.
 */
export function sessionImageBytes(hash: string): ImageBytes | null {
  return session.get(hash)?.bytes ?? null;
}

/**
 * Hashes seen this session (present in the in-memory cache). GC treats these as
 * roots: a just-pasted hash that isn't yet committed to a persisted draft must
 * survive a reconcile, so it has to be enumerable from this module.
 */
export function sessionHashKeys(): string[] {
  return Array.from(session.keys());
}

/** Revoke `hash`'s session object-URL and drop its session entry. */
export function releaseSession(hash: string): void {
  const entry = session.get(hash);
  if (entry === undefined) return;
  URL.revokeObjectURL(entry.objectUrl);
  session.delete(hash);
}

/**
 * Hydrate the measured sizes for a partition restored from disk, and measure
 * anything the side table does not know about.
 *
 * Both halves matter. The side table answers the normal case in one cheap read.
 * The second pass exists because an unmeasured resident hash must not be free to
 * the budget, and the only honest way out of "unknown" is to go and look: those
 * are hashes written before this table existed, so the pass is bounded by what a
 * pre-existing partition holds and converges to nothing on every later start.
 * `getImageBytes` records the size it reads, so the measurement is the read.
 */
async function hydrateMeasuredImageSizes(): Promise<void> {
  const desktop = desktopDraftImages();
  if (desktop !== null) {
    if ((await listDesktopImages(desktop)) === null) {
      throw new Error("landing image store cleared during hydration");
    }
    return;
  }
  const since = deletions;
  // The ENUMERATION first, because it is the one that decides what "this
  // partition does not hold that hash" is allowed to mean. Until it has run,
  // the presence set is empty for a reason that has nothing to do with the
  // partition's contents, and admission must not read it as absence.
  const resident = await imageHashKeys();
  const rows = await entries<string, number>(imageSizeStore());
  for (const [hash, byteLength] of rows) {
    if (typeof byteLength !== "number") continue;
    // Only for a hash this partition still HOLDS, and that is the whole
    // guard: these rows are a snapshot, and a reclaim that commits while it
    // is in flight retires both the bytes and the row - so importing the
    // snapshot wholesale writes the retired measurement back, and the budget
    // then prices an absent root at the size it used to have. Retiring the
    // measurement with the bytes is only worth anything if nothing can
    // resurrect it. The same test covers an ordinary orphaned row left by an
    // older build, which was never safe to import either.
    //
    // The enumeration above runs first and folds every durable key into
    // `durableHashes`, so a legitimately resident hash is present by here; the
    // bytes held in memory cover the narrower window where a reclaim is holding
    // the only copy while the partition itself does not have it.
    if (!hasLandingImageBytes(hash)) continue;
    measuredSizes.set(hash, byteLength);
  }
  for (const hash of resident) {
    if (measuredSizes.has(hash)) continue;
    await getImageBytes(hash);
  }
  // A deletion during the pass leaves it having measured a partition that is
  // gone: not hydrated, so the next attempt enumerates what is there now.
  if (since !== deletions) {
    throw new Error("landing image store deleted during hydration");
  }
}

/**
 * A FAILED hydration is not a hydrated empty partition.
 *
 * Swallowing the error and reporting "ready" would tell admission that every
 * root it cannot measure is a dangling one - the most expensive possible
 * misreading, since a store that cannot be opened is exactly when nothing can
 * be measured. The flag is set only on the path that actually enumerated.
 */
let measuredSizesHydrationAttempt: Promise<void> | null = null;

/**
 * Hydrate if it has not succeeded yet, joining an attempt already running.
 *
 * Retryable on purpose. A single transient enumeration failure - a database
 * still opening, a browser refusing the connection once - otherwise left the
 * readiness flag false for the whole session, and every unmeasured root then
 * cost the per-image ceiling forever: thirteen absent stash roots made a 64 KiB
 * paste impossible until the app was restarted. Conservative until it succeeds,
 * not conservative for good. The sweep calls this, so the retries ride triggers
 * that already exist rather than a timer of this module's own.
 */
export function ensureMeasuredImageSizes(): Promise<void> {
  if (measuredSizesHydrated) return Promise.resolve();
  const running = measuredSizesHydrationAttempt;
  if (running !== null) return running;
  const attempt = hydrateMeasuredImageSizes()
    .then(() => {
      measuredSizesHydrated = true;
    })
    .catch(() => undefined)
    .finally(() => {
      if (measuredSizesHydrationAttempt === attempt) {
        measuredSizesHydrationAttempt = null;
      }
    });
  measuredSizesHydrationAttempt = attempt;
  return attempt;
}

/**
 * The one-time import of an earlier build's IndexedDB partitions on desktop,
 * while it runs. A read that misses meanwhile waits for it and reads again.
 */
let legacyImport: Promise<boolean> | null = null;

/**
 * Whether an import was running, once it has finished, or `false` at the next
 * clear this window adopts: a clear retires the import, and a partition
 * another window holds open can keep it from ever finishing.
 */
function legacyImportCompleted(): Promise<boolean> {
  if (legacyImport === null) return Promise.resolve(false);
  return Promise.race([legacyImport, nextAdoption.promise.then(() => false)]);
}

const desktopAtLoad = desktopDraftImages();
const legacyAtLoad = desktopLegacyImport();
if (desktopAtLoad !== null) {
  const adoptApplied = (): void => {
    const revision = preferencesAppliedClear();
    if (revision !== null) adoptDraftImageClear(revision, appliedClearCount());
  };
  subscribeAppliedClear(adoptApplied);
  adoptApplied();
  const importing: Promise<boolean> = (
    legacyAtLoad === null
      ? Promise.resolve()
      : importLegacyLandingImages(desktopAtLoad, legacyAtLoad)
  )
    .then(async () => {
      // A clear retired it: what it found is not this window's to publish.
      if (legacyImport === importing) await imageHashKeys();
    })
    .catch((error: unknown) => {
      appLogger.warn("[landing-image-store] legacy image import failed", {
        error: loggableDesktopStateIpcError(error),
      });
    })
    .then(() => {
      if (legacyImport !== importing) return false;
      legacyImport = null;
      return true;
    });
  legacyImport = importing;
}

const measuredSizesHydration: Promise<void> = ensureMeasuredImageSizes();

/**
 * Whether the cold-start measurement above has finished.
 *
 * Until it has, this module knows neither what a hash measures NOR whether the
 * partition holds it - `durableHashes` is seeded by that same pass. Admission has
 * to read this rather than infer from an empty presence set, or a cold start
 * charges every restored image zero and admits work the partition cannot hold.
 */
export function landingImageSizesHydrated(): boolean {
  return measuredSizesHydrated;
}

/**
 * Resolves when the cold-start measurement above has finished. Admission does
 * not block on it - it charges conservatively instead - but tests await it to
 * make the measured numbers deterministic.
 */
export function awaitLandingImageSizes(): Promise<void> {
  return measuredSizesHydration;
}

/**
 * Test seam for the cold-start gate. Real code never sets this - the startup
 * pass does - but a suite has to be able to stand in the window before it, and
 * that window is otherwise a race with module evaluation.
 */
export function setLandingImageSizesHydratedForTests(value: boolean): void {
  measuredSizesHydrated = value;
}

export function __resetMeasuredLandingImageSizesForTests(): void {
  measuredSizes.clear();
}

/** What one collection withheld, and the store generation it withheld it in. */
export interface LandingImageWithhold {
  readonly hashes: ReadonlyArray<string>;
  readonly since: number;
}

/**
 * A collection is about to decide on `candidates`: stop reporting the ones
 * nothing here roots as present, so from now until it settles a paste naming
 * one is stripped rather than adopted.
 */
export function withholdLandingImagePresence(
  candidates: ReadonlyArray<string>,
  rooted: ReadonlySet<string>,
): LandingImageWithhold {
  const hashes: string[] = [];
  for (const hash of candidates) {
    if (rooted.has(hash) || heldInMemory(hash)) continue;
    withheldHashes.add(hash);
    durableHashes.delete(hash);
    hashes.push(hash);
  }
  return { hashes, since: deletions };
}

/**
 * Whether a collection in flight may delete `hash`. A paste surface that
 * admits hashes it cannot check (its other byte source not loaded yet) still
 * strips these.
 */
export function landingImageWithheld(hash: string): boolean {
  return withheldHashes.has(hash);
}

/**
 * A collection settled: `collected` is gone, and the rest of what it withheld
 * is still in main, unless a clear has deleted everything since.
 */
export function settleLandingImagePresence(
  withhold: LandingImageWithhold | null,
  collected: ReadonlyArray<string>,
): void {
  const gone = new Set(collected);
  for (const hash of gone) {
    durableHashes.delete(hash);
    if (!heldInMemory(hash)) measuredSizes.delete(hash);
  }
  if (withhold === null) return;
  for (const hash of withhold.hashes) {
    withheldHashes.delete(hash);
    if (!gone.has(hash) && withhold.since === deletions) {
      durableHashes.add(hash);
    }
  }
}
