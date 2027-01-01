import {
  sessionKeyOf,
  sessionKeyPartsOf,
} from "@traycer-clients/shared/replica-runtime";
import type {
  ConfirmedChatMutation,
  UnlistedChatRows,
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
  ChatOldHistory,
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
  /** The host whose lists this table is given. */
  readonly servingHostId: () => string | null;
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
  /** See {@link UnlistedChatRows}. */
  applyUnlistedRows(change: UnlistedChatRows): ChatRecordPublication | null;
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
   * Holds the chats a session this one replaced in place was showing, each
   * until this table hears of it - see `provisional-record-rows.ts`. Each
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
  /** The list read failed: drops every provisional row no list has left. */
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

/** Whether `record` is an older revision of the very copy `held` is. */
function isOlderThanHeld(
  record: StatedChatRecord,
  held: HeldChatRecordRow | null,
): boolean {
  return (
    held !== null &&
    watermarkRank(record.ownerEpoch) === watermarkRank(held.ownerEpoch) &&
    record.revision < held.revision
  );
}

/**
 * Whether an answer that also gave `other` for the same chat reference says
 * nothing newer with `record`: an earlier copy, or an older revision of the
 * same copy.
 */
function isOlderInAnswer(
  record: StatedChatRecord,
  other: HeldChatRecordRow,
): boolean {
  return (
    watermarkRank(record.ownerEpoch) < watermarkRank(other.ownerEpoch) ||
    isOlderThanHeld(record, other)
  );
}

function holdChatRecord(
  row: HeldChatRecordRow & ChatRecordFirstMessageFields,
): HeldChatRecordRow {
  const paired = statesUnpairedMadeNew(row.oldHistory)
    ? { ...row, oldHistory: withoutPlaceBefore(row.oldHistory) }
    : row;
  if (paired.firstMessageWithoutTime === undefined) return paired;
  const { firstMessageWithoutTime: _wireFact, ...held } = paired;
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
    oldHistory: filledOldHistory(held, candidate),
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

/** `last` at the whole place of the row it ties with, if only that one states a kind. */
function atTiedPlace(
  last: HeldChatRecordRow,
  earlier: HeldChatRecordRow,
): HeldChatRecordRow {
  return last.chatKind === undefined &&
    earlier.chatKind !== undefined &&
    !last.external &&
    !earlier.external
    ? atPlaceOf(earlier, last)
    : last;
}

/** Within one snapshot, keep the final row's fields while merging creator facts. */
function preserveBatchCreatorOwnership(
  last: HeldChatRecordRow,
  earlier: HeldChatRecordRow | null,
): HeldChatRecordRow {
  if (
    earlier === null ||
    last.revision !== earlier.revision ||
    last.ownerEpoch !== earlier.ownerEpoch
  )
    return last;
  const candidate = atTiedPlace(last, earlier);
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
    firstMessageAt: mergeFirstMessageAt(candidate, earlier),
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
 * a row held from a reply that did not carry it. A chat's kind changes only
 * with its revision, so a row of the same revision fills it and never replaces
 * it.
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

type PlacedOldHistory = Exclude<
  ChatOldHistory,
  { readonly state: "unavailable" }
> & { readonly parentBefore: string | null };

/** Whether a history fact says where the chat stood before, nowhere included. */
function statesPlaceBefore(
  history: ChatOldHistory | undefined,
): history is PlacedOldHistory {
  return (
    history !== undefined &&
    history.state !== "unavailable" &&
    history.parentBefore !== undefined
  );
}

/** `madeNew` is only stated beside `parentBefore`, so on its own it says nothing. */
function statesUnpairedMadeNew(history: ChatOldHistory | undefined): boolean {
  return (
    history !== undefined &&
    history.state !== "unavailable" &&
    history.madeNew !== undefined &&
    history.parentBefore === undefined
  );
}

/**
 * What `row` says of its history, with what `source`, another row of the same
 * copy, adds to it: where the chat stood before (`parentBefore`, `madeNew`).
 * That place never changes once stated, so a row without it comes from a view
 * that does not know it. A row that says nothing of its history takes the whole
 * fact, which the place cannot stand without, but only of its own revision.
 */
function filledOldHistory(
  row: HeldChatRecordRow,
  source: HeldChatRecordRow,
): ChatOldHistory | undefined {
  const history = row.oldHistory;
  if (!statesPlaceBefore(source.oldHistory)) return history;
  if (history === undefined) {
    return row.revision === source.revision ? source.oldHistory : undefined;
  }
  if (history.state === "unavailable" || statesPlaceBefore(history)) {
    return history;
  }
  const { parentBefore, madeNew } = source.oldHistory;
  return { ...history, parentBefore, madeNew };
}

/** `row` with the history that another row of one answer adds, if of its copy. */
function withHistoryOf(
  row: HeldChatRecordRow,
  other: HeldChatRecordRow | undefined,
): HeldChatRecordRow {
  return other === undefined || other.ownerEpoch !== row.ownerEpoch
    ? row
    : { ...row, oldHistory: filledOldHistory(row, other) };
}

function withoutPlaceBefore(
  history: ChatOldHistory | undefined,
): ChatOldHistory | undefined {
  if (history === undefined || history.state === "unavailable") return history;
  const { parentBefore: _parentBefore, madeNew: _madeNew, ...rest } = history;
  return rest;
}

const THREAD_ORIGIN_FIELDS = [
  "threadOf",
  "anchorMessageId",
  "anchorAt",
] as const;

/** Older views can omit origin fields of the same copy at the same revision. */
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
    oldHistory: filledOldHistory(held, candidate),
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

/** The revision a row must exceed to move the chat from the place `row` has. */
function placeRevisionOf(row: HeldChatRecordRow): number {
  return row.placeRevision ?? row.revision;
}

/** Whether `row` is, or was before its link was hidden, of an external conversation. */
function isExternalThread(row: HeldChatRecordRow): boolean {
  return Boolean(row.external) || row.externalThread === true;
}

/** `row` without its external link, still known as a thread of one. */
function withoutExternalLink(row: HeldChatRecordRow): HeldChatRecordRow {
  return {
    ...row,
    external: undefined,
    externalThread: isExternalThread(row),
  };
}

/**
 * Whether the row replacing `held` leaves the chat at the place `held` has: its
 * kind, parent, thread bot and anchor. They change together and only with the
 * revision, so only a higher revision that states a kind moves a chat whose
 * kind is held. A row without a kind comes from a view that does not know the
 * place, whatever else it names.
 */
function keepsHeldPlace(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow,
): boolean {
  return (
    held.chatKind !== undefined &&
    (candidate.chatKind === undefined ||
      candidate.revision <= placeRevisionOf(held))
  );
}

/** `candidate` at the place `source` has, with what `source` lacks of it filled. */
function atPlaceOf(
  source: HeldChatRecordRow,
  candidate: HeldChatRecordRow,
): HeldChatRecordRow {
  return {
    ...candidate,
    parentChatId: source.parentChatId,
    // The kind is the named parent's, so another parent's is not taken.
    parentKind:
      candidate.parentChatId === source.parentChatId
        ? candidate.parentKind
        : source.parentKind,
    chatKind: source.chatKind,
    ...fillThreadOriginFields(
      source,
      fillsMissingThreadOrigin(candidate, source) ? candidate : source,
    ),
  };
}

/**
 * `candidate` where either row is of an external conversation. Such a thread
 * never changes its kind, and a row that omits the conversation keeps it only
 * under the same parent.
 */
function landedExternalThread(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow,
): HeldChatRecordRow {
  const carryExternal =
    !candidate.external && canCarryExternal(candidate, held);
  return {
    ...candidate,
    chatKind: held.chatKind === "thread" ? "thread" : candidate.chatKind,
    external: carryExternal ? held.external : candidate.external,
    externalThread: true,
    threadOf: carryExternal ? held.threadOf : candidate.threadOf,
  };
}

/** A replacement can omit facts already known about this copy. */
function landedChatRow(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow,
): HeldChatRecordRow {
  let row = candidate;
  if (isExternalThread(candidate) || isExternalThread(held)) {
    row = landedExternalThread(candidate, held);
  } else if (keepsHeldPlace(candidate, held)) {
    row = atPlaceOf(held, candidate);
  }
  return {
    ...row,
    placeRevision: Math.max(placeRevisionOf(held), candidate.revision),
    parentKind: landedParentKind(row, held),
    firstMessageAt: mergeFirstMessageAt(row, held),
    oldHistory: filledOldHistory(row, held),
  };
}

export function createChatRecordTable(
  sources: ChatRecordTableSources,
): ChatRecordTable {
  const { getCurrentUserId, servingHostId, onBeforePublish, now } = sources;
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
  // A successful local create states the registry home even if a stream
  // row beats the receipt. Keep that fact separate from the held row: its
  // null still requests a complete list and admits an explicit document home.
  const registryCreations = new Map<
    string,
    {
      readonly viewer: string;
      readonly chatId: string;
      readonly hostId: string;
      owner: string | null;
    }
  >();

  // A team host files its own row under the environment. Bind that
  // owner once. A newly minted chat has epoch zero until moved.
  function isCreatedCopy(
    row: ChatProjection,
    hostId: string,
    owner: string | null,
  ): boolean {
    if (
      !row.ownedByViewer ||
      row.pendingMove ||
      row.docResident !== null ||
      row.hostId !== hostId ||
      row.userId === null ||
      (owner !== null && owner !== row.userId)
    )
      return false;
    const held = table.retainedRow(
      chatRefKey({
        ownerUserId: row.userId,
        originHostId: hostId,
        chatId: row.id,
      }),
    );
    return held?.origin === "own" && held.ownerEpoch === 0;
  }

  function projectCreationHomes(
    records: ChatsSlice,
    viewer: string | null,
  ): ChatsSlice {
    if (registryCreations.size === 0) return records;
    let byId: Record<string, ChatProjection> | undefined;
    for (const [key, creation] of registryCreations) {
      const { chatId, hostId, owner } = creation;
      const row = Object.hasOwn(records.byId, chatId)
        ? records.byId[chatId]
        : undefined;
      // Cloud publication can retire the stand-in before the host
      // speaks. Conversely a late receipt keeps a shadowed stand-in
      // through an omitting list. Neither event retracts the creation.
      if (
        viewer === creation.viewer &&
        row === undefined &&
        (owner === null ||
          pendingCreations.has(
            chatRefKey({ ownerUserId: viewer, originHostId: hostId, chatId }),
          ))
      )
        continue;
      if (
        viewer !== creation.viewer ||
        !row ||
        !isCreatedCopy(row, hostId, owner)
      ) {
        registryCreations.delete(key);
        continue;
      }
      creation.owner = row.userId;
      byId ??= { ...records.byId };
      byId[chatId] = { ...row, docResident: false };
    }
    return byId === undefined ? records : { ...records, byId };
  }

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
      (mergeFirstMessageAt(candidate, held) !== held.firstMessageAt ||
        filledOldHistory(held, candidate) !== held.oldHistory));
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
   * Drops the provisional row of a chat that ended. One owner's chat keeps its
   * id when it moves, so it may have ended on another host than it was shown
   * from; another owner's same-id chat is another chat.
   */
  const dropEndedProvisional = (ended: {
    readonly chatId: string;
    readonly ownerUserId: string;
    readonly originHostId: string;
  }): boolean => {
    if (provisional.peek(ended.chatId)?.row.userId === ended.ownerUserId)
      return provisional.drop(ended.chatId);
    return dropProvisionalOnHost(ended.chatId, ended.originHostId);
  };

  /**
   * Whether this table's own list, which does not name the chat, still says
   * that it is gone. Only the host a chat lives on can say so for the viewer's
   * own chat. No list could ever confirm a chat with no known host, and another
   * person's may be one the viewer no longer has access to.
   */
  const listSettlesProvisional = ({
    row,
    source,
  }: ProvisionalEntry<ChatProjection, string | null>): boolean =>
    source === null || source === servingHostId() || !row.ownedByViewer;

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
    // A row the viewer is shown takes the id over from whatever host it comes.
    if (
      isChatVisibleToUser(
        record.origin,
        record.ownerUserId,
        getCurrentUserId(),
        answeredForViewer,
      )
    )
      provisional.drop(record.chatId);
    else dropProvisionalOnHost(record.chatId, record.originHostId);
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
    for (const [key, creation] of registryCreations) {
      if (creation.chatId === chatId) dropped = registryCreations.delete(key);
    }
    for (const [key, retained] of pendingCreations) {
      if (retained.pending.chatId !== chatId) continue;
      pendingCreations.delete(key);
      dropped = true;
    }
    return dropped;
  };

  // Specify the held row type here so callbacks can read `docResident`
  // even if a hook accepts the wider wire type. A result annotation alone
  // can leave the generic argument to inference from the callbacks.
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
        const records = projectCreationHomes(
          chatRecordsSlice(
            latestCopies(visibleRows).map((row) =>
              pendingExternalConfirmation.has(chatRefKey(row))
                ? { ...row, external: undefined }
                : row,
            ),
            currentUserId,
            answeredForViewer,
          ),
          currentUserId,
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
      onUpsertAdmitted: expirePendingCreationForRecord,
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
    registryCreations.clear();
    pendingExternalConfirmation.clear();
    table.mapRetainedRows((row) =>
      row.revision === NO_CHAT_CONTENT_REVISION
        ? null
        : {
            ...withoutExternalLink(row),
            remoteArchive: undefined,
            oldHistory: withoutPlaceBefore(row.oldHistory),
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
  ): void {
    if (firstViewerSnapshot || pendingExternalConfirmation.size > 0) {
      const identities = new Map<string, HeldChatRecordRow>();
      for (const record of records) {
        const key = chatRefKey(record);
        if (confirmedDeletions.has(key) || table.isAbsorbed(record)) continue;
        const existing = identities.get(key);
        if (existing !== undefined && isOlderInAnswer(record, existing))
          continue;
        identities.set(key, record);
      }
      table.mapRetainedRows((row) => {
        const key = chatRefKey(row);
        if (!firstViewerSnapshot && !pendingExternalConfirmation.has(key))
          return row;
        const candidate = identities.get(key);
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
        return withoutExternalLink(row);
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

  function canRegisterCreation(pending: PendingChatCreation): boolean {
    // A delayed receipt cannot revive a deleted or retracted copy.
    return (
      !isRetractedOnHost(
        table.retractionsInForce(),
        pending.chatId,
        pending.hostId,
      ) &&
      !confirmedDeletionsOnHost.has(hostChatKey(pending.hostId, pending.chatId))
    );
  }

  /** Holds a stand-in unless its key is already held. */
  function retainCreation(retained: RetainedChatCreation): boolean {
    const { pending, ownerUserId } = retained;
    if (pending.draftReceiptOnly || !canRegisterCreation(pending)) return false;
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

  /** One row an answer about that chat alone brought. */
  function landPointRead(
    record: CompatibleChatRecordSummary,
  ): ChatRecordPublication | null {
    if (!statesWatermark(record)) return null;
    const key = chatRefKey(record);
    if (confirmedDeletions.has(key)) return null;
    stampIfUnanswered();
    const held = table.retainedRow(key);
    if (isOlderThanHeld(record, held)) {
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

  return {
    retainedRowSize: () => table.retainedRowSize(),
    current: () => table.current(),
    ingestSeq: () => table.ingestSeq(),
    snapshotIncompleteSeq: () =>
      table.snapshotIncompleteSeq() + pendingSnapshotIncompleteSeq,
    deltaIncompleteSeq: () => table.deltaIncompleteSeq(),

    // The list states the home. The table applies it within the revision
    // and viewer rules for that copy.
    applyRecords: (records, issuedAtSeq) => {
      observeViewer();
      const nextViewer = getCurrentUserId();
      snapshotViewer = answeredForViewer === nextViewer ? "same" : "changed";
      const firstViewerSnapshot =
        viewerSnapshotRequired || snapshotViewer === "changed";
      answeredForViewer = nextViewer;
      publishedForViewer = nextViewer;
      viewerSnapshotRequired = nextViewer === null;
      provisional.answer(listSettlesProvisional);
      const stated = records.filter(statesWatermark);
      reconcileExternalSnapshot(stated, issuedAtSeq, firstViewerSnapshot);
      const snapshotRows = new Map<string, HeldChatRecordRow>();
      for (const record of stated) {
        const key = chatRefKey(record);
        if (confirmedDeletions.has(key)) continue;
        const earlier = snapshotRows.get(key);
        if (earlier !== undefined && isOlderInAnswer(record, earlier)) {
          snapshotRows.set(key, withHistoryOf(earlier, holdChatRecord(record)));
          continue;
        }
        const candidate = preserveBatchCreatorOwnership(
          preserveEqualRevisionCreatorOwnership(
            holdChatRecord(record),
            table.retainedRow(key),
            snapshotViewer === "same",
          ),
          earlier ?? null,
        );
        snapshotRows.set(key, withHistoryOf(candidate, earlier));
      }
      const result = published(
        table.applySnapshot([...snapshotRows.values()], issuedAtSeq),
      );
      for (const key of pendingExternalConfirmation) {
        if (table.retainedRow(key) === null)
          pendingExternalConfirmation.delete(key);
      }
      // A held stamp could otherwise turn every later poll into `unchanged`,
      // leaving an unconfirmed fact masked without another full answer.
      if (pendingExternalConfirmation.size > 0)
        pendingSnapshotIncompleteSeq += 1;
      snapshotViewer = null;
      return result;
    },

    applyTouches: (patches) => {
      observeViewer();
      stampIfUnanswered();
      return published(table.applyTouches(patches));
    },

    applyConfirmedMutation: (mutation) => {
      observeViewer();
      if (mutation.kind === "upsert") return landPointRead(mutation.record);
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
      registryCreations.delete(
        hostChatKey(mutation.originHostId, mutation.chatId),
      );
      // By `(chatId, host)` rather than by `key`: the removal is filed under the
      // row's owner, and a stand-in for an environment-owned chat is filed
      // under the viewer who created it (see `expirePendingCreationForRecord`).
      dropPendingCreationsOnHost(mutation.chatId, mutation.originHostId);
      dropEndedProvisional(mutation);
      if (table.retainedRow(key) !== null) {
        pendingExternalConfirmation.delete(key);
        return published(table.removeRow(key));
      }
      return published(table.republish());
    },

    applyUnlistedRows: ({ read, kept, streamed, ended }) => {
      observeViewer();
      return published(
        table.applyTogether(() => {
          for (const row of ended) {
            const key = chatRefKey(row);
            registryCreations.delete(hostChatKey(row.originHostId, row.chatId));
            pendingExternalConfirmation.delete(key);
            table.removeRow(key);
          }
          for (const record of read) {
            const key = chatRefKey(record);
            // The full answer a snapshot would have been, unless it is older
            // than the row held.
            if (
              statesWatermark(record) &&
              !isOlderThanHeld(record, table.retainedRow(key))
            ) {
              pendingExternalConfirmation.delete(key);
            }
            landPointRead(record);
            table.holdUnlisted(key);
          }
          for (const row of kept) table.holdUnlisted(chatRefKey(row));
          for (const row of streamed) table.holdStreamed(chatRefKey(row));
        }),
      );
    },

    applyTogether: (writes) => published(table.applyTogether(writes)),

    applyDelta: (delta) => {
      observeViewer();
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
            // provisional row is weaker still. Creations go by
            // `(chatId, host)`, as a confirmed deletion drops them. A move
            // ends only the copy on the host it left.
            () => {
              pendingExternalConfirmation.delete(key);
              registryCreations.delete(
                hostChatKey(delta.originHostId, delta.chatId),
              );
              const droppedProvisional =
                delta.reason === "moved"
                  ? dropProvisionalOnHost(delta.chatId, delta.originHostId)
                  : dropEndedProvisional(delta);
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
      // still surfaces when its own record arrives.
      //
      // Taken from the CALLER, who captured it when the request left, rather
      // than read live here. This runs when the host answers, and a profile
      // change while the create was in flight would otherwise file a chat
      // authorized as user A under user B - visible to B, and unretirable by
      // A's real record when it arrives under its actual owner.
      if (pending.ownerUserId === null) return null;
      observeViewer();
      if (pending.draftReceiptOnly) {
        if (!canRegisterCreation(pending)) return null;
      } else if (
        !retainCreation({
          pending,
          ownerUserId: pending.ownerUserId,
          createdAt: now(),
        })
      ) {
        return null;
      }
      if (pending.confirmedHere && pending.ownerUserId === getCurrentUserId()) {
        const { hostId, chatId } = pending;
        registryCreations.set(hostChatKey(hostId, chatId), {
          viewer: pending.ownerUserId,
          hostId,
          chatId,
          owner: null,
        });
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
