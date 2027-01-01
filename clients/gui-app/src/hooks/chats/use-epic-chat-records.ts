import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { StoreApi } from "zustand";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { CloudChatSummaryV14 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { useShortListTaskHostEvidence } from "@/hooks/epic/use-epic-node-host-ids";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  CHAT_RECORD_PUBLIC_ID_LIST_MINOR,
  CHAT_RECORD_WITHOUT_AGENTS_LIST_MINOR,
  type ChatRecordSummaryV116,
} from "@traycer/protocol/host/epic/chat-records";
import type {
  RecordListRecencyPatch,
  RecordListRevision,
  RecordListStamp,
} from "@traycer/protocol/host/epic/record-list-revision";
import {
  chatWantSeq,
  noteChatListAnswered,
  readWantedChatsAfterPositionLoss,
  rowsBesideList,
  type RowsBesideList,
} from "@/lib/chats/ensure-chats-held";
import {
  nextRecordObservation,
  recordListPositionGeneration,
} from "@/lib/chats/record-stream-coverage";
import {
  useRequireWholeChatList,
  useWholeChatListDemandEpoch,
  wholeChatListDemand,
} from "@/hooks/chats/use-whole-chat-list-demand";
import { useSettledLocalNotificationFeed } from "@/lib/notifications/notification-feed-mode";
import {
  lastShortListFrame,
  replaceShortChatList,
} from "@/lib/chats/short-chat-list-membership";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  useProjectedRecordCounter,
  useRecordListStamp,
  useRecordListStreamStamp,
} from "@/hooks/chats/use-record-list-stamp";
import { useHostQueryWithResponseMap } from "@/hooks/host/use-host-query";
import { readHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostSupportsPublicationRedirectRevision } from "@/hooks/chats/use-chat-publication-targets";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicAwaitsConversion } from "@/lib/epic-selectors";
import { hostQueryKeys } from "@/lib/query-keys";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { isChatVisibleToUser } from "@/stores/epics/open-epic/projection-helpers";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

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

// Every tab shares the store and list cache entry. Count each lost
// connection or missed stream update once across those observers.
interface ListRecovery {
  reconnects: number;
  opened: boolean;
  gaps: number;
  coveredDecodePosition: number;
  noteGap(gap: RecordListRevision | number): void;
}

const recoveryByStore = new WeakMap<StoreApi<OpenEpicState>, ListRecovery>();

function listRecovery(store: StoreApi<OpenEpicState>): Readonly<ListRecovery> {
  const held = recoveryByStore.get(store);
  if (held !== undefined) return held;
  // The control lane can already have reported cloud sync connected while
  // the records lane is still opening for the first time.
  const { hostTransportStatus } = store.getState();
  let firstDial = hostTransportStatus === "connecting";
  let lastGap: RecordListRevision | number | null = null;
  const recovery: ListRecovery = {
    reconnects: 0,
    opened: hostTransportStatus === "open",
    gaps: 0,
    coveredDecodePosition: 0,
    noteGap(gap) {
      // A published revision object or a projected incomplete-apply count
      // identifies the same gap in every tab. Replace a pre-gap request once.
      if (lastGap === gap) return;
      lastGap = gap;
      recovery.gaps += 1;
    },
  };
  recoveryByStore.set(store, recovery);
  store.subscribe((state, previous) => {
    if (state.hostTransportStatus === previous.hostTransportStatus) return;
    if (state.hostTransportStatus === "open") {
      // A clean first connection lost no stream. A failed dial, a drop or
      // a reset through "connecting" still needs a fresh snapshot.
      if (!firstDial) recovery.reconnects += 1;
      recovery.opened = true;
    }
    firstDial = false;
  });
  return recovery;
}

interface ListDispatch {
  readonly positionGeneration: number;
  readonly sentAt: number;
  readonly seq: number;
  readonly snapshotIncompleteSeq: number;
  readonly refsSeq: number;
  // Where the chats wanted by id stood: see `rowsBesideList`.
  readonly wantSeq: number;
  readonly refsViewerGeneration: number;
  readonly statusCycle: number;
  readonly generation: string;
  // The generation without its gaps: what a pending snapshot must match.
  readonly source: string;
  readonly sentStamp: boolean;
  readonly viewerUserId: string;
  readonly withoutAgents: boolean;
  readonly demandEpoch: number;
  readonly shortFrameAtDispatch: RecordListRevision | null;
  // A first request can learn its own version from the opening handshake.
  readonly discovering: boolean;
  version: SchemaVersion | null | "ambiguous";
  // A failure still needs recovery if that handshake or first open overtook it.
  errorFacts: string;
}

