import { describe, expect, it } from "vitest";
import {
  CHAT_SUBSCRIBE_LOW_PORT_FORWARD_MINOR,
  chatSubscribeSupportsLowPortForwards,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import {
  chatSubscribeV114,
  chatSubscribeV155,
  chatSubscribeV156,
  chatSubscribeV157,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

const CHAT_PORT_FORWARD = {
  forwardId: "forward-1",
  description: "web",
  target: { hostId: "host-b", port: 8080 },
  listen: { hostId: "host-a", requestedPort: 8080, boundPort: 8080 },
  state: "active" as const,
  stateReason: null,
  createdAtMs: 10,
  recentEvents: [],
};

function portForwardsChangedFrame(port: number) {
  return {
    kind: "portForwardsChanged",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    portForwards: [
      {
        ...CHAT_PORT_FORWARD,
        target: { ...CHAT_PORT_FORWARD.target, port },
      },
    ],
  };
}

describe("chat.subscribe@1.57 registration", () => {
  const entry = hostStreamRpcRegistry["chat.subscribe"][1].versions[57];

  it("binds chatSubscribeV157 and keeps 1.56's request and client frames", () => {
    expect(entry.contract).toBe(chatSubscribeV157);
    expect(chatSubscribeV157.schemaVersion).toEqual({ major: 1, minor: 57 });
    expect(chatSubscribeV157.openRequestSchema).toBe(
      chatSubscribeV156.openRequestSchema,
    );
    expect(chatSubscribeV157.clientFrameSchema).toBe(
      chatSubscribeV156.clientFrameSchema,
    );
  });
});

describe("portForwardsChanged on a low port", () => {
  it("parses under 1.57 and fails under every older line", () => {
    const frame = portForwardsChangedFrame(80);

    expect(chatSubscribeV157.serverFrameSchema.safeParse(frame).success).toBe(
      true,
    );
    for (const older of [
      chatSubscribeV156,
      chatSubscribeV155,
      chatSubscribeV114,
    ]) {
      expect(older.serverFrameSchema.safeParse(frame).success).toBe(false);
    }
  });

  it("parses under all four lines on port 1024", () => {
    const frame = portForwardsChangedFrame(1024);

    for (const line of [
      chatSubscribeV157,
      chatSubscribeV156,
      chatSubscribeV155,
      chatSubscribeV114,
    ]) {
      expect(line.serverFrameSchema.safeParse(frame).success).toBe(true);
    }
  });
});

describe("chatSubscribeSupportsLowPortForwards", () => {
  it("starts at minor 57 of major 1", () => {
    expect(CHAT_SUBSCRIBE_LOW_PORT_FORWARD_MINOR).toBe(57);
    expect(chatSubscribeSupportsLowPortForwards(null)).toBe(false);
    expect(chatSubscribeSupportsLowPortForwards({ major: 1, minor: 56 })).toBe(
      false,
    );
    expect(chatSubscribeSupportsLowPortForwards({ major: 1, minor: 57 })).toBe(
      true,
    );
    expect(chatSubscribeSupportsLowPortForwards({ major: 1, minor: 58 })).toBe(
      true,
    );
    expect(chatSubscribeSupportsLowPortForwards({ major: 2, minor: 57 })).toBe(
      false,
    );
  });
});
