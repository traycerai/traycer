import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { StoreApi } from "zustand";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  ScopedChatRefreshOutcome,
  ScopedChatRefreshTarget,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  HostRpcError,
  type RequiredHostMethodVersion,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { jitteredBackoffFor } from "@traycer/protocol/host-transport/backoff";
import {
  CHAT_RECORD_SELECT_LIST_MINOR,
  LIST_CHAT_RECORDS_MAX_IDS,
  rowsAnswerForIds,
  type ChatRecordSummaryV116,
  type ListChatRecordsResponseV117,
} from "@traycer/protocol/host/epic/chat-records";
import { hostQueryOptions } from "@/hooks/host/use-host-queries";
import { readHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import {
  readHostReadiness,
  type ReactiveHostReadiness,
} from "@/hooks/host/use-reactive-host-readiness";
import type { HostRpcRegistry } from "@/lib/host";
import { lastingHostRefusal } from "@/lib/host/lasting-host-refusal";
import { captureReportIssueError } from "@/lib/report-issue-error-capture";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  chatRecordKey,
  parseChatRecordKey,
} from "@/stores/epics/open-epic/chat-record-head";
import { chatRetractionReason } from "@/stores/epics/open-epic/chat-retraction";
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";
import type {
  ChatRecordRef,
  ChatRecordRefRemoval,
  ChatRecordRefs,
} from "@/stores/epics/open-epic/chat-record-refs";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

const METHOD = "epic.listChatRecords";

const LOOKUP_FLOOR: RequiredHostMethodVersion = {
  method: METHOD,
  version: { major: 1, minor: CHAT_RECORD_SELECT_LIST_MINOR },
};

/**
 * How many parent levels a read follows from an id asked for on its own: the
 * id and at most this many parents above it are read.
 */
export const CHAT_LOOKUP_PARENT_DEPTH = 8;

const RETRY_INITIAL_MS = 1_000;
const RETRY_MAX_MS = 30_000;
const LOOKUP_ATTEMPTS = 3;

/**
 * A failure that asking again under the same session and host would meet
 * again: a peer without the select, a request it rejects, and a lasting
 * refusal, which access handling owns.
 */
function lastingLookupFailure(error: unknown): boolean {
  return (
    error instanceof HostRpcError &&
    (isUnservedMethodCode(error.code) ||
      error.code === "DOWNGRADE_UNSUPPORTED" ||
      error.code === "E_INVALID_ARGUMENT" ||
      lastingHostRefusal(error) !== null)
  );
}

/** What a task's mounted session sends its reads by id with. */
export interface ChatLookupTransport {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly queryClient: QueryClient;
  readonly servedByCloud: boolean;
  readonly viewerUserId: string;
}

/** Whether a read sent through `a` may go on and be taken through `b`. */
function sameSender(a: ChatLookupTransport, b: ChatLookupTransport): boolean {
  return (
    a.client === b.client &&
    a.queryClient === b.queryClient &&
    a.servedByCloud === b.servedByCloud &&
    a.viewerUserId === b.viewerUserId
  );
}

/**
 * Why an id is not read again. Each holds while the facts it names stand:
 *  - `row`: a row was answered and is on its way into the record table, until
 *    a later snapshot, which may drop it again;
 *  - `notChat`: the id's visible winner is not a chat, until a row or a stream
 *    change for the id;
 *  - `failed`: its read failed, until the list next answers or another
 *    session sends;
 *  - `refused`: the session's host refused it for good, until the sender, the
 *    host or its version changes.
 * All end when the viewer or the list's epoch changes.
 */
type Settlement =
  | {
      readonly kind: "row";
      readonly authority: string;
      readonly snapshotSequence: number;
    }
  | { readonly kind: "notChat"; readonly evidence: string }
  | {
      readonly kind: "failed";
      readonly authority: string;
      readonly answerSequence: number;
      readonly sender: string;
    }
  | {
      readonly kind: "refused";
      readonly authority: string;
      readonly sender: string;
    };

type ChatLookupAnswer = Extract<ListChatRecordsResponseV117, { kind: "rows" }>;

interface SentBatch {
  readonly ids: readonly string[];
  readonly sender: ChatLookupTransport;
  readonly authority: string;
  readonly absentIdsGeneration: number;
  /** The chat ingest counter when its latest attempt left: a row written after it is newer than the answer. */
  issuedAtSeq: number;
  /**
   * Its ids whose record facts moved while its latest attempt was out, even
   * if they moved back: its answer for them is not the newest.
   */
  readonly moved: Set<string>;
  /**
   * Its ids that came to be held while its latest attempt was out, even if
   * they left again: the task could see them, so neither its answer nor its
   * failure for them is the newest.
   */
  readonly joined: Set<string>;
  /**
   * Its ids asked for again while it was out: one whose answer a change
   * overtook is still needed, so it is read again.
   */
  readonly askedAgain: Set<string>;
  readonly refreshes: ReadonlyMap<string, ScopedRefreshDemand>;
}

interface ScopedRefreshDemand {
  readonly target: ScopedChatRefreshTarget;
  readonly refsStamp: string;
  failure: Extract<Settlement, { kind: "failed" | "refused" }> | null;
  declined: boolean;
}

interface InFlightRead {
  readonly sent: SentBatch;
  readonly queryKey: QueryKey;
}

interface ChatLookupReader {
  readonly store: StoreApi<OpenEpicState>;
  /** The sessions attached, the latest last: it sends. */
  readonly transports: ChatLookupTransport[];
  readonly queued: Set<string>;
  readonly settled: Map<string, Settlement>;
  /** Latest omission evidence per held row, including a refresh already sent. */
  readonly refreshes: Map<string, ScopedRefreshDemand>;
  /**
   * The viewer and epoch the state below was built under. A change of either
   * starts it afresh: what was asked, found or queued under one ends with it,
   * and callers ask again under the next.
   */
  walkAuthority: string;
  /**
   * The level each id was last asked for at, and the list answer it was
   * asked under. An id asked since the list last answered is still wanted;
   * one a caller stopped asking for, as a closed tile does, is not, and
   * neither is what lies above it.
   */
  readonly bases: Map<
    string,
    { readonly answer: number; readonly level: number }
  >;
  /**
   * For each id asked for or found above one, how many parent levels it lies
   * above each asked id it was found from, the fewest kept. Its level is that
   * plus the asked id's latest level, and the bound and the level it is
   * asked at come from the asked ids still wanted.
   */
  readonly levels: Map<string, Map<string, number>>;
  /**
   * Parents a walk found and has had no verdict for, so one whose read failed
   * is asked again while an id it lies above is wanted: nothing else asks for
   * a parent only a walk names.
   */
  readonly walkDemand: Set<string>;
  /**
   * Ids asked for as a link above another chat, as a prompt's missing
   * ancestor is: like a parent a walk found, one held and archived continues
   * no walk once no caller wants it.
   */
  readonly askedAbove: Set<string>;
  /** Each record-facts table's rows grouped by chat id, built once per table. */
  readonly refsIndexes: WeakMap<
    ChatRecordRefs["byKey"],
    ReadonlyMap<string, ReadonlyArray<readonly [string, ChatRecordRef]>>
  >;
  /** Each removals table's entries grouped the same way. */
  readonly removalsIndexes: WeakMap<
    ChatRecordRefs["removedAt"],
    ReadonlyMap<string, ReadonlyArray<readonly [string, ChatRecordRefRemoval]>>
  >;
  inFlight: InFlightRead | null;
  applyingScopedRefresh: boolean;
  pumpScheduled: boolean;
  /**
   * Told when a read finds an id names no chat, fails, or cannot be sent:
   * verdicts the store does not hold.
   */
  readonly verdictListeners: Set<() => void>;
}

