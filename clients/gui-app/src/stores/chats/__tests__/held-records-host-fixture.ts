import { expect } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/schemas";
import type {
  ChatLoadRangeRequest,
  ChatTranscriptDerived,
  ChatIndexChange,
  TranscriptOmittedRecord,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import {
  buildTranscriptRecordLookup,
  sliceTranscriptRange,
  sliceTranscriptTail,
  TRANSCRIPT_RANGE_MAX_BYTES,
  TRANSCRIPT_TAIL_MAX_BYTES,
  type TranscriptRecordLookup,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import {
  projectTranscriptRows,
  type TranscriptRowDescriptor,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { ChatEvent } from "@traycer/protocol/persistence/epic/chat-events";
import { CHAT_SUBSCRIBE_HELD_RECORDS_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-held-records";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import type { OrdinalRange } from "@/stores/chats/transcript-window";

export const EPIC_ID = "epic-viewport";
export const CHAT_ID = "chat-viewport";
export const OWNER_ID = "owner-viewport";

const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
};

export function userMessage(messageId: string, timestamp: number): Message {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: OWNER_ID },
    message: { kind: "user", content: CONTENT, browserAnnotations: [] },
    timestamp,
    sessionAnchor: null,
  };
}

export function snapshot(input: {
  readonly rowCount: number;
  readonly tailFromOrdinal: number;
  readonly tailMessages: readonly Message[];
}): Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0] {
  const derived: ChatTranscriptDerived = {
    latestAssistantUsage: null,
    pinnedTodo: null,
    pinnedTaskTodoItems: [],
    latestForkableAssistantMessageId: null,
    restorableSetupInterruption: null,
    interviewAnswerability: [],
    latestAssistantAuthFailureTurnKey: null,
    setupCardWindows: [],
  };
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      chat: {
        id: CHAT_ID,
        parentId: null,
        userId: OWNER_ID,
        hostId: "host-viewport",
        title: "Viewport hydration",
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: null,
        archivedAt: null,
        activeSessionChain: null,
        claudePendingWakes: [],
        pinnedUserProviderHandle: null,
      },
      access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      pendingRequests: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChangeCount: 0,
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
      transcriptEpoch: 1,
      rowCount: input.rowCount,
      indexRevision: null,
      tail: {
        fromOrdinal: input.tailFromOrdinal,
        messages: [...input.tailMessages],
        events: [],
      },
      derived,
    },
  };
}

export function indexChanged(input: {
  readonly epoch: number;
  readonly rowCount: number;
  readonly indexRevision: number;
  readonly changes: readonly ChatIndexChange[];
}): Parameters<ChatStreamCallbacks["onIndexChanged"]>[0] {
  return {
    kind: "indexChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    epoch: input.epoch,
    rowCount: input.rowCount,
    indexRevision: input.indexRevision,
    changes: [...input.changes],
  };
}

export const OLD_TURN = "t-old";
const NEW_TURN = "t-new";

const AGENT_SENDER = {
  type: "agent",
  harnessId: "claude",
  agentId: "agent-1",
  displayName: "Bot",
  reply: { expectsReply: false },
  inReplyTo: null,
} as const;

type TurnBlock = Extract<Message, { role: "assistant" }>["blocks"][number];

/** The block id of the question `hostTranscript("interview", …)` ends its turn with. */
export const PENDING_QUESTION = "question";

function pendingQuestion(): TurnBlock {
  return {
    type: "interview",
    blockId: PENDING_QUESTION,
    status: "streaming",
    timestamp: 17,
    toolName: "AskUserQuestion",
    title: null,
    description: null,
    questions: [
      {
        questionId: null,
        question: "Which database?",
        header: null,
        options: [],
        multiSelect: false,
        allowsCustomAnswer: null,
      },
    ],
    answers: [],
    error: null,
    metadata: null,
    outcome: null,
    draftAnswers: [],
    settlement: null,
    diagnostics: [],
    delivery: null,
    settlementExtensions: {},
  };
}

function completedText(blockId: string, text: string): TurnBlock {
  return {
    type: "text",
    blockId,
    status: "completed",
    timestamp: 11,
    text,
    providerNotice: null,
  };
}

function todoList(blockId: string): TurnBlock {
  return {
    type: "todo",
    blockId,
    status: "completed",
    timestamp: 11,
    items: [],
  };
}

