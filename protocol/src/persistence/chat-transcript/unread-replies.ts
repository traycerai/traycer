import type { ChatUnreadRepliesResponse } from "../../host/agent/gui/subscribe-windowed";
import type {
  OpenChatEvent,
  OpenContentBlock,
  OpenMessage,
} from "../epic/open-harness-records";
import type { FocusedSegment } from "./focused-segments";
import { focusedTurnSlices } from "./focused-turn";
import { assistantTurnKey } from "./fork-boundary";
import { personMessageOf } from "./person-message";
import {
  isRecoveryReply,
  isReplyBubble,
  isReplySend,
  isUnreadReply,
  type ReplyWindow,
} from "./reply-bubble";
import type { TranscriptRowDescriptor } from "./row-projection";

/** All the canonical slices of one turn, even when its records are reduced. */
export interface UnreadReplyTurn {
  readonly rows: readonly Pick<
    TranscriptRowDescriptor,
    "rowId" | "source" | "createdAt"
  >[];
  readonly messages: readonly OpenMessage[];
  readonly events: readonly OpenChatEvent[];
  readonly reduced: boolean;
}

interface Reply {
  readonly blockId: string;
  readonly at: number;
}

/**
 * The same sends that the app promotes to text. A card lifts its child sends
 * into the card's row, never the original slice of the child's block. Only
 * top-level recovery text survives the app's projection.
 */
function* replies(
  segments: readonly FocusedSegment[],
  nested: boolean,
): Generator<Reply> {
  for (const { id, kind, block, children } of segments) {
    if (kind === "card") {
      yield* replies(children, true);
    } else if (kind === "tool" && block.type === "tool_call") {
      const request = block.request;
      if (
        isReplySend(
          personMessageOf(block),
          request !== undefined &&
            request !== null &&
            (request.input !== null || request.secret !== null),
        )
      ) {
        yield { blockId: id, at: block.startedAt ?? block.timestamp };
      }
    } else if (
      !nested &&
      kind === "text" &&
      block.type === "text" &&
      isRecoveryReply(block) &&
      isReplyBubble({ kind, browserSession: block.browserSession })
    ) {
      yield { blockId: id, at: block.timestamp };
    }
  }
}

/** A restart invalidates the preceding end. A row anchor is never an end. */
function lifecycle(events: readonly OpenChatEvent[], key: string) {
  let start: number | null = null;
  let end: number | null = null;
  // A restart clears the end used for the cutoff, but cannot undo a clock
  // rollback we have already observed in the lifecycle of this turn.
  let previous = -Infinity;
  let skew = false;
  for (const event of events) {
    if (event.turnId !== key) continue;
    switch (event.type) {
      case "turn.started":
        start ??= event.timestamp;
        end = null;
        break;
      case "turn.completed":
      case "turn.stopped":
      case "turn.interrupted":
        end = Math.max(end ?? event.timestamp, event.timestamp);
        break;
      default:
        continue;
    }
    if (event.timestamp < previous) skew = true;
    previous = event.timestamp;
  }
  return { start, end, skew };
}

type Answer = Exclude<ChatUnreadRepliesResponse, { count: null }> | null;

type Progress = "continue" | "done" | "unknown";

/**
 * Feed complete turns newest first. A caller that runs out of rows or bytes
 * before completing the next turn must return null without calling finish.
 *
 * Bot turns normally run serially. Count the entire boundary turn and stop
 * on its real end at or before the last visit. This assumes clocks across
 * turns progress in order. We refuse visible overlap, but a clock rollback
 * entirely beyond the boundary can hide an earlier turn with a later send
 * and undercount. It cannot change the transcript or its read position.
 */
export class UnreadReplyWalk {
  private readonly visited = new Set<string>();
  private result: Answer = {
    count: 0,
    firstRowId: null,
    firstBlockId: null,
  };
  private newerStart: number | null = null;

  constructor(private readonly window: ReplyWindow) {}

  public add(turn: UnreadReplyTurn): Progress {
    if (this.result === null) return "unknown";
    const slices = turn.rows.flatMap(({ rowId, source }) =>
      source.kind === "assistant-slice" ? [{ rowId, source }] : [],
    );
    const first = slices[0];
    if (first === undefined) return "continue";
    const key = first.source.turnKey;
    if (this.visited.has(key)) return "continue";
    this.visited.add(key);
    const blocksById = new Map<string, OpenContentBlock>();
    let harnessId: string | null = null;
    for (const message of turn.messages) {
      if (message.role !== "assistant") continue;
      if (assistantTurnKey(message) !== key) return this.unknown();
      harnessId ??= message.sender.harnessId;
      for (const block of message.blocks) {
        if (blocksById.has(block.blockId)) return this.unknown();
        blocksById.set(block.blockId, block);
      }
    }
    // A Focused copy intentionally omits private work. Use the same mapping
    // of surviving blocks to slices as focused-body's drawsAlike check.
    const rows = new Map<number, string>();
    for (const { rowId, source } of slices) {
      if (source.turnKey !== key || rows.has(source.chunkIndex))
        return this.unknown();
      rows.set(source.chunkIndex, rowId);
    }
    const models = focusedTurnSlices({
      blocksById,
      harnessId,
      events: turn.events,
      slices: slices.map(({ source }) => ({
        chunkIndex: source.chunkIndex,
        split: source.split,
        blockIds: turn.reduced
          ? source.blockIds.filter((id) => blocksById.has(id))
          : source.blockIds,
      })),
    });
    if (models === "unknown") return this.unknown();
    const { start, end, skew } = lifecycle(turn.events, key);
    if (skew) return this.unknown();
    if (
      end !== null &&
      ((start !== null && end < start) ||
        (this.newerStart !== null && end > this.newerStart))
    )
      return this.unknown();
    let firstReply: { firstRowId: string; firstBlockId: string } | null = null;
    let count = 0;
    for (const [index, model] of models) {
      if (model.hidden) continue;
      const rowId = rows.get(index);
      if (!rowId) return this.unknown();
      for (const { blockId, at } of replies(model.segments, false)) {
        if (
          !blockId ||
          !Number.isFinite(at) ||
          (end !== null && at > end) ||
          (this.newerStart !== null && at > this.newerStart)
        )
          return this.unknown();
        if (!isUnreadReply(this.window, at)) continue;
        firstReply ??= { firstRowId: rowId, firstBlockId: blockId };
        count++;
      }
    }
    if (firstReply !== null)
      this.result = { ...firstReply, count: this.result.count + count };
    this.newerStart = start ?? this.newerStart;
    return end !== null && end <= this.window.after ? "done" : "continue";
  }

  private unknown(): "unknown" {
    this.result = null;
    return "unknown";
  }

  /** Only after reaching the beginning of history or a completed walk. */
  public finish(): Answer {
    return this.result;
  }
}
