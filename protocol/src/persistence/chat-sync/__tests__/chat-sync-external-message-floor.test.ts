import {
  chatSyncReaderFloorForTranscriptEvents,
  chatSyncReaderFloorForTranscriptMessages,
} from "@traycer/protocol/persistence/chat-sync/head";
import type { ChatEvent } from "@traycer/protocol/persistence/epic/chat-events";
import { describe, expect, it } from "vitest";
import { userMessageSchema } from "@traycer/protocol/persistence/epic/messages";
import { chatQueuedItemSchema } from "@traycer/protocol/host/agent/gui/subscribe";

const EXTERNAL_FLOOR = { major: 1, minor: 22 };

const EXTERNAL_PAYLOAD = {
  kind: "external",
  content: {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "please take a look" }],
      },
    ],
  },
  sender: { displayName: "Priya", provider: "Slack" },
  replyable: true,
  late: true,
};

function userRow(message: unknown) {
  return {
    role: "user",
    messageId: "connector-delivery:one",
    sender: { type: "user", userId: "user-1" },
    message,
    timestamp: 5,
    sessionAnchor: null,
  };
}

function promptItem(message: unknown) {
  return {
    kind: "prompt",
    queueItemId: "queue-1",
    messageId: "connector-delivery:one",
    message,
    sender: { type: "user", userId: "user-1" },
    settings: {
      harnessId: "codex",
      model: "gpt-5.4",
      permissionMode: "supervised",
      reasoningEffort: "high",
      agentMode: "epic",
    },
    accountContext: { type: "PERSONAL" },
    delivery: "next_turn",
    status: "pending",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

function queueAdded(message: unknown): ChatEvent {
  return {
    eventId: "e-added",
    type: "queue.added",
    timestamp: 1,
    clientActionId: null,
    actor: null,
    message: null,
    turnId: null,
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: { item: promptItem(message) },
  };
}

describe("chat-sync reader floor for an external message", () => {
  it("parses the external payload in the current transcript row as a user message", () => {
    expect(userMessageSchema.parse(userRow(EXTERNAL_PAYLOAD))).toMatchObject({
      sender: { type: "user" },
      message: EXTERNAL_PAYLOAD,
    });
  });

  it("keeps sender attribution and late status on the current queued prompt", () => {
    expect(
      chatQueuedItemSchema.parse(promptItem(EXTERNAL_PAYLOAD)),
    ).toMatchObject({
      sender: { type: "user" },
      message: EXTERNAL_PAYLOAD,
    });
  });

  it("floors a transcript holding an external message at 1.22", () => {
    expect(
      chatSyncReaderFloorForTranscriptMessages([userRow(EXTERNAL_PAYLOAD)]),
    ).toEqual(EXTERNAL_FLOOR);
  });

  it("floors a queued external prompt that only a queue event holds", () => {
    expect(
      chatSyncReaderFloorForTranscriptEvents([queueAdded(EXTERNAL_PAYLOAD)]),
    ).toEqual(EXTERNAL_FLOOR);
  });

  it("floors external prompts in queue.paused metadata.items", () => {
    const event: ChatEvent = {
      ...queueAdded(EXTERNAL_PAYLOAD),
      type: "queue.paused",
      metadata: { items: [promptItem(EXTERNAL_PAYLOAD)] },
    };

    expect(chatSyncReaderFloorForTranscriptEvents([event])).toEqual(
      EXTERNAL_FLOOR,
    );
  });

  it("takes the external floor over the older canvas floor", () => {
    const canvasUserPayload = {
      kind: "user",
      content: { type: "doc", content: [] },
      browserAnnotations: [
        { kind: "browser-annotation", source: { kind: "canvas" } },
      ],
    };

    expect(
      chatSyncReaderFloorForTranscriptMessages([
        userRow(canvasUserPayload),
        userRow(EXTERNAL_PAYLOAD),
      ]),
    ).toEqual(EXTERNAL_FLOOR);
  });

  it("leaves a transcript without an external message at its prior floor", () => {
    expect(
      chatSyncReaderFloorForTranscriptMessages([
        userRow({ kind: "user", content: { type: "doc", content: [] } }),
      ]),
    ).toBeNull();
  });
});
