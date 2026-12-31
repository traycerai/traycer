import { createContext, use } from "react";
import type { EpicCanvasDiffTileDragData } from "@/components/epic-canvas/dnd/dnd";
import type { SnapshotSourceBlockIds } from "@/lib/chat/snapshot-source-block-ids";

/**
 * What a control of a chat's changed files opens, clicked or dragged. The chat
 * package owns the interaction contract; canvas renderers decide which tile
 * that is.
 */
export interface DiffTarget {
  readonly onClick: () => void;
  /** `null` in a sample of a chat, whose controls open nothing. */
  readonly dragData: EpicCanvasDiffTileDragData | null;
}

/** A file's row, whose click opens a preview that a double click pins. */
export interface DiffRowTarget extends DiffTarget {
  readonly onDoubleClick: () => void;
}

export interface ChatSnapshotSegmentDiffRequest {
  readonly filePath: string;
  readonly sourceBlockIds: SnapshotSourceBlockIds;
  /**
   * The row's endpoints AS CLICKED, carried so the tile it opens can still
   * resolve them once the blocks they came from are no longer hydrated.
   *
   * The tile addresses its content by block id and re-reads the blocks from the
   * chat session on every render, which is what lets an in-flight edit's diff
   * update while it streams. On a windowed transcript that re-read stops
   * finding them: a tile is a persistent canvas node, so it outlives the
   * hydration of the row it was opened from - reopen the canvas a week later
   * and the blocks are cold, the lookup misses, and the tile shows
   * source-unavailable forever.
   *
   * Taken at click time because that is the one moment the blocks are
   * guaranteed present - the row was on screen. See
   * `resolveSnapshotSegmentHashes` for which of the two wins when both resolve.
   */
  readonly beforeHash: string | null;
  readonly afterHash: string | null;
}

export interface ChatSnapshotHashDiffRequest {
  readonly filePath: string;
  readonly beforeHash: string | null;
  readonly afterHash: string | null;
  readonly title: string | null;
}

/** A diff of two texts that no snapshot holds. */
export interface ChatSnapshotTextDiffRequest {
  /** What the texts are of: two opens with one id share a tab. */
  readonly textId: string;
  /** Names the diff's language; it is never read. */
  readonly filePath: string;
  readonly beforeContent: string;
  readonly afterContent: string;
  readonly title: string;
}

export interface ChatSnapshotDiffOpener {
  /** Open one tool-call edit's before->after, keyed by source block ids. */
  readonly segment: (request: ChatSnapshotSegmentDiffRequest) => DiffRowTarget;
  /** Open the chat-level cumulative change for a file. */
  readonly cumulative: (filePath: string) => DiffRowTarget;
  /** Open all currently-listed chat-level cumulative changes. */
  readonly cumulativeBundle: (filePaths: ReadonlyArray<string>) => DiffTarget;
  /**
   * Open a diff addressed directly by a before/after hash pair (artifact
   * `index.md` edits, which have no `file_change` block to resolve from).
   */
  readonly hash: (request: ChatSnapshotHashDiffRequest) => DiffRowTarget;
  /**
   * Open a diff of two texts the caller holds. Click only: a dragged tile is
   * read back as data, and this one would have to carry both texts.
   */
  readonly text: (
    request: ChatSnapshotTextDiffRequest,
  ) => Omit<DiffRowTarget, "dragData">;
}

export const ChatDiffTargetContext =
  createContext<ChatSnapshotDiffOpener | null>(null);

/**
 * Returns openers that mirror the Git file list's interaction: single-click
 * opens a preview tab, double-click pins it, and a drag opens it where it is
 * dropped. `null` when there is no chat
 * target in context (isolated render / tests) - callers then render the row as
 * non-interactive.
 */
export function useChatSnapshotDiffOpener(): ChatSnapshotDiffOpener | null {
  return use(ChatDiffTargetContext);
}
