import { landedAnchorRemovedAt } from "./anchor-removed";
import { chatRecordKey } from "./chat-record-head";

/**
 * The open task's listed chats as an agent reference reads them: one entry per
 * owner and chat, so two owners' chats under one storage id stay two agents.
 * Main-thread state beside the record table, which keeps one viewer-filtered
 * chat per storage id and so cannot say who else holds the id.
 *
 * A snapshot restates every entry and every public id, and a stream delta
 * restates its own row, so a value the host no longer states never outlives
 * the answer that dropped it. A snapshot cannot undo a delta written after it
 * was asked: each delta write is stamped with this plane's own counter, the
 * list request captures the counter when it leaves, and a snapshot keeps any
 * entry, or any removal, stamped after that.
 */
export interface ChatRecordRef {
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly hostId: string;
  readonly title: string;
  /**
   * `null` when the host knows none; `undefined` when the host's surface
   * predates the field. Either way the row has none to match.
   */
  readonly publicId: string | null | undefined;
  /** The host is still converting this chat from a terminal agent: nothing opens it yet. */
  readonly pendingMove: boolean;
  /**
   * On a thread whose starting message was removed from its bot's chat: what
   * draws another owner's thread as started from a deleted message, read by
   * owner and chat since the chat table holds the viewer's chats only.
   * Fill-only while the entry lives; it goes with the entry.
   */
  readonly anchorRemovedAt: number | undefined;
  /** The counter at the delta that wrote this entry; `null` for a snapshot's. */
  readonly deltaSeq: number | null;
}

export interface ChatRecordRefs {
  readonly byKey: Readonly<Record<string, ChatRecordRef>>;
  /** The counter at each chat's last stream removal, while a snapshot asked before it may still land. */
  readonly removedAt: Readonly<Record<string, number>>;
  /**
   * The entries this plane held for this viewer and has since dropped (a
   * removal, or a snapshot that no longer lists them), by key, until a row
   * brings them back. Another source must not speak for a chat this viewer
   * has lost here.
   */
  readonly lost: Readonly<Record<string, true>>;
  /** Advanced by every delta write. */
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
  readonly title: string;
  readonly publicId?: string | null | undefined;
  readonly pendingMove: boolean;
  readonly anchorRemovedAt?: number | undefined;
}

export const EMPTY_CHAT_RECORD_REFS: ChatRecordRefs = Object.freeze({
  byKey: Object.freeze({}),
  removedAt: Object.freeze({}),
  lost: Object.freeze({}),
  seq: 0,
  viewerGeneration: 0,
});

/** `held` is the entry this row replaces, whose removed start it keeps. */
function refOf(
  row: ChatRecordRefRow,
  publicIdStated: boolean,
  held: ChatRecordRef | undefined,
  deltaSeq: number | null,
): ChatRecordRef {
  return {
    chatId: row.chatId,
    ownerUserId: row.ownerUserId,
    hostId: row.originHostId,
    title: row.title,
    publicId: publicIdStated ? row.publicId : undefined,
    pendingMove: row.pendingMove,
    anchorRemovedAt: landedAnchorRemovedAt(
      row.anchorRemovedAt,
      held?.anchorRemovedAt,
    ),
    deltaSeq,
  };
}

/** `held`'s lost keys, plus every key it held that `byKey` no longer has, less those `byKey` holds. */
function lostAfter(
  held: ChatRecordRefs,
  byKey: Readonly<Record<string, ChatRecordRef>>,
): Readonly<Record<string, true>> {
  const lost: Record<string, true> = {};
  for (const key of Object.keys(held.lost)) {
    if (!Object.hasOwn(byKey, key)) lost[key] = true;
  }
  for (const key of Object.keys(held.byKey)) {
    if (!Object.hasOwn(byKey, key)) lost[key] = true;
  }
  return lost;
}

function sameKeys(
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>,
): boolean {
  const aKeys = Object.keys(a);
  return (
    aKeys.length === Object.keys(b).length &&
    aKeys.every((key) => Object.hasOwn(b, key))
  );
}

