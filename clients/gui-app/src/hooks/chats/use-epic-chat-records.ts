import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { StoreApi } from "zustand";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  CHAT_RECORD_PUBLIC_ID_LIST_MINOR,
  CHAT_RECORD_SELECT_LIST_MINOR,
  type ChatRecordSummaryV18,
  type ListChatRecordsResponseV113,
  type UnarchivedRecordListStamp,
} from "@traycer/protocol/host/epic/chat-records";
import type {
  RecordListRecencyPatch,
  RecordListStamp,
} from "@traycer/protocol/host/epic/record-list-revision";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  useProjectedRecordCounter,
  useRecordListStamp,
  useRecordListStreamStamp,
} from "@/hooks/chats/use-record-list-stamp";
import { useHostQueryWithResponseMap } from "@/hooks/host/use-host-query";
import { readHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { RequiredHostMethodVersion } from "@traycer-clients/shared/host-transport/host-messenger";
import { hostSupportsPublicationRedirectRevision } from "@/hooks/chats/use-chat-publication-targets";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { UNARCHIVED_FIRST_LIST_ENABLED } from "@/hooks/chats/unarchived-first-list-switch";
import { hostQueryKeys, isPrimaryChatRecordsRead } from "@/lib/query-keys";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  GUI_PROJECTS_EPIC_DOC_REPLICA,
  isChatVisibleToUser,
} from "@/stores/epics/open-epic/projection-helpers";
import type {
  ChatListCoverage,
  OpenEpicState,
} from "@/stores/epics/open-epic/store";
import type { ScopedChatListSnapshot } from "@/stores/epics/open-epic/scoped-chat-records";
import { appLogger } from "@/lib/logger";

// Publication-target entries can outlive any one record-list query. A new
// answer must order after the old one even if that viewer's list was evicted.
let nextRecordAnswerSequence = 0;

// How many times each host's list was invalidated by a mutation. Part of the
// facts a held stamp is sent under: an invalidated list is read again as a
// snapshot, never as `unchanged`, so a value the mutation dropped does not
// survive on a stamp from before it.
const invalidationsByHost = new Map<string, number>();

function invalidationKey(hostId: string | null): string {
  return hostId ?? "";
}

// How many times each session's task host link came back to "open". Part of
// the same facts. Counted once per store, by one subscription that lives as
// long as the store, not per hook: every tab of a task shares the store and
// the list's cache entry, so they must read the same count, or each would
// re-ask for the answer the other one applied.
const reconnectsByStore = new WeakMap<
  StoreApi<OpenEpicState>,
  { count: number }
>();

function reconnectCounter(store: StoreApi<OpenEpicState>): {
  readonly count: number;
} {
  const held = reconnectsByStore.get(store);
  if (held !== undefined) return held;
  const counter = { count: 0 };
  reconnectsByStore.set(store, counter);
  store.subscribe((state, previous) => {
    if (
      state.hostTransportStatus === "open" &&
      previous.hostTransportStatus !== "open"
    ) {
      counter.count += 1;
    }
  });
  return counter;
}

// Answers a whole read cannot receive, per store: how many have dropped the
// task's stamps, and whether one has dropped them since a whole answer was
// last applied under the facts as they stood. The count is part of the same
// facts, so no tab of the task sends a stamp it held before such an answer,
// whichever tab's read it answered: the tabs share the store and the list's
// cache entry, and a retry may leave from any of them. Only the first such
// answer after an applied one counts, so a peer that keeps answering this way
// moves the facts once, not on every failure.
const malformedAnswersByStore = new WeakMap<
  StoreApi<OpenEpicState>,
  { readonly count: number; readonly countedSinceApply: boolean }
>();

/**
 * The unarchived read's floor, checked by the connection that carries it: a
 * read asked under `@1.13` that leaves on an older connection is refused there
 * rather than sent without its `select`.
 */
const UNARCHIVED_READ_FLOOR: RequiredHostMethodVersion = {
  method: "epic.listChatRecords",
  version: { major: 1, minor: CHAT_RECORD_SELECT_LIST_MINOR },
};

type ListReadAnswer = Extract<
  ListChatRecordsResponseV113,
  {
    kind:
      | "snapshot"
      | "unchanged"
      | "unarchivedSnapshot"
      | "unarchivedUnchanged";
  }
>;

const LIST_READ_ARMS = {
  whole: { snapshot: "snapshot", unchanged: "unchanged" },
  unarchived: {
    snapshot: "unarchivedSnapshot",
    unchanged: "unarchivedUnchanged",
  },
} as const satisfies Record<
  ChatListCoverage,
  { snapshot: ListReadAnswer["kind"]; unchanged: ListReadAnswer["kind"] }
>;

/**
 * Fails a list read answered as it cannot be: in an arm another read
 * receives, or an `unchanged` arm to a read that sent no stamp, which only a
 * snapshot answers. The first such answer since a list answer was applied
 * drops every tab's stamp.
 */
function assertListReadAnswer(
  response: ListChatRecordsResponseV113,
  store: StoreApi<OpenEpicState> | null,
  coverage: ChatListCoverage,
  sentStamp: boolean,
): asserts response is ListReadAnswer {
  const arms = LIST_READ_ARMS[coverage];
  if (response.kind === arms.snapshot) return;
  if (response.kind === arms.unchanged && sentStamp) return;
  const held = store === null ? undefined : malformedAnswersByStore.get(store);
  if (store !== null && held?.countedSinceApply !== true) {
    malformedAnswersByStore.set(store, {
      count: (held?.count ?? 0) + 1,
      countedSinceApply: true,
    });
  }
  throw new Error(
    `epic.listChatRecords answered a ${coverage} read that ${sentStamp ? "sent" : "sent no"} stamp with "${response.kind}".`,
  );
}

/** A list answer was applied under the facts as they stand. */
function rearmMalformedAnswerCount(store: StoreApi<OpenEpicState>): void {
  const held = malformedAnswersByStore.get(store);
  if (held?.countedSinceApply === true) {
    malformedAnswersByStore.set(store, { ...held, countedSinceApply: false });
  }
}

// The facts the list's latest request left under, per store, or the facts a
// follow-up already consumed. A first request that settles in an error
// carries no answer to compare, so an edge it joined is read from here: one
// follow-up under the facts now, and the edge is consumed by it, so a host
// that keeps failing is not asked again until the facts move.
const dispatchedFactsByStore = new WeakMap<StoreApi<OpenEpicState>, string>();

