import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ChatRowIdentity } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import type {
  RequiredHostMethodVersion,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { jitteredBackoffFor } from "@traycer/protocol/host-transport/backoff";
import {
  CHAT_RECORD_SELECT_LIST_MINOR,
  CHAT_RECORD_WITHOUT_AGENTS_LIST_MINOR,
  LIST_CHAT_RECORDS_MAX_IDS,
  rowsAnswerForIds,
  type ChatRecordRowsAnswer,
  type ChatRecordSummaryV116,
} from "@traycer/protocol/host/epic/chat-records";
import type { RecordListStamp } from "@traycer/protocol/host/epic/record-list-revision";
import { readHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { CHAT_ANSWER_WAIT_MS } from "@/lib/chats/chat-answer-wait";
import {
  nextRecordObservation,
  recordListPositionGeneration,
  recordStreamEpoch,
  subscribeRecordStream,
} from "@/lib/chats/record-stream-coverage";
import { holdsShortChatList } from "@/lib/chats/short-chat-list-membership";
import type { HostRpcRegistry } from "@/lib/host";
import { lastingHostRefusal } from "@/lib/host/lasting-host-refusal";
import { queryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { ChatRecordRefs } from "@/stores/epics/open-epic/chat-record-refs";
import { isChatVisibleToUser } from "@/stores/epics/open-epic/projection-helpers";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

const METHOD = "epic.listChatRecords";

const LOOKUP_FLOOR: RequiredHostMethodVersion = {
  method: METHOD,
  version: { major: 1, minor: CHAT_RECORD_SELECT_LIST_MINOR },
};

const LOOKUP_ATTEMPTS = 3;
const RETRY_INITIAL_MS = 1_000;
const RETRY_MAX_MS = 30_000;

/** The task session a chat is looked up in. */
export type ChatLookupSession = Pick<OpenEpicStoreHandle, "store" | "hostId">;

/**
 * What the session knows of a chat id:
 *  - `held`: a row of it is held, from the list, the stream or a read by id;
 *  - `removed`: the computer removed its row. On a computer that cannot read by
 *    id, the answered list leaving it out counts as that;
 *  - `absent`: a read by id found no chat of the id that the viewer is shown,
 *    which does not say that there was one or that it was deleted;
 *  - `notChat`: the id names something other than a chat;
 *  - `undecided`: the computer cannot say yet;
 *  - `failed`: the read failed;
 *  - `unknown`: nothing says yet. The list has not answered, or it leaves the
 *    id out and no read by id has answered.
 */
export type ChatLookupVerdict =
  | "held"
  | "removed"
  | "absent"
  | "notChat"
  | "undecided"
  | "failed"
  | "unknown";

/** What a read by id settled about an id it brought no row for. */
type Settlement = "absent" | "notChat" | "undecided" | "failed";

interface SettledChat {
  readonly kind: Settlement;
  /** Where it stands among every settlement: see {@link chatSettlementSeq}. */
  readonly seq: number;
  /** The coverage under which the request left. Relevant to absent answers. */
  readonly sentAt: number;
}

/** What a mounted session sends its reads by id with. */
export interface ChatLookupSender {
  readonly client: HostClient<HostRpcRegistry>;
  readonly viewerUserId: string;
}

/** The viewer signed in, and the row set the session holds for that viewer. */
interface LookupAuthority {
  readonly viewerGeneration: number;
  readonly refsGeneration: number;
}

interface SentBatch {
  readonly ids: readonly string[];
  readonly sentAt: number;
  readonly sender: ChatLookupSender;
  readonly abort: AbortController;
  /** The reference counter when it left: a removal after it is newer. */
  readonly refsSeq: number;
  /**
   * The rows the stream removed since it left, by `chatRecordKey`. Kept here
   * because a list landing meanwhile ends the store's own note of a removal.
   */
  readonly removed: Set<string>;
  /** The lists taken in when it left: one landing after it is newer. */
  readonly listsTaken: number;
  /** What the session stood at when it left: see {@link ChatLookupReader}. */
  readonly listPosition: string | null;
  readonly connections: number;
}

interface LookupDebt {
  /** A readable event makes the host decide again even after retracting a copy. */
  recheckRetracted: boolean;
  /** The observation that made an earlier answer insufficient. */
  readonly observedAt: number;
  ready: boolean;
}

/** Chats somebody wants read, and the computer they are named on. */
interface ChatWant {
  readonly ids: ReadonlySet<string>;
  readonly hostId: string;
  readonly foreground: boolean;
}

/** A held row the task's list does not hold. */
interface UnlistedRow {
  readonly row: ChatRowIdentity;
  /** Its reference's counter: a stream frame that names the row moves it. */
  readonly deltaSeq: number | null;
  /** Whether a read by id brought it, and not only an earlier list. */
  readonly readById: boolean;
}

/** What a list answer leaves of the rows it does not name. */
export interface RowsBesideList {
  /** Held rows the answer leaves out that something wants. */
  readonly kept: readonly ChatRowIdentity[];
  /** Rows no list held, and that nothing wants any more. */
  readonly ended: readonly ChatRowIdentity[];
}

/** Where the session stood when a list request left. */
interface ListRequestMark {
  /** {@link chatWantSeq}. */
  readonly wantSeq: number;
  /** The counter of the chat references. */
  readonly refsSeq: number;
}

interface ChatLookupReader {
  readonly session: ChatLookupSession;
  /** The senders attached. The latest sends. */
  readonly senders: ChatLookupSender[];
  readonly wants: Set<ChatWant>;
  /** Advanced each time a want ends. */
  wantSeq: number;
  /** Where {@link wantSeq} stood when the last want of an id ended. */
  readonly unwantedAt: Map<string, number>;
  /**
   * The rows held beside the list, by `chatRecordKey`: a read by id brought
   * them, or a list answer left them out while something wanted them. No list
   * answer restates one, so it is read again, and it goes once nothing wants
   * it: see {@link rowsBesideList}.
   */
  readonly unlisted: Map<string, UnlistedRow>;
  /**
   * Lookups still needed after a missed change, failed refresh or explicit
   * open. The debt stays until an answer sent after its cause arrives.
   */
  readonly owed: Map<string, LookupDebt>;
  /** Last batch that asked for each still-wanted ID. */
  readonly lastAttempt: Map<string, number>;
  /** The ids whose row a read brought and the task's records do not show yet. */
  readonly landing: Set<string>;
  readonly settled: Map<string, SettledChat>;
  /** The ids whose row a landing list overtook: the next row is taken. */
  readonly overtaken: Set<string>;
  readonly listeners: Set<() => void>;
  authority: LookupAuthority;
  inFlight: SentBatch | null;
  /** Where the list stood when it last answered, `null` before it says. */
  listPosition: string | null;
  listsTaken: number;
  /** Counts the times the task's connection came back. */
  connections: number;
  /** Record stream coverage of the session's computer, as last seen. */
  streamEpoch: number | null;
  /** An absence from a request sent before this observation needs a fresh read. */
  absenceCoverage: number;
  revision: number;
}

let settlementSeq = 0;
let requestSeq = 0;

const readersByStore = new WeakMap<
  OpenEpicStoreHandle["store"],
  ChatLookupReader
>();

function readerOf(session: ChatLookupSession): ChatLookupReader {
  const held = readersByStore.get(session.store);
  if (held !== undefined) return held;
  const reader: ChatLookupReader = {
    session,
    senders: [],
    wants: new Set(),
    wantSeq: 0,
    unwantedAt: new Map(),
    unlisted: new Map(),
    owed: new Map(),
    lastAttempt: new Map(),
    landing: new Set(),
    settled: new Map(),
    overtaken: new Set(),
    listeners: new Set(),
    authority: authorityOf(session.store.getState()),
    inFlight: null,
    listPosition: null,
    listsTaken: 0,
    connections: 0,
    streamEpoch: null,
    absenceCoverage: 0,
    revision: 0,
  };
  session.store.subscribe((state, previous) => {
    syncAuthority(reader, state);
    if (reader.inFlight !== null) noteRemovals(reader.inFlight, state);
    const rowsMoved =
      state.chats !== previous.chats ||
      state.chatRecordRefs.byKey !== previous.chatRecordRefs.byKey;
    if (rowsMoved) {
      forgetArrived(reader, state, previous);
      forgetListed(reader, state);
      forgetLanded(reader, state);
    }
    if (state.chatRetractions !== previous.chatRetractions) tell(reader);
    const reopened =
      state.hostTransportStatus === "open" &&
      previous.hostTransportStatus !== "open";
    if (reopened) {
      reader.connections += 1;
      if (supportsShortInventory(session)) restartAbsenceCoverage(reader);
      // The connection that cost a read is back.
      releaseLookupDebts(reader);
      forgetSettled(reader, ["failed"]);
    }
    if (
      rowsMoved ||
      reopened ||
      state.chatRecordListAuthoritative !== previous.chatRecordListAuthoritative
    ) {
      schedulePump(reader);
    }
  });
  readersByStore.set(session.store, reader);
  return reader;
}

function currentViewerId(): string {
  return useAuthStore.getState().contextMetadata?.userId ?? "";
}

function authorityOf(state: OpenEpicState): LookupAuthority {
  return {
    viewerGeneration: currentViewerGeneration(),
    refsGeneration: state.chatRecordRefs.viewerGeneration,
  };
}

/** Drops everything sent for, and answered to, an earlier viewer. */
function syncAuthority(reader: ChatLookupReader, state: OpenEpicState): void {
  const held = reader.authority;
  const now = authorityOf(state);
  if (
    held.viewerGeneration === now.viewerGeneration &&
    held.refsGeneration === now.refsGeneration
  ) {
    return;
  }
  reader.authority = now;
  reader.inFlight?.abort.abort();
  reader.inFlight = null;
  reader.unlisted.clear();
  reader.owed.clear();
  reader.lastAttempt.clear();
  reader.landing.clear();
  reader.settled.clear();
  reader.overtaken.clear();
  reader.listPosition = null;
  tell(reader);
}

const heldIdsByTable = new WeakMap<
  ChatRecordRefs["byKey"],
  ReadonlySet<string>
>();

/** The chat ids any owner's held row names. */
function heldIds(byKey: ChatRecordRefs["byKey"]): ReadonlySet<string> {
  const held = heldIdsByTable.get(byKey);
  if (held !== undefined) return held;
  const ids = new Set(Object.values(byKey).map((ref) => ref.chatId));
  heldIdsByTable.set(byKey, ids);
  return ids;
}

function holdsChat(state: OpenEpicState, chatId: string): boolean {
  return (
    Object.hasOwn(state.chats.byId, chatId) ||
    heldIds(state.chatRecordRefs.byKey).has(chatId)
  );
}

function noteRemovals(sent: SentBatch, state: OpenEpicState): void {
  for (const [key, { seq }] of Object.entries(state.chatRecordRefs.removedAt)) {
    if (seq > sent.refsSeq) sent.removed.add(key);
  }
}

/**
 * Ends what was settled about each id whose row has arrived. One settled as
 * its row goes keeps that: the row leaves the task's records a moment later.
 */
function forgetArrived(
  reader: ChatLookupReader,
  state: OpenEpicState,
  previous: OpenEpicState,
): void {
  if (reader.settled.size === 0) return;
  const refs = heldIds(state.chatRecordRefs.byKey);
  const refsBefore = heldIds(previous.chatRecordRefs.byKey);
  for (const id of [...reader.settled.keys()]) {
    const arrived =
      (refs.has(id) && !refsBefore.has(id)) ||
      (Object.hasOwn(state.chats.byId, id) &&
        !Object.hasOwn(previous.chats.byId, id));
    if (arrived) reader.settled.delete(id);
  }
}

/**
 * Takes each row that has gone, or that the list or the stream has named, out
 * of the unlisted ones.
 */
function forgetListed(reader: ChatLookupReader, state: OpenEpicState): void {
  const { byKey } = state.chatRecordRefs;
  let left = false;
  for (const [key, { deltaSeq }] of [...reader.unlisted]) {
    if (!Object.hasOwn(byKey, key) || byKey[key].deltaSeq !== deltaSeq) {
      reader.unlisted.delete(key);
      left = true;
    }
  }
  if (left) forgetOwed(reader);
}

/** Drops obligations that a listed row has satisfied or that nobody still wants. */
function forgetOwed(reader: ChatLookupReader): void {
  const beside = idsBesideList(reader);
  const state = reader.session.store.getState();
  const inFlight = new Set(reader.inFlight?.ids);
  for (const [id, debt] of reader.owed) {
    if (
      !inFlight.has(id) &&
      !beside.has(id) &&
      (holdsChat(state, id) ||
        (!debt.recheckRetracted && !isWanted(reader, id)))
    ) {
      reader.owed.delete(id);
    }
  }
}

function idsBesideList(reader: ChatLookupReader): ReadonlySet<string> {
  return new Set([...reader.unlisted.values()].map(({ row }) => row.chatId));
}

function forgetLanded(reader: ChatLookupReader, state: OpenEpicState): void {
  for (const id of [...reader.landing]) {
    const shown = Object.hasOwn(state.chats.byId, id);
    if (shown || !holdsChat(state, id)) reader.landing.delete(id);
  }
}

/**
 * Counts `rows`, held by the session, as beside the list. `readKeys` names
 * those a read by id brought, by `chatRecordKey`.
 */
function noteUnlisted(
  reader: ChatLookupReader,
  rows: readonly ChatRowIdentity[],
  readKeys: ReadonlySet<string>,
): void {
  const { byKey } = reader.session.store.getState().chatRecordRefs;
  for (const row of rows) {
    const { ownerUserId, originHostId, chatId } = row;
    const key = rowKey(row);
    if (!Object.hasOwn(byKey, key)) continue;
    reader.unlisted.set(key, {
      row: { ownerUserId, originHostId, chatId },
      deltaSeq: byKey[key].deltaSeq,
      readById: readKeys.has(key),
    });
  }
}

function rowKey(row: ChatRowIdentity): string {
  return chatRecordKey(row.ownerUserId, row.originHostId, row.chatId);
}

function unlistedRowsOf(
  reader: ChatLookupReader,
  chatId: string,
): readonly ChatRowIdentity[] {
  return [...reader.unlisted.values()].flatMap(({ row }) =>
    row.chatId === chatId ? [row] : [],
  );
}

/**
 * Forgets each id settled as one of `kinds`, which has it read once more while
 * something still wants it. The reader asks by itself: whoever wants the chat
 * may be a tab in the background.
 */
function forgetSettled(
  reader: ChatLookupReader,
  kinds: readonly Settlement[],
): void {
  const ended = [...reader.settled].filter(([, { kind }]) =>
    kinds.includes(kind),
  );
  if (ended.length === 0) return;
  for (const [id] of ended) reader.settled.delete(id);
  schedulePump(reader);
  tell(reader);
}

function settleAs(
  reader: ChatLookupReader,
  chatId: string,
  kind: Settlement,
  sentAt: number,
): void {
  settlementSeq += 1;
  reader.settled.set(chatId, { kind, seq: settlementSeq, sentAt });
}

function restartAbsenceCoverage(reader: ChatLookupReader): void {
  reader.absenceCoverage = nextRecordObservation();
  tell(reader);
}

function absenceCoverage(reader: ChatLookupReader): number {
  return Math.max(
    reader.absenceCoverage,
    recordListPositionGeneration(reader.session.hostId, null),
  );
}

function coveredSettlement(
  reader: ChatLookupReader,
  id: string,
): SettledChat | undefined {
  const result = reader.settled.get(id);
  if (result?.kind === "absent" && result.sentAt < absenceCoverage(reader))
    return undefined;
  return result;
}

function tell(reader: ChatLookupReader): void {
  reader.revision += 1;
  for (const listener of [...reader.listeners]) listener();
}

/**
 * Whether the session's computer reads chats by id. For one that has not said
 * its version, the list is all there is.
 */
function readsById(session: ChatLookupSession): boolean {
  const version = readHostMethodSchemaVersion(session.hostId, METHOD);
  return (
    version !== null &&
    (version.major > LOOKUP_FLOOR.version.major ||
      version.minor >= LOOKUP_FLOOR.version.minor)
  );
}

function supportsShortInventory(session: ChatLookupSession): boolean {
  const version = readHostMethodSchemaVersion(session.hostId, METHOD);
  return (
    version !== null &&
    (version.major > 1 ||
      version.minor >= CHAT_RECORD_WITHOUT_AGENTS_LIST_MINOR)
  );
}

/**
 * What the session knows of `chatId`. A removal counts on `hostId`, the
 * computer the chat is named on: one on another computer says nothing of it.
 */
export function chatLookupVerdict(
  session: ChatLookupSession,
  chatId: string,
  hostId: string,
): ChatLookupVerdict {
  return chatLookupVerdictSince(session, chatId, hostId, 0);
}

/**
 * {@link chatLookupVerdict} for a request that began at `since`, a
 * {@link chatSettlementSeq}: what a read settled before then is no answer to it.
 */
export function chatLookupVerdictSince(
  session: ChatLookupSession,
  chatId: string,
  hostId: string,
  since: number,
): ChatLookupVerdict {
  const state = session.store.getState();
  if (holdsChat(state, chatId)) return "held";
  if (!state.chatRecordListAuthoritative) return "unknown";
  const reader = readerOf(session);
  const settled = coveredSettlement(reader, chatId);
  if (removedOn(state, chatId, hostId) && !holdsShortChatList(session.store))
    return "removed";
  if (settled !== undefined && settled.seq > since) return settled.kind;
  return readsById(session) ? "unknown" : "removed";
}

export type ChatRecordReadState = "arriving" | "present" | "absent";

/** Whether a named chat can be used by a surface that needs its projected row. */
export function chatRecordReadState(
  session: ChatLookupSession,
  chatId: string,
): ChatRecordReadState {
  if (Object.hasOwn(session.store.getState().chats.byId, chatId))
    return "present";
  switch (chatLookupVerdict(session, chatId, session.hostId)) {
    case "held":
      return readerOf(session).landing.has(chatId) ? "arriving" : "absent";
    case "unknown":
    case "undecided":
    case "failed":
      return "arriving";
    case "removed":
    case "absent":
    case "notChat":
      return "absent";
  }
}

export function chatMayArrive(
  session: ChatLookupSession,
  chatId: string,
): boolean {
  return chatRecordReadState(session, chatId) === "arriving";
}

/** Whether the stream removed `chatId` on the computer `hostId`. */
function removedOn(
  state: OpenEpicState,
  chatId: string,
  hostId: string,
): boolean {
  return (
    Object.hasOwn(state.chatRetractions, chatId) &&
    Object.hasOwn(state.chatRetractions[chatId], hostId)
  );
}

/** The number of the latest settlement, across every session. */
export function chatSettlementSeq(): number {
  return settlementSeq;
}

/**
 * What says that a chat of the session's own computer is gone:
 *  - `removed`: its removal;
 *  - `absent`: a read by id that found no such chat. It is no proof of a
 *    deletion, so it may close the chat's tab, with what is kept to bring the
 *    tab back, once the cloud's list has answered without the chat too. It
 *    changes nothing held or stored of the chat itself.
 */
export type ChatGoneFact = "removed" | "absent";

/** `null` while nothing says so. The list leaving the chat out does not. */
export function chatGoneFact(
  session: ChatLookupSession,
  chatId: string,
): ChatGoneFact | null {
  const verdict = chatLookupVerdict(session, chatId, session.hostId);
  if (verdict === "removed") return "removed";
  return verdict === "absent" || verdict === "notChat" ? "absent" : null;
}

/**
 * Whether `fact` closes the chat's tab. An `absent` chat's only beside a cloud
 * list that has answered without it, not one that cannot be asked. The caller
 * asks this of a chat the cloud list does not name.
 */
export function chatFactClosesTab(
  fact: ChatGoneFact | null,
  cloudListAnswered: boolean,
): boolean {
  return fact === "removed" || (fact === "absent" && cloudListAnswered);
}

/**
 * A value that moves when a verdict may have for a reason that neither the
 * session's chats nor its chat references show.
 */
export function chatLookupRevision(session: ChatLookupSession): string {
  return `${readerOf(session).revision}|${readsById(session)}`;
}

/** Calls `listener` whenever a {@link chatLookupVerdict} may have changed. */
export function subscribeChatLookups(
  session: ChatLookupSession,
  listener: () => void,
): () => void {
  const { listeners } = readerOf(session);
  const offs = [
    session.store.subscribe(listener),
    subscribeNegotiatedManifests(listener),
  ];
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    for (const off of offs) off();
  };
}

/**
 * Wants `ids`, chats named on the computer `hostId`, until the returned
 * function is called. Each the session holds no row of is read by id, once its
 * list has answered without it and unless that computer removed it. Ids wanted
 * together leave in one request, at most {@link LIST_CHAT_RECORDS_MAX_IDS} of
 * them, and one request is out at a time.
 *
 * An id a read has settled is not read again for being wanted again. An
 * undecided or failed one is when the list's stamp moves
 * ({@link noteChatListAnswered}), a failed one also when the connection comes
 * back, and any when the person asks ({@link holdChatForOpen}).
 */
export function ensureChatsHeld(
  session: ChatLookupSession,
  ids: readonly string[],
  hostId: string,
): () => void {
  return holdChats(readerOf(session), ids, hostId, false);
}

function holdChats(
  reader: ChatLookupReader,
  ids: readonly string[],
  hostId: string,
  foreground: boolean,
): () => void {
  // An address can carry an empty id, and one would refuse the whole request.
  const want: ChatWant = {
    ids: new Set(ids.filter((id) => id.length > 0)),
    hostId,
    foreground,
  };
  reader.wants.add(want);
  schedulePump(reader);
  return () => {
    if (!reader.wants.delete(want)) return;
    reader.wantSeq += 1;
    for (const id of want.ids) {
      if (isWanted(reader, id)) continue;
      reader.unwantedAt.set(id, reader.wantSeq);
    }
  };
}

function isWanted(reader: ChatLookupReader, id: string): boolean {
  return [...reader.wants].some((want) => want.ids.has(id));
}

/**
 * Where the wants of the session stand, for a list request that leaves now:
 * an id whose last want ends after this may still be wanted by its answer.
 */
export function chatWantSeq(session: ChatLookupSession): number {
  return readerOf(session).wantSeq;
}

/**
 * What becomes of the held rows a list answer does not name: `answered` is its
 * rows, or `null` for one that says nothing changed, and `sent` where the
 * session stood when it was asked. A row stays while something wants it, or
 * did when the answer was asked for. One that no list held goes when neither
 * holds, which says nothing of its chat.
 *
 * A list that names an id ends the copies of it that an earlier list held, but
 * not one a read by id brought: a computer may answer with a list from before
 * that read, also when it was asked later. That copy goes when a read brings
 * the chat without it.
 *
 * A computer that cannot read by id has only its list, so nothing stays there.
 */
export function rowsBesideList(
  session: ChatLookupSession,
  answered: readonly ChatRowIdentity[] | null,
  sent: ListRequestMark | null,
): RowsBesideList {
  const reader = readerOf(session);
  const wanted = idsWantedSince(reader, sent);
  const unlisted = new Map(reader.unlisted);
  const unlistedIds = idsBesideList(reader);
  const unnamed = new Set(wanted);
  for (const row of answered ?? []) {
    unnamed.delete(row.chatId);
    if (unlistedIds.has(row.chatId)) unlisted.delete(rowKey(row));
  }
  const beside = [...unlisted.values()];
  const stays = ({ row, readById }: UnlistedRow): boolean =>
    wanted.has(row.chatId) && (readById || unnamed.has(row.chatId));
  const namedCopies = beside.filter(
    (held) => !unnamed.has(held.row.chatId) && stays(held),
  );
  return {
    kept:
      answered === null
        ? []
        : [
            ...heldRowsOf(reader, unnamed, sent),
            ...namedCopies.map(({ row }) => row),
          ],
    ended: beside.flatMap((held) => (stays(held) ? [] : [held.row])),
  };
}

/** The ids wanted now, or by a want that ended after `sent`. */
function idsWantedSince(
  reader: ChatLookupReader,
  sent: ListRequestMark | null,
): Set<string> {
  if (!readsById(reader.session)) return new Set();
  const wanted = new Set([...reader.wants].flatMap(({ ids }) => [...ids]));
  for (const [id, seq] of [...reader.unwantedAt]) {
    if (sent === null || seq > sent.wantSeq) wanted.add(id);
    else reader.unwantedAt.delete(id);
  }
  return wanted;
}

/**
 * The held rows of `ids`, without those the stream named after `sent`: the
 * list may hold such a row, and an answer from before it does not end it.
 */
function heldRowsOf(
  reader: ChatLookupReader,
  ids: ReadonlySet<string>,
  sent: ListRequestMark | null,
): readonly ChatRowIdentity[] {
  const { byKey } = reader.session.store.getState().chatRecordRefs;
  const held = heldIds(byKey);
  if (![...ids].some((id) => held.has(id))) return [];
  return Object.entries(byKey).flatMap(([key, ref]) => {
    const streamed =
      sent !== null &&
      ref.deltaSeq !== null &&
      ref.deltaSeq > sent.refsSeq &&
      !reader.unlisted.has(key);
    return ids.has(ref.chatId) && !streamed
      ? [
          {
            ownerUserId: ref.ownerUserId,
            originHostId: ref.hostId,
            chatId: ref.chatId,
          },
        ]
      : [];
  });
}

/** Whether nothing held or settled says anything of `id`. */
function needsLookup(reader: ChatLookupReader, id: string): boolean {
  return (
    coveredSettlement(reader, id) === undefined &&
    !holdsChat(reader.session.store.getState(), id)
  );
}

/** Has every row held beside the list read again, but for those being read. */
function readUnlistedAgain(reader: ChatLookupReader): void {
  const out = new Set(reader.inFlight?.ids);
  const observedAt = nextRecordObservation();
  for (const id of idsBesideList(reader)) {
    if (!out.has(id) && !reader.owed.has(id))
      oweLookup(reader, id, observedAt, true);
  }
  schedulePump(reader);
}

/** An outstanding read may have answered before the observed change. */
function outdateLookupIds(reader: ChatLookupReader, ready: boolean): void {
  const observedAt = nextRecordObservation();
  for (const id of reader.inFlight?.ids ?? []) {
    oweLookup(reader, id, observedAt, ready);
  }
}

function oweLookup(
  reader: ChatLookupReader,
  id: string,
  observedAt: number,
  ready: boolean,
): void {
  reader.owed.set(id, {
    observedAt,
    ready,
    recheckRetracted: reader.owed.get(id)?.recheckRetracted === true,
  });
}

function releaseLookupDebts(reader: ChatLookupReader): void {
  for (const debt of reader.owed.values()) debt.ready = true;
}

function readMissedChanges(reader: ChatLookupReader): void {
  outdateLookupIds(reader, true);
  releaseLookupDebts(reader);
  readUnlistedAgain(reader);
}

/**
 * Follows the record stream of the session's computer. What changed before it
 * opened was missed: rows the list holds are made good by the next list
 * answer, those beside it only by a read.
 */
function followRecordStream(reader: ChatLookupReader): void {
  const shortList = holdsShortChatList(reader.session.store);
  const epoch = recordStreamEpoch(reader.session.hostId, shortList);
  if (epoch === reader.streamEpoch) return;
  reader.streamEpoch = epoch;
  if (supportsShortInventory(reader.session)) restartAbsenceCoverage(reader);
  if (epoch === null) {
    outdateLookupIds(reader, false);
  } else readMissedChanges(reader);
}

/** A frame observed after a read left may establish a different eligible copy. */
export function noteChatLookupDelta(
  session: ChatLookupSession,
  chatId: string,
): void {
  const reader = readersByStore.get(session.store);
  if (reader?.inFlight?.ids.includes(chatId)) {
    oweLookup(reader, chatId, nextRecordObservation(), true);
  }
}

/** An unlisted upsert can refresh its exact held copy. Another copy needs the server's winning row. */
export function shortWorkerDeltaIsHeld(
  session: ChatLookupSession,
  delta: ChatRecordDelta,
): boolean {
  const reader = readersByStore.get(session.store);
  if (reader === undefined) return false;
  const state = session.store.getState();
  if (delta.kind === "remove") {
    const key = rowKey(delta);
    const wanted = isWanted(reader, delta.chatId);
    if (wanted) {
      const revoked = delta.reason === "revoked";
      rearmUnlistedRead(reader, delta.chatId, {
        ready: !revoked,
        recheckRetracted: revoked,
      });
    }
    if (reader.inFlight?.ids.includes(delta.chatId)) {
      reader.inFlight.removed.add(key);
    }
    return wanted || Object.hasOwn(state.chatRecordRefs.byKey, key);
  }

  const { record } = delta;
  const { chatId } = record;
  const held = Object.hasOwn(state.chatRecordRefs.byKey, rowKey(record));
  if (reader.settled.get(chatId)?.kind === "absent")
    reader.settled.delete(chatId);
  const reappeared = Object.hasOwn(state.chatRetractions, chatId);
  if (!held && (reappeared || isWanted(reader, chatId))) {
    rearmUnlistedRead(reader, chatId, {
      ready: true,
      recheckRetracted: reappeared,
    });
  }
  return held;
}

function rearmUnlistedRead(
  reader: ChatLookupReader,
  chatId: string,
  options: { readonly ready: boolean; readonly recheckRetracted: boolean },
): void {
  if (reader.settled.get(chatId)?.kind === "notChat") return;
  reader.settled.delete(chatId);
  reader.owed.set(chatId, { observedAt: nextRecordObservation(), ...options });
  schedulePump(reader);
}

export function readAbsentChatNamedByNotice(
  session: ChatLookupSession,
  chatId: string,
): void {
  const reader = readersByStore.get(session.store);
  if (
    reader?.settled.get(chatId)?.kind === "absent" &&
    isWanted(reader, chatId)
  ) {
    reader.settled.delete(chatId);
    schedulePump(reader);
  }
}

/** Hold evidence updated by the stream beside the short list, under its exact identity. */
export function noteShortWorkerUpsert(
  session: ChatLookupSession,
  row: ChatRowIdentity,
): void {
  const reader = readersByStore.get(session.store);
  if (reader === undefined) return;
  const key = rowKey(row);
  noteUnlisted(
    reader,
    [row],
    reader.unlisted.get(key)?.readById === true ? new Set([key]) : new Set(),
  );
}

/** A retained foreign reference alone cannot route an open on a pool task. */
function poolOpenNeedsRow(
  session: ChatLookupSession,
  state: OpenEpicState,
  chatId: string,
): boolean {
  if (session.hostId !== POOL_HOST_ID || !holdsShortChatList(session.store))
    return false;
  if (Object.hasOwn(state.chats.byId, chatId)) return false;
  const listed = state.poolChatList?.chats.some(
    (row) => row.identity.chatId === chatId,
  );
  if (listed) return false;
  return !Object.values(state.chatRecordRefs.byKey).some(
    (ref) => ref.chatId === chatId && ref.poolRow !== undefined,
  );
}

/** Holds a chat the person asks to open, renewing a failed or deferred read. */
export function holdChatForOpen(
  session: ChatLookupSession,
  chatId: string,
  hostId: string,
): () => void {
  const reader = readerOf(session);
  const release = holdChats(reader, [chatId], hostId, true);
  const state = session.store.getState();
  if (
    (!holdsChat(state, chatId) || poolOpenNeedsRow(session, state, chatId)) &&
    (holdsShortChatList(session.store) || !removedOn(state, chatId, hostId))
  ) {
    requestLookupNow(reader, chatId);
    tell(reader);
  }
  return release;
}

function requestLookupNow(reader: ChatLookupReader, chatId: string): void {
  reader.settled.delete(chatId);
  const debt = reader.owed.get(chatId);
  if (debt !== undefined) {
    debt.ready = true;
    return;
  }
  const out = reader.inFlight;
  oweLookup(
    reader,
    chatId,
    out?.ids.includes(chatId) ? out.sentAt : nextRecordObservation(),
    true,
  );
}

/**
 * Whether a read by id is about to say something of `chatId`, a chat of the
 * session's own computer: nothing has yet and the computer can be asked, or
 * its row is on its way into the task's records.
 */
export function chatAnswerIsComing(
  session: ChatLookupSession,
  chatId: string,
): boolean {
  const reader = readerOf(session);
  return (
    reader.landing.has(chatId) ||
    (chatLookupVerdict(session, chatId, session.hostId) === "unknown" &&
      senderNow(reader) !== null)
  );
}

/**
 * Ends once {@link chatAnswerIsComing} no longer holds of `chatId`, at most
 * {@link CHAT_ANSWER_WAIT_MS} from now, and has it read meanwhile.
 */
export function whenChatAnswered(
  session: ChatLookupSession,
  chatId: string,
): Promise<void> {
  const release = holdChatForOpen(session, chatId, session.hostId);
  if (!chatAnswerIsComing(session, chatId)) {
    release();
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const end = (): void => {
      clearTimeout(timer);
      unsubscribe();
      release();
      resolve();
    };
    const timer = setTimeout(end, CHAT_ANSWER_WAIT_MS);
    const unsubscribe = subscribeChatLookups(session, () => {
      if (!chatAnswerIsComing(session, chatId)) end();
    });
  });
}

/**
 * The session's list answered at `stamp`, and its answer has been taken:
 * `kept` is {@link RowsBesideList.kept}, or `null` when it said nothing
 * changed. Each time the stamp moves, what a read could not decide and what
 * failed is read once more: a computer that could not say moves its stamp when
 * it can say more.
 *
 * The rows beside the list are read again when rows came at another stamp,
 * since the session had missed a change. They are too when rows came at the
 * same one or at none, and with every answer while no record stream is open,
 * since nothing else tells of a change then.
 */
export function noteChatListAnswered(
  session: ChatLookupSession,
  stamp: RecordListStamp | null,
  kept: readonly ChatRowIdentity[] | null,
): void {
  const reader = readerOf(session);
  followRecordStream(reader);
  const shortList = holdsShortChatList(session.store);
  const position =
    stamp === null ? null : JSON.stringify([stamp.epoch, stamp.revision]);
  const moved = position !== null && reader.listPosition !== position;
  const uncovered = recordStreamEpoch(session.hostId, shortList) === null;
  if (
    (kept !== null && supportsShortInventory(session)) ||
    (shortList && uncovered)
  )
    restartAbsenceCoverage(reader);
  releaseLookupDebts(reader);
  if (kept !== null) {
    reader.listsTaken += 1;
    const read = [...reader.unlisted].filter(([, { readById }]) => readById);
    reader.unlisted.clear();
    noteUnlisted(reader, kept, new Set(read.map(([key]) => key)));
    forgetOwed(reader);
  }
  if (kept !== null && moved) readMissedChanges(reader);
  else if (kept !== null || uncovered) {
    readUnlistedAgain(reader);
  } else schedulePump(reader);
  if (!moved) return;
  reader.listPosition = position;
  forgetSettled(reader, ["undecided", "failed"]);
}

/** A full refresh after a lost position can see chats previously answered absent. */
export function readWantedChatsAfterPositionLoss(
  session: ChatLookupSession,
): void {
  const reader = readerOf(session);
  outdateLookupIds(reader, true);
  restartAbsenceCoverage(reader);
  schedulePump(reader);
}

/**
 * Lets the session's reads by id leave through `sender` while it is attached.
 * A read out through a sender that goes away is dropped, and asked again
 * through the next one.
 */
export function attachChatLookupSender(
  session: ChatLookupSession,
  sender: ChatLookupSender,
): () => void {
  const reader = readerOf(session);
  reader.senders.push(sender);
  followRecordStream(reader);
  const unfollow = subscribeRecordStream(() => followRecordStream(reader));
  schedulePump(reader);
  return () => {
    unfollow();
    reader.senders.splice(reader.senders.indexOf(sender), 1);
    const out = reader.inFlight;
    if (out?.sender !== sender) return;
    out.abort.abort();
    reader.inFlight = null;
    forgetOwed(reader);
    schedulePump(reader);
  };
}

/** Sends what waits, for a computer that has become able to answer. */
export function resumeChatLookups(session: ChatLookupSession): void {
  schedulePump(readerOf(session));
}

function schedulePump(reader: ChatLookupReader): void {
  if (reader.wants.size > 0) queueMicrotask(() => pump(reader));
}

/** Read live clicks first, then IDs by oldest attempt, with untouched IDs first. */
function lookupOrder(reader: ChatLookupReader, state: OpenEpicState): string[] {
  const queued = new Map<string, boolean>();
  const beside = idsBesideList(reader);
  const wanted = new Set<string>();
  const short = holdsShortChatList(reader.session.store);
  for (const want of reader.wants) {
    for (const id of want.ids) {
      wanted.add(id);
      const debt = reader.owed.get(id);
      if (!(debt?.ready ?? needsLookup(reader, id))) continue;
      const readable = short || !removedOn(state, id, want.hostId);
      if (
        !readable &&
        !(debt?.ready && (beside.has(id) || debt.recheckRetracted))
      )
        continue;
      const foreground = readable && want.foreground;
      queued.set(id, foreground || queued.get(id) === true);
    }
  }
  for (const id of reader.lastAttempt.keys()) {
    if (!wanted.has(id)) reader.lastAttempt.delete(id);
  }
  return [...queued]
    .sort(
      ([a, activeA], [b, activeB]) =>
        Number(activeB) - Number(activeA) ||
        (reader.lastAttempt.get(a) ?? 0) - (reader.lastAttempt.get(b) ?? 0),
    )
    .map(([id]) => id);
}

function pump(reader: ChatLookupReader): void {
  const state = reader.session.store.getState();
  syncAuthority(reader, state);
  if (reader.inFlight !== null) return;
  const ids = lookupOrder(reader, state).slice(0, LIST_CHAT_RECORDS_MAX_IDS);
  if (ids.length === 0) return;
  const sender = senderNow(reader);
  if (sender === null) return;
  const sent: SentBatch = {
    ids,
    sentAt: nextRecordObservation(),
    sender,
    abort: new AbortController(),
    refsSeq: state.chatRecordRefs.seq,
    removed: new Set(),
    listsTaken: reader.listsTaken,
    listPosition: reader.listPosition,
    connections: reader.connections,
  };
  for (const id of ids) reader.lastAttempt.set(id, sent.sentAt);
  reader.inFlight = sent;
  void readRows(reader.session, sent).then((answer) => {
    syncAuthority(reader, reader.session.store.getState());
    // Dropped meanwhile, for another viewer or with its sender.
    if (reader.inFlight !== sent) return;
    reader.inFlight = null;
    settle(reader, sent, answer);
    schedulePump(reader);
  });
}

/** What a read by id can leave through now, `null` for nothing. */
function senderNow(reader: ChatLookupReader): ChatLookupSender | null {
  const state = reader.session.store.getState();
  const sender = reader.senders.at(-1);
  return sender !== undefined &&
    state.chatRecordListAuthoritative &&
    // Before the task's stream is open, the computer may not have the task open.
    state.hostTransportStatus === "open" &&
    readsById(reader.session) &&
    sendsForViewer(sender)
    ? sender
    : null;
}

/** Whether `sender`'s requests leave as the viewer signed in now. */
function sendsForViewer(sender: ChatLookupSender): boolean {
  const viewerUserId = currentViewerId();
  const readiness = readHostReadiness(sender.client);
  return (
    sender.viewerUserId === viewerUserId &&
    readiness.requestContextUserId === viewerUserId &&
    readiness.canExecute
  );
}

/**
 * One request of a read. Its key is its own and its answer is not kept, since
 * a later read of the same ids must ask again.
 */
function requestRows(
  { store, hostId }: ChatLookupSession,
  { ids, sender, abort }: SentBatch,
): Promise<ResponseOfMethod<HostRpcRegistry, typeof METHOD>> {
  requestSeq += 1;
  const params = {
    epicId: store.getState().epicId,
    hasDocReplica: false,
    knownRevision: null,
    select: { kind: "ids" as const, ids: [...ids] },
  };
  const request = ({ signal }: { readonly signal: AbortSignal }) =>
    sender.client.requestWithSignalRequiringHostMethodVersion(
      METHOD,
      params,
      AbortSignal.any([signal, abort.signal]),
      LOOKUP_FLOOR,
    );
  return queryClient.fetchQuery({
    queryKey: [
      ...hostQueryKeys.scope(hostId),
      "operation",
      "chat-lookup",
      requestSeq,
      METHOD,
      params,
    ],
    queryFn: request,
    retry: false,
    gcTime: 0,
  });
}

/** `null` for a read that failed or was dropped. */
async function readRows(
  session: ChatLookupSession,
  sent: SentBatch,
): Promise<ChatRecordRowsAnswer | null> {
  const { signal } = sent.abort;
  for (let attempt = 0; attempt < LOOKUP_ATTEMPTS; attempt += 1) {
    if (attempt > 0 && !signal.aborted) {
      await waitBeforeRetry(attempt - 1, signal);
    }
    if (signal.aborted) return null;
    try {
      const answer = rowsAnswerForIds(
        sent.ids,
        await requestRows(session, sent),
      );
      if (answer !== null) return answer;
    } catch (error) {
      if (lastingHostRefusal(error) !== null) return null;
    }
  }
  return null;
}

function waitBeforeRetry(retry: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const end = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(
      end,
      jitteredBackoffFor(retry, RETRY_INITIAL_MS, RETRY_MAX_MS, Math.random),
    );
    signal.addEventListener("abort", end, { once: true });
  });
}

