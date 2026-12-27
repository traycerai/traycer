import { describe, expect, it, vi } from "vitest";
import type { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { IStreamClient } from "../i-stream-client";
import type { StreamFrameEnvelope } from "../i-stream-session";
import {
  ChatStreamClient,
  type ChatOpeningTranscriptReader,
  type ChatStreamCallbacks,
} from "../chat-stream-client";
import {
  IDS,
  StubStreamSession,
  snapshotEnvelope,
  noopCallbacks,
} from "./chat-stream-client-test-support";

/** `chat.subscribe@1.75`: the chat before its first snapshot. */

const V174: SchemaVersion = { major: 1, minor: 74 };
const V175: SchemaVersion = { major: 1, minor: 75 };

const OPENING: StreamFrameEnvelope = {
  kind: "openingTranscript",
  hasBinaryPayload: false,
  ...IDS,
  chat: {
    id: IDS.chatId,
    parentId: null,
    userId: "user-1",
    hostId: "host-1",
    title: "A chat",
    createdAt: 0,
    updatedAt: 0,
    archivedAt: null,
    pinnedUserProviderHandle: null,
    isTitleEditedByUser: false,
    settings: null,
    activeSessionChain: null,
    claudePendingWakes: [],
  },
  access: { role: "owner", ownerUserId: "user-1", canAct: true },
  chatKind: null,
  personWriteRefusal: null,
  chatRole: { kind: "unavailable", reason: "missing-chat-facts" },
  accessVerdict: { kind: "allowed" },
  publication: { kind: "published" },
  messageDelivery: null,
  worktreeBinding: null,
  missingWorktreePaths: [],
  transcriptEpoch: 4,
  rowCount: 9,
  indexRevision: null,
  tail: { fromOrdinal: 9, messages: [], events: [] },
  derived: {
    latestAssistantUsage: null,
    pinnedTodo: null,
    pinnedTaskTodoItems: [],
    latestForkableAssistantMessageId: null,
    restorableSetupInterruption: null,
    latestAssistantAuthFailureTurnKey: null,
    setupCardWindows: [],
  },
  taskChats: [],
};

/** A client at `version`, and what each of its wire subscribes says. */
function openedAt(
  version: SchemaVersion,
  openingTranscript: ChatOpeningTranscriptReader | undefined,
  overrides: Partial<ChatStreamCallbacks>,
) {
  const session = new StubStreamSession(version);
  let subscribe = (): unknown => {
    throw new Error("the client never subscribed");
  };
  const wsStreamClient: IStreamClient<typeof hostStreamRpcRegistry> = {
    subscribe: () => session,
    subscribeWithParamsProvider: (_method, provider) => {
      subscribe = () => provider(version);
      return session;
    },
    getMethodSchemaVersion: () => version,
  };
  const client = new ChatStreamClient({
    wsStreamClient,
    ...IDS,
    expected: null,
    expectationChecked: false,
    onExpectationChecked: () => undefined,
    callbacks: noopCallbacks({
      ...overrides,
      ...(openingTranscript === undefined ? {} : { openingTranscript }),
    }),
  });
  return { client, session, subscribe };
}

describe("ChatStreamClient text before the first snapshot", () => {
  it.each([75, 76, 77])(
    "asks a 1.%i computer on every subscribe that finds the chat without its text",
    (minor) => {
      const chat = { empty: true };
      const { client, subscribe } = openedAt(
        { major: 1, minor },
        {
          wanted: () => chat.empty,
          onFrame: () => undefined,
          onState: () => undefined,
        },
        {},
      );

      expect(subscribe()).toMatchObject({ openingTranscript: true });
      chat.empty = false;
      expect(subscribe()).not.toHaveProperty("openingTranscript");
      client.close();
    },
  );

  it.each([
    [
      "on a line below 1.75",
      V174,
      {
        wanted: () => true,
        onFrame: () => undefined,
        onState: () => undefined,
      },
    ],
    ["for a chat that cannot draw it", V175, undefined],
  ])("does not ask %s", (_, version, reader) => {
    const { client, subscribe } = openedAt(version, reader, {});

    expect(subscribe()).not.toHaveProperty("openingTranscript");
    client.close();
  });

  it("hands the frame on as the text alone, never as a snapshot", () => {
    const onFrame = vi.fn();
    const onWindowedSnapshot = vi.fn();
    const { client, session } = openedAt(
      V175,
      { wanted: () => true, onFrame, onState: () => undefined },
      { onWindowedSnapshot },
    );

    session.deliver(OPENING);

    expect(onFrame).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ transcriptEpoch: 4, rowCount: 9 }),
    );
    expect(onWindowedSnapshot).not.toHaveBeenCalled();
    client.close();
  });
});
it("hands a compact opening to the store as ordinary ordered entries", () => {
  const onWindowedSnapshot = vi.fn<ChatStreamCallbacks["onWindowedSnapshot"]>();
  const { client, session } = openedAt({ major: 1, minor: 76 }, undefined, {
    onWindowedSnapshot,
  });
  const frame = snapshotEnvelope([], []);
  if (!frame.snapshot || typeof frame.snapshot !== "object")
    throw new Error("Missing snapshot");
  const compactIndexSuffix = {
    fromOrdinal: 7,
    indexRevision: 4,
    places: [
      [
        "slack",
        "eng",
        "#eng",
        "message",
        1,
        true,
        "ended",
        "drawn",
        "Hello",
        false,
      ],
    ],
    rows: [
      ["new", 22, 100, "digest", 0, "thread"],
      ["old", -5, 110, "digest2", 0, "thread"],
    ],
  };
  try {
    session.deliver({
      ...frame,
      snapshot: { ...frame.snapshot, rowCount: 9, compactIndexSuffix },
    });
    expect(onWindowedSnapshot).toHaveBeenCalledOnce();
    const [call] = onWindowedSnapshot.mock.calls[0];
    expect(call.snapshot).not.toHaveProperty("compactIndexSuffix");
    expect(call.snapshot.indexSuffix).toMatchObject({
      base: null,
      fromOrdinal: 7,
      indexRevision: 4,
      entries: [
        {
          rowId: "old",
          createdAt: 17,
          preview: "Hello",
          outside: { messageId: "old", conversation: "thread" },
        },
        { rowId: "new", createdAt: 22, byteLength: 100 },
      ],
    });
  } finally {
    client.close();
  }
});
