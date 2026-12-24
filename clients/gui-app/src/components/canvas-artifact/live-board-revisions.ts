import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type { SavedSplices } from "./canvas-board-document";
import type { CanvasFrameRegistry } from "./canvas-frame-registry";

interface LiveRevisions {
  readonly bridge: SandboxBridgeHost;
  /** The revision the page was served as, then each it adopted in place. */
  readonly hashes: readonly string[];
  /** The newest of them the board's source has reached. */
  readonly served: string;
}

/**
 * The revisions each board's LIVE document adopted in place (a stamped comment
 * id, a retyped text): its frame keeps the mounted document when the head moves through them.
 * A record is kept for the bridge that adopted it, so a replaced document
 * never inherits an old certificate - a reverted-then-redone head must reload
 * normally.
 */
export class LiveBoardRevisions {
  private readonly byPath = new Map<string, LiveRevisions>();
  /** The saved texts each live document could not take in. */
  private readonly unshownByPath = new Map<string, readonly SavedSplices[]>();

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

  /** Whether the live document already holds what `next` adds to `previous`. */
  hasAdopted(path: string, previous: string, next: string): boolean {
    const hashes = this.live(path)?.hashes ?? [];
    const from = hashes.indexOf(previous);
    return from !== -1 && hashes.lastIndexOf(next) > from;
  }

  /**
   * Takes the revision a board's source reached and returns the one its live
   * document is at, which can be ahead of it.
   */
  reach(path: string, sha256: string | null): string | null {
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
    this.registry.update(path, { sha256: null });
    this.registry.reload(path);
  }

  /** The board's live document is gone. */
  forget(path: string): void {
    this.unshownByPath.delete(path);
    const record = this.live(path);
    this.byPath.delete(path);
    if (
      record !== null &&
      this.registry.get(path).sha256 === record.hashes.at(-1)
    )
      this.registry.update(path, { sha256: record.served });
  }
}
