import {
  EPIC_READ_ARTIFACT_OBJECT_RANGE_MAX_BYTES,
  EPIC_READ_ARTIFACT_OBJECT_TEXT_MAX_BYTES,
  type EpicReadArtifactObjectResponse,
} from "@traycer/protocol/host/epic/artifact-objects";
import {
  ARTIFACT_OBJECT_SPAN_BYTES,
  sandboxArtifactRepresentationId,
} from "@traycer-clients/shared/platform/sandbox-artifacts";
import { canImageStillCome } from "@/lib/attachments/can-image-still-come";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { appLogger, describeLogError } from "@/lib/logger";
import { isArtifactPath } from "./artifact-address";
import {
  buildArtifactDocument,
  buildMissingPageDocument,
  buildUnreachablePageDocument,
  isPlainHtmlPage,
  type ArtifactDocumentOptions,
} from "./artifact-document";
import {
  artifactPagePaths,
  resolveManifestPath,
  type ArtifactManifest,
  type ArtifactManifestEntry,
} from "./artifact-manifest";

export type ArtifactReadSpanResult =
  | {
      readonly bytes: Uint8Array;
      readonly totalBytes: number;
      readonly mediaType: string;
    }
  | { readonly unavailable: string; readonly final?: true };

export type ArtifactReadSpan = (
  sha256: string,
  offset: number,
  length: number,
  signal: AbortSignal,
) => Promise<ArtifactReadSpanResult>;

const readSpanFences = new WeakMap<
  ArtifactReadSpan,
  (sha256: string) => boolean
>();

/**
 * Fences what a server serves from `readSpan`'s objects: bytes it read
 * through it, or keeps from such a read, are handed to the shell only while
 * `isCurrent` holds for their object, checked before they are served and
 * again at the hand-off.
 */
export function fenceArtifactReadSpan(
  readSpan: ArtifactReadSpan,
  isCurrent: (sha256: string) => boolean,
): ArtifactReadSpan {
  readSpanFences.set(readSpan, isCurrent);
  return readSpan;
}

/** The fence `readSpan` was registered under, if any. */
export function artifactReadSpanFence(
  readSpan: ArtifactReadSpan,
): ((sha256: string) => boolean) | null {
  return readSpanFences.get(readSpan) ?? null;
}

interface BoundOutsideReference {
  readonly entry: ArtifactManifestEntry;
  readonly readSpan: ArtifactReadSpan;
  readonly authorityKey: string;
  readonly isCurrent: () => boolean;
}

interface BoundMissingReference {
  readonly kind: "missing";
  readonly isCurrent: () => boolean;
}

export type ArtifactOutsideReference =
  | BoundMissingReference
  | ArtifactManifestEntry
  | BoundOutsideReference
  | "unavailable"
  | null;

export type ArtifactOutsideReferenceResolver = (
  path: string,
  signal: AbortSignal,
) => ArtifactOutsideReference | Promise<ArtifactOutsideReference>;

export interface ArtifactServerOptions {
  /** Shared only by mounts of the same pending page. */
  readonly warned?: Map<string, Set<string>>;
  /** Folder relative to the artifacts tree root; empty for its root artifact. */
  readonly treePath: string;
  readonly manifest: ArtifactManifest;
  readonly readSpan: ArtifactReadSpan;
  readonly document: ArtifactDocumentOptions;
  readonly resolveOutsideReference?: ArtifactOutsideReferenceResolver;
  /**
   * A file of the artifact's own folder that the page asked for and did not
   * get, by its path there. The entry is null when the manifest has none.
   */
  readonly onFileUnavailable?: (
    path: string,
    entry: ArtifactManifestEntry | null,
  ) => void;
  /** A board loading behind another has no page navigation port. */
  readonly onBoardReadFailed?: (
    path: string,
    failure: "failing" | "unreachable",
  ) => void;
}

export interface ArtifactServeRequest {
  /** Full decoded request path relative to the artifacts tree root. */
  readonly path: string;
  readonly offset: number;
  readonly length: number;
  readonly signal: AbortSignal;
}

export type ArtifactServeResult = (
  | {
      readonly kind: "bytes";
      readonly bytes: Uint8Array;
      readonly offset: number;
      readonly totalBytes: number;
      readonly mediaType: string;
      readonly representationId: string;
    }
  | {
      readonly kind: "unavailable";
      readonly reason: string;
      readonly status: 404 | 503;
    }
) & {
  /** Renderer-only authority check before handing a reply to the shell. */
  readonly isCurrent?: () => boolean;
};

