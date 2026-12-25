import type { ChatRecordWatermark } from "@traycer/protocol/host/epic/chat-records";
import type { GuiHarnessId } from "@traycer/protocol/persistence/epic/schemas";
import { knownHarnessId } from "@/lib/chat/sender-display";
import {
  chatRecordKey,
  chatRecordWatermarkRank,
  dropChatRecordEntry,
  parseChatRecordKey,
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
  /** The counter at a stream, point, or scoped list write; `null` for a whole snapshot's. */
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

export interface ChatRecordRefRemoval {
  readonly seq: number;
  readonly watermark: number;
}

export interface ChatRecordRefs {
  readonly byKey: Readonly<Record<string, ChatRecordRef>>;
  /** The counter and watermark at each `ChatRef`'s last stream removal, while a snapshot asked before it may still land. */
  readonly removedAt: Readonly<Record<string, ChatRecordRefRemoval>>;
  /** The counter at each `ChatRef` a scoped refresh withdrew, while an answer asked before it may still land. */
  readonly withdrawnAt: Readonly<Record<string, number>>;
  /** Advanced by every applied stream, point, or scoped list write. */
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
  withdrawnAt: Object.freeze({}),
  seq: 0,
  viewerGeneration: 0,
});

function refOf(
  row: ChatRecordRefRow,
  ownerEpoch: ChatRecordWatermark,
  publicIdStated: boolean,
  written: Pick<ChatRecordRef, "deltaSeq" | "readById">,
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
    deltaSeq: written.deltaSeq,
    readById: written.readById,
  };
}

/** Whether two entries of one `ChatRef` say the same, whenever each was written. */
function sameStatedRef(a: ChatRecordRef, b: ChatRecordRef): boolean {
  return (
    a.ownerEpoch === b.ownerEpoch &&
    a.title === b.title &&
    a.publicId === b.publicId &&
    a.pendingMove === b.pendingMove &&
    a.runSettingsSummary === b.runSettingsSummary &&
    a.readById === b.readById
  );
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
  if (issuedAtSeq !== null && held.seq > issuedAtSeq) {
    seen = new Set(keys.filter((key) => newer(held.byKey[key].deltaSeq)));
  }
  let matched = 0;
  const changed = new Map<string, ChatRecordRef>();
  return {
    held,
    add(row: ChatRecordRefRow, key: string): void {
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
          readById: null,
        }),
      );
    },
    result(): ChatRecordRefs {
      // A whole answer restates every entry, withdrawn ones included.
      const { withdrawnAt } = EMPTY_CHAT_RECORD_REFS;
      if (changed.size === 0 && (seen?.size ?? matched) === keys.length) {
        return removedAt === null && held.withdrawnAt === withdrawnAt
          ? held
          : { ...held, removedAt: removals, withdrawnAt };
      }
      const byKey: Record<string, ChatRecordRef> = {};
      const retained =
        seen ?? (matched === keys.length ? keys : keys.slice(0, matched));
      for (const key of retained)
        byKey[key] = changed.get(key) ?? held.byKey[key];
      return { ...held, byKey, removedAt: removals, withdrawnAt };
    },
  };
}

/** The latest transfer watermark rank stated for each chat, by id and then owner. */
type ChatRanks = Map<string, Map<string, number>>;

function stateRank(
  ranks: ChatRanks,
  copy: { readonly chatId: string; readonly ownerUserId: string },
  rank: number,
): void {
  const byOwner = ranks.get(copy.chatId) ?? new Map<string, number>();
  ranks.set(copy.chatId, byOwner);
  byOwner.set(
    copy.ownerUserId,
    Math.max(rank, byOwner.get(copy.ownerUserId) ?? rank),
  );
}

/** Whether `ranks` states a later copy of the chat than one at `rank`, on whichever host. */
function statesLaterCopy(
  ranks: ChatRanks,
  copy: { readonly chatId: string; readonly ownerUserId: string },
  rank: number,
): boolean {
  const latest = ranks.get(copy.chatId)?.get(copy.ownerUserId);
  return latest !== undefined && latest > rank;
}

