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
import { syncDirectory } from "../app/durable-file-write";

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
const IMPORTED_FILE_NAME = "imported.json";
const TEMPORARY_SUFFIX = ".tmp";
const COLLECTING_SUFFIX = ".collecting";

export interface DraftImageStoreLogger {
  info(message: string, meta: unknown): void;
  warn(message: string, meta: unknown): void;
}

export interface DraftImageStoreOptions {
  /** `<userData>/desktop-state/draft-images`. */
  readonly directory: string;
  readonly logger: DraftImageStoreLogger;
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

export interface DraftImageListing {
  readonly hash: string;
  readonly size: number;
}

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

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function assertHash(hash: unknown): asserts hash is string {
  if (typeof hash !== "string" || !HASH_PATTERN.test(hash)) {
    throw new Error("draft image hash is not a sha256 hex digest");
  }
}

/** A collection in flight: what it may delete, and which of those were since put or read. */
interface Collecting {
  readonly candidates: ReadonlySet<string>;
  readonly touched: Set<string>;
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
 * Collection: only `collect` deletes, and only a hash that no persisted row
 * names, no live window roots when polled, and nothing put or read while the
 * poll ran. Put, collection's decision and clear run one at a time.
 */
export class DraftImageStore {
  private readonly directory: string;
  private readonly logger: DraftImageStoreLogger;
  private readonly mutex = new Mutex();
  private readonly rootSources: PersistedImageRootSource[] = [];
  private loaded = false;
  /** Bumped by every clear: a collection that saw a clear decides nothing. */
  private clears = 0;
  private collecting: Collecting | null = null;

  constructor(options: DraftImageStoreOptions) {
    this.directory = options.directory;
    this.logger = options.logger;
  }

  /**
   * Creates the folder, puts back what a collection interrupted by a crash
   * had set aside, and removes unfinished writes.
   */
  async load(): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    await syncDirectory(dirname(this.directory));
    for (const name of await readdir(this.directory)) {
      const path = join(this.directory, name);
      if (name.endsWith(TEMPORARY_SUFFIX)) {
        await unlink(path).catch(() => undefined);
        continue;
      }
      if (!name.endsWith(COLLECTING_SUFFIX)) continue;
      const hash = name.slice(0, -COLLECTING_SUFFIX.length);
      if (!HASH_PATTERN.test(hash)) continue;
      // A put after the set-aside wrote the same bytes again.
      if (await this.exists(this.pathOf(hash))) {
        await unlink(path).catch(() => undefined);
        continue;
      }
      await this.restore(path, this.pathOf(hash));
    }
    await syncDirectory(this.directory);
    this.loaded = true;
  }

  /**
   * Rows in main that name images. Collection holds when any source throws.
   */
  registerPersistedImageRootSource(source: PersistedImageRootSource): void {
    this.rootSources.push(source);
  }