/**
 * Takes the answer to `sent`, `null` for none. An id the list or the stream
 * brought a row of while the read was out keeps that row.
 *
 * What would have had an id read again may itself have come while the read was
 * out, and does not come twice: a missed change, the stamp moving, the
 * connection coming back. Such an id is left unsettled, or owed another read
 * where its row is held, so it is read once more for each time.
 */
function settle(
  reader: ChatLookupReader,
  sent: SentBatch,
  answer: ChatRecordRowsAnswer | null,
): void {
  const stampMoved = reader.listPosition !== sent.listPosition;
  const coverageAdvanced =
    stampMoved || reader.connections !== sent.connections;
  const outdated = new Set<string>();
  for (const id of sent.ids) {
    const debt = reader.owed.get(id);
    if (debt === undefined) {
      if (answer === null && isWanted(reader, id))
        oweLookup(reader, id, sent.sentAt, coverageAdvanced);
      continue;
    }
    if (debt.observedAt > sent.sentAt) {
      outdated.add(id);
    } else if (answer === null) {
      debt.ready = coverageAdvanced;
    } else {
      reader.owed.delete(id);
      const former = reader.settled.get(id)?.kind;
      if (former === "failed" || former === "absent") reader.settled.delete(id);
    }
  }
  const current = (ids: readonly string[]): string[] =>
    ids.filter((id) => !outdated.has(id));
  const end = (ids: readonly string[], kind: Settlement): void => {
    for (const id of ids) {
      if (needsLookup(reader, id)) settleAs(reader, id, kind, sent.sentAt);
    }
  };
  if (answer === null) {
    if (!coverageAdvanced) end(current(sent.ids), "failed");
  } else {
    const absent =
      sent.sentAt >= absenceCoverage(reader) ? current(answer.absent) : [];
    const notChat = current(answer.notChat);
    const ended = [
      ...endUnlisted(reader, absent, "absent", sent.sentAt),
      ...endUnlisted(reader, notChat, "notChat", sent.sentAt),
    ];
    end(absent, "absent");
    end(notChat, "notChat");
    if (!stampMoved) end(current(answer.undecided), "undecided");
    takeRows(reader, sent, { rows: answer.chats, ended, outdated });
  }
  forgetOwed(reader);
  tell(reader);
}