type Unavailable = Extract<ArtifactServeResult, { kind: "unavailable" }>;

interface ResolvedFile {
  readonly page?: string;
  readonly entry: ArtifactManifestEntry;
  readonly compose: boolean;
  readonly bound: BoundOutsideReference | null;
}

type FileLookup = ResolvedFile | BoundMissingReference | "unavailable" | null;

function outsideFile(reference: ArtifactOutsideReference): FileLookup {
  if (reference === null || reference === "unavailable" || "kind" in reference)
    return reference;
  return "entry" in reference
    ? { entry: reference.entry, compose: false, bound: reference }
    : { entry: reference, compose: false, bound: null };
}

interface CachedBytes {
  readonly kind: "block" | "document";
  readonly sha256: string;
  readonly sourceSize: number;
  readonly bytes: Uint8Array;
}

type ReadResult = CachedBytes | Unavailable;

const CACHE_MAX_BYTES = 64 * 1024 * 1024;
// Empty and tiny objects still retain map entries, keys and byte-array objects.
const CACHE_MAX_ENTRIES = 1024;
/** One host read; a reply to the shell is assembled from as many as it spans. */
const BLOCK_BYTES = ARTIFACT_OBJECT_SPAN_BYTES;
/**
 * The most one reply carries. The phone shells still ask for spans this
 * large and reject a shorter one, so the cap stays at the host's range
 * ceiling even though each underlying read is a smaller block.
 */
const REPLY_MAX_BYTES = EPIC_READ_ARTIFACT_OBJECT_RANGE_MAX_BYTES;
/** Captured versions must not fill missing paths from the live artifacts tree. */
export const NO_OUTSIDE_REFERENCE: ArtifactOutsideReferenceResolver = () =>
  null;

function unavailable(reason: string, status: 404 | 503): Unavailable {
  return { kind: "unavailable", reason, status };
}

/** Kept apart from the host's own `missing`, which may end by itself. */
const READER_REFUSED = "refused";

function failedRead(error: unknown, document: boolean): Unavailable {
  // Only a refusal of this reader ends a page. Any other error says that the
  // host couldn't tell, or that nobody could ask it.
  if (document && error instanceof HostRpcError && !canImageStillCome(error))
    return unavailable(READER_REFUSED, 404);
  return unavailable("failed", 503);
}

/** Whether asking again can bring a document that a read did not. */
function isStillToCome(
  answer: Unavailable,
  entry: ArtifactManifestEntry,
): boolean {
  return (
    answer.reason !== READER_REFUSED &&
    answer.reason !== "document-too-large" &&
    (answer.reason !== "missing" || entry.status !== "published")
  );
}

type HostObjectRefusal = Extract<
  EpicReadArtifactObjectResponse,
  { kind: "unavailable" }
>["reason"];

/**
 * The reasons the HOST gives for not handing over an object's bytes, as
 * against the ones this server synthesizes about an answer it did get
 * (`invalid-span`, `invalid-size`, `document-too-large`). Only the host's own
 * refusals mean "the content could not be fetched", so only they earn the
 * stand-in page that says so and offers the read again: a malformed span is a
 * host that answered wrongly, and asking it again gets the same wrong answer.
 *
 * Keyed on the wire union, so a reason ADDED to the protocol fails to compile
 * here rather than silently falling through to a raw status whose body the
 * frame would render as the whole page. The port's own `unavailable` is a bare
 * `string` and stays one - a test feeds it an arbitrary reason to pin the
 * pass-through - so this cannot be exhaustive over what a port might say, only
 * over what the protocol defines.
 */
const HOST_OBJECT_REFUSAL: Record<HostObjectRefusal, true> = {
  missing: true,
  "not-downloaded": true,
  failed: true,
};

function isDocument(path: string, entry: ArtifactManifestEntry): boolean {
  return (
    entry.mediaType.split(";", 1)[0].trim().toLowerCase() === "text/html" ||
    /\.html?$/i.test(path)
  );
}

function isValidRange(offset: number, length: number): boolean {
  return (
    Number.isSafeInteger(offset) &&
    offset >= 0 &&
    Number.isSafeInteger(length) &&
    length > 0
  );
}