// The answer, per store, whose repair has been asked for: every tab of the
// task shares the store and the list's cache entry, so one tab asks and the
// others do not restart its read.
const repairedAnswerByStore = new WeakMap<StoreApi<OpenEpicState>, number>();

/** Whether this tab is the first to repair `answerSequence` for `store`. */
function claimAnswerRepair(
  store: StoreApi<OpenEpicState>,
  answerSequence: number,
): boolean {
  if (repairedAnswerByStore.get(store) === answerSequence) return false;
  repairedAnswerByStore.set(store, answerSequence);
  return true;
}

// The coverage epoch, per store, whose whole snapshot was held back and asked
// for again at once. Once per widening: a busy task holds rows back often,
// and after that one read the poll asks.
const reaskedWideningByStore = new WeakMap<StoreApi<OpenEpicState>, number>();

/**
 * Whether a list asked at the host's negotiated version states `publicId` on
 * its rows. Below the minor the upgraded rows carry `null` for a host that
 * never said anything, which the app reads as absent. Read when the request
 * leaves, so an answer is labelled by the version it was asked at.
 */
function listStatesPublicIds(hostId: string | null): boolean {
  const version = readHostMethodSchemaVersion(hostId, "epic.listChatRecords");
  return (
    version !== null &&
    (version.major > 1 || version.minor >= CHAT_RECORD_PUBLIC_ID_LIST_MINOR)
  );
}

/** Whether `answer` was dispatched for chat references since emptied. */
function answeredForEarlierRows(
  answer: ChatRecordListAnswer | null,
  generationNow: number | null,
): boolean {
  return (
    answer !== null &&
    answer.refsViewerGenerationAtDispatch !== null &&
    answer.refsViewerGenerationAtDispatch !== generationNow
  );
}

/** What a list request read from the store at the moment it left. */
interface ListRequestContext {
  readonly seq: number;
  readonly snapshotIncompleteSeq: number;
  readonly deltaIncompleteSeq: number;
  readonly streamInvalidationSeq: number;
  readonly refsSeq: number;
  readonly refsViewerGeneration: number;
  readonly snapshotFacts: string;
  readonly sentStamp: boolean;
  readonly publicIdStated: boolean;
  readonly viewerUserId: string;
  readonly coverageEpoch: number;
}

/** The fields of a cached answer that its arm decides. */
type ListAnswerArmFields = Pick<
  ChatRecordListAnswer,
  "chats" | "touched" | "listStamp" | "unarchivedStamp"
>;

/** The fields of a cached answer read at dispatch. */
type ListAnswerDispatchFields = Pick<
  ChatRecordListAnswer,
  | "issuedAtSeq"
  | "snapshotIncompleteSeqAtDispatch"
  | "refsIssuedAtSeq"
  | "refsViewerGenerationAtDispatch"
  | "publicIdStated"
  | "askedForViewer"
  | "snapshotFacts"
  | "coverageEpoch"
  | "deltaIncompleteSeqAtDispatch"
  | "streamInvalidationSeqAtDispatch"
>;

function listAnswerArmFields(response: ListReadAnswer): ListAnswerArmFields {
  // `unchanged` maps to `null`, never to `[]`. An empty array is not the
  // neutral value here: the store merges omissions against the dispatch
  // fence, so an empty answer RETRACTS every row that landed before it.
  // "Nothing changed" and "you have no chats" must not share a
  // representation. A snapshot arm carries no patches by construction: its
  // rows are the recency.
  switch (response.kind) {
    case "snapshot":
      return {
        chats: response.chats,
        touched: [],
        listStamp: response.listStamp,
        unarchivedStamp: null,
      };
    case "unchanged":
      return {
        chats: null,
        touched: response.touched,
        listStamp: response.listStamp,
        unarchivedStamp: null,
      };
    case "unarchivedSnapshot":
      return {
        chats: response.chats,
        touched: [],
        listStamp: null,
        unarchivedStamp: response.listStamp,
      };
    case "unarchivedUnchanged":
      return {
        chats: null,
        touched: response.touched,
        listStamp: null,
        unarchivedStamp: null,
      };
  }
}

/** Each `null` with no session at dispatch; the viewer is then the hook's. */
function listAnswerDispatchFields(
  context: ListRequestContext | null,
  viewerUserId: string,
): ListAnswerDispatchFields {
  if (context === null) {
    return {
      issuedAtSeq: null,
      snapshotIncompleteSeqAtDispatch: null,
      refsIssuedAtSeq: null,
      refsViewerGenerationAtDispatch: null,
      publicIdStated: false,
      askedForViewer: viewerUserId,
      snapshotFacts: null,
      coverageEpoch: null,
      deltaIncompleteSeqAtDispatch: null,
      streamInvalidationSeqAtDispatch: null,
    };
  }
  return {
    issuedAtSeq: context.seq,
    snapshotIncompleteSeqAtDispatch: context.snapshotIncompleteSeq,
    refsIssuedAtSeq: context.refsSeq,
    refsViewerGenerationAtDispatch: context.refsViewerGeneration,
    publicIdStated: context.publicIdStated,
    askedForViewer: context.viewerUserId,
    snapshotFacts: context.snapshotFacts,
    coverageEpoch: context.coverageEpoch,
    deltaIncompleteSeqAtDispatch: context.deltaIncompleteSeq,
    streamInvalidationSeqAtDispatch: context.streamInvalidationSeq,
  };
}

/**
 * The coverage epoch `answer` was asked under, while the store still asks for
 * its coverage under it; else `null`.
 */
function askedCoverageEpoch(
  answer: ChatRecordListAnswer,
  state: OpenEpicState,
): number | null {
  return answer.coverage === state.requestedChatListCoverage &&
    answer.coverageEpoch === state.chatListCoverageEpoch
    ? answer.coverageEpoch
    : null;
}

/**
 * An `unarchivedSnapshot` answer as the store applies it, with the dispatch
 * facts its stamp is held under; `null` when no session was read at dispatch.
 */