const readersByStore = new WeakMap<StoreApi<OpenEpicState>, ChatLookupReader>();

function readerOf(store: StoreApi<OpenEpicState>): ChatLookupReader {
  const held = readersByStore.get(store);
  if (held !== undefined) return held;
  const reader: ChatLookupReader = {
    store,
    transports: [],
    queued: new Set(),
    settled: new Map(),
    refreshes: new Map(),
    walkAuthority: "",
    bases: new Map(),
    levels: new Map(),
    walkDemand: new Set(),
    askedAbove: new Set(),
    refsIndexes: new WeakMap(),
    removalsIndexes: new WeakMap(),
    inFlight: null,
    applyingScopedRefresh: false,
    pumpScheduled: false,
    verdictListeners: new Set(),
  };
  store.subscribe((state, previous) => {
    if (state.scopedChatSnapshotReplacing) syncWalkAuthority(reader, state);
    if (
      previous.scopedChatSnapshotReplacing &&
      !state.scopedChatSnapshotReplacing
    ) {
      schedulePump(reader);
    }
    noteMoved(reader, state, previous);
    noteJoined(reader, state, previous);
    if (
      state.chats.byId !== previous.chats.byId ||
      state.chatRecordRefs.byKey !== previous.chatRecordRefs.byKey ||
      state.confirmedChatDeletions !== previous.confirmedChatDeletions
    ) {
      for (const [id, refresh] of reader.refreshes) {
        if (!holdsRefreshTarget(state, refresh.target))
          reader.refreshes.delete(id);
      }
    }
  });
  readersByStore.set(store, reader);
  return reader;
}

/**
 * The session that sends the task's reads: the latest attached, while the
 * task's session has not ended. A store re-pointed away from or closed may be
 * kept a while for its unsent edits, and its tabs detach only later.
 */
function sendingTransport(
  reader: ChatLookupReader,
): ChatLookupTransport | null {
  if (reader.store.getState().writeSessionEnded) return null;
  return reader.transports.at(-1) ?? null;
}

/** The signed-in viewer, spelled as the task's store and its list read it. */
function currentViewerId(): string {
  return useAuthStore.getState().contextMetadata?.userId ?? "";
}

/**
 * The viewer and the list's epoch an answer is read under. A re-pointed
 * session is another store, so another reader.
 */
function authorityOf(state: OpenEpicState): string {
  return JSON.stringify([
    currentViewerGeneration(),
    currentViewerId(),
    state.absentIdsGeneration,
  ]);
}

/**
 * Whether `transport` may send for the viewer signed in now: it was attached
 * for that viewer, and its host client sends with that viewer's credentials.
 */
function sendsForViewer(
  transport: ChatLookupTransport,
  readiness: ReactiveHostReadiness,
): boolean {
  const viewer = currentViewerId();
  return (
    viewer.length > 0 &&
    transport.viewerUserId === viewer &&
    readiness.requestContextUserId === viewer
  );
}

const identities = new WeakMap<object, number>();
let nextIdentity = 0;

function identityOf(value: object): number {
  const held = identities.get(value);
  if (held !== undefined) return held;
  nextIdentity += 1;
  identities.set(value, nextIdentity);
  return nextIdentity;
}

/** Who sends the task's reads now, to which host, at which version. */
function senderKeyOf(reader: ChatLookupReader): string {
  const transport = sendingTransport(reader);
  if (transport === null) return "";
  const readiness = readHostReadiness(transport.client);
  const version = readHostMethodSchemaVersion(readiness.hostId, METHOD);
  return JSON.stringify([
    transport.client === null ? null : identityOf(transport.client),
    identityOf(transport.queryClient),
    transport.servedByCloud,
    transport.viewerUserId,
    readiness.hostId,
    version === null ? null : [version.major, version.minor],
  ]);
}

/** `table`'s entries by chat id, each group in record-key order. */
function groupedByChatId<T>(
  table: Readonly<Record<string, T>>,
): ReadonlyMap<string, ReadonlyArray<readonly [string, T]>> {
  const index = new Map<string, Array<readonly [string, T]>>();
  for (const [key, value] of Object.entries(table)) {
    const chatId = parseChatRecordKey(key)?.chatId;
    if (chatId === undefined) continue;
    const group = index.get(chatId);
    if (group === undefined) index.set(chatId, [[key, value]]);
    else group.push([key, value]);
  }
  // Record keys are unique, so no two entries compare equal.
  for (const group of index.values()) {
    group.sort(([a], [b]) => (a < b ? -1 : 1));
  }
  return index;
}

function refsIndexOf(
  reader: ChatLookupReader,
  byKey: ChatRecordRefs["byKey"],
): ReadonlyMap<string, ReadonlyArray<readonly [string, ChatRecordRef]>> {
  const held = reader.refsIndexes.get(byKey);
  if (held !== undefined) return held;
  const index = groupedByChatId(byKey);
  reader.refsIndexes.set(byKey, index);
  return index;
}

function removalsIndexOf(
  reader: ChatLookupReader,
  removedAt: ChatRecordRefs["removedAt"],
): ReadonlyMap<string, ReadonlyArray<readonly [string, ChatRecordRefRemoval]>> {
  const held = reader.removalsIndexes.get(removedAt);
  if (held !== undefined) return held;
  const index = groupedByChatId(removedAt);
  reader.removalsIndexes.set(removedAt, index);
  return index;
}

/**
 * The record facts about `id` beside the held rows: every owner's and host's
 * listed row of it as stated, the last stream removal of each, and, while a
 * snapshot states any of its rows, that snapshot. A snapshot that lists the id, a stream change
 * to it and a conversion each move it; a snapshot that lists nothing of it
 * does not, even while a stream write it kept names the id.
 */