function sameRef(a: ChatRecordRef, b: ChatRecordRef): boolean {
  return (
    a.chatId === b.chatId &&
    a.ownerUserId === b.ownerUserId &&
    a.hostId === b.hostId &&
    a.title === b.title &&
    a.publicId === b.publicId &&
    a.pendingMove === b.pendingMove &&
    a.anchorRemovedAt === b.anchorRemovedAt &&
    a.deltaSeq === b.deltaSeq
  );
}

/**
 * A snapshot's rows replacing the held entries. `issuedAtSeq` is the counter
 * the request captured when it left; `null` (no store at dispatch) keeps
 * nothing, and a snapshot asked before a viewer switch is never applied (the
 * store checks the viewer it was asked for). `publicIdStated` is false when the list was answered below the
 * minor that carries the field, whatever the upgraded rows say.
 * Identity-preserving when nothing moved.
 */
export function chatRecordRefsFromSnapshot(
  held: ChatRecordRefs,
  rows: Iterable<ChatRecordRefRow>,
  issuedAtSeq: number | null,
  publicIdStated: boolean,
): ChatRecordRefs {
  const newer = (seq: number | null): boolean =>
    seq !== null && issuedAtSeq !== null && seq > issuedAtSeq;
  const removedAt: Record<string, number> = {};
  for (const [chatId, seq] of Object.entries(held.removedAt)) {
    if (newer(seq)) removedAt[chatId] = seq;
  }
  const byKey: Record<string, ChatRecordRef> = {};
  for (const [key, ref] of Object.entries(held.byKey)) {
    if (newer(ref.deltaSeq)) byKey[key] = ref;
  }
  for (const row of rows) {
    const key = chatRecordKey(row.ownerUserId, row.chatId);
    if (Object.hasOwn(byKey, key) || Object.hasOwn(removedAt, row.chatId)) {
      continue;
    }
    byKey[key] = refOf(
      row,
      publicIdStated,
      Object.hasOwn(held.byKey, key) ? held.byKey[key] : undefined,
      null,
    );
  }
  const next: ChatRecordRefs = {
    byKey,
    removedAt,
    lost: lostAfter(held, byKey),
    seq: held.seq,
    viewerGeneration: held.viewerGeneration,
  };
  return sameRefs(held, next) ? held : next;
}

/** A stream upsert's own row, stated at the stream's negotiated minor. */
export function applyChatRecordRefUpsert(
  held: ChatRecordRefs,
  row: ChatRecordRefRow,
  publicIdStated: boolean,
): ChatRecordRefs {
  const seq = held.seq + 1;
  const key = chatRecordKey(row.ownerUserId, row.chatId);
  const heldRef = Object.hasOwn(held.byKey, key) ? held.byKey[key] : undefined;
  // A removal's fence stays until a snapshot asked after it consumes it: the
  // recreated row survives that older snapshot by its own stamp, and every
  // other row the snapshot holds under the id stays withdrawn.
  const byKey = {
    ...held.byKey,
    [key]: refOf(row, publicIdStated, heldRef, seq),
  };
  return {
    byKey,
    removedAt: held.removedAt,
    lost: Object.hasOwn(held.lost, key) ? lostAfter(held, byKey) : held.lost,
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
    lost: {},
    seq: held.seq + 1,
    viewerGeneration: held.viewerGeneration + 1,
  };
}

/** A stream removal: every owner's entry under the chat id, as the record table drops it. */
export function applyChatRecordRefRemoval(
  held: ChatRecordRefs,
  chatId: string,
): ChatRecordRefs {
  const seq = held.seq + 1;
  const byKey: Record<string, ChatRecordRef> = {};
  for (const [key, ref] of Object.entries(held.byKey)) {
    if (ref.chatId !== chatId) byKey[key] = ref;
  }
  return {
    byKey,
    removedAt: { ...held.removedAt, [chatId]: seq },
    lost: lostAfter(held, byKey),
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
  if (!sameKeys(a.lost, b.lost)) return false;
  const aRemoved = Object.keys(a.removedAt);
  const bRemoved = Object.keys(b.removedAt);
  return (
    aRemoved.length === bRemoved.length &&
    bRemoved.every(
      (chatId) =>
        Object.hasOwn(a.removedAt, chatId) &&
        a.removedAt[chatId] === b.removedAt[chatId],
    )
  );
}
