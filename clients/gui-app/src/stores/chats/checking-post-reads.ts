import { whenIdle } from "@/lib/when-idle";
import type { OpenChatRangeResponse } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";
import { contentBlocksById } from "@traycer/protocol/persistence/chat-transcript/pinned-todo-fold";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { TRANSCRIPT_RANGE_MAX_BYTES } from "@traycer/protocol/persistence/chat-transcript/read-range";
import {
  MAX_HISTORY_READ_ROWS,
  transcriptHydrationGaps,
  type OrdinalRange,
  type TranscriptWindow,
} from "./transcript-window";

interface ScannedPost {
  readonly target: string;
  readonly kind: "checking" | "confirmedInGaps";
}

export interface CheckingPosts {
  readonly bodyDigest: string;
  readonly posts: readonly ScannedPost[];
}

function collectPost(
  posts: ScannedPost[],
  block: OpenContentBlock | undefined,
  fallbackTarget: string | undefined,
): void {
  if (block?.type !== "tool_call" && block?.type !== "text") return;
  const target = block.answersEvent?.messageId ?? fallbackTarget;
  if (!target) return;
  const status =
    block.type === "tool_call" ? block.connectorPost?.status : undefined;
  if (status === "checking") posts.push({ target, kind: "checking" });
  if (status === "posted" || block.externalReply?.status === "posted")
    posts.push({ target, kind: "confirmedInGaps" });
}

// A range can contain several turns which reuse block IDs. Resolve each
// slice against just its own messages before discarding the bodies.
function scanPosts(
  chatId: string,
  range: OpenChatRangeResponse,
  targets: ReadonlyMap<string, string | undefined>,
) {
  const byId = new Map(
    range.messages.map((message) => [message.messageId, message]),
  );
  const result = new Map<string, ScannedPost[]>();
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
    const posts: ScannedPost[] = [];
    for (const id of source.blockIds) {
      collectPost(posts, blocks.get(id), targets.get(rowId));
    }
    if (posts.length) result.set(rowId, posts);
  }
  return result;
}

/** Share reads for in-progress posts across mounted headers and tabs. */
export function checkingPostReads(read: () => void) {
  const readers = new Set<{ after: number }>();
  const facts = new Map<string, CheckingPosts>();
  const watched = new Map<string, number>();
  const pending = new Set<string>();
  const continuations = new Map<number, string>();
  const seenTargets = {
    checking: new Set<string>(),
    confirmedInGaps: new Set<string>(),
  };
  const asked = new Map<string, string>();
  const scanned = new Map<string, string>();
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
      seenTargets.checking.clear();
      seenTargets.confirmedInGaps.clear();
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
        scanned.get(entry.rowId) !== digest &&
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
      scanned.set(id, entry.bodyDigest);
    }
    return remember(window, scanPosts(chatId, range, targets));
  }

  function remember(
    window: TranscriptWindow,
    rows: ReadonlyMap<string, readonly ScannedPost[]>,
  ): TranscriptWindow {
    // Older indexes may reveal a retry's original delivery id only on hydration.
    // Keep its target until a mounted line asks for it.
    let changed = false;
    for (const [id, posts] of rows) {
      const bodyDigest = scanned.get(id);
      if (!bodyDigest) continue;
      facts.set(id, { bodyDigest, posts });
      for (const { target, kind } of posts) {
        if (seenTargets[kind].has(target)) continue;
        seenTargets[kind].add(target);
        if (watched.has(target)) changed = true;
        else pending.add(target);
      }
    }
    return changed ? publish(window) : window;
  }

  function publish(window: TranscriptWindow): TranscriptWindow {
    pending.clear();
    return { ...window, checkingPosts: { get: (id) => facts.get(id) } };
  }

  // A newly mounted line may already have a post in the shared table.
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
