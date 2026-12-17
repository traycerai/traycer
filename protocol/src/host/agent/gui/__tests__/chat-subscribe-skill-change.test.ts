import { describe, expect, it } from "vitest";
import { chatSubscribeV160 } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  CHAT_SUBSCRIBE_SKILL_CHANGE_MINOR,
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
  // The newest line that does not carry the stamp.
  const latest = {
    major: 1,
    minor: CHAT_SUBSCRIBE_SKILL_CHANGE_MINOR - 1,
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