/**
 * Settles each of `ids` whose row is held beside the list, and answers the
 * rows, which go.
 */
function endUnlisted(
  reader: ChatLookupReader,
  ids: readonly string[],
  kind: Settlement,
  sentAt: number,
): readonly ChatRowIdentity[] {
  return ids.flatMap((id) => {
    const rows = unlistedRowsOf(reader, id);
    if (rows.length > 0) settleAs(reader, id, kind, sentAt);
    return rows;
  });
}

/**
 * Takes the rows a read brought, each in place of the copies of its chat held
 * beside the list, and drops the `ended` ones. One the stream removed since
 * the read left is not taken, and one the list holds itself stays the list's.
 * One of a chat that nothing holds is taken only while something wants it: a
 * poll may have let the chat's row go while the read was out.
 * An outdated answer can fill in a chat without a held row. One the session
 * refuses takes no copy's place, and leaves
 * its chat undecided when nothing else holds it.
 *
 * The first row of a chat that a list landed over since the read left may be
 * older than that list, so it is read once more, and that row is taken whatever
 * lists land: they may land without end, and leaving a chat out does not say
 * it was deleted.
 */
function takeRows(
  reader: ChatLookupReader,
  sent: SentBatch,
  delivery: {
    readonly rows: readonly ChatRecordSummaryV116[];
    readonly ended: readonly ChatRowIdentity[];
    readonly outdated: ReadonlySet<string>;
  },
): void {
  const { rows, ended, outdated } = delivery;
  const { session, unlisted, overtaken, landing } = reader;
  const before = session.store.getState();
  const listLanded = reader.listsTaken !== sent.listsTaken;
  const beside = idsBesideList(reader);
  const refused = rows.filter((row) =>
    before.refusesChatRow(row, outdated.has(row.chatId) ? null : sent.refsSeq),
  );
  const current = rows.filter(
    (row) =>
      !sent.removed.has(rowKey(row)) &&
      !refused.includes(row) &&
      (outdated.has(row.chatId)
        ? !holdsChat(before, row.chatId) && isWanted(reader, row.chatId)
        : beside.has(row.chatId) ||
          (needsLookup(reader, row.chatId) && isWanted(reader, row.chatId))),
  );
  const decided = current.filter(
    ({ chatId }) => !listLanded || overtaken.has(chatId) || beside.has(chatId),
  );
  for (const { chatId } of current) overtaken.add(chatId);
  for (const { chatId } of decided) overtaken.delete(chatId);
  const decidedIds = new Set(decided.map(({ chatId }) => chatId));
  const decidedKeys = new Set(decided.map(rowKey));
  const replaced = [...unlisted].flatMap(([key, { row }]) =>
    !outdated.has(row.chatId) &&
    decidedIds.has(row.chatId) &&
    !decidedKeys.has(key)
      ? [row]
      : [],
  );
  const taken = decided.filter((row) => {
    const key = rowKey(row);
    const { byKey } = before.chatRecordRefs;
    if (!Object.hasOwn(byKey, key)) return true;
    return unlisted.has(key) && (byKey[key].deltaSeq ?? 0) <= sent.refsSeq;
  });
  const viewer = currentViewerId();
  // Before the rows land: their references show at once, and whoever waits for
  // one of the viewer's own chats waits for the chat itself.
  for (const { chatId, origin, ownerUserId } of taken) {
    if (
      !Object.hasOwn(before.chats.byId, chatId) &&
      isChatVisibleToUser(origin, ownerUserId, viewer, viewer)
    ) {
      landing.add(chatId);
    }
  }
  before.applyChatRowsReadById(taken, [...ended, ...replaced], {
    outdated,
    requestedAt: sent.sentAt,
    refsIssuedAtSeq: sent.refsSeq,
  });
  noteUnlisted(reader, taken, decidedKeys);
  for (const { chatId } of refused) {
    if (!outdated.has(chatId) && needsLookup(reader, chatId)) {
      settleAs(reader, chatId, "undecided", sent.sentAt);
    }
  }
}
