import { describe, expect, it } from "vitest";
import {
  chatSubscribeV149,
  chatSubscribeV150,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { projectChatServerFrameForVersion } from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import type { ProjectedChatSubscribeServerFrame } from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import {
  assistantRow,
  bothTranscriptsFrame,
  rangeFrame,
  snapshotFrame,
  toolCallBlock,
  transcripts,
} from "./chat-subscribe-frame-fixtures";

const SANDBOX = {
  sandboxId: "sandbox-1",
  hostId: "host-1",
  name: "Build machine",
  os: "linux",
  cpus: 4,
  memoryMb: 8192,
};

function blockDeltaFrame(): ProjectedChatSubscribeServerFrame {
  return {
    kind: "blockDelta",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    event: {
      type: "tool_call.completed",
      blockId: "block-1",
      timestamp: 5,
      toolName: "traycer_sandbox_create",
      agentMessageSend: null,
      sandbox: SANDBOX,
    },
  };
}

// A transcript row as the host stores it: the host's card beside an ordinary
// call, whose `sandbox` is null.
function mixedRow(): Record<string, unknown> {
  return assistantRow([
    toolCallBlock("card", { sandbox: SANDBOX }),
    toolCallBlock("ordinary", {}),
  ]);
}

describe("chat.subscribe sandbox-created stamp negotiation", () => {
  it("drops the host's card for 1.49 from snapshot chat, tail and range, keeping other calls without the key", () => {
    const oldVersion = { major: 1, minor: 49 } as const;
    const snapshot = projectChatServerFrameForVersion(
      bothTranscriptsFrame(mixedRow),
      oldVersion,
    );
    const range = projectChatServerFrameForVersion(
      rangeFrame(mixedRow()),
      oldVersion,
    );

    const projected = [...transcripts(snapshot), ...transcripts(range)];
    expect(projected).toHaveLength(3);
    for (const blocks of projected) {
      expect(blocks.map((block) => block.blockId)).toEqual(["ordinary"]);
      expect(blocks[0]).not.toHaveProperty("sandbox");
    }
    expect(chatSubscribeV149.serverFrameSchema.safeParse(range).success).toBe(
      true,
    );
  });

  it("strips the key from a live event that reaches the 1.49 projection", () => {
    const projected = projectChatServerFrameForVersion(blockDeltaFrame(), {
      major: 1,
      minor: 49,
    });
    if (projected.kind !== "blockDelta") throw new Error("wrong frame");
    expect(projected.event).not.toHaveProperty("sandbox");
  });

  it("preserves the card and the stamp for 1.50 on blockDelta, snapshot and range", () => {
    const frames = chatSubscribeV150.serverFrameSchema;
    const newVersion = { major: 1, minor: 50 } as const;
    const delta = frames.parse(
      projectChatServerFrameForVersion(blockDeltaFrame(), newVersion),
    );
    if (delta.kind !== "blockDelta") throw new Error("wrong frame");
    expect(delta.event).toMatchObject({ sandbox: SANDBOX });

    for (const source of [snapshotFrame(mixedRow()), rangeFrame(mixedRow())]) {
      const parsed = frames.parse(
        projectChatServerFrameForVersion(source, newVersion),
      );
      const [blocks] = transcripts(parsed);
      expect(blocks).toMatchObject([
        { blockId: "card", sandbox: SANDBOX },
        { blockId: "ordinary", sandbox: null },
      ]);
    }
  });
});