function steerTo(messageId: string, timestamp: number): TurnBlock {
  return {
    type: "steer",
    blockId: `steer-${messageId}`,
    status: "completed",
    timestamp,
    queueItemId: `queue-${messageId}`,
    messageId,
    content: { type: "doc" },
    mode: "safe_point",
    sender: AGENT_SENDER,
  };
}

function steeredMessage(
  messageId: string,
  timestamp: number,
  text: string,
): Message {
  return {
    role: "user",
    messageId,
    sender: AGENT_SENDER,
    message: {
      kind: "agent",
      content: { type: "text", text },
      fromAgentId: "agent-1",
      senderTitle: null,
      senderHarnessId: null,
      reply: { expectsReply: false },
    },
    timestamp,
    sessionAnchor: null,
  };
}

export function turnRecord(input: {
  readonly messageId: string;
  readonly turnId: string;
  readonly startedAt: number;
  readonly blocks: readonly TurnBlock[];
  readonly imageState: "resolved" | "consent-required" | null;
}): Message {
  const image = {
    source: "figure.png",
    canonicalSource: "figure.png",
    width: 10,
    height: 10,
  };
  return {
    role: "assistant",
    messageId: input.messageId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude-sonnet-4",
      displayName: "Claude Sonnet 4",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [...input.blocks],
    startedAt: input.startedAt,
    timestamp: input.startedAt + 9,
    turnId: input.turnId,
    blocksVersion: 1,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions:
      input.imageState === null
        ? []
        : [
            input.imageState === "resolved"
              ? {
                  ...image,
                  state: "resolved",
                  attachmentHash: "a".repeat(64),
                  mediaType: "image/png",
                }
              : {
                  ...image,
                  state: "consent-required",
                  attachmentHash: null,
                  mediaType: null,
                },
          ],
  };
}

/** What the host holds for the chat, and what it answers a `loadRange` with. */
export interface HostTranscript {
  readonly rows: readonly TranscriptRowDescriptor[];
  readonly entries: readonly RowSkeletonEntry[];
  readonly lookup: TranscriptRecordLookup;
}

/**
 * Which part of the settled turn the host has really changed; `steer-run`
 * changes nothing and puts its three steers back to back.
 */
type TurnEdit =
  | "none"
  | "slice"
  | "steer"
  | "image"
  | "steer-run"
  | "interview";

/** A turn the host serves whole for any of its rows. */
export const OVER_ONE_FRAME = TRANSCRIPT_RANGE_MAX_BYTES + 4096;
/** A turn over twice the window's budget, and over the record cache's. */
export const TWENTY_MB = 20 * 1000 * 1000;

/**
 * A chat whose ordinals 11-17 are ONE settled, steered turn whose records
 * total more than `headBytes` - the turn a range answers whole for any one of
 * its rows - and whose last row is a turn still streaming.
 *
 * Ordinals: 0-9 user rows, 10 the old prompt, 11 slice 0, 12 steer, 13 slice 1,
 * 14 steer, 15 slice 2, 16 steer, 17 slice 3, 18-42 user rows, 43 the new
 * prompt, 44 the streaming turn. The rows after the turn keep it outside the
 * eager tail an empty bootstrap asks for. With `steer-run`, 12-14 are the
 * steers, 15 the last slice and every later ordinal two lower.
 */
export function hostTranscript(
  edit: TurnEdit,
  headBytes: number,
): HostTranscript {
  return hostTranscriptWithEvents(edit, headBytes, 0);
}

/**
 * As {@link hostTranscript}, with `eventCount` events decorating the settled
 * turn: served with its rows, drawn as none of their own.
 */