function unarchivedSnapshotOf(
  answer: ChatRecordListAnswer,
  records: readonly ChatRecordSummaryV18[],
): ScopedChatListSnapshot | null {
  const {
    coverageEpoch,
    issuedAtSeq,
    refsIssuedAtSeq,
    refsViewerGenerationAtDispatch,
    snapshotIncompleteSeqAtDispatch,
    deltaIncompleteSeqAtDispatch,
    streamInvalidationSeqAtDispatch,
  } = answer;
  if (
    coverageEpoch === null ||
    issuedAtSeq === null ||
    refsIssuedAtSeq === null ||
    refsViewerGenerationAtDispatch === null ||
    snapshotIncompleteSeqAtDispatch === null ||
    deltaIncompleteSeqAtDispatch === null ||
    streamInvalidationSeqAtDispatch === null
  ) {
    return null;
  }
  return {
    records,
    stamp: answer.unarchivedStamp,
    answerSequence: answer.answerSequence,
    issuedAtSeq,
    refsIssuedAtSeq,
    refsViewerGeneration: refsViewerGenerationAtDispatch,
    snapshotIncompleteSeq: snapshotIncompleteSeqAtDispatch,
    deltaIncompleteSeq: deltaIncompleteSeqAtDispatch,
    chatRecordsStreamInvalidationSeq: streamInvalidationSeqAtDispatch,
    answeredForViewer: answer.askedForViewer,
    publicIdStated: answer.publicIdStated,
    publicationRedirectRevision: answer.publicationRedirectRevision,
    publicationRedirectRevisionSupported:
      answer.publicationRedirectRevisionSupported,
    coverageEpoch,
  };
}

function listVersionKey(hostId: string | null): string {
  const version = readHostMethodSchemaVersion(hostId, "epic.listChatRecords");
  return version === null ? "none" : `${version.major}.${version.minor}`;
}

/**
 * Applies an answer to the unarchived read. `onApplied` runs once the store
 * has taken it, `onRefused` when the store refused a snapshot, and `refetch`
 * asks again when it cannot be applied at all.
 */
function applyUnarchivedAnswer(
  store: StoreApi<OpenEpicState>,
  answer: ChatRecordListAnswer,
  handlers: {
    readonly onApplied: () => void;
    readonly onRefused: () => void;
    readonly refetch: () => void;
  },
  epicId: string,
): void {
  const state = store.getState();
  if (answer.chats === null) {
    // `unarchivedUnchanged` says the stamp the read sent still stands at the
    // host. A delta, or an apply this store did not take whole, since it
    // left means the rows here are no longer the rows that stamp named: it
    // applies nothing, and the list is read again without a stamp.
    if (
      state.chatRecordsStreamInvalidationSeq !==
        answer.streamInvalidationSeqAtDispatch ||
      state.chatDeltaIncompleteSeq !== answer.deltaIncompleteSeqAtDispatch ||
      state.chatSnapshotIncompleteSeq !== answer.snapshotIncompleteSeqAtDispatch
    ) {
      if (state.scopedChatListStamp !== null) {
        store.setState({ scopedChatListStamp: null });
      }
      if (claimAnswerRepair(store, answer.answerSequence)) handlers.refetch();
      return;
    }
    // Its patches may name archived rows this task holds.
    state.recordChatPublicationRedirectRevision(
      answer.publicationRedirectRevision,
      answer.publicationRedirectRevisionSupported,
      answer.answerSequence,
      null,
    );
    if (answer.touched.length > 0) state.applyChatRecordTouches(answer.touched);
    handlers.onApplied();
    state.markChatRecordListAuthoritative();
    return;
  }
  const snapshot = unarchivedSnapshotOf(answer, answer.chats);
  if (snapshot === null) {
    handlers.refetch();
    return;
  }
  // The store claims each answer once across the task's tabs, and marks the
  // list complete itself once the worker has published it.
  state.applyScopedChatListSnapshot(snapshot).then(
    (applied) => {
      if (applied) handlers.onApplied();
      else handlers.onRefused();
    },
    (cause: unknown) => {
      appLogger.error(
        "[chat-records] could not apply the unarchived chat list",
        { epicId },
        cause,
      );
    },
  );
}

/**
 * What a task's list asks `hostId` for: its unarchived rows only with the
 * switch on, from a host (never the pool) that negotiated `@1.13` or above of
 * major 1. Every other case, an unknown version included, asks for the whole
 * list.
 */
function firstListCoverage(hostId: string | null): ChatListCoverage {
  if (
    !UNARCHIVED_FIRST_LIST_ENABLED ||
    hostId === null ||
    hostId === POOL_HOST_ID
  ) {
    return "whole";
  }
  const version = readHostMethodSchemaVersion(hostId, "epic.listChatRecords");
  return version !== null &&
    version.major === 1 &&
    version.minor >= CHAT_RECORD_SELECT_LIST_MINOR
    ? "unarchived"
    : "whole";
}

/**
 * What the cache holds for one `epic.listChatRecords` answer: the rows, plus
 * where the session's chat-record ingest counter stood when the request was
 * DISPATCHED. The store merges omissions against that fence - a row the
 * answer does not carry is retracted only if the answer was issued after the
 * row landed - so the fence has to be captured before the RPC, not when the
 * answer is applied. `null` when no session existed to read at dispatch.
 */
