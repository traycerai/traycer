import { describe, expect, it } from "vitest";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import type {
  ContentBlock,
  ToolCallBlock,
  ToolCallPersonReaction,
} from "@traycer/protocol/persistence/epic/content-blocks";

/**
 * The live block a client builds from `tool_call.started` and
 * `tool_call.completed` carries the bot's `personReaction` the completion
 * stamped, as it carries `quotedPersonMessage`
 * (`chat-subscribe-quoted-person-message-v152.test.ts`): kept by a
 * re-completion that omits it, absent from every other block.
 */

const REACTION: ToolCallPersonReaction = {
  messageId: "person-msg-1",
  emoji: "\u{1F44D}",
};

describe("accumulateEvent personReaction", () => {
  function started(blocks: ContentBlock[]): ContentBlock[] {
    return accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 1,
      toolName: "traycer_react",
      agentMessageSend: null,
    });
  }

  function completed(
    blocks: ContentBlock[],
    personReaction: ToolCallPersonReaction | undefined,
  ): ContentBlock[] {
    return accumulateEvent(blocks, {
      type: "tool_call.completed",
      blockId: "tc1",
      timestamp: 2,
      toolName: "traycer_react",
      agentMessageSend: null,
      imageResults: [],
      ...(personReaction === undefined ? {} : { personReaction }),
    });
  }

  function onlyToolCall(blocks: ContentBlock[]): ToolCallBlock {
    const block = blocks[0];
    if (blocks.length !== 1 || block.type !== "tool_call") {
      throw new Error("expected exactly one tool_call block");
    }
    return block;
  }

  it("sets the reaction on the started block when the completion carries it", () => {
    const block = onlyToolCall(completed(started([]), REACTION));
    expect(block.personReaction).toEqual(REACTION);
  });

  it("keeps the reaction through a re-completion that omits it", () => {
    const first = completed(started([]), REACTION);
    const block = onlyToolCall(completed(first, undefined));
    expect(block.personReaction).toEqual(REACTION);
  });

  it("leaves the key off a started block whose completion carries none", () => {
    const block = onlyToolCall(completed(started([]), undefined));
    expect(Object.hasOwn(block, "personReaction")).toBe(false);
  });

  it("sets the reaction on a block created by a completion with no start", () => {
    const block = onlyToolCall(completed([], REACTION));
    expect(block.personReaction).toEqual(REACTION);
  });

  it("leaves the key off a block created by a completion with no start and no reaction", () => {
    const block = onlyToolCall(completed([], undefined));
    expect(Object.hasOwn(block, "personReaction")).toBe(false);
  });

  it("carries a clear: a completion whose reaction has a null emoji", () => {
    const clear: ToolCallPersonReaction = {
      messageId: "person-msg-1",
      emoji: null,
    };
    const block = onlyToolCall(completed(started([]), clear));
    expect(block.personReaction).toEqual(clear);
  });

  it("replaces the old reaction when a re-completion carries a different one", () => {
    const other: ToolCallPersonReaction = {
      messageId: "person-msg-2",
      emoji: "\u{1F440}",
    };
    const first = completed(started([]), REACTION);
    const block = onlyToolCall(completed(first, other));
    expect(block.personReaction).toEqual(other);
  });
});