export function hostTranscriptWithEvents(
  edit: TurnEdit,
  headBytes: number,
  eventCount: number,
): HostTranscript {
  const messages: Message[] = [];
  for (let ordinal = 0; ordinal < 10; ordinal += 1)
    messages.push(userMessage(`u-${ordinal}`, ordinal));
  messages.push(userMessage("old-prompt", 10));
  messages.push(steeredMessage("s-1", 12, "first"));
  messages.push(
    steeredMessage("s-2", 14, edit === "steer" ? "second, edited" : "second"),
  );
  messages.push(steeredMessage("s-3", 16, "third"));
  messages.push(
    turnRecord({
      messageId: "old-turn",
      turnId: OLD_TURN,
      startedAt: 11,
      imageState: edit === "image" ? "resolved" : "consent-required",
      blocks: [
        completedText("head", `![figure](figure.png)${"x".repeat(headBytes)}`),
        ...(edit === "steer-run"
          ? [steerTo("s-1", 12), steerTo("s-2", 14), steerTo("s-3", 16)]
          : [
              steerTo("s-1", 12),
              completedText("mid-1", edit === "slice" ? "one, edited" : "one"),
              steerTo("s-2", 14),
              completedText("mid-2", "two"),
              steerTo("s-3", 16),
            ]),
        completedText("end", "three"),
        ...(edit === "interview" ? [pendingQuestion()] : []),
      ],
    }),
  );
  for (let ordinal = 21; ordinal < 46; ordinal += 1)
    messages.push(userMessage(`u-${ordinal}`, ordinal));
  messages.push(userMessage("new-prompt", 50));
  messages.push(
    turnRecord({
      messageId: "new-turn",
      turnId: NEW_TURN,
      startedAt: 51,
      imageState: null,
      blocks: [
        {
          type: "text",
          blockId: "live",
          status: "streaming",
          timestamp: 51,
          text: "streaming",
          providerNotice: null,
        },
      ],
    }),
  );
  const events: ChatEvent[] = Array.from({ length: eventCount }, (_, at) => ({
    eventId: `old-event-${at}`,
    type: "checkpoint.captured",
    timestamp: 17,
    clientActionId: null,
    actor: null,
    message: null,
    turnId: OLD_TURN,
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: null,
  }));
  // Index digests encode each record, key order included, and a client parses
  // a frame's records into the schema's key order. Records here are in that
  // order, so the digests the index carries match the client's copies.
  const records = messages.map((message) => messageSchema.parse(message));
  const input = {
    messages: records,
    events,
    activeTurnId: NEW_TURN,
    chatId: CHAT_ID,
  };
  return {
    rows: projectTranscriptRows(input),
    entries: buildRowSkeleton(input, () => "", null),
    lookup: buildTranscriptRecordLookup(records, events),
  };
}

/** The rows of the running turn in {@link runningTurnTranscript}. */
export const RUNNING_TURN_ROWS: OrdinalRange = {
  fromOrdinal: 41,
  toOrdinal: 54,
};

/**
 * A chat of 54 rows that ends in ONE running turn, whose records total more than
 * a range answers: a slice at every odd ordinal from 41 to 53, and a message
 * steered into the turn at every even one between. The steer at 44 has no
 * message record of its own. Rows 0-39 are the person's, and 40 is the prompt.
 * A slice whose ordinal is in `todoLists` holds nothing but a to-do list.
 */
export function runningTurnTranscript(
  todoLists: readonly number[],
): HostTranscript {
  return runningTurnOfSize(todoLists, OVER_ONE_FRAME);
}

export function runningTurnOfSize(
  todoLists: readonly number[],
  headLength: number,
): HostTranscript {
  const messages = Array.from({ length: 40 }, (_, at) =>
    userMessage(`u-${at}`, at),
  );
  messages.push(userMessage("new-prompt", 50));
  const blocks = [completedText("head", "x".repeat(headLength))];
  for (let steer = 1; steer <= 6; steer += 1) {
    const id = `s-${steer}`;
    if (steer !== 2) messages.push(steeredMessage(id, 50 + 2 * steer, id));
    blocks.push(
      steerTo(id, 50 + 2 * steer),
      todoLists.includes(RUNNING_TURN_ROWS.fromOrdinal + 2 * steer)
        ? todoList(`after-${id}`)
        : completedText(`after-${id}`, id),
    );
  }
  messages.push(
    turnRecord({
      messageId: "new-turn",
      turnId: NEW_TURN,
      startedAt: 51,
      imageState: null,
      blocks,
    }),
  );
  const records = messages.map((message) => messageSchema.parse(message));
  const input = {
    messages: records,
    events: [],
    activeTurnId: NEW_TURN,
    chatId: CHAT_ID,
  };
  return {
    rows: projectTranscriptRows(input),
    entries: buildRowSkeleton(input, () => "", null),
    lookup: buildTranscriptRecordLookup(records, []),
  };
}

export const OLD_TURN_ROWS: OrdinalRange = { fromOrdinal: 11, toOrdinal: 18 };
export const SAVED_ROW = 13;

export function runningActiveTurn(): NonNullable<
  Parameters<
    ChatStreamCallbacks["onWindowedSnapshot"]
  >[0]["snapshot"]["activeTurn"]
> {
  return {
    agentMode: "regular",
    sameTurnSteeringSupported: false,
    turnId: NEW_TURN,
    status: "running",
    harnessId: "claude",
    model: "claude-sonnet",
    profileId: null,
    userMessageId: "new-prompt",
    startedAt: 51,
    updatedAt: 51,
    reasoningEffort: null,
    serviceTier: null,
  };
}