/** An individual cancellation must not cancel a load another request shares. */
function waitForRead<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = (): void => {
      signal.removeEventListener("abort", abort);
      const reason: unknown = signal.reason;
      reject(
        reason instanceof Error
          ? reason
          : new DOMException("The artifact request was aborted", "AbortError"),
      );
    };
    signal.addEventListener("abort", abort, { once: true });
    pending.then(
      (result) => {
        signal.removeEventListener("abort", abort);
        resolve(result);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", abort);
        reject(
          error instanceof Error
            ? error
            : new Error("The artifact read failed", { cause: error }),
        );
      },
    );
  });
}

/** One document context per mounted artifact, and the manifest it serves. */
export class ArtifactServer {
  private manifest: ArtifactManifest;
  private readSpan: ArtifactReadSpan;
  private readonly warned: Map<string, Set<string>>;
  private readonly cache = new Map<string, CachedBytes>();
  private readonly pending = new Map<string, Promise<ReadResult>>();
  private cacheBytes = 0;
  private readonly outside: ArtifactOutsideReferenceResolver;
  private readonly treePrefix: string;
  private readonly lifetime = new AbortController();
  private readonly readSignal = this.lifetime.signal;
  private missingPageBytes: Uint8Array | null = null;
  private readonly unreadablePages = new Map<
    "waiting" | "unreachable",
    Uint8Array
  >();

  constructor(private readonly options: ArtifactServerOptions) {
    if (options.treePath !== "" && !isArtifactPath(options.treePath)) {
      throw new Error("Invalid artifact tree path");
    }
    this.treePrefix = options.treePath === "" ? "" : `${options.treePath}/`;
    this.outside = options.resolveOutsideReference ?? NO_OUTSIDE_REFERENCE;
    this.manifest = options.manifest;
    this.readSpan = options.readSpan;
    this.warned = options.warned ?? new Map<string, Set<string>>();
  }

  /**
   * Serves a newer manifest from here on, for a mounted document that already
   * carries the change (a comment's id stamped into it in place): a page read
   * again later must get the stamped bytes, not the ones the mount began
   * with. Cached bytes are checked against each file's sha, so none go stale.
   */
  replaceManifest(manifest: ArtifactManifest): void {
    this.manifest = manifest;
  }

  /**
   * Reads the artifact's own files through `readSpan` from here on, for a
   * mounted document that stays while what reads it changes. A read under way
   * is asked again through it unless its bytes may be kept.
   */
  replaceReadSpan(readSpan: ArtifactReadSpan): void {
    const previous = this.readSpan;
    if (previous === readSpan) return;
    this.readSpan = readSpan;
    this.pending.clear();
    if (this.keepsBytesOf(previous)) return;
    this.cache.clear();
    this.cacheBytes = 0;
  }

  /**
   * Whether bytes read through `readSpan` may be served now. What was read
   * under one fence is never handed out under another, though it names the
   * same object.
   */
  private keepsBytesOf(readSpan: ArtifactReadSpan): boolean {
    return (
      readSpan === this.readSpan ||
      (!readSpanFences.has(readSpan) && !readSpanFences.has(this.readSpan))
    );
  }

  dispose(): void {
    this.lifetime.abort();
    this.cache.clear();
    this.pending.clear();
    this.cacheBytes = 0;
    this.missingPageBytes = null;
    this.unreadablePages.clear();
  }

  /** Warm the same cache the mount serves. The file, including its publication
   * status, belongs to the manifest at the start of this attempt. */
  async prepareDocument(
    path: string,
    signal: AbortSignal,
  ): Promise<"arrived" | "waiting" | "unreachable"> {
    signal.throwIfAborted();
    this.readSignal.throwIfAborted();
    const file = this.resolveOwn(path);
    // A reference outside this folder is resolved only by the frame's request.
    if (!file?.compose) return "arrived";
    if (this.currencyOf(file)?.() === false) return "waiting";
    if (
      !Number.isSafeInteger(file.entry.byteLength) ||
      file.entry.byteLength < 0
    )
      return "waiting";
    const result = await this.currentDocument(path, file, signal);
    if (this.currencyOf(file)?.() === false) return "waiting";
    if (result.kind !== "unavailable") return "arrived";
    return isStillToCome(result, file.entry) ? "waiting" : "unreachable";
  }

