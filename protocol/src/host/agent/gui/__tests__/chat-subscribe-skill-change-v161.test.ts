import { describe, expect, it } from "vitest";
import { chatSubscribeV161 } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  CHAT_SUBSCRIBE_SKILL_CHANGE_MINOR,
  projectChatServerFrameForVersion,
  type ProjectedChatSubscribeServerFrame,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  assistantRow,
  bothTranscriptsFrame,
  rangeFrame,
  snapshotFrame,
  toolCallBlock,
  transcripts,
} from "./chat-subscribe-frame-fixtures";

const SKILL_CHANGE: ToolCallSkillChange = {
  operation: "update",
  environmentId: "env-1",
  skillId: "skill-1",
  version: "v2",
  name: "notes",
  waiting: false,
};

const SKILL_TOOL = "traycer_save_skill";

function completionFrame(): ProjectedChatSubscribeServerFrame {
  return {
    kind: "blockDelta",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    event: {
      type: "tool_call.completed",
      blockId: "card",
      timestamp: 5,
      toolName: SKILL_TOOL,
      agentMessageSend: null,
      imageResults: [],
      skillChange: SKILL_CHANGE,
    },
  };
}

// A row as the host stores it: the host's skill card beside an ordinary call.
function mixedRow(): Record<string, unknown> {
  return assistantRow([
    toolCallBlock("card", { toolName: SKILL_TOOL, skillChange: SKILL_CHANGE }),
    toolCallBlock("ordinary", { toolName: "Read" }),
  ]);
}

const FIRST_LINE_WITH_SKILL_CHANGE = {
  major: 1,
  minor: CHAT_SUBSCRIBE_SKILL_CHANGE_MINOR,
} as const;

describe("a skill change on the host's card, by the line a peer negotiated", () => {
  it.each([
    { line: "a peer that negotiated nothing", negotiated: null },
    {
      line: "the line below the floor",
      negotiated: {
        major: 1,
        minor: CHAT_SUBSCRIBE_SKILL_CHANGE_MINOR - 1,
      },
    },
  ])(
    "drops the card from every transcript, and the key from a live completion, for $line",
    ({ negotiated }) => {
      const snapshot = projectChatServerFrameForVersion(
        bothTranscriptsFrame(mixedRow),
        negotiated,
      );
      const range = projectChatServerFrameForVersion(
        rangeFrame(mixedRow()),
        negotiated,
      );
      const completion = projectChatServerFrameForVersion(
        completionFrame(),
        negotiated,
      );

      // Dropped, not stripped: without its stamp the card would draw as a
      // second row of the agent's own call.
      const projected = [...transcripts(snapshot), ...transcripts(range)];
      expect(projected).toHaveLength(3);
      for (const blocks of projected) {
        expect(blocks.map((block) => block.blockId)).toEqual(["ordinary"]);
      }
      if (completion.kind !== "blockDelta") throw new Error("wrong frame");
      expect(completion.event).not.toHaveProperty("skillChange");
      expect(completion.event).toMatchObject({
        blockId: "card",
        toolName: SKILL_TOOL,
      });
    },
  );

  it("keeps the card and its stamp in every transcript and on the completion from the floor up", () => {
    const frames = [bothTranscriptsFrame(mixedRow), rangeFrame(mixedRow())].map(
      (frame) =>
        projectChatServerFrameForVersion(frame, FIRST_LINE_WITH_SKILL_CHANGE),
    );
    for (const blocks of frames.flatMap((frame) => transcripts(frame))) {
      expect(blocks).toMatchObject([
        { blockId: "card", skillChange: SKILL_CHANGE },
        { blockId: "ordinary" },
      ]);
    }

    const completion = projectChatServerFrameForVersion(
      completionFrame(),
      FIRST_LINE_WITH_SKILL_CHANGE,
    );
    if (completion.kind !== "blockDelta") throw new Error("wrong frame");
    expect(completion.event).toMatchObject({ skillChange: SKILL_CHANGE });
  });
});

// Kept apart from the rule above: it holds only while `chat.subscribe@1.61`
// is a registered line.
describe("chat.subscribe@1.61 as a registered line", () => {
  it("parses a skill change on a snapshot's tail, a range and a completion, and keeps it", () => {
    const parse = (frame: ProjectedChatSubscribeServerFrame): unknown =>
      chatSubscribeV161.serverFrameSchema.parse(
        projectChatServerFrameForVersion(
          frame,
          chatSubscribeV161.schemaVersion,
        ),
      );

    const [tail] = transcripts(parse(snapshotFrame(mixedRow())));
    const [ranged] = transcripts(parse(rangeFrame(mixedRow())));
    for (const blocks of [tail, ranged]) {
      expect(blocks[0]).toMatchObject({
        blockId: "card",
        skillChange: SKILL_CHANGE,
      });
    }
    expect(parse(completionFrame())).toMatchObject({
      event: { skillChange: SKILL_CHANGE },
    });
  });
});