/** The host's snapshot of `host` at `epoch`, with the streaming turn running. */
export function hostSnapshot(
  host: HostTranscript,
  epoch: number,
): Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0] {
  const tail = sliceTranscriptTail(
    host.rows,
    host.lookup,
    TRANSCRIPT_TAIL_MAX_BYTES,
    null,
  );
  const base = snapshot({
    rowCount: host.rows.length,
    tailFromOrdinal: tail.fromOrdinal,
    tailMessages: tail.messages,
  });
  return {
    ...base,
    snapshot: {
      ...base.snapshot,
      runStatus: "running",
      activeTurn: runningActiveTurn(),
      transcriptEpoch: epoch,
      tail: {
        fromOrdinal: tail.fromOrdinal,
        rowIds: [...tail.rowIds],
        messages: [...tail.messages],
        events: [...tail.events],
        rowContext: tail.rowContext,
      },
    },
  };
}

/** The host's index for `[fromOrdinal, toOrdinal)` at `epoch`. */
export function hostSkeleton(
  host: HostTranscript,
  epoch: number,
  range: OrdinalRange,
): Parameters<ChatStreamCallbacks["onSkeletonChunk"]>[0] {
  return {
    kind: "skeletonChunk",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    chunk: {
      epoch,
      fromOrdinal: range.fromOrdinal,
      entries: host.entries.slice(range.fromOrdinal, range.toOrdinal),
      isFinal: range.toOrdinal === host.entries.length,
    },
  };
}

/** The host's answer to `request`, sliced exactly as the host slices it. */
export function hostAnswer(
  host: HostTranscript,
  request: ChatLoadRangeRequest,
  epoch: number,
): Parameters<ChatStreamCallbacks["onRange"]>[0] {
  const slice = sliceTranscriptRange(
    host.rows,
    host.lookup,
    {
      fromOrdinal: request.fromOrdinal,
      toOrdinal: request.toOrdinal,
      maxBytes: request.maxBytes,
    },
    null,
  );
  return {
    kind: "range",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    range: {
      requestId: request.requestId,
      epoch,
      fromOrdinal: slice.fromOrdinal,
      rowIds: [...slice.rowIds],
      incompleteRowIds: [...slice.incompleteRowIds],
      messages: [...slice.messages],
      events: [...slice.events],
      rowContext: slice.rowContext,
      reachedStart: slice.reachedStart,
      reachedEnd: slice.reachedEnd,
      truncatedAtOrdinal: slice.truncatedAtOrdinal,
    },
  };
}

/** The streaming turn's index echo: its row rewritten in place. */
export function streamingEcho(
  host: HostTranscript,
  input: { readonly indexRevision: number; readonly rowCount: number },
): Parameters<ChatStreamCallbacks["onIndexChanged"]>[0] {
  const { indexRevision, rowCount } = input;
  const ordinal = host.entries.length - 1;
  return indexChanged({
    epoch: 1,
    rowCount,
    indexRevision,
    changes: [
      {
        type: "updated",
        entries: [
          {
            ordinal,
            entry: {
              ...host.entries[ordinal],
              bodyDigest: `streaming-${indexRevision}`,
            },
          },
        ],
      },
    ],
  });
}

/** What the held-record sequences need of a harness, whatever carries the frames. */
export interface HeldRecordsPort {
  readonly handle: ChatSessionStoreHandle;
  /** Every `loadRange` the client has sent, oldest first. */
  requests(): readonly ChatLoadRangeRequest[];
  deliverSnapshot(
    frame: Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0],
  ): void;
  deliverSkeleton(
    frame: Parameters<ChatStreamCallbacks["onSkeletonChunk"]>[0],
  ): void;
  deliverIndexChanged(
    frame: Parameters<ChatStreamCallbacks["onIndexChanged"]>[0],
  ): void;
  deliverRange(frame: Parameters<ChatStreamCallbacks["onRange"]>[0]): void;
}

/** Requests that ask for any row of the settled turn. */
export function oldTurnRequests(
  harness: HeldRecordsPort,
): readonly ChatLoadRangeRequest[] {
  return harness
    .requests()
    .filter(
      (request) =>
        request.fromOrdinal < OLD_TURN_ROWS.toOrdinal &&
        request.toOrdinal >= OLD_TURN_ROWS.fromOrdinal,
    );
}

