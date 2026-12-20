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
  /** The counter at a stream, point, or scoped list write. */
  readonly deltaSeq: number | null;
  /**
   * `null` for a row the list wrote. A row a read by id wrote answers clicks
   * and matches, but no chip is drawn from it: `projected` when the task's
   * projection takes the chat in as well (the viewer's own, or the viewer's
   * team's), so the task holds it only once that lands; `unprojected` for
   * another person's chat, which the projection never holds.
   */
  readonly readById: ChatRecordRefReadById | null;
}

export type ChatRecordRefReadById = "projected" | "unprojected";

export interface ChatRecordRefs {
  readonly byKey: Readonly<Record<string, ChatRecordRef>>;
  /** The counter at each chat's last stream removal, while a snapshot asked before it may still land. */
  readonly removedAt: Readonly<Record<string, number>>;
  /** Ref writes withdrawn by a scoped refresh, keyed by owner and chat id. */
  readonly withdrawnAt: Readonly<Record<string, number>>;
  /** Advanced by a stream, point, or scoped list write. */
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
}

export const EMPTY_CHAT_RECORD_REFS: ChatRecordRefs = Object.freeze({
  byKey: Object.freeze({}),
  removedAt: Object.freeze({}),
  withdrawnAt: Object.freeze({}),
  seq: 0,
  viewerGeneration: 0,
});

function refOf(
  row: ChatRecordRefRow,
  publicIdStated: boolean,
  deltaSeq: number | null,
  readById: ChatRecordRefReadById | null,
): ChatRecordRef {
  return {
    chatId: row.chatId,
    ownerUserId: row.ownerUserId,
    hostId: row.originHostId,
    title: row.title,
    publicId: publicIdStated ? row.publicId : undefined,
    pendingMove: row.pendingMove,
    deltaSeq,
    readById,
  };
}

function sameRef(a: ChatRecordRef, b: ChatRecordRef): boolean {
  return (
    a.chatId === b.chatId &&
    a.ownerUserId === b.ownerUserId &&
    a.hostId === b.hostId &&
    a.title === b.title &&
    a.publicId === b.publicId &&
    a.pendingMove === b.pendingMove &&
    a.deltaSeq === b.deltaSeq &&
    a.readById === b.readById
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
    byKey[key] = refOf(row, publicIdStated, null, null);
  }
  const next: ChatRecordRefs = {
    byKey,
    removedAt,
    withdrawnAt: EMPTY_CHAT_RECORD_REFS.withdrawnAt,
    seq: held.seq,
    viewerGeneration: held.viewerGeneration,
  };
  return sameRefs(held, next) ? held : next;
}

/**
 * A partial list only restates the entries it carries. Stamping each named
 * entry lets a point read distinguish new evidence from an omitted row the
 * snapshot preserved.
 */
export function chatRecordRefsFromScopedSnapshot(
  held: ChatRecordRefs,
  rows: Iterable<ChatRecordRefRow>,
  issuedAtSeq: number,
  options: {
    readonly publicIdStated: boolean;
    readonly replaceAuthority: boolean;
  },
): ChatRecordRefs {
  const seq = held.seq + 1;
  const byKey: Record<string, ChatRecordRef> = {};
  for (const row of rows) {
    const key = chatRecordKey(row.ownerUserId, row.chatId);
    if (
      !Object.hasOwn(byKey, key) &&
      scopedSnapshotMayObserveRef(held, row, issuedAtSeq)
    ) {
      byKey[key] = refOf(row, options.publicIdStated, seq, null);
    }
  }
  const received = Object.keys(byKey).length > 0;
  for (const [key, ref] of Object.entries(held.byKey)) {
    if (
      !Object.hasOwn(byKey, key) &&
      (!options.replaceAuthority || (ref.deltaSeq ?? 0) > issuedAtSeq)
    ) {
      byKey[key] = ref;
    }
  }
  const next = {
    byKey,
    removedAt: options.replaceAuthority
      ? Object.fromEntries(
          Object.entries(held.removedAt).filter(([, at]) => at > issuedAtSeq),
        )
      : held.removedAt,
    withdrawnAt: options.replaceAuthority
      ? EMPTY_CHAT_RECORD_REFS.withdrawnAt
      : afterScopedSnapshotWithdrawals(held.withdrawnAt, issuedAtSeq),
    seq: received ? seq : held.seq,
    viewerGeneration: held.viewerGeneration,
  };
  return sameRefs(held, next) ? held : next;
}

/** Older dispatches cannot settle after this cut. Keep newer exact fences. */
function afterScopedSnapshotWithdrawals(
  held: ChatRecordRefs["withdrawnAt"],
  issuedAtSeq: number,
): ChatRecordRefs["withdrawnAt"] {
  return withoutWithdrawnRefs(
    held,
    Object.keys(held).filter((key) => held[key] <= issuedAtSeq),
  );
}