  async serve(request: ArtifactServeRequest): Promise<ArtifactServeResult> {
    const { path, offset, signal } = request;
    signal.throwIfAborted();
    this.readSignal.throwIfAborted();
    if (!isArtifactPath(path)) return unavailable("missing", 404);
    if (!isValidRange(offset, request.length)) {
      return unavailable("invalid-range", 404);
    }
    const lifetime = AbortSignal.any([signal, this.readSignal]);
    const lookup = this.resolve(path, lifetime);
    const resolved =
      lookup instanceof Promise ? await waitForRead(lookup, lifetime) : lookup;
    signal.throwIfAborted();
    this.readSignal.throwIfAborted();
    if (resolved === "unavailable") return this.outsideUnavailable(request);
    if (resolved === null) return this.outsideMissing(request);
    const missing = "kind" in resolved;
    const currency = (): (() => boolean) | undefined =>
      missing ? resolved.isCurrent : this.currencyOf(resolved);
    if (currency()?.() === false) {
      if (!missing && !resolved.compose)
        this.reportUnavailable(path, resolved.entry);
      return this.outsideUnavailable(request);
    }
    const reply = missing
      ? this.outsideMissing(request)
      : await this.serveFile(request, resolved, lifetime);
    // After the read: another reader may have answered it.
    const isCurrent = currency();
    return isCurrent === undefined ? reply : { ...reply, isCurrent };
  }

  /** What a file's bytes are served under: its reference's, or the own fence. */
  private currencyOf(file: ResolvedFile): (() => boolean) | undefined {
    if (file.bound !== null) return file.bound.isCurrent;
    const fence = readSpanFences.get(this.readSpan);
    return fence === undefined ? undefined : () => fence(file.entry.sha256);
  }

  private serveFile(
    request: ArtifactServeRequest,
    file: ResolvedFile,
    signal: AbortSignal,
  ): ArtifactServeResult | Promise<ArtifactServeResult> {
    const { entry } = file;
    if (!Number.isSafeInteger(entry.byteLength) || entry.byteLength < 0) {
      return unavailable("invalid-size", 503);
    }
    const length = Math.min(request.length, REPLY_MAX_BYTES);
    return file.compose
      ? this.serveDocument(request, file, length)
      : this.serveRaw(request, file, length, signal);
  }

  private async serveRaw(
    request: ArtifactServeRequest,
    file: ResolvedFile,
    length: number,
    signal: AbortSignal,
  ): Promise<ArtifactServeResult> {
    const { offset } = request;
    const { entry, bound } = file;
    // The native v1 response has no 416 variant; a range past EOF maps to 404.
    if (offset > entry.byteLength) return unavailable("invalid-range", 404);
    const bytes = await this.rangeBytes(file, offset, length, signal);
    signal.throwIfAborted();
    if (bound?.isCurrent() === false) return this.outsideUnavailable(request);
    if (!(bytes instanceof Uint8Array)) {
      this.reportUnavailable(request.path, entry);
      return bytes;
    }
    return {
      kind: "bytes",
      bytes,
      offset,
      totalBytes: entry.byteLength,
      mediaType: entry.mediaType,
      representationId: sandboxArtifactRepresentationId(
        bound === null
          ? ["raw", entry.sha256]
          : ["raw", entry.sha256, bound.authorityKey],
      ),
    };
  }

  private async serveDocument(
    request: ArtifactServeRequest,
    file: ResolvedFile,
    length: number,
  ): Promise<ArtifactServeResult> {
    const { path, offset, signal } = request;
    const document = await this.currentDocument(path, file, signal);
    if (document.kind === "unavailable") {
      this.options.onBoardReadFailed?.(
        path,
        isStillToCome(document, file.entry) ? "failing" : "unreachable",
      );
      // For host refusals, show a retry page so the wire reason does not become
      // the whole document.
      if (
        document.reason !== READER_REFUSED &&
        !Object.hasOwn(HOST_OBJECT_REFUSAL, document.reason)
      ) {
        return document;
      }
      const waiting =
        isStillToCome(document, file.entry) &&
        isPlainHtmlPage(this.options.document);
      return this.unreachablePage(
        offset,
        request.length,
        waiting ? "waiting" : "unreachable",
      );
    }
    if (document.sourceSize !== file.entry.byteLength) {
      return unavailable("invalid-span", 503);
    }
    signal.throwIfAborted();
    // The native v1 response has no 416 variant; a range past EOF maps to 404.
    if (offset > document.bytes.length) {
      return unavailable("invalid-range", 404);
    }
    return {
      kind: "bytes",
      bytes: document.bytes.slice(offset, offset + length),
      offset,
      totalBytes: document.bytes.length,
      mediaType: "text/html; charset=utf-8",
      representationId: sandboxArtifactRepresentationId([
        "document",
        this.options.document.nonce,
        document.sha256,
      ]),
    };
  }

