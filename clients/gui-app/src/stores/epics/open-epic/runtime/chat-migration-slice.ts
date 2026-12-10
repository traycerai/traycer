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
 *
 * `running` is the run under way, kept across a snapshot of the same
 * generation the same way, so the restatement's short gap neither closes the
 * progress window nor blinks the row.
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
  /**
   * The newest accepted `updating` result on this binding, until a finished
   * result replaces it; a snapshot of another generation drops it. Absent
   * reads as `null` (a slice built before this field, as tests build one).
   */
  readonly running?: ChatMigrationResult | null;
  /**
   * The runs of the current generation this binding saw under way, by run
   * id: a run that ends before anything could show it still says its result
   * once (`useChatMigrationResultShown`). Absent reads as none.
   */
  readonly seenRunning?: ReadonlySet<number>;
}

const NO_RUNS_SEEN: ReadonlySet<number> = new Set();

export const EMPTY_CHAT_MIGRATION_SLICE: ChatMigrationSlice = {
  generation: null,
  seq: null,
  result: null,
  lastFinished: null,
  running: null,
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
 * A snapshot on the current binding empties the result and keeps the row's;
 * it keeps the run under way only while the generation is the same.
 */
function chatMigrationSnapshot(
  slice: ChatMigrationSlice,
  generation: string | null,
): ChatMigrationSlice {
  return {
    generation,
    seq: null,
    result: null,
    lastFinished: slice.lastFinished,
    running: generation === slice.generation ? (slice.running ?? null) : null,
    seenRunning:
      generation === slice.generation
        ? (slice.seenRunning ?? NO_RUNS_SEEN)
        : NO_RUNS_SEEN,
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
    running: result.outcome === "updating" ? result : null,
    seenRunning: withRunSeen(slice.seenRunning ?? NO_RUNS_SEEN, result),
  };
}

/** `seen`, with `result`'s run when it is under way. */
function withRunSeen(
  seen: ReadonlySet<number>,
  result: ChatMigrationResult,
): ReadonlySet<number> {
  if (result.outcome !== "updating" || seen.has(result.runId)) return seen;
  return new Set([...seen, result.runId]);
}