/** The latest rank among the held copies, that `stays` admits, of each chat in `chatIds`. */
function heldRanks(
  held: ChatRecordRefs,
  chatIds: ReadonlySet<string>,
  stays: (ref: ChatRecordRef) => boolean,
): ChatRanks {
  const ranks: ChatRanks = new Map();
  for (const ref of Object.values(held.byKey)) {
    if (chatIds.has(ref.chatId) && stays(ref)) {
      stateRank(ranks, ref, chatRecordWatermarkRank(ref.ownerEpoch));
    }
  }
  return ranks;
}

/**
 * Whether `ref` is an older copy, by the transfer watermark alone, of a chat
 * an answer named: the answer states that chat moved on from it.
 */
function isOlderCopyOfNamed(named: ChatRanks, ref: ChatRecordRef): boolean {
  return statesLaterCopy(named, ref, chatRecordWatermarkRank(ref.ownerEpoch));
}

/** `byKey` less each older copy of a chat an answer named, the same object when it holds none. */
function withoutOlderCopies(
  byKey: ChatRecordRefs["byKey"],
  named: ChatRanks,
): ChatRecordRefs["byKey"] {
  const entries = Object.entries(byKey);
  const kept = entries.filter(([, ref]) => !isOlderCopyOfNamed(named, ref));
  return kept.length === entries.length ? byKey : Object.fromEntries(kept);
}

/** The entries a partial list names, and the chats they are of. */
interface ScopedSnapshotEntries {
  readonly byKey: Record<string, ChatRecordRef>;
  readonly ranks: ChatRanks;
}

interface ScopedSnapshotOptions {
  readonly publicIdStated: boolean;
  readonly replaceAuthority: boolean;
  /**
   * The copies the person deleted, by key. A row the list names of one makes no
   * entry, and still states that the chat reached it.
   */
  readonly deleted: ReadonlySet<string>;
}

/** Whether a partial list asked for at `issuedAtSeq` leaves a held entry it does not name. */
function staysUnnamed(
  ref: ChatRecordRef,
  issuedAtSeq: number,
  replaceAuthority: boolean,
): boolean {
  return !replaceAuthority || (ref.deltaSeq ?? 0) > issuedAtSeq;
}

/**
 * The entries a partial list restates, each stamped `seq`. A copy older than
 * one that stays held, on whichever host, is no longer the chat's and is
 * left out.
 */
function scopedSnapshotEntries(
  held: ChatRecordRefs,
  rows: ReadonlyArray<ChatRecordRefRow>,
  issuedAtSeq: number,
  options: ScopedSnapshotOptions,
): ScopedSnapshotEntries {
  const byKey: Record<string, ChatRecordRef> = {};
  const ranks: ChatRanks = new Map();
  const heldCopies = heldRanks(
    held,
    new Set(rows.map((row) => row.chatId)),
    (ref) => staysUnnamed(ref, issuedAtSeq, options.replaceAuthority),
  );
  for (const row of rows) {
    if (row.ownerEpoch === null) continue;
    const rank = chatRecordWatermarkRank(row.ownerEpoch);
    // The worker took this row, so the chat did reach this copy, whatever has
    // been written of the entry since.
    stateRank(ranks, row, rank);
    const key = chatRecordKey(row.ownerUserId, row.originHostId, row.chatId);
    if (
      options.deleted.has(key) ||
      !scopedSnapshotMayObserveRef(
        held,
        row,
        issuedAtSeq,
        options.replaceAuthority,
      )
    ) {
      continue;
    }
    if (
      statesLaterCopy(heldCopies, row, rank) ||
      (Object.hasOwn(byKey, key) &&
        rank <= chatRecordWatermarkRank(byKey[key].ownerEpoch))
    ) {
      continue;
    }
    byKey[key] = refOf(row, row.ownerEpoch, options.publicIdStated, {
      deltaSeq: held.seq + 1,
      readById: null,
    });
  }
  return { byKey, ranks };
}

/**
 * The held entries a partial list leaves out and that stay: all of them, less
 * the older copies of a chat it names ({@link isOlderCopyOfNamed}). A list
 * that replaces the authority keeps only what was written after it was asked
 * for.
 */