  /**
   * The folders holding the artifact's own pages, as URL paths from the tree
   * root. An artifact that is a single file has none: the pages beside it are
   * other artifacts.
   */
  private pageFolders(): string[] {
    if (resolveManifestPath(this.manifest, "index.html") === null) return [];
    const folders = artifactPagePaths(this.manifest).map((path) => {
      const treePath = `/${this.treePrefix}${path}`;
      return treePath.slice(0, treePath.lastIndexOf("/") + 1);
    });
    return [...new Set(folders)];
  }

  private missingPage(offset: number, length: number): ArtifactServeResult {
    // Every missing page shares one stand-in, so it is composed once.
    this.missingPageBytes ??= new TextEncoder().encode(
      buildMissingPageDocument(this.options.document),
    );
    return this.standInPage(this.missingPageBytes, offset, length, "missing");
  }

  private unreachablePage(
    offset: number,
    length: number,
    role: "waiting" | "unreachable",
  ): ArtifactServeResult {
    let bytes = this.unreadablePages.get(role);
    if (bytes === undefined) {
      bytes = new TextEncoder().encode(
        buildUnreachablePageDocument(this.options.document, role),
      );
      this.unreadablePages.set(role, bytes);
    }
    return this.standInPage(bytes, offset, length, role);
  }

  private standInPage(
    bytes: Uint8Array,
    offset: number,
    length: number,
    status: "missing" | "waiting" | "unreachable",
  ): ArtifactServeResult {
    // The native v1 response has no 416 variant; a range past EOF maps to 404.
    if (offset > bytes.length) return unavailable("invalid-range", 404);
    return {
      kind: "bytes",
      bytes: bytes.slice(offset, offset + Math.min(length, REPLY_MAX_BYTES)),
      offset,
      totalBytes: bytes.length,
      mediaType: "text/html; charset=utf-8",
      representationId: sandboxArtifactRepresentationId([
        "stand-in",
        this.options.document.nonce,
        status,
      ]),
    };
  }

  private outsideMissing(request: ArtifactServeRequest): ArtifactServeResult {
    if (/\.html?$/i.test(request.path))
      return this.missingPage(request.offset, request.length);
    this.reportUnavailable(request.path, null);
    return unavailable("missing", 404);
  }

  /** Nobody could say whether there is such a file, so nothing is reported. */
  private outsideUnavailable(
    request: ArtifactServeRequest,
  ): ArtifactServeResult {
    return /\.html?$/i.test(request.path)
      ? this.unreachablePage(request.offset, request.length, "unreachable")
      : unavailable("failed", 503);
  }

  private reportUnavailable(
    path: string,
    entry: ArtifactManifestEntry | null,
  ): void {
    if (!path.startsWith(this.treePrefix)) return;
    const own = path.slice(this.treePrefix.length);
    // Not a file that only the outside resolver knows.
    if (entry === null || Object.hasOwn(this.manifest.files, own))
      this.options.onFileUnavailable?.(own, entry);
  }

  private resolve(
    path: string,
    signal: AbortSignal,
  ): FileLookup | Promise<FileLookup> {
    const own = this.resolveOwn(path);
    if (own !== null) return own;
    // A miss inside our prefix may name a child artifact. The resolver needs
    // the full tree path in both cases, and referenced files stay unmodified.
    const outside = this.outside(path, signal);
    return outside instanceof Promise
      ? outside.then(
          (reference) => this.resolveOwn(path) ?? outsideFile(reference),
        )
      : outsideFile(outside);
  }

  private resolveOwn(path: string): ResolvedFile | null {
    if (!path.startsWith(this.treePrefix)) return null;
    const own = path.slice(this.treePrefix.length);
    const entry = resolveManifestPath(this.manifest, own);
    if (entry === null) return null;
    const compose = isDocument(path, entry);
    if (!compose) return { entry, compose, bound: null };
    return {
      page: path,
      entry: this.manifest.isPublished
        ? {
            ...entry,
            status: this.manifest.isPublished(own) ? "published" : undefined,
          }
        : entry,
      compose,
      bound: null,
    };
  }