/** Whether a scoped snapshot may still update this row and its metadata. */
export function scopedSnapshotMayObserveRef(
  held: ChatRecordRefs,
  row: ChatRecordRefRow,
  issuedAtSeq: number,
): boolean {
  const key = chatRecordKey(row.ownerUserId, row.chatId);
  const current = Object.hasOwn(held.byKey, key) ? held.byKey[key] : null;
  return (
    (current?.deltaSeq ?? 0) <= issuedAtSeq &&
    (!Object.hasOwn(held.withdrawnAt, key) ||
      held.withdrawnAt[key] <= issuedAtSeq) &&
    (!Object.hasOwn(held.removedAt, row.chatId) ||
      held.removedAt[row.chatId] <= issuedAtSeq)
  );
}

function withoutWithdrawnRefs(
  held: ChatRecordRefs["withdrawnAt"],
  restored: Iterable<string>,
): ChatRecordRefs["withdrawnAt"] {
  if (held === EMPTY_CHAT_RECORD_REFS.withdrawnAt) return held;
  let next: Record<string, number> | null = null;
  for (const key of restored) {
    if (!Object.hasOwn(held, key)) continue;
    next ??= { ...held };
    delete next[key];
  }
  if (next === null) return held;
  return Object.keys(next).length === 0
    ? EMPTY_CHAT_RECORD_REFS.withdrawnAt
    : next;
}

/** A stream upsert's own row, stated at the stream's negotiated minor. */
export function applyChatRecordRefUpsert(
  held: ChatRecordRefs,
  row: ChatRecordRefRow,
  publicIdStated: boolean,
): ChatRecordRefs {
  const seq = held.seq + 1;
  const key = chatRecordKey(row.ownerUserId, row.chatId);
  // A removal's fence stays until a snapshot asked after it consumes it: the
  // recreated row survives that older snapshot by its own stamp, and every
  // other row the snapshot holds under the id stays withdrawn.
  return {
    ...held,
    byKey: { ...held.byKey, [key]: refOf(row, publicIdStated, seq, null) },
    withdrawnAt: withoutWithdrawnRefs(held.withdrawnAt, [key]),
    seq,
  };
}

/** A row a read by id answered, and whether the task's projection takes it in as well. */
export interface ChatRecordRefPointRead {
  readonly row: ChatRecordRefRow;
  readonly readById: ChatRecordRefReadById;
}

/**
 * Rows a read by id answered, each its id's visible winner, written as stream
 * upserts of their own rows, with their public id when the row states one,
 * and marked {@link ChatRecordRef.readById}. A read of the same listed
 * identity keeps its provenance, including the host. The reader
 * keeps no row of an id whose entries or removal moved while its read was
 * out, so none is older than what it replaces. A row already held as
 * answered changes nothing. Omission in a whole snapshot drops it.
 */
export function applyChatRecordRefPointReads(
  held: ChatRecordRefs,
  reads: Iterable<ChatRecordRefPointRead>,
): ChatRecordRefs {
  let byKey: Record<string, ChatRecordRef> | null = null;
  const restored: string[] = [];
  let seq = held.seq;
  for (const { row, readById } of reads) {
    const key = chatRecordKey(row.ownerUserId, row.chatId);
    const entries = byKey ?? held.byKey;
    const current = Object.hasOwn(entries, key) ? entries[key] : null;
    const ref = refOf(
      row,
      Object.hasOwn(row, "publicId"),
      seq + 1,
      current !== null &&
        current.readById === null &&
        current.hostId === row.originHostId
        ? null
        : readById,
    );
    if (
      current !== null &&
      sameRef(current, { ...ref, deltaSeq: current.deltaSeq })
    ) {
      continue;
    }
    byKey ??= { ...held.byKey };
    byKey[key] = ref;
    restored.push(key);
    seq += 1;
  }
  if (byKey === null) return held;
  return {
    ...held,
    byKey,
    withdrawnAt: withoutWithdrawnRefs(held.withdrawnAt, restored),
    seq,
  };
}

/**
 * `chatIds` a read by id answered have no chat to show: the rows earlier
 * reads wrote for them are withdrawn, as the newer answer says. Rows the list
 * wrote stay. Identity-preserving when there are none.
 */
export function withoutChatRecordRefPointReads(
  held: ChatRecordRefs,
  chatIds: ReadonlySet<string>,
): ChatRecordRefs {
  const kept = Object.entries(held.byKey).filter(
    ([, ref]) => ref.readById === null || !chatIds.has(ref.chatId),
  );
  if (kept.length === Object.keys(held.byKey).length) return held;
  return {
    ...held,
    byKey: Object.fromEntries(kept),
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
    withdrawnAt: EMPTY_CHAT_RECORD_REFS.withdrawnAt,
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
    ...held,
    byKey,
    removedAt: { ...held.removedAt, [chatId]: seq },
    seq,
  };
}

function sameRefs(a: ChatRecordRefs, b: ChatRecordRefs): boolean {
  if (
    a.seq !== b.seq ||
    a.viewerGeneration !== b.viewerGeneration ||
    a.withdrawnAt !== b.withdrawnAt
  ) {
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
      (chatId) =>
        Object.hasOwn(a.removedAt, chatId) &&
        a.removedAt[chatId] === b.removedAt[chatId],
    )
  );
}