  async put(hash: unknown, bytes: Uint8Array): Promise<void> {
    assertHash(hash);
    if (bytes.byteLength > DRAFT_IMAGE_MAX_BYTES) {
      throw new Error("draft image is larger than the store accepts");
    }
    if (sha256Hex(bytes) !== hash) {
      throw new Error("draft image bytes do not match their hash");
    }
    this.touch(hash);
    await this.mutex.run(async () => {
      const path = this.pathOf(hash);
      if (await this.exists(path)) {
        // An earlier put may have renamed and then failed its folder sync.
        await syncDirectory(this.directory);
        return;
      }
      const temporary = `${path}.${randomBytes(6).toString("hex")}${TEMPORARY_SUFFIX}`;
      const handle = await open(temporary, "wx", 0o600);
      try {
        await handle.writeFile(bytes);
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
    });
  }

  /** The bytes for `hash`, or `null` when the store does not hold them. */
  async get(hash: unknown): Promise<Uint8Array | null> {
    assertHash(hash);
    this.touch(hash);
    const fast = await this.read(hash);
    if (fast !== null) return fast;
    // A miss can be a collection's rename in flight: wait for its decision.
    return this.mutex.run(() => this.read(hash));
  }

  async list(): Promise<readonly DraftImageListing[]> {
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

  /** The legacy IndexedDB partitions already imported. */
  async importedPartitions(): Promise<readonly string[]> {
    let raw: string;
    try {
      raw = await readFile(join(this.directory, IMPORTED_FILE_NAME), "utf8");
    } catch (error) {
      if (errorCode(error) === "ENOENT") return [];
      throw error;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter((item): item is string => typeof item === "string")
        : [];
    } catch {
      // Importing a partition again only puts bytes the store already has.
      return [];
    }
  }

  async markImported(partition: string): Promise<void> {
    await this.mutex.run(async () => {
      const imported = new Set(await this.importedPartitions());
      if (imported.has(partition)) return;
      imported.add(partition);
      const path = join(this.directory, IMPORTED_FILE_NAME);
      const temporary = `${path}.${randomBytes(6).toString("hex")}${TEMPORARY_SUFFIX}`;
      const handle = await open(temporary, "wx", 0o600);
      try {
        await handle.writeFile(JSON.stringify([...imported]), "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, path);
      await syncDirectory(this.directory);
    });
  }

  /**
   * Deletes every image and the import record ("Clear local app state").
   * Throws when an entry could not be removed; the rest are still removed.
   */
  async clear(): Promise<void> {
    this.clears += 1;
    await this.mutex.run(async () => {
      let failed = 0;
      for (const name of await readdir(this.directory)) {
        try {
          await unlink(join(this.directory, name));
        } catch (error) {
          if (errorCode(error) === "ENOENT") continue;
          failed += 1;
          this.logger.warn("[draft-images] could not delete an entry", {
            error,
          });
        }
      }
      await syncDirectory(this.directory);
      if (failed > 0) {
        throw new Error(`${failed} draft image entries could not be deleted`);
      }
    });
  }

  /**
   * Deletes the images nothing roots. Holds, deleting nothing, when the store
   * has not loaded, another collection is running, a persisted root source
   * cannot be read, or the poll could not hear from every live window.
   */
  async collect(poll: DraftImageRootPoll): Promise<DraftImageCollectOutcome> {
    if (!this.loaded) return { kind: "held", reason: "not loaded" };
    if (this.collecting !== null) return { kind: "held", reason: "busy" };
    const persisted = this.persistedRoots();
    if (persisted === null) return { kind: "held", reason: "roots unreadable" };
    const candidates = new Set<string>();
    for (const { hash } of await this.list()) {
      if (!persisted.has(hash)) candidates.add(hash);
    }
    if (candidates.size === 0) return { kind: "collected", hashes: [] };
    const collecting: Collecting = { candidates, touched: new Set() };
    const clears = this.clears;
    this.collecting = collecting;
    try {
      const answer = await poll(candidates);
      if (answer === null) return { kind: "held", reason: "poll incomplete" };
      return await this.mutex.run<DraftImageCollectOutcome>(async () => {
        if (clears !== this.clears) return { kind: "held", reason: "cleared" };
        return this.decide(collecting, answer);
      });
    } finally {
      this.collecting = null;
    }
  }

  private async decide(
    collecting: Collecting,
    answer: DraftImagePollAnswer,
  ): Promise<DraftImageCollectOutcome> {
    const persisted = this.persistedRoots();
    if (persisted === null) return { kind: "held", reason: "roots unreadable" };
    const collected: string[] = [];
    for (const hash of collecting.candidates) {
      // A document that was not asked may list what is still here: keep it all.
      if (!answer.current()) break;
      if (
        answer.rooted.has(hash) ||
        persisted.has(hash) ||
        collecting.touched.has(hash)
      ) {
        continue;
      }
      const path = this.pathOf(hash);
      const aside = `${path}${COLLECTING_SUFFIX}`;
      try {
        await rename(path, aside);
      } catch {
        continue;
      }
      // A get that arrived during the rename read it, or will wait for this
      // decision: either way it is kept.
      if (collecting.touched.has(hash)) {
        await this.restore(aside, path);
        continue;
      }
      try {
        await unlink(aside);
        collected.push(hash);
      } catch (error) {
        this.logger.warn("[draft-images] could not delete an image", {
          error,
        });
        await this.restore(aside, path);
      }
    }
    if (collected.length > 0) {
      await syncDirectory(this.directory).catch((error: unknown) => {
        this.logger.warn("[draft-images] could not sync after collection", {
          error,
        });
      });
    }
    return { kind: "collected", hashes: collected };
  }

  private async restore(aside: string, path: string): Promise<void> {
    await rename(aside, path).catch((error: unknown) => {
      // `load` puts it back at the next start.
      this.logger.warn("[draft-images] could not restore a set-aside image", {
        error,
      });
    });
  }

  private persistedRoots(): Set<string> | null {
    const roots = new Set<string>();
    try {
      for (const source of this.rootSources) {
        for (const hash of source()) roots.add(hash);
      }
    } catch (error) {
      this.logger.warn("[draft-images] persisted roots unreadable", { error });
      return null;
    }
    return roots;
  }

  private touch(hash: string): void {
    if (this.collecting?.candidates.has(hash) === true) {
      this.collecting.touched.add(hash);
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
