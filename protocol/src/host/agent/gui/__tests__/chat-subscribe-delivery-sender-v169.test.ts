import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
import {
  chatSubscribeServerFrameSchema,
  chatSubscribeV168,
  chatSubscribeV169,
  chatSubscribeWindowedServerFrameSchema,
  openChatSubscribeWindowedServerFrameSchema,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  CHAT_SUBSCRIBE_DELIVERY_SENDER_MINOR,
  projectChatServerFrameForVersion,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";

/**
 * `chat.subscribe@1.69`: the delivery names the person who sent the opening.
 * `1.68` and below are sent the delivery without the key, and a `1.68` host's
 * delivery reads as naming nobody.
 */

const line = hostStreamRpcRegistry["chat.subscribe"][1];
const V141 = { major: 1, minor: 41 } as const;
const V168 = { major: 1, minor: 68 } as const;
const V169 = { major: 1, minor: 69 } as const;

const withoutSender = {
  messageId: "message-1",
  revision: 3,
  state: {
    phase: "withdrawn",
    code: "MESSAGE_START_INTERRUPTED",
    reason: "Traycer restarted before this message was sent.",
    missingHashes: [],
    restore: { content: { type: "doc", content: [] } },
    restoreClaimed: false,
  },
  worktreeIntent: null,
} as const;
const delivery = { ...withoutSender, senderUserId: "user-1" } as const;

function changedFrame(value: unknown) {
  return {
    kind: "messageDeliveryChanged",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    delivery: value,
  } as const;
}

function snapshotFrame(messageDelivery: unknown) {
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    snapshot: { rowCount: 3, messageDelivery },
  } as const;
}

describe("chat.subscribe@1.69", () => {
  it("adds the sender to the server frames alone", () => {
    expect(CHAT_SUBSCRIBE_DELIVERY_SENDER_MINOR).toBe(69);
    expect(line.versions[69].contract).toBe(chatSubscribeV169);
    expect(line.versions[68].contract).toBe(chatSubscribeV168);
    expect(chatSubscribeV169.openRequestSchema).toBe(
      chatSubscribeV168.openRequestSchema,
    );
    expect(chatSubscribeV169.clientFrameSchema).toBe(
      chatSubscribeV168.clientFrameSchema,
    );
  });

  it.each([
    ["1.69", chatSubscribeV169.serverFrameSchema],
    ["live open", openChatSubscribeWindowedServerFrameSchema],
    ["live windowed", chatSubscribeWindowedServerFrameSchema],
    ["live full", chatSubscribeServerFrameSchema],
  ])(
    "%s frames keep the sender, and read an older host's as absent",
    (_, schema) => {
      expect(schema.parse(changedFrame(delivery))).toEqual(
        changedFrame(delivery),
      );
      expect(schema.parse(changedFrame(withoutSender))).toEqual(
        changedFrame(withoutSender),
      );
    },
  );

  it("1.68's own schema has no field for it", () => {
    expect(
      chatSubscribeV168.serverFrameSchema.parse(changedFrame(delivery)),
    ).toEqual(changedFrame(withoutSender));
  });
});

describe("projectChatServerFrameForVersion", () => {
  it("sends the sender from 1.69, on both carriers", () => {
    const changed = changedFrame(delivery);
    expect(projectChatServerFrameForVersion(changed, V169)).toBe(changed);
    expect(
      projectChatServerFrameForVersion(snapshotFrame(delivery), V169).snapshot,
    ).toEqual(snapshotFrame(delivery).snapshot);
  });

  it("strips only the sender for 1.68", () => {
    expect(
      projectChatServerFrameForVersion(changedFrame(delivery), V168),
    ).toEqual(changedFrame(withoutSender));
    expect(
      projectChatServerFrameForVersion(snapshotFrame(delivery), V168).snapshot,
    ).toEqual(snapshotFrame(withoutSender).snapshot);
  });

  it("strips the sender and the worktree intent below 1.42", () => {
    const { worktreeIntent: _worktreeIntent, ...frozen } = withoutSender;
    expect(
      projectChatServerFrameForVersion(changedFrame(delivery), V141),
    ).toEqual(changedFrame(frozen));
  });
});