/** The old turn's record the row at `ordinal` renders from, if it is seated. */
export function seatedOldTurn(
  harness: HeldRecordsPort,
  ordinal: number,
): unknown {
  const { spans, records } = harness.handle.store.getState().transcriptWindow;
  const seated = spans.some(
    (span) =>
      span.fromOrdinal <= ordinal &&
      span.fromOrdinal + span.rowIds.length > ordinal &&
      span.messageIds.includes("old-turn"),
  );
  return seated ? records.messages.get("old-turn")?.record : undefined;
}

/** Open the chat at its saved row while the new turn streams. */
export function openAtSavedRow(
  harness: HeldRecordsPort,
  host: HostTranscript,
): ChatLoadRangeRequest {
  harness.deliverSnapshot(hostSnapshot(host, 1));
  harness.deliverSkeleton(
    hostSkeleton(host, 1, { fromOrdinal: 0, toOrdinal: host.rows.length }),
  );
  harness.handle.store.getState().holdTranscriptOrdinal(SAVED_ROW);
  harness.handle.store
    .getState()
    .reportVisibleTranscriptRange({ fromOrdinal: 12, toOrdinal: 16 });
  harness.deliverIndexChanged(
    streamingEcho(host, { indexRevision: 1, rowCount: host.rows.length }),
  );
  expect(oldTurnRequests(harness)).toHaveLength(1);
  const request = oldTurnRequests(harness)[0];
  expect(request).toMatchObject({
    fromOrdinal: SAVED_ROW,
    toOrdinal: SAVED_ROW,
  });
  return request;
}

/** A `reindexed` moving the chat to `epoch`, as a steer in the new turn does. */
export function reindexTo(
  harness: HeldRecordsPort,
  host: HostTranscript,
  epoch: number,
): void {
  harness.deliverIndexChanged(
    indexChanged({
      epoch,
      rowCount: host.rows.length,
      indexRevision: epoch,
      changes: [{ type: "reindexed" }],
    }),
  );
}

/**
 * The resnapshot's answer at `epoch`: the bootstrap, then the index in two
 * chunks cut at `split` - by bytes on the host, so not at a turn boundary.
 */
export function rebuildAt(
  harness: HeldRecordsPort,
  host: HostTranscript,
  epoch: number,
  split: number,
): void {
  harness.deliverSnapshot(hostSnapshot(host, epoch));
  harness.deliverSkeleton(
    hostSkeleton(host, epoch, { fromOrdinal: 0, toOrdinal: split }),
  );
  harness.deliverSkeleton(
    hostSkeleton(host, epoch, {
      fromOrdinal: split,
      toOrdinal: host.rows.length,
    }),
  );
}

export const HELD_LINE = CHAT_SUBSCRIBE_HELD_RECORDS_MINOR;

const hostTags = new WeakMap<object, string>();

/** The test host's tag: any change to the record gives another. */
export function hostTag(record: object): string {
  const known = hostTags.get(record);
  if (known !== undefined) return known;
  const text = JSON.stringify(record);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const tag = `v${hash.toString(36)}${text.length.toString(36)}`;
  hostTags.set(record, tag);
  return tag;
}

/**
 * The host's `chat.subscribe@1.60` answer: the same plan, every record served
 * whole carries its tag, and each declared record whose tag is current is
 * left out and named at its position.
 */
export function hostHeldAnswer(
  host: HostTranscript,
  request: ChatLoadRangeRequest,
): Parameters<ChatStreamCallbacks["onRange"]>[0] {
  const whole = hostAnswer(host, request, request.epoch);
  const declared = new Map(
    (request.held ?? []).map(({ kind, id, tag }) => [`${kind}:${id}`, tag]),
  );
  const omitted: TranscriptOmittedRecord[] = [];
  const messageTags: Record<string, string> = {};
  const eventTags: Record<string, string> = {};
  const messages = whole.range.messages.filter((record, index) => {
    const tag = hostTag(record);
    if (declared.get(`message:${record.messageId}`) !== tag) {
      messageTags[record.messageId] = tag;
      return true;
    }
    omitted.push({ kind: "message", id: record.messageId, tag, index });
    return false;
  });
  const events = whole.range.events.filter((record, index) => {
    const tag = hostTag(record);
    if (declared.get(`event:${record.eventId}`) !== tag) {
      eventTags[record.eventId] = tag;
      return true;
    }
    omitted.push({ kind: "event", id: record.eventId, tag, index });
    return false;
  });
  return {
    ...whole,
    range: {
      ...whole.range,
      messages,
      events,
      recordTags: { messages: messageTags, events: eventTags },
      ...(omitted.length > 0 ? { omitted } : {}),
    },
  };
}