interface ChatRecordListAnswer {
  readonly publicationRedirectRevision: string | null;
  readonly publicationRedirectRevisionSupported: boolean;
  readonly answerSequence: number;
  /**
   * The `@1.8` row, NOT the base one and not an older minor's. A narrower row
   * is assignable to this in the wrong direction, so typing it down is a
   * silent narrowing rather than a type error, and each dropped field fails
   * somewhere different:
   *
   *  - without `docResident` (the `@1.1` field), the request asks for the
   *    doc-resident remainder and the cache then drops the one field that
   *    says which rows those are. What is lost surfaces on the WRITE, not the
   *    render - a rename routed to `epic.renameChat` with an id naming no
   *    registry chat.
   *  - without `head` (the `@1.2` field), a host that serves the cloud
   *    publication stamp never reaches the store with it, and the
   *    published-copy tile is back to one read per mount.
   *  - without `evicted` (the `@1.4` field), a chat whose records the host
   *    dropped opens its tile on that host, which no longer holds them,
   *    instead of on the server pool.
   *  - without `starterUserId` (the `@1.5` field), a chat on a team's
   *    computer never says who started it.
   *  - without `pendingMove` (the `@1.7` field), a terminal agent the host is
   *    still converting into a chat opens as one before it can be.
   *  - without the bot facts and `publicId` (the `@1.8` fields), a thread
   *    draws as a bot, a mascot change waits for a reload, and an agent chip
   *    cannot match the chat by the id an agent was given.
   *
   * `null` means the answer carried NO rows to apply - the `@1.3`
   * `unchanged` arm. Distinct from `[]`, which is the positive claim that
   * this epic has no chats and retracts everything the fence allows.
   */
  readonly chats: readonly ChatRecordSummaryV18[] | null;
  /**
   * What the `unchanged` arm carried instead of rows: the recency facts a
   * QUIET write moved since the stamp this request sent. Empty on the
   * `snapshot` arm, whose rows already carry their own `updatedAt`.
   *
   * Held in the CACHE ENTRY rather than applied straight from `mapResponse`
   * for the same reason the rows are: the applying effect is what knows
   * whether there is a store to apply into, and a cached answer that has not
   * reached one yet is re-offered when it appears.
   */
  readonly touched: readonly RecordListRecencyPatch[];
  /**
   * The list stamp this answer carried, sent back verbatim as the next
   * dispatch's `knownRevision` - see {@link useRecordListStamp}.
   *
   * `null` is the honest answer from a host that has no revision to report (a
   * `@1.2` peer, through the upgrade path), and it keeps this hook asking for
   * a snapshot every tick, which is exactly the behaviour that predates
   * `@1.3`.
   */
  readonly listStamp: RecordListStamp | null;
  /**
   * Always this store's own counter, because the store GENERATION is part of
   * the cache key - see the `cacheKeyIdentity` this hook builds. An entry
   * therefore belongs to exactly one session, and a fence read from another
   * generation (numerically meaningless here, and typically larger, which let
   * the omission pass retract rows the answer never covered) cannot reach the
   * applying effect.
   *
   * This used to carry a `fenceIdentity` beside it and the applying effect
   * compared the two, degrading the fence to `null` on mismatch. That check is
   * gone rather than kept as a second mechanism: with the generation in the
   * key it could not fire, and an unreachable guard is not defence in depth -
   * it is a claim about the code that the next reader would rely on. What
   * holds the guarantee is the key, and the pin that reddens if the key ever
   * stops carrying the generation.
   */
  readonly issuedAtSeq: number | null;
  /**
   * Where the store's INCOMPLETE-APPLY counter stood when this request was
   * dispatched, read from the same store and at the same moment as
   * {@link ChatRecordListAnswer.issuedAtSeq}.
   *
   * The two are one fence read from both ends. `issuedAtSeq` tells the STORE
   * which rows this answer cannot have known about; this one tells the POLL
   * whether the store ended up holding the rows the answer did carry - and so
   * whether this answer's `listStamp` may be sent back as a claim about what
   * this client holds. See `RecordListStampHold.hold`.
   *
   * `null` when no session existed to read at dispatch, which declines the hold:
   * with no store there is no apply for the claim to be about.
   */
  readonly snapshotIncompleteSeqAtDispatch: number | null;
  /**
   * The chat references' viewer generation at dispatch: the stamp this answer
   * carries is held for that row set only (`RecordListStampHold.hold`).
   * `null` when no session existed.
   */
  readonly refsViewerGenerationAtDispatch: number | null;
  /**
   * Where the store's chat-reference counter (`chatRecordRefs.seq`) stood at
   * dispatch: the fence that keeps this snapshot from undoing a stream delta
   * written while it was in flight. `null` when no session existed.
   */
  readonly refsIssuedAtSeq: number | null;
  /** Whether the rows state `publicId`: the list was asked at its minor or above. */
  readonly publicIdStated: boolean;
  /** The viewer the request was asked for; the store drops the rows for anyone else. */
  readonly askedForViewer: string;
  /**
   * The facts the request left under (mutation invalidations, reconnects, the
   * list's negotiated version, the coverage epoch). This answer's stamp is
   * sent back only while they hold; any change asks for a snapshot. `null`
   * with no session.
   */
  readonly snapshotFacts: string | null;
  /** The coverage the request asked for. */
  readonly coverage: ChatListCoverage;
  /**
   * {@link OpenEpicState.chatListCoverageEpoch} at dispatch: the answer
   * applies only while it stands. `null` with no session.
   */
  readonly coverageEpoch: number | null;
  /**
   * The stamp an `unarchivedSnapshot` carried, which the store holds only
   * under the delta and stream counters read at dispatch. `null` on every
   * other arm, and the counters `null` with no session.
   */
  readonly unarchivedStamp: UnarchivedRecordListStamp | null;
  readonly deltaIncompleteSeqAtDispatch: number | null;
  readonly streamInvalidationSeqAtDispatch: number | null;
}

/**
 * Feeds the epic session's record table from the host's chat registry.
 *
 * ## What this closes
 *
 * `OpenEpicStore.chats` used to have exactly one producer: the epic Y.Doc's
 * `chats` map. Since chat-sync-v2 nothing maintains that map - a chat created
 * after the upgrade never gets an entry and the upgrade sweep
 * deletes the entries it can prove published - so the renderer's
 * record set was a frozen, shrinking remainder. A chat with no record has no
 * tree row, no rename/archive affordances, and (through a record-gated
 * subscribe) opened as its read-only published copy on its own owning host.
 * This hook is the other producer; the store unions the two.
 *
 * ## Doc-only mode is a designed state
 *
 * A host that predates `epic.listChatRecords` answers `E_HOST_UNSUPPORTED`. The
 * store is then never told about any records and `chats` stays exactly the doc
 * projection - which is that host's own, correct, record table, since a host
 * without this method is a host that still maintained the doc. No toast, no
 * empty state: there is nothing for the user to act on, and the retry predicate
 * stops immediately rather than spending attempts on a permanent answer.
 *
 * A transport FAILURE is treated the same way this file treats every partial
 * answer: the last known rows stay published. Clearing them on a failed refetch
 * would make every network blip delete the tree rows the channel exists to
 * restore.
 *
 * ## Change signal
 *
 * Polled (20s, `HOST_METHOD_POLL_TABLE`) plus explicit invalidation from the
 * chat mutations this client makes ({@link invalidateEpicChatRecords}). There is
 * no push edge to ride: these facts are committed to the chat database, which
 * has no per-epic wire channel to this renderer - the epic Y.Doc's update stream
 * is the only one, and it is precisely what stopped carrying them.
 */
