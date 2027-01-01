import type {
  ChatRecordSummaryV17,
  ChatRecordWatermark,
} from "@traycer/protocol/host/epic/chat-records";
import { sessionKeyOf } from "@traycer-clients/shared/replica-runtime";
import { chatRecordKey, chatRecordWatermarkRank } from "./chat-record-head";

/**
 * Which chats the epic's serving host has dropped the records of (cold
 * eviction), as its last `epic.listChatRecords` snapshot said.
 *
 * ## A plane of its own, like the publication head
 *
 * A drop or bring-back writes no registry row. A snapshot or point read
 * carries its state, and a stream at @1.16 restates it even at the same row
 * revision. Older streams do not state it. Keep the fact on the main thread
 * with its record identity and transfer watermark.
 *
 * ## Keyed by `chatId` alone
 *
 * Only a row the serving host holds as its OWN can be `evicted: true`: a
 * replica is not that host's to drop. A host never holds two own rows with
 * one `chatId`, so the id names the chat. A reader pairs it with the serving
 * host, since the fact is about that host's records.
 */

/** One snapshot row's say about the chat's records. */
export type ChatRecordEvictionRow = Pick<
  ChatRecordSummaryV17,
  "chatId" | "evicted"
> & {
  readonly ownerUserId?: string | undefined;
  readonly originHostId?: string | undefined;
  readonly ownerEpoch?: ChatRecordWatermark | null | undefined;
};

export interface AdmittedChatEviction {
  readonly ownerUserId: string;
  readonly chatId: string;
  readonly rank: number;
}

export interface ChatRecordEvictionWatermarks {
  readonly rowRank: (key: string) => number | undefined;
  readonly removalRank: (key: string) => number | undefined;
  readonly latestChatRank: (
    ownerUserId: string,
    chatId: string,
  ) => number | undefined;
  readonly heldEvictedRank: (key: string) => number | undefined;
  readonly noteAdmittedRow: (
    ownerUserId: string,
    originHostId: string,
    chatId: string,
    rank: number,
  ) => void;
  readonly recordAdmittedEvictions: (
    admitted: Map<string, AdmittedChatEviction>,
  ) => void;
}

export const EMPTY_EVICTED_CHAT_IDS: ReadonlySet<string> = new Set();

type QualifiedEvictionRow = ChatRecordEvictionRow & {
  readonly ownerUserId: string;
  readonly originHostId: string;
  readonly ownerEpoch: ChatRecordWatermark;
};

function statesQualifiedWatermark(
  row: ChatRecordEvictionRow,
): row is QualifiedEvictionRow {
  return (
    row.ownerEpoch !== null &&
    row.ownerEpoch !== undefined &&
    row.ownerUserId !== undefined &&
    row.originHostId !== undefined
  );
}

function isBehindChatWatermark(
  rank: number,
  knownChatRank: number | undefined,
  snapshotChatRank: number | undefined,
): boolean {
  return (
    (knownChatRank !== undefined && rank < knownChatRank) ||
    (snapshotChatRank !== undefined && rank < snapshotChatRank)
  );
}

function snapshotRanksByOwnerChat(
  rows: readonly ChatRecordEvictionRow[],
  watermarks: ChatRecordEvictionWatermarks,
): Map<string, number> {
  const ranks = new Map<string, number>();
  for (const row of rows) {
    if (!statesQualifiedWatermark(row)) continue;
    const key = chatRecordKey(row.ownerUserId, row.originHostId, row.chatId);
    const rank = chatRecordWatermarkRank(row.ownerEpoch);
    const removed = watermarks.removalRank(key);
    if (removed !== undefined && rank <= removed) continue;
    const ownerChatKey = sessionKeyOf([row.ownerUserId, row.chatId]);
    const current = ranks.get(ownerChatKey);
    if (current === undefined || rank > current) {
      ranks.set(ownerChatKey, rank);
    }
  }
  return ranks;
}

function admitQualifiedEvictionRow(
  row: QualifiedEvictionRow,
  watermarks: ChatRecordEvictionWatermarks,
  snapshotChatRanks: ReadonlyMap<string, number> | null,
): { readonly key: string; readonly eviction: AdmittedChatEviction } | null {
  const key = chatRecordKey(row.ownerUserId, row.originHostId, row.chatId);
  const rank = chatRecordWatermarkRank(row.ownerEpoch);
  const removed = watermarks.removalRank(key);
  if (removed !== undefined && rank <= removed) return null;
  const knownChatRank = watermarks.latestChatRank(row.ownerUserId, row.chatId);
  const snapshotChatRank = snapshotChatRanks?.get(
    sessionKeyOf([row.ownerUserId, row.chatId]),
  );
  const heldRank = watermarks.rowRank(key);
  if (heldRank !== undefined && rank < heldRank) {
    const heldEvicted = watermarks.heldEvictedRank(key);
    return heldEvicted !== undefined &&
      !isBehindChatWatermark(heldEvicted, knownChatRank, snapshotChatRank)
      ? {
          key,
          eviction: {
            ownerUserId: row.ownerUserId,
            chatId: row.chatId,
            rank: heldEvicted,
          },
        }
      : null;
  }
  if (isBehindChatWatermark(rank, knownChatRank, snapshotChatRank)) return null;
  if (snapshotChatRanks !== null) {
    watermarks.noteAdmittedRow(
      row.ownerUserId,
      row.originHostId,
      row.chatId,
      rank,
    );
  }
  return row.evicted
    ? {
        key,
        eviction: {
          ownerUserId: row.ownerUserId,
          chatId: row.chatId,
          rank,
        },
      }
    : null;
}

/**
 * The set a snapshot states, fenced by each chat's transfer watermark, or the
 * SAME set when it states what is held so a quiet poll publishes no new
 * identity. `retained` carries newer and unlisted facts for a list snapshot,
 * or is null if the caller has yet to admit the supplied rows.
 */
export function evictedChatIdsOfSnapshot(
  held: ReadonlySet<string>,
  rows: readonly ChatRecordEvictionRow[],
  watermarks: ChatRecordEvictionWatermarks,
  retained: ReadonlyMap<string, AdmittedChatEviction> | null,
): ReadonlySet<string> {
  // Full snapshots have folded every eligible rank into the main-thread
  // watermarks. Only previously or currently evicted chats need a lookup.
  if (retained !== null && held.size === 0 && !rows.some((row) => row.evicted))
    return held;
  const snapshotChatRanks =
    retained === null ? snapshotRanksByOwnerChat(rows, watermarks) : null;
  const nextAdmitted = new Map(retained);
  const next = new Set([...nextAdmitted.values()].map(({ chatId }) => chatId));
  for (const row of rows) {
    if (row.ownerEpoch === null) continue;
    if (snapshotChatRanks === null && !row.evicted && !held.has(row.chatId))
      continue;
    if (statesQualifiedWatermark(row)) {
      const admitted = admitQualifiedEvictionRow(
        row,
        watermarks,
        snapshotChatRanks,
      );
      if (admitted !== null) {
        next.add(admitted.eviction.chatId);
        nextAdmitted.set(admitted.key, admitted.eviction);
      }
      continue;
    }
    if (row.evicted) next.add(row.chatId);
  }
  watermarks.recordAdmittedEvictions(nextAdmitted);
  if (next.size === held.size && [...next].every((id) => held.has(id))) {
    return held;
  }
  return next.size === 0 ? EMPTY_EVICTED_CHAT_IDS : next;
}