function refsStampOf(
  reader: ChatLookupReader,
  state: OpenEpicState,
  id: string,
): string {
  const refs = state.chatRecordRefs;
  const entries = refsIndexOf(reader, refs.byKey).get(id) ?? [];
  return JSON.stringify([
    entries,
    removalsIndexOf(reader, refs.removedAt).get(id) ?? [],
    !state.chatRecordRefsAreScoped &&
    entries.some(([, ref]) => ref.deltaSeq === null)
      ? state.chatRecordSnapshotSequence
      : null,
  ]);
}

/** What a `notChat` verdict for `id` was given under: who asked, and the id's record facts. */
function notChatEvidence(
  reader: ChatLookupReader,
  state: OpenEpicState,
  id: string,
  sender: string,
): string {
  return JSON.stringify([
    authorityOf(state),
    sender,
    refsStampOf(reader, state, id),
  ]);
}

/** Which of the task's list answers was the last. */
function answerSequenceOf(state: OpenEpicState): number {
  return state.chatRecordListAnswerSequence.getState();
}

function settlementHolds(
  reader: ChatLookupReader,
  settlement: Settlement,
  state: OpenEpicState,
  id: string,
): boolean {
  switch (settlement.kind) {
    case "row":
      return (
        settlement.authority === authorityOf(state) &&
        settlement.snapshotSequence === state.chatRecordSnapshotSequence
      );
    case "notChat":
      return (
        settlement.evidence ===
        notChatEvidence(reader, state, id, senderKeyOf(reader))
      );
    case "failed":
      return (
        settlement.authority === authorityOf(state) &&
        settlement.answerSequence === answerSequenceOf(state) &&
        settlement.sender === senderKeyOf(reader)
      );
    case "refused":
      return (
        settlement.authority === authorityOf(state) &&
        settlement.sender === senderKeyOf(reader)
      );
  }
}

/**
 * Whether a read could add evidence. An omission can refresh a held row,
 * and every demand for its id shares that refresh and its refusal.
 */
function needsLookup(
  reader: ChatLookupReader,
  state: OpenEpicState,
  id: string,
): boolean {
  if (
    id.length === 0 ||
    reader.queued.has(id) ||
    reader.inFlight?.sent.ids.includes(id) === true
  )
    return false;
  const settlement = reader.settled.get(id);
  if (
    settlement?.kind === "refused" &&
    settlementHolds(reader, settlement, state, id)
  )
    return false;
  const refresh = currentRefresh(reader, state, id);
  if (refresh !== undefined) {
    return (
      !refresh.declined &&
      (refresh.failure === null ||
        !settlementHolds(reader, refresh.failure, state, id))
    );
  }
  // An ordinary absence can leave a listed ref behind. Only its exact
  // omission refresh can reconcile that ref, even with the absence held.
  if (
    state.absentIds.has(id) ||
    Object.hasOwn(state.chatRetractions, id) ||
    Object.hasOwn(state.chats.byId, id)
  )
    return false;
  if (settlement === undefined) return true;
  if (settlementHolds(reader, settlement, state, id)) return false;
  reader.settled.delete(id);
  return true;
}

/**
 * Reads by id each of `ids` the task does not hold and knows nothing final
 * about, so a reader that needs an archived chat gets its row, and then the
 * parents that row names, up to {@link CHAT_LOOKUP_PARENT_DEPTH} levels.
 * Under `whole` coverage the list holds every chat of the task, and nothing
 * is read.
 *
 * Ids are read in batches of at most {@link LIST_CHAT_RECORDS_MAX_IDS}, one
 * request at a time per task, from the task's session host, and only while a
 * session of the task is mounted and its host serves reads by id. An id asked
 * for again while its read is queued or out joins it.
 */
export function ensureChatsHeld(
  store: StoreApi<OpenEpicState>,
  ids: readonly string[],
): void {
  const reader = readerOf(store);
  const state = store.getState();
  syncWalkAuthority(reader, state);
  for (const id of ids) askFor(reader, state, id, 0);
  enqueue(reader, [...ids.map((id) => [id, 0] as const), ...walkAsks(reader)]);
}

function holdsRefreshTarget(
  state: OpenEpicState,
  target: ScopedChatRefreshTarget,
): boolean {
  const { chatId, ownerUserId, originHostId } = target;
  const retracted = chatRetractionReason(state, {
    chatId,
    hostId: originHostId,
    ownerUserId,
  });
  if (retracted !== null || deletedHere(state, target)) return false;
  if (Object.hasOwn(state.chats.byId, chatId)) {
    const chat = state.chats.byId[chatId];
    return (
      chat.userId === ownerUserId &&
      chat.hostId === originHostId &&
      chat.archivedAt === null
    );
  }
  return Object.hasOwn(
    state.chatRecordRefs.byKey,
    chatRecordKey(ownerUserId, originHostId, chatId),
  );
}

/** An omitted scoped row needs one refresh for its current evidence even when held. */
export function refreshOmittedChats(
  store: StoreApi<OpenEpicState>,
  targets: readonly ScopedChatRefreshTarget[],
  absentIdsGeneration: number,
): void {
  const state = store.getState();
  if (
    state.chatListCoverage === "whole" ||
    state.writeSessionEnded ||
    state.absentIdsGeneration !== absentIdsGeneration ||
    targets.length === 0
  ) {
    return;
  }
  const reader = readerOf(store);
  syncWalkAuthority(reader, state);
  for (const target of targets) {
    const { chatId } = target;
    if (!holdsRefreshTarget(state, target)) continue;
    const refsStamp = refsStampOf(reader, state, chatId);
    const prior = reader.refreshes.get(chatId);
    if (prior?.target.token === target.token && prior.refsStamp === refsStamp) {
      if (
        prior.failure !== null &&
        !settlementHolds(reader, prior.failure, state, chatId)
      ) {
        reader.queued.add(chatId);
      }
      continue;
    }
    reader.refreshes.set(chatId, {
      target,
      refsStamp,
      failure: null,
      declined: false,
    });
    reader.queued.add(chatId);
  }
  if (reader.queued.size > 0) schedulePump(reader);
}

function currentRefresh(
  reader: ChatLookupReader,
  state: OpenEpicState,
  id: string,
): ScopedRefreshDemand | undefined {
  const refresh = reader.refreshes.get(id);
  return refresh !== undefined &&
    holdsRefreshTarget(state, refresh.target) &&
    refresh.refsStamp === refsStampOf(reader, state, id)
    ? refresh
    : undefined;
}

/**
 * Reads by id the parent each held chat names that the task does not hold,
 * as {@link ensureChatsHeld} does. A chat a read by id brought in continues
 * that read's walk: its parent is one level further from the id first asked
 * for, and past {@link CHAT_LOOKUP_PARENT_DEPTH} it is not read.
 */
