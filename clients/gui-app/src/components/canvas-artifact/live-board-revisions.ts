import {
  isBehindFile,
  noteMissedRevision,
  noteServedRevision,
  type BoardFile,
} from "@/lib/comments/board-file-order";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type { SavedSplices } from "./canvas-board-document";
import type { CanvasFrameRegistry } from "./canvas-frame-registry";

/** How long a page is kept for the answers that say whose its new file is. */
const KEEP_LIMIT_MS = 5_000;

/** A live document that stays while this app changes its file. */
interface KeptDocument {
  /** The revision it was at. */
  readonly sha256: string;
  /** How many of this app's writes are on their way. */
  writes: number;
  /** Ends the keeping. Writes that join later get no more time. */
  readonly limit: number;
  /** The revision its source was at, then each it went on to. */
  readonly passed: string[];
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
    const kept = this.keptByPath.get(path) ?? this.startKeeping(path, sha256);
    kept.writes += 1;
    return () => {
      kept.writes -= 1;
      if (kept.writes === 0) this.settle(path, kept);
    };
  }

  private startKeeping(path: string, sha256: string): KeptDocument {
    const kept: KeptDocument = {
      sha256,
      writes: 0,
      limit: window.setTimeout(() => this.settle(path, kept), KEEP_LIMIT_MS),
      passed: [],
      served: [],
    };
    this.keptByPath.set(path, kept);
    return kept;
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
    window.clearTimeout(kept?.limit);
    for (const { file, sha256 } of kept?.served ?? [])
      noteServedRevision(file, sha256);
    return kept;
  }

  private settle(path: string, kept: KeptDocument): void {
    if (this.keptByPath.get(path) !== kept) return;
    this.endKeeping(path);
    const reached = kept.passed.at(-1);
    if (reached === undefined) return;
    if (
      reached === this.shownRevision(path, kept) ||
      this.onlyWentForward(path, kept)
    )
      this.registry.update(path, { sha256: this.reach(path, reached) });
    else this.disown(path);
  }

  /**
   * Whether the source is on its way to what the document shows. One that fell
   * behind a revision it had reached is a file put back, which stays there.
   */
  private onlyWentForward(path: string, { passed }: KeptDocument): boolean {
    const hashes = this.live(path)?.hashes ?? [];
    let furthest = hashes.indexOf(passed[0]);
    return (
      furthest !== -1 &&
      passed.slice(1).every((next) => {
        const from = furthest;
        furthest = hashes.lastIndexOf(next);
        return furthest > from;
      })
    );
  }

  private shownRevision(path: string, kept: KeptDocument): string {
    return this.live(path)?.hashes.at(-1) ?? kept.sha256;
  }

  /** Whether the live document stays as its source goes on to `next`. */
  hasAdopted(path: string, previous: string, next: string): boolean {
    const kept = this.keptByPath.get(path);
    if (kept === undefined) {
      const hashes = this.live(path)?.hashes ?? [];
      const from = hashes.indexOf(previous);
      return from !== -1 && hashes.lastIndexOf(next) > from;
    }
    if (kept.passed.length === 0) kept.passed.push(previous);
    // Asked while drawing, so it can be asked about one step twice.
    if (kept.passed.at(-1) !== next) kept.passed.push(next);
    return true;
  }

  /**
   * Takes the revision a board's source reached and returns the one its live
   * document is at, which can be ahead of it.
   */
  reach(path: string, sha256: string | null): string | null {
    const kept = this.keptByPath.get(path);
    if (kept !== undefined && sha256 !== null && sha256 === kept.passed.at(-1))
      return this.shownRevision(path, kept);
    const record = this.live(path);
    if (record === null || sha256 === null || !record.hashes.includes(sha256))
      return sha256;
    this.byPath.set(path, { ...record, served: sha256 });
    return record.hashes[record.hashes.length - 1];
  }

  /**
   * An edit was refused because the board's file is not at `sha256`. As a rule
   * the new file is on its way and replaces the page. One put back to what the
   * app was last served sends nothing, so that page is loaded again here.
   */
  fileIsNotAt(file: BoardFile, sha256: string): void {
    const shown = this.registry.get(file.boardPath);
    if (
      shown.sha256 !== sha256 ||
      shown.source?.kind !== "artifact" ||
      !isBehindFile(
        file,
        shown.source.manifest.files[shown.source.entryPath].sha256,
      )
    )
      return;
    noteMissedRevision(file, sha256);
    this.disown(file.boardPath);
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
    const served = kept?.passed.at(-1) ?? record?.served;
    if (
      served !== undefined &&
      this.registry.get(path).sha256 === (record?.hashes.at(-1) ?? kept?.sha256)
    )
      this.registry.update(path, { sha256: served });
  }
}
