import type { Disposable } from "./uri-callback";

/**
 * Main asks every window which of `candidates` it still roots, before a
 * collection deletes any of them.
 */
export interface DraftImagePrepare {
  readonly id: number;
  readonly candidates: readonly string[];
}

/** A window's answer to {@link DraftImagePrepare}; `rooted: null` is "unknown". */
export interface DraftImagePrepareReply {
  readonly id: number;
  readonly rooted: readonly string[] | null;
}

/** How a collection ended: which candidates it deleted (none when it held). */
export interface DraftImageSettled {
  readonly id: number;
  readonly collected: readonly string[];
}

export interface DraftImageListing {
  readonly hash: string;
  readonly size: number;
}

/** `hash`'s bytes as main held them under clear revision `revision`; `null` when it held none. */
export interface DraftImageRead {
  readonly revision: number;
  readonly bytes: Uint8Array | null;
}

/** Every image main holds, as of clear revision `revision`. */
export interface DraftImageList {
  readonly revision: number;
  readonly images: readonly DraftImageListing[];
}

export type DraftImageWriteOutcome =
  | { readonly kind: "stored" }
  /** The write began under another clear revision than main's `revision`. */
  | { readonly kind: "fenced"; readonly revision: number };

/**
 * Whether the IndexedDB partitions an earlier desktop build kept may be
 * imported: never once a clear has retired every draft they belonged to.
 */
export type DraftImageLegacyImport =
  | { readonly kind: "retired" }
  | {
      readonly kind: "importable";
      readonly revision: number;
      readonly imported: readonly string[];
    };

/**
 * The desktop main process's draft image store (`window.runnerHost.draftImages`):
 * the bytes landing, composer and bot drafts name by sha256, kept in main so
 * they survive Chromium losing its storage.
 */
export interface DraftImagesBridge {
  /**
   * Stores the bytes, begun under `clearRevision`; "stored" once they are
   * durable. Rejects a hash the bytes do not have.
   */
  put(
    hash: string,
    bytes: Uint8Array,
    clearRevision: number,
  ): Promise<DraftImageWriteOutcome>;
  get(hash: string): Promise<DraftImageRead>;
  list(): Promise<DraftImageList>;
  legacyImport(): Promise<DraftImageLegacyImport>;
  markImported(
    partition: string,
    clearRevision: number,
  ): Promise<DraftImageWriteOutcome>;
  /**
   * Resolves once every image of the clear main accepted is deleted ("Clear
   * local app state"); rejects when that attempt failed, and main retries.
   */
  clearCompleted(): Promise<void>;
  /** Asks main to delete the images nothing roots. */
  collect(): Promise<void>;
  /** Must call `answer` before returning, in the same tick. */
  onPrepare(handler: (prepare: DraftImagePrepare) => void): Disposable;
  answer(reply: DraftImagePrepareReply): void;
  onSettled(handler: (settled: DraftImageSettled) => void): Disposable;
}
