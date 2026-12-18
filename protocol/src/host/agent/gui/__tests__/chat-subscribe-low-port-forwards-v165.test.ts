import { describe, expect, it } from "vitest";
import {
  chatSubscribeServerFrameSchema,
  chatSubscribeV114,
  chatSubscribeV164,
  chatSubscribeV165,
  openChatSubscribeWindowedServerFrameSchema,
} from "../subscribe";
import { assistantRow, snapshotFrame } from "./chat-subscribe-frame-fixtures";

function forward(ports: { target: number; requested: number; bound: number }) {
  return {
    forwardId: "forward-1",
    description: "a forward",
    target: { hostId: "host-b", port: ports.target },
    listen: {
      hostId: "host-a",
      requestedPort: ports.requested,
      boundPort: ports.bound,
    },
    state: "active",
    stateReason: null,
    createdAtMs: 10,
    recentEvents: [],
  };
}

const LOW = forward({ target: 1, requested: 1023, bound: 80 });
const HIGH = forward({ target: 8080, requested: 8080, bound: 8080 });

function changedFrame(portForwards: unknown[]) {
  return {
    kind: "portForwardsChanged",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    portForwards,
  };
}

function windowedSnapshot(portForwards: unknown[]) {
  const base = snapshotFrame(assistantRow([]));
  if (base.kind !== "snapshot") throw new Error("wrong frame");
  const snapshot = base.snapshot as Record<string, unknown>;
  return {
    ...base,
    snapshot: {
      ...snapshot,
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
      history: { version: 1, state: "new" },
      portForwards,
    },
  };
}

const LINE_SCHEMAS = {
  "1.65": chatSubscribeV165.serverFrameSchema,
  "1.64": chatSubscribeV164.serverFrameSchema,
  "1.14": chatSubscribeV114.serverFrameSchema,
};

describe("chat.subscribe@1.65: forwards on ports below 1024", () => {
  it("1.65 and the live open schema read a snapshot with such a forward", () => {
    const frame = windowedSnapshot([LOW]);
    for (const schema of [
      LINE_SCHEMAS["1.65"],
      openChatSubscribeWindowedServerFrameSchema,
    ]) {
      const parsed = schema.parse(frame);
      if (parsed.kind !== "snapshot") throw new Error("expected snapshot");
      expect(parsed.snapshot.portForwards).toEqual([LOW]);
    }
  });

  it("1.65, the live open schema and the live closed schema read a portForwardsChanged frame with such a forward", () => {
    const frame = changedFrame([LOW]);
    for (const schema of [
      LINE_SCHEMAS["1.65"],
      openChatSubscribeWindowedServerFrameSchema,
      chatSubscribeServerFrameSchema,
    ]) {
      const parsed = schema.parse(frame);
      if (parsed.kind !== "portForwardsChanged") {
        throw new Error("expected portForwardsChanged");
      }
      expect(parsed.portForwards).toEqual([LOW]);
    }
  });

  it.each(["1.64", "1.14"] as const)(
    "%s refuses the change frame with such a forward",
    (line) => {
      expect(LINE_SCHEMAS[line].safeParse(changedFrame([LOW])).success).toBe(
        false,
      );
    },
  );

  it("1.64 refuses the snapshot with such a forward", () => {
    expect(
      LINE_SCHEMAS["1.64"].safeParse(windowedSnapshot([LOW])).success,
    ).toBe(false);
  });

  it.each(["1.65", "1.64", "1.14"] as const)(
    "%s reads the change frame when every forward is on 1024 or above",
    (line) => {
      expect(LINE_SCHEMAS[line].safeParse(changedFrame([HIGH])).success).toBe(
        true,
      );
    },
  );

  it.each(["1.65", "1.64"] as const)(
    "%s reads the snapshot when every forward is on 1024 or above",
    (line) => {
      expect(
        LINE_SCHEMAS[line].safeParse(windowedSnapshot([HIGH])).success,
      ).toBe(true);
    },
  );
});
