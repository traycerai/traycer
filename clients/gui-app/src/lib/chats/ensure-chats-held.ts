import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { StoreApi } from "zustand";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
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
  type ChatRecordSummaryV112,
} from "@traycer/protocol/host/epic/chat-records";
import { hostQueryOptions } from "@/hooks/host/use-host-queries";
import { readHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import {
  readHostReadiness,
  type ReactiveHostReadiness,
} from "@/hooks/host/use-reactive-host-readiness";
import type { HostRpcRegistry } from "@/lib/host";
import { lastingHostRefusal } from "@/lib/host/lasting-host-refusal";
import { useAuthStore } from "@/stores/auth/auth-store";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import type {
  ChatRecordRef,
  ChatRecordRefs,
} from "@/stores/epics/open-epic/chat-record-refs";
import { GUI_PROJECTS_EPIC_DOC_REPLICA } from "@/stores/epics/open-epic/projection-helpers";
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

interface SentBatch {
  readonly ids: readonly string[];
  readonly sender: ChatLookupTransport;
  readonly authority: string;
  readonly absentIdsGeneration: number;
  /** The task's record facts when it left, to tell what changed while it was out. */
  readonly refs: ChatRecordRefs;
  readonly snapshotSequence: number;
  /** The chat ingest counter when it left: a row written after it is newer than the answer. */
  readonly issuedAtSeq: number;
  /**
   * Its ids asked for again while it was out: one whose answer a change
   * overtook is still needed, so it is read again.
   */
  readonly askedAgain: Set<string>;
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
  /**
   * The viewer and epoch the walk state below was built under. A change of
   * either starts it afresh: an edge found under one is not followed under
   * the next.
   */
  walkAuthority: string;
  /**
   * The fewest parent levels any ask put between each id and an id asked for
   * on its own, so a walk resumed from a row it read keeps counting.
   */
  readonly depths: Map<string, number>;
  /**
   * Parents a walk found and has not had a verdict for, at their depth, so
   * one whose read failed is not lost once it may be read again: nothing
   * else asks for a parent only a walk names.
   */
  readonly walkDemand: Map<string, number>;
  /**
   * The ids each walked parent was found above. A parent is asked again only
   * by an ask that names one of them, so a walk ends with what started it.
   */
  readonly walkRoots: Map<string, Set<string>>;
  /** Each record-facts table's rows grouped by chat id, built once per table. */
  readonly refsIndexes: WeakMap<
    ChatRecordRefs["byKey"],
    ReadonlyMap<string, ReadonlyArray<readonly [string, ChatRecordRef]>>
  >;
  inFlight: InFlightRead | null;
  pumpScheduled: boolean;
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
    walkAuthority: "",
    depths: new Map(),
    walkDemand: new Map(),
    walkRoots: new Map(),
    refsIndexes: new WeakMap(),
    inFlight: null,
    pumpScheduled: false,
  };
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

/** `byKey`'s rows by chat id, each group in record-key order. */
function refsIndexOf(
  reader: ChatLookupReader,
  byKey: ChatRecordRefs["byKey"],
): ReadonlyMap<string, ReadonlyArray<readonly [string, ChatRecordRef]>> {
  const held = reader.refsIndexes.get(byKey);
  if (held !== undefined) return held;
  const index = new Map<string, Array<readonly [string, ChatRecordRef]>>();
  for (const [key, ref] of Object.entries(byKey)) {
    const group = index.get(ref.chatId);
    if (group === undefined) index.set(ref.chatId, [[key, ref]]);
    else group.push([key, ref]);
  }
  // Record keys are unique, so no two entries compare equal.
  for (const group of index.values()) {
    group.sort(([a], [b]) => (a < b ? -1 : 1));
  }
  reader.refsIndexes.set(byKey, index);
  return index;
}

/**
 * The record facts about `id` beside the held rows: every owner's listed row
 * of it as stated, its last stream removal, and, while any is listed, the
 * snapshot that listed it. A snapshot that lists the id, a stream change to
 * it and a conversion each move it; a snapshot that lists nothing of it does
 * not.
 */
function refsStampOf(
  reader: ChatLookupReader,
  refs: ChatRecordRefs,
  snapshotSequence: number,
  id: string,
): string {
  const entries = refsIndexOf(reader, refs.byKey).get(id) ?? [];
  const removedAt = Object.hasOwn(refs.removedAt, id)
    ? refs.removedAt[id]
    : null;
  return JSON.stringify([
    entries,
    removedAt,
    entries.length > 0 ? snapshotSequence : null,
  ]);
}

/** What a `notChat` verdict for `id` was given under: who asked, and the id's record facts. */
function notChatEvidence(
  reader: ChatLookupReader,
  state: OpenEpicState,
  id: string,
): string {
  return JSON.stringify([
    authorityOf(state),
    senderKeyOf(reader),
    refsStampOf(
      reader,
      state.chatRecordRefs,
      state.chatRecordSnapshotSequence,
      id,
    ),
  ]);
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
      return settlement.evidence === notChatEvidence(reader, state, id);
    case "failed":
      return (
        settlement.authority === authorityOf(state) &&
        settlement.answerSequence === state.chatRecordListAnswerSequence &&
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
 * Whether a read of `id` could tell this task anything: the id is not held,
 * has no removal fact a read would only restate (an `absent` answer or a
 * retraction), is not on its way and is not settled under the facts as they
 * stand. A delete this app made names one owner and host, so it does not
 * stop a read: the id's visible winner may be another host's chat.
 */
function needsLookup(
  reader: ChatLookupReader,
  state: OpenEpicState,
  id: string,
): boolean {
  if (id.length === 0) return false;
  if (Object.hasOwn(state.chats.byId, id)) return false;
  if (state.absentIds.has(id)) return false;
  if (Object.hasOwn(state.chatRetractions, id)) return false;
  if (reader.queued.has(id)) return false;
  if (reader.inFlight?.sent.ids.includes(id) === true) return false;
  const settlement = reader.settled.get(id);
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
  syncWalkAuthority(reader, store.getState());
  enqueue(reader, [
    ...ids.map((id) => [id, 0] as const),
    ...walkAsks(reader, new Set(ids)),
  ]);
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
  syncWalkAuthority(reader, store.getState());
  enqueue(reader, [
    ...parents.map(({ chatId, parentId }) => {
      const below = reader.depths.get(chatId);
      return [parentId, below === undefined ? 0 : below + 1] as const;
    }),
    ...walkAsks(reader, new Set(parents.map(({ parentId }) => parentId))),
  ]);
}

/** Starts the walk state afresh once the viewer or the list's epoch has changed. */
function syncWalkAuthority(
  reader: ChatLookupReader,
  state: OpenEpicState,
): void {
  const authority = authorityOf(state);
  if (reader.walkAuthority === authority) return;
  reader.walkAuthority = authority;
  reader.depths.clear();
  reader.walkDemand.clear();
  reader.walkRoots.clear();
}

/**
 * The parents walks still owe above any of `asked`, dropping each one held,
 * answered `absent` or retracted.
 */
function walkAsks(
  reader: ChatLookupReader,
  asked: ReadonlySet<string>,
): Array<readonly [string, number]> {
  const state = reader.store.getState();
  const asks: Array<readonly [string, number]> = [];
  for (const [id, depth] of reader.walkDemand) {
    if (
      Object.hasOwn(state.chats.byId, id) ||
      state.absentIds.has(id) ||
      Object.hasOwn(state.chatRetractions, id)
    ) {
      reader.walkDemand.delete(id);
      continue;
    }
    const roots = reader.walkRoots.get(id);
    if (roots !== undefined && [...roots].some((root) => asked.has(root))) {
      asks.push([id, depth]);
    }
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
  for (const [id, depth] of asks) {
    if (depth > CHAT_LOOKUP_PARENT_DEPTH) continue;
    const held = reader.depths.get(id);
    if (held === undefined || depth < held) reader.depths.set(id, depth);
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
  if (reader.inFlight !== null || reader.queued.size === 0) return;
  const transport = sendingTransport(reader);
  if (transport === null) return;
  const state = reader.store.getState();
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
  if (!served) {
    reader.queued.clear();
    return;
  }
  // Each queued id again, as the task stands now: one held or settled since
  // it was queued leaves the queue.
  const waiting = [...reader.queued];
  reader.queued.clear();
  const ids: string[] = [];
  for (const id of waiting) {
    if (!needsLookup(reader, state, id)) continue;
    if (ids.length < LIST_CHAT_RECORDS_MAX_IDS) ids.push(id);
    else reader.queued.add(id);
  }
  if (ids.length === 0) return;
  send(reader, transport, readiness, ids.sort());
}

function send(
  reader: ChatLookupReader,
  transport: ChatLookupTransport,
  readiness: ReactiveHostReadiness,
  ids: readonly string[],
): void {
  const state = reader.store.getState();
  const sent: SentBatch = {
    ids,
    sender: transport,
    authority: authorityOf(state),
    absentIdsGeneration: state.absentIdsGeneration,
    refs: state.chatRecordRefs,
    snapshotSequence: state.chatRecordSnapshotSequence,
    issuedAtSeq: state.chatIngestSeq,
    askedAgain: new Set(),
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
      },
      requiredHostMethodVersion: () => LOOKUP_FLOOR,
      mapResponse: ({ response }) => response,
    },
    {
      method: METHOD,
      params: {
        epicId: state.epicId,
        hasDocReplica: GUI_PROJECTS_EPIC_DOC_REPLICA,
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
    state.chatListCoverage !== "whole" &&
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
  if (!current) requeue(reader, sent.ids);
  schedulePump(reader);
  return current;
}

function requeue(reader: ChatLookupReader, ids: readonly string[]): void {
  const state = reader.store.getState();
  if (state.chatListCoverage === "whole") return;
  for (const id of ids) {
    if (needsLookup(reader, state, id)) reader.queued.add(id);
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
  // A stream write or a snapshot that named an id while the read was out is
  // newer than the read's answer for it: neither a row nor a verdict is kept.
  // The id is read again if it was asked for again while out and is still
  // unknown.
  const overtaken = new Set(
    sent.ids.filter(
      (id) =>
        (sent.refs !== state.chatRecordRefs ||
          sent.snapshotSequence !== state.chatRecordSnapshotSequence) &&
        refsStampOf(reader, sent.refs, sent.snapshotSequence, id) !==
          refsStampOf(
            reader,
            state.chatRecordRefs,
            state.chatRecordSnapshotSequence,
            id,
          ),
    ),
  );
  const rows = answer.chats.filter((row) => !overtaken.has(row.chatId));
  state.applyLookedUpChatRows(rows, sent.sender.viewerUserId, sent.issuedAtSeq);
  for (const row of rows) {
    reader.settled.set(row.chatId, {
      kind: "row",
      authority: sent.authority,
      snapshotSequence: state.chatRecordSnapshotSequence,
    });
    reader.walkDemand.delete(row.chatId);
  }
  state.recordAbsentChatIds(
    answer.absent.filter((id) => !overtaken.has(id)),
    sent.absentIdsGeneration,
  );
  for (const id of answer.notChat ?? []) {
    if (overtaken.has(id)) continue;
    reader.settled.set(id, {
      kind: "notChat",
      evidence: notChatEvidence(reader, state, id),
    });
    reader.walkDemand.delete(id);
  }
  walkParents(reader, rows);
  requeue(
    reader,
    [...overtaken].filter((id) => sent.askedAgain.has(id)),
  );
}

/**
 * Asks for the parents `rows` name that the task does not hold, until a held
 * row, a root, an id already answered (a cycle), one the viewer may not see,
 * or the depth bound. Each is owed until it gets a verdict.
 */
function walkParents(
  reader: ChatLookupReader,
  rows: readonly ChatRecordSummaryV112[],
): void {
  const state = reader.store.getState();
  syncWalkAuthority(reader, state);
  const parents: Array<readonly [string, number]> = [];
  for (const row of rows) {
    const depth = (reader.depths.get(row.chatId) ?? 0) + 1;
    if (depth > CHAT_LOOKUP_PARENT_DEPTH) continue;
    for (const parent of [row.threadOf ?? null, row.parentChatId]) {
      if (
        parent === null ||
        Object.hasOwn(state.artifacts.byId, parent) ||
        Object.hasOwn(state.deletedArtifacts.byId, parent)
      ) {
        continue;
      }
      parents.push([parent, depth]);
      addWalkRoots(reader, parent, row.chatId);
      const owed = reader.walkDemand.get(parent);
      if (owed === undefined || depth < owed) {
        reader.walkDemand.set(parent, depth);
      }
    }
  }
  enqueue(reader, parents);
}

/** Records that `parent` was found above `child`, and so above every id `child` was. */
function addWalkRoots(
  reader: ChatLookupReader,
  parent: string,
  child: string,
): void {
  let roots = reader.walkRoots.get(parent);
  if (roots === undefined) {
    roots = new Set();
    reader.walkRoots.set(parent, roots);
  }
  roots.add(child);
  for (const root of reader.walkRoots.get(child) ?? []) roots.add(root);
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
  const settlement: Settlement = lasting
    ? {
        kind: "refused",
        authority: sent.authority,
        sender: senderKeyOf(reader),
      }
    : {
        kind: "failed",
        authority: sent.authority,
        answerSequence: state.chatRecordListAnswerSequence,
        sender: senderKeyOf(reader),
      };
  for (const id of sent.ids) reader.settled.set(id, settlement);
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
    requeue(reader, out.sent.ids);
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
