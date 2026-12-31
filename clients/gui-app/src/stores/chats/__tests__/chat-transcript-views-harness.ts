import type { ChatLoadRangeRequest } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { BOTS_VIEW_RULE_VERSION } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
  type ChatStreamClientFactory,
} from "@/stores/chats/chat-session-store";
import type { ChatTranscriptViews } from "@/stores/chats/chat-transcript-views";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import type { TranscriptIndex } from "@/stores/chats/transcript-window";
import {
  CHAT_ID,
  EPIC_ID,
  OWNER_ID,
  snapshot,
  userMessage,
} from "./held-records-host-fixture";

export type SnapshotFrame = Parameters<
  ChatStreamCallbacks["onWindowedSnapshot"]
>[0];

export interface FakeStream {
  readonly callbacks: ChatStreamCallbacks;
  readonly ranges: ChatLoadRangeRequest[];
  closed: boolean;
}

export interface FakeStreams {
  readonly opened: FakeStream[];
  readonly factory: ChatStreamClientFactory;
}

export function fakeStreams(
  focusedSupported: boolean,
  heldRecordsLine: number | null,
): FakeStreams {
  const opened: FakeStream[] = [];
  return {
    opened,
    factory: (_epicId, _chatId, callbacks) => {
      const stream: FakeStream = { callbacks, ranges: [], closed: false };
      opened.push(stream);
      return {
        sendAction: () => undefined,
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => true,
        focusedIndexProtocolSupported: () => focusedSupported,
        requestTranscriptRange: (request) => {
          stream.ranges.push(request);
        },
        requestResnapshot: () => undefined,
        heldRecordsLine: () => heldRecordsLine,
        close: () => {
          stream.closed = true;
        },
      };
    },
  };
}

export interface Harness {
  readonly handle: ChatSessionStoreHandle;
  /** The streams the chat's session opened. */
  readonly session: FakeStreams;
  /** The streams opened for the window beside it. */
  readonly beside: FakeStreams;
}

export function storeOptions(session: FakeStreams) {
  return {
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: "host-viewport",
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    userId: OWNER_ID,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: session.factory,
  };
}

export function createHarness(
  opensIn: TranscriptIndex,
  focusedSupported: boolean,
): Harness {
  const session = fakeStreams(focusedSupported, null);
  const beside = fakeStreams(focusedSupported, null);
  const handle = createChatSessionStore({
    ...storeOptions(session),
    transcriptViews: { opensIn, streamClientFactory: beside.factory },
  });
  return { handle, session, beside };
}

export function streamAt(streams: FakeStreams, at: number): FakeStream {
  const stream = streams.opened.at(at);
  if (stream === undefined) throw new Error(`Expected a stream at ${at}`);
  return stream;
}

export function viewsOf(harness: Harness): ChatTranscriptViews {
  const views = harness.handle.transcripts;
  if (views === undefined) throw new Error("Expected the two views");
  return views;
}

export function focusedFrame(frame: SnapshotFrame): SnapshotFrame {
  return {
    ...frame,
    snapshot: {
      ...frame.snapshot,
      focusedIndex: { ruleVersion: BOTS_VIEW_RULE_VERSION },
    },
  };
}

export function inIndex(
  index: TranscriptIndex,
  frame: SnapshotFrame,
): SnapshotFrame {
  return index === "focused" ? focusedFrame(frame) : frame;
}

/** An idle chat of one row, the user message `messageId`. */
export function oneRow(messageId: string, epoch: number): SnapshotFrame {
  const base = snapshot({
    rowCount: 1,
    tailFromOrdinal: 0,
    tailMessages: [userMessage(messageId, 1)],
  });
  return {
    ...base,
    snapshot: { ...base.snapshot, transcriptEpoch: epoch },
  };
}

export function connect(stream: FakeStream): void {
  stream.callbacks.onConnectionStatus("open", null, null, null);
}

export function answer(stream: FakeStream, frame: SnapshotFrame): void {
  connect(stream);
  stream.callbacks.onWindowedSnapshot(frame);
}

export function other(index: TranscriptIndex): TranscriptIndex {
  return index === "focused" ? "detailed" : "focused";
}

/** A session in `opensIn` with the other view's window answered and drawable. */
export function bothWindows(opensIn: TranscriptIndex): Harness {
  const harness = createHarness(opensIn, true);
  answer(streamAt(harness.session, 0), inIndex(opensIn, oneRow("mine", 1)));
  viewsOf(harness).open(other(opensIn));
  answer(
    streamAt(harness.beside, 0),
    inIndex(other(opensIn), oneRow("theirs", 1)),
  );
  return harness;
}