function entriesOmittedAndKept(
  held: ChatRecordRefs,
  named: ScopedSnapshotEntries,
  issuedAtSeq: number,
  replaceAuthority: boolean,
): readonly (readonly [string, ChatRecordRef])[] {
  return Object.entries(held.byKey).filter(([key, ref]) => {
    if (Object.hasOwn(named.byKey, key)) return false;
    if ((ref.deltaSeq ?? 0) > issuedAtSeq) return true;
    return (
      staysUnnamed(ref, issuedAtSeq, replaceAuthority) &&
      !isOlderCopyOfNamed(named.ranks, ref)
    );
  });
}

/**
 * A partial list restates only the entries it carries: `rows` are those the
 * worker took from it. An entry it leaves out stays, since a list of
 * unarchived chats says nothing about the others
 * ({@link entriesOmittedAndKept} names the exception). Stamping each named
 * entry lets a point read distinguish new evidence from an omitted row the
 * snapshot preserved.
 */
export function chatRecordRefsFromScopedSnapshot(
  held: ChatRecordRefs,
  rows: ReadonlyArray<ChatRecordRefRow>,
  issuedAtSeq: number,
  options: ScopedSnapshotOptions,
): ChatRecordRefs {
  const named = scopedSnapshotEntries(held, rows, issuedAtSeq, options);
  const kept = entriesOmittedAndKept(
    held,
    named,
    issuedAtSeq,
    options.replaceAuthority,
  );
  const received = Object.keys(named.byKey).length > 0;
  const restated = Object.keys(held.byKey).filter((key) =>
    Object.hasOwn(named.byKey, key),
  ).length;
  const dropped = kept.length + restated < Object.keys(held.byKey).length;
  const removedAt = options.replaceAuthority
    ? removalsAfter(held.removedAt, issuedAtSeq)
    : held.removedAt;
  const withdrawnAt = options.replaceAuthority
    ? EMPTY_CHAT_RECORD_REFS.withdrawnAt
    : // Older dispatches cannot settle after this cut. Keep newer exact fences.
      withoutWithdrawnRefs(
        held.withdrawnAt,
        Object.keys(held.withdrawnAt).filter(
          (key) => held.withdrawnAt[key] <= issuedAtSeq,
        ),
      );
  const moved = received || dropped;
  if (
    !moved &&
    removedAt === held.removedAt &&
    withdrawnAt === held.withdrawnAt
  ) {
    return held;
  }
  return {
    byKey: moved ? { ...named.byKey, ...Object.fromEntries(kept) } : held.byKey,
    removedAt,
    withdrawnAt,
    seq: received ? held.seq + 1 : held.seq,
    viewerGeneration: held.viewerGeneration,
  };
}

function removalsAfter(
  held: ChatRecordRefs["removedAt"],
  issuedAtSeq: number,
): ChatRecordRefs["removedAt"] {
  const kept = Object.entries(held).filter(([, { seq }]) => seq > issuedAtSeq);
  return kept.length === Object.keys(held).length
    ? held
    : Object.fromEntries(kept);
}

/**
 * Whether a scoped snapshot may still update this row and its metadata. One
 * that replaces the authority is not held to the watermark the previous one
 * stated.
 */
