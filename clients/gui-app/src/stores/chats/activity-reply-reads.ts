import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";
import { whenIdle } from "@/lib/when-idle";
import type { OpenChatRangeResponse } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { contentBlocksById } from "@traycer/protocol/persistence/chat-transcript/pinned-todo-fold";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { TRANSCRIPT_RANGE_MAX_BYTES } from "@traycer/protocol/persistence/chat-transcript/read-range";
import type { OutsidePost } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  MAX_HISTORY_READ_ROWS,
  transcriptHydrationGaps,
  type OrdinalRange,
  type TranscriptWindow,
} from "./transcript-window";

type Credit = Pick<OutsidePost, "status" | "answers">;
export interface ActivityReply {
  readonly bodyDigest: string;
  readonly credits: readonly Credit[];
}

function collectCredits(
  credits: Credit[],
  block: OpenContentBlock | undefined,
  target: string | undefined,
): void {
  if (block?.type !== "tool_call" && block?.type !== "text") return;
  const answers = block.answersEvent?.messageId ?? target;
  if (!answers) return;
  if (block.externalReply?.status === "posted")
    credits.push({ answers, status: "posted" });
  if (block.type !== "tool_call" || !block.connectorPost) return;
  const post = block.connectorPost;
  if (post.status !== "failed" || !post.dismissed)
    credits.push({ answers, status: post.status });
}

// A range can contain several turns which reuse block IDs. Resolve each
// slice against just its own messages before discarding the bodies.
function deliveries(
  chatId: string,
  range: OpenChatRangeResponse,
  targets: ReadonlyMap<string, string | undefined>,
) {
  const byId = new Map(
    range.messages.map((message) => [message.messageId, message]),
  );
  const result = new Map<string, Credit[]>();
  for (const { rowId, source } of projectTranscriptRows({
    chatId,
    activeTurnId: null,
    messages: range.messages,
    events: range.events,
  })) {
    if (source.kind !== "assistant-slice" || !targets.has(rowId)) continue;
    const blocks = contentBlocksById(
      source.messageIds.flatMap((id) => byId.get(id) ?? []),
    );
    const credits: Credit[] = [];
    for (const id of source.blockIds) {
      collectCredits(credits, blocks.get(id), targets.get(rowId));
    }
    if (credits.length) result.set(rowId, credits);
  }
  return result;
}

/** Posts in a mixed turn can answer an arrival across any number of cuts.
 * Share the search across mounted headers and tabs on this transcript. */
