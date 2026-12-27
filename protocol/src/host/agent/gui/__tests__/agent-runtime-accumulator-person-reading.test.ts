import { describe, expect, it } from "vitest";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type {
  ContentBlock,
  ToolCallBlock,
} from "@traycer/protocol/persistence/epic/content-blocks";
import { personMessageOf } from "@traycer/protocol/persistence/chat-transcript/person-message";

describe("accumulateEvent person reply reading", () => {
  function completed(
    blocks: ContentBlock[],
    reading: ToolCallBlock["reading"],
  ): ContentBlock[] {
    return accumulateEvent(blocks, {
      type: "tool_call.completed",
      blockId: "reply-1",
      timestamp: 2,
      toolName: "traycer_reply",
      agentMessageSend: {
        receiverAgentId: COURIER_PERSON_RECIPIENT,
        message: "Checkpoint saved.",
        responseId: null,
        expectReply: false,
      },
      imageResults: [],
      ...(reading === undefined ? {} : { reading }),
    });
  }

  function replyBlock(blocks: ContentBlock[]): ToolCallBlock {
    const block = blocks[0];
    if (blocks.length !== 1 || block.type !== "tool_call")
      throw new Error("expected exactly one tool_call block");
    return block;
  }

  it("reads an accepted reply mark from the completed event after replay", () => {
    const first = replyBlock(completed([], "skippable"));
    const replayed = replyBlock(completed([first], undefined));

    expect(personMessageOf(replayed)).toMatchObject({
      text: "Checkpoint saved.",
      reading: "skippable",
      reached: true,
    });
  });

  it("applies the mark when completion updates an existing block", () => {
    const first = completed([], undefined);
    const updated = replyBlock(completed(first, "must_read"));
    expect(personMessageOf(updated)).toMatchObject({
      reading: "must_read",
      reached: true,
    });
  });
});