export function scopedSnapshotMayObserveRef(
  held: ChatRecordRefs,
  row: ChatRecordRefRow,
  issuedAtSeq: number,
  replaceAuthority: boolean,
): boolean {
  if (row.ownerEpoch === null) return false;
  const key = chatRecordKey(row.ownerUserId, row.originHostId, row.chatId);
  const rank = chatRecordWatermarkRank(row.ownerEpoch);
  const current = Object.hasOwn(held.byKey, key) ? held.byKey[key] : null;
  const removal = Object.hasOwn(held.removedAt, key)
    ? held.removedAt[key]
    : null;
  const restates = (ref: ChatRecordRef): boolean => {
    const heldRank = chatRecordWatermarkRank(ref.ownerEpoch);
    return (
      rank > heldRank ||
      ((ref.deltaSeq ?? 0) <= issuedAtSeq &&
        (replaceAuthority || rank === heldRank))
    );
  };
  return (
    (current === null || restates(current)) &&
    (!Object.hasOwn(held.withdrawnAt, key) ||
      held.withdrawnAt[key] <= issuedAtSeq) &&
    (removal === null || removal.seq <= issuedAtSeq || rank > removal.watermark)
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

/** Whether a row at `rank` is older than the entry, or the removal, held for `key`. */
function olderThanHeld(
  held: ChatRecordRefs,
  key: string,
  rank: number,
): boolean {
  return (
    (Object.hasOwn(held.byKey, key) &&
      rank < chatRecordWatermarkRank(held.byKey[key].ownerEpoch)) ||
    (Object.hasOwn(held.removedAt, key) && rank < held.removedAt[key].watermark)
  );
}

/** A stream upsert's own row, stated at the stream's negotiated minor. */
export function applyChatRecordRefUpsert(
  held: ChatRecordRefs,
  row: ChatRecordRefRow & { readonly ownerEpoch: ChatRecordWatermark },
  publicIdStated: boolean,
): ChatRecordRefs {
  const key = chatRecordKey(row.ownerUserId, row.originHostId, row.chatId);
  if (olderThanHeld(held, key, chatRecordWatermarkRank(row.ownerEpoch))) {
    return held;
  }
  const seq = held.seq + 1;
  // A removal's fence stays until a snapshot asked after it consumes it: the
  // recreated row survives that older snapshot by its own stamp.
  return {
    ...held,
    byKey: {
      ...held.byKey,
      [key]: refOf(row, row.ownerEpoch, publicIdStated, {
        deltaSeq: seq,
        readById: null,
      }),
    },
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
 * and marked {@link ChatRecordRef.readById}. A read of a listed entry keeps
 * its provenance. The reader keeps no row of an id whose entries or removal
 * moved while its read was out, so none is older than what it replaces, and
 * one with an older watermark, than its own entry or than another host's copy
 * of the chat, is ignored. A row already held as answered changes nothing.
 * Older copies of a chat it answered go ({@link isOlderCopyOfNamed}).
 * Omission in a whole snapshot drops it.
 */
export function applyChatRecordRefPointReads(
  held: ChatRecordRefs,
  reads: ReadonlyArray<ChatRecordRefPointRead>,
): ChatRecordRefs {
  let byKey: Record<string, ChatRecordRef> | null = null;
  const restored: string[] = [];
  const named: ChatRanks = new Map();
  const heldCopies = heldRanks(
    held,
    new Set(reads.map(({ row }) => row.chatId)),
    () => true,
  );
  let seq = held.seq;
  for (const { row, readById } of reads) {
    if (row.ownerEpoch === null) continue;
    const key = chatRecordKey(row.ownerUserId, row.originHostId, row.chatId);
    const rank = chatRecordWatermarkRank(row.ownerEpoch);
    if (
      olderThanHeld(held, key, rank) ||
      statesLaterCopy(heldCopies, row, rank)
    ) {
      continue;
    }
    stateRank(named, row, rank);
    const entries = byKey ?? held.byKey;
    const current = Object.hasOwn(entries, key) ? entries[key] : null;
    const ref = refOf(row, row.ownerEpoch, Object.hasOwn(row, "publicId"), {
      deltaSeq: seq + 1,
      readById: current !== null && current.readById === null ? null : readById,
    });
    if (current !== null && sameStatedRef(current, ref)) continue;
    byKey ??= { ...held.byKey };
    byKey[key] = ref;
    restored.push(key);
    seq += 1;
  }
  const answered = withoutOlderCopies(byKey ?? held.byKey, named);
  if (answered === held.byKey) return held;
  return {
    ...held,
    byKey: answered,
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
  return { ...held, byKey: Object.fromEntries(kept) };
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

/**
 * Whether the stream removed `chatId` from `hostId`, for whichever owner,
 * since the last whole list. A chat that moved to another host counts.
 */
export function chatRecordRefRemovedFromHost(
  held: ChatRecordRefs,
  chatId: string,
  hostId: string,
): boolean {
  return Object.keys(held.removedAt).some((key) => {
    const removed = parseChatRecordKey(key);
    return removed?.chatId === chatId && removed.hostId === hostId;
  });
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
  if (olderThanHeld(held, key, rank)) return held;
  const seq = held.seq + 1;
  return {
    ...held,
    byKey: dropChatRecordEntry(held.byKey, key),
    removedAt: { ...held.removedAt, [key]: { seq, watermark: rank } },
    seq,
  };
}