  private rangeBytes(
    file: ResolvedFile,
    offset: number,
    length: number,
    signal: AbortSignal,
  ): Promise<Uint8Array | Unavailable> {
    const read = () => this.readRange(file, offset, length, signal);
    return file.bound === null ? this.throughCurrentReader(read) : read();
  }

  /** A page's document, also a cached one, under the reader that stands now. */
  private currentDocument(
    path: string,
    file: ResolvedFile,
    signal: AbortSignal,
  ): Promise<ReadResult> {
    return this.throughCurrentReader(() =>
      waitForRead(this.documentBytes(path, file), signal),
    );
  }

  /** What `read` gives, asked again when its reader was replaced under it. */
  private async throughCurrentReader<T extends Uint8Array | CachedBytes>(
    read: () => Promise<T | Unavailable>,
  ): Promise<T | Unavailable> {
    for (;;) {
      const reader = this.readSpan;
      const result = await read();
      const refused = "kind" in result && result.kind === "unavailable";
      if (reader === this.readSpan || (!refused && this.keepsBytesOf(reader)))
        return result;
    }
  }

  private async readRange(
    file: ResolvedFile,
    offset: number,
    length: number,
    signal: AbortSignal,
  ): Promise<Uint8Array | Unavailable> {
    const { entry } = file;
    const end = offset + Math.min(length, entry.byteLength - offset);
    const bytes = new Uint8Array(end - offset);
    // Even an empty object must be checked for availability at least once.
    if (entry.byteLength === 0) {
      const block = await waitForRead(this.block(file, 0), signal);
      return block.kind === "unavailable" ? block : bytes;
    }
    let cursor = offset;
    while (cursor < end) {
      const index = Math.floor(cursor / BLOCK_BYTES);
      const block = await waitForRead(this.block(file, index), signal);
      if (block.kind === "unavailable") return block;
      if (block.sourceSize !== entry.byteLength) {
        return unavailable("invalid-span", 503);
      }
      signal.throwIfAborted();
      const start = cursor - index * BLOCK_BYTES;
      const count = Math.min(block.bytes.length - start, end - cursor);
      bytes.set(block.bytes.subarray(start, start + count), cursor - offset);
      cursor += count;
    }
    return bytes;
  }

  private documentBytes(path: string, file: ResolvedFile): Promise<ReadResult> {
    const { entry } = file;
    if (entry.byteLength > EPIC_READ_ARTIFACT_OBJECT_TEXT_MAX_BYTES) {
      return Promise.resolve(unavailable("document-too-large", 503));
    }
    const key = `document:${path}`;
    const cached = this.cached(key, entry);
    if (cached !== null) return Promise.resolve(cached);
    // Reuse the existing path's entry for aliases instead of retaining a
    // second byte buffer or an unbounded alias-to-document index.
    for (const [otherKey, candidate] of this.cache) {
      if (
        candidate.kind === "document" &&
        candidate.sha256 === entry.sha256 &&
        candidate.sourceSize === entry.byteLength
      ) {
        this.touch(otherKey, candidate);
        return Promise.resolve(candidate);
      }
    }
    return this.coalesce(`compose:${entry.sha256}`, async () => {
      const bytes = await this.rangeBytes(
        file,
        0,
        entry.byteLength,
        this.readSignal,
      );
      if (!(bytes instanceof Uint8Array)) return bytes;
      const document: CachedBytes = {
        kind: "document",
        sha256: entry.sha256,
        sourceSize: entry.byteLength,
        bytes: new TextEncoder().encode(
          buildArtifactDocument(new TextDecoder().decode(bytes), {
            ...this.options.document,
            artifactPageFolders: this.pageFolders(),
          }),
        ),
      };
      this.warned.delete(path);
      this.insert(key, document);
      return document;
    });
  }

  private block(file: ResolvedFile, index: number): Promise<ReadResult> {
    const { entry, bound } = file;
    // A span on the mount's own reader cannot stand in for a destination read.
    const key =
      bound === null
        ? `block:${entry.sha256}:${index}`
        : `outside:${bound.authorityKey}:${entry.sha256}:${index}`;
    const cached = this.cached(key, entry);
    if (cached !== null) return Promise.resolve(cached);
    const reader = this.readSpan;
    return this.coalesce(key, async () => {
      const result = await this.loadBlock(
        file,
        index,
        bound?.readSpan ?? reader,
      );
      if (
        result.kind !== "unavailable" &&
        (bound !== null || this.keepsBytesOf(reader))
      )
        this.insert(key, result);
      return result;
    });
  }