export function activityReplyReads(read: () => void) {
  const readers = new Set<{ after: number }>();
  const facts = new Map<string, ActivityReply>();
  const arrivalIds = new WeakMap<TranscriptWindow["skeleton"], Set<string>>();
  const watched = new Map<string, number>();
  const pending = new Set<string>();
  const continuations = new Map<number, string>();
  const credited = new Set<string>();
  const asked = new Map<string, string>();
  const answered = new Map<string, string>();
  let index: TranscriptWindow["skeleton"] | null = null;
  let connection = -1;
  let cursor = 0;
  let first = Infinity;
  let cancel: (() => void) | null = null;

  function schedule(): void {
    if (!readers.size || cancel) return;
    cancel = whenIdle(() => {
      cancel = null;
      read();
    });
  }

  function watch(after: number, targets: readonly string[]): () => void {
    const reader = { after };
    readers.add(reader);
    for (const id of targets) watched.set(id, (watched.get(id) ?? 0) + 1);
    if (after < first) {
      first = after;
      cursor = after + 1;
    }
    schedule();
    return () => {
      if (!readers.delete(reader)) return;
      for (const id of targets) {
        const count = watched.get(id);
        if (count && count > 1) watched.set(id, count - 1);
        else watched.delete(id);
      }
      if (after === first) {
        first = Infinity;
        for (const item of readers) first = Math.min(first, item.after);
      }
      if (readers.size) return;
      cancel?.();
      cancel = null;
      index = null;
    };
  }

  function resume(window: TranscriptWindow, epoch: number): void {
    if (connection !== epoch) {
      connection = epoch;
      asked.clear();
      continuations.clear();
      index = null;
    }
    if (index !== window.skeleton) {
      index = window.skeleton;
      credited.clear();
      cursor = first + 1;
    }
    cursor = Math.max(first + 1, cursor);
  }

  function next(window: TranscriptWindow, epoch: number): OrdinalRange | null {
    resume(window, epoch);
    let start = cursor;
    let bytes = 0;
    while (
      cursor < window.skeleton.length &&
      cursor - start < MAX_HISTORY_READ_ROWS
    ) {
      const entry = window.skeleton[cursor];
      const digest =
        entry?.outside?.kind === "mixed" ? entry.bodyDigest : undefined;
      if (
        entry &&
        digest !== undefined &&
        asked.get(entry.rowId) !== digest &&
        answered.get(entry.rowId) !== digest &&
        transcriptHydrationGaps(window, {
          fromOrdinal: cursor,
          toOrdinal: cursor + 1,
        }).length
      ) {
        if (
          cursor > start &&
          bytes + entry.byteLength > TRANSCRIPT_RANGE_MAX_BYTES
        )
          break;
        bytes += entry.byteLength;
        continuations.delete(cursor);
        asked.set(entry.rowId, digest);
      } else {
        if (cursor > start) break;
        start++;
      }
      cursor++;
    }
    return cursor === start ? null : { fromOrdinal: start, toOrdinal: cursor };
  }

  // An estimate may fit the budget while the actual encoded page does not.
  // Only positive progress proves the remaining rows were never attempted.
  function resumeShortPage(
    window: TranscriptWindow,
    range: OpenChatRangeResponse,
    end: number,
  ): void {
    const at = range.truncatedAtOrdinal;
    if (
      at === undefined ||
      !range.rowIds.length ||
      at !== range.fromOrdinal + range.rowIds.length ||
      at >= end
    )
      return;
    for (let i = at; i < end; i++) {
      const entry = window.skeleton[i];
      if (entry && asked.get(entry.rowId) === entry.bodyDigest) {
        continuations.set(i, entry.rowId);
        asked.delete(entry.rowId);
      }
    }
    cursor = Math.min(cursor, at);
  }

  // A held row is replanned before the idle search runs. Its new request
  // owns the omitted portion too, even when the planner splits it again.
  function claimContinuation(
    window: TranscriptWindow,
    range: OrdinalRange,
  ): boolean {
    if (!continuations.size) return false;
    let claimed = false;
    for (let i = range.fromOrdinal; i < range.toOrdinal; i++) {
      const id = continuations.get(i);
      if (id === undefined) continue;
      continuations.delete(i);
      const entry = window.skeleton[i];
      if (entry?.rowId !== id || entry.outside?.kind !== "mixed") continue;
      asked.set(id, entry.bodyDigest);
      claimed = true;
    }
    return claimed;
  }

  function accept(
    window: TranscriptWindow,
    range: OpenChatRangeResponse,
    chatId: string,
    end: number,
  ): TranscriptWindow {
    if (window.invalidated || window.epoch !== range.epoch) return window;
    resumeShortPage(window, range, end);
    const targets = new Map<string, string | undefined>();
    for (const [offset, id] of range.rowIds.entries()) {
      const entry = window.skeleton[range.fromOrdinal + offset];
      if (
        entry?.outside?.kind !== "mixed" ||
        entry.rowId !== id ||
        asked.get(id) !== entry.bodyDigest ||
        range.incompleteRowIds?.includes(id)
      )
        continue;
      targets.set(id, entry.outside.target);
      asked.delete(id);
      answered.set(id, entry.bodyDigest);
    }
    const replies = deliveries(chatId, range, targets);
    if (!replies.size) return window;
    return publishCredits(window, replies);
  }

  // A mixed post may name a plain input or a message in another chat. Such
  // replies cannot change a line here. Build the lookup only on the first
  // actual post for this index, never on a token or for an ordinary chat.
  function publishCredits(
    window: TranscriptWindow,
    replies: ReadonlyMap<string, Credit[]>,
  ): TranscriptWindow {
    let arrivals = arrivalIds.get(window.skeleton);
    if (!arrivals) {
      arrivals = new Set<string>();
      for (const entry of window.skeleton) {
        const fact = entry?.outside;
        if (fact?.kind === "arrival") arrivals.add(fact.messageId);
      }
      arrivalIds.set(window.skeleton, arrivals);
    }
    let changed = false;
    for (const [id, credits] of replies) {
      const bodyDigest = answered.get(id);
      if (!bodyDigest) continue;
      for (const { answers, status } of credits) {
        if (!answers || !arrivals.has(answers)) continue;
        facts.set(id, { bodyDigest, credits });
        const key = status + ":" + answers;
        if (credited.has(key)) continue;
        credited.add(key);
        if (watched.has(answers)) changed = true;
        else pending.add(answers);
      }
    }
    return changed ? publish(window) : window;
  }

  function publish(window: TranscriptWindow): TranscriptWindow {
    pending.clear();
    return { ...window, activityReplies: { get: (id) => facts.get(id) } };
  }

  // A newly mounted line may already have its answer in the shared table.
  function reveal(
    window: TranscriptWindow,
    targets: readonly string[],
  ): TranscriptWindow {
    return pending.size && targets.some((id) => pending.has(id))
      ? publish(window)
      : window;
  }

  return { watch, reveal, schedule, next, claimContinuation, accept };
}