const latestDispatch = new WeakMap<StoreApi<OpenEpicState>, ListDispatch>();

const withoutAgentsFloor = {
  method: "epic.listChatRecords",
  version: { major: 1, minor: CHAT_RECORD_WITHOUT_AGENTS_LIST_MINOR },
} as const;

function canAskWithoutAgents(version: SchemaVersion | null): boolean {
  return (
    version === null ||
    (version.major === 1 &&
      version.minor >= CHAT_RECORD_WITHOUT_AGENTS_LIST_MINOR)
  );
}

function answerVersion(
  dispatch: ListDispatch | null,
  hostId: string | null,
): ListDispatch["version"] {
  if (dispatch === null) return null;
  if (dispatch.version !== null || !dispatch.discovering)
    return dispatch.version;
  // The first handshake can finish before the manifest subscription mounts.
  return readHostMethodSchemaVersion(hostId, "epic.listChatRecords");
}

function listStatesPublicIds(version: ListDispatch["version"]): boolean {
  return (
    version !== null &&
    version !== "ambiguous" &&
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

function snapshotFacts(
  generation: string,
  version: ListDispatch["version"],
): string {
  if (version === "ambiguous") return "ambiguous";
  const key = version === null ? "none" : `${version.major}.${version.minor}`;
  return `${generation}:${key}`;
}

function selectedSnapshotFacts(
  generation: string,
  version: ListDispatch["version"],
  withoutAgents: boolean,
  demandEpoch: number,
): string {
  const epoch =
    version !== "ambiguous" && canAskWithoutAgents(version) ? demandEpoch : 0;
  return snapshotFacts(`${generation}:${epoch}:${withoutAgents}`, version);
}

function checkListSelection(
  response: {
    readonly kind: "snapshot" | "unchanged";
    readonly appliedSelect?: "without-agents" | undefined;
  },
  request: ListDispatch | null,
  defaultWithoutAgents: boolean,
): void {
  const withoutAgents = request?.withoutAgents ?? defaultWithoutAgents;
  if (withoutAgents !== (response.appliedSelect === "without-agents")) {
    throw new Error(
      "The task chat list response does not match the requested selection.",
    );
  }
  if (
    withoutAgents &&
    response.kind === "unchanged" &&
    request?.sentStamp !== true
  ) {
    throw new Error(
      "The task chat list response did not restate a held stamp.",
    );
  }
}

function shortFrameAheadOf(
  answer: ChatRecordListAnswer,
  store: StoreApi<OpenEpicState>,
): RecordListRevision | null {
  if (answer.listRequest?.withoutAgents !== true) return null;
  const frame = lastShortListFrame(store);
  if (frame === null || answer.listRequest.shortFrameAtDispatch === frame)
    return null;
  const { listStamp } = answer;
  return listStamp?.epoch !== frame.epoch || listStamp.revision < frame.revision
    ? frame
    : null;
}

function stampFacts(
  facts: string | null,
  positionGeneration: number,
): string | null {
  return facts === null ? null : `${facts}:${positionGeneration}`;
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
   * The `@1.16` row, NOT the base one and not an older minor's. A narrower row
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
   *  - without the bot facts and `publicId` (the `@1.8`..`@1.12` fields), a
   *    thread draws as a bot, a mascot change waits for a reload, and an agent
   *    chip cannot match the chat by the id an agent was given.
   *  - without `ownerEpoch` (the `@1.13` field), the record table cannot order
   *    transfers or recognize a host that states no watermark.
   *  - without `parentKind` (the `@1.16` field), a chat's role waits on the
   *    artifact index instead of the serving computer's statement.
   *
   * `null` means the answer carried NO rows to apply - the `@1.3`
   * `unchanged` arm. Distinct from `[]`, which is the positive claim that
   * this epic has no chats and retracts everything the fence allows.
   */
  readonly chats: readonly ChatRecordSummaryV116[] | null;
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
   * The host's stamp before accounting for any stream updates that
   * overtook an `unchanged` answer.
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
  /** What tells which held rows this answer may end. `null` with no session. */
  readonly listRequest: ListDispatch | null;
  /** The task's `statusCycle` the list was asked under. `null` with no session. */
  readonly statusCycleAtDispatch: number | null;
  /** Whether the rows state `publicId`: the list was asked at its minor or above. */
  readonly publicIdStated: boolean;
  /** The viewer the request was asked for; the store drops the rows for anyone else. */
  readonly askedForViewer: string;
  /**
   * The facts the request left under (mutation invalidations, reconnects, the
   * list's negotiated version). This answer's stamp is sent back only while
   * they hold; any change asks for a snapshot. `null` with no session.
   */
  readonly snapshotFacts: string | null;
}

function stampAfterAnswer(
  answer: ChatRecordListAnswer,
  held: RecordListStamp | null,
  tookSnapshot: boolean,
): RecordListStamp | null {
  if (!tookSnapshot) return null;
  const incoming = answer.listStamp;
  // An unchanged reply supplies only recency patches. Applying those before
  // the contiguous deltas would leave their list revision and this touch
  // watermark. A snapshot can replace rows and must stand on its own stamp.
  if (
    answer.chats === null &&
    incoming !== null &&
    held !== null &&
    held.epoch === incoming.epoch &&
    held.revision > incoming.revision
  ) {
    return { ...incoming, revision: held.revision };
  }
  return incoming;
}

function applyChatRecordAnswer(
  state: OpenEpicState,
  answer: ChatRecordListAnswer,
  { kept, ended }: RowsBesideList,
): boolean {
  if (answer.chats !== null) {
    return state.applyChatRecordSnapshot({
      revision: answer.publicationRedirectRevision,
      supported: answer.publicationRedirectRevisionSupported,
      answerSequence: answer.answerSequence,
      // Unstamped answers from a pool or native host rely on issuedAtSeq.
      // That fence cannot distinguish requests at one ingest position.
      // This query allows one in-flight fetch per key,
      // and a cancelled fetch never becomes `answer`, so no two such answers
      // both land here. A change that lets two reads of this list overlap
      // into the store must carry its own request order.
      rows: answer.chats,
      issuedAtSeq: answer.issuedAtSeq,
      // `evicted` rides beside the record table, restated by every
      // snapshot and kept across the `unchanged` arm below. The chat
      // references too, each owner's row with its public id, so a value
      // the host no longer states does not outlive the snapshot that
      // dropped it, and a delta written since dispatch is not undone.
      refsIssuedAtSeq: answer.refsIssuedAtSeq,
      evictionRequestedAt: answer.listRequest?.sentAt ?? null,
      publicIdStated: answer.publicIdStated,
      askedForViewer: answer.askedForViewer,
      withoutAgents: answer.listRequest?.withoutAgents ?? false,
      kept,
      ended,
    });
  }
  state.recordChatPublicationRedirectRevision(
    answer.publicationRedirectRevision,
    answer.publicationRedirectRevisionSupported,
    answer.answerSequence,
    null,
  );
  // The `unchanged` arm. No fence: this answer carried no rows, so it
  // authorizes no omission and the snapshot watermark stays where the
  // last rows answer left it.
  //
  // Guarded on emptiness because that is the STEADY STATE of a quiet
  // epic - `unchanged` with nothing touched, every 20s - and the apply
  // crosses the runtime worker's command bridge. The table would gate it
  // to nothing at the far end; not sending it costs one comparison.
  if (answer.touched.length > 0) {
    state.applyChatRecordTouches(
      answer.touched,
      answer.listRequest?.withoutAgents === true,
    );
  }
  if (ended.length > 0) state.applyChatRowsReadById([], ended, undefined);
  return true;
}

// Match the computer's listCloudChats projection. Only a known unwritten
// thread with a parent and no anchor evidence can state that it has no
// anchor. Older rows may leave either fact unknown.
function poolAnchorMessageId(
  row: ChatRecordSummaryV116,
): string | null | undefined {
  if (row.anchorMessageId !== undefined) return row.anchorMessageId;
  if (
    row.firstMessageAt === null &&
    row.chatKind === "thread" &&
    row.threadOf !== undefined &&
    (row.external
      ? row.threadOf === row.parentChatId
      : Boolean(row.parentChatId)) &&
    row.anchorAt === undefined
  )
    return null;
  return undefined;
}

/**
 * Feeds the epic session's record table from the host's chat registry.
 *
 * ## What this closes
 *
 * The host registry supplies chats missing from the epic document. The
 * store unions both sources so those chats have rows and can open live.
 *
 * A failed list read keeps the last known rows. An unsupported answer is
 * terminal for this request, so it does not consume retry attempts.
 *
 * ## Change signal
 *
 * Polled (20s, `HOST_METHOD_POLL_TABLE`) plus explicit invalidation from the
 * chat mutations this client makes ({@link invalidateEpicChatRecords}).
 * The app-wide chat record stream delivers deltas independently of the
 * task's transport. Opening that transport for the first time is not a gap.
 */
export function useEpicSyncChatRecords(
  epicId: string,
): readonly CloudChatSummaryV14[] | null {
  useShortListTaskHostEvidence(epicId);
  // A session can stay mounted on A while the app switches to B. Only the
  // session client may supply records to that session's store.
  const client = useEpicSessionHostClient();
  const handle = useMaybeOpenEpicHandle();
  const awaitsConversion = useEpicAwaitsConversion();
  const settledLocalFeed = useSettledLocalNotificationFeed();
  useRequireWholeChatList(settledLocalFeed);
  // `hasDocReplica: false` asks the host to serve the doc-resident chats too:
  // this app holds no copy of the task document to read them from.
  //
  // `knownRevision: null` here is the QUERY KEY's value, not the payload's:
  // the stamp is replaced per dispatch through `buildRequest` below, and it
  // deliberately does not reach the key. A stamp in the key would mint a fresh
  // cache entry on every tick the host's revision moved - so the poll would
  // refetch from scratch forever and the gating it exists for would never
  // fire - and one frozen into the key at mount would be stale by the second
  // tick. `null` is also the truthful value for the one dispatch that really
  // does hold nothing: the first one.
  const params = useMemo(
    () => ({
      epicId,
      hasDocReplica: false,
      knownRevision: null,
    }),
    [epicId],
  );
  // Viewer-scoped, exactly like the cloud-chat reads: the response is one
  // identity's own chats, so two users on one installation have different
  // correct answers and must never share a cache slot.
  const viewerUserId = useCloudChatViewerId();
  const store = handle?.store ?? null;
  const demand = wholeChatListDemand(store);
  const demandEpoch = useWholeChatListDemandEpoch(demand);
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
  // Each store has an immutable generation, so its first read has a fresh
  // key. Unobserved generations are collected after gcTime.
  const fenceIdentity = store?.getState().ingestFenceIdentity ?? null;
  // The serving host, read from the SESSION's own client - the same value
  // `useHostQuery` puts in this query's key, and never `useAddressableHostId()`,
  // which would answer for a host this session is not projecting.
  const hostId = useReactiveHostReadiness(client).hostId;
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
  // Tabs sharing a store share its stamp for the same epic, viewer and host.
  // Detaching the last reader drops it because stream updates can be missed.
  // A snapshot, never `unchanged`, after a mutation invalidated the list, a
  // reconnect, or a change in the list's negotiated version: the facts below
  // ride with each dispatch, and a held stamp is sent back only under the
  // facts it was answered under. A downgrade's unchanged reply would
  // otherwise keep richer public ids the older host never states.
  // The reconnect and the version change also ask for that snapshot at once,
  // rather than leaving it to the next poll.
  const recovery = useMemo(
    () => (store === null ? null : listRecovery(store)),
    [store],
  );
  // Opening can unstrand a failed first read even when it does not
  // invalidate a successful snapshot. Observe that edge for errors only.
  const readFirstOpen = useCallback(
    () => (recovery?.opened === true ? 1 : 0),
    [recovery],
  );
  const firstOpen = useProjectedRecordCounter(subscribeToStore, readFirstOpen);
  // Read live by a retry and by the edges below, which a disabled query does
  // not stop: the host still refuses the list, and its end asks anyway.
  const readAwaitsConversion = useCallback(
    () => store !== null && store.getState().migration.status !== "idle",
    [store],
  );
  const refetchOnEdge = useRef<(() => Promise<unknown>) | null>(null);
  useEffect(() => {
    if (store === null || recovery === null) return;
    return store.subscribe((state, previous) => {
      if (
        recovery.reconnects > 0 &&
        state.hostTransportStatus === "open" &&
        previous.hostTransportStatus !== "open"
      ) {
        void refetchOnEdge.current?.();
      }
    });
  }, [store, recovery]);
  const readListVersion = useCallback(
    () => readHostMethodSchemaVersion(hostId, "epic.listChatRecords"),
    [hostId],
  );
  const readWithoutAgents = useCallback(
    () =>
      store !== null &&
      demand.read() % 2 === 0 &&
      canAskWithoutAgents(readListVersion()),
    [demand, readListVersion, store],
  );
  const forCurrentSelection = useCallback(
    (request: ListDispatch | null): boolean =>
      request === null ||
      (request.withoutAgents === readWithoutAgents() &&
        (request.demandEpoch === demand.read() ||
          !canAskWithoutAgents(readListVersion()))),
    [demand, readListVersion, readWithoutAgents],
  );
  useEffect(() => {
    let seen = readListVersion();
    return subscribeNegotiatedManifests(() => {
      const now = readListVersion();
      if (now?.major === seen?.major && now?.minor === seen?.minor) return;
      const request = store === null ? undefined : latestDispatch.get(store);
      // openAck precedes the unary send, but the manifest is shared by
      // connections. If they disagree, even briefly, the first answer
      // cannot establish the version or authorize a conditional poll.
      if (request?.discovering && request.version !== "ambiguous") {
        request.version = seen === null ? now : "ambiguous";
      }
      seen = now;
      void refetchOnEdge.current?.();
    });
  }, [readListVersion, store]);
  const readSource = useCallback(
    (): string => String(recovery?.reconnects ?? 0),
    [recovery],
  );
  const readGeneration = useCallback(
    (): string =>
      [
        readSource(),
        recovery?.gaps ?? 0,
        invalidationsByHost.get(invalidationKey(hostId)) ?? 0,
      ].join(":"),
    [hostId, readSource, recovery],
  );
  const readSnapshotFacts = useCallback(
    () =>
      selectedSnapshotFacts(
        readGeneration(),
        readListVersion(),
        readWithoutAgents(),
        demand.read(),
      ),
    [demand, readGeneration, readListVersion, readWithoutAgents],
  );
  const stamp = useRecordListStamp(store, epicId, viewerUserId, hostId);
  // The stamp a dispatch sends: the one held, under the facts it was answered
  // under, else none.
  const stampToSend = (): RecordListStamp | null =>
    stamp.snapshotFacts() ===
    stampFacts(readSnapshotFacts(), recordListPositionGeneration(hostId, store))
      ? stamp.read()
      : null;
  const query = useHostQueryWithResponseMap<
    HostRpcRegistry,
    "epic.listChatRecords",
    ChatRecordListAnswer,
    ListDispatch | null
  >({
    cacheKeyIdentity: [viewerUserId, fenceIdentity],
    client,
    method: "epic.listChatRecords",
    params,
    // What this client holds, at the moment the request leaves. An older host
    // never sees it at all: the request is projected onto the negotiated
    // minor, and `@1.2`'s schema has no `knownRevision` to project it into.
    buildRequest: (base) => ({
      ...base,
      knownRevision: stampToSend(),
      ...(readWithoutAgents() && {
        select: { kind: "without-agents" as const },
      }),
    }),
    requiredHostMethodVersion: () =>
      readWithoutAgents() ? withoutAgentsFloor : null,
    options: {
      // The host refuses the list until the task is converted. Turning the query
      // on when that is done asks at once, not at the next poll.
      enabled:
        !awaitsConversion && epicId.length > 0 && viewerUserId.length > 0,
      staleTime: 10_000,
      // Each answer has a new sequence. The store shares unchanged rows.
      structuralSharing: false,
      // Fixed polls require opt-in to the table's 20-second cadence.
      poll: true,
      retry: (failureCount, error) =>
        error.code !== "E_HOST_UNSUPPORTED" &&
        !readAwaitsConversion() &&
        failureCount < 2,
    },
    // Runs immediately before the RPC is dispatched - see
    // `ChatRecordListAnswer`. A push delta that lands while this request is
    // in flight advances the counter past this value, which is exactly how
    // the store knows the answer could not have carried that row.
    captureRequestContext: () => {
      if (handle === null) return null;
      const { store } = handle;
      const state = store.getState();
      const generation = readGeneration();
      const version = readListVersion();
      const sentStamp = stampToSend() !== null;
      const withoutAgents = readWithoutAgents();
      const demandEpoch = demand.read();
      const dispatch: ListDispatch = {
        positionGeneration: recordListPositionGeneration(hostId, store),
        sentAt: nextRecordObservation(),
        seq: state.peekChatIngestSeq(),
        // Read here, in the same statement as the fence, because the two are
        // compared against each other's consequences - see
        // `ChatRecordListAnswer.snapshotIncompleteSeqAtDispatch`.
        snapshotIncompleteSeq: state.chatSnapshotIncompleteSeq,
        refsSeq: state.chatRecordRefs.seq,
        wantSeq: chatWantSeq(handle),
        refsViewerGeneration: state.chatRecordRefs.viewerGeneration,
        statusCycle: state.statusCycle,
        generation,
        source: readSource(),
        version,
        discovering: version === null && !sentStamp,
        errorFacts: [
          selectedSnapshotFacts(
            generation,
            version,
            withoutAgents,
            demandEpoch,
          ),
          readFirstOpen(),
        ].join(":"),
        // `buildRequest` ran in this same dispatch, just before.
        sentStamp,
        viewerUserId,
        withoutAgents,
        demandEpoch,
        shortFrameAtDispatch: lastShortListFrame(store),
      };
      latestDispatch.set(store, dispatch);
      return dispatch;
    },
    mapResponse: ({ response, requestContext }) => {
      if (response.kind === "rows") {
        throw new Error("A read of the chat list was answered by id.");
      }
      const context = requestContext ?? null;
      checkListSelection(response, context, readWithoutAgents());
      nextRecordAnswerSequence += 1;
      const version = answerVersion(context, hostId);
      return {
        publicationRedirectRevision: response.publicationRedirectRevision,
        publicationRedirectRevisionSupported:
          hostSupportsPublicationRedirectRevision(hostId) ?? false,
        answerSequence: nextRecordAnswerSequence,
        // `unchanged` maps to `null`, never to `[]`. An empty array is not the
        // neutral value here: the store merges omissions against the dispatch
        // fence, so an empty answer RETRACTS every row that landed before it.
        // "Nothing changed" and "you have no chats" must not share a
        // representation.
        chats: response.kind === "snapshot" ? response.chats : null,
        // The `snapshot` arm carries no patches by construction: its rows are
        // the recency.
        touched: response.kind === "unchanged" ? response.touched : [],
        listStamp: response.listStamp,
        issuedAtSeq: context === null ? null : context.seq,
        snapshotIncompleteSeqAtDispatch:
          context === null ? null : context.snapshotIncompleteSeq,
        refsIssuedAtSeq: context === null ? null : context.refsSeq,
        listRequest: context,
        statusCycleAtDispatch: context === null ? null : context.statusCycle,
        refsViewerGenerationAtDispatch:
          context === null ? null : context.refsViewerGeneration,
        publicIdStated: listStatesPublicIds(version),
        askedForViewer: context === null ? viewerUserId : context.viewerUserId,
        snapshotFacts:
          context === null
            ? null
            : selectedSnapshotFacts(
                context.generation,
                version,
                context.withoutAgents,
                context.demandEpoch,
              ),
      };
    },
  });

  // Stage 2: the push stream's stamp keeps the revision above current between
  // polls, so an ordinary record change costs one delta instead of one
  // snapshot per open tab. `query.refetch` is what a GAP falls back to - see
  // {@link useRecordListStreamStamp}.
  const refetchList = query.refetch;
  useEffect(() => {
    refetchOnEdge.current = () => {
      if (readAwaitsConversion()) return Promise.resolve();
      // With cached data, refetch normally cancels the pending read. Join a
      // pending snapshot of the same source, but replace any other read. A
      // gap or joined invalidation newer than that snapshot is read once
      // more after its answer.
      // Cancelling cannot recall an answer the host already wrote, so with
      // the thousands of chats a converted task announces, replacing the
      // read at every gap queued whole lists until the host ran out of memory.
      const request = store === null ? undefined : latestDispatch.get(store);
      const sameSnapshot =
        request !== undefined &&
        !request.sentStamp &&
        forCurrentSelection(request) &&
        request.viewerUserId === viewerUserId &&
        request.refsViewerGeneration === readRefsViewerGeneration() &&
        snapshotFacts(request.source, request.version) ===
          snapshotFacts(readSource(), readListVersion());
      return refetchList({ cancelRefetch: !sameSnapshot });
    };
  }, [
    forCurrentSelection,
    readAwaitsConversion,
    readListVersion,
    readRefsViewerGeneration,
    readSource,
    refetchList,
    store,
    viewerUserId,
  ]);
  const seenDemandEpoch = useRef(demandEpoch);
  useEffect(() => {
    if (seenDemandEpoch.current === demandEpoch) return;
    seenDemandEpoch.current = demandEpoch;
    if (canAskWithoutAgents(readListVersion())) void refetchOnEdge.current?.();
  }, [demandEpoch, readListVersion]);

  const refetchOnGap = useCallback(
    (gap: RecordListRevision | number) => {
      recovery?.noteGap(gap);
      void refetchOnEdge.current?.();
    },
    [recovery],
  );
  useRecordListStreamStamp(epicId, stamp, refetchOnGap, chatDeltaIncompleteSeq);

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
  // The pool lists the viewer's chats and task-visible collaborator chats in
  // the same snapshot. The editable projection below the poll keeps only the
  // viewer's records. Landing and the Bots panel need both.
  const poolChats = useMemo(() => {
    if (hostId !== POOL_HOST_ID) return null;
    if (
      answer === null ||
      answer.chats === null ||
      !forCurrentSelection(answer.listRequest) ||
      answeredForEarlierRows(answer, refsViewerGeneration)
    )
      return null;
    return answer.chats.map((row): CloudChatSummaryV14 => ({
      chatKind: row.chatKind,
      threadOf: row.threadOf,
      oldHistory: row.oldHistory,
      firstMessageAt: row.firstMessageAt,
      anchorMessageId: poolAnchorMessageId(row),
      identity: {
        taskId: epicId,
        chatId: row.chatId,
        ownerUserId: row.ownerUserId,
      },
      creatorUserId:
        row.starterUserId === "system" ? undefined : row.starterUserId,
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
  }, [
    answer,
    epicId,
    forCurrentSelection,
    hostId,
    refsViewerGeneration,
    viewerUserId,
  ]);
  // A background refresh retains the previous error. Let the pending
  // attempt settle before consuming a first-open recovery for that error.
  const erroredAt =
    query.isError && query.fetchStatus === "idle" ? query.errorUpdatedAt : null;
  useEffect(() => {
    if (erroredAt === null || store === null || firstOpen !== readFirstOpen())
      return;
    const dispatched = latestDispatch.get(store);
    const now = [readSnapshotFacts(), firstOpen].join(":");
    if (dispatched === undefined || dispatched.errorFacts === now) return;
    dispatched.errorFacts = now;
    void refetchOnEdge.current?.();
  }, [erroredAt, firstOpen, readFirstOpen, readSnapshotFacts, store]);
  const recordListAuthoritative = query.isSuccess;
  // A refusal of a task that is being converted is not a failed list: the
  // query asks again when the conversion ends. Marked failed, it would open
  // the task on its remembered artifact before that answer.
  const recordListFailed =
    query.isError &&
    !awaitsConversion &&
    forCurrentSelection(
      (store === null ? undefined : latestDispatch.get(store)) ?? null,
    );
  // A failed list read keeps negotiated or last-known redirect support for
  // this viewer so the failed-list gate can still read known IDs.
  useEffect(() => {
    if (viewerUserId.length === 0) return;
    // A render whose verdict belongs to rows the store has since emptied for
    // a viewer change writes nothing; the render for the current rows does.
    if (refsViewerGeneration !== readRefsViewerGeneration()) return;
    if (recordListFailed || recordListAuthoritative || awaitsConversion) {
      store?.getState().setChatRecordListFailed(recordListFailed);
    }
    if (recordListFailed && store !== null) {
      const state = store.getState();
      state.recordChatPublicationRedirectRevision(
        state.chatPublicationRedirectRevision,
        hostSupportsPublicationRedirectRevision(hostId) ??
          state.chatPublicationRedirectRevisionSupported ??
          false,
        state.chatRecordListAnswerSequence.getState(),
        null,
      );
    }
  }, [
    recordListFailed,
    recordListAuthoritative,
    awaitsConversion,
    hostId,
    readRefsViewerGeneration,
    refsViewerGeneration,
    store,
    viewerUserId,
  ]);
  const applyCurrentAnswer = useCallback(
    (session: OpenEpicStoreHandle, answer: ChatRecordListAnswer): void => {
      const { store } = session;
      const state = store.getState();
      // A sibling can see a cached answer after the stream advanced its stamp.
      if (
        answer.answerSequence <= state.chatRecordListAnswerSequence.getState()
      )
        return;
      const beside = rowsBesideList(session, answer.chats, answer.listRequest);
      if (answer.chats !== null) {
        replaceShortChatList(
          store,
          answer.listRequest?.withoutAgents === true ? answer.chats : null,
        );
      }
      const tookSnapshot = applyChatRecordAnswer(state, answer, beside);
      const positionGeneration = answer.listRequest?.positionGeneration ?? 0;
      const facts = stampFacts(answer.snapshotFacts, positionGeneration);
      // The worker can still fence out a row. The dispatch counters keep
      // the stamp provisional until the next read checks the projection.
      stamp.hold(
        stampAfterAnswer(
          answer,
          stamp.snapshotFacts() === facts ? stamp.read() : null,
          tookSnapshot,
        ),
        answer.snapshotIncompleteSeqAtDispatch,
        answer.refsViewerGenerationAtDispatch,
        facts,
      );
      if (answer.statusCycleAtDispatch !== null) {
        state.noteChatRecordListCycle(
          answer.statusCycleAtDispatch,
          demand.confirmationOpen() ? answer.answerSequence : 0,
        );
      }
      if (poolChats !== null) {
        store.setState({ poolChatList: { viewerUserId, chats: poolChats } });
      }
      store.getState().markChatRecordListAuthoritative();
      noteAppliedList(session, recovery, answer, beside);
    },
    [demand, poolChats, recovery, stamp, viewerUserId],
  );
  useEffect(() => {
    if (handle === null || !recordListAuthoritative || answer === null) return;
    if (refsViewerGeneration !== readRefsViewerGeneration()) return;
    // Viewer and list selection can move while the request is out.
    if (
      answeredForEarlierRows(answer, readRefsViewerGeneration()) ||
      !forCurrentSelection(answer.listRequest)
    ) {
      void refetchOnEdge.current?.();
      return;
    }
    const latestFrame = shortFrameAheadOf(answer, handle.store);
    if (latestFrame !== null) {
      recovery?.noteGap(latestFrame);
      void refetchOnEdge.current?.();
      return;
    }
    applyCurrentAnswer(handle, answer);
    // A gap while this request was out joined it instead of asking again. So
    // did a reconnect or a version change before a first answer existed (a
    // query with no data refetches by joining). Ask once more now, under the
    // facts as they stand, which sends no stamp.
    if (
      answer.snapshotFacts !== null &&
      answer.snapshotFacts !== readSnapshotFacts()
    ) {
      void refetchOnEdge.current?.();
    }
  }, [
    answer,
    applyCurrentAnswer,
    forCurrentSelection,
    handle,
    readSnapshotFacts,
    recordListAuthoritative,
    recovery,
    readRefsViewerGeneration,
    refsViewerGeneration,
  ]);

  return poolChats;
}

function noteAppliedList(
  handle: OpenEpicStoreHandle,
  recovery: ListRecovery | null,
  answer: ChatRecordListAnswer,
  beside: RowsBesideList,
): void {
  noteChatListAnswered(
    handle,
    answer.listStamp,
    answer.chats === null ? null : beside.kept,
  );
  const positionGeneration = answer.listRequest?.positionGeneration ?? 0;
  const lostOnPeer = recordListPositionGeneration(handle.hostId, null);
  if (
    answer.chats !== null &&
    recovery !== null &&
    positionGeneration >= lostOnPeer &&
    lostOnPeer > recovery.coveredDecodePosition
  ) {
    recovery.coveredDecodePosition = lostOnPeer;
    readWantedChatsAfterPositionLoss(handle);
  }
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
 *
 * ## Why plain invalidation, and not an explicit fetch
 *
 * Active queries refetch and inactive ones become stale. A background
 * refetch can be cancelled and reissued, but a first request without
 * cached data can still finish. A cache miss fetches on mount. Refetching
 * all would also read inactive lists for other epics on this host.
 */
export function invalidateEpicChatRecords(
  queryClient: QueryClient,
  hostId: string | null,
): void {
  const key = invalidationKey(hostId);
  invalidationsByHost.set(key, (invalidationsByHost.get(key) ?? 0) + 1);
  void queryClient.invalidateQueries({
    queryKey: hostQueryKeys.methodScope(hostId, "epic.listChatRecords"),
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
      hostQueryKeys.matchesMethodOnAnyHost(queryKey, "epic.listChatRecords") &&
      queryKey.at(-1) === ingestFenceIdentity,
  });
}