export function ensureChatParentsHeld(
  store: StoreApi<OpenEpicState>,
  parents: ReadonlyArray<{
    readonly chatId: string;
    readonly parentId: string;
  }>,
): void {
  const reader = readerOf(store);
  const state = store.getState();
  syncWalkAuthority(reader, state);
  const asks: Array<readonly [string, number]> = [];
  for (const { chatId, parentId } of parents) {
    const below = wantedLevel(reader, state, chatId);
    // A chat a walk brought in whose walk no caller wants now continues
    // none: its walk ended with what asked for it.
    if (below === null && foundByWalk(reader, state, chatId)) continue;
    const level = below === null ? 0 : below + 1;
    if (level > CHAT_LOOKUP_PARENT_DEPTH) continue;
    askFor(reader, state, parentId, level);
    asks.push([parentId, level]);
  }
  enqueue(reader, [...asks, ...walkAsks(reader)]);
}

/**
 * Reads by id each chat a held chain is missing, `level` parent levels above
 * the chat a caller asks for now. The level counts from that chat, as a walk
 * from it does, so a link found later in the same chain continues its count
 * rather than starting one, and past {@link CHAT_LOOKUP_PARENT_DEPTH} nothing
 * is read. Each is one a walk found: once no caller asks for it, nothing
 * above it is read from it afresh.
 */
export function ensureChatAncestorsHeld(
  store: StoreApi<OpenEpicState>,
  ancestors: ReadonlyArray<{
    readonly chatId: string;
    readonly level: number;
  }>,
): void {
  const reader = readerOf(store);
  const state = store.getState();
  syncWalkAuthority(reader, state);
  const asks: Array<readonly [string, number]> = [];
  for (const { chatId, level } of ancestors) {
    if (level > CHAT_LOOKUP_PARENT_DEPTH) continue;
    askFor(reader, state, chatId, level);
    reader.askedAbove.add(chatId);
    asks.push([chatId, level]);
  }
  enqueue(reader, [...asks, ...walkAsks(reader)]);
}

/**
 * What the task knows of a chat id a reader may not hold: `held`, a row of it
 * is held or listed; `gone`, with no chat of the id to show (under `whole`
 * the answered list does not hold it, otherwise an `absent` answer or a
 * retraction); `notChat`, a read found the id names no chat, such as a
 * terminal agent, which is neither absence nor removal; `failed`, its read
 * failed or the host cannot read by id, until the list next answers or the
 * host changes; or `unknown` until the list or a read says.
 */
export type ChatLookupVerdict =
  | "held"
  | "gone"
  | "notChat"
  | "failed"
  | "unknown";

export function chatLookupVerdict(
  store: StoreApi<OpenEpicState>,
  chatId: string,
): ChatLookupVerdict {
  const state = store.getState();
  if (Object.hasOwn(state.chats.byId, chatId)) return "held";
  if (state.chatListCoverage === "whole") {
    return state.chatRecordListAuthoritative ? "gone" : "unknown";
  }
  // A listed row is held, and so is another person's row a read answered,
  // which the projection never takes in; the viewer's own row a read
  // answered is held once the projection has it.
  const reader = readerOf(store);
  const refs =
    refsIndexOf(reader, state.chatRecordRefs.byKey).get(chatId) ?? [];
  if (refs.some(([, ref]) => ref.readById !== "projected")) return "held";
  if (
    state.absentIds.has(chatId) ||
    Object.hasOwn(state.chatRetractions, chatId)
  ) {
    return "gone";
  }
  const settlement = reader.settled.get(chatId);
  if (
    settlement === undefined ||
    !settlementHolds(reader, settlement, state, chatId)
  ) {
    return "unknown";
  }
  switch (settlement.kind) {
    case "notChat":
      return "notChat";
    case "failed":
    case "refused":
      return "failed";
    case "row":
      return "unknown";
  }
}

/**
 * {@link chatLookupVerdict} of a chat a request names on `boundHostId`, when
 * it names one. A retraction names a bare id from one host's stream, so while
 * the task lists only unarchived chats it settles nothing for a named host:
 * only an `absent` answer makes such a chat `gone`, and it is `unknown` until
 * a read says.
 */
export function chatLookupVerdictOnHost(
  store: StoreApi<OpenEpicState>,
  chatId: string,
  boundHostId: string | null,
): ChatLookupVerdict {
  const verdict = chatLookupVerdict(store, chatId);
  const state = store.getState();
  if (
    boundHostId === null ||
    verdict !== "gone" ||
    state.chatListCoverage === "whole"
  ) {
    return verdict;
  }
  return state.absentIds.has(chatId) ? "gone" : "unknown";
}

/**
 * The most a click or a request waits for a read by id it needs, counted from
 * when it asks. Past it, it acts as on a read that failed: it opens nothing.
 */
export const CHAT_READ_WAIT_MS = 5_000;

/**
 * Reads `chatId` by id in `store`'s task, asking again as the store moves,
 * and resolves with {@link chatLookupVerdict} once it is no longer `unknown`,
 * every chat is listed, or `decidable` holds (the caller no longer needs the
 * read); `null` when `signal` aborts first. A failed read ends the wait: it
 * is not asked again here. No time limit of its own; `signal` bounds it.
 */
export function whenChatLookupSettles(
  store: StoreApi<OpenEpicState>,
  chatId: string,
  decidable: () => boolean,
  signal: AbortSignal,
): Promise<ChatLookupVerdict | null> {
  return new Promise((resolve) => {
    const unsubscribes: Array<() => void> = [];
    let ended = false;
    const check = (): void => {
      if (ended) return;
      let answer: ChatLookupVerdict | null = null;
      if (!signal.aborted) {
        const done =
          store.getState().chatListCoverage === "whole" || decidable();
        if (!done) ensureChatsHeld(store, [chatId]);
        answer = chatLookupVerdict(store, chatId);
        if (!done && answer === "unknown") return;
      }
      ended = true;
      for (const unsubscribe of unsubscribes) unsubscribe();
      signal.removeEventListener("abort", check);
      resolve(answer);
    };
    unsubscribes.push(
      subscribeChatLookupVerdicts(store, check),
      subscribeViewerGeneration(check),
    );
    signal.addEventListener("abort", check);
    check();
  });
}

/** Calls `listener` whenever {@link chatLookupVerdict} may answer anew. */
export function subscribeChatLookupVerdicts(
  store: StoreApi<OpenEpicState>,
  listener: () => void,
): () => void {
  const reader = readerOf(store);
  reader.verdictListeners.add(listener);
  const unsubscribe = store.subscribe(listener);
  // An answer that moves no row renews what a failed read may ask again.
  const unsubscribeAnswers = store
    .getState()
    .chatRecordListAnswerSequence.subscribe(listener);
  return () => {
    reader.verdictListeners.delete(listener);
    unsubscribe();
    unsubscribeAnswers();
  };
}

