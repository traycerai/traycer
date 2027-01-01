import type {
  ChatRecordSummaryV116,
  ChatRecordWatermark,
} from "@traycer/protocol/host/epic/chat-records";
import type { CloudChatSummaryV14 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { GuiHarnessId } from "@traycer/protocol/persistence/epic/schemas";
import { knownHarnessId } from "@/lib/chat/sender-display";
import type { ChatRowIdentity } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  chatRecordBatch,
  chatRecordKey,
  chatRecordWatermarkRank,
  dropChatRecordEntry,
} from "./chat-record-head";

/**
 * The open task's listed chats as an agent reference reads them: one entry per
 * `(ownerUserId, originHostId, chatId)`, so two owners' or two hosts' chats
 * under one storage id stay distinct agents. Main-thread state beside the
 * record table, which keeps one viewer-filtered chat per storage id in its
 * projected slice.
 *
 * A snapshot restates every entry and every public id, and a stream delta
 * restates its own row, so a value the host no longer states never outlives
 * the answer that dropped it. A snapshot cannot undo a delta written after it
 * was asked: each delta write is stamped with this plane's own counter, the
 * list request captures the counter when it leaves, and a snapshot keeps any
 * entry, or any removal, stamped after that. Every write and removal also
 * carries its transfer watermark, and an older watermark than already applied
 * for that `ChatRef` is ignored.
 */
export interface ChatRecordRef {
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly hostId: string;
  readonly ownerEpoch: ChatRecordWatermark;
  readonly title: string;
  /**
   * `null` when the host knows none; `undefined` when the host's surface
   * predates the field. Either way the row has none to match.
   */
  readonly publicId: string | null | undefined;
  /** The host is still converting this chat from a terminal agent: nothing opens it yet. */
  readonly pendingMove: boolean;
  /**
   * The harness this chat's row lists, or `null` when it names none or one
   * this build does not know.
   */
  readonly listedHarnessId: GuiHarnessId | null;
  /** Raw listing, including harnesses this build cannot run. */
  readonly runSettingsSummary: string | null;
  /** The counter at the delta that wrote this entry; `null` for a snapshot's. */
  readonly deltaSeq: number | null;
  /** When a stream frame or accepted read last stated eviction for this copy. */
  readonly evictionSeq?: number | null;
  /** A routeable pool answer read by ID alongside the snapshot. */
  readonly poolRow?: CloudChatSummaryV14;
  /** The membership fact stated by a readable stream frame. */
  readonly frameChatKind?: ChatRecordSummaryV116["chatKind"] | null;
}

export interface ChatRecordRefRemoval {
  readonly seq: number;
  readonly watermark: number;
}

export interface ChatRecordRefs {
  readonly byKey: Readonly<Record<string, ChatRecordRef>>;
  /** The counter and watermark at each `ChatRef`'s last stream removal, while a snapshot asked before it may still land. */
  readonly removedAt: Readonly<Record<string, ChatRecordRefRemoval>>;
  /** Advanced by every applied delta write. */
  readonly seq: number;
  /**
   * Advanced only when the plane is emptied for a new viewer, once per
   * emptying: what a list revision held for these rows is bound to.
   */
  readonly viewerGeneration: number;
}

export interface ChatRecordRefRow {
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly originHostId: string;
  readonly ownerEpoch: ChatRecordWatermark | null;
  readonly title: string;
  readonly publicId?: string | null | undefined;
  readonly pendingMove: boolean;
  readonly runSettingsSummary: string | null;
  readonly evictionObservedAt?: number | undefined;
  readonly poolRow?: CloudChatSummaryV14;
  readonly frameChatKind?: ChatRecordSummaryV116["chatKind"] | null;
}

export interface ChatRecordRefRemovalInput {
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly originHostId: string;
  readonly ownerEpoch: ChatRecordWatermark;
}

export const EMPTY_CHAT_RECORD_REFS: ChatRecordRefs = Object.freeze({
  byKey: Object.freeze({}),
  removedAt: Object.freeze({}),
  seq: 0,
  viewerGeneration: 0,
});

function refOf(
  row: ChatRecordRefRow,
  ownerEpoch: ChatRecordWatermark,
  publicIdStated: boolean,
  sequences: Pick<ChatRecordRef, "deltaSeq" | "evictionSeq">,
): ChatRecordRef {
  return {
    chatId: row.chatId,
    ownerUserId: row.ownerUserId,
    hostId: row.originHostId,
    ownerEpoch,
    title: row.title,
    publicId: publicIdStated ? row.publicId : undefined,
    pendingMove: row.pendingMove,
    listedHarnessId:
      row.runSettingsSummary === null
        ? null
        : knownHarnessId(row.runSettingsSummary),
    runSettingsSummary: row.runSettingsSummary,
    ...sequences,
    ...(row.poolRow === undefined ? {} : { poolRow: row.poolRow }),
    ...(row.frameChatKind === undefined
      ? {}
      : { frameChatKind: row.frameChatKind }),
  };
}

