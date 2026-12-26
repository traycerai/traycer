import type { JsonContent } from "@traycer/protocol/common/registry";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import type {
  OpenChatEvent,
  OpenMessage,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
import type { ChatTranscriptDerived } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { NO_TRANSCRIPT_BASELINE } from "@/stores/chats/chat-announcements";
import type { ChatTranscriptViews } from "@/stores/chats/chat-transcript-views";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import {
  applyRangeResponse,
  applySkeletonChunk,
  applyWindowedSnapshot,
  emptyTranscriptWindow,
  hydratedRecords,
  windowInIndex,
  type OrdinalRange,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
};

function row(messageId: string, at: number, content: JsonContent): OpenMessage {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: "me" },
    message: { kind: "user", content, browserAnnotations: [] },
    timestamp: at,
    sessionAnchor: null,
  };
}

export function said(messageId: string, at: number): OpenMessage {
  return row(messageId, at, CONTENT);
}

/** The reply a message started, as one bot turn. */
export function replied(toMessageId: string, at: number): OpenMessage {
  return {
    role: "assistant",
    messageId: `reply-${toMessageId}`,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "bot",
      displayName: "Bot",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        blockId: `block-${toMessageId}`,
        type: "text",
        status: "completed",
        timestamp: at,
        text: "done",
        providerNotice: null,
      },
    ],
    startedAt: at,
    timestamp: at,
    turnId: `turn-${toMessageId}`,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

export function reacted(messageId: string, at: number): OpenMessage {
  return row(
    messageId,
    at,
    personReactionContent({
      onMessageId: "first",
      onBlockId: "block-1",
      emoji: "👍",
    }),
  );
}

/** A turn that changed one artifact, under the message that started it. */
export function changedArtifact(
  messageId: string,
  artifactId: string,
): OpenChatEvent {
  const turnId = `turn-${messageId}`;
  return {
    eventId: `event-${turnId}`,
    type: "checkpoint.captured",
    timestamp: 1,
    clientActionId: null,
    actor: null,
    message: "Checkpoint captured.",
    turnId,
    messageId,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: {
      schemaVersion: 1,
      checkpointId: turnId,
      capturingUserId: "me",
      capturingHostId: "host-1",
      allowedRoots: ["/repo"],
      workingDirectory: "/repo",
      capturedAt: 1,
      entries: [
        {
          filePath: `/repo/artifacts/${artifactId}/index.md`,
          operation: "edit",
          beforeHash: "before",
          afterHash: `after-${messageId}`,
          undoable: true,
          reason: "captured",
          artifact: { artifactId, kind: "spec", title: artifactId },
        },
      ],
    },
  };
}

/** A chat as the Detailed view lists it, and which of its rows Focused draws. */
export interface ChatScript {
  readonly messages: ReadonlyArray<OpenMessage>;
  readonly events: ReadonlyArray<OpenChatEvent>;
  readonly drawn: ReadonlyArray<string>;
}

function skeletonOf(
  messages: ReadonlyArray<OpenMessage>,
  events: ReadonlyArray<OpenChatEvent>,
): RowSkeletonEntry[] {
  const entries = buildRowSkeleton(
    { chatId: "chat-1", activeTurnId: null, messages, events },
    () => "",
    null,
  );
  if (entries.length !== messages.length) {
    throw new Error("Expected one row for each message");
  }
  return [...entries];
}

function eventsOf(
  script: ChatScript,
  messages: ReadonlyArray<OpenMessage>,
): OpenChatEvent[] {
  return script.events.filter((event) =>
    messages.some(
      (message) =>
        message.role === "assistant" && message.turnId === event.turnId,
    ),
  );
}

/** The snapshot of an index, holding its rows from `tailFrom` on. */
function snapshotOf(input: {
  readonly before: TranscriptWindow;
  readonly entries: ReadonlyArray<RowSkeletonEntry>;
  readonly messages: ReadonlyArray<OpenMessage>;
  readonly tailEvents: OpenChatEvent[];
  readonly tailFrom: number;
}): TranscriptWindow {
  const { before, entries, messages, tailEvents, tailFrom } = input;
  return applyWindowedSnapshot(
    before,
    {
      epoch: 1,
      rowCount: entries.length,
      indexRevision: null,
      tail: {
        fromOrdinal: tailFrom,
        rowIds: entries.slice(tailFrom).map(({ rowId }) => rowId),
        messages: messages.slice(tailFrom),
        events: tailEvents,
      },
    },
    null,
    null,
  );
}

/** The Focused view's window, fully loaded: drawn rows and no checkpoints. */
export function focusedWindowOf(script: ChatScript): TranscriptWindow {
  const messages = script.messages.filter((message) =>
    script.drawn.includes(message.messageId),
  );
  const entries = skeletonOf(messages, []);
  return applySkeletonChunk(
    snapshotOf({
      before: windowInIndex(emptyTranscriptWindow(), { ruleVersion: 1 }),
      entries,
      messages,
      tailEvents: [],
      tailFrom: 0,
    }),
    { epoch: 1, fromOrdinal: 0, entries, isFinal: true },
  );
}