/**
 * Starts the reader's asks afresh once the viewer or the list's epoch has
 * changed: the ids queued, asked for and found under the last are dropped,
 * and a read still out under it is cancelled rather than waited on, so an
 * id asked for again now leaves at once.
 */
function syncWalkAuthority(
  reader: ChatLookupReader,
  state: OpenEpicState,
): void {
  const authority = authorityOf(state);
  if (reader.walkAuthority === authority) return;
  reader.walkAuthority = authority;
  const out = reader.inFlight;
  if (out !== null) {
    reader.inFlight = null;
    void out.sent.sender.queryClient.cancelQueries({
      queryKey: out.queryKey,
    });
  }
  reader.queued.clear();
  reader.settled.clear();
  reader.refreshes.clear();
  reader.bases.clear();
  reader.levels.clear();
  reader.walkDemand.clear();
  reader.askedAbove.clear();
}

/**
 * Records that a caller wants `id` at `level` parent levels above where its
 * walk began. A level asked under an earlier list answer does not stand.
 */
function askFor(
  reader: ChatLookupReader,
  state: OpenEpicState,
  id: string,
  level: number,
): void {
  const answer = answerSequenceOf(state);
  const held = reader.bases.get(id);
  if (held === undefined || held.answer !== answer || level < held.level) {
    reader.bases.set(id, { answer, level });
  }
  recordDistance(reader, id, id, 0);
}

/**
 * Records `id` as `distance` parent levels above `asked`, keeping the
 * fewest. `false` when that is past the bound from `asked`'s latest level.
 */
function recordDistance(
  reader: ChatLookupReader,
  id: string,
  asked: string,
  distance: number,
): boolean {
  const base = reader.bases.get(asked)?.level ?? 0;
  if (base + distance > CHAT_LOOKUP_PARENT_DEPTH) return false;
  let byAsked = reader.levels.get(id);
  if (byAsked === undefined) {
    byAsked = new Map();
    reader.levels.set(id, byAsked);
  }
  const held = byAsked.get(asked);
  if (held === undefined || distance < held) byAsked.set(asked, distance);
  return true;
}

/**
 * The fewest levels, within the bound, `id` lies at above an id asked for
 * since the list last answered; `null` when it lies above none still wanted.
 */
function wantedLevel(
  reader: ChatLookupReader,
  state: OpenEpicState,
  id: string,
): number | null {
  const answer = answerSequenceOf(state);
  let fewest: number | null = null;
  for (const [asked, distance] of reader.levels.get(id) ?? []) {
    const base = reader.bases.get(asked);
    if (base?.answer !== answer) continue;
    const level = base.level + distance;
    if (level > CHAT_LOOKUP_PARENT_DEPTH) continue;
    if (fewest === null || level < fewest) fewest = level;
  }
  return fewest;
}

/**
 * Whether `id` is held only because a walk read it: found above another id,
 * or asked for as a link above one, and archived, so the task's list does
 * not hold it. A stream write that names an archived chat does not make the
 * list hold it.
 */
function foundByWalk(
  reader: ChatLookupReader,
  state: OpenEpicState,
  id: string,
): boolean {
  const { byId } = state.chats;
  if (Object.hasOwn(byId, id) && byId[id].archivedAt === null) return false;
  if (reader.askedAbove.has(id)) return true;
  for (const asked of reader.levels.get(id)?.keys() ?? []) {
    if (asked !== id) return true;
  }
  return false;
}

/**
 * Ends the verdict about each id that came to be held between `previous` and
 * `state`, asked for or not: one dropped again later, as a snapshot drops an
 * archived row, is read again even with its record facts back where they
 * were when the verdict was given. An id of the read still out is marked
 * joined, so neither its answer nor its failure, which a row overtook, is
 * kept even once the row has left again. No verdict is written for a held
 * id, so only the ids joining the held ones are looked at, and only when
 * their list moved.
 */
function noteJoined(
  reader: ChatLookupReader,
  state: OpenEpicState,
  previous: OpenEpicState,
): void {
  const { allIds } = state.chats;
  if (allIds === previous.chats.allIds) return;
  const out = reader.inFlight?.sent;
  if (reader.settled.size === 0 && out === undefined) return;
  for (const id of allIds) {
    if (Object.hasOwn(previous.chats.byId, id)) continue;
    reader.settled.delete(id);
    if (out?.ids.includes(id) === true) out.joined.add(id);
  }
}

/**
 * Marks each id of the read still out whose record facts `state` moved from
 * `previous`, so a fact that appeared and left again while it was out still
 * counts.
 */
function noteMoved(
  reader: ChatLookupReader,
  state: OpenEpicState,
  previous: OpenEpicState,
): void {
  const out = reader.inFlight?.sent;
  if (
    out === undefined ||
    (state.chatRecordRefs === previous.chatRecordRefs &&
      state.chatRecordSnapshotSequence === previous.chatRecordSnapshotSequence)
  ) {
    return;
  }
  for (const id of out.ids) {
    const before = refsStampOf(reader, previous, id);
    const after = refsStampOf(reader, state, id);
    if (before !== after) out.moved.add(id);
  }
}

/**
 * The parents walks still owe above an id still wanted, each at its level
 * from those ids, dropping each one held, answered `absent` or retracted.
 */
function walkAsks(reader: ChatLookupReader): Array<readonly [string, number]> {
  const state = reader.store.getState();
  const asks: Array<readonly [string, number]> = [];
  for (const id of reader.walkDemand) {
    if (
      Object.hasOwn(state.chats.byId, id) ||
      state.absentIds.has(id) ||
      Object.hasOwn(state.chatRetractions, id)
    ) {
      reader.walkDemand.delete(id);
      continue;
    }
    const level = wantedLevel(reader, state, id);
    if (level !== null) asks.push([id, level]);
  }
  return asks;
}

function enqueue(
  reader: ChatLookupReader,
  asks: ReadonlyArray<readonly [string, number]>,
): void {
  const state = reader.store.getState();
  if (state.chatListCoverage === "whole") return;
  const out = reader.inFlight?.sent ?? null;
  let added = false;
  for (const [id, level] of asks) {
    if (level > CHAT_LOOKUP_PARENT_DEPTH) continue;
    if (out?.ids.includes(id) === true) out.askedAgain.add(id);
    if (!needsLookup(reader, state, id)) continue;
    reader.queued.add(id);
    added = true;
  }
  if (added) schedulePump(reader);
}

function schedulePump(reader: ChatLookupReader): void {
  if (reader.pumpScheduled) return;
  reader.pumpScheduled = true;
  // Ids asked for in one turn of the event loop leave in one request.
  queueMicrotask(() => {
    reader.pumpScheduled = false;
    pump(reader);
  });
}

