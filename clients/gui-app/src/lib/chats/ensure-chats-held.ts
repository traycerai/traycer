import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  RequiredHostMethodVersion,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { jitteredBackoffFor } from "@traycer/protocol/host-transport/backoff";
import {
  CHAT_RECORD_SELECT_LIST_MINOR,
  LIST_CHAT_RECORDS_MAX_IDS,
  rowsAnswerForIds,
  type ChatRecordRowsAnswer,
  type ChatRecordSummaryV116,
} from "@traycer/protocol/host/epic/chat-records";
import type { RecordListStamp } from "@traycer/protocol/host/epic/record-list-revision";
import { readHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { CHAT_ANSWER_WAIT_MS } from "@/lib/chats/chat-answer-wait";
import type { HostRpcRegistry } from "@/lib/host";
import { lastingHostRefusal } from "@/lib/host/lasting-host-refusal";
import { queryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { ChatRecordRefs } from "@/stores/epics/open-epic/chat-record-refs";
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

/** Chats somebody wants read, and the computer they are named on. */
interface ChatWant {
  readonly ids: ReadonlySet<string>;
  readonly hostId: string;
}

interface ChatLookupReader {
  readonly session: ChatLookupSession;
  /** The senders attached. The latest sends. */
  readonly senders: ChatLookupSender[];
  readonly wants: Set<ChatWant>;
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
    settled: new Map(),
    overtaken: new Set(),
    listeners: new Set(),
    authority: authorityOf(session.store.getState()),
    inFlight: null,
    listPosition: null,
    listsTaken: 0,
    connections: 0,
    revision: 0,
  };
  session.store.subscribe((state, previous) => {
    syncAuthority(reader, state);
    if (reader.inFlight !== null) noteRemovals(reader.inFlight, state);
    const rowsMoved =
      state.chats !== previous.chats ||
      state.chatRecordRefs.byKey !== previous.chatRecordRefs.byKey;
    if (rowsMoved) forgetArrived(reader, state);
    if (state.chatRetractions !== previous.chatRetractions) tell(reader);
    const reopened =
      state.hostTransportStatus === "open" &&
      previous.hostTransportStatus !== "open";
    if (reopened) {
      reader.connections += 1;
      // The connection that cost a read is back.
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
  reader.settled.clear();
  reader.overtaken.clear();
  reader.listPosition = null;
  tell(reader);
}

const listedIdsByTable = new WeakMap<
  ChatRecordRefs["byKey"],
  ReadonlySet<string>
>();

/** The chat ids any owner's listed row names. */
function listedIds(byKey: ChatRecordRefs["byKey"]): ReadonlySet<string> {
  const held = listedIdsByTable.get(byKey);
  if (held !== undefined) return held;
  const ids = new Set(Object.values(byKey).map((ref) => ref.chatId));
  listedIdsByTable.set(byKey, ids);
  return ids;
}

function holdsChat(state: OpenEpicState, chatId: string): boolean {
  return (
    Object.hasOwn(state.chats.byId, chatId) ||
    listedIds(state.chatRecordRefs.byKey).has(chatId)
  );
}

function noteRemovals(sent: SentBatch, state: OpenEpicState): void {
  for (const [key, { seq }] of Object.entries(state.chatRecordRefs.removedAt)) {
    if (seq > sent.refsSeq) sent.removed.add(key);
  }
}

/** Ends what was settled about each id whose row has arrived. */
function forgetArrived(reader: ChatLookupReader, state: OpenEpicState): void {
  for (const id of [...reader.settled.keys()]) {
    if (holdsChat(state, id)) reader.settled.delete(id);
  }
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
): void {
  settlementSeq += 1;
  reader.settled.set(chatId, { kind, seq: settlementSeq });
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
  if (removedOn(state, chatId, hostId)) return "removed";
  const settled = readerOf(session).settled.get(chatId);
  if (settled !== undefined && settled.seq > since) return settled.kind;
  return readsById(session) ? "unknown" : "removed";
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
 * A value that moves when a verdict may have for a reason the session's chat
 * rows do not show.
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
 * back, and any when the person asks ({@link lookUpChatAgain}).
 */
export function ensureChatsHeld(
  session: ChatLookupSession,
  ids: readonly string[],
  hostId: string,
): () => void {
  const reader = readerOf(session);
  // An address can carry an empty id, and one would refuse the whole request.
  const want: ChatWant = {
    ids: new Set(ids.filter((id) => id.length > 0)),
    hostId,
  };
  reader.wants.add(want);
  schedulePump(reader);
  return () => {
    reader.wants.delete(want);
  };
}

/** Whether nothing held or settled says anything of `id`. */
function needsLookup(reader: ChatLookupReader, id: string): boolean {
  return (
    !reader.settled.has(id) && !holdsChat(reader.session.store.getState(), id)
  );
}

/** The ids wanted that nothing says anything of yet. */
function idsToRead(reader: ChatLookupReader): readonly string[] {
  const state = reader.session.store.getState();
  const ids = [...reader.wants].flatMap((want) =>
    [...want.ids].filter(
      (id) => needsLookup(reader, id) && !removedOn(state, id, want.hostId),
    ),
  );
  return [...new Set(ids)];
}

/** Has a chat the person asks for now read, whatever an earlier read said. */
export function lookUpChatAgain(
  session: ChatLookupSession,
  chatId: string,
): void {
  const reader = readerOf(session);
  if (!reader.settled.delete(chatId)) return;
  schedulePump(reader);
  tell(reader);
}

/**
 * Whether a read by id is about to say something of `chatId`, a chat of the
 * session's own computer: nothing has yet, and the computer can be asked.
 */
export function chatAnswerIsComing(
  session: ChatLookupSession,
  chatId: string,
): boolean {
  return (
    chatLookupVerdict(session, chatId, session.hostId) === "unknown" &&
    senderNow(readerOf(session)) !== null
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
  return new Promise((resolve) => {
    const release = ensureChatsHeld(session, [chatId], session.hostId);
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
 * The session's list answered at `stamp`, with its rows or saying nothing
 * changed. Each time the stamp moves, what a read could not decide and what
 * failed is read once more: a computer that could not say moves its stamp when
 * it can say more.
 */
export function noteChatListAnswered(
  session: ChatLookupSession,
  stamp: RecordListStamp | null,
  withRows: boolean,
): void {
  const reader = readerOf(session);
  if (withRows) reader.listsTaken += 1;
  if (stamp === null) return;
  const position = JSON.stringify([stamp.epoch, stamp.revision]);
  if (reader.listPosition === position) return;
  reader.listPosition = position;
  forgetSettled(reader, ["undecided", "failed"]);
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
  schedulePump(reader);
  return () => {
    reader.senders.splice(reader.senders.indexOf(sender), 1);
    const out = reader.inFlight;
    if (out?.sender !== sender) return;
    out.abort.abort();
    reader.inFlight = null;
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

function pump(reader: ChatLookupReader): void {
  const state = reader.session.store.getState();
  syncAuthority(reader, state);
  if (reader.inFlight !== null) return;
  const ids = idsToRead(reader).slice(0, LIST_CHAT_RECORDS_MAX_IDS);
  if (ids.length === 0) return;
  const sender = senderNow(reader);
  if (sender === null) return;
  const sent: SentBatch = {
    ids,
    sender,
    abort: new AbortController(),
    refsSeq: state.chatRecordRefs.seq,
    removed: new Set(),
    listsTaken: reader.listsTaken,
    listPosition: reader.listPosition,
    connections: reader.connections,
  };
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
 * Takes the answer to `sent`, `null` for none. An id whose row arrived while
 * the read was out keeps that row.
 *
 * What would have had an id read again may itself have come while the read was
 * out, and does not come twice: the stamp moving, the connection coming back.
 * Such an id is left unsettled, so it is read once more for each time.
 */
function settle(
  reader: ChatLookupReader,
  sent: SentBatch,
  answer: ChatRecordRowsAnswer | null,
): void {
  const open = new Set(sent.ids.filter((id) => needsLookup(reader, id)));
  const end = (ids: readonly string[], kind: Settlement): void => {
    for (const id of ids) {
      if (open.has(id)) settleAs(reader, id, kind);
    }
  };
  const stampMoved = reader.listPosition !== sent.listPosition;
  if (answer === null) {
    const reconnected = reader.connections !== sent.connections;
    if (!stampMoved && !reconnected) end(sent.ids, "failed");
  } else {
    end(answer.absent, "absent");
    end(answer.notChat, "notChat");
    if (!stampMoved) end(answer.undecided, "undecided");
    takeRows(
      reader,
      sent,
      answer.chats.filter((row) => open.has(row.chatId)),
    );
  }
  tell(reader);
}

/**
 * Takes the rows a read brought. One the stream removed since the read left is
 * not taken. One a list landed over since then may be older than that list, so
 * it is read once more, and that row is taken whatever lists land: they may
 * land without end, and leaving a chat out does not say it was deleted.
 */
function takeRows(
  reader: ChatLookupReader,
  sent: SentBatch,
  rows: readonly ChatRecordSummaryV116[],
): void {
  const listLanded = reader.listsTaken !== sent.listsTaken;
  const current = rows.filter(
    (row) =>
      !sent.removed.has(
        chatRecordKey(row.ownerUserId, row.originHostId, row.chatId),
      ),
  );
  const taken = current.filter(
    ({ chatId }) => !listLanded || reader.overtaken.has(chatId),
  );
  for (const { chatId } of current) reader.overtaken.add(chatId);
  for (const { chatId } of taken) reader.overtaken.delete(chatId);
  reader.session.store.getState().applyChatRowsReadById(taken);
  for (const { chatId } of taken) {
    // The session refuses a row it holds a newer removal of.
    if (needsLookup(reader, chatId)) settleAs(reader, chatId, "undecided");
  }
}
