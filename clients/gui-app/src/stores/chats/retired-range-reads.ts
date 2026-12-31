import type { OpenChatRangeResponse } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  pinnedRecordsOf,
  type PinnedRecords,
  type RangeDeclaration,
} from "@/stores/chats/range-record-cache";
import { MAX_OUTSTANDING_HYDRATION_REQUESTS } from "@/stores/chats/recovery-ledger";

/**
 * A read the recovery ledger let go while its answer was still to come. It
 * says nothing about which rows are current: the answer is judged by the index.
 */
export interface RetiredRangeRead {
  readonly sentAt: number;
  readonly reason: "evicted" | "reset";
  /** What completes an answer that left out the records the read declared. */
  readonly declaration: RangeDeclaration | null;
}

/** A complete answer waiting for its part of the new index. */
export interface HeldRangeAnswer {
  readonly range: OpenChatRangeResponse;
  readonly awaited: boolean;
  /** Why its request could not vouch for it. */
  readonly reason: string | null;
  readonly sendToAnswerMs: number | null;
}

interface PinnedAnswer {
  readonly answer: HeldRangeAnswer;
  readonly pinned: PinnedRecords;
  readonly bytes: number;
}

/**
 * The reads of one connection that outlived their place in the ledger, and the
 * answers waiting for the index. One more ledger's worth of reads is kept, and
 * `maxHeldBytes` of answers; the oldest go first.
 */
export function createRetiredRangeReads(maxHeldBytes: number) {
  const reads = new Map<string, RetiredRangeRead>();
  let held: PinnedAnswer[] = [];

  return {
    retire: (requestId: string, read: RetiredRangeRead): void => {
      if (reads.size >= MAX_OUTSTANDING_HYDRATION_REQUESTS) {
        const oldest = reads.keys().next();
        if (!oldest.done) reads.delete(oldest.value);
      }
      reads.set(requestId, read);
    },
    get: (requestId: string): RetiredRangeRead | undefined =>
      reads.get(requestId),
    answered: (requestId: string): void => {
      reads.delete(requestId);
    },
    hold: (answer: HeldRangeAnswer): void => {
      const pinned = pinnedRecordsOf(answer.range);
      let bytes = 0;
      for (const copy of pinned.copies.values()) bytes += copy.bytes;
      held.push({ answer, pinned, bytes });
      let total = held.reduce((sum, entry) => sum + entry.bytes, 0);
      while (total > maxHeldBytes) {
        const oldest = held.shift();
        if (oldest === undefined) break;
        total -= oldest.bytes;
      }
    },
    /** Leave answers beyond the current prefix pinned and in order. */
    takeHeld: (
      ready: (answer: HeldRangeAnswer) => boolean,
    ): readonly HeldRangeAnswer[] => {
      const taken: HeldRangeAnswer[] = [];
      held = held.filter(({ answer }) => {
        if (!ready(answer)) return true;
        taken.push(answer);
        return false;
      });
      return taken;
    },
    /** The records these reads and answers keep in memory. */
    pins: (): readonly PinnedRecords[] => [
      ...[...reads.values()].flatMap(({ declaration }) =>
        declaration === null ? [] : [declaration],
      ),
      ...held.map(({ pinned }) => pinned),
    ],
    clear: (): void => {
      reads.clear();
      held = [];
    },
  };
}