function servesLookups(readiness: ReactiveHostReadiness): boolean | null {
  const version = readHostMethodSchemaVersion(readiness.hostId, METHOD);
  if (version === null) return null;
  return version.major > 1 || version.minor >= CHAT_RECORD_SELECT_LIST_MINOR;
}

function pump(reader: ChatLookupReader): void {
  syncWalkAuthority(reader, reader.store.getState());
  if (
    reader.inFlight !== null ||
    reader.applyingScopedRefresh ||
    reader.queued.size === 0
  )
    return;
  const transport = sendingTransport(reader);
  if (transport === null) return;
  const state = reader.store.getState();
  if (state.scopedChatSnapshotReplacing) return;
  if (state.chatListCoverage === "whole") {
    reader.queued.clear();
    return;
  }
  const readiness = readHostReadiness(transport.client);
  if (transport.client === null || !readiness.canExecute) return;
  // A session attached for the viewer before a switch waits for its tab to
  // attach the new one.
  if (!sendsForViewer(transport, readiness)) return;
  const served = servesLookups(readiness);
  // Not negotiated yet: the mount asks again once it is.
  if (served === null) return;
  // A host that cannot read by id refuses each id for good, as a lasting
  // failure would, so nothing waits on a read that never leaves.
  if (!served) {
    const refused: Settlement = {
      kind: "refused",
      authority: authorityOf(state),
      sender: senderKeyOf(reader),
    };
    const waiting = [...reader.queued];
    reader.queued.clear();
    for (const id of waiting) {
      if (!needsLookup(reader, state, id)) continue;
      const refresh = currentRefresh(reader, state, id);
      if (refresh === undefined) reader.settled.set(id, refused);
      else refresh.failure = refused;
    }
    tellVerdicts(reader);
    return;
  }
  const ids = takeReadBatch(reader, state);
  if (ids.length === 0) return;
  send(reader, transport, readiness, ids.sort());
}

/** Takes the next batch of ids that still need a read or an omission refresh. */
function takeReadBatch(
  reader: ChatLookupReader,
  state: OpenEpicState,
): string[] {
  const waiting = [...reader.queued];
  reader.queued.clear();
  const ids: string[] = [];
  for (const id of waiting) {
    if (!needsLookup(reader, state, id)) continue;
    if (ids.length < LIST_CHAT_RECORDS_MAX_IDS) ids.push(id);
    else reader.queued.add(id);
  }
  return ids;
}

function send(
  reader: ChatLookupReader,
  transport: ChatLookupTransport,
  readiness: ReactiveHostReadiness,
  ids: readonly string[],
): void {
  const state = reader.store.getState();
  const refreshes = new Map<string, ScopedRefreshDemand>();
  for (const id of ids) {
    const refresh = currentRefresh(reader, state, id);
    if (refresh !== undefined) {
      refresh.failure = null;
      refreshes.set(id, refresh);
    }
  }
  const sent: SentBatch = {
    ids,
    sender: transport,
    authority: authorityOf(state),
    absentIdsGeneration: state.absentIdsGeneration,
    issuedAtSeq: state.peekChatIngestSeq(),
    moved: new Set(),
    joined: new Set(),
    askedAgain: new Set(),
    refreshes,
  };
  const options = hostQueryOptions<
    HostRpcRegistry,
    typeof METHOD,
    ResponseOfMethod<HostRpcRegistry, typeof METHOD>
  >(
    {
      client: transport.client,
      requests: [],
      cacheKeyIdentity: JSON.stringify([
        transport.viewerUserId,
        state.ingestFenceIdentity,
      ]),
      options: {
        // Each retry leaves only while this read is still the task's and its
        // sender still sends; a lasting failure is not asked again.
        retry: (failureCount: number, error: HostRpcError) =>
          failureCount < LOOKUP_ATTEMPTS - 1 &&
          isOut(reader, sent) &&
          stillSending(reader, sent) &&
          !lastingLookupFailure(error),
        retryDelay: (attempt: number) =>
          jitteredBackoffFor(
            attempt,
            RETRY_INITIAL_MS,
            RETRY_MAX_MS,
            Math.random,
          ),
        staleTime: 0,
        gcTime: 0,
        refetchOnWindowFocus: false,
      },
      // Every attempt, the first and each retry, checks the same before it
      // leaves.
      preflight: () => {
        if (!isOut(reader, sent) || !stillSending(reader, sent)) {
          throw new Error("The read by id was replaced before it left.");
        }
        // Its answer is as new as this attempt, a retry's included.
        sent.issuedAtSeq = reader.store.getState().peekChatIngestSeq();
        for (const id of sent.moved) {
          if (!sent.refreshes.has(id)) sent.moved.delete(id);
        }
        for (const id of sent.joined) {
          if (!sent.refreshes.has(id)) sent.joined.delete(id);
        }
      },
      requiredHostMethodVersion: () => LOOKUP_FLOOR,
      mapResponse: ({ response }) => response,
    },
    {
      method: METHOD,
      params: {
        epicId: state.epicId,
        hasDocReplica: false,
        knownRevision: null,
        select: { kind: "ids", ids: [...ids] },
      },
    },
    { readiness, servedByCloud: transport.servedByCloud },
    transport.queryClient,
  );
  reader.inFlight = { sent, queryKey: options.queryKey };
  transport.queryClient.fetchQuery(options).then(
    (response) => {
      settle(reader, sent, response);
    },
    (error: unknown) => {
      if (!taken(reader, sent)) return;
      markUnanswered(reader, sent, lastingLookupFailure(error));
    },
  );
}

function isOut(reader: ChatLookupReader, sent: SentBatch): boolean {
  return reader.inFlight?.sent === sent;
}

/**
 * Whether `sent` may still be sent and taken: under the viewer and epoch it
 * left under, while the session sending now is the one it left through or
 * one equivalent to it, as another tab of the task attaches.
 */
function stillSending(reader: ChatLookupReader, sent: SentBatch): boolean {
  const transport = sendingTransport(reader);
  const state = reader.store.getState();
  return (
    transport !== null &&
    sameSender(transport, sent.sender) &&
    sendsForViewer(transport, readHostReadiness(transport.client)) &&
    !state.scopedChatSnapshotReplacing &&
    acceptsLookupAuthority(state, sent)
  );
}

function acceptsLookupAuthority(
  state: OpenEpicState,
  sent: SentBatch,
): boolean {
  return (
    !state.writeSessionEnded &&
    state.chatListCoverage === "unarchived" &&
    sent.authority === authorityOf(state)
  );
}

/**
 * Takes the settled `sent` off the reader. `false` when its answer is not
 * the task's to apply; a read that was still out then gives its ids back to
 * the queue, so none a caller asked for while it was out is lost.
 */
