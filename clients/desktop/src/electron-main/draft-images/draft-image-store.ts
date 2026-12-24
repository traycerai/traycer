import { createHash, randomBytes } from "node:crypto";
import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  DraftImageList,
  DraftImageListing,
  DraftImageRead,
  DraftImageWriteOutcome,
} from "../../ipc-contracts/draft-image-types";
import { syncDirectory } from "../app/durable-file-write";
import {
  newPendingIndexWriteId,
  PENDING_INDEX_WRITE_ID,
  type PendingIndexWriteLedger,
} from "../desktop-state/pending-index-write";
import type {
  DesktopStateClock,
  DesktopStateTimer,
} from "../desktop-state/desktop-state-service";
import {
  DESKTOP_STATE_FAULT_LOG_EVERY,
  loggableError,
} from "@traycer-clients/shared/platform/desktop-state-fault";

/**
 * The folder, inside `<userData>/desktop-state`, holding the bytes of the
 * images landing, composer and bot drafts name by hash. Main owns it, so the
 * bytes outlive Chromium's storage the way the drafts naming them do.
 */
export const DRAFT_IMAGES_DIRECTORY_NAME = "draft-images";

/**
 * The largest image put accepts: the whole landing image budget, above every
 * ceiling a renderer or a legacy IndexedDB partition can hold one at.
 */
export const DRAFT_IMAGE_MAX_BYTES = 64 * 1024 * 1024;

const HASH_PATTERN = /^[0-9a-f]{64}$/;
const HASHES_IN_TEXT = /[0-9a-f]{64}/g;
/** `{ legacyPinned }`: the legacy partitions' images kept until their drafts are decided. */
const IMPORTED_FILE_NAME = "imported.json";
/** `{ cutoff }`: the last global clear cutoff whose images are all deleted. */
const CLEARED_FILE_NAME = "cleared.json";
const TEMPORARY_SUFFIX = ".tmp";
const COLLECTING_SUFFIX = ".collecting";
const RETRY_BASE_MS = 250;
const RETRY_MAX_MS = 5_000;

export interface DraftImageStoreLogger {
  info(message: string, meta: unknown): void;
  warn(message: string, meta: unknown): void;
}

/** The import ledger's clear state, as `DesktopStateService.clearFence` answers it. */
export interface DraftImageClearFence {
  /** The live clear revision: a write begun under another began before a clear. */
  readonly revision: number;
  readonly generation: number;
  /** The generation of the last global clear; `0` when there never was one. */
  readonly cutoff: number;
  /**
   * The cutoff when a build whose image store follows the ledger first read
   * it: a clear past it owes a deletion, though no record of one is here.
   */
  readonly imagesFrom: number;
}

/** What the store needs from `DesktopStateService`. */
export interface DraftImageLedger extends PendingIndexWriteLedger {
  /** `null` until the ledger is read, and while it is blocked. */
  clearFence(): DraftImageClearFence | null;
  /** Until then the ledger's cutoff may be lost, and what it deleted with it. */
  indexSaved(): boolean;
  /**
   * `held`: a legacy source this launch could not be read whole, so any
   * image may still be named. `pinLegacy`: the families that name legacy
   * images are not all decided, so the pinned ones stay.
   */
  legacyImageCollection(): {
    readonly held: boolean;
    readonly pinLegacy: boolean;
  };
  onChange(listener: (change: { readonly kind: string }) => void): () => void;
}

export interface DraftImageStoreOptions {
  /** `<userData>/desktop-state/draft-images`. */
  readonly directory: string;
  readonly logger: DraftImageStoreLogger;
  readonly ledger: DraftImageLedger;
  readonly clock: DesktopStateClock;
}

/** Every hash a persisted row names. Throws when the rows cannot be read. */
export type PersistedImageRootSource = () => Iterable<string>;

/**
 * What every live window answered: the candidates any of them roots, and
 * whether the windows asked are still all the documents there are.
 */
export interface DraftImagePollAnswer {
  readonly rooted: ReadonlySet<string>;
  /** `false` once a window opened, closed, reloaded or crashed since the poll. */
  current(): boolean;
}