  private readLogLevel(
    page: string | undefined,
    error: unknown,
  ): "warn" | "debug" {
    if (page === undefined) return "warn";
    let cause: string = error instanceof Error ? error.name : typeof error;
    if (error instanceof HostRpcError) cause = error.code;
    const causes = this.warned.get(page) ?? new Set<string>();
    if (causes.has(cause)) return "debug";
    this.warned.set(page, causes.add(cause));
    return "warn";
  }

  private async loadBlock(
    file: ResolvedFile,
    index: number,
    readSpan: ArtifactReadSpan,
  ): Promise<ReadResult> {
    const { entry, bound } = file;
    const offset = index * BLOCK_BYTES;
    const bytes = new Uint8Array(
      Math.min(BLOCK_BYTES, entry.byteLength - offset),
    );
    let received = 0;
    do {
      this.readSignal.throwIfAborted();
      const length = Math.max(1, bytes.length - received);
      let response: ArtifactReadSpanResult;
      try {
        response = await readSpan(
          entry.sha256,
          offset + received,
          length,
          this.readSignal,
        );
      } catch (error) {
        // Disposal aborts the read: that is a cancellation, not a failure.
        this.readSignal.throwIfAborted();
        // Treat thrown reads like failed reads so the page can offer retry.
        const log = this.readLogLevel(file.page, error);
        appLogger[log]("[artifact] object read threw", {
          error: describeLogError(error),
        });
        return failedRead(error, file.compose);
      }
      this.readSignal.throwIfAborted();
      if (bound?.isCurrent() === false) return unavailable("failed", 503);
      if ("unavailable" in response) {
        if (file.compose && response.final)
          return unavailable(READER_REFUSED, 404);
        return unavailable(
          response.unavailable,
          response.unavailable === "missing" ? 404 : 503,
        );
      }
      if (
        response.totalBytes !== entry.byteLength ||
        response.bytes.length > bytes.length - received ||
        (response.bytes.length === 0 && bytes.length > 0)
      ) {
        return unavailable("invalid-span", 503);
      }
      // The port may reuse its buffer after a read completes.
      bytes.set(response.bytes, received);
      received += response.bytes.length;
    } while (received < bytes.length);
    return {
      kind: "block",
      sha256: entry.sha256,
      sourceSize: entry.byteLength,
      bytes,
    };
  }

  private coalesce(
    key: string,
    start: () => Promise<ReadResult>,
  ): Promise<ReadResult> {
    const existing = this.pending.get(key);
    if (existing !== undefined) return existing;
    const pending = start();
    this.pending.set(key, pending);
    const release = (): void => {
      if (this.pending.get(key) === pending) this.pending.delete(key);
    };
    // Both settlement paths consume the cleanup promise, including port errors.
    void pending.then(release, release);
    return pending;
  }

  private cached(
    key: string,
    entry: ArtifactManifestEntry,
  ): CachedBytes | null {
    const value = this.cache.get(key);
    if (
      value === undefined ||
      value.sha256 !== entry.sha256 ||
      value.sourceSize !== entry.byteLength
    ) {
      return null;
    }
    this.touch(key, value);
    return value;
  }

  private touch(key: string, value: CachedBytes): void {
    this.cache.delete(key);
    this.cache.set(key, value);
  }

  private remove(key: string): void {
    const current = this.cache.get(key);
    if (current === undefined) return;
    this.cache.delete(key);
    this.cacheBytes -= current.bytes.length;
  }

  private insert(key: string, value: CachedBytes): void {
    if (this.readSignal.aborted) return;
    // A read may have awaited through replacement or eviction of this key.
    // Charge only what is present now, and publish once per shared producer.
    this.remove(key);
    if (value.bytes.length > CACHE_MAX_BYTES) return;
    while (
      this.cacheBytes + value.bytes.length > CACHE_MAX_BYTES ||
      this.cache.size >= CACHE_MAX_ENTRIES
    ) {
      const oldest = this.cache.keys().next();
      if (oldest.done) break;
      this.remove(oldest.value);
    }
    this.cache.set(key, value);
    this.cacheBytes += value.bytes.length;
  }
}