export function useEpicSyncChatRecords(
  epicId: string,
): readonly CloudChatSummary[] | null {
  // The EPIC SESSION's host - the one `handle` was acquired against - never the
  // app-wide one. The two used to be read as the same thing ("the session is
  // acquired for the addressable host and rebuilt when it changes"), but the
  // provider keeps the previous session rendered through an A→B re-point while
  // the app-wide client already answers B: this hook then applied B's record
  // list into A's store, and the record gate judged A-bound tiles against it.
  // Asking any host but the session's answers about a registry the session is
  // not projecting.
  const client = useEpicSessionHostClient();
  const handle = useMaybeOpenEpicHandle();
  // The serving host, read from the SESSION's own client - the same value
  // `useHostQuery` puts in this query's key, and never `useAddressableHostId()`,
  // which would answer for a host this session is not projecting.
  const hostId = useReactiveHostReadiness(client).hostId;
  // Re-read when a host negotiates, since that can change the answer.
  const coverage = useSyncExternalStore(subscribeNegotiatedManifests, () =>
    firstListCoverage(hostId),
  );
  // `hasDocReplica` decides whether the host serves the doc-resident
  // remainder - see `GUI_PROJECTS_EPIC_DOC_REPLICA`. Declared by us because
  // only we know it: the host would have to infer it from `epic.subscribe`'s
  // negotiated major, which this method's own version cannot see.
  //
  // `knownRevision: null` here is the QUERY KEY's value, not the payload's:
  // the stamp is replaced per dispatch through `buildRequest` below, and it
  // deliberately does not reach the key. A stamp in the key would mint a fresh
  // cache entry on every tick the host's revision moved - so the poll would
  // refetch from scratch forever and the gating it exists for would never
  // fire - and one frozen into the key at mount would be stale by the second
  // tick. `null` is also the truthful value for the one dispatch that really
  // does hold nothing: the first one. The unarchived read's own stamp rides
  // in `select` the same way.
  const params = useMemo(
    () =>
      coverage === "unarchived"
        ? {
            epicId,
            hasDocReplica: GUI_PROJECTS_EPIC_DOC_REPLICA,
            knownRevision: null,
            select: { kind: "unarchived" as const, knownRevision: null },
          }
        : {
            epicId,
            hasDocReplica: GUI_PROJECTS_EPIC_DOC_REPLICA,
            knownRevision: null,
          },
    [coverage, epicId],
  );
  // Viewer-scoped, exactly like the cloud-chat reads: the response is one
  // identity's own chats, so two users on one installation have different
  // correct answers and must never share a cache slot.
  const viewerUserId = useCloudChatViewerId();
  const store = handle?.store ?? null;
  // The session GENERATION this answer belongs to, in the CACHE KEY -
  // `OpenEpicState.ingestFenceIdentity`, minted once per store construction.
  //
  // Without it a cached answer outlives the store it was read for and is
  // served to the NEXT one, which is not a hypothetical: renderer parking
  // unmounts this hook, releases the session, and remounts it
  // against a fresh store the moment the tab is shown again. Inside
  // `staleTime` that remount is served entirely from cache - no request, and
  // a chat deleted at the host while the epic was parked reappears as though
  // it still existed. `refetchOnMount: "always"` would fix the missing
  // request and not the reappearance, because TanStack hands the observer the
  // cached rows first and refetches behind them.
  //
  // Keying on the generation states the actual relationship: the cached
  // representation of this request is generation-scoped (its fence is read
  // from one specific store), so a new generation is a different cache entry
  // and its first read is a real request. Bounded - the superseded entry is
  // unobserved and is collected on the normal `gcTime`.
  //
  // Read straight through rather than memoized: never written after
  // construction, so for a given `store` it is a constant, and a number needs
  // no referential stability to key a query.
  const fenceIdentity = store?.getState().ingestFenceIdentity ?? null;
  // How the stamp learns that an apply was incomplete. A stable getter rather
  // than the number itself: it is read at DISPATCH, and a value read at render
  // would be the one from before the poll's own answer landed. `store` is the
  // only input, and a new store is a new `fenceIdentity`, so the stamp seam this
  // feeds keeps one identity across every tick of one session.
  const readChatSnapshotIncompleteSeq = useCallback(
    () => store?.getState().chatSnapshotIncompleteSeq ?? null,
    [store],
  );
  // The DELTA half, read reactively rather than at dispatch: it has no
  // dispatch to be read at, and a move in it has to drive the gap rule below.
  const subscribeToStore = useCallback(
    (onChange: () => void) => store?.subscribe(onChange) ?? (() => undefined),
    [store],
  );
  // The row set the chat stamp describes is replaced in place when the viewer
  // changes: read live at dispatch, so a stamp is held for its own row set
  // only, and reactively, so an answer dispatched before the replacement is
  // never applied and a fresh snapshot is asked for at once.
  const readRefsViewerGeneration = useCallback(
    () => store?.getState().chatRecordRefs.viewerGeneration ?? null,
    [store],
  );
  const refsViewerGeneration = useProjectedRecordCounter(
    subscribeToStore,
    readRefsViewerGeneration,
  );
  const readChatDeltaIncompleteSeq = useCallback(
    () => store?.getState().chatDeltaIncompleteSeq ?? null,
    [store],
  );
  const chatDeltaIncompleteSeq = useProjectedRecordCounter(
    subscribeToStore,
    readChatDeltaIncompleteSeq,
  );
  // The revision-gating seam. Keyed on the same four facts the cache entry is
  // (epic, viewer, host, store generation), so the stamp dies with the row set
  // it describes - see {@link useRecordListStamp}.
  // A snapshot, never `unchanged`, after a mutation invalidated the list, a
  // reconnect, a change in the list's negotiated version, or an answer in an
  // arm this read cannot receive: the facts below ride with each dispatch,
  // and a held stamp is sent back only under the facts it was answered under.
  // A downgrade's unchanged reply would otherwise keep richer public ids the
  // older host never states.
  // The reconnect and the version change also ask for that snapshot at once,
  // rather than leaving it to the next poll.
  const reconnects = useMemo(
    () => (store === null ? null : reconnectCounter(store)),
    [store],
  );
  const refetchOnEdge = useRef<(() => Promise<unknown>) | null>(null);
  useEffect(() => {
    if (store === null) return;
    return store.subscribe((state, previous) => {
      if (
        state.hostTransportStatus === "open" &&
        previous.hostTransportStatus !== "open"
      ) {
        void refetchOnEdge.current?.();
      }
    });
  }, [store]);
  useEffect(() => {
    let seen = listVersionKey(hostId);
    return subscribeNegotiatedManifests(() => {
      const now = listVersionKey(hostId);
      if (now === seen) return;
      seen = now;
      // A version that changes the coverage changes the key, which asks on
      // its own; a refetch here would still ask under the old one.
      if (firstListCoverage(hostId) !== coverage) return;
      void refetchOnEdge.current?.();
    });
  }, [coverage, hostId]);
  // Before the query dispatches under the key this render built: every tab
  // of the task asks the store for the same coverage, so only a change moves
  // its epoch. Without a host nothing is asked, so nothing changes.
  useLayoutEffect(() => {
    if (store === null || hostId === null) return;
    store.getState().requestChatListCoverage(coverage, hostId);
  }, [coverage, hostId, store]);
  const readSnapshotFacts = useCallback(
    (): string =>
      [
        invalidationsByHost.get(invalidationKey(hostId)) ?? 0,
        reconnects?.count ?? 0,
        listVersionKey(hostId),
        store === null ? 0 : (malformedAnswersByStore.get(store)?.count ?? 0),
        store?.getState().chatListCoverageEpoch ?? 0,
      ].join(":"),
    [hostId, reconnects, store],
  );
  const heldSnapshotFacts = useRef<string | null>(null);
  const stamp = useRecordListStamp({
    epicId,
    viewerUserId,
    hostId,
    storeGeneration: fenceIdentity,
    readSnapshotIncompleteSeq: readChatSnapshotIncompleteSeq,
    readRowSetGeneration: readRefsViewerGeneration,
  });
  // The stamp a dispatch sends: the one held, under the facts it was answered
  // under, else none. The unarchived read's stamp is the store's, which drops
  // it on a delta, a stream boundary and every other move of its own facts.
  const stampToSend = (): RecordListStamp | null =>
    heldSnapshotFacts.current === readSnapshotFacts() ? stamp.read() : null;
  const unarchivedStampToSend = (): UnarchivedRecordListStamp | null =>
    heldSnapshotFacts.current === readSnapshotFacts()
      ? (store?.getState().scopedChatListStamp ?? null)
      : null;
  const query = useHostQueryWithResponseMap<
    HostRpcRegistry,
    "epic.listChatRecords",
    ChatRecordListAnswer,
    ListRequestContext | null
  >({
    cacheKeyIdentity: [viewerUserId, fenceIdentity],
    client,
    method: "epic.listChatRecords",
    params,
    // What this client holds, at the moment the request leaves. An older host
    // never sees it at all: the request is projected onto the negotiated
    // minor, and `@1.2`'s schema has no `knownRevision` to project it into.
    buildRequest: (base) =>
      base.select?.kind === "unarchived"
        ? {
            ...base,
            select: {
              kind: "unarchived",
              knownRevision: unarchivedStampToSend(),
            },
          }
        : { ...base, knownRevision: stampToSend() },
    options: {
      enabled: epicId.length > 0 && viewerUserId.length > 0,
      staleTime: 10_000,
      // Opt in to the table's fixed cadence. A `fixed` poll policy is OPT-IN
      // in `useHostQuery` (only `condition` policies poll by default), so
      // without this the 20s the table declares - and the paragraph above
      // promises - is never armed: `refetchInterval` stays `false` and the
      // only thing left refreshing the list is a window-focus refetch.
      poll: true,
      retry: (failureCount, error) =>
        error.code !== "E_HOST_UNSUPPORTED" && failureCount < 2,
    },
    requiredHostMethodVersion: () =>
      coverage === "unarchived" ? UNARCHIVED_READ_FLOOR : null,
    // Runs immediately before the RPC is dispatched - see
    // `ChatRecordListAnswer`. A push delta that lands while this request is
    // in flight advances the counter past this value, which is exactly how
    // the store knows the answer could not have carried that row.
    captureRequestContext: () => {
      if (store === null) return null;
      const state = store.getState();
      const snapshotFacts = readSnapshotFacts();
      dispatchedFactsByStore.set(store, snapshotFacts);
      return {
        seq: state.peekChatIngestSeq(),
        // Read here, in the same statement as the fence, because the two are
        // compared against each other's consequences - see
        // `ChatRecordListAnswer.snapshotIncompleteSeqAtDispatch`.
        snapshotIncompleteSeq: state.chatSnapshotIncompleteSeq,
        deltaIncompleteSeq: state.chatDeltaIncompleteSeq,
        streamInvalidationSeq: state.chatRecordsStreamInvalidationSeq,
        refsSeq: state.chatRecordRefs.seq,
        refsViewerGeneration: state.chatRecordRefs.viewerGeneration,
        snapshotFacts,
        // `buildRequest` ran in this same dispatch, just before.
        sentStamp:
          (coverage === "unarchived"
            ? unarchivedStampToSend()
            : stampToSend()) !== null,
        publicIdStated: listStatesPublicIds(hostId),
        viewerUserId,
        coverageEpoch: state.chatListCoverageEpoch,
      };
    },
    mapResponse: ({ response, requestContext }) => {
      // Only the arms of the list this read asked for answer it, and
      // `unchanged` only when it sent a stamp. Any other answer fails the
      // read as a malformed one does: none of its rows or its stamp is
      // applied, the list is not marked complete, and once the retries are
      // spent the list reads as failed. Rows applied from earlier answers
      // stay; the rows a session carried from the one it replaced, shown only
      // until its first answer, retire then, as on any failed read. The facts
      // move, so no tab sends a stamp again until a snapshot asked for after
      // the answer is applied.
      assertListReadAnswer(
        response,
        store,
        coverage,
        requestContext?.sentStamp === true,
      );
      nextRecordAnswerSequence += 1;
      return {
        publicationRedirectRevision: response.publicationRedirectRevision,
        publicationRedirectRevisionSupported:
          hostSupportsPublicationRedirectRevision(hostId) ?? false,
        answerSequence: nextRecordAnswerSequence,
        ...listAnswerArmFields(response),
        ...listAnswerDispatchFields(requestContext ?? null, viewerUserId),
        coverage,
      };
    },
  });

  // Stage 2: the push stream's stamp keeps the revision above current between
  // polls, so an ordinary record change costs one delta instead of one
  // snapshot per open tab. `query.refetch` is what a GAP falls back to - see
  // {@link useRecordListStreamStamp}.
  const refetchList = query.refetch;
  useEffect(() => {
    refetchOnEdge.current = refetchList;
  }, [refetchList]);

  useRecordListStreamStamp(
    epicId,
    stamp,
    query.refetch,
    chatDeltaIncompleteSeq,
  );

  // A loaded chat can outlive the route that reads its records. Count each
  // tab until it stops reading, keeping a successful query through the
  // worker's projection so the transcript cannot flash between the two.
  const reading = query.isEnabled && (query.isFetching || query.isSuccess);
  useLayoutEffect(() => {
    if (store === null || !reading) return;
    store.setState((s) => ({
      chatRecordListReaders: s.chatRecordListReaders + 1,
    }));
    return () => {
      store.setState((s) => ({
        chatRecordListReaders: s.chatRecordListReaders - 1,
      }));
    };
  }, [store, reading]);

  const answer = query.data ?? null;
  const erroredAt = query.isError ? query.errorUpdatedAt : null;
  useEffect(() => {
    if (erroredAt === null || store === null) return;
    const dispatched = dispatchedFactsByStore.get(store);
    const now = readSnapshotFacts();
    if (dispatched === undefined || dispatched === now) return;
    dispatchedFactsByStore.set(store, now);
    void refetchOnEdge.current?.();
  }, [erroredAt, readSnapshotFacts, store]);
  const recordListUnsupported =
    query.isError && query.error.code === "E_HOST_UNSUPPORTED";
  const recordListAuthoritative = query.isSuccess || recordListUnsupported;
  const recordListFailed = query.isError && !recordListAuthoritative;
  // Snapshot and unchanged answers settle negotiated support (@1.5 and older
  // are false). Unsupported settles false and authorizes doc-only IDs. Other
  // failures keep negotiated or last-known support for this viewer, using legacy
  // false if neither is known, so the failed-list gate can read known IDs. A
  // viewer reset alone leaves support null until that viewer's first terminal
  // answer settles it. The auth subscription resets the store synchronously
  // before this effect settles the current viewer's cached or fresh result.
  useEffect(() => {
    if (viewerUserId.length === 0) return;
    // A render whose verdict belongs to rows the store has since emptied for
    // a viewer change writes nothing; the render for the current rows does.
    if (refsViewerGeneration !== readRefsViewerGeneration()) return;
    if (recordListFailed || recordListAuthoritative) {
      store?.getState().setChatRecordListFailed(recordListFailed);
    }
    if ((recordListFailed || recordListUnsupported) && store !== null) {
      const state = store.getState();
      state.recordChatPublicationRedirectRevision(
        state.chatPublicationRedirectRevision,
        recordListUnsupported
          ? false
          : (hostSupportsPublicationRedirectRevision(hostId) ??
              state.chatPublicationRedirectRevisionSupported ??
              false),
        state.chatRecordListAnswerSequence,
        null,
      );
    }
  }, [
    recordListFailed,
    recordListAuthoritative,
    recordListUnsupported,
    hostId,
    readRefsViewerGeneration,
    refsViewerGeneration,
    store,
    viewerUserId,
  ]);
  useEffect(() => {
    if (store === null || !recordListAuthoritative) return;
    const refetchNow = (): void => {
      void refetchOnEdge.current?.();
    };
    // A stale RENDER: the store emptied the chat references for a viewer
    // change after this render, so its verdict (an unsupported error, or an
    // answer) may be another viewer's. It writes nothing; the render for the
    // current rows runs this again, since the generation is a dependency.
    if (refsViewerGeneration !== readRefsViewerGeneration()) return;
    // Stale DATA on a current render: an answer dispatched before the chat
    // references were emptied for a viewer describes a row set this store no
    // longer holds, even when the viewer is the same one again (a cached
    // answer, or one delivered late). Compared with the store's generation as
    // it is now. Such an answer applies nothing. A current unsupported verdict
    // still settles the doc-only fallback, since the old data only rides
    // along with that error; otherwise this viewer's snapshot is asked for now
    // rather than at the next poll.
    if (answeredForEarlierRows(answer, readRefsViewerGeneration())) {
      if (recordListUnsupported) {
        store.getState().markChatRecordListAuthoritative();
      } else {
        refetchNow();
      }
      return;
    }
    // An unsupported verdict with no answer before it: the doc-only fallback.
    if (answer === null) {
      store.getState().markChatRecordListAuthoritative();
      return;
    }
    // The stamp an applied answer carried is sent back only under the facts
    // it was asked under. A reconnect or a version change while the request
    // was out, before a first answer existed, joined the pending request
    // instead of asking again (a query with no data refetches by joining).
    // Ask once more now, under the facts as they stand, which sends no stamp.
    const settleFacts = (snapshotFacts: string | null): void => {
      heldSnapshotFacts.current = snapshotFacts;
      if (snapshotFacts !== null && snapshotFacts !== readSnapshotFacts()) {
        refetchNow();
      } else {
        rearmMalformedAnswerCount(store);
      }
    };
    // An answer asked for another coverage, or before the coverage last
    // changed, says nothing about the list asked for now: what it holds or
    // omits is not that list's. It applies nothing, and the list asked for
    // now is read at once.
    const coverageEpoch = askedCoverageEpoch(answer, store.getState());
    if (coverageEpoch === null) {
      if (recordListUnsupported) {
        store.getState().markChatRecordListAuthoritative();
      } else {
        refetchNow();
      }
      return;
    }
    if (answer.coverage === "unarchived") {
      applyUnarchivedAnswer(
        store,
        answer,
        {
          onApplied: () => {
            settleFacts(answer.snapshotFacts);
          },
          // A snapshot the store refused while it is still the one asked
          // for (a stream write moved its fence, say) is asked for again now,
          // once per answer, rather than at the next poll.
          onRefused: () => {
            const now = store.getState();
            if (
              !now.writeSessionEnded &&
              now.chatRecordRefs.viewerGeneration ===
                answer.refsViewerGenerationAtDispatch &&
              askedCoverageEpoch(answer, now) !== null &&
              claimAnswerRepair(store, answer.answerSequence)
            ) {
              refetchNow();
            }
          },
          refetch: refetchNow,
        },
        epicId,
      );
      return;
    }
    store
      .getState()
      .recordChatPublicationRedirectRevision(
        answer.publicationRedirectRevision,
        recordListUnsupported
          ? false
          : answer.publicationRedirectRevisionSupported,
        answer.answerSequence,
        answer.chats === null
          ? null
          : answer.chats
              .filter((row) =>
                isChatVisibleToUser(
                  row.origin,
                  row.ownerUserId,
                  viewerUserId,
                  viewerUserId,
                ),
              )
              .map((row) => row.chatId),
      );
    if (answer.chats !== null) {
      // The fence is used as captured. It was read from THIS store, because
      // the generation is in the cache key - see `ChatRecordListAnswer`.
      store.getState().applyChatRecords(answer.chats, answer.issuedAtSeq);
      // `evicted` rides beside the record table, restated by every
      // snapshot and kept across the `unchanged` arm below.
      store.getState().applyChatRecordEvictions(answer.chats);
      // The chat references too, each owner's row with its public id, so a
      // value the host no longer states does not outlive the snapshot that
      // dropped it, and a delta written since dispatch is not undone.
      store
        .getState()
        .applyChatRecordRefs(
          answer.chats,
          answer.refsIssuedAtSeq,
          answer.publicIdStated,
          answer.askedForViewer,
        );
      // Only once this snapshot is in the projection, taken whole, does the
      // store say the list is whole, while `whole` is still what it asks for.
      // One held back (an answer read before it landed after its dispatch)
      // is asked for again once, fenced after what held it back.
      void store
        .getState()
        .confirmWholeChatListCoverage(
          coverageEpoch,
          answer.snapshotIncompleteSeqAtDispatch,
        )
        .then((whole) => {
          const now = store.getState();
          if (
            !whole &&
            !now.writeSessionEnded &&
            now.chatRecordRefs.viewerGeneration ===
              answer.refsViewerGenerationAtDispatch &&
            askedCoverageEpoch(answer, now) !== null &&
            reaskedWideningByStore.get(store) !== coverageEpoch
          ) {
            reaskedWideningByStore.set(store, coverageEpoch);
            refetchNow();
          }
        });
    } else if (answer.touched.length > 0) {
      // The `unchanged` arm. No fence: this answer carried no rows, so it
      // authorizes no omission and the snapshot watermark stays where the
      // last rows answer left it.
      //
      // Guarded on emptiness because that is the STEADY STATE of a quiet
      // epic - `unchanged` with nothing touched, every 20s - and the apply
      // crosses the runtime worker's command bridge. The table would gate it
      // to nothing at the far end; not sending it costs one comparison.
      store.getState().applyChatRecordTouches(answer.touched);
    }
    // AFTER the apply, and only for an answer that reached a store. The
    // stamp is the host's record of what this client holds, and holding one
    // for an answer that was never applied would license an `unchanged`
    // reply about rows this store never received.
    //
    // Reaching a store is not the same as being taken whole by it: the apply
    // above is a fire-and-forget worker command, and the request-time fence
    // can hold rows back at the far end. So the dispatch-time
    // incomplete-apply counter rides along, and the stamp seam drops the
    // stamp if that counter has moved by the next dispatch.
    stamp.hold(
      answer.listStamp,
      answer.snapshotIncompleteSeqAtDispatch,
      answer.refsViewerGenerationAtDispatch,
    );
    settleFacts(answer.snapshotFacts);
    store.getState().markChatRecordListAuthoritative();
  }, [
    answer,
    epicId,
    readSnapshotFacts,
    recordListAuthoritative,
    readRefsViewerGeneration,
    recordListUnsupported,
    refsViewerGeneration,
    stamp,
    store,
    viewerUserId,
  ]);

  // The pool lists the viewer's chats and task-visible collaborator chats in
  // the same snapshot. The editable projection below the poll keeps only the
  // viewer's records. First-open also needs the readable collaborator rows.
  return useMemo(() => {
    if (hostId !== POOL_HOST_ID) return null;
    if (recordListUnsupported) return [];
    if (answer === null || answer.chats === null) return null;
    return answer.chats.map((row): CloudChatSummary => ({
      identity: {
        taskId: epicId,
        chatId: row.chatId,
        ownerUserId: row.ownerUserId,
      },
      ownerHostId: row.originHostId,
      createdAt: row.createdAt,
      visibility: row.visibility,
      title: row.title,
      isTitleEditedByUser: row.isTitleEditedByUser,
      parentChatId: row.parentChatId,
      isArchived: row.archived,
      runSettingsSummary: row.runSettingsSummary,
      metadataUpdatedAt: row.updatedAt,
      headSha256: row.head?.headSha256 ?? null,
      publishedAt: row.head?.publishedAt ?? null,
      throughRecordSeq: row.head?.throughRecordSeq ?? null,
      isOwnedByViewer: isChatVisibleToUser(
        row.origin,
        row.ownerUserId,
        viewerUserId,
        viewerUserId,
      ),
    }));
  }, [answer, epicId, hostId, recordListUnsupported, viewerUserId]);
}

