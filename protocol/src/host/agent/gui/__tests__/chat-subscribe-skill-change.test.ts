import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { chatSubscribeV160 } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  projectChatServerFrameForVersion,
  type ProjectedChatSubscribeServerFrame,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import {
  assistantRow,
  bothTranscriptsFrame,
  rangeFrame,
  toolCallBlock,
  transcripts,
} from "./chat-subscribe-frame-fixtures";

const SKILL_CHANGE = {
  operation: "update",
  environmentId: "env_01J0000000000000000000000A",
  skillId: "00000000-0000-4000-8000-0000000000a1",
  version: "00000000-0000-4000-8000-0000000000f2",
  name: "deploy",
  waiting: false,
};

// A transcript row as the host stores it: the card of a changed skill beside
// a call that has no stamp, one with the key absent and one holding it undefined.
function mixedRow(): Record<string, unknown> {
  return assistantRow([
    toolCallBlock("card", { skillChange: SKILL_CHANGE }),
    toolCallBlock("ordinary", {}),
    toolCallBlock("undefined-stamp", { skillChange: undefined }),
  ]);
}

describe("chat.subscribe skill-change stamp negotiation", () => {
  // No line carries the stamp yet, so the latest line is the newest peer there is.
  const latest = {
    major: 1,
    minor: hostStreamRpcRegistry["chat.subscribe"][1].latestMinor,
  } as const;

  it("drops the card of a changed skill from snapshot chat, tail and range, keeping a call whose stamp is absent or undefined", () => {
    const snapshot = projectChatServerFrameForVersion(
      bothTranscriptsFrame(mixedRow),
      latest,
    );
    const range = projectChatServerFrameForVersion(
      rangeFrame(mixedRow()),
      latest,
    );

    const projected = [...transcripts(snapshot), ...transcripts(range)];
    expect(projected).toHaveLength(3);
    for (const blocks of projected)
      expect(blocks.map((block) => block.blockId)).toEqual([
        "ordinary",
        "undefined-stamp",
      ]);
    expect(chatSubscribeV160.serverFrameSchema.safeParse(range).success).toBe(
      true,
    );
  });

  it("keeps the stamp off a live completion that reaches the projection", () => {
    const completion: ProjectedChatSubscribeServerFrame = {
      kind: "blockDelta",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: "chat-1",
      event: {
        type: "tool_call.completed",
        blockId: "card",
        timestamp: 5,
        toolName: "traycer_save_skill",
        agentMessageSend: null,
        skillChange: SKILL_CHANGE,
      },
    };

    const projected = projectChatServerFrameForVersion(completion, latest);

    if (projected.kind !== "blockDelta") throw new Error("wrong frame");
    expect(projected.event).not.toHaveProperty("skillChange");
  });
});
