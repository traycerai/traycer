import {
  sessionKeyOf,
  sessionKeyPartsOf,
} from "@traycer-clients/shared/replica-runtime";
import type {
  ConfirmedChatMutation,
  ScopedChatRefreshOutcome,
  ScopedChatRefreshTarget,
  ScopedChatSnapshotReceipt,
  ScopedChatSnapshotRequest,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
/**
 * The host's store-backed chat records: this plane's answers to
 * `record-table.ts`, plus the pending-creation registry that is chats-only.
 *
 * The reconciliation itself - the request-time fence, the per-row revision
 * guard, the absorbing retractions, the one gated recompute - lives in
 * {@link createRecordTable}. What is
 * here is what the shared algorithm cannot know: that a chat record's identity
 * is its owner, the host it originates on and its id, that a later copy of a
 * chat outranks an earlier one by its transfer watermark, and that this plane
 * holds stand-ins for creations no record has come back for yet.
 */
import type {
  ChatRecordFirstMessageFields,
  ChatRecordRemovalReason,
  ChatRecordRemovalReasonV112,
  ChatRecordWatermark,
  CompatibleChatRecordSummary,
} from "@traycer/protocol/host/epic/chat-records";
import type { RecordListRecencyPatch } from "@traycer/protocol/host/epic/record-list-revision";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import type {
  ChatProjection,
  ChatRetractions,
  ChatsSlice,
  HeldChatRecordRow,
  RecordStandIns,
} from "../types";
import {
  EMPTY_CHATS_SLICE,
  EMPTY_RECORD_STAND_INS,
  FIRST_MESSAGE_WITHOUT_TIME,
} from "../types";
import {
  chatProjectionsEq,
  chatRecordsSlice,
  chatSlicesEq,
  isChatVisibleToUser,
  spliceIdSlice,
} from "../projection-helpers";
import {
  unionPendingChatCreations,
  type PendingChatCreation,
  type PendingChatCreationCloudRow,
  type RetainedChatCreation,
} from "../pending-chat-creations";
import {
  createRecordTable,
  ownerScopedRowKey,
  type RecordTable,
  type RecordSnapshotScope,
} from "./record-table";
import type { RetainedValueSize } from "@/stores/replica-memory/retained-value-size";
import {
  createProvisionalRecordRows,
  type ProvisionalEntry,
} from "./provisional-record-rows";

/**
 * What a mutation the table now backs needs to hear, and when.
 *
 * Called from the ONE seam every chat-record write flows through, BEFORE the
 * change gate can early-return: the optimistic overlay's record-plane
 * provenance marks must be captured while the row exists, and a gate that
 * returned first would lose exactly the rows that arrived without changing the
 * published slice.
 */
export interface ChatRecordTableSources {
  readonly getCurrentUserId: () => string | null;
  readonly onBeforePublish: () => void;
  readonly now: () => number;
}

/**
 * A recomputed table, ready to publish. `null` from a recompute means the
 * change gate held: an answer that says the same thing as the last one writes
 * nothing, so the 20s poll behind it costs no renders while an epic is quiet.
 */
export interface ChatRecordPublication {
  readonly chatRecords: ChatsSlice;
  /**
   * Non-null only when a retraction moved. The retraction map BYPASSES the
   * change gate, because a removal that leaves the slice unchanged - a chat
   * this session never held a record for, opened cross-host from the sidebar -
   * still has to reach the open tab that is rendering it.
   *
   * A `moved` removal is not in it: the chat lives on under its new host, and
   * a tab open on the host it left keeps the state it had.
   */
  readonly chatRetractions: ChatRetractions | null;
}

export interface ChatRecordTable {
  retainedRowSize(): RetainedValueSize;
  /** The slice as last published. The projector reads this as an input. */
  current(): ChatsSlice;
  /**
   * The ingest counter as it stands now - the value a list request captures at
   * dispatch and passes back as `issuedAtSeq`. Monotonic, per session; every
   * accepted row write advances it.
   */
  ingestSeq(): number;
  /**
   * How many snapshot applies the request-time fence held rows back from - the
   * signal a caller declines a list stamp on. See
   * {@link RecordTable.snapshotIncompleteSeq}.
   */
  snapshotIncompleteSeq(): number;
  /** The delta twin - see {@link RecordTable.deltaIncompleteSeq}. */
  deltaIncompleteSeq(): number;
  applyRecords(
    records: readonly CompatibleChatRecordSummary[],
    issuedAtSeq: number | null,
  ): ChatRecordPublication | null;
  /** A list of unarchived rows alone; `null` when the answer is declined. */
  applyScopedRecords(request: ScopedChatSnapshotRequest): {
    readonly publication: ChatRecordPublication | null;
    readonly receipt: ScopedChatSnapshotReceipt;
  } | null;
  /** What a read by id answered for rows a scoped list omitted. */
  settleScopedRefresh(
    outcomes: readonly ScopedChatRefreshOutcome[],
    answeredForViewer: string,
    issuedAtSeq: number,
  ): {
    readonly publication: ChatRecordPublication | null;
    readonly accepted: readonly string[];
  };
  /**
   * The recency patches an `unchanged` list answer carried, for the rows a
   * QUIET write touched since the client's `touchRevision`.
   *
   * Not a partial row update: the shared table applies the recency pair under
   * the same strictly-exceeds rule a full row is applied under, and drops a
   * patch for a row it does not hold.
   */
  applyTouches(
    patches: readonly RecordListRecencyPatch[],
  ): ChatRecordPublication | null;
  applyDelta(delta: ChatRecordDelta): ChatRecordPublication | null;
  /** Runs several of these writes, in order, and publishes once at the end. */
  applyTogether(writes: () => void): ChatRecordPublication | null;
  applyConfirmedMutation(
    mutation: ConfirmedChatMutation,
  ): ChatRecordPublication | null;
  /**
   * Rows a read by id answered, each its id's current visible winner, archived
   * ones included. Applied as point reads: they do not answer the list. A row
   * this table saw deleted, one it wrote after `issuedAtSeq`, and an older
   * copy or revision of a held one are left out. Nothing when the viewer is no
   * longer `answeredForViewer`.
   */
  applyLookedUpRows(
    records: readonly CompatibleChatRecordSummary[],
    answeredForViewer: string,
    issuedAtSeq: number,
  ): ChatRecordPublication | null;
  beginPendingCreation(
    pending: PendingChatCreation,
  ): ChatRecordPublication | null;
  /**
   * Retains creations another session of this epic was holding, as that
   * session retained them: same owner, same `createdAt`. Each passes the same
   * gates a begin does, so a chat this table has seen retracted or deleted is
   * not carried back into view.
   */
  carryPendingCreations(
    creations: readonly RetainedChatCreation[],
  ): ChatRecordPublication | null;
  /** The creations this table still holds open, read at a session swap. */
  retainedCreations(): readonly RetainedChatCreation[];
  /** Whether any creation is held open. */
  holdsPendingCreations(): boolean;
  clearPendingCreation(chatId: string): ChatRecordPublication | null;
  /**
   * Holds the chats a session this one replaced in place was showing, until
   * this table's first list answer - see `provisional-record-rows.ts`. Each
   * keeps the host it was shown on there and is shown with an unknown home, so
   * every write on it stays closed. Not held: a pending creation the replaced
   * session was showing (those come only through the ordered creation carry),
   * or a chat this table has seen retracted, deleted on that host, or
   * dropped.
   */
  carryProvisionalRows(
    chats: ChatsSlice,
    standIns: RecordStandIns,
  ): ChatRecordPublication | null;
  /** The chat half of the rows this table shows that are not records. */
  standIns(): Pick<
    RecordStandIns,
    "pendingChatIds" | "provisionalChatSourceHosts"
  >;
  /** Drops every provisional row: the list read failed. */
  retireProvisionalRows(): ChatRecordPublication | null;
  /**
   * Retires the stand-in for a chat a PUBLISHED cloud row now serves, on the
   * row's `(chatId, ownerHostId)`. `null` when no stand-in matched.
   */
  expirePendingCreationForCloudRow(
    row: PendingChatCreationCloudRow,
  ): ChatRecordPublication | null;
  /**
   * Rebuild for the CURRENTLY signed-in user from the retained raw rows.
   *
   * The slice is keyed on the record id alone and so can only ever represent
   * one owner's rows, which means a user switch has to REBUILD it -
   * re-projecting alone would keep serving the previous identity's selection.
   * Retained rows make that lossless.
   */
  republishForCurrentUser(): ChatRecordPublication | null;
  /** Whether the record plane serves `nodeId` to this viewer right now. */
  servesNodeToViewer(nodeId: string, currentUserId: string | null): boolean;
}

/**
 * A record identity is the chat's `ChatRef`: `(epicId, ownerUserId,
 * originHostId, chatId)`, and this table is already scoped to one epic. The
 * id is host-minted, so two users, or two hosts, can legitimately hold the
 * same one inside a single task. Keying on less would let one of them EVICT
 * or retract the other, which reads as a chat vanishing from the sidebar.
 *
 * Also the key of `pendingCreations`, so a collision could retire the wrong
 * stand-in as well as evict the wrong row.
 */
function chatRefKey(ref: {
  readonly ownerUserId: string;
  readonly originHostId: string;
  readonly chatId: string;
}): string {
  return sessionKeyOf([ref.ownerUserId, ref.originHostId, ref.chatId]);
}

/**
 * The rank a transfer watermark orders copies of one chat by. `unstated`,
 * which only a replica stored before watermarks has, ranks below every stated
 * one: any stated row or removal of the chat replaces it, and it never makes
 * a stated one be ignored.
 */
function watermarkRank(watermark: ChatRecordWatermark): number {
  return watermark === "unstated" ? -1 : watermark;
}

// A remote archive can seed a display row before any viewer content arrives.
const NO_CHAT_CONTENT_REVISION = -1;

/** A list row that states its watermark: the only kind this table records. */
type StatedChatRecord = CompatibleChatRecordSummary & {
  readonly ownerEpoch: ChatRecordWatermark;
};

/**
 * Whether a list row states its watermark. Only an answer upgraded from a host
 * older than `epic.listChatRecords@1.13` states none, and such a host is shown
 * the older-Traycer notice instead of its chats.
 */
function statesWatermark(
  record: CompatibleChatRecordSummary,
): record is StatedChatRecord {
  return record.ownerEpoch !== null;
}

function holdChatRecord(
  row: HeldChatRecordRow & ChatRecordFirstMessageFields,
): HeldChatRecordRow {
  if (row.firstMessageWithoutTime === undefined) return row;
  const { firstMessageWithoutTime: _wireFact, ...held } = row;
  return { ...held, firstMessageAt: FIRST_MESSAGE_WITHOUT_TIME };
}

/**
 * One row per `(ownerUserId, chatId)`, the copy with the highest watermark,
 * for the slice, which names a chat by its id alone. Two copies are held only
 * while a chat moves between hosts, until the removal of the one it left
 * arrives, or for two chats that share an id; of two at one rank, the first
 * held is kept.
 */
function latestCopies(
  rows: readonly HeldChatRecordRow[],
): readonly HeldChatRecordRow[] {
  const latest = new Map<string, HeldChatRecordRow>();
  for (const row of rows) {
    const key = ownerScopedRowKey(row.ownerUserId, row.chatId);
    const held = latest.get(key);
    if (
      held === undefined ||
      watermarkRank(row.ownerEpoch) > watermarkRank(held.ownerEpoch)
    ) {
      latest.set(key, row);
    }
  }
  return latest.size === rows.length ? rows : [...latest.values()];
}

/** The latest transfer watermark of each owner's chat, by {@link ownerScopedRowKey}. */
type LatestCopyRanks = Map<string, number>;

function countCopy(latest: LatestCopyRanks, copy: HeldChatRecordRow): void {
  const chat = ownerScopedRowKey(copy.ownerUserId, copy.chatId);
  const rank = watermarkRank(copy.ownerEpoch);
  latest.set(chat, Math.max(rank, latest.get(chat) ?? rank));
}

/** Whether `latest` has a later copy of the chat than `copy`, on whichever host. */
function hasLaterCopy(
  latest: LatestCopyRanks,
  copy: HeldChatRecordRow,
): boolean {
  const rank = latest.get(ownerScopedRowKey(copy.ownerUserId, copy.chatId));
  return rank !== undefined && rank > watermarkRank(copy.ownerEpoch);
}

/** Whether `held` is newer than `record`, a row of the same copy. */
function holdsNewer(
  held: HeldChatRecordRow,
  record: Pick<HeldChatRecordRow, "ownerEpoch" | "revision">,
): boolean {
  const heldRank = watermarkRank(held.ownerEpoch);
  const rank = watermarkRank(record.ownerEpoch);
  return heldRank === rank ? held.revision > record.revision : heldRank > rank;
}

/**
 * Whether an incoming chat row should REPLACE the one held, on the SNAPSHOT
 * path - the monotonic-`revision` test plus the two pairs it cannot judge.
 *
 * ## 1. A held row whose HOME is unknown
 *
 * The chat plane's own carve-out, narrower than the terminal twin's and for
 * the opposite reason. A delta seeds `docResident: null` for a chat it has
 * never held (see `applyDelta`). For the same viewer and registry copy,
 * a list answer at the same revision fills the home and any admitted facts.
 * An older answer cannot change them. The unknown-home waiver still allows
 * doc answers, viewer changes and confirmed point reads to replace the row.
 *
 * ## 2. Doc over doc
 *
 * The twin's clause, which this plane needed just as much and did not have.
 * `chatRecordSummaryOfDocEntry` reports `revision: 0` on every answer, because
 * `revision` is the registry head seq and a doc entry has no seq - so "strictly
 * exceeds" rejects each refresh and freezes the row at whatever the session's
 * FIRST answer said. Under `@1.1` that answer is a no-doc-replica client's only
 * source for those chats, so the freeze hides a rename, an archive and a
 * reparent alike, until the chat is adopted into the store.
 *
 * Two doc reads are the same authority, and the later one is newer by
 * construction: `readDocResidentSummaries` re-reads the live map on every call.
 *
 * Keyed on `docResident`, and the twin's header argues against exactly that -
 * "a boolean a REGISTRY row may also carry". True THERE, where `docResident`
 * means "the doc map has a copy of me" and `origin` is the store discriminant.
 * Here it is the store discriminant: `epic-list-chat-records-resolver` stamps
 * it from `entry.home === "doc"` and its own comment calls it "provenance, not
 * path", while chat `origin` is `own`/`foreign` and answers about WRITE
 * AUTHORITY instead. So the twin's `origin === "doc"` and this plane's
 * `docResident === true` are the same question asked of two different fills,
 * and reaching for `origin` here would waive nothing while silently comparing
 * write authority.
 *
 * ## 3. Same-revision creator provenance
 *
 * For one viewer, an equal-revision `own` stamp is monotonic: list minor 1.9
 * adds the saved creator fact that older list/stream versions report as
 * `foreign`. A later legacy answer cannot revoke that fact. Account changes
 * demote retained rows before merging the next viewer's answer, and a higher
 * revision follows the ordinary revision ordering.
 *
 * Equal-revision creator changes of one copy of the chat (one watermark) keep
 * the own stamp and admit a known home.
 * A confirmed point read can also carry archive facts through the existing
 * unknown-home waiver. Snapshot archive changes follow revision ordering.
 */
function isSameRevisionCreatorOwnershipChange(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow,
): boolean {
  return (
    candidate.revision === held.revision &&
    candidate.ownerEpoch === held.ownerEpoch &&
    candidate.ownerUserId.startsWith("env_") &&
    candidate.origin !== held.origin
  );
}

/** Carry only across the same record identity and a consistent thread parent. */
function canCarryExternal(
  target: HeldChatRecordRow,
  source: HeldChatRecordRow,
): boolean {
  return (
    sourceOffersExternalThread(source) &&
    sameRecordIdentity(target, source) &&
    targetAcceptsThreadCarry(target, source)
  );
}

/** The source holds an external origin and names a non-empty thread parent. */
function sourceOffersExternalThread(source: HeldChatRecordRow): boolean {
  return (
    source.external !== null &&
    source.external !== undefined &&
    source.threadOf !== undefined &&
    source.threadOf.length > 0
  );
}

/** Both rows are the same chat record, and the source's thread parent agrees. */
function sameRecordIdentity(
  target: HeldChatRecordRow,
  source: HeldChatRecordRow,
): boolean {
  return (
    target.chatId === source.chatId &&
    target.ownerUserId === source.ownerUserId &&
    target.originHostId === source.originHostId &&
    target.ownerEpoch === source.ownerEpoch &&
    target.parentChatId === source.parentChatId &&
    source.parentChatId === source.threadOf
  );
}

/** Neither row is anchored, and both read as the same unanchored thread. */
function targetAcceptsThreadCarry(
  target: HeldChatRecordRow,
  source: HeldChatRecordRow,
): boolean {
  return (
    (source.chatKind === undefined || source.chatKind === "thread") &&
    source.anchorMessageId === undefined &&
    source.anchorAt === undefined &&
    (target.threadOf === undefined || target.threadOf === source.threadOf) &&
    (target.chatKind === undefined || target.chatKind === "thread") &&
    target.anchorMessageId === undefined &&
    target.anchorAt === undefined
  );
}

function matchesPendingRemoteArchive(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow,
): boolean {
  return (
    candidate.ownerEpoch === held.ownerEpoch &&
    held.remoteArchive?.pending === true &&
    candidate.archived === held.remoteArchive.archived
  );
}

function refinesRemoteArchive(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow,
): boolean {
  return (
    candidate.revision === held.revision &&
    candidate.archived !== held.archived &&
    matchesPendingRemoteArchive(candidate, held)
  );
}

function preserveEqualRevisionCreatorOwnership(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow | null,
  sameViewer: boolean,
): HeldChatRecordRow {
  if (held === null || !isSameRevisionCreatorOwnershipChange(candidate, held)) {
    return candidate;
  }
  const fillExternal =
    (held.external === null || held.external === undefined) &&
    canCarryExternal(held, candidate);
  const external = fillExternal ? candidate.external : held.external;
  const originSource =
    fillExternal || (sameViewer && fillsMissingThreadOrigin(candidate, held))
      ? candidate
      : held;
  return {
    ...held,
    origin: "own",
    ...(matchesPendingRemoteArchive(candidate, held)
      ? { archived: candidate.archived, archivedAt: candidate.archivedAt }
      : {}),
    firstMessageAt: mergeFirstMessageAt(candidate, held),
    docResident: held.docResident ?? candidate.docResident,
    parentKind: restatesParentKind(candidate, held)
      ? candidate.parentKind
      : held.parentKind,
    chatKind:
      held.chatKind ??
      (external !== null &&
      external !== undefined &&
      candidate.chatKind !== "thread"
        ? undefined
        : candidate.chatKind),
    ...fillThreadOriginFields(held, originSource),
    external,
  };
}

/** Within one snapshot, keep the final row's fields while merging creator facts. */
function preserveBatchCreatorOwnership(
  candidate: HeldChatRecordRow,
  earlier: HeldChatRecordRow | null,
): HeldChatRecordRow {
  if (earlier === null || candidate.revision !== earlier.revision)
    return candidate;
  const carryExternal =
    !candidate.external && canCarryExternal(candidate, earlier);
  const external = carryExternal ? earlier.external : candidate.external;
  const carryOrigin =
    candidate.ownerUserId.startsWith("env_") &&
    (candidate.origin === "own" || earlier.origin === "own") &&
    fillsMissingThreadOrigin(earlier, candidate);
  return {
    ...candidate,
    origin: isSameRevisionCreatorOwnershipChange(candidate, earlier)
      ? "own"
      : candidate.origin,
    firstMessageAt:
      candidate.ownerEpoch === earlier.ownerEpoch
        ? mergeFirstMessageAt(candidate, earlier)
        : candidate.firstMessageAt,
    docResident: candidate.docResident ?? earlier.docResident,
    chatKind:
      candidate.chatKind ??
      (external && earlier.chatKind !== "thread"
        ? undefined
        : earlier.chatKind),
    ...fillThreadOriginFields(
      candidate,
      carryExternal || carryOrigin ? earlier : candidate,
    ),
    external,
  };
}

function preserveEqualRevisionCreatorPointRead(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow | null,
  sameViewer: boolean,
): HeldChatRecordRow {
  const preserved = preserveEqualRevisionCreatorOwnership(
    candidate,
    held,
    sameViewer,
  );
  return held !== null &&
    held.docResident === null &&
    isSameRevisionCreatorOwnershipChange(candidate, held)
    ? {
        ...preserved,
        archived: candidate.archived,
        archivedAt: candidate.archivedAt,
      }
    : preserved;
}

/**
 * The delta path's bare guard: a strictly newer revision, or a same-revision
 * creator ownership change, replaces the row.
 */
function upsertReplacesHeld(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow,
): boolean {
  return (
    candidate.revision > held.revision ||
    isSameRevisionCreatorOwnershipChange(candidate, held)
  );
}

/**
 * Whether `candidate` states the kind `held` is missing at the same revision:
 * a row held from a reply that did not carry it. A chat's kind is written
 * once, so a row of the same revision fills it and never replaces it.
 */
function fillsMissingKind(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow,
): boolean {
  return (
    candidate.revision === held.revision &&
    held.chatKind === undefined &&
    candidate.chatKind !== undefined
  );
}

/**
 * Whether `candidate` restates its parent's kind at the same revision. The
 * kind is a fact about the parent, which the serving computer states again
 * with no write to the chat (`chatParentKindSchema`), so a row from the same
 * computer naming the same parent at an equal revision carries the newer kind;
 * `unconfirmed` claims nothing and never replaces a stated one. Ordering is the record table's
 * request-time fence: an answer issued before a newer row landed is held back
 * before this test, for a list read and a stream frame alike.
 */
function restatesParentKind(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow,
): boolean {
  return (
    candidate.revision === held.revision &&
    candidate.originHostId === held.originHostId &&
    candidate.parentChatId === held.parentChatId &&
    candidate.parentKind !== undefined &&
    candidate.parentKind !== "unconfirmed" &&
    candidate.parentKind !== held.parentKind
  );
}

function statesParentKind(row: HeldChatRecordRow): boolean {
  return row.parentKind !== undefined && row.parentKind !== "unconfirmed";
}

/**
 * The parent kind a list read or stream frame lands with when it replaces a
 * held row. The kind belongs to the parent the row names: a row from another
 * computer, or naming another parent, lands with its own kind, `unconfirmed`
 * included. For the same parent, a newer revision lands with its own kind; at
 * the same revision, a row that states no kind (`unconfirmed`, or a peer below
 * the field) keeps the stated one held, and a row that states one restates it.
 */
function landedParentKind(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow,
): HeldChatRecordRow["parentKind"] {
  if (
    candidate.originHostId !== held.originHostId ||
    candidate.parentChatId !== held.parentChatId ||
    !statesParentKind(held)
  )
    return candidate.parentKind;
  if (candidate.revision !== held.revision) return candidate.parentKind;
  return statesParentKind(candidate) ? candidate.parentKind : held.parentKind;
}

/**
 * The parent kind a mutation's own point read lands with, over a held row or
 * as a new one. The read is fenced against neither the list nor the stream, so
 * it contributes no kind at any revision: for the same parent the held kind
 * stays, stated or not, and a read naming any other parent, or seeding a row
 * nothing holds, lands `unconfirmed` until the list or the stream states that
 * parent's kind. A row with no parent has no kind to wait for.
 */
function pointReadParentKind(
  read: HeldChatRecordRow,
  held: HeldChatRecordRow | null,
): HeldChatRecordRow["parentKind"] {
  if (held !== null && read.parentChatId === held.parentChatId)
    return held.parentKind;
  return read.parentChatId === null ? read.parentKind : "unconfirmed";
}

/** A missing or null external fact can be filled at the same revision. */
function fillsMissingExternal(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow,
): boolean {
  return (
    candidate.revision === held.revision &&
    (held.external === null || held.external === undefined) &&
    canCarryExternal(held, candidate)
  );
}

/**
 * First acceptance belongs to one copy of the chat. A stated time refines
 * untimed writing, but neither an empty claim nor omission undoes writing.
 */
function mergeFirstMessageAt(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow,
): HeldChatRecordRow["firstMessageAt"] {
  const incoming = candidate.firstMessageAt;
  const previous = held.firstMessageAt;
  if (candidate.revision < held.revision) return previous;
  const sameRevision = candidate.revision === held.revision;
  // At the same revision an older projection may omit a fact already stated.
  if (incoming === undefined && sameRevision) return previous;
  if (
    typeof previous === "number" &&
    (typeof incoming !== "number" ||
      incoming === FIRST_MESSAGE_WITHOUT_TIME ||
      (sameRevision && previous !== FIRST_MESSAGE_WITHOUT_TIME))
  ) {
    return previous;
  }
  return incoming;
}

const THREAD_ORIGIN_FIELDS = [
  "threadOf",
  "anchorMessageId",
  "anchorAt",
] as const;

/** Older views can omit immutable origin fields on the same copy. */
function fillsMissingThreadOrigin(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow,
): boolean {
  return (
    candidate.revision === held.revision &&
    candidate.ownerEpoch === held.ownerEpoch &&
    candidate.parentChatId === held.parentChatId &&
    (held.chatKind === undefined || held.chatKind === "thread") &&
    (candidate.chatKind === undefined || candidate.chatKind === "thread") &&
    !held.external &&
    !candidate.external &&
    THREAD_ORIGIN_FIELDS.some(
      (field) => held[field] === undefined && candidate[field] !== undefined,
    ) &&
    THREAD_ORIGIN_FIELDS.every(
      (field) =>
        held[field] === undefined ||
        candidate[field] === undefined ||
        held[field] === candidate[field],
    )
  );
}

function hasThreadOrigin(row: HeldChatRecordRow): boolean {
  return (
    row.threadOf !== undefined ||
    row.anchorMessageId !== undefined ||
    row.anchorAt !== undefined
  );
}

function fillThreadOriginFields(
  held: HeldChatRecordRow,
  source: HeldChatRecordRow,
): Pick<HeldChatRecordRow, (typeof THREAD_ORIGIN_FIELDS)[number]> {
  return {
    threadOf: held.threadOf ?? source.threadOf,
    anchorMessageId: held.anchorMessageId ?? source.anchorMessageId,
    anchorAt: held.anchorAt ?? source.anchorAt,
  };
}

function fillLandedChatFacts(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow,
  statesRegistryHome: boolean,
  fillOrigin: boolean,
): HeldChatRecordRow {
  const fillExternal = fillsMissingExternal(candidate, held);
  const firstMessageAt = mergeFirstMessageAt(candidate, held);
  const originSource = fillOrigin || fillExternal ? candidate : held;
  const heldThreadOrigin = statesRegistryHome && hasThreadOrigin(held);
  return {
    ...held,
    docResident: statesRegistryHome ? false : held.docResident,
    firstMessageAt,
    parentKind: restatesParentKind(candidate, held)
      ? candidate.parentKind
      : held.parentKind,
    chatKind:
      held.chatKind ??
      ((held.external || heldThreadOrigin) && candidate.chatKind !== "thread"
        ? undefined
        : candidate.chatKind),
    external: fillExternal ? candidate.external : held.external,
    ...fillThreadOriginFields(held, originSource),
  };
}

/** A replacement can omit facts already known about this copy. */
function landedChatRow(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow,
): HeldChatRecordRow {
  const carryExternal =
    (candidate.external === null || candidate.external === undefined) &&
    canCarryExternal(candidate, held);
  let external = candidate.external;
  if (carryExternal) {
    external = held.external;
  }
  return {
    ...candidate,
    parentKind: landedParentKind(candidate, held),
    firstMessageAt: mergeFirstMessageAt(candidate, held),
    chatKind:
      (held.chatKind === "thread" &&
        candidate.chatKind === "bot" &&
        candidate.parentChatId === null &&
        candidate.threadOf === undefined &&
        !held.external) ||
      (external !== null &&
        external !== undefined &&
        held.chatKind !== "thread")
        ? candidate.chatKind
        : (held.chatKind ?? candidate.chatKind),
    external,
    threadOf: carryExternal ? held.threadOf : candidate.threadOf,
  };
}

export function createChatRecordTable(
  sources: ChatRecordTableSources,
): ChatRecordTable {
  const { getCurrentUserId, onBeforePublish, now } = sources;
  /** Confirmed deletions by {@link chatRefKey}. */
  const confirmedDeletions = new Set<string>();
  /**
   * Confirmed deletions by `(originHostId, chatId)`, the scope a deletion
   * sweeps stand-ins at: a stand-in is filed under the viewer who created it,
   * the deletion under the row's authoritative owner, and a host mints its chat
   * ids, so the pair names the one chat whoever either is filed under.
   */
  const confirmedDeletionsOnHost = new Set<string>();
  const hostChatKey = (originHostId: string, chatId: string): string =>
    sessionKeyOf([originHostId, chatId]);
  /** The same deletions by chat alone: all a row with no known host can be checked against. */
  const confirmedDeletedChatIds = new Set<string>();

  /**
   * Locally initiated creations with no record back yet, keyed like the record
   * rows - {@link chatRefKey}, the host being the one the create was sent to -
   * and held in their OWN map rather than seeded into that one.
   *
   * Separate because these are not records and must not be treated as any: the
   * row map's entries carry a per-chat `revision` that the delta path's
   * staleness test compares against, and a synthesized entry would have to
   * invent one. A fabricated `revision: 0` would then make the real row's first
   * delta (also revision 0) read as a replay and be DROPPED - the optimistic
   * row would outlive the truth it stands in for. Held apart, the record path's
   * ordering rules are untouched and the union happens at publish.
   */
  const pendingCreations = new Map<string, RetainedChatCreation>();
  const provisional = createProvisionalRecordRows<
    ChatProjection,
    string | null
  >();
  let shownStandIns: Pick<
    RecordStandIns,
    "pendingChatIds" | "provisionalChatSourceHosts"
  > = EMPTY_RECORD_STAND_INS;
  let publishedStandIns = shownStandIns;
  /** Keeps `shownStandIns` by reference while what it says does not change. */
  const noteShownStandIns = (
    records: ChatsSlice,
    withPending: ChatsSlice,
    shownProvisional: readonly ProvisionalEntry<
      ChatProjection,
      string | null
    >[],
  ): void => {
    const pendingChatIds =
      withPending === records
        ? EMPTY_RECORD_STAND_INS.pendingChatIds
        : withPending.allIds.filter((id) => !Object.hasOwn(records.byId, id));
    const sourceHosts: Record<string, string | null> = {};
    for (const entry of shownProvisional)
      sourceHosts[entry.row.id] = entry.source;
    const previous = shownStandIns;
    const samePending =
      previous.pendingChatIds.length === pendingChatIds.length &&
      previous.pendingChatIds.every((id, i) => pendingChatIds[i] === id);
    const previousHosts = previous.provisionalChatSourceHosts;
    const sameHosts =
      Object.keys(previousHosts).length === shownProvisional.length &&
      shownProvisional.every(
        (entry) =>
          Object.hasOwn(previousHosts, entry.row.id) &&
          previousHosts[entry.row.id] === entry.source,
      );
    if (samePending && sameHosts) return;
    let provisionalChatSourceHosts = sourceHosts;
    if (sameHosts) provisionalChatSourceHosts = previousHosts;
    else if (shownProvisional.length === 0) {
      provisionalChatSourceHosts =
        EMPTY_RECORD_STAND_INS.provisionalChatSourceHosts;
    }
    shownStandIns = {
      pendingChatIds: samePending ? previous.pendingChatIds : pendingChatIds,
      provisionalChatSourceHosts,
    };
  };

  /**
   * The identity this table's rows were answered for, and the only one the
   * host's `own` word is trusted for - see `isChatVisibleToUser`. Table-level:
   * every list SNAPSHOT re-stamps it with the signed-in user, and any other
   * ingest that lands rows (a delta, a touch, a confirmed point read) stamps it
   * only while it is still `null`. So rows that arrived under A keep the stamp
   * A, and after a switch to B the previous identity's `own` rows stop
   * admitting until B's first snapshot lands. `null` until some ingest ran
   * with a profile signed in.
   */
  let answeredForViewer: string | null = null;
  let publishedForViewer = getCurrentUserId();
  let viewerSnapshotRequired = true;
  /** Rows by {@link chatRefKey} whose external thread awaits a full answer. */
  const pendingExternalConfirmation = new Set<string>();
  let pendingSnapshotIncompleteSeq = 0;
  let snapshotViewer: "same" | "changed" | null = null;
  /** The held rows the last scoped lists omitted and a read by id is owed for, by chat id. */
  const refreshTargets = new Map<string, ScopedChatRefreshTarget>();
  let nextRefreshToken = 0;
  let scopedAuthoritySeq = 0;
  let scopedDispatchFloor = 0;
  let lastScopedAnswerSequence = 0;
  let scopedReplay: {
    readonly receipt: ScopedChatSnapshotReceipt;
    readonly ingestSeq: number;
  } | null = null;
  const snapshotStatesRegistryHome = (
    candidate: HeldChatRecordRow,
    held: HeldChatRecordRow,
  ): boolean =>
    snapshotViewer === "same" &&
    held.docResident === null &&
    candidate.docResident === false &&
    candidate.ownerEpoch === held.ownerEpoch;
  /** While a new viewer's answer lands, a same-revision row whose origin moved replaces the held one. */
  const viewerChangeReplacesHeld = (
    candidate: HeldChatRecordRow,
    held: HeldChatRecordRow,
  ): boolean =>
    snapshotViewer === "changed" &&
    candidate.revision === held.revision &&
    candidate.origin !== held.origin;
  const snapshotSupersedesRow = (
    candidate: HeldChatRecordRow,
    held: HeldChatRecordRow,
  ): boolean =>
    viewerChangeReplacesHeld(candidate, held) ||
    upsertReplacesHeld(candidate, held) ||
    (held.docResident === null &&
      !snapshotStatesRegistryHome(candidate, held)) ||
    (held.docResident === true && candidate.docResident === true);
  const refinesHomeOrOrigin = (
    candidate: HeldChatRecordRow,
    held: HeldChatRecordRow,
  ): boolean =>
    candidate.revision === held.revision &&
    (snapshotStatesRegistryHome(candidate, held) ||
      fillsMissingKind(candidate, held) ||
      fillsMissingExternal(candidate, held));
  const refinesThreadOrigin = (
    candidate: HeldChatRecordRow,
    held: HeldChatRecordRow,
  ): boolean =>
    snapshotViewer !== "changed" && fillsMissingThreadOrigin(candidate, held);
  const refinesRow = (
    candidate: HeldChatRecordRow,
    held: HeldChatRecordRow,
  ): boolean =>
    refinesHomeOrOrigin(candidate, held) ||
    refinesThreadOrigin(candidate, held) ||
    refinesRemoteArchive(candidate, held) ||
    restatesParentKind(candidate, held) ||
    (candidate.revision === held.revision &&
      mergeFirstMessageAt(candidate, held) !== held.firstMessageAt);
  const stampIfUnanswered = (): void => {
    if (answeredForViewer === null) answeredForViewer = getCurrentUserId();
  };

  /**
   * Drops this session's creations of `chatId` on `hostId`, whoever they were
   * filed under. A host mints its chat ids, so the pair names one chat.
   */
  const dropPendingCreationsOnHost = (
    chatId: string,
    hostId: string,
  ): boolean => {
    let dropped = false;
    for (const [key, retained] of pendingCreations) {
      if (retained.pending.chatId !== chatId) continue;
      if (retained.pending.hostId !== hostId) continue;
      pendingCreations.delete(key);
      dropped = true;
    }
    return dropped;
  };

  /**
   * Drops the provisional row for `chatId` if it was shown from `hostId`, or
   * from no known host, which a removal on any host may be about.
   */
  const dropProvisionalOnHost = (chatId: string, hostId: string): boolean => {
    const shown = provisional.peek(chatId);
    if (shown === undefined) return false;
    if (shown.source !== null && shown.source !== hostId) return false;
    return provisional.drop(chatId);
  };

  /**
   * Retires the stand-in that an ARRIVING RECORD has just made redundant.
   *
   * Keyed on the record's full identity, not on its id: `chatId` is not
   * globally unique, and a collaborator's legitimate same-id row must not be
   * able to retire the viewer's own in-flight creation - the row that replaces
   * a stand-in has to be the SAME chat, not merely a chat with the same id.
   *
   * One record retires a stand-in filed under ANOTHER owner: an `own` row from
   * the host the creation was sent to. A team host keys the task chat it
   * creates by its environment id, which the create's answer does not carry,
   * so the stand-in is filed under the viewer and the real row arrives under
   * the environment. The host minted the chat and names it `own`, and one host
   * never holds two own rows with one `chatId`, so `(chatId, host)` is that
   * same chat.
   */
  const expirePendingCreationForRecord = (record: HeldChatRecordRow): void => {
    dropProvisionalOnHost(record.chatId, record.originHostId);
    pendingCreations.delete(chatRefKey(record));
    if (record.origin !== "own") return;
    dropPendingCreationsOnHost(record.chatId, record.originHostId);
  };

  /**
   * Retires the stand-in a PUBLISHED cloud row has made redundant, for the
   * chat whose record never reaches this table: a team host's
   * environment-owned chat, which a member's client sees only as the
   * environment arm's cloud row. The row is filed under the environment and
   * the stand-in under the creator, so the owner cannot match; a host mints
   * its chat ids, so `(chatId, ownerHostId)` is the same chat, the same
   * argument as the `own` arm of {@link expirePendingCreationForRecord}.
   */
  const expirePendingCreationForCloudRow = (
    row: PendingChatCreationCloudRow,
  ): boolean => dropPendingCreationsOnHost(row.chatId, row.ownerHostId);

  /**
   * Drops every retained creation for `chatId`, whoever it was registered for.
   *
   * The id-coarse arm, for a create that failed, whose caller knows the id it
   * sent and not the profile that was signed in when the retention happened.
   * It addresses THIS CLIENT'S OWN creations rather than reconciling
   * somebody's record.
   *
   * Scoping it to the CURRENT user instead was considered and
   * rejected: it strands a stand-in for a chat that does not exist whenever the
   * account moves between the request and its refusal, and a ghost row for a
   * chat nobody can open is worse than dropping a stand-in for one that exists
   * (which the record channel restores on its next answer). This map only ever
   * holds creations THIS session initiated, and an id names at most one of
   * them, so the coarseness has nothing to hit in practice.
   */
  const dropPendingCreationsForChat = (chatId: string): boolean => {
    let dropped = false;
    for (const [key, retained] of pendingCreations) {
      if (retained.pending.chatId !== chatId) continue;
      pendingCreations.delete(key);
      dropped = true;
    }
    return dropped;
  };

  // EXPLICIT type arguments, not inference. `TRow` has exactly one annotated
  // inference site among these callbacks - `onRowServed` - so before this the
  // whole table silently inferred the BASE wire row from that one parameter,
  // and every `docResident` read in the plane config was a property access on a
  // type that does not have it. The `RecordTable<…>` annotation on the binding
  // does not prevent that: it is checked against the inferred result rather
  // than driving it.
  const table: RecordTable<HeldChatRecordRow, ChatsSlice> = createRecordTable<
    HeldChatRecordRow,
    ChatsSlice
  >(
    {
      rowKey: chatRefKey,
      /** A removal names the chat's full `ChatRef`, as the row map does. */
      retractionIdOf: chatRefKey,
      watermarkOf: (row) => watermarkRank(row.ownerEpoch),
      nodeIdOf: (row) => row.chatId,
      isVisibleToUser: (row, currentUserId) =>
        isChatVisibleToUser(
          row.origin,
          row.ownerUserId,
          currentUserId,
          answeredForViewer,
        ),
      supersedesOnSnapshot: snapshotSupersedesRow,
      supersedesOnUpsert: upsertReplacesHeld,
      refinesRow,
      landedRow: (candidate, held, rule) => {
        // A later copy of the chat carries nothing of the one it replaces.
        let landed = candidate;
        if (
          held !== undefined &&
          rule !== "watermark" &&
          held.revision !== NO_CHAT_CONTENT_REVISION
        ) {
          landed =
            rule === "refinement"
              ? fillLandedChatFacts(
                  candidate,
                  held,
                  snapshotStatesRegistryHome(candidate, held),
                  refinesThreadOrigin(candidate, held),
                )
              : landedChatRow(candidate, held);
        }
        const remoteArchive = held?.remoteArchive;
        if (
          held !== undefined &&
          remoteArchive !== undefined &&
          rule !== "watermark"
        ) {
          // A matching newer cloud row can acknowledge even when an
          // intervening opposite write never reached this viewer.
          const agrees =
            refinesRemoteArchive(candidate, held) ||
            (candidate.revision > held.revision &&
              matchesPendingRemoteArchive(candidate, held));
          landed = agrees
            ? {
                ...landed,
                archived: candidate.archived,
                archivedAt: candidate.archivedAt,
                remoteArchive: { ...remoteArchive, pending: false },
              }
            : { ...landed, remoteArchive };
        }
        const key = chatRefKey(candidate);
        if (
          pendingExternalConfirmation.has(key) &&
          (rule === "watermark" ||
            (held !== undefined && !canCarryExternal(landed, held)))
        ) {
          pendingExternalConfirmation.delete(key);
        }
        return landed;
      },
      recency: {
        // `id` on the wire is this plane's `chatId`. A patch names no host,
        // so one that names a chat held under two lands on neither.
        patchNames: (row, patch) =>
          row.ownerUserId === patch.ownerUserId && row.chatId === patch.id,
        revisionOf: (row) => row.revision,
        /**
         * `docResident` is deliberately UNTOUCHED, and that is the one thing
         * worth saying here: a patch is a registry quiet write, it says
         * nothing about the home. A snapshot or confirmed read can state it.
         *
         * `revision` is untouched for a reason of the shared table's rather
         * than this plane's - it describes the CONTENT, which a quiet write did
         * not move. See `record-table.ts`'s module doc.
         */
        withPatch: (row, patch) => ({ ...row, updatedAt: patch.updatedAt }),
      },
      /**
       * Creations this client has asked for but has no record back for, folded
       * in HERE - the one seam both the poll and the push path publish through,
       * so neither can see a table the other cannot. A real row always wins over
       * its pending stand-in.
       */
      buildSlice: (visibleRows, currentUserId) => {
        const records = chatRecordsSlice(
          latestCopies(visibleRows).map((row) =>
            pendingExternalConfirmation.has(chatRefKey(row))
              ? { ...row, external: undefined }
              : row,
          ),
          currentUserId,
          answeredForViewer,
        );
        const withPending = unionPendingChatCreations(
          records,
          pendingCreations.values(),
          currentUserId,
        );
        const { slice: next, shown } = provisional.union(
          withPending,
          currentUserId,
        );
        noteShownStandIns(records, withPending, shown);
        if (next.allIds.length === 0) return EMPTY_CHATS_SLICE;
        if (
          !viewerSnapshotRequired &&
          currentUserId !== null &&
          currentUserId === answeredForViewer
        )
          return keepPublishedRows(next);
        return keepPublishedRows({
          ...next,
          byId: Object.fromEntries(
            next.allIds.map((id) => [
              id,
              { ...next.byId[id], external: undefined },
            ]),
          ),
        });
      },
      slicesEq: chatSlicesEq,
      emptySlice: EMPTY_CHATS_SLICE,
    },
    {
      getCurrentUserId,
      onBeforePublish,
      // The record for a creation this client is holding open has arrived: the
      // stand-in has served its purpose and the served row takes over.
      onRowServed: expirePendingCreationForRecord,
      // Same handover as the poll's, on the same full identity: whichever path
      // delivers the real row first retires the stand-in, so the row never
      // blinks out between the two.
      onUpsertAdmitted: (row) => {
        refreshTargets.delete(row.chatId);
        expirePendingCreationForRecord(row);
      },
    },
  );

  /**
   * Every recompute builds all rows afresh. A row that says what it said before
   * keeps its object, since only rows whose reference changed are sent to main.
   */
  function keepPublishedRows(next: ChatsSlice): ChatsSlice {
    return spliceIdSlice(next, table.current(), chatProjectionsEq);
  }

  // Invalidate on the first operation observing a new viewer, before it can
  // retain that viewer's facts. The snapshot still controls publication.
  function observeViewer(): void {
    const viewer = getCurrentUserId();
    if (viewer === publishedForViewer) return;
    scopedReplay = null;
    refreshTargets.clear();
    pendingExternalConfirmation.clear();
    table.mapRetainedRows((row) =>
      row.revision === NO_CHAT_CONTENT_REVISION
        ? null
        : {
            ...row,
            external: undefined,
            remoteArchive: undefined,
            origin:
              row.origin === "own" && row.ownerUserId !== viewer
                ? "foreign"
                : row.origin,
          },
    );
    // Rows carried for this very viewer stay: a table that had recorded no
    // viewer yet observes the one they were carried for.
    provisional.dropUnlessFor(viewer);
    publishedForViewer = viewer;
    viewerSnapshotRequired = true;
  }

  function fillFencedExternal(
    row: HeldChatRecordRow,
    candidate: HeldChatRecordRow | undefined,
    issuedAtSeq: number | null,
    firstViewerSnapshot: boolean,
  ): HeldChatRecordRow {
    if (
      firstViewerSnapshot &&
      candidate !== undefined &&
      candidate.ownerEpoch === row.ownerEpoch &&
      !table.snapshotMayObserve(chatRefKey(row), issuedAtSeq) &&
      fillsMissingExternal(candidate, row)
    ) {
      return {
        ...row,
        external: candidate.external,
        threadOf: candidate.threadOf,
      };
    }
    return row;
  }

  function reconcileExternalSnapshot(
    records: readonly StatedChatRecord[],
    issuedAtSeq: number | null,
    firstViewerSnapshot: boolean,
    partial: boolean,
  ): void {
    if (firstViewerSnapshot || pendingExternalConfirmation.size > 0) {
      const identities = new Map<string, HeldChatRecordRow>();
      for (const record of records) {
        const key = chatRefKey(record);
        if (confirmedDeletions.has(key) || table.isAbsorbed(record)) continue;
        const existing = identities.get(key);
        if (
          existing !== undefined &&
          watermarkRank(record.ownerEpoch) < watermarkRank(existing.ownerEpoch)
        ) {
          continue;
        }
        identities.set(key, record);
      }
      table.mapRetainedRows((row) => {
        const key = chatRefKey(row);
        if (!firstViewerSnapshot && !pendingExternalConfirmation.has(key))
          return row;
        const candidate = identities.get(key);
        // A partial list says nothing about a row it leaves out.
        if (partial && candidate === undefined) return row;
        if (row.external === null || row.external === undefined) {
          pendingExternalConfirmation.delete(key);
          return fillFencedExternal(
            row,
            candidate,
            issuedAtSeq,
            firstViewerSnapshot,
          );
        }
        if (!table.snapshotMayObserve(key, issuedAtSeq)) {
          pendingExternalConfirmation.add(key);
          return row;
        }
        if (candidate === undefined) {
          pendingExternalConfirmation.add(key);
          return row;
        }
        if (candidate.ownerEpoch !== row.ownerEpoch) {
          if (
            watermarkRank(candidate.ownerEpoch) < watermarkRank(row.ownerEpoch)
          ) {
            pendingExternalConfirmation.add(key);
          } else {
            pendingExternalConfirmation.delete(key);
          }
          return row;
        }
        const admitted =
          snapshotSupersedesRow(candidate, row) ||
          refinesHomeOrOrigin(candidate, row);
        if (candidate.revision < row.revision && !admitted) {
          pendingExternalConfirmation.add(key);
          return row;
        }
        if (canCarryExternal(candidate, row)) {
          pendingExternalConfirmation.delete(key);
          return row;
        }
        if (!admitted) {
          pendingExternalConfirmation.add(key);
          return row;
        }
        pendingExternalConfirmation.delete(key);
        return { ...row, external: undefined };
      });
    }
  }

  /**
   * The retractions in force by chat, the host that served it, and its owner,
   * for the open tabs. See {@link ChatRecordPublication.chatRetractions}.
   */
  function retractionsByChat(
    inForce: ReadonlyMap<string, ChatRecordRemovalReasonV112>,
  ): ChatRetractions {
    const byChat: Record<
      string,
      Record<string, Record<string, ChatRecordRemovalReason>>
    > = {};
    for (const [key, reason] of inForce) {
      if (reason === "moved") continue;
      const [ownerUserId, originHostId, chatId] = sessionKeyPartsOf(key);
      const byHost = Object.hasOwn(byChat, chatId) ? byChat[chatId] : {};
      const byOwner = Object.hasOwn(byHost, originHostId)
        ? byHost[originHostId]
        : {};
      byChat[chatId] = {
        ...byHost,
        [originHostId]: { ...byOwner, [ownerUserId]: reason },
      };
    }
    return byChat;
  }

  /**
   * Whether a retraction in force, `moved` included, names `chatId` from
   * `hostId`, or from any host when the host is not known.
   */
  function isRetractedOnHost(
    inForce: ReadonlyMap<string, ChatRecordRemovalReasonV112>,
    chatId: string,
    hostId: string | null,
  ): boolean {
    for (const key of inForce.keys()) {
      const [, originHostId, retractedChatId] = sessionKeyPartsOf(key);
      if (retractedChatId !== chatId) continue;
      if (hostId === null || originHostId === hostId) return true;
    }
    return false;
  }

  function published(
    publication: {
      readonly slice: ChatsSlice;
      readonly retractions: ReadonlyMap<
        string,
        ChatRecordRemovalReasonV112
      > | null;
    } | null,
  ): ChatRecordPublication | null {
    // Which rows are stand-ins can move while the slice compares equal: a
    // creation retired into an identical record row. That move is published on
    // its own, so no later swap carries from a stale `recordStandIns`.
    if (publication === null) {
      if (shownStandIns === publishedStandIns) return null;
      publishedStandIns = shownStandIns;
      return { chatRecords: table.current(), chatRetractions: null };
    }
    publishedStandIns = shownStandIns;
    return {
      chatRecords: publication.slice,
      chatRetractions:
        publication.retractions === null
          ? null
          : retractionsByChat(publication.retractions),
    };
  }

  /** Holds `retained` unless a gate refuses it or its key is already held. */
  function retainCreation(retained: RetainedChatCreation): boolean {
    const { pending, ownerUserId } = retained;
    // A chat this session has already seen retracted cannot be created back
    // into view - the same absorbing rule the record paths apply.
    if (
      isRetractedOnHost(
        table.retractionsInForce(),
        pending.chatId,
        pending.hostId,
      )
    )
      return false;
    if (
      confirmedDeletionsOnHost.has(hostChatKey(pending.hostId, pending.chatId))
    )
      return false;
    // NOT gated on whether a served row for this chat is already held. It can
    // be - the owning host pushes its record the moment it commits, so a
    // delta can beat the create's own answer - and retaining anyway is
    // deliberate: the union shadows the stand-in for as long as the real row
    // is there, and a stale list answer that clear-and-replaces that row (one
    // issued before the chat existed, landing after) would otherwise leave
    // NEITHER, which is the exact disappearance this registry exists to
    // prevent. The redundant entry costs one map slot and is retired by the
    // next answer carrying the row - which since revision gating means the
    // next SNAPSHOT. `applyTouches` deliberately does not call `onRowServed`
    // (a patch is not an answer about the row's existence; the `unchanged`
    // arm carries no rows at all), so a quiet tick retires nothing and a
    // gated poll can leave the stand-in in place for a long time. Benign,
    // and for the reason above: the union shadows it behind the real row for
    // as long as that row is held, and a removal of it still drops it.
    const key = chatRefKey({
      ownerUserId,
      originHostId: pending.hostId,
      chatId: pending.chatId,
    });
    if (pendingCreations.has(key)) return false;
    pendingCreations.set(key, retained);
    return true;
  }

  /**
   * Applies a list answer: the whole list, or a scoped one. The list states the
   * home. The table applies it within the revision and viewer rules for that
   * copy.
   */
  function applyRecords(
    records: readonly CompatibleChatRecordSummary[],
    issuedAtSeq: number | null,
    scope: RecordSnapshotScope<HeldChatRecordRow> | null,
  ): ChatRecordPublication | null {
    observeViewer();
    const nextViewer = getCurrentUserId();
    snapshotViewer = answeredForViewer === nextViewer ? "same" : "changed";
    const firstViewerSnapshot =
      viewerSnapshotRequired || snapshotViewer === "changed";
    answeredForViewer = nextViewer;
    publishedForViewer = nextViewer;
    viewerSnapshotRequired = nextViewer === null;
    // The answer the provisional rows stood in for.
    provisional.retire();
    const stated = records.filter(statesWatermark);
    if (scope?.kind === "replace") {
      pendingExternalConfirmation.clear();
    } else {
      reconcileExternalSnapshot(
        stated,
        issuedAtSeq,
        firstViewerSnapshot,
        scope?.kind === "partial",
      );
    }
    const snapshotRows = new Map<string, HeldChatRecordRow>();
    const snapshotObservations = new Map<string, HeldChatRecordRow>();
    for (const record of stated) {
      const key = chatRefKey(record);
      const observationKey = sessionKeyOf([
        record.ownerUserId,
        record.chatId,
        record.originHostId,
        String(record.revision),
      ]);
      if (confirmedDeletions.has(key)) continue;
      const candidate = preserveBatchCreatorOwnership(
        preserveEqualRevisionCreatorOwnership(
          holdChatRecord(record),
          table.retainedRow(key),
          snapshotViewer === "same",
        ),
        snapshotObservations.get(observationKey) ?? null,
      );
      snapshotObservations.set(observationKey, candidate);
      snapshotRows.set(key, candidate);
    }
    const rows = [...snapshotRows.values()];
    const result = published(
      scope === null
        ? table.applySnapshot(rows, issuedAtSeq)
        : table.applyScopedSnapshot(rows, issuedAtSeq, scope),
    );
    for (const key of pendingExternalConfirmation) {
      if (table.retainedRow(key) === null)
        pendingExternalConfirmation.delete(key);
    }
    // A held stamp could otherwise turn every later poll into `unchanged`,
    // leaving an unconfirmed fact masked without another full answer.
    if (pendingExternalConfirmation.size > 0) pendingSnapshotIncompleteSeq += 1;
    snapshotViewer = null;
    return result;
  }

  function applyScopedRecords(request: ScopedChatSnapshotRequest): {
    readonly publication: ChatRecordPublication | null;
    readonly receipt: ScopedChatSnapshotReceipt;
  } | null {
    if (getCurrentUserId() !== request.answeredForViewer) return null;
    observeViewer();
    // Publication can succeed before the renderer loses its claim. Reuse the
    // receipt on retry while its evidence still stands. Reapplying the rows
    // with their original fence would treat the first publication as newer.
    if (request.answerSequence === lastScopedAnswerSequence) {
      return scopedReplay?.ingestSeq === table.ingestSeq()
        ? { publication: null, receipt: scopedReplay.receipt }
        : null;
    }
    if (
      request.answerSequence < lastScopedAnswerSequence ||
      request.issuedAtSeq < scopedAuthoritySeq ||
      request.issuedAtSeq < scopedDispatchFloor ||
      (request.replaceAuthority && request.issuedAtSeq < table.ingestSeq())
    ) {
      return null;
    }
    const applied = ingestScopedRecords(
      request.records,
      request.issuedAtSeq,
      request.replaceAuthority,
    );
    lastScopedAnswerSequence = request.answerSequence;
    scopedDispatchFloor = request.issuedAtSeq;
    scopedReplay = { receipt: applied.receipt, ingestSeq: table.ingestSeq() };
    return applied;
  }

  /**
   * The rows of an answer that says nothing of the copies it leaves out, less
   * each one older than a copy held of the same owner's chat: that chat moved
   * on from it, so holding it would show it again once the later copy is
   * removed.
   */
  function rowsNotSuperseded(
    records: readonly CompatibleChatRecordSummary[],
  ): readonly StatedChatRecord[] {
    const held: LatestCopyRanks = new Map();
    table.forEachRetainedRow((row) => countCopy(held, row));
    return records
      .filter(statesWatermark)
      .filter((record) => !hasLaterCopy(held, record));
  }

  /**
   * The latest copy of each owner's chat among the rows of `records` this
   * table will hold from a list asked for at `issuedAtSeq`. A copy it has seen
   * removed, or holds something newer of, says nothing about the chat's other
   * copies.
   */
  function latestObservableCopies(
    records: readonly StatedChatRecord[],
    issuedAtSeq: number,
  ): LatestCopyRanks {
    const latest: LatestCopyRanks = new Map();
    for (const record of records) {
      const rowKey = chatRefKey(record);
      const held = table.retainedRow(rowKey);
      if (
        confirmedDeletions.has(rowKey) ||
        !table.snapshotMayObserve(rowKey, issuedAtSeq) ||
        table.isAbsorbed(record) ||
        (held !== null && holdsNewer(held, record))
      ) {
        continue;
      }
      countCopy(latest, record);
    }
    return latest;
  }

  /** Drops each held copy of a chat that `answered` states a later copy of. */
  function dropCopiesOlderThan(answered: LatestCopyRanks): void {
    const older: string[] = [];
    table.forEachRetainedRow((row) => {
      if (hasLaterCopy(answered, row)) older.push(chatRefKey(row));
    });
    // A list's receipt may count one of them as taken.
    if (older.length > 0) scopedReplay = null;
    for (const key of older) {
      pendingExternalConfirmation.delete(key);
      table.removeRow(key);
    }
  }

  function ingestScopedRecords(
    records: readonly CompatibleChatRecordSummary[],
    issuedAtSeq: number,
    replaceAuthority: boolean,
  ): {
    readonly publication: ChatRecordPublication | null;
    readonly receipt: ScopedChatSnapshotReceipt;
  } {
    const indexes = new Map(
      records.map((row, index) => [chatRefKey(row), index]),
    );
    const observed: number[] = [];
    const onObserved = (
      candidate: HeldChatRecordRow,
      winner: HeldChatRecordRow,
    ): void => {
      const index = indexes.get(chatRefKey(candidate));
      if (index === undefined) return;
      if (
        records[index].revision === candidate.revision &&
        winner.ownerEpoch === candidate.ownerEpoch &&
        winner.revision <= candidate.revision
      ) {
        refreshTargets.delete(candidate.chatId);
        observed.push(index);
      }
    };
    if (replaceAuthority) {
      refreshTargets.clear();
      const publication = applyRecords(records, issuedAtSeq, {
        kind: "replace",
        onObserved,
      });
      scopedAuthoritySeq = table.ingestSeq();
      return { publication, receipt: { observed, omitted: [] } };
    }
    const namedIds = new Set(records.map((row) => row.chatId));
    const current = rowsNotSuperseded(records);
    const namedCopies = latestObservableCopies(current, issuedAtSeq);
    const omissions = new Map<string, ScopedChatRefreshTarget | null>();
    const publication = applyRecords(current, issuedAtSeq, {
      kind: "partial",
      onObserved,
      onOmitted: (row, rowSeq) => {
        // The list names a later copy of this chat, on the host it moved to.
        if (hasLaterCopy(namedCopies, row)) return false;
        if (namedIds.has(row.chatId)) return true;
        if (omissions.has(row.chatId) || row.archived) {
          omissions.set(row.chatId, null);
          refreshTargets.delete(row.chatId);
          return true;
        }
        const current = refreshTargets.get(row.chatId);
        if (current?.rowSeq === rowSeq) {
          omissions.set(row.chatId, current);
          return true;
        }
        const target = {
          chatId: row.chatId,
          ownerUserId: row.ownerUserId,
          originHostId: row.originHostId,
          revision: row.revision,
          rowSeq,
          token: ++nextRefreshToken,
        };
        refreshTargets.set(row.chatId, target);
        omissions.set(row.chatId, target);
        return true;
      },
    });
    const omitted = [...omissions.values()].filter((target) => target !== null);
    return { publication, receipt: { observed, omitted } };
  }

  function currentRefreshRow(
    target: ScopedChatRefreshTarget,
  ): HeldChatRecordRow | null {
    if (refreshTargets.get(target.chatId)?.token !== target.token) return null;
    const key = chatRefKey(target);
    const held = table.retainedRow(key);
    return held !== null &&
      !held.archived &&
      held.revision === target.revision &&
      table.snapshotMayObserve(key, target.rowSeq)
      ? held
      : null;
  }

  /** Whether `row` is what a read by id may put in place of `held`. */
  function refreshesRow(
    row: StatedChatRecord,
    held: HeldChatRecordRow,
  ): boolean {
    if (
      row.chatId !== held.chatId ||
      row.ownerUserId !== held.ownerUserId ||
      confirmedDeletions.has(chatRefKey(row))
    ) {
      return false;
    }
    const rank = watermarkRank(row.ownerEpoch);
    const heldRank = watermarkRank(held.ownerEpoch);
    if (rank !== heldRank) return rank > heldRank;
    return (
      row.originHostId === held.originHostId && row.revision >= held.revision
    );
  }

  function settleScopedRefresh(
    outcomes: readonly ScopedChatRefreshOutcome[],
    refreshedForViewer: string,
    issuedAtSeq: number,
  ): {
    readonly publication: ChatRecordPublication | null;
    readonly accepted: readonly string[];
  } {
    observeViewer();
    if (
      getCurrentUserId() !== refreshedForViewer ||
      issuedAtSeq < scopedAuthoritySeq
    ) {
      return { publication: null, accepted: [] };
    }
    const rowCounts = new Map(outcomes.map(({ target }) => [target.chatId, 0]));
    table.forEachRetainedRow((row) => {
      const count = rowCounts.get(row.chatId);
      if (count !== undefined) rowCounts.set(row.chatId, count + 1);
    });
    const rows: HeldChatRecordRow[] = [];
    const withdrawals: string[] = [];
    const accepted: string[] = [];
    for (const outcome of outcomes) {
      const { target } = outcome;
      const held = currentRefreshRow(target);
      if (
        held === null ||
        issuedAtSeq < target.rowSeq ||
        rowCounts.get(target.chatId) !== 1
      ) {
        continue;
      }
      const key = chatRefKey(target);
      if (outcome.kind === "row") {
        const { row } = outcome;
        if (!statesWatermark(row) || !refreshesRow(row, held)) continue;
        const moved = row.originHostId !== held.originHostId;
        rows.push(
          preserveEqualRevisionCreatorPointRead(
            holdChatRecord(row),
            moved ? null : held,
            answeredForViewer === getCurrentUserId(),
          ),
        );
        if (moved) withdrawals.push(key);
      } else {
        withdrawals.push(key);
      }
      refreshTargets.delete(target.chatId);
      accepted.push(target.chatId);
    }
    if (accepted.length === 0) return { publication: null, accepted };
    for (const key of withdrawals) pendingExternalConfirmation.delete(key);
    scopedReplay = null;
    const publication = table.applyScopedRefresh(rows, withdrawals);
    return { publication: published(publication), accepted };
  }

  return {
    retainedRowSize: () => table.retainedRowSize(),
    current: () => table.current(),
    ingestSeq: () => table.ingestSeq(),
    snapshotIncompleteSeq: () =>
      table.snapshotIncompleteSeq() + pendingSnapshotIncompleteSeq,
    deltaIncompleteSeq: () => table.deltaIncompleteSeq(),

    applyRecords: (records, issuedAtSeq) => {
      scopedReplay = null;
      refreshTargets.clear();
      return applyRecords(records, issuedAtSeq, null);
    },
    applyScopedRecords,
    settleScopedRefresh,

    applyTouches: (patches) => {
      observeViewer();
      stampIfUnanswered();
      return published(table.applyTouches(patches));
    },

    applyConfirmedMutation: (mutation) => {
      observeViewer();
      if (lastScopedAnswerSequence > 0) table.advanceIngestFence();
      scopedReplay = null;
      refreshTargets.delete(
        mutation.kind === "remove" ? mutation.chatId : mutation.record.chatId,
      );
      if (mutation.kind === "upsert") {
        const record = mutation.record;
        // An answer from a host that states no watermark is recorded nothing.
        if (!statesWatermark(record)) return null;
        const key = chatRefKey(record);
        if (confirmedDeletions.has(key)) return null;
        stampIfUnanswered();
        const held = table.retainedRow(key);
        if (
          held !== null &&
          watermarkRank(record.ownerEpoch) === watermarkRank(held.ownerEpoch) &&
          record.revision < held.revision
        ) {
          expirePendingCreationForRecord(record);
          return published(table.republish());
        }
        const read = preserveEqualRevisionCreatorPointRead(
          holdChatRecord(record),
          held,
          answeredForViewer === getCurrentUserId(),
        );
        return published(
          table.applyPointRead({
            ...read,
            parentKind: pointReadParentKind(read, held),
          }),
        );
      }
      if (mutation.kind === "remote-archive") {
        const record = mutation.record;
        if (!statesWatermark(record)) return null;
        const key = chatRefKey(record);
        if (confirmedDeletions.has(key)) return null;
        stampIfUnanswered();
        const owner = holdChatRecord({ ...record, origin: "foreign" });
        return published(
          table.applyPointReadOverlay(owner, (held) => {
            const sameCopy = held?.ownerEpoch === owner.ownerEpoch;
            if (
              held !== undefined &&
              !sameCopy &&
              (held.revision !== NO_CHAT_CONTENT_REVISION ||
                watermarkRank(owner.ownerEpoch) <=
                  watermarkRank(held.ownerEpoch))
            ) {
              return null;
            }
            const current = sameCopy ? held : undefined;
            // A failed replacement list already retired its provisional rows.
            if (current === undefined && mutation.viewerListFailed === true) {
              return null;
            }
            const previous = current?.remoteArchive;
            if (previous !== undefined && owner.revision <= previous.revision) {
              return null;
            }
            const content = current ?? {
              ...owner,
              revision: NO_CHAT_CONTENT_REVISION,
              firstMessageAt: undefined,
              external: undefined,
              docResident: null,
              archived: false,
              archivedAt: null,
              pendingMove: false,
            };
            return {
              ...content,
              remoteArchive: {
                revision: owner.revision,
                archived: owner.archived,
                pending:
                  previous?.pending === true ||
                  current?.archived !== owner.archived,
              },
            };
          }),
        );
      }
      const key = chatRefKey(mutation);
      confirmedDeletions.add(key);
      confirmedDeletionsOnHost.add(
        hostChatKey(mutation.originHostId, mutation.chatId),
      );
      confirmedDeletedChatIds.add(mutation.chatId);
      // By `(chatId, host)` rather than by `key`: the removal is filed under the
      // row's owner, and a stand-in for an environment-owned chat is filed
      // under the viewer who created it (see `expirePendingCreationForRecord`).
      dropPendingCreationsOnHost(mutation.chatId, mutation.originHostId);
      // A same-id chat on another host is another chat; a later carry is
      // checked against this deletion by its source host.
      dropProvisionalOnHost(mutation.chatId, mutation.originHostId);
      if (table.retainedRow(key) !== null) {
        pendingExternalConfirmation.delete(key);
        return published(table.removeRow(key));
      }
      return published(table.republish());
    },

    applyLookedUpRows: (records, lookedUpForViewer, issuedAtSeq) => {
      observeViewer();
      if (
        getCurrentUserId() !== lookedUpForViewer ||
        issuedAtSeq < scopedAuthoritySeq
      ) {
        return null;
      }
      // Rows that land stamp the viewer they were answered for, as every
      // other ingest does, so a team host's `own` row is shown before the
      // first list answer.
      if (records.length > 0) stampIfUnanswered();
      const answered: LatestCopyRanks = new Map();
      return published(
        table.applyTogether(() => {
          for (const record of rowsNotSuperseded(records)) {
            const key = chatRefKey(record);
            if (confirmedDeletions.has(key) || table.isAbsorbed(record)) {
              continue;
            }
            countCopy(answered, record);
            // A row written after the read left is newer than its answer, even
            // at an equal revision.
            if (!table.snapshotMayObserve(key, issuedAtSeq)) continue;
            const held = table.retainedRow(key);
            if (held !== null && !refreshesRow(record, held)) continue;
            table.applyPointRead(
              preserveEqualRevisionCreatorPointRead(
                holdChatRecord(record),
                held,
                answeredForViewer === getCurrentUserId(),
              ),
            );
          }
          dropCopiesOlderThan(answered);
        }),
      );
    },

    applyTogether: (writes) => published(table.applyTogether(writes)),

    applyDelta: (delta) => {
      observeViewer();
      // The stream does not give this table an epoch. Even a replay can be
      // newer than an in-flight replacement and must make it ask afresh.
      if (lastScopedAnswerSequence > 0) table.advanceIngestFence();
      if (delta.kind === "remove") {
        const key = chatRefKey(delta);
        return published(
          table.applyRemoval(
            key,
            {
              reason: delta.reason,
              watermark: watermarkRank(delta.ownerEpoch),
            },
            // A retraction outranks a creation this client is still holding
            // open: an optimistic row is the weakest claim there is, and a
            // provisional row is weaker still. By `(chatId, host)`, as a
            // confirmed deletion drops them.
            () => {
              scopedReplay = null;
              refreshTargets.delete(delta.chatId);
              pendingExternalConfirmation.delete(key);
              const droppedProvisional = dropProvisionalOnHost(
                delta.chatId,
                delta.originHostId,
              );
              return (
                dropPendingCreationsOnHost(delta.chatId, delta.originHostId) ||
                droppedProvisional
              );
            },
          ),
        );
      }
      if (confirmedDeletions.has(chatRefKey(delta.record))) return null;
      stampIfUnanswered();
      // `host.chatRecords.subscribe` carries the BASE row, which says nothing
      // about the home - and unlike the terminal twin, "a doc-homed row cannot
      // produce a delta" is FALSE here: `ChatRegistryService.acquire` calls
      // `hydrateLegacyDocSecondary(legacyDocChats, true)`, deliberately
      // announcing doc-homed chats so a chat-list stream that won the first
      // acquire with no Y.Doc learns its baseline grew. Stamping `false` would
      // route exactly those rows' renames to a writer that cannot address them.
      //
      // So: carry forward what the last ANSWER stated for this chat, and admit
      // ignorance when nothing has. Read from the RETAINED row rather than a
      // second map, since two books that can disagree is the defect class this
      // plane already documents - but by the FULL record identity, not off the
      // published slice.
      //
      // The slice is keyed by `chatId` alone and filtered to the viewer, and
      // the record table's own note says why that is not the same question:
      // it "is keyed on the bare id, which is not necessarily a record
      // identity". Two owners can hold the same host-minted chat id, and a
      // delta for one arriving while the OTHER owner's row is the published
      // one - the null-viewer boot window, an account transition - inherited
      // that stranger's home. The consequences run both ways: a doc-resident
      // chat gets a registry RPC enabled on it, or a valid write is disabled
      // until some later full list answer corrects it.
      const key = chatRefKey(delta.record);
      const held = table.retainedRow(key);
      const sameCopy =
        held !== null &&
        held.revision !== NO_CHAT_CONTENT_REVISION &&
        held.ownerEpoch === delta.record.ownerEpoch;
      const heldHome = sameCopy ? held.docResident : null;
      return published(
        table.applyUpsert(
          preserveEqualRevisionCreatorOwnership(
            holdChatRecord({ ...delta.record, docResident: heldHome }),
            sameCopy ? held : null,
            answeredForViewer === getCurrentUserId(),
          ),
          // A chat this table has never held (or a higher-epoch copy replacing
          // a prior tenure), and the stream row cannot state a home. So this
          // apply INTRODUCES a row whose home is unknown, and `routeChatWrite`
          // reads that as "unavailable" - rename, archive, reparent and delete
          // closed on a chat the user can see.
          //
          // The repair used to be automatic: the next poll re-served the row
          // with its home. A revision-gated poll answers `unchanged` instead,
          // and a `@1.4` delta ADVANCES the held stamp - so without this
          // counter a chat created in another window or by an A2A agent
          // would never have its home stated for the life of the session.
          //
          // `sameCopy` is complete whatever its home says: the value is
          // carried forward from the same copy, so this delta made the
          // representation no less complete than it found it, and the row's
          // first answer is already owed by whatever introduced it.
          sameCopy ? "complete" : "introduces-unstated",
        ),
      );
    },

    beginPendingCreation(pending) {
      // No signed-in user means no identity to retain this under, and an
      // unattributed stand-in is worse than none: it could be retired by a
      // stranger's same-id row, or rendered to whoever signs in next. The chat
      // still surfaces when its own record arrives - i.e. exactly the behavior
      // that existed before this registry.
      //
      // Taken from the CALLER, who captured it when the request left, rather
      // than read live here. This runs when the host answers, and a profile
      // change while the create was in flight would otherwise file a chat
      // authorized as user A under user B - visible to B, and unretirable by
      // A's real record when it arrives under its actual owner.
      if (pending.ownerUserId === null) return null;
      if (
        !retainCreation({
          pending,
          ownerUserId: pending.ownerUserId,
          createdAt: now(),
        })
      ) {
        return null;
      }
      return published(table.republish());
    },

    carryPendingCreations(creations) {
      let retained = false;
      for (const creation of creations) {
        if (retainCreation(creation)) retained = true;
      }
      return retained ? published(table.republish()) : null;
    },

    retainedCreations: () => Array.from(pendingCreations.values()),

    holdsPendingCreations: () => pendingCreations.size > 0,

    clearPendingCreation(chatId) {
      // The create failed: no later carry may show it either.
      const droppedProvisional = provisional.drop(chatId);
      if (!dropPendingCreationsForChat(chatId) && !droppedProvisional) {
        return null;
      }
      return published(table.republish());
    },

    carryProvisionalRows(chats, standIns) {
      const viewerUserId = getCurrentUserId();
      if (viewerUserId === null) return null;
      const pending = new Set(standIns.pendingChatIds);
      const inForce = table.retractionsInForce();
      const entries: ProvisionalEntry<ChatProjection, string | null>[] = [];
      for (const id of chats.allIds) {
        if (pending.has(id)) continue;
        const row = chats.byId[id];
        // A row the replaced session itself held provisionally keeps the host
        // it was first shown on.
        const sourceHostId = Object.hasOwn(
          standIns.provisionalChatSourceHosts,
          id,
        )
          ? standIns.provisionalChatSourceHosts[id]
          : row.hostId;
        if (
          isRetractedOnHost(inForce, id, sourceHostId) ||
          (sourceHostId === null
            ? confirmedDeletedChatIds.has(id)
            : confirmedDeletionsOnHost.has(hostChatKey(sourceHostId, id)))
        ) {
          continue;
        }
        entries.push({
          row: { ...row, hostId: sourceHostId, docResident: null },
          source: sourceHostId,
        });
      }
      const carried = provisional.carry(entries, viewerUserId);
      return carried ? published(table.republish()) : null;
    },

    standIns: () => shownStandIns,

    retireProvisionalRows() {
      let retired = provisional.retire();
      table.mapRetainedRows((row) => {
        if (row.revision !== NO_CHAT_CONTENT_REVISION) return row;
        retired = true;
        return null;
      });
      return retired ? published(table.republish()) : null;
    },

    expirePendingCreationForCloudRow(row) {
      if (!expirePendingCreationForCloudRow(row)) return null;
      return published(table.republish());
    },

    republishForCurrentUser: () => {
      observeViewer();
      return published(table.republish());
    },

    servesNodeToViewer: (nodeId, currentUserId) =>
      table.servesNodeToViewer(nodeId, currentUserId),
  };
}