/**
 * Drops this host's cached record list so the next read re-asks.
 *
 * Called by the chat mutations after the host has committed one, because the
 * commit lands in the chat database and NOTHING carries it back to this
 * renderer on its own: a rename, re-parent or archive of a chat with no doc
 * entry is invisible until this list is read again. Without it those
 * affordances would appear to do nothing for up to one poll interval, which is
 * the same "the click did nothing" the record channel exists to fix.
 *
 * Scoped to the method (every epic's list on that host), not to one epic's
 * params: a mutation knows the record it changed, and the epic-scoped key is
 * the params object it would have to reconstruct exactly to hit the slot.
 * Only whole reads: a read with `select` answers its own question, and the
 * rows it names that the task holds are drawn from the task.
 *
 * ## Why plain invalidation, and not an explicit fetch
 *
 * TanStack's defaults already cover the three states this key can be in when a
 * mutation lands, so nothing more is needed here:
 *  - MOUNTED AND ENABLED (the create-then-open case: the modal and the fork
 *    dialog both live inside the epic route, which mounts the sync hook) -
 *    `refetchType` defaults to `"active"`, so it refetches immediately; and
 *    `refetchQueries` defaults to `cancelRefetch: true`, so a read that was
 *    already in flight when the mutation landed - and would have answered from
 *    BEFORE the write - is cancelled and re-issued rather than allowed to
 *    settle and clear the invalidation.
 *  - CACHED BUT INACTIVE - marked invalid, hence stale, so the next observer
 *    to mount fetches rather than serving the cached rows.
 *  - NOT IN THE CACHE AT ALL (the epic just opened) - the first mount fetches
 *    anyway.
 * A `refetchType: "all"` would additionally re-read every OTHER open epic's
 * list on this host, since this key is method-scoped, for no gain.
 */
export function invalidateEpicChatRecords(
  queryClient: QueryClient,
  hostId: string | null,
): void {
  const key = invalidationKey(hostId);
  invalidationsByHost.set(key, (invalidationsByHost.get(key) ?? 0) + 1);
  void queryClient.invalidateQueries({
    queryKey: hostQueryKeys.methodScope(hostId, "epic.listChatRecords"),
    predicate: ({ queryKey }) => isPrimaryChatRecordsRead(queryKey),
  });
}

/** Invalidate just the record list that belongs to this task store. */
export function invalidateTaskChatRecords(
  queryClient: QueryClient,
  hostId: string,
  ingestFenceIdentity: OpenEpicState["ingestFenceIdentity"],
): void {
  const key = invalidationKey(hostId);
  invalidationsByHost.set(key, (invalidationsByHost.get(key) ?? 0) + 1);
  void queryClient.invalidateQueries({
    predicate: ({ queryKey }) =>
      isPrimaryChatRecordsRead(queryKey) &&
      queryKey.at(-1) === ingestFenceIdentity,
  });
}
