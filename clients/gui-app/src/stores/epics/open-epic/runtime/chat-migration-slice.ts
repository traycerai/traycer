import type { ChatMigrationFrame } from "@traycer-clients/shared/replica-runtime/replica-events";

/** One `chatMigrationResult` frame's state, without the two facts that order it. */
export type ChatMigrationResult = Omit<
  ChatMigrationFrame,
  "generation" | "seq"
>;

/**
 * The chat migration's state for the task on the status lane's host.
 *
 * `result` is what the host last said under the current status snapshot: it
 * is emptied by every snapshot and set by the restatement that follows. The
 * row at the top of the task reads `lastFinished` instead, which a snapshot
 * on the same binding keeps: a run starting (`updating`) never takes a row
 * away, and only a finished result replaces it. Both are dropped when the
 * binding is lost.
 */
export interface ChatMigrationSlice {
  /**
   * The current snapshot's `chatMigrationGeneration`. `null` before a
   * snapshot, and under one that carries none: no frame is accepted then.
   */
  readonly generation: string | null;
  /** The `seq` of `result`; `null` while `result` is. */
  readonly seq: number | null;
  readonly result: ChatMigrationResult | null;
  /** The newest accepted result that is not `updating`, on this binding. */
  readonly lastFinished: ChatMigrationResult | null;
}

export const EMPTY_CHAT_MIGRATION_SLICE: ChatMigrationSlice = {
  generation: null,
  seq: null,
  result: null,
  lastFinished: null,
};

/**
 * What the status lane tells the chat migration's state: a snapshot, whose
 * frames then belong to `generation` (`null`: the host keeps no migration
 * state for this lane), or one `chatMigrationResult` frame.
 */
export type ChatMigrationChange =
  | { readonly kind: "snapshot"; readonly generation: string | null }
  | { readonly kind: "result"; readonly frame: ChatMigrationFrame };

/** `change` applied; `slice` itself when a frame is dropped. */
export function applyChatMigrationChange(
  slice: ChatMigrationSlice,
  change: ChatMigrationChange,
): ChatMigrationSlice {
  return change.kind === "snapshot"
    ? chatMigrationSnapshot(slice, change.generation)
    : applyChatMigrationFrame(slice, change.frame);
}

/**
 * The status socket went away: nothing it said holds while it is gone, so the
 * result and the row's result are dropped at once. The generation and `seq`
 * stay, so a session that resumes takes its next frame; a new subscription
 * starts over from its own snapshot.
 */
export function chatMigrationSocketLost(
  slice: ChatMigrationSlice,
): ChatMigrationSlice {
  return { ...slice, result: null, lastFinished: null };
}

/** A snapshot on the current binding empties the result and keeps the row's. */
function chatMigrationSnapshot(
  slice: ChatMigrationSlice,
  generation: string | null,
): ChatMigrationSlice {
  return {
    generation,
    seq: null,
    result: null,
    lastFinished: slice.lastFinished,
  };
}

/**
 * `frame` applied: dropped when it belongs to another generation, or when it
 * is not newer than the result held under this snapshot.
 */
function applyChatMigrationFrame(
  slice: ChatMigrationSlice,
  frame: ChatMigrationFrame,
): ChatMigrationSlice {
  if (slice.generation === null || frame.generation !== slice.generation) {
    return slice;
  }
  if (slice.seq !== null && frame.seq <= slice.seq) return slice;
  const { generation: _generation, seq, ...result } = frame;
  return {
    generation: slice.generation,
    seq,
    result,
    lastFinished: result.outcome === "updating" ? slice.lastFinished : result,
  };
}
