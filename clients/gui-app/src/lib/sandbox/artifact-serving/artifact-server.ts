import {
  EPIC_READ_ARTIFACT_OBJECT_RANGE_MAX_BYTES,
  EPIC_READ_ARTIFACT_OBJECT_TEXT_MAX_BYTES,
  type EpicReadArtifactObjectResponse,
} from "@traycer/protocol/host/epic/artifact-objects";
import { ARTIFACT_OBJECT_SPAN_BYTES } from "@traycer-clients/shared/platform/sandbox-artifacts";
import { appLogger, describeLogError } from "@/lib/logger";
import { isArtifactPath } from "./artifact-address";
import {
  buildArtifactDocument,
  buildMissingPageDocument,
  buildUnreachablePageDocument,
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
  | { readonly unavailable: string };

export type ArtifactReadSpan = (
  sha256: string,
  offset: number,
  length: number,
  signal: AbortSignal,
) => Promise<ArtifactReadSpanResult>;

export type ArtifactOutsideReferenceResolver = (
  path: string,
) => ArtifactManifestEntry | null;

export interface ArtifactServerOptions {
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
}

export interface ArtifactServeRequest {
  /** Full decoded request path relative to the artifacts tree root. */
  readonly path: string;
  readonly offset: number;
  readonly length: number;
  readonly signal: AbortSignal;
}

export type ArtifactServeResult =
  | {
      readonly kind: "bytes";
      readonly bytes: Uint8Array;
      readonly offset: number;
      readonly totalBytes: number;
      readonly mediaType: string;
    }
  | {
      readonly kind: "unavailable";
      readonly reason: string;
      readonly status: 404 | 503;
    };

type Unavailable = Extract<ArtifactServeResult, { kind: "unavailable" }>;

interface ResolvedFile {
  readonly entry: ArtifactManifestEntry;
  readonly compose: boolean;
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
function waitForRead(
  pending: Promise<ReadResult>,
  signal: AbortSignal,
): Promise<ReadResult> {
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
  private readonly cache = new Map<string, CachedBytes>();
  private readonly pending = new Map<string, Promise<ReadResult>>();
  private cacheBytes = 0;
  private readonly outside: ArtifactOutsideReferenceResolver;
  private readonly treePrefix: string;
  private readonly lifetime = new AbortController();
  private readonly readSignal = this.lifetime.signal;
  private missingPageBytes: Uint8Array | null = null;
  private unreachablePageBytes: Uint8Array | null = null;

  constructor(private readonly options: ArtifactServerOptions) {
    if (options.treePath !== "" && !isArtifactPath(options.treePath)) {
      throw new Error("Invalid artifact tree path");
    }
    this.treePrefix = options.treePath === "" ? "" : `${options.treePath}/`;
    this.outside = options.resolveOutsideReference ?? NO_OUTSIDE_REFERENCE;
    this.manifest = options.manifest;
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

  dispose(): void {
    this.lifetime.abort();
    this.cache.clear();
    this.pending.clear();
    this.cacheBytes = 0;
    this.missingPageBytes = null;
    this.unreachablePageBytes = null;
  }

  async serve(request: ArtifactServeRequest): Promise<ArtifactServeResult> {
    const { path, offset, signal } = request;
    signal.throwIfAborted();
    this.readSignal.throwIfAborted();
    if (!isArtifactPath(path)) return unavailable("missing", 404);
    if (!isValidRange(offset, request.length)) {
      return unavailable("invalid-range", 404);
    }
    const resolved = this.resolve(path);
    if (resolved === null) {
      // A page link that misses still gets a document with the prelude, so
      // the frame can show that the page is missing. Other files stay 404.
      if (!/\.html?$/i.test(path)) {
        this.reportUnavailable(path, null);
        return unavailable("missing", 404);
      }
      return this.missingPage(offset, request.length);
    }
    const { entry } = resolved;
    if (!Number.isSafeInteger(entry.byteLength) || entry.byteLength < 0) {
      return unavailable("invalid-size", 503);
    }
    const length = Math.min(request.length, REPLY_MAX_BYTES);
    if (resolved.compose) {
      const document = await waitForRead(
        this.documentBytes(path, entry),
        signal,
      );
      if (document.kind === "unavailable") {
        // A page the folder HAS, whose bytes the host would not give up.
        // Answering the frame with the status would put the wire reason on
        // screen as the whole page — the reader is shown the bare word
        // "failed" — so they get the stand-in that says the content could not
        // be fetched and offers the read again.
        if (!Object.hasOwn(HOST_OBJECT_REFUSAL, document.reason)) {
          return document;
        }
        return this.unreachablePage(offset, request.length);
      }
      if (document.sourceSize !== entry.byteLength) {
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
      };
    }
    // The native v1 response has no 416 variant; a range past EOF maps to 404.
    if (offset > entry.byteLength) return unavailable("invalid-range", 404);
    const bytes = await this.rangeBytes(entry, offset, length, signal);
    signal.throwIfAborted();
    if (!(bytes instanceof Uint8Array)) {
      this.reportUnavailable(path, entry);
      return bytes;
    }
    return {
      kind: "bytes",
      bytes,
      offset,
      totalBytes: entry.byteLength,
      mediaType: entry.mediaType,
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
    return this.standInPage(this.missingPageBytes, offset, length);
  }

  private unreachablePage(offset: number, length: number): ArtifactServeResult {
    // Composed once, like the missing page, and for the same reason: it says
    // the same thing however the read failed and whichever page asked.
    this.unreachablePageBytes ??= new TextEncoder().encode(
      buildUnreachablePageDocument(this.options.document),
    );
    return this.standInPage(this.unreachablePageBytes, offset, length);
  }

  private standInPage(
    bytes: Uint8Array,
    offset: number,
    length: number,
  ): ArtifactServeResult {
    // The native v1 response has no 416 variant; a range past EOF maps to 404.
    if (offset > bytes.length) return unavailable("invalid-range", 404);
    return {
      kind: "bytes",
      bytes: bytes.slice(offset, offset + Math.min(length, REPLY_MAX_BYTES)),
      offset,
      totalBytes: bytes.length,
      mediaType: "text/html; charset=utf-8",
    };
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

  private resolve(path: string): ResolvedFile | null {
    const own = path.startsWith(this.treePrefix)
      ? resolveManifestPath(this.manifest, path.slice(this.treePrefix.length))
      : null;
    if (own !== null) return { entry: own, compose: isDocument(path, own) };
    // A miss inside our prefix may name a child artifact. The resolver needs
    // the full tree path in both cases, and referenced files stay unmodified.
    const outside = this.outside(path);
    return outside === null ? null : { entry: outside, compose: false };
  }

  private async rangeBytes(
    entry: ArtifactManifestEntry,
    offset: number,
    length: number,
    signal: AbortSignal,
  ): Promise<Uint8Array | Unavailable> {
    const end = offset + Math.min(length, entry.byteLength - offset);
    const bytes = new Uint8Array(end - offset);
    // Even an empty object must be checked for availability at least once.
    if (entry.byteLength === 0) {
      const block = await waitForRead(this.block(entry, 0), signal);
      return block.kind === "unavailable" ? block : bytes;
    }
    let cursor = offset;
    while (cursor < end) {
      const index = Math.floor(cursor / BLOCK_BYTES);
      const block = await waitForRead(this.block(entry, index), signal);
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

  private documentBytes(
    path: string,
    entry: ArtifactManifestEntry,
  ): Promise<ReadResult> {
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
        entry,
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
      this.insert(key, document);
      return document;
    });
  }

  private block(
    entry: ArtifactManifestEntry,
    index: number,
  ): Promise<ReadResult> {
    const key = `block:${entry.sha256}:${index}`;
    const cached = this.cached(key, entry);
    if (cached !== null) return Promise.resolve(cached);
    return this.coalesce(key, async () => {
      const result = await this.loadBlock(entry, index);
      if (result.kind !== "unavailable") this.insert(key, result);
      return result;
    });
  }

  private async loadBlock(
    entry: ArtifactManifestEntry,
    index: number,
  ): Promise<ReadResult> {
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
        response = await this.options.readSpan(
          entry.sha256,
          offset + received,
          length,
          this.readSignal,
        );
      } catch (error) {
        // Disposal aborts the read: that is a cancellation, not a failure.
        this.readSignal.throwIfAborted();
        // A read that threw delivered no bytes, exactly as when the host says
        // it failed, so it takes the host's word and with it the stand-in
        // page and its retry. Left to propagate, the shell answers the frame
        // with a status whose body, the reason, is the whole page.
        appLogger.warn("[artifact] object read threw", {
          error: describeLogError(error),
        });
        return unavailable("failed", 503);
      }
      this.readSignal.throwIfAborted();
      if ("unavailable" in response) {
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
