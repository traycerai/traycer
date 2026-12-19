import { describe, expect, it } from "vitest";
import type { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import { openUserMessageSchema } from "@traycer/protocol/persistence/epic/open-harness-records";
import {
  chatSubscribeV121,
  openChatSubscribeWindowedServerFrameSchema,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { IStreamClient } from "../i-stream-client";
import type {
  IStreamSession,
  ServerFrameHandler,
  StreamFrameEnvelope,
} from "../i-stream-session";
import {
  ChatStreamClient,
  type ChatStreamCallbacks,
} from "../chat-stream-client";

class StubStreamSession implements IStreamSession {
  private serverFrameHandler: ServerFrameHandler | null = null;

  constructor(private readonly version: SchemaVersion | null) {}

  sendClientFrame(): void {}

  onServerFrame(handler: ServerFrameHandler): void {
    this.serverFrameHandler = handler;
  }

  onStatusChange(): void {}

  hasSentOpenRequest(): boolean {
    return false;
  }
  requestReconnect(): void {}

  getNegotiatedSchemaVersion(): SchemaVersion | null {
    return this.version;
  }

  close(): void {}

  deliver(envelope: StreamFrameEnvelope): void {
    this.serverFrameHandler?.(envelope, null);
  }
}

function stubClientAtVersion(version: SchemaVersion): {
  readonly wsStreamClient: IStreamClient<typeof hostStreamRpcRegistry>;
  readonly session: StubStreamSession;
} {
  const session = new StubStreamSession(version);
  const wsStreamClient: IStreamClient<typeof hostStreamRpcRegistry> = {
    subscribe: () => session,
    subscribeWithParamsProvider: () => session,
    getMethodSchemaVersion: () => version,
  };
  return { wsStreamClient, session };
}

function noopCallbacks(
  overrides: Partial<ChatStreamCallbacks>,
): ChatStreamCallbacks {
  return {
    onSnapshot: () => undefined,
    onWindowedSnapshot: () => undefined,
    onSkeletonChunk: () => undefined,
    onIndexChanged: () => undefined,
    onRange: () => undefined,
    onAccumulatedChanges: () => undefined,
    onActionAck: () => undefined,
    onMessageAccepted: () => undefined,
    onMessageDeliveryChanged: () => undefined,
    onQueueChanged: () => undefined,
    onTurnStateChanged: () => undefined,
    onBlockDelta: () => undefined,
    onApprovalRequested: () => undefined,
    onApprovalResolved: () => undefined,
    onRequestFrame: () => undefined,
    onFileEditApprovalRequested: () => undefined,
    onFileEditApprovalResolved: () => undefined,
    onInterviewRequested: () => undefined,
    onInterviewAnswered: () => undefined,
    onInterviewErrored: () => undefined,
    onEventAppended: () => undefined,
    onRestoreStarted: () => undefined,
    onRestoreProgress: () => undefined,
    onRestoreCompleted: () => undefined,
    onErrorNotice: () => undefined,
    onWorktreeStateChanged: () => undefined,
    onManagedCommandsChanged: () => undefined,
    onHeldUpdatesChanged: () => undefined,
    onPersonWriteChanged: () => undefined,
    onAccessPublicationChanged: () => undefined,
    onChatHistoryChanged: () => undefined,
    onCodexGoalChanged: () => undefined,
    onPortForwardsChanged: () => undefined,
    onThinkingTokens: () => undefined,
    onConnectionStatus: () => undefined,
    readSkeletonResume: () => null,
    ...overrides,
  };
}

// A user row sent by an agent on a harness this build has never heard of.
const AGENT_ROW = {
  role: "user",
  messageId: "msg-1",
  sender: {
    type: "agent",
    harnessId: "zzz-future",
    agentId: "agent-1",
    displayName: "Future Agent",
    reply: { expectsReply: false },
    inReplyTo: null,
  },
  message: {
    kind: "agent",
    content: { type: "doc", content: [] },
    fromAgentId: "agent-1",
    senderTitle: "Future Agent",
    senderHarnessId: "zzz-future",
    reply: { expectsReply: false },
  },
  timestamp: 5,
  sessionAnchor: null,
};

const MESSAGE_ACCEPTED_ENVELOPE = {
  kind: "messageAccepted",
  hasBinaryPayload: false,
  epicId: "epic-1",
  chatId: "chat-1",
  message: AGENT_ROW,
} satisfies StreamFrameEnvelope;

describe("chat.subscribe open harness ids on messageAccepted", () => {
  it("the fixture is a valid open user message", () => {
    expect(openUserMessageSchema.safeParse(AGENT_ROW).success).toBe(true);
  });

  it.each([22, 23])(
    "delivers a row from an unknown harness to onMessageAccepted on a negotiated 1.%i session",
    (minor) => {
      const { wsStreamClient, session } = stubClientAtVersion({
        major: 1,
        minor,
      });
      const heard: string[] = [];
      const client = new ChatStreamClient({
        wsStreamClient,
        epicId: "epic-1",
        chatId: "chat-1",
        expected: null,
        expectationChecked: false,
        onExpectationChecked: () => undefined,
        callbacks: noopCallbacks({
          onMessageAccepted: (frame) => {
            if (frame.message.sender.type === "agent") {
              heard.push(frame.message.sender.harnessId);
            }
          },
        }),
      });

      session.deliver(MESSAGE_ACCEPTED_ENVELOPE);

      expect(heard).toEqual(["zzz-future"]);
      client.close();
    },
  );

  it("the live windowed union accepts the envelope", () => {
    expect(
      openChatSubscribeWindowedServerFrameSchema.safeParse(
        MESSAGE_ACCEPTED_ENVELOPE,
      ).success,
    ).toBe(true);
  });

  it("the frozen 1.21 union rejects the same envelope", () => {
    expect(
      chatSubscribeV121.serverFrameSchema.safeParse(MESSAGE_ACCEPTED_ENVELOPE)
        .success,
    ).toBe(false);
  });

  it("the frozen 1.21 union accepts the envelope once the harness id is a known one (the rejection is about the id alone)", () => {
    const known = {
      ...MESSAGE_ACCEPTED_ENVELOPE,
      message: {
        ...AGENT_ROW,
        sender: { ...AGENT_ROW.sender, harnessId: "claude" },
      },
    };

    expect(chatSubscribeV121.serverFrameSchema.safeParse(known).success).toBe(
      true,
    );
  });
});

describe("chat.subscribe errored-compaction outcome on the live windowed consumer", () => {
  const ERRORED_COMPACTION_BLOCK = {
    blockId: "compaction-1",
    status: "errored",
    timestamp: 3,
    type: "compaction",
    trigger: "auto",
    preTokens: 900,
    postTokens: null,
    durationMs: null,
    summary: null,
    error: "Copilot did not apply this compaction.",
  };

  const ASSISTANT_ROW = {
    role: "assistant",
    messageId: "assistant-1",
    sender: {
      type: "agent",
      harnessId: "copilot",
      agentId: "agent-1",
      displayName: "Copilot",
    },
    timestamp: 4,
    turnId: "turn-1",
    usage: null,
  };

  function rangeEnvelope(block: Record<string, unknown>): StreamFrameEnvelope {
    return {
      kind: "range",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: "chat-1",
      range: {
        requestId: "range-1",
        epoch: 0,
        fromOrdinal: 0,
        rowIds: ["assistant-1"],
        messages: [{ ...ASSISTANT_ROW, blocks: [block] }],
        events: [],
        reachedStart: true,
        reachedEnd: true,
      },
    };
  }

  function blockDeltaEnvelope(
    event: Record<string, unknown>,
  ): StreamFrameEnvelope {
    return {
      kind: "blockDelta",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: "chat-1",
      event,
    };
  }

  const ERRORED_EVENT = {
    type: "compaction.errored",
    blockId: "compaction-1",
    timestamp: 3,
    error: "Copilot did not apply this compaction.",
  };

  it.each([
    [{ notApplied: true }, true],
    [{}, false],
  ])(
    "delivers a range row's compaction flag from a negotiated 1.37 session (%j)",
    (flag, expected) => {
      const { wsStreamClient, session } = stubClientAtVersion({
        major: 1,
        minor: 37,
      });
      const heard: unknown[] = [];
      const client = new ChatStreamClient({
        wsStreamClient,
        epicId: "epic-1",
        chatId: "chat-1",
        expected: null,
        expectationChecked: false,
        onExpectationChecked: () => undefined,
        callbacks: noopCallbacks({
          onRange: (frame) => {
            const row = frame.range.messages[0];
            if (row?.role === "assistant") heard.push(row.blocks[0]);
          },
        }),
      });

      session.deliver(rangeEnvelope({ ...ERRORED_COMPACTION_BLOCK, ...flag }));

      expect(heard).toHaveLength(1);
      expect(heard[0]).toMatchObject({
        type: "compaction",
        notApplied: expected,
      });
      client.close();
    },
  );

  it("delivers a compaction.errored delta's flag from a negotiated 1.37 session and leaves it absent when unsent", () => {
    const { wsStreamClient, session } = stubClientAtVersion({
      major: 1,
      minor: 37,
    });
    const heard: unknown[] = [];
    const client = new ChatStreamClient({
      wsStreamClient,
      epicId: "epic-1",
      chatId: "chat-1",
      expected: null,
      expectationChecked: false,
      onExpectationChecked: () => undefined,
      callbacks: noopCallbacks({
        onBlockDelta: (frame) => {
          heard.push(frame.event);
        },
      }),
    });

    session.deliver(blockDeltaEnvelope({ ...ERRORED_EVENT, notApplied: true }));
    session.deliver(blockDeltaEnvelope(ERRORED_EVENT));

    expect(heard).toHaveLength(2);
    expect(heard[0]).toMatchObject({ notApplied: true });
    expect(heard[1]).not.toHaveProperty("notApplied");
    client.close();
  });
});
