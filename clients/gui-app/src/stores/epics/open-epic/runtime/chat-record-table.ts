import { sessionKeyOf } from "@traycer-clients/shared/replica-runtime";
import type {
  ArchiveChatPageRequest,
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
 * composes its owner, that a removal frame is addressed more coarsely than
 * that, and that this plane holds stand-ins for creations no record has come
 * back for yet.
 */
import type {
  ChatRecordRemovalReason,
  CompatibleChatRecordSummary,
} from "@traycer/protocol/host/epic/chat-records";
import type { RecordListRecencyPatch } from "@traycer/protocol/host/epic/record-list-revision";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import type {
  ChatProjection,
  ChatsSlice,
  HeldChatRecordRow,
  RecordStandIns,
} from "../types";
import { EMPTY_CHATS_SLICE, EMPTY_RECORD_STAND_INS } from "../types";
import {
  chatRecordsSlice,
  chatSlicesEq,
  isChatVisibleToUser,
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
  type RecordTablePublication,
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
   */
  readonly chatRetractions: Readonly<
    Record<string, ChatRecordRemovalReason>
  > | null;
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
  applyScopedRecords(request: ScopedChatSnapshotRequest): {
    readonly publication: ChatRecordPublication | null;
    readonly receipt: ScopedChatSnapshotReceipt;
  } | null;
  settleScopedRefresh(
    outcomes: readonly ScopedChatRefreshOutcome[],
    answeredForViewer: string,
    issuedAtSeq: number,
  ): {
    readonly publication: ChatRecordPublication | null;
    readonly accepted: readonly string[];
  };
  applyArchivePage(request: ArchiveChatPageRequest): {
    readonly publication: ChatRecordPublication | null;
    readonly observed: readonly number[];
  } | null;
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
  applyConfirmedMutation(
    mutation: ConfirmedChatMutation,
  ): ChatRecordPublication | null;
  /**
   * Rows a read by id answered, each its id's current visible winner, archived
   * ones included. Applied as point reads: they do not answer the list. A row
   * whose identity this table saw deleted, one the table wrote after
   * `issuedAtSeq`, an older revision, or another host's row of an identity
   * held from one host is left out. Nothing when the viewer is no longer
   * `answeredForViewer`.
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
   * this table's first list answer - see `provisional-record-rows.ts`. Each is
   * shown with no host and an unknown home, so opening it binds to this session
   * and every write on it stays closed, and is held with the host it was shown
   * on there. Not held: a pending creation the replaced session was showing
   * (those come only through the ordered creation carry), or a chat this table
   * has seen retracted, deleted on that host, or dropped.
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
 * A record identity is `(epicId, ownerUserId, chatId)`. The id is host-minted,
 * so two users can legitimately hold the same one inside a single task, and
 * this table is already scoped to one epic. Keying on the id alone would let a
 * collaborator's row EVICT the viewer's own same-id chat, which reads as the
 * viewer's chat vanishing from their own sidebar.
 */
function recordKey(ownerUserId: string, chatId: string): string {
  // {@link ownerScopedRowKey} holds the encoding and the argument for it.
  // This key also indexes `pendingCreations`, so a collision can
  // retire the wrong pending stand-in as well as evict the wrong row.
  return ownerScopedRowKey(ownerUserId, chatId);
}

/**
 * Whether an incoming chat row should REPLACE the one held, on the SNAPSHOT
 * path - the monotonic-`revision` test plus the two pairs it cannot judge.
 *
 * ## 1. A held row whose HOME is unknown
 *
 * The chat plane's own carve-out, narrower than the terminal twin's and for
 * the opposite reason. A delta seeds `docResident: null` for a chat it has
 * never held (see `applyDelta`), and the `@1.1` answer that states the home is
 * a fresher read of the SAME registry row, so it routinely carries the same
 * revision. `n > n` is false, so without this the row would keep its unknown
 * home for the life of the session and every write affordance on it would stay
 * closed - a chat the user can see and cannot rename.
 *
 * One direction only, and only where nothing anyone stated is overwritten: the
 * waiver applies when the HELD row's home is unknown, so a stated home is never
 * replaced by a stale answer.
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
 * Equal-revision creator changes keep the own stamp and admit a known home.
 * A confirmed point read can also carry archive facts through the existing
 * unknown-home waiver. Snapshot archive changes follow revision ordering.
 */
function isSameRevisionCreatorOwnershipChange(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow,
): boolean {
  return (
    candidate.revision === held.revision &&
    candidate.originHostId === held.originHostId &&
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

function preserveEqualRevisionCreatorOwnership(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow | null,
): HeldChatRecordRow {
  if (held === null || !isSameRevisionCreatorOwnershipChange(candidate, held)) {
    return candidate;
  }
  const fillExternal =
    (held.external === null || held.external === undefined) &&
    canCarryExternal(held, candidate);
  const external = fillExternal ? candidate.external : held.external;
  return {
    ...held,
    origin: "own",
    docResident: held.docResident ?? candidate.docResident,
    chatKind:
      held.chatKind ??
      (external !== null &&
      external !== undefined &&
      candidate.chatKind !== "thread"
        ? undefined
        : candidate.chatKind),
    threadOf:
      fillExternal &&
      candidate.external !== null &&
      candidate.external !== undefined
        ? candidate.threadOf
        : held.threadOf,
    external,
  };
}

/** Within one snapshot, keep the final row's fields while merging creator facts. */
function preserveBatchCreatorOwnership(
  candidate: HeldChatRecordRow,
  earlier: HeldChatRecordRow | null,
): HeldChatRecordRow {
  if (
    earlier === null ||
    candidate.revision !== earlier.revision ||
    candidate.originHostId !== earlier.originHostId
  )
    return candidate;
  const carryExternal =
    (candidate.external === null || candidate.external === undefined) &&
    canCarryExternal(candidate, earlier);
  let external = candidate.external;
  if (carryExternal) {
    external = earlier.external;
  }
  return {
    ...candidate,
    origin: isSameRevisionCreatorOwnershipChange(candidate, earlier)
      ? "own"
      : candidate.origin,
    docResident: candidate.docResident ?? earlier.docResident,
    chatKind:
      candidate.chatKind ??
      (external !== null &&
      external !== undefined &&
      earlier.chatKind !== "thread"
        ? undefined
        : earlier.chatKind),
    threadOf: carryExternal ? earlier.threadOf : candidate.threadOf,
    external,
  };
}

function preserveEqualRevisionCreatorPointRead(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow | null,
): HeldChatRecordRow {
  const preserved = preserveEqualRevisionCreatorOwnership(candidate, held);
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

function snapshotReplacesHeld(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow,
): boolean {
  if (isSameRevisionCreatorOwnershipChange(candidate, held)) return true;
  if (held.docResident === null) return true;
  if (held.docResident && candidate.docResident === true) return true;
  return candidate.revision > held.revision;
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
    candidate.originHostId === held.originHostId &&
    held.chatKind === undefined &&
    candidate.chatKind !== undefined
  );
}

/** A missing or null external fact can be filled at the same revision. */
function fillsMissingExternal(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow,
): boolean {
  return (
    candidate.revision === held.revision &&
    candidate.originHostId === held.originHostId &&
    (held.external === null || held.external === undefined) &&
    canCarryExternal(held, candidate)
  );
}

function fillLandedChatFacts(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow,
): HeldChatRecordRow {
  const fillExternal = fillsMissingExternal(candidate, held);
  return {
    ...held,
    chatKind:
      held.chatKind ??
      (held.external !== null &&
      held.external !== undefined &&
      candidate.chatKind !== "thread"
        ? undefined
        : candidate.chatKind),
    external: fillExternal ? candidate.external : held.external,
    threadOf:
      fillExternal &&
      candidate.external !== null &&
      candidate.external !== undefined
        ? candidate.threadOf
        : held.threadOf,
  };
}

/**
 * An admitted row retains the immutable kind and external metadata that an
 * older projection cannot state. An equal-revision fill changes only the
 * missing facts.
 */
function landedChatRow(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow | undefined,
  replacesHeld: (
    candidate: HeldChatRecordRow,
    held: HeldChatRecordRow,
  ) => boolean,
): HeldChatRecordRow {
  if (held === undefined) return candidate;
  if (!replacesHeld(candidate, held)) {
    return fillLandedChatFacts(candidate, held);
  }
  const carryExternal =
    (candidate.external === null || candidate.external === undefined) &&
    candidate.originHostId === held.originHostId &&
    canCarryExternal(candidate, held);
  let external = candidate.external;
  if (carryExternal) {
    external = held.external;
  }
  return {
    ...candidate,
    chatKind:
      candidate.originHostId !== held.originHostId ||
      (external !== null &&
        external !== undefined &&
        held.chatKind !== "thread")
        ? candidate.chatKind
        : (held.chatKind ?? candidate.chatKind),
    external,
    threadOf: carryExternal ? held.threadOf : candidate.threadOf,
  };
}

/** {@link snapshotReplacesHeld}, or an equal-revision fill of a missing fact. */
function chatRowSupersedesOnSnapshot(
  candidate: HeldChatRecordRow,
  held: HeldChatRecordRow,
): boolean {
  return (
    snapshotReplacesHeld(candidate, held) ||
    fillsMissingKind(candidate, held) ||
    fillsMissingExternal(candidate, held)
  );
}

export function createChatRecordTable(
  sources: ChatRecordTableSources,
): ChatRecordTable {
  const { getCurrentUserId, onBeforePublish, now } = sources;
  const confirmedDeletions = new Set<string>();
  const identityKey = (row: {
    readonly ownerUserId: string;
    readonly originHostId: string;
    readonly chatId: string;
  }): string => sessionKeyOf([row.ownerUserId, row.originHostId, row.chatId]);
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
   * rows - `(ownerUserId, chatId)` - and held in their OWN map rather than
   * seeded into that one.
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
  const pendingExternalConfirmation = new Map<string, string>();
  let pendingSnapshotIncompleteSeq = 0;
  let applyingViewerChange = false;
  const refreshTargets = new Map<string, ScopedChatRefreshTarget>();
  let nextRefreshToken = 0;
  let scopedAuthoritySeq = 0;
  let scopedDispatchFloor = 0;
  let lastScopedAnswerSequence = 0;
  let scopedReplay: {
    readonly receipt: ScopedChatSnapshotReceipt;
    readonly ingestSeq: number;
  } | null = null;
  /** While a new viewer's answer lands, a same-revision row whose origin moved replaces the held one. */
  const viewerChangeReplacesHeld = (
    candidate: HeldChatRecordRow,
    held: HeldChatRecordRow,
  ): boolean =>
    applyingViewerChange &&
    candidate.revision === held.revision &&
    candidate.originHostId === held.originHostId &&
    candidate.origin !== held.origin;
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
    provisional.drop(record.chatId);
    pendingCreations.delete(recordKey(record.ownerUserId, record.chatId));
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
   * The id-coarse arm, for the two callers that genuinely have no owner to
   * narrow by, both of which are addressing THIS CLIENT'S OWN creations rather
   * than reconciling somebody's record:
   *
   *  - a `remove` frame, which carries `(epicId, chatId, reason)` and no owner
   *    at all - the same coarseness the retraction map is keyed at, and bounded
   *    the same way;
   *  - a create that failed, whose caller knows the id it sent and not the
   *    profile that was signed in when the retention happened.
   *
   * Scoping the failure arm to the CURRENT user instead was considered and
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
      rowKey: (row) => recordKey(row.ownerUserId, row.chatId),
      /**
       * A `remove` frame names `(epicId, chatId, reason)` and no owner, so the
       * frame's addressing is COARSER than a record identity and a removal
       * retracts every retained row with that id in this epic.
       *
       * Bounded and invisible today - the display filter withholds every row
       * that is not the viewer's: one whose owner is not the signed-in user,
       * unless its serving host lists it as `origin: "own"` (a team host's
       * environment-owned task chat). A host serves its own rows only to a
       * viewer who may act on them and never holds two own rows with one
       * `chatId`, so the only rows that can render are ones for which `chatId`
       * IS unique. Widening the frame is a protocol change, not something to
       * guess at here.
       */
      retractionIdOf: (row) => row.chatId,
      isVisibleToUser: (row, currentUserId) =>
        isChatVisibleToUser(
          row.origin,
          row.ownerUserId,
          currentUserId,
          answeredForViewer,
        ),
      supersedesOnSnapshot: (candidate, held) =>
        viewerChangeReplacesHeld(candidate, held) ||
        chatRowSupersedesOnSnapshot(candidate, held),
      /**
       * The bare guard, and deliberately NOT the snapshot rule - the twin
       * shares one function across both paths and this plane must not. Neither
       * waiver above survives here: both rest on "a later ANSWER is a fresher
       * read of the same map", and a delta is not a read of that map at all.
       * See {@link snapshotReplacesHeld}'s closing section. A same-revision
       * row that fills a missing kind or external fact lands on both paths:
       * it arrives merged into the held row and moves nothing else.
       */
      supersedesOnUpsert: (candidate, held) =>
        upsertReplacesHeld(candidate, held) ||
        fillsMissingKind(candidate, held) ||
        fillsMissingExternal(candidate, held),
      landedRow: (candidate, held, rule) => {
        const landed = landedChatRow(
          candidate,
          held,
          rule === "snapshot"
            ? (row, heldRow) =>
                viewerChangeReplacesHeld(row, heldRow) ||
                snapshotReplacesHeld(row, heldRow)
            : upsertReplacesHeld,
        );
        const key = recordKey(candidate.ownerUserId, candidate.chatId);
        if (
          held !== undefined &&
          pendingExternalConfirmation.has(key) &&
          !canCarryExternal(landed, held)
        ) {
          pendingExternalConfirmation.delete(key);
        }
        return landed;
      },
      recency: {
        // The patch addresses the same owner-scoped identity the rows are
        // keyed by - `id` on the wire is this plane's `chatId`.
        rowKeyOfPatch: (patch) => recordKey(patch.ownerUserId, patch.id),
        revisionOf: (row) => row.revision,
        /**
         * `docResident` is deliberately UNTOUCHED, and that is the one thing
         * worth saying here: a patch is a registry quiet write, it says
         * nothing about the home, and stamping one would either state a home
         * nothing decided or retract the one the last answer stated - see
         * {@link snapshotReplacesHeld}'s first clause, which exists
         * because an unknown home closes every write affordance on the row.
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
          visibleRows.map((row) =>
            pendingExternalConfirmation.has(
              recordKey(row.ownerUserId, row.chatId),
            )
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
          return next;
        return {
          ...next,
          byId: Object.fromEntries(
            next.allIds.map((id) => [
              id,
              { ...next.byId[id], external: undefined },
            ]),
          ),
        };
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
      // A retraction outranks a creation this client is still holding open:
      // removal is terminal and absorbing, and an optimistic row is the weakest
      // claim there is. A provisional row is weaker still.
      onRemoval: (chatId) => {
        scopedReplay = null;
        refreshTargets.delete(chatId);
        const droppedProvisional = provisional.drop(chatId);
        return dropPendingCreationsForChat(chatId) || droppedProvisional;
      },
    },
  );

  // Invalidate on the first operation observing a new viewer, before it can
  // retain that viewer's facts. The snapshot still controls publication.
  function observeViewer(): void {
    const viewer = getCurrentUserId();
    if (viewer === publishedForViewer) return;
    scopedReplay = null;
    refreshTargets.clear();
    pendingExternalConfirmation.clear();
    table.mapRetainedRows((row) => ({
      ...row,
      external: undefined,
      origin:
        row.origin === "own" && row.ownerUserId !== viewer
          ? "foreign"
          : row.origin,
    }));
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
      !table.snapshotMayObserve(
        recordKey(row.ownerUserId, row.chatId),
        issuedAtSeq,
      ) &&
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
    records: readonly CompatibleChatRecordSummary[],
    issuedAtSeq: number | null,
    firstViewerSnapshot: boolean,
    partial: boolean,
  ): void {
    if (firstViewerSnapshot || pendingExternalConfirmation.size > 0) {
      const identities = new Map<string, HeldChatRecordRow>();
      for (const record of records) {
        if (
          confirmedDeletions.has(identityKey(record)) ||
          table.isRetracted(record.chatId)
        )
          continue;
        identities.set(recordKey(record.ownerUserId, record.chatId), record);
      }
      table.mapRetainedRows((row) => {
        const key = recordKey(row.ownerUserId, row.chatId);
        if (!firstViewerSnapshot && !pendingExternalConfirmation.has(key))
          return row;
        const candidate = identities.get(key);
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
          pendingExternalConfirmation.set(key, row.chatId);
          return row;
        }
        if (candidate === undefined) {
          pendingExternalConfirmation.set(key, row.chatId);
          return row;
        }
        if (
          candidate.revision < row.revision &&
          !viewerChangeReplacesHeld(candidate, row) &&
          !chatRowSupersedesOnSnapshot(candidate, row)
        ) {
          pendingExternalConfirmation.set(key, row.chatId);
          return row;
        }
        if (canCarryExternal(candidate, row)) {
          pendingExternalConfirmation.delete(key);
          return row;
        }
        if (
          !viewerChangeReplacesHeld(candidate, row) &&
          !chatRowSupersedesOnSnapshot(candidate, row)
        ) {
          pendingExternalConfirmation.set(key, row.chatId);
          return row;
        }
        pendingExternalConfirmation.delete(key);
        return { ...row, external: undefined };
      });
    }
  }

  function published(
    publication: {
      readonly slice: ChatsSlice;
      readonly retractions: Readonly<
        Record<string, ChatRecordRemovalReason>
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
      chatRetractions: publication.retractions,
    };
  }

  /** Holds `retained` unless a gate refuses it or its key is already held. */
  function retainCreation(retained: RetainedChatCreation): boolean {
    const { pending, ownerUserId } = retained;
    // A chat this session has already seen retracted cannot be created back
    // into view - the same absorbing rule the record paths apply.
    if (table.isRetracted(pending.chatId)) return false;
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
    // as long as that row is held, and `onRemoval` still drops it.
    const key = recordKey(ownerUserId, pending.chatId);
    if (pendingCreations.has(key)) return false;
    pendingCreations.set(key, retained);
    return true;
  }

  // Both list scopes state the home of every row they carry.
  function applyRecords(
    records: readonly CompatibleChatRecordSummary[],
    issuedAtSeq: number | null,
    scope: RecordSnapshotScope<HeldChatRecordRow> | null,
  ): ChatRecordPublication | null {
    observeViewer();
    const nextViewer = getCurrentUserId();
    applyingViewerChange = answeredForViewer !== nextViewer;
    const firstViewerSnapshot = viewerSnapshotRequired || applyingViewerChange;
    answeredForViewer = nextViewer;
    publishedForViewer = nextViewer;
    viewerSnapshotRequired = nextViewer === null;
    // The answer the provisional rows stood in for.
    provisional.retire();
    if (scope?.kind === "replace") pendingExternalConfirmation.clear();
    else
      reconcileExternalSnapshot(
        records,
        issuedAtSeq,
        firstViewerSnapshot,
        scope?.kind === "partial",
      );
    const snapshotRows = new Map<string, HeldChatRecordRow>();
    const snapshotObservations = new Map<string, HeldChatRecordRow>();
    for (const record of records) {
      const key = recordKey(record.ownerUserId, record.chatId);
      const observationKey = sessionKeyOf([
        record.ownerUserId,
        record.chatId,
        record.originHostId,
        String(record.revision),
      ]);
      const retained = table.retainedRow(key);
      const earlier = snapshotRows.get(key) ?? null;
      const held = earlier ?? retained;
      if (!confirmedDeletions.has(identityKey(record))) {
        const candidate = preserveBatchCreatorOwnership(
          preserveEqualRevisionCreatorOwnership(record, retained),
          snapshotObservations.get(observationKey) ?? null,
        );
        snapshotObservations.set(observationKey, candidate);
        snapshotRows.set(key, candidate);
      } else if (held !== null && held.originHostId !== record.originHostId) {
        // A stale deleted-host row says nothing about a same-id peer's omission.
        snapshotRows.set(key, held);
      }
    }
    const rows = [...snapshotRows.values()];
    const result = published(
      scope === null
        ? table.applySnapshot(rows, issuedAtSeq)
        : table.applyScopedSnapshot(rows, issuedAtSeq, scope),
    );
    for (const key of pendingExternalConfirmation.keys()) {
      if (table.retainedRow(key) === null)
        pendingExternalConfirmation.delete(key);
    }
    // A held stamp could otherwise turn every later poll into `unchanged`,
    // leaving an unconfirmed fact masked without another full answer.
    if (pendingExternalConfirmation.size > 0) pendingSnapshotIncompleteSeq += 1;
    applyingViewerChange = false;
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

  function ingestScopedRecords(
    records: readonly CompatibleChatRecordSummary[],
    issuedAtSeq: number,
    replaceAuthority: boolean,
  ): {
    readonly publication: ChatRecordPublication | null;
    readonly receipt: ScopedChatSnapshotReceipt;
  } {
    const indexes = new Map(
      records.map((row, index) => [
        recordKey(row.ownerUserId, row.chatId),
        index,
      ]),
    );
    const observed: number[] = [];
    const onObserved = (
      candidate: HeldChatRecordRow,
      winner: HeldChatRecordRow,
    ): void => {
      const index = indexes.get(
        recordKey(candidate.ownerUserId, candidate.chatId),
      );
      if (index === undefined) return;
      const input = records[index];
      if (
        input.originHostId === candidate.originHostId &&
        input.revision === candidate.revision &&
        winner.originHostId === candidate.originHostId &&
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
    const omissions = new Map<string, ScopedChatRefreshTarget | null>();
    const publication = applyRecords(records, issuedAtSeq, {
      kind: "partial",
      onObserved,
      onOmitted: (row, rowSeq) => {
        if (namedIds.has(row.chatId)) return;
        if (omissions.has(row.chatId) || row.archived) {
          omissions.set(row.chatId, null);
          refreshTargets.delete(row.chatId);
          return;
        }
        const current = refreshTargets.get(row.chatId);
        if (current?.rowSeq === rowSeq) {
          omissions.set(row.chatId, current);
          return;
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
      },
    });
    const omitted = [...omissions.values()].filter((target) => target !== null);
    return { publication, receipt: { observed, omitted } };
  }

  function currentRefreshKey(target: ScopedChatRefreshTarget): string | null {
    if (refreshTargets.get(target.chatId)?.token !== target.token) return null;
    const key = recordKey(target.ownerUserId, target.chatId);
    const held = table.retainedRow(key);
    return held !== null &&
      !held.archived &&
      held.originHostId === target.originHostId &&
      held.revision === target.revision &&
      table.snapshotMayObserve(key, target.rowSeq)
      ? key
      : null;
  }

  function settleScopedRefresh(
    outcomes: readonly ScopedChatRefreshOutcome[],
    answeredForViewer: string,
    issuedAtSeq: number,
  ): {
    readonly publication: ChatRecordPublication | null;
    readonly accepted: readonly string[];
  } {
    observeViewer();
    if (
      getCurrentUserId() !== answeredForViewer ||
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
      const key = currentRefreshKey(target);
      if (
        key === null ||
        issuedAtSeq < target.rowSeq ||
        rowCounts.get(target.chatId) !== 1
      ) {
        continue;
      }
      if (outcome.kind === "row") {
        const { row } = outcome;
        if (
          row.chatId !== target.chatId ||
          row.ownerUserId !== target.ownerUserId ||
          row.originHostId !== target.originHostId ||
          row.revision < target.revision ||
          confirmedDeletions.has(identityKey(row))
        ) {
          continue;
        }
        rows.push(
          preserveEqualRevisionCreatorPointRead(row, table.retainedRow(key)),
        );
      } else {
        pendingExternalConfirmation.delete(key);
        withdrawals.push(key);
      }
      refreshTargets.delete(target.chatId);
      accepted.push(target.chatId);
    }
    if (accepted.length === 0) return { publication: null, accepted };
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
        mutation.kind === "upsert" ? mutation.record.chatId : mutation.chatId,
      );
      if (mutation.kind === "upsert") {
        if (confirmedDeletions.has(identityKey(mutation.record))) return null;
        stampIfUnanswered();
        const key = recordKey(
          mutation.record.ownerUserId,
          mutation.record.chatId,
        );
        const held = table.retainedRow(key);
        if (held !== null) {
          if (held.originHostId !== mutation.record.originHostId) return null;
          if (mutation.record.revision < held.revision) {
            expirePendingCreationForRecord(mutation.record);
            return published(table.republish());
          }
        }
        return published(
          table.applyPointRead(
            preserveEqualRevisionCreatorPointRead(mutation.record, held),
          ),
        );
      }
      confirmedDeletions.add(identityKey(mutation));
      confirmedDeletionsOnHost.add(
        hostChatKey(mutation.originHostId, mutation.chatId),
      );
      confirmedDeletedChatIds.add(mutation.chatId);
      const key = recordKey(mutation.ownerUserId, mutation.chatId);
      // By `(chatId, host)` rather than by `key`: the removal is filed under the
      // row's owner, and a stand-in for an environment-owned chat is filed
      // under the viewer who created it (see `expirePendingCreationForRecord`).
      dropPendingCreationsOnHost(mutation.chatId, mutation.originHostId);
      // A same-id chat on another host is another chat; a later carry is
      // checked against this deletion by its source host.
      const shown = provisional.peek(mutation.chatId);
      if (
        shown !== undefined &&
        (shown.source === null || shown.source === mutation.originHostId)
      ) {
        provisional.drop(mutation.chatId);
      }
      const held = table.retainedRow(key);
      if (held !== null && held.originHostId === mutation.originHostId) {
        pendingExternalConfirmation.delete(key);
        return published(table.removeRow(key));
      }
      return published(table.republish());
    },

    applyArchivePage: ({ records, answeredForViewer, issuedAtSeq }) => {
      observeViewer();
      if (
        getCurrentUserId() !== answeredForViewer ||
        issuedAtSeq < scopedAuthoritySeq
      ) {
        return null;
      }
      const identities = new Map<string, string | null>();
      for (const record of records) {
        identities.set(record.chatId, identityKey(record));
      }
      table.forEachRetainedRow((row) => {
        const incoming = identities.get(row.chatId);
        if (incoming !== undefined && incoming !== identityKey(row)) {
          identities.set(row.chatId, null);
        }
      });
      const observed: number[] = [];
      const admitted: HeldChatRecordRow[] = [];
      records.forEach((record, index) => {
        const identity = identityKey(record);
        const key = recordKey(record.ownerUserId, record.chatId);
        if (
          !record.archived ||
          identities.get(record.chatId) !== identity ||
          confirmedDeletions.has(identity) ||
          table.isRetracted(record.chatId) ||
          !table.snapshotMayObserve(key, issuedAtSeq)
        ) {
          return;
        }
        const held = table.retainedRow(key);
        if (
          held !== null &&
          (record.revision < held.revision ||
            (record.revision === held.revision && !held.archived))
        ) {
          return;
        }
        admitted.push(preserveEqualRevisionCreatorPointRead(record, held));
        observed.push(index);
      });
      if (admitted.length === 0) return { publication: null, observed };
      stampIfUnanswered();
      return {
        publication: published(table.applyScopedRefresh(admitted, [])),
        observed,
      };
    },

    applyLookedUpRows: (records, answeredForViewer, issuedAtSeq) => {
      observeViewer();
      if (
        getCurrentUserId() !== answeredForViewer ||
        issuedAtSeq < scopedAuthoritySeq
      ) {
        return null;
      }
      // Rows that land stamp the viewer they were answered for, as every
      // other ingest does, so a team host's `own` row is shown before the
      // first list answer.
      if (records.length > 0) stampIfUnanswered();
      let publication: RecordTablePublication<ChatsSlice> | null = null;
      for (const record of records) {
        if (confirmedDeletions.has(identityKey(record))) continue;
        const key = recordKey(record.ownerUserId, record.chatId);
        // A row written after the read left is newer than its answer, even at
        // an equal revision.
        if (!table.snapshotMayObserve(key, issuedAtSeq)) continue;
        const held = table.retainedRow(key);
        if (
          held !== null &&
          (held.originHostId !== record.originHostId ||
            record.revision < held.revision)
        ) {
          continue;
        }
        publication =
          table.applyPointRead(
            preserveEqualRevisionCreatorPointRead(record, held),
          ) ?? publication;
      }
      return published(publication);
    },

    applyDelta: (delta) => {
      observeViewer();
      // The stream does not give this table an epoch. Even a replay can be
      // newer than an in-flight replacement and must make it ask afresh.
      if (lastScopedAnswerSequence > 0) table.advanceIngestFence();
      if (delta.kind === "remove") {
        for (const [key, chatId] of pendingExternalConfirmation) {
          if (chatId === delta.chatId) pendingExternalConfirmation.delete(key);
        }
        return published(table.applyRemoval(delta.chatId, delta.reason));
      }
      if (confirmedDeletions.has(identityKey(delta.record))) return null;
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
      const key = recordKey(delta.record.ownerUserId, delta.record.chatId);
      const held = table.retainedRow(key);
      const heldHome = held === null ? null : held.docResident;
      return published(
        table.applyUpsert(
          preserveEqualRevisionCreatorOwnership(
            { ...delta.record, docResident: heldHome },
            held,
          ),
          // A chat this table has never held, and the stream row cannot state
          // a home. So this apply INTRODUCES a row whose home is unknown, and
          // `routeChatWrite` reads that as "unavailable" - rename, archive,
          // reparent and delete closed on a chat the user can see.
          //
          // The repair used to be automatic: the next poll re-served the row
          // with its home. A revision-gated poll answers `unchanged` instead,
          // and a `@1.4` delta ADVANCES the held stamp - so without this
          // counter a chat created in another window or by an A2A agent
          // would never have its home stated for the life of the session.
          //
          // `held !== null` is complete whatever its home says: the value is
          // carried forward, so this delta made the representation no less
          // complete than it found it, and the row's first answer is already
          // owed by whatever introduced it.
          held === null ? "introduces-unstated" : "complete",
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
      const entries: ProvisionalEntry<ChatProjection, string | null>[] = [];
      for (const id of chats.allIds) {
        if (pending.has(id) || table.isRetracted(id)) continue;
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
          sourceHostId === null
            ? confirmedDeletedChatIds.has(id)
            : confirmedDeletionsOnHost.has(hostChatKey(sourceHostId, id))
        ) {
          continue;
        }
        entries.push({
          row: { ...row, hostId: null, docResident: null },
          source: sourceHostId,
        });
      }
      const carried = provisional.carry(entries, viewerUserId);
      return carried ? published(table.republish()) : null;
    },

    standIns: () => shownStandIns,

    retireProvisionalRows() {
      if (!provisional.retire()) return null;
      return published(table.republish());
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