function evictionSeqOf(
  ref: ChatRecordRef | undefined,
  ownerEpoch: ChatRecordWatermark,
): number | null {
  return ref?.ownerEpoch === ownerEpoch ? (ref.evictionSeq ?? null) : null;
}

function matchesSnapshotRow(
  ref: ChatRecordRef,
  row: ChatRecordRefRow,
  publicIdStated: boolean,
): boolean {
  return (
    ref.ownerEpoch === row.ownerEpoch &&
    ref.title === row.title &&
    ref.publicId === (publicIdStated ? row.publicId : undefined) &&
    ref.pendingMove === row.pendingMove &&
    ref.runSettingsSummary === row.runSettingsSummary &&
    ref.deltaSeq === null
  );
}

/**
 * A snapshot's rows replacing the held entries. `issuedAtSeq` is the counter
 * the request captured when it left; `null` (no store at dispatch) keeps
 * nothing, and a snapshot asked before a viewer switch is never applied (the
 * store checks the viewer it was asked for). `publicIdStated` is false when the
 * list was answered below the minor that carries the field, whatever the
 * upgraded rows say. Rows that state no watermark (`ownerEpoch === null`) come
 * from an older host and record nothing. Identity-preserving when nothing moved.
 */
export function chatRecordRefsFromSnapshot(
  held: ChatRecordRefs,
  rows: Iterable<ChatRecordRefRow>,
  issuedAtSeq: number | null,
  publicIdStated: boolean,
): ChatRecordRefs {
  const batch = chatRecordRefBatch(held, issuedAtSeq, publicIdStated);
  for (const row of rows) {
    if (row.ownerEpoch === null) continue;
    batch.add(
      row,
      chatRecordKey(row.ownerUserId, row.originHostId, row.chatId),
    );
  }
  return batch.result();
}

/** The combined snapshot passes the same qualified key to every table. */
export function chatRecordRefBatch(
  held: ChatRecordRefs,
  issuedAtSeq: number | null,
  publicIdStated: boolean,
) {
  const newer = (seq: number | null): boolean =>
    seq !== null && issuedAtSeq !== null && seq > issuedAtSeq;
  let removedAt: Record<string, ChatRecordRefRemoval> | null = null;
  for (const key in held.removedAt) {
    if (!Object.hasOwn(held.removedAt, key) || newer(held.removedAt[key].seq))
      continue;
    removedAt ??= { ...held.removedAt };
    delete removedAt[key];
  }
  const removals = removedAt ?? held.removedAt;
  const keys = Object.keys(held.byKey);
  // Keep stream writes that raced this read ahead of the snapshot's rows.
  // An in-order restatement needs neither a new table nor a set of all keys.
  let seen: Set<string> | null = null;
  /** The held rows a delta named after the request, less those `add` is given. */
  const streamed = new Set<string>();
  if (issuedAtSeq !== null && held.seq > issuedAtSeq) {
    for (const key of keys)
      if (newer(held.byKey[key].deltaSeq)) streamed.add(key);
    seen = new Set(streamed);
  }
  let matched = 0;
  const changed = new Map<string, ChatRecordRef>();
  return {
    held,
    add(row: ChatRecordRefRow, key: string): void {
      streamed.delete(key);
      if (row.ownerEpoch === null) return;
      const rank = chatRecordWatermarkRank(row.ownerEpoch);
      if (Object.hasOwn(removals, key) && rank <= removals[key].watermark)
        return;
      const previous = Object.hasOwn(held.byKey, key)
        ? held.byKey[key]
        : undefined;
      if (seen === null && keys[matched] === key) {
        matched += 1;
      } else {
        seen ??= new Set(keys.slice(0, matched));
        if (seen.has(key)) {
          const current = changed.get(key) ?? previous;
          if (
            current !== undefined &&
            rank <= chatRecordWatermarkRank(current.ownerEpoch)
          )
            return;
        }
        seen.add(key);
      }
      if (
        previous !== undefined &&
        (rank < chatRecordWatermarkRank(previous.ownerEpoch) ||
          matchesSnapshotRow(previous, row, publicIdStated))
      ) {
        return;
      }
      changed.set(
        key,
        refOf(row, row.ownerEpoch, publicIdStated, {
          deltaSeq: null,
          evictionSeq: evictionSeqOf(previous, row.ownerEpoch),
        }),
      );
    },
    /** The held rows a delta named after the request and its answer does not. */
    streamedBesideList(): readonly ChatRowIdentity[] {
      return [...streamed].map((key) => {
        const { ownerUserId, hostId, chatId } = held.byKey[key];
        return { ownerUserId, originHostId: hostId, chatId };
      });
    },
    result(): ChatRecordRefs {
      if (changed.size === 0 && (seen?.size ?? matched) === keys.length) {
        return removedAt === null ? held : { ...held, removedAt };
      }
      const byKey: Record<string, ChatRecordRef> = {};
      const retained =
        seen ?? (matched === keys.length ? keys : keys.slice(0, matched));
      for (const key of retained)
        byKey[key] = changed.get(key) ?? held.byKey[key];
      return { ...held, byKey, removedAt: removals };
    },
  };
}

