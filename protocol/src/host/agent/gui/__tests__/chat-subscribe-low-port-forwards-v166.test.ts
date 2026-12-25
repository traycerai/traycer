import { describe, expect, it } from "vitest";
import {
  chatSubscribeServerFrameSchema,
  chatSubscribeV114,
  chatSubscribeV164,
  chatSubscribeV165,
  chatSubscribeV166,
  openChatSubscribeWindowedServerFrameSchema,
} from "../subscribe";
import { hostStreamRpcRegistry } from "../../../registry";
import {
  chatPortForwardSchema,
  portForwardReadableBeforeLowPorts,
} from "../../../port-forward";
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
  "1.66": chatSubscribeV166.serverFrameSchema,
  "1.65": chatSubscribeV165.serverFrameSchema,
  "1.64": chatSubscribeV164.serverFrameSchema,
  "1.14": chatSubscribeV114.serverFrameSchema,
};

describe("chat.subscribe@1.66: forwards on ports below 1024", () => {
  it("1.66 and the live open schema read a snapshot with such a forward", () => {
    const frame = windowedSnapshot([LOW]);
    for (const schema of [
      LINE_SCHEMAS["1.66"],
      openChatSubscribeWindowedServerFrameSchema,
    ]) {
      const parsed = schema.parse(frame);
      if (parsed.kind !== "snapshot") throw new Error("expected snapshot");
      expect(parsed.snapshot.portForwards).toEqual([LOW]);
    }
  });

  it("1.66, the live open schema and the live closed schema read a portForwardsChanged frame with such a forward", () => {
    const frame = changedFrame([LOW]);
    for (const schema of [
      LINE_SCHEMAS["1.66"],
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

  it.each(["1.65", "1.64", "1.14"] as const)(
    "%s refuses the change frame with such a forward",
    (line) => {
      expect(LINE_SCHEMAS[line].safeParse(changedFrame([LOW])).success).toBe(
        false,
      );
    },
  );

  it.each(["1.65", "1.64"] as const)(
    "%s refuses the snapshot with such a forward",
    (line) => {
      expect(
        LINE_SCHEMAS[line].safeParse(windowedSnapshot([LOW])).success,
      ).toBe(false);
    },
  );

  it.each(["1.66", "1.65", "1.64", "1.14"] as const)(
    "%s reads the change frame when every forward is on 1024 or above",
    (line) => {
      expect(LINE_SCHEMAS[line].safeParse(changedFrame([HIGH])).success).toBe(
        true,
      );
    },
  );

  it.each(["1.66", "1.65", "1.64"] as const)(
    "%s reads the snapshot when every forward is on 1024 or above",
    (line) => {
      expect(
        LINE_SCHEMAS[line].safeParse(windowedSnapshot([HIGH])).success,
      ).toBe(true);
    },
  );
});

describe("chat.subscribe 1.14 to 1.65: a forward with any port below 1024", () => {
  const versions = hostStreamRpcRegistry["chat.subscribe"][1].versions;
  const minors = Object.keys(versions)
    .map(Number)
    .filter((minor) => minor >= 14);
  const HIGH_ONE = { ...HIGH, forwardId: "high" };
  const LOW_FORWARDS = {
    "low target": forward({ target: 80, requested: 8080, bound: 8080 }),
    "low requested": forward({ target: 8080, requested: 80, bound: 8080 }),
    "low bound": forward({ target: 8080, requested: 8080, bound: 80 }),
    "low target, unbound": {
      ...forward({ target: 80, requested: 8080, bound: 8080 }),
      listen: {
        hostId: "host-a",
        requestedPort: 8080,
        boundPort: null,
      },
    },
  };

  it("covers every line from 1.14 to 1.71", () => {
    expect(minors).toEqual(Array.from({ length: 58 }, (_, i) => i + 14));
  });

  it.each(Object.entries(LOW_FORWARDS))(
    "%s: every line refuses it, and reads the frame once it is left out",
    (_name, low) => {
      const lowForward = { ...low, forwardId: "low" };
      const frame = changedFrame([HIGH_ONE, lowForward]);
      const readable = [HIGH_ONE, lowForward]
        .map((item) => chatPortForwardSchema.parse(item))
        .filter(portForwardReadableBeforeLowPorts);
      expect(readable.map((item) => item.forwardId)).toEqual(["high"]);
      const filtered = changedFrame(readable);
      const misjudged: number[] = [];
      const unreadable: number[] = [];
      for (const minor of minors) {
        const schema = versions[minor].contract.serverFrameSchema;
        const unfiltered = schema.safeParse(frame).success;
        if (minor < 66 ? unfiltered : !unfiltered) misjudged.push(minor);
        if (!schema.safeParse(filtered).success) unreadable.push(minor);
      }
      const live = chatSubscribeV166.serverFrameSchema.parse(frame);
      expect(
        live.kind === "portForwardsChanged"
          ? live.portForwards.map((item) => item.forwardId)
          : [],
      ).toEqual(["high", "low"]);
      expect(misjudged).toEqual([]);
      expect(unreadable).toEqual([]);
    },
  );
});