/**
 * Asks every live window which of `candidates` it roots. `null` when any
 * window could not answer: nothing is collected then.
 */
export type DraftImageRootPoll = (
  candidates: ReadonlySet<string>,
) => Promise<DraftImagePollAnswer | null>;

export type DraftImageCollectOutcome =
  | { readonly kind: "collected"; readonly hashes: readonly string[] }
  | { readonly kind: "held"; readonly reason: string };

/** Every 64-hex run in `value`'s strings, at any depth. */
export function hexHashesIn(value: unknown, into: Set<string>): void {
  if (typeof value === "string") {
    for (const match of value.matchAll(HASHES_IN_TEXT)) into.add(match[0]);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) hexHashesIn(item, into);
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      hexHashesIn(key, into);
      hexHashesIn(item, into);
    }
  }
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error
    ? String(error.code)
    : undefined;
}

interface PendingImage {
  readonly hash: string;
  readonly marker: string;
}

function parsePendingImage(name: string): PendingImage | null {
  const hash = name.slice(0, 64);
  const marker = name.slice(65);
  return name[64] === "." &&
    HASH_PATTERN.test(hash) &&
    PENDING_INDEX_WRITE_ID.test(marker)
    ? { hash, marker }
    : null;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function assertHash(hash: unknown): asserts hash is string {
  if (typeof hash !== "string" || !HASH_PATTERN.test(hash)) {
    throw new Error("draft image hash is not a sha256 hex digest");
  }
}

/**
 * A collection in flight: what it may delete, `null` while it is still
 * listing, and which hashes were put or read since it began.
 */
interface Collecting {
  candidates: ReadonlySet<string> | null;
  readonly touched: Set<string>;
}

interface Waiter {
  readonly resolve: () => void;
  /** Set for a caller told of a failed cleanup; others wait for its retry. */
  readonly reject: ((error: unknown) => void) | null;
}

class Mutex {
  private tail: Promise<void> = Promise.resolve();

  run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

/**
 * Content-addressed draft image bytes, one file per sha256.
 *
 * Writes: a put acknowledges only once its file is fsynced, renamed into
 * place and the folder synced, so a row a renderer writes after the put
 * resolves always names bytes that survive a crash.
 *
 * Clear: every image belongs to the drafts a global clear removes. Once the
 * ledger accepts one, every image, the import record and anything set aside
 * is deleted, and only then is the clear's cutoff saved in `cleared.json`.
 * Until the saved cutoff is the ledger's, nothing is served, written,
 * imported or collected: every operation waits, and the deletion is retried
 * until it succeeds, at the next start too. A write carries the clear
 * revision it began under and is refused once a clear has overtaken it.
 *
 * Collection: only `collect` deletes, one pass at a time, and only a hash
 * that no persisted row names, no live window roots when polled, and nothing
 * put or read since the pass began or still being written when it began.
 * Every operation's decision runs one at a
 * time, behind the clear.
 */
export class DraftImageStore {
  private readonly directory: string;
  private readonly logger: DraftImageStoreLogger;
  private readonly ledger: DraftImageLedger;
  private readonly clock: DesktopStateClock;
  private readonly mutex = new Mutex();
  private readonly rootSources: PersistedImageRootSource[] = [];
  private loaded = false;
  /**
   * The cutoff `cleared.json` holds; `null` without a usable file and until
   * the folder is read.
   */
  private savedCutoff: number | null = null;
  /**
   * The images the legacy partitions' import put, kept while a draft an
   * earlier build kept could still name them; `null` while unread.
   */
  private legacyPinned: ReadonlySet<string> | null = null;
  /** Bumped by every clear's deletion: a collection that saw one decides nothing. */
  private clears = 0;
  private collecting: Collecting | null = null;
  private readonly waiters: Waiter[] = [];
  private readonly indexWriteId = newPendingIndexWriteId();
  private readonly pendingImages = new Map<string, PendingImage>();
  private savedIndexWriteId = false;
  private readonly stopClearNames: (() => void) | undefined;
  private readonly stopClearNumbers: (() => void) | undefined;
  private reconciling = false;
  private retry: DesktopStateTimer | null = null;
  private retryAttempt = 0;
  private rootFailures = 0;
  private collectionFailures = 0;
  private collectionSyncOwed = false;
  private readonly collectionRestores = new Set<string>();
  private readonly stopLedger: () => void;

  constructor(options: DraftImageStoreOptions) {
    this.directory = options.directory;
    this.logger = options.logger;
    this.ledger = options.ledger;
    this.clock = options.clock;
    this.stopClearNames = options.ledger.removeOnClear?.(() => [
      this.indexWriteId,
    ]);
    this.stopClearNumbers = options.ledger.countClearNumbers?.(
      async () => (await this.readSavedCutoff()) ?? 0,
    );
    // In the accepting turn, before any later call can queue ahead of it.
    this.stopLedger = options.ledger.onChange((change) => {
      if (change.kind === "cleared" || change.kind === "ledger-ready") {
        this.reconcile();
      }
    });
  }

  /**
   * Creates the folder, puts back what a collection interrupted by a crash
   * had set aside, removes unfinished writes, and finishes a clear's deletion
   * a crash or a failure left owed.
   */
  async load(): Promise<void> {
    await this.mutex.run(() => this.loadFolder());
    this.reconcile();
  }

  dispose(): void {
    this.stopLedger();
    this.stopClearNames?.();
    this.stopClearNumbers?.();
    this.retry?.cancel();
    this.retry = null;
  }

  /**
   * Resolves once every image a clear the ledger accepted is deleted.
   * Rejects when this attempt fails; the deletion is retried regardless.
   */
  clearCompleted(): Promise<void> {
    if (this.reconciled()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
      this.reconcile();
    });
  }

  /**
   * Rows in main that name images. Collection holds when any source throws.
   */
  registerPersistedImageRootSource(source: PersistedImageRootSource): void {
    this.rootSources.push(source);
  }

  async put(
    hash: unknown,
    bytes: Uint8Array,
    clearRevision: number,
  ): Promise<DraftImageWriteOutcome> {
    assertHash(hash);
    if (bytes.byteLength > DRAFT_IMAGE_MAX_BYTES) {
      throw new Error("draft image is larger than the store accepts");
    }
    if (sha256Hex(bytes) !== hash) {
      throw new Error("draft image bytes do not match their hash");
    }
    if (this.ledger.unreadIndexRevision?.() != null) {
      const hold = await this.mutex.run(() =>
        this.putBeforeIndexReads(hash, bytes, clearRevision),
      );
      if (hold !== null) return hold;
    }
    // At once, for a pass deciding now; in this put's turn, for a pass that
    // claimed while it waited; and once stored, for a pass that claimed while
    // it wrote, whose listing may already show the file.
    this.touch(hash);
    return this.serialized(async (fence) => {
      this.touch(hash);
      if (clearRevision !== fence.revision) {
        return { kind: "fenced", revision: fence.revision };
      }
      const path = this.pathOf(hash);
      if (await this.exists(path)) {
        // An earlier put may have renamed and then failed its folder sync.
        await syncDirectory(this.directory);
      } else {
        await this.writeDurably(path, bytes);
      }
      this.touch(hash);
      return { kind: "stored" };
    });
  }

  private async putBeforeIndexReads(
    hash: string,
    bytes: Uint8Array,
    clearRevision: number,
  ): Promise<DraftImageWriteOutcome | null> {
    const unreadRevision = this.ledger.unreadIndexRevision?.();
    if (unreadRevision == null) return null;
    if (clearRevision !== unreadRevision)
      return { kind: "fenced", revision: unreadRevision };
    await this.loadFolder();
    if (!this.savedIndexWriteId) {
      if (this.ledger.savePendingIndexWrite === undefined)
        throw new Error("cannot mark pending draft images");
      await this.ledger.savePendingIndexWrite(this.indexWriteId);
      this.savedIndexWriteId = true;
    }
    const name = `${hash}.${this.indexWriteId}`;
    this.pendingImages.set(name, { hash, marker: this.indexWriteId });
    const path = join(this.directory, name);
    if (await this.exists(path)) await syncDirectory(this.directory);
    else await this.writeDurably(path, bytes);
    const revision = this.ledger.clearFence()?.revision;
    return revision !== undefined && revision !== clearRevision
      ? { kind: "fenced", revision }
      : { kind: "buffered" };
  }

  /**
   * `hash`'s bytes and the clear revision they were read under; `bytes:
   * null` when the store does not hold them. A read a clear overtook is read
   * again once that clear's images are deleted.
   */
  async get(hash: unknown): Promise<DraftImageRead> {
    assertHash(hash);
    const unreadRevision = this.ledger.unreadIndexRevision?.();
    if (unreadRevision != null) {
      const bytes = await this.read(`${hash}.${this.indexWriteId}`);
      if (
        bytes !== null &&
        this.ledger.unreadIndexRevision?.() === unreadRevision
      )
        return { revision: unreadRevision, bytes, buffered: true };
    }
    // At once, for a pass deciding now, and again before each read, for a
    // pass that claimed while this one waited.
    this.touch(hash);
    for (;;) {
      await this.ready();
      const fence = this.ledger.clearFence();
      const clears = this.clears;
      this.touch(hash);
      const fast = fence === null ? null : await this.read(hash);
      if (fast !== null && fence !== null && this.stillServing(fence, clears)) {
        return { revision: fence.revision, bytes: fast };
      }
      // A miss can be a collection's rename in flight: wait for its decision.
      const settled = await this.serialized(async (current) => {
        this.touch(hash);
        const bytes = await this.read(hash);
        return this.ledger.clearFence()?.revision === current.revision
          ? { revision: current.revision, bytes }
          : null;
      });
      if (settled !== null) return settled;
    }
  }

  /** No clear was accepted or deleted since `fence` was read, `clears` deletions ago. */
  private stillServing(fence: DraftImageClearFence, clears: number): boolean {
    return (
      clears === this.clears &&
      this.reconciled() &&
      this.ledger.clearFence()?.revision === fence.revision
    );
  }

  list(): Promise<DraftImageList> {
    return this.serialized(async (fence) => ({
      revision: fence.revision,
      images: await this.listFolder(),
    }));
  }

  private async listFolder(): Promise<readonly DraftImageListing[]> {
    const listed: DraftImageListing[] = [];
    for (const name of await readdir(this.directory)) {
      if (!HASH_PATTERN.test(name)) continue;
      try {
        const info = await stat(join(this.directory, name));
        listed.push({ hash: name, size: info.size });
      } catch (error) {
        if (errorCode(error) !== "ENOENT") throw error;
      }
    }
    return listed;
  }

  /**
   * The images legacy's import put: kept, whatever roots them, while the
   * drafts or the stash an earlier build kept are undecided. Pinning again
   * changes nothing. Resolves once the pins are on disk; refused at once
   * while the store is not ready, so a recovery never waits on it.
   */
  pinLegacy(hashes: readonly string[]): Promise<void> {
    for (const hash of hashes) assertHash(hash);
    return this.legacyTurn(() => this.writePins(hashes));
  }

  /**
   * Before the images' import is staged: pins `hashes` when the store holds
   * every one, in the turn a collection decides in, so none it pinned is
   * collected after. Answers `false`, pinning nothing, when one is missing:
   * a collection took it since its put, and the source keeps it.
   */
  pinPresent(hashes: readonly string[]): Promise<boolean> {
    for (const hash of hashes) assertHash(hash);
    return this.legacyTurn(async () => {
      for (const hash of hashes) {
        if (!(await this.exists(this.pathOf(hash)))) return false;
      }
      await this.writePins(hashes);
      return true;
    });
  }

  private async writePins(hashes: readonly string[]): Promise<void> {
    const pinned = this.legacyPinned ?? (await this.readLegacyPinned());
    if (hashes.every((hash) => pinned.has(hash))) {
      this.legacyPinned = pinned;
      return;
    }
    const next = new Set([...pinned, ...hashes]);
    await this.writeDurably(
      join(this.directory, IMPORTED_FILE_NAME),
      JSON.stringify({ legacyPinned: [...next] }),
    );
    this.legacyPinned = next;
  }

  /** Throws when the file is there and cannot be read. */
  private async readLegacyPinned(): Promise<ReadonlySet<string>> {
    let raw: string;
    try {
      raw = await readFile(join(this.directory, IMPORTED_FILE_NAME), "utf8");
    } catch (error) {
      if (errorCode(error) === "ENOENT") return new Set();
      throw error;
    }
    const parsed: unknown = JSON.parse(raw);
    const pinned =
      parsed !== null && typeof parsed === "object" && "legacyPinned" in parsed
        ? parsed.legacyPinned
        : null;
    if (!Array.isArray(pinned)) throw new Error("imported.json is unreadable");
    return new Set(
      pinned.filter(
        (hash): hash is string =>
          typeof hash === "string" && HASH_PATTERN.test(hash),
      ),
    );
  }

  /**
   * Deletes the images nothing roots. Holds, deleting nothing, while a
   * clear's deletion is owed or a clear overtook the poll, another collection
   * is running, a persisted root source cannot be read, or the poll could not
   * hear from every live window. The poll runs outside the store's turn, so
   * it never holds a clear back.
   */
  async collect(poll: DraftImageRootPoll): Promise<DraftImageCollectOutcome> {
    if (this.ledger.clearFence() === null) {
      return { kind: "held", reason: "ledger unread" };
    }
    if (!this.reconciled()) return { kind: "held", reason: "clear owed" };
    if (this.collecting !== null) return { kind: "held", reason: "busy" };
    if (this.ledger.legacyImageCollection().held) {
      return { kind: "held", reason: "legacy source unreadable" };
    }
    const persisted = this.persistedRoots();
    if (persisted === null) return { kind: "held", reason: "roots unreadable" };
    const clears = this.clears;
    const revision = this.ledger.clearFence()?.revision;
    // Claimed before the first await and held until this pass has decided:
    // no other pass starts meanwhile, and every put or read from here on is
    // this pass's to see.
    const collecting: Collecting = { candidates: null, touched: new Set() };
    this.collecting = collecting;
    try {
      const candidates = new Set<string>();
      for (const { hash } of await this.listFolder()) {
        if (!persisted.has(hash)) candidates.add(hash);
      }
      collecting.candidates = candidates;
      const answer = candidates.size === 0 ? null : await poll(candidates);
      if (candidates.size > 0 && answer === null)
        return { kind: "held", reason: "poll incomplete" };
      return await this.mutex.run<DraftImageCollectOutcome>(async () => {
        if (
          clears !== this.clears ||
          !this.reconciled() ||
          this.ledger.clearFence()?.revision !== revision
        ) {
          return { kind: "held", reason: "cleared" };
        }
        let failure: { error: unknown } | null = null;
        for (const hash of this.collectionRestores) {
          const fault = await this.restore(hash);
          failure ??= fault;
        }
        return answer === null
          ? this.finishCollection([], failure)
          : this.decide(collecting, candidates, answer, failure);
      });
    } finally {
      this.collecting = null;
    }
  }

  private async decide(
    collecting: Collecting,
    candidates: ReadonlySet<string>,
    answer: DraftImagePollAnswer,
    restoreFailure: { error: unknown } | null,
  ): Promise<DraftImageCollectOutcome> {
    if (this.ledger.legacyImageCollection().held) {
      return { kind: "held", reason: "legacy source unreadable" };
    }
    const persisted = this.persistedRoots();
    if (persisted === null) return { kind: "held", reason: "roots unreadable" };
    const collected: string[] = [];
    let failure = restoreFailure;
    for (const hash of candidates) {
      // A document that was not asked may list what is still here: keep it all.
      if (!answer.current()) break;
      if (
        answer.rooted.has(hash) ||
        persisted.has(hash) ||
        collecting.touched.has(hash) ||
        this.collectionRestores.has(hash)
      ) {
        continue;
      }
      const path = this.pathOf(hash);
      const aside = `${path}${COLLECTING_SUFFIX}`;
      try {
        await rename(path, aside);
      } catch (error) {
        if (errorCode(error) !== "ENOENT") failure ??= { error };
        continue;
      }
      // A get or put that arrived during the rename read it, or will wait
      // for this decision: either way it is kept. A document that appeared
      // during it may root it, so it is kept, and nothing more is decided.
      const current = answer.current();
      if (collecting.touched.has(hash) || !current) {
        const fault = await this.restore(hash);
        failure ??= fault;
        if (!current) break;
        continue;
      }
      try {
        await unlink(aside);
        collected.push(hash);
      } catch (error) {
        const restoreFault = await this.restore(hash);
        failure ??= restoreFault ?? { error };
      }
    }
    return this.finishCollection(collected, failure);
  }

  private async finishCollection(
    collected: readonly string[],
    failure: { error: unknown } | null,
  ): Promise<DraftImageCollectOutcome> {
    let fault = failure;
    if (collected.length > 0 || this.collectionSyncOwed) {
      try {
        await syncDirectory(this.directory);
        this.collectionSyncOwed = false;
      } catch (error) {
        this.collectionSyncOwed = true;
        fault ??= { error };
      }
    }
    if (fault !== null) {
      const retries = this.collectionFailures;
      this.collectionFailures += 1;
      if (retries === 0)
        this.logger.warn("[draft-images] could not finish collection", {
          error: loggableError(fault.error),
        });
      else if (retries % DESKTOP_STATE_FAULT_LOG_EVERY === 0)
        this.logger.warn("[draft-images] collection fault still held", {
          retries,
          error: loggableError(fault.error),
        });
    } else if (this.collectionFailures > 0) {
      this.collectionFailures = 0;
      this.logger.info("[draft-images] collection recovered", null);
    }
    return { kind: "collected", hashes: collected };
  }

  /**
   * Runs `work` in the store's turn once every image of the clears the ledger
   * accepted is deleted, with the fence it was judged against.
   */
  private async serialized<T>(
    work: (fence: DraftImageClearFence) => Promise<T>,
  ): Promise<T> {
    for (;;) {
      await this.ready();
      const done = await this.mutex.run(async () => {
        const fence = this.ledger.clearFence();
        // A clear accepted while this waited for its turn is deleted first.
        if (fence === null || !this.reconciled()) return null;
        return { value: await work(fence) };
      });
      if (done !== null) return done.value;
    }
  }

  /**
   * `work` in the store's turn, or refused: one readiness attempt, so a
   * folder that keeps failing never holds the caller.
   */
  private async legacyTurn<T>(work: () => Promise<T>): Promise<T> {
    await this.readyOrRefuse();
    const done = await this.mutex.run(async () =>
      this.reconciled() ? { value: await work() } : null,
    );
    if (done === null) throw new Error("a clear's image deletion is owed");
    return done.value;
  }

  private reconciled(): boolean {
    const fence = this.ledger.clearFence();
    return (
      this.loaded &&
      fence !== null &&
      this.savedCutoff === fence.cutoff &&
      this.pendingImages.size === 0
    );
  }

  private ready(): Promise<void> {
    if (this.reconciled()) return Promise.resolve();
    return new Promise((resolve) => {
      this.waiters.push({ resolve, reject: null });
      this.reconcile();
    });
  }

  /** Rejects when this attempt to get ready fails, or one already failed and waits for its retry. */
  private readyOrRefuse(): Promise<void> {
    if (this.reconciled()) return Promise.resolve();
    if (this.ledger.clearFence() === null || this.retry !== null) {
      return Promise.reject(new Error("draft images are not ready"));
    }
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
      this.reconcile();
    });
  }

  /**
   * Starts the deletion a clear owes, unless one is running or waiting for
   * its retry. An unread ledger waits for "ledger-ready".
   */
  private reconcile(): void {
    if (this.reconciling || this.retry !== null) return;
    if (this.ledger.clearFence() === null) return;
    if (this.reconciled()) {
      this.releaseWaiters();
      return;
    }
    this.reconciling = true;
    void this.mutex
      .run(async () => {
        await this.reconcileInTurn();
        await this.reconcilePendingImages();
      })
      .then(
        () => {
          this.reconciling = false;
          if (this.retryAttempt > 0)
            this.logger.info("[draft-images] image store reconciled", null);
          this.retryAttempt = 0;
          this.releaseWaiters();
        },
        (error: unknown) => {
          this.reconciling = false;
          if (this.retryAttempt === 0)
            this.logger.warn(
              "[draft-images] could not reconcile the image store; retrying",
              { error: loggableError(error) },
            );
          else if (this.retryAttempt % DESKTOP_STATE_FAULT_LOG_EVERY === 0)
            this.logger.warn(
              "[draft-images] image store reconciliation still held",
              {
                retries: this.retryAttempt,
                error: loggableError(error),
              },
            );
          for (let index = this.waiters.length - 1; index >= 0; index -= 1) {
            const waiter = this.waiters[index];
            if (waiter === undefined || waiter.reject === null) continue;
            this.waiters.splice(index, 1);
            waiter.reject(error);
          }
          const delay = Math.min(
            RETRY_MAX_MS,
            RETRY_BASE_MS * 2 ** Math.min(this.retryAttempt, 5),
          );
          this.retryAttempt += 1;
          this.retry = this.clock.schedule(delay, () => {
            this.retry = null;
            this.reconcile();
          });
        },
      );
  }

  private releaseWaiters(): void {
    // A clear accepted during the deletion owes another.
    if (!this.reconciled()) {
      this.reconcile();
      return;
    }
    for (const waiter of this.waiters.splice(0)) waiter.resolve();
  }

  private async reconcileInTurn(): Promise<void> {
    if (!this.loaded) await this.loadFolder();
    const fence = this.ledger.clearFence();
    if (fence === null || this.savedCutoff === fence.cutoff) return;
    if (
      fence.cutoff === fence.imagesFrom &&
      (this.savedCutoff === null || this.savedCutoff > fence.cutoff)
    ) {
      // An earlier build's folder, or a ledger built again from the saved
      // files, which knows no clear; and none since. Whatever is here
      // outlived every clear made until then, a post-Clear paste included.
      // Collection takes what no draft names.
      await this.saveCutoff(fence.cutoff);
      return;
    }
    if (!this.ledger.indexSaved())
      throw new Error("the clear's cutoff is not saved yet");
    this.clears += 1;
    let failure: { readonly error: unknown } | null = null;
    for (const name of await readdir(this.directory)) {
      if (name === CLEARED_FILE_NAME || parsePendingImage(name) !== null)
        continue;
      try {
        await unlink(join(this.directory, name));
      } catch (error) {
        if (errorCode(error) === "ENOENT") continue;
        failure ??= { error };
      }
    }
    await syncDirectory(this.directory);
    if (failure !== null) throw failure.error;
    // The clear retired every legacy family: nothing is pinned for them.
    this.legacyPinned = new Set();
    await this.saveCutoff(fence.cutoff);
    this.collectionRestores.clear();
    this.collectionSyncOwed = false;
  }

  private async reconcilePendingImages(): Promise<void> {
    for (const [name, { hash, marker }] of this.pendingImages) {
      const fence = this.ledger.clearFence();
      if (fence === null || this.savedCutoff !== fence.cutoff) return;
      const path = join(this.directory, name);
      try {
        if (this.ledger.indexWriteWasCleared?.(marker) === false)
          await rename(path, this.pathOf(hash));
        else await unlink(path);
      } catch (error) {
        if (errorCode(error) !== "ENOENT") throw error;
      }
      // If only the directory sync failed, a retry proves the same rename.
      await syncDirectory(this.directory);
      if (
        ![...this.pendingImages].some(
          ([other, entry]) => other !== name && entry.marker === marker,
        )
      )
        await this.ledger.removePendingIndexWrite?.(marker);
      this.pendingImages.delete(name);
    }
  }

  private async saveCutoff(cutoff: number): Promise<void> {
    await this.writeDurably(
      join(this.directory, CLEARED_FILE_NAME),
      JSON.stringify({ cutoff }),
    );
    this.savedCutoff = cutoff;
  }

  private async loadFolder(): Promise<void> {
    if (this.loaded) return;
    await mkdir(this.directory, { recursive: true });
    await syncDirectory(dirname(this.directory));
    for (const name of await readdir(this.directory)) {
      const path = join(this.directory, name);
      if (name.endsWith(TEMPORARY_SUFFIX)) {
        await unlink(path).catch(() => undefined);
        continue;
      }
      const pending = parsePendingImage(name);
      if (pending !== null) {
        this.pendingImages.set(name, pending);
        continue;
      }
      if (!name.endsWith(COLLECTING_SUFFIX)) continue;
      const hash = name.slice(0, -COLLECTING_SUFFIX.length);
      if (!HASH_PATTERN.test(hash)) continue;
      const fault = await this.restore(hash);
      if (fault !== null)
        this.logger.warn("[draft-images] could not restore a set-aside image", {
          error: loggableError(fault.error),
        });
    }
    await syncDirectory(this.directory);
    this.collectionSyncOwed = false;
    this.savedCutoff = await this.readSavedCutoff();
    this.legacyPinned = await this.readLegacyPinned().catch(
      (error: unknown) => {
        this.logger.warn("[draft-images] could not read the legacy pins", {
          error: loggableError(error),
        });
        return null;
      },
    );
    this.loaded = true;
  }

  /** `null` without a file, and with one that cannot be parsed. */
  private async readSavedCutoff(): Promise<number | null> {
    let raw: string;
    try {
      raw = await readFile(join(this.directory, CLEARED_FILE_NAME), "utf8");
    } catch (error) {
      if (errorCode(error) === "ENOENT") return null;
      throw error;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (
        parsed !== null &&
        typeof parsed === "object" &&
        "cutoff" in parsed &&
        typeof parsed.cutoff === "number"
      ) {
        return parsed.cutoff;
      }
    } catch {
      // Unparseable: the ledger alone says whether a clear is owed.
    }
    return null;
  }

  /** Writes `contents` to a temporary file, syncs it, renames it to `path`, syncs the folder. */
  private async writeDurably(
    path: string,
    contents: Uint8Array | string,
  ): Promise<void> {
    const temporary = `${path}.${randomBytes(6).toString("hex")}${TEMPORARY_SUFFIX}`;
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(contents);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await rename(temporary, path);
    } catch (error) {
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
    await syncDirectory(this.directory);
  }

  private async restore(hash: string): Promise<{ error: unknown } | null> {
    const path = this.pathOf(hash);
    const aside = `${path}${COLLECTING_SUFFIX}`;
    try {
      // A put may already have replaced the set-aside with the same bytes.
      if (await this.exists(path)) await unlink(aside);
      else await rename(aside, path);
      this.collectionSyncOwed = true;
    } catch (error) {
      if (errorCode(error) !== "ENOENT") {
        this.collectionRestores.add(hash);
        return { error };
      }
    }
    this.collectionRestores.delete(hash);
    return null;
  }

  private persistedRoots(): Set<string> | null {
    const roots = new Set<string>();
    if (this.ledger.legacyImageCollection().pinLegacy) {
      if (this.legacyPinned === null) return null;
      for (const hash of this.legacyPinned) roots.add(hash);
    }
    try {
      for (const source of this.rootSources) {
        for (const hash of source()) roots.add(hash);
      }
    } catch (error) {
      const retries = this.rootFailures;
      this.rootFailures += 1;
      if (retries === 0)
        this.logger.warn("[draft-images] persisted roots unreadable", {
          error: loggableError(error),
        });
      else if (retries % DESKTOP_STATE_FAULT_LOG_EVERY === 0)
        this.logger.warn("[draft-images] persisted roots still unreadable", {
          retries,
          error: loggableError(error),
        });
      return null;
    }
    if (this.rootFailures > 0) {
      this.rootFailures = 0;
      this.logger.info("[draft-images] persisted roots readable again", null);
    }
    return roots;
  }

  private touch(hash: string): void {
    const collecting = this.collecting;
    if (collecting === null) return;
    // While it lists, any hash may become a candidate.
    if (collecting.candidates === null || collecting.candidates.has(hash)) {
      collecting.touched.add(hash);
    }
  }

  private async read(hash: string): Promise<Uint8Array | null> {
    try {
      return await readFile(this.pathOf(hash));
    } catch (error) {
      if (errorCode(error) === "ENOENT") return null;
      throw error;
    }
  }

  private async exists(path: string): Promise<boolean> {
    try {
      await stat(path);
      return true;
    } catch (error) {
      if (errorCode(error) === "ENOENT") return false;
      throw error;
    }
  }

  private pathOf(hash: string): string {
    return join(this.directory, hash);
  }
}
