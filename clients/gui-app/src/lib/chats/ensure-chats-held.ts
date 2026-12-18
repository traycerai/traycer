import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { StoreApi } from "zustand";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type {
  HostRpcError,
  RequiredHostMethodVersion,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { jitteredBackoffFor } from "@traycer/protocol/host-transport/backoff";
import {
  CHAT_RECORD_SELECT_LIST_MINOR,
  LIST_CHAT_RECORDS_MAX_IDS,
  rowsAnswerForIds,
} from "@traycer/protocol/host/epic/chat-records";
import { hostQueryOptions } from "@/hooks/host/use-host-queries";
import { readHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import {
  readHostReadiness,
  type ReactiveHostReadiness,
} from "@/hooks/host/use-reactive-host-readiness";
import type { HostRpcRegistry } from "@/lib/host";
import { lastingHostRefusal } from "@/lib/host/lasting-host-refusal";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import type { ChatRecordRefs } from "@/stores/epics/open-epic/chat-record-refs";
import { GUI_PROJECTS_EPIC_DOC_REPLICA } from "@/stores/epics/open-epic/projection-helpers";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

const METHOD = "epic.listChatRecords";

const LOOKUP_FLOOR: RequiredHostMethodVersion = {
  method: METHOD,
  version: { major: 1, minor: CHAT_RECORD_SELECT_LIST_MINOR },
};

/** How many parent levels a read follows from a row it answered. */
export const CHAT_LOOKUP_PARENT_DEPTH = 8;

const RETRY_INITIAL_MS = 1_000;
const RETRY_MAX_MS = 30_000;

const LOOKUP_QUERY_OPTIONS = {
  // Not again what meets the same answer: a peer without the select, a
  // request it rejects, and a lasting refusal, which access handling owns.
  retry: (failureCount: number, error: HostRpcError) =>
    failureCount < 2 &&
    !isUnservedMethodCode(error.code) &&
    error.code !== "DOWNGRADE_UNSUPPORTED" &&
    error.code !== "E_INVALID_ARGUMENT" &&
    lastingHostRefusal(error) === null,
  retryDelay: (attempt: number) =>
    jitteredBackoffFor(attempt, RETRY_INITIAL_MS, RETRY_MAX_MS, Math.random),
  staleTime: 0,
  gcTime: 0,
  refetchOnWindowFocus: false,
} as const;

/** What a task's mounted session sends its reads by id with. */
export interface ChatLookupTransport {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly queryClient: QueryClient;
  readonly servedByCloud: boolean;
  readonly viewerUserId: string;
}

/**
 * Why an id is not read again. Each holds while the facts it names stand:
 *  - `row`: a row was answered and is on its way into the record table, until
 *    a later snapshot, which may drop it again;
 *  - `notChat`: the id's visible winner is not a chat, until a row or a stream
 *    change for the id;
 *  - `failed`: its read failed, until the list next answers.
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
    };

interface SentBatch {
  readonly ids: readonly string[];
  /** How many parent levels each id is from a read a caller asked for. */
  readonly depths: ReadonlyMap<string, number>;
  readonly authority: string;
  readonly absentIdsGeneration: number;
  readonly viewerUserId: string;
  readonly queryKey: QueryKey;
}

interface ChatLookupReader {
  readonly store: StoreApi<OpenEpicState>;
  readonly transports: ChatLookupTransport[];
  /** Ids waiting for the next request, with their parent depth. */
  readonly queued: Map<string, number>;
  readonly settled: Map<string, Settlement>;
  inFlight: SentBatch | null;
  pumpScheduled: boolean;
}

const readersByStore = new WeakMap<StoreApi<OpenEpicState>, ChatLookupReader>();

function readerOf(store: StoreApi<OpenEpicState>): ChatLookupReader {
  const held = readersByStore.get(store);
  if (held !== undefined) return held;
  const reader: ChatLookupReader = {
    store,
    transports: [],
    queued: new Map(),
    settled: new Map(),
    inFlight: null,
    pumpScheduled: false,
  };
  readersByStore.set(store, reader);
  return reader;
}

/**
 * The viewer and the list's epoch an answer is read under. A re-pointed
 * session is another store, so another reader.
 */
function authorityOf(state: OpenEpicState): string {
  return `${String(currentViewerGeneration())}:${String(state.absentIdsGeneration)}`;
}

/**
 * The record facts about `id` beside the held rows: every owner's listed row
 * of it, with the stream write that last stated it, and its last stream
 * removal. A snapshot that lists the id, a stream change to it and a
 * conversion each move it; a snapshot that restates nothing about it does not.
 */
function refsStampOf(refs: ChatRecordRefs, id: string): string {
  const entries = Object.entries(refs.byKey)
    .filter(([, ref]) => ref.chatId === id)
    .map(
      ([key, ref]) =>
        `${key}:${ref.deltaSeq === null ? "s" : String(ref.deltaSeq)}:${ref.pendingMove ? "m" : ""}`,
    )
    .sort();
  const removedAt = Object.hasOwn(refs.removedAt, id)
    ? String(refs.removedAt[id])
    : "";
  return `${entries.join(",")}|${removedAt}`;
}

function notChatEvidence(state: OpenEpicState, id: string): string {
  return `${authorityOf(state)}|${refsStampOf(state.chatRecordRefs, id)}`;
}

function settlementHolds(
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
      return settlement.evidence === notChatEvidence(state, id);
    case "failed":
      return (
        settlement.authority === authorityOf(state) &&
        settlement.answerSequence === state.chatRecordListAnswerSequence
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
  if (reader.inFlight?.ids.includes(id) === true) return false;
  const settlement = reader.settled.get(id);
  if (settlement === undefined) return true;
  if (settlementHolds(settlement, state, id)) return false;
  reader.settled.delete(id);
  return true;
}

function servesLookups(readiness: ReactiveHostReadiness): boolean | null {
  const version = readHostMethodSchemaVersion(readiness.hostId, METHOD);
  if (version === null) return null;
  return version.major > 1 || version.minor >= CHAT_RECORD_SELECT_LIST_MINOR;
}

/**
 * Reads by id each of `ids` the task does not hold and knows nothing final
 * about, so a reader that needs an archived chat gets its row. Under `whole`
 * coverage the list holds every chat of the task, and nothing is read.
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
  enqueue(readerOf(store), ids, 0);
}

function enqueue(
  reader: ChatLookupReader,
  ids: readonly string[],
  depth: number,
): void {
  const state = reader.store.getState();
  if (state.chatListCoverage === "whole") return;
  let added = false;
  for (const id of ids) {
    if (!needsLookup(reader, state, id)) continue;
    reader.queued.set(id, depth);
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

function pump(reader: ChatLookupReader): void {
  if (reader.inFlight !== null || reader.queued.size === 0) return;
  const transport = reader.transports.at(-1);
  if (transport === undefined) return;
  const state = reader.store.getState();
  if (state.chatListCoverage === "whole") {
    reader.queued.clear();
    return;
  }
  const readiness = readHostReadiness(transport.client);
  if (transport.client === null || !readiness.canExecute) return;
  if (transport.viewerUserId.length === 0) return;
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
  const depths = new Map<string, number>();
  for (const [id, depth] of waiting) {
    if (!needsLookup(reader, state, id)) continue;
    if (depths.size < LIST_CHAT_RECORDS_MAX_IDS) depths.set(id, depth);
    else reader.queued.set(id, depth);
  }
  if (depths.size === 0) return;
  send(reader, transport, readiness, depths);
}

function send(
  reader: ChatLookupReader,
  transport: ChatLookupTransport,
  readiness: ReactiveHostReadiness,
  depths: ReadonlyMap<string, number>,
): void {
  const state = reader.store.getState();
  const ids = [...depths.keys()].sort();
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
      options: LOOKUP_QUERY_OPTIONS,
      requiredHostMethodVersion: () => LOOKUP_FLOOR,
      mapResponse: ({ response }) => response,
    },
    {
      method: METHOD,
      params: {
        epicId: state.epicId,
        hasDocReplica: GUI_PROJECTS_EPIC_DOC_REPLICA,
        knownRevision: null,
        select: { kind: "ids", ids },
      },
    },
    { readiness, servedByCloud: transport.servedByCloud },
    transport.queryClient,
  );
  const sent: SentBatch = {
    ids,
    depths,
    authority: authorityOf(state),
    absentIdsGeneration: state.absentIdsGeneration,
    viewerUserId: transport.viewerUserId,
    queryKey: options.queryKey,
  };
  reader.inFlight = sent;
  transport.queryClient.fetchQuery(options).then(
    (response) => {
      settle(reader, sent, response);
    },
    () => {
      if (current(reader, sent)) markFailed(reader, sent);
    },
  );
}

/** Whether `sent` still belongs to the reader and the facts it left under. */
function current(reader: ChatLookupReader, sent: SentBatch): boolean {
  if (reader.inFlight !== sent) return false;
  reader.inFlight = null;
  schedulePump(reader);
  const state = reader.store.getState();
  return (
    reader.transports.length > 0 &&
    state.chatListCoverage !== "whole" &&
    sent.authority === authorityOf(state)
  );
}

function settle(
  reader: ChatLookupReader,
  sent: SentBatch,
  response: unknown,
): void {
  // An answer under another viewer, epoch or session is dropped whole. Its
  // ids are read again when a caller next asks for them.
  if (!current(reader, sent)) return;
  const answer = rowsAnswerForIds(sent.ids, response);
  if (answer === null) {
    markFailed(reader, sent);
    return;
  }
  const state = reader.store.getState();
  state.applyLookedUpChatRows(answer.chats, sent.viewerUserId);
  for (const row of answer.chats) {
    reader.settled.set(row.chatId, {
      kind: "row",
      authority: sent.authority,
      snapshotSequence: state.chatRecordSnapshotSequence,
    });
  }
  state.recordAbsentChatIds(answer.absent, sent.absentIdsGeneration);
  for (const id of answer.notChat ?? []) {
    reader.settled.set(id, {
      kind: "notChat",
      evidence: notChatEvidence(state, id),
    });
  }
  // The parents a row names that the task does not hold, until a held row, a
  // root, an id already answered (a cycle) or one the viewer may not see.
  for (const row of answer.chats) {
    const depth = (sent.depths.get(row.chatId) ?? 0) + 1;
    if (depth > CHAT_LOOKUP_PARENT_DEPTH) continue;
    const parents = [row.threadOf ?? null, row.parentChatId].filter(
      (parent): parent is string =>
        parent !== null &&
        !Object.hasOwn(state.artifacts.byId, parent) &&
        !Object.hasOwn(state.deletedArtifacts.byId, parent),
    );
    enqueue(reader, parents, depth);
  }
}

/**
 * A failed read, or an answer that is not exactly one verdict per id asked:
 * the ids stay unknown, with no row and no fact. Asked again once the list
 * answers again; never split, and never answered by a read of the whole list.
 */
function markFailed(reader: ChatLookupReader, sent: SentBatch): void {
  const state = reader.store.getState();
  for (const id of sent.ids) {
    reader.settled.set(id, {
      kind: "failed",
      authority: sent.authority,
      answerSequence: state.chatRecordListAnswerSequence,
    });
  }
}

/**
 * Lets the task's reads by id leave through `transport` while it is attached.
 * The latest attached transport sends; when none is left, a read still out is
 * cancelled, and the queue waits for the next.
 */
export function attachChatLookupTransport(
  store: StoreApi<OpenEpicState>,
  transport: ChatLookupTransport,
): () => void {
  const reader = readerOf(store);
  reader.transports.push(transport);
  schedulePump(reader);
  return () => {
    const index = reader.transports.indexOf(transport);
    if (index !== -1) reader.transports.splice(index, 1);
    // A re-render detaches and attaches again in one commit: only a reader
    // still without a transport after it lets its read go.
    queueMicrotask(() => {
      const sent = reader.inFlight;
      if (reader.transports.length > 0 || sent === null) return;
      reader.inFlight = null;
      void transport.queryClient.cancelQueries({ queryKey: sent.queryKey });
    });
  };
}

/** Asks the task's reader to send what it holds, for a change it cannot see. */
export function resumeChatLookups(store: StoreApi<OpenEpicState>): void {
  schedulePump(readerOf(store));
}
