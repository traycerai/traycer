import type { ChatRecordWatermark } from "@traycer/protocol/host/epic/chat-records";
import type { GuiHarnessId } from "@traycer/protocol/persistence/epic/schemas";
import { knownHarnessId } from "@/lib/chat/sender-display";
import {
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
  deltaSeq: number | null,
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
    deltaSeq,
  };
}

function sameRef(a: ChatRecordRef, b: ChatRecordRef): boolean {
  return (
    a.chatId === b.chatId &&
    a.ownerUserId === b.ownerUserId &&
    a.hostId === b.hostId &&
    a.ownerEpoch === b.ownerEpoch &&
    a.title === b.title &&
    a.publicId === b.publicId &&
    a.pendingMove === b.pendingMove &&
    a.listedHarnessId === b.listedHarnessId &&
    a.runSettingsSummary === b.runSettingsSummary &&
    a.deltaSeq === b.deltaSeq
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
  const newer = (seq: number | null): boolean =>
    seq !== null && issuedAtSeq !== null && seq > issuedAtSeq;
  const removedAt: Record<string, ChatRecordRefRemoval> = {};
  for (const [key, removal] of Object.entries(held.removedAt)) {
    if (newer(removal.seq)) removedAt[key] = removal;
  }
  const byKey: Record<string, ChatRecordRef> = {};
  for (const [key, ref] of Object.entries(held.byKey)) {
    if (newer(ref.deltaSeq)) byKey[key] = ref;
  }
  for (const row of rows) {
    if (row.ownerEpoch === null) continue;
    const key = chatRecordKey(row.ownerUserId, row.originHostId, row.chatId);
    const rank = chatRecordWatermarkRank(row.ownerEpoch);
    if (
      Object.hasOwn(byKey, key) &&
      rank <= chatRecordWatermarkRank(byKey[key].ownerEpoch)
    ) {
      continue;
    }
    if (Object.hasOwn(removedAt, key) && rank <= removedAt[key].watermark) {
      continue;
    }
    if (
      Object.hasOwn(held.byKey, key) &&
      rank < chatRecordWatermarkRank(held.byKey[key].ownerEpoch)
    ) {
      byKey[key] = held.byKey[key];
      continue;
    }
    byKey[key] = refOf(row, row.ownerEpoch, publicIdStated, null);
  }
  const next: ChatRecordRefs = {
    byKey,
    removedAt,
    seq: held.seq,
    viewerGeneration: held.viewerGeneration,
  };
  return sameRefs(held, next) ? held : next;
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
  // A removal's fence stays until a snapshot asked after it consumes it: the
  // recreated row survives that older snapshot by its own stamp.
  return {
    byKey: {
      ...held.byKey,
      [key]: refOf(row, row.ownerEpoch, publicIdStated, seq),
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

function sameRefs(a: ChatRecordRefs, b: ChatRecordRefs): boolean {
  if (a.seq !== b.seq || a.viewerGeneration !== b.viewerGeneration) {
    return false;
  }
  const aKeys = Object.keys(a.byKey);
  const bKeys = Object.keys(b.byKey);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of bKeys) {
    if (!Object.hasOwn(a.byKey, key) || !sameRef(a.byKey[key], b.byKey[key])) {
      return false;
    }
  }
  const aRemoved = Object.keys(a.removedAt);
  const bRemoved = Object.keys(b.removedAt);
  return (
    aRemoved.length === bRemoved.length &&
    bRemoved.every(
      (key) =>
        Object.hasOwn(a.removedAt, key) &&
        a.removedAt[key].seq === b.removedAt[key].seq &&
        a.removedAt[key].watermark === b.removedAt[key].watermark,
    )
  );
}