function taken(reader: ChatLookupReader, sent: SentBatch): boolean {
  if (!isOut(reader, sent)) return false;
  reader.inFlight = null;
  const current = stillSending(reader, sent);
  if (!current) requeueSent(reader, sent);
  schedulePump(reader);
  return current;
}

function requeueSent(reader: ChatLookupReader, sent: SentBatch): void {
  requeue(reader, sent.ids);
  const state = reader.store.getState();
  if (
    sent.authority !== authorityOf(state) ||
    state.chatListCoverage === "whole"
  )
    return;
  for (const [id, refresh] of sent.refreshes) {
    if (currentRefresh(reader, state, id) === refresh) reader.queued.add(id);
  }
}

/**
 * Queues again those of `ids` a caller still wants and the task still needs:
 * a walk the list's last answer ended is not renewed. Ids of a read under an
 * earlier viewer or epoch are dropped by the next pump.
 */
function requeue(reader: ChatLookupReader, ids: readonly string[]): void {
  const state = reader.store.getState();
  if (state.chatListCoverage === "whole") return;
  for (const id of ids) {
    if (
      wantedLevel(reader, state, id) !== null &&
      needsLookup(reader, state, id)
    ) {
      reader.queued.add(id);
    }
  }
}

function settle(
  reader: ChatLookupReader,
  sent: SentBatch,
  response: unknown,
): void {
  // An answer under another viewer, epoch, session or sender is dropped
  // whole, and its ids are asked again.
  if (!taken(reader, sent)) return;
  const answer = rowsAnswerForIds(sent.ids, response);
  if (answer === null) {
    markUnanswered(reader, sent, false);
    return;
  }
  const state = reader.store.getState();
  // A stream write or a snapshot that named an id while the read was out, or
  // a row of it held meanwhile, is newer than the read's answer for it, and
  // a row of an identity this app has deleted is one the record table leaves
  // out: neither a row nor a verdict is kept for such an id. It is read again
  // if it was asked for again while out, and is still unknown and wanted.
  const unknown = new Set([
    ...sent.moved,
    ...sent.joined,
    ...sent.refreshes.keys(),
  ]);
  for (const row of answer.chats) {
    if (deletedHere(state, row)) unknown.add(row.chatId);
  }
  // Held since it left: no verdict of this read about it is kept, so none
  // outlives the row.
  for (const id of sent.ids) {
    if (Object.hasOwn(state.chats.byId, id)) unknown.add(id);
  }
  const rows = answer.chats.filter((row) => !unknown.has(row.chatId));
  // Settled before they land, so the verdict ends as each comes to be held.
  for (const row of rows) {
    reader.settled.set(row.chatId, {
      kind: "row",
      authority: sent.authority,
      snapshotSequence: state.chatRecordSnapshotSequence,
    });
    reader.walkDemand.delete(row.chatId);
  }
  state.applyLookedUpChatRows(rows, sent.sender.viewerUserId, sent.issuedAtSeq);
  const absent = answer.absent.filter((id) => !unknown.has(id));
  state.recordAbsentChatIds(absent, sent.absentIdsGeneration);
  const notChat = (answer.notChat ?? []).filter((id) => !unknown.has(id));
  // A newer answer that an id names no chat withdraws the rows earlier
  // reads wrote for it, before its evidence is taken.
  state.withdrawReadChatRecordRefs([...absent, ...notChat]);
  const answered = reader.store.getState();
  for (const id of notChat) {
    reader.settled.set(id, {
      kind: "notChat",
      evidence: notChatEvidence(reader, answered, id, senderKeyOf(reader)),
    });
    reader.walkDemand.delete(id);
  }
  if (notChat.length > 0) tellVerdicts(reader);
  walkParents(reader, rows);
  requeue(
    reader,
    [...unknown].filter((id) => sent.askedAgain.has(id)),
  );
  if (sent.refreshes.size > 0) {
    reader.applyingScopedRefresh = true;
    void settleScopedOutcomes(reader, sent, answer)
      .catch((error: unknown) => {
        captureReportIssueError({
          error,
          componentStack: null,
          errorCode: null,
          sourceAction: "scoped-chat-refresh",
        });
      })
      .finally(() => {
        reader.applyingScopedRefresh = false;
        schedulePump(reader);
      });
  }
}

async function settleScopedOutcomes(
  reader: ChatLookupReader,
  sent: SentBatch,
  answer: ChatLookupAnswer,
): Promise<void> {
  const state = reader.store.getState();
  const outcomes: ScopedChatRefreshOutcome[] = [];
  const eligible = (id: string): ScopedRefreshDemand | undefined => {
    if (sent.moved.has(id) || sent.joined.has(id)) return undefined;
    const refresh = sent.refreshes.get(id);
    return refresh !== undefined &&
      currentRefresh(reader, state, id) === refresh
      ? refresh
      : undefined;
  };
  for (const row of answer.chats) {
    const refresh = eligible(row.chatId);
    if (refresh !== undefined) {
      outcomes.push({ kind: "row", target: refresh.target, row });
    }
  }
  for (const id of answer.absent) {
    const refresh = eligible(id);
    if (refresh !== undefined)
      outcomes.push({ kind: "absent", target: refresh.target });
  }
  for (const id of answer.notChat ?? []) {
    const refresh = eligible(id);
    if (refresh !== undefined)
      outcomes.push({ kind: "notChat", target: refresh.target });
  }
  if (outcomes.length === 0 || !stillSending(reader, sent)) return;
  const sender = senderKeyOf(reader);
  await state.settleScopedChatRefresh(
    {
      outcomes,
      issuedAtSeq: sent.issuedAtSeq,
      answeredForViewer: sent.sender.viewerUserId,
    },
    (settled) => acceptScopedVerdicts(reader, sent, settled, sender),
  );
  const current = reader.store.getState();
  if (!acceptsLookupAuthority(current, sent)) return;
  for (const {
    target: { chatId },
  } of outcomes) {
    // Accepted outcomes removed their demand. A worker decline, such as a
    // different host winning the read, stands until this row's evidence moves.
    const refresh = currentRefresh(reader, current, chatId);
    if (refresh !== undefined && refresh === sent.refreshes.get(chatId)) {
      refresh.declined = true;
    }
  }
}

