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

/**
 * The desktop main process's draft image store (`window.runnerHost.draftImages`):
 * the bytes landing, composer and bot drafts name by sha256, kept in main so
 * they survive Chromium losing its storage.
 */
export interface DraftImagesBridge {
  /** Resolves once the bytes are durable. Rejects a hash the bytes do not have. */
  put(hash: string, bytes: Uint8Array): Promise<void>;
  get(hash: string): Promise<Uint8Array | null>;
  list(): Promise<readonly DraftImageListing[]>;
  importedPartitions(): Promise<readonly string[]>;
  markImported(partition: string): Promise<void>;
  /** Deletes every draft image ("Clear local app state"). */
  clear(): Promise<void>;
  /** Asks main to delete the images nothing roots. */
  collect(): Promise<void>;
  /** Must call `answer` before returning, in the same tick. */
  onPrepare(handler: (prepare: DraftImagePrepare) => void): Disposable;
  answer(reply: DraftImagePrepareReply): void;
  onSettled(handler: (settled: DraftImageSettled) => void): Disposable;
  onCleared(handler: () => void): Disposable;
}