/**
 * Detailed's window at each step of its load: the newest row, then the index,
 * then every row. `byteLength` overrides what the index says each row weighs.
 */
export function detailedLoadOf(
  script: ChatScript,
  byteLength: number | null,
): {
  readonly tail: TranscriptWindow;
  readonly indexed: TranscriptWindow;
  readonly loaded: TranscriptWindow;
} {
  const { messages } = script;
  const entries = skeletonOf(messages, script.events).map((entry) =>
    byteLength === null ? entry : { ...entry, byteLength },
  );
  const tailFrom = messages.length - 1;
  const tail = snapshotOf({
    before: emptyTranscriptWindow(),
    entries,
    messages,
    tailEvents: eventsOf(script, messages.slice(tailFrom)),
    tailFrom,
  });
  const indexed = applySkeletonChunk(tail, {
    epoch: 1,
    fromOrdinal: 0,
    entries,
    isFinal: true,
  });
  const older = messages.slice(0, tailFrom);
  const loaded = applyRangeResponse(
    indexed,
    {
      requestId: "older",
      epoch: 1,
      fromOrdinal: 0,
      rowIds: entries.slice(0, tailFrom).map(({ rowId }) => rowId),
      incompleteRowIds: [],
      messages: [...older],
      events: eventsOf(script, older),
      rowContext: {},
      reachedStart: true,
      reachedEnd: false,
    },
    null,
    null,
  );
  return { tail, indexed, loaded };
}

/** What marks a store's records as a window rather than the whole transcript. */
const WINDOWED: ChatTranscriptDerived = {
  latestAssistantUsage: null,
  pinnedTodo: null,
  pinnedTaskTodoItems: [],
  latestForkableAssistantMessageId: null,
  restorableSetupInterruption: null,
  interviewAnswerability: [],
  latestAssistantAuthFailureTurnKey: null,
  setupCardWindows: [],
};

export interface DetailedBeside {
  readonly views: ChatTranscriptViews;
  /** Every range reported to Detailed's window. */
  readonly reported: ReadonlyArray<OrdinalRange | null>;
  readonly opened: ReadonlyArray<string>;
  readonly show: (window: TranscriptWindow) => void;
  /** Ends Detailed's stream: the window keeps its rows and is behind. */
  readonly fallBehind: () => void;
  /** Detailed's next snapshot is in, and shows `window`. */
  readonly catchUp: (window: TranscriptWindow) => void;
  /** Detailed's connection is back, and its snapshot is not in. */
  readonly reconnect: () => void;
  readonly dispose: () => void;
}

/** The chat's Detailed window beside a Focused one, loading when the test says. */
export function detailedBeside(): DetailedBeside {
  const handle: ChatSessionStoreHandle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: "host-1",
    epicId: "epic-1",
    chatId: "chat-1",
    userId: "me",
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: () => ({
      sendAction: () => undefined,
      sameTurnSteeringProtocolSupported: () => true,
      draftBlobBridgeSupported: () => true,
      requestTranscriptRange: () => undefined,
      requestResnapshot: () => undefined,
      heldRecordsLine: () => null,
      close: () => undefined,
    }),
  });
  const reported: Array<OrdinalRange | null> = [];
  const opened: string[] = [];
  const listeners = new Set<() => void>();
  let behind = false;
  const tell = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const show = (window: TranscriptWindow): void => {
    const records = hydratedRecords(window);
    handle.store.setState({
      snapshotLoaded: true,
      transcriptBaselineEpoch: handle.store.getState().connectionEpoch,
      transcriptWindow: window,
      transcriptDerived: WINDOWED,
      messages: records.messages,
      events: records.events,
    });
    tell();
  };
  handle.store.setState({
    reportVisibleTranscriptRange: (range) => {
      reported.push(range);
    },
  });
  return {
    views: {
      storeOf: () => handle.store,
      open: () => undefined,
      openBehind: () => () => undefined,
      openHeld: (index) => {
        opened.push(index);
        return () => undefined;
      },
      rest: () => undefined,
      openAgain: () => undefined,
      resting: () => false,
      behind: (index) => index === "detailed" && behind,
      outOfReach: () => false,
      ready: () => handle.store.getState().snapshotLoaded,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    reported,
    opened,
    show,
    fallBehind: () => {
      behind = true;
      tell();
    },
    catchUp: (window) => {
      behind = false;
      show(window);
    },
    reconnect: () => {
      handle.store.setState({
        transcriptBaselineEpoch: NO_TRANSCRIPT_BASELINE,
      });
      tell();
    },
    dispose: handle.dispose,
  };
}