function acceptScopedVerdicts(
  reader: ChatLookupReader,
  sent: SentBatch,
  settled: readonly ScopedChatRefreshOutcome[],
  sender: string,
): void {
  const answered = reader.store.getState();
  // The sender was checked before the worker applied the outcome. A surface
  // can unmount while its publication arrives without ending this authority.
  if (!acceptsLookupAuthority(answered, sent)) return;
  const absent: string[] = [];
  for (const outcome of settled) {
    const { chatId } = outcome.target;
    if (reader.refreshes.get(chatId) === sent.refreshes.get(chatId)) {
      reader.refreshes.delete(chatId);
    }
    if (outcome.kind === "row") {
      // A projected row already prevents a duplicate. Its own delete can
      // expose another host's winner within the same list period.
      if (Object.hasOwn(answered.chats.byId, chatId)) {
        reader.settled.delete(chatId);
      } else {
        reader.settled.set(chatId, {
          kind: "row",
          authority: sent.authority,
          snapshotSequence: answered.chatRecordSnapshotSequence,
        });
      }
      continue;
    }
    if (
      Object.hasOwn(answered.chats.byId, chatId) ||
      refsIndexOf(reader, answered.chatRecordRefs.byKey).has(chatId)
    ) {
      continue;
    }
    if (outcome.kind === "absent") absent.push(chatId);
    if (outcome.kind === "notChat") {
      reader.settled.set(chatId, {
        kind: "notChat",
        evidence: notChatEvidence(reader, answered, chatId, sender),
      });
    }
  }
  answered.recordAbsentChatIds(absent, sent.absentIdsGeneration);
  tellVerdicts(reader);
}

/** Whether `row`'s identity is one this app's own delete removed. */
function deletedHere(
  state: OpenEpicState,
  row: Pick<ChatRecordSummaryV116, "chatId" | "ownerUserId" | "originHostId">,
): boolean {
  return state.confirmedChatDeletions.some(
    (deletion) =>
      deletion.chatId === row.chatId &&
      deletion.ownerUserId === row.ownerUserId &&
      deletion.originHostId === row.originHostId,
  );
}

/**
 * Asks for the parents `rows` name that the task does not hold, until a held
 * row, a root, an id already answered (a cycle), one the viewer may not see,
 * or the level bound from every asked id a row lies above. Each is owed
 * until it gets a verdict, and is read now when an id it lies above is still
 * wanted.
 */
function walkParents(
  reader: ChatLookupReader,
  rows: readonly ChatRecordSummaryV116[],
): void {
  const state = reader.store.getState();
  syncWalkAuthority(reader, state);
  const parents: Array<readonly [string, number]> = [];
  for (const row of rows) {
    const below = reader.levels.get(row.chatId);
    if (below === undefined) continue;
    for (const parent of [row.threadOf ?? null, row.parentChatId]) {
      if (
        parent === null ||
        Object.hasOwn(state.artifacts.byId, parent) ||
        Object.hasOwn(state.deletedArtifacts.byId, parent)
      ) {
        continue;
      }
      let found = false;
      for (const [asked, distance] of below) {
        if (recordDistance(reader, parent, asked, distance + 1)) found = true;
      }
      if (!found) continue;
      reader.walkDemand.add(parent);
      const level = wantedLevel(reader, state, parent);
      if (level !== null) parents.push([parent, level]);
    }
  }
  enqueue(reader, parents);
}

/**
 * A read with no verdict for its ids: no row and no fact. A passing failure,
 * or an answer that is not exactly one verdict per id asked, is asked again
 * once the list next answers; a lasting one once the sender, the host or its
 * version changes. Never split, and never answered by a read of the whole
 * list.
 */
function markUnanswered(
  reader: ChatLookupReader,
  sent: SentBatch,
  lasting: boolean,
): void {
  const state = reader.store.getState();
  const settlement: ScopedRefreshDemand["failure"] = lasting
    ? {
        kind: "refused",
        authority: sent.authority,
        sender: senderKeyOf(reader),
      }
    : {
        kind: "failed",
        authority: sent.authority,
        answerSequence: answerSequenceOf(state),
        sender: senderKeyOf(reader),
      };
  // Held since it left, even if it left again: the task could see it, so no
  // failure is kept for it, and it is read again if it was asked for again
  // while out. A change to its record facts alone is no such sign, so the
  // attempts a failed batch has are not renewed by one.
  const unknown: string[] = [];
  let retryNeedsSnapshot = false;
  for (const id of sent.ids) {
    const refresh = sent.refreshes.get(id);
    if (
      refresh !== undefined &&
      currentRefresh(reader, state, id) === refresh
    ) {
      refresh.failure = settlement;
      retryNeedsSnapshot ||= !lasting;
      continue;
    }
    // Losing the exact refresh target does not change the bare ID that failed.
    if (hasLiveEvidenceForFailure(state, sent, id)) {
      unknown.push(id);
    } else {
      reader.settled.set(id, settlement);
    }
  }
  requeue(
    reader,
    unknown.filter((id) => sent.askedAgain.has(id)),
  );
  // An unchanged reply carries no omissions to renew this failed refresh.
  if (retryNeedsSnapshot && state.scopedChatListStamp !== null) {
    reader.store.setState({ scopedChatListStamp: null });
  }
  tellVerdicts(reader);
}

function hasLiveEvidenceForFailure(
  state: OpenEpicState,
  sent: SentBatch,
  id: string,
): boolean {
  if (!Object.hasOwn(state.chats.byId, id)) return sent.joined.has(id);
  const projected = state.chats.byId[id];
  const target = sent.refreshes.get(id)?.target;
  // Confirmation can reach the reader before the worker drops the old row.
  return !(
    target !== undefined &&
    projected.userId === target.ownerUserId &&
    projected.hostId === target.originHostId &&
    deletedHere(state, target)
  );
}

function tellVerdicts(reader: ChatLookupReader): void {
  for (const listener of [...reader.verdictListeners]) listener();
}

/**
 * The read still out, when the session sending now is not one it may go on
 * through: it is cancelled, and its ids are asked again through the session
 * sending now, or wait in the queue for the next.
 */
function reconcileSender(reader: ChatLookupReader): void {
  const out = reader.inFlight;
  if (out !== null && !stillSending(reader, out.sent)) {
    reader.inFlight = null;
    void out.sent.sender.queryClient.cancelQueries({
      queryKey: out.queryKey,
    });
    requeueSent(reader, out.sent);
  }
  schedulePump(reader);
}

/**
 * Lets the task's reads by id leave through `transport` while it is attached.
 * The latest attached transport sends. A read out through a session that
 * stops sending is cancelled and asked again through the next.
 */
export function attachChatLookupTransport(
  store: StoreApi<OpenEpicState>,
  transport: ChatLookupTransport,
): () => void {
  const reader = readerOf(store);
  reader.transports.push(transport);
  reconcileSender(reader);
  return () => {
    const index = reader.transports.indexOf(transport);
    if (index !== -1) reader.transports.splice(index, 1);
    // A re-render detaches and attaches again in one commit: what sends is
    // decided once both have run.
    queueMicrotask(() => {
      reconcileSender(reader);
    });
  };
}

/**
 * Asks the task's reader to send what it holds and to re-check the read
 * still out, for a change it cannot see.
 */
export function resumeChatLookups(store: StoreApi<OpenEpicState>): void {
  reconcileSender(readerOf(store));
}