/** `next` with each row of `kept` as `held` has it, and without those of `ended`. */
export function chatRecordRefsBesideList(
  next: ChatRecordRefs,
  held: ChatRecordRefs,
  kept: readonly ChatRowIdentity[],
  ended: readonly ChatRowIdentity[],
): ChatRecordRefs {
  const byKey = chatRecordBatch(next.byKey);
  for (const row of ended) {
    byKey.write(
      chatRecordKey(row.ownerUserId, row.originHostId, row.chatId),
      undefined,
    );
  }
  for (const row of kept) {
    const key = chatRecordKey(row.ownerUserId, row.originHostId, row.chatId);
    if (Object.hasOwn(held.byKey, key)) byKey.write(key, held.byKey[key]);
  }
  const result = byKey.result();
  return result === next.byKey ? next : { ...next, byKey: result };
}

/** A stream upsert's own row, stated at the stream's negotiated minor. */
export function applyChatRecordRefUpsert(
  held: ChatRecordRefs,
  row: ChatRecordRefRow & { readonly ownerEpoch: ChatRecordWatermark },
  publicIdStated: boolean,
): ChatRecordRefs {
  const key = chatRecordKey(row.ownerUserId, row.originHostId, row.chatId);
  const rank = chatRecordWatermarkRank(row.ownerEpoch);
  const existing = Object.hasOwn(held.byKey, key) ? held.byKey[key] : undefined;
  const removed = Object.hasOwn(held.removedAt, key)
    ? held.removedAt[key]
    : undefined;
  if (
    (existing !== undefined &&
      rank < chatRecordWatermarkRank(existing.ownerEpoch)) ||
    (removed !== undefined && rank < removed.watermark)
  ) {
    return held;
  }
  const seq = held.seq + 1;
  const evictionSeq =
    row.evictionObservedAt ?? evictionSeqOf(existing, row.ownerEpoch);
  // A removal's fence stays until a snapshot asked after it consumes it: the
  // recreated row survives that older snapshot by its own stamp.
  return {
    byKey: {
      ...held.byKey,
      [key]: refOf(row, row.ownerEpoch, publicIdStated, {
        deltaSeq: seq,
        evictionSeq,
      }),
    },
    removedAt: held.removedAt,
    seq,
    viewerGeneration: held.viewerGeneration,
  };
}

/**
 * The plane emptied for a new viewer: no row another viewer's list served is
 * matched or drawn for this one. The counter keeps rising, so a snapshot asked
 * before the switch can keep nothing.
 */
export function chatRecordRefsForNewViewer(
  held: ChatRecordRefs,
): ChatRecordRefs {
  return {
    byKey: {},
    removedAt: {},
    seq: held.seq + 1,
    viewerGeneration: held.viewerGeneration + 1,
  };
}

/** A stream removal: ends one `ChatRef` at and below its watermark. */
export function applyChatRecordRefRemoval(
  held: ChatRecordRefs,
  removal: ChatRecordRefRemovalInput,
): ChatRecordRefs {
  const key = chatRecordKey(
    removal.ownerUserId,
    removal.originHostId,
    removal.chatId,
  );
  const rank = chatRecordWatermarkRank(removal.ownerEpoch);
  const existing = Object.hasOwn(held.byKey, key) ? held.byKey[key] : undefined;
  const previousRemoval = Object.hasOwn(held.removedAt, key)
    ? held.removedAt[key]
    : undefined;
  if (
    (existing !== undefined &&
      rank < chatRecordWatermarkRank(existing.ownerEpoch)) ||
    (previousRemoval !== undefined && rank < previousRemoval.watermark)
  ) {
    return held;
  }
  const seq = held.seq + 1;
  return {
    byKey: dropChatRecordEntry(held.byKey, key),
    removedAt: { ...held.removedAt, [key]: { seq, watermark: rank } },
    seq,
    viewerGeneration: held.viewerGeneration,
  };
}