/** What one delivered answer did with the old turn's body. */
export interface OldTurnDelivery {
  readonly requestId: string;
  /** The tag the request declared for the old turn, or `null` for none. */
  readonly declaredTag: string | null;
  readonly carried: boolean;
  readonly omitted: boolean;
}

/** Deliver the host's answer to `request` and say what it carried. */
export function deliverHeld(
  harness: HeldRecordsPort,
  host: HostTranscript,
  request: ChatLoadRangeRequest,
): OldTurnDelivery {
  const answer = hostHeldAnswer(host, request);
  harness.deliverRange(answer);
  return {
    requestId: request.requestId,
    declaredTag:
      (request.held ?? []).find(({ id }) => id === "old-turn")?.tag ?? null,
    carried: answer.range.messages.some(
      ({ messageId }) => messageId === "old-turn",
    ),
    omitted: (answer.range.omitted ?? []).some(({ id }) => id === "old-turn"),
  };
}

/**
 * Answer every old-turn ask not answered yet, until no new one is asked; a
 * client still asking after 32 answers fails the test.
 */
export function answerOldTurnAsks(
  harness: HeldRecordsPort,
  host: HostTranscript,
  deliveries: OldTurnDelivery[],
): void {
  for (let round = 0; round < 32; round += 1) {
    const answered = new Set(deliveries.map(({ requestId }) => requestId));
    const next = oldTurnRequests(harness).find(
      ({ requestId }) => !answered.has(requestId),
    );
    if (next === undefined) return;
    deliveries.push(deliverHeld(harness, host, next));
  }
  throw new Error("The client kept asking for the old turn");
}

export function oldTurnOf(host: HostTranscript): Message {
  const record = host.lookup.messagesById.get("old-turn");
  if (record === undefined) throw new Error("Expected the old turn");
  return record;
}

export interface ViewportHarness extends HeldRecordsPort {
  readonly rangeRequests: ChatLoadRangeRequest[];
  /** How many `resnapshot` requests the client has sent. */
  resnapshotCount(): number;
  callbacks(): ChatStreamCallbacks;
  /**
   * The id of the request a `range` frame would be answering right now.
   *
   * Throws when nothing is outstanding, and that is the point rather than
   * defensive noise: the host sends a `range` for exactly one reason - to
   * answer a `loadRange` - so a test injecting one without having asked is
   * modelling a frame the wire cannot produce. The store discards such a
   * response (see `rangeResponseIsStale`), so a harness that let it through
   * would be asserting against a code path no host can reach.
   */
  lastRangeRequestId(): string;
}

export function createViewportHarness(): ViewportHarness {
  return createViewportHarnessOn(null);
}

/** A harness whose stream negotiated `line` for held records (`null`: below 1.60). */
export function createViewportHarnessOn(line: number | null): ViewportHarness {
  const rangeRequests: ChatLoadRangeRequest[] = [];
  let resnapshots = 0;
  let callbacks: ChatStreamCallbacks | null = null;
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: "host-viewport",
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    userId: OWNER_ID,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (_epicId, _chatId, nextCallbacks) => {
      callbacks = nextCallbacks;
      return {
        sendAction: () => undefined,
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => true,
        requestTranscriptRange: (request) => {
          rangeRequests.push(request);
        },
        requestResnapshot: () => {
          resnapshots += 1;
        },
        heldRecordsLine: () => line,
        close: () => undefined,
      };
    },
  });
  const live = (): ChatStreamCallbacks => {
    if (callbacks === null) throw new Error("Expected callbacks");
    return callbacks;
  };
  return {
    handle,
    rangeRequests,
    requests: () => rangeRequests,
    deliverSnapshot: (frame) => live().onWindowedSnapshot(frame),
    deliverSkeleton: (frame) => live().onSkeletonChunk(frame),
    deliverIndexChanged: (frame) => live().onIndexChanged(frame),
    deliverRange: (frame) => live().onRange(frame),
    resnapshotCount: () => resnapshots,
    callbacks: () => {
      if (callbacks === null) throw new Error("Expected callbacks");
      return callbacks;
    },
    lastRangeRequestId: () => {
      const last = rangeRequests.at(-1);
      if (last === undefined) throw new Error("Expected an outstanding range");
      return last.requestId;
    },
  };
}
