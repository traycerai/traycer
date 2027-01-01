import {
  noteServedRevision,
  type BoardFile,
} from "@/lib/comments/board-file-order";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type { SavedSplices } from "./canvas-board-document";
import type { CanvasFrameRegistry } from "./canvas-frame-registry";

/** How long a page waits for the answer that says whose its new file is. */
const KEEP_LIMIT_MS = 5_000;

/** A live document that stays while this app changes its file. */
interface KeptDocument {
  /** The revision it was at. */
  readonly sha256: string;
  /** How many of this app's writes are on their way. */
  writes: number;
  /** The revision its source went on to, if the document did not adopt it. */
  passed: string | null;
  /** What the file was served as in that time, oldest first. */
  readonly served: { readonly file: BoardFile; readonly sha256: string }[];
}

interface LiveRevisions {
  readonly bridge: SandboxBridgeHost;
  /** The revision the page was served as, then each it adopted in place. */
  readonly hashes: readonly string[];
  /** The newest of them the board's source has reached. */
  readonly served: string;
}

/**
 * Keep the board mounted through revisions adopted by its live document.
 * A replacement document cannot use the old one's record to skip a reload
 * after a revert and redo.
 */
export class LiveBoardRevisions {
  private readonly byPath = new Map<string, LiveRevisions>();
  /** The saved texts each live document could not take in. */
  private readonly unshownByPath = new Map<string, readonly SavedSplices[]>();
  private readonly keptByPath = new Map<string, KeptDocument>();

  constructor(readonly registry: CanvasFrameRegistry) {}

  unshown(path: string): readonly SavedSplices[] {
    return this.unshownByPath.get(path) ?? [];
  }

  addUnshown(path: string, saved: SavedSplices): void {
    this.unshownByPath.set(path, [...this.unshown(path), saved]);
  }

  private live(path: string): LiveRevisions | null {
    const record = this.byPath.get(path);
    return record !== undefined &&
      record.bridge === this.registry.get(path).bridge
      ? record
      : null;
  }

  /**
   * The board's live document is `next` from here on, as well as its file.
   * `next.authority` is what its text was read under (`canvasSourceAuthority`).
   */
  adopt(
    path: string,
    next: {
      readonly sha256: string;
      readonly text: string | null;
      readonly authority: number | null;
    },
  ): void {
    const { bridge, sha256 } = this.registry.get(path);
    if (bridge === null || sha256 === null) return;
    const record = this.live(path) ?? {
      bridge,
      hashes: [sha256],
      served: sha256,
    };
    this.byPath.set(path, {
      ...record,
      hashes: [...record.hashes, next.sha256],
    });
    this.registry.update(path, {
      sha256: next.sha256,
      adoptedText:
        next.text === null
          ? null
          : {
              sha256: next.sha256,
              text: next.text,
              authority: next.authority,
            },
    });
  }

  /**
   * Keeps the board's live document while `write` changes its file: Traycer
   * cloud can serve the new file before the answer that lets the document adopt
   * it. A file the document has not adopted by then is loaded after all.
   */
  async keepDuring<T>(path: string, write: () => Promise<T>): Promise<T> {
    const letGo = this.keep(path);
    try {
      return await write();
    } finally {
      letGo();
    }
  }

  private keep(path: string): () => void {
    const { bridge, sha256 } = this.registry.get(path);
    if (bridge === null || sha256 === null) return () => undefined;
    const kept = this.keptByPath.get(path) ?? {
      sha256,
      writes: 0,
      passed: null,
      served: [],
    };
    kept.writes += 1;
    this.keptByPath.set(path, kept);
    let isHeld = true;
    const letGo = (): void => {
      if (!isHeld) return;
      isHeld = false;
      window.clearTimeout(limit);
      kept.writes -= 1;
      if (kept.writes === 0 && this.keptByPath.get(path) === kept)
        this.settle(path, kept);
    };
    const limit = window.setTimeout(letGo, KEEP_LIMIT_MS);
    return letGo;
  }

  /**
   * Takes the revision a board's file was served as. While this app changes
   * the file, it can be one no answer has told of yet, so it counts only once
   * the page is no longer kept.
   */
  noteServed(file: BoardFile, sha256: string): void {
    const kept = this.keptByPath.get(file.boardPath);
    if (kept === undefined) noteServedRevision(file, sha256);
    else kept.served.push({ file, sha256 });
  }

  private endKeeping(path: string): KeptDocument | undefined {
    const kept = this.keptByPath.get(path);
    this.keptByPath.delete(path);
    for (const { file, sha256 } of kept?.served ?? [])
      noteServedRevision(file, sha256);
    return kept;
  }

  private settle(path: string, kept: KeptDocument): void {
    const { passed } = kept;
    this.endKeeping(path);
    if (passed === null) return;
    if (
      passed === this.shownRevision(path, kept) ||
      this.hasAdopted(path, kept.sha256, passed)
    )
      this.registry.update(path, { sha256: this.reach(path, passed) });
    else this.disown(path);
  }

  private shownRevision(path: string, kept: KeptDocument): string {
    return this.live(path)?.hashes.at(-1) ?? kept.sha256;
  }

  /** Whether the live document stays as its source goes on to `next`. */
  hasAdopted(path: string, previous: string, next: string): boolean {
    const hashes = this.live(path)?.hashes ?? [];
    const from = hashes.indexOf(previous);
    if (from !== -1 && hashes.lastIndexOf(next) > from) return true;
    const kept = this.keptByPath.get(path);
    if (kept === undefined) return false;
    kept.passed = next;
    return true;
  }

  /**
   * Takes the revision a board's source reached and returns the one its live
   * document is at, which can be ahead of it.
   */
  reach(path: string, sha256: string | null): string | null {
    const kept = this.keptByPath.get(path);
    if (kept !== undefined && sha256 !== null && sha256 === kept.passed)
      return this.shownRevision(path, kept);
    const record = this.live(path);
    if (record === null || sha256 === null || !record.hashes.includes(sha256))
      return sha256;
    this.byPath.set(path, { ...record, served: sha256 });
    return record.hashes[record.hashes.length - 1];
  }

  /**
   * The board's live document is not what its file holds, so it is loaded
   * again. Until then its hash is unknown, and nothing picked in it can reach
   * the file.
   */
  disown(path: string): void {
    this.byPath.delete(path);
    this.endKeeping(path);
    this.registry.update(path, { sha256: null });
    this.registry.reload(path);
  }

  forget(path: string): void {
    this.unshownByPath.delete(path);
    const kept = this.endKeeping(path);
    const record = this.live(path);
    this.byPath.delete(path);
    const served = kept?.passed ?? record?.served;
    if (
      served !== undefined &&
      this.registry.get(path).sha256 === (record?.hashes.at(-1) ?? kept?.sha256)
    )
      this.registry.update(path, { sha256: served });
  }
}
