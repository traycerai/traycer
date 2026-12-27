import { describe, expect, it } from "vitest";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import { runtimeEventSchema } from "@traycer/protocol/host/agent/gui/agent-runtime";
import {
  contentBlockSchema,
  type ContentBlock,
} from "@traycer/protocol/persistence/epic/schemas";
import { toolCallBlock } from "./chat-subscribe-frame-fixtures";
import { APPROVAL_BLOCK, STAMPS } from "./outside-conversations-fixtures";

const STARTED = runtimeEventSchema.parse({
  type: "tool_call.started",
  blockId: "post-1",
  timestamp: 1,
  toolName: "traycer_post",
});

function complete(
  blocks: ContentBlock[],
  stamps: Record<string, unknown>,
): ContentBlock {
  const [block] = accumulateEvent(
    blocks,
    runtimeEventSchema.parse({
      type: "tool_call.completed",
      blockId: "post-1",
      timestamp: 2,
      toolName: "traycer_post",
      agentMessageSend: null,
      imageResults: [],
      ...stamps,
    }),
  );
  return block;
}

describe.each([
  { seen: "from its start", prior: () => accumulateEvent([], STARTED) },
  { seen: "first at its completion", prior: (): ContentBlock[] => [] },
])("accumulating a call seen $seen", ({ prior }) => {
  it("leaves the three stamps of its completion on the block", () => {
    expect(complete(prior(), STAMPS)).toMatchObject(STAMPS);
  });

  it("adds none of the keys without them", () => {
    const block = complete(prior(), {});

    for (const key of Object.keys(STAMPS)) {
      expect(Object.hasOwn(block, key)).toBe(false);
    }
  });
});

describe("the message a text or a question answers", () => {
  const { answersEvent } = STAMPS;

  it("stays on a text block through a delta that names none", () => {
    const delta = {
      type: "text.delta",
      blockId: "text-1",
      timestamp: 1,
      delta: "Looking",
    };
    const first = accumulateEvent(
      [],
      runtimeEventSchema.parse({ ...delta, answersEvent }),
    );

    const [block] = accumulateEvent(first, runtimeEventSchema.parse(delta));

    expect(block).toMatchObject({ text: "LookingLooking", answersEvent });
  });

  it("is put on a question's block", () => {
    const [block] = accumulateEvent(
      [],
      runtimeEventSchema.parse({
        type: "interview.requested",
        blockId: "interview-1",
        timestamp: 1,
        toolName: "ask_user",
        questions: [],
        answersEvent,
      }),
    );

    expect(block).toMatchObject({ answersEvent });
  });
});

describe("a post completed twice", () => {
  const posted = {
    ...STAMPS.connectorPost,
    status: "posted",
    cause: null,
  };
  const checking = { ...posted, status: "checking" };
  const after = (first: Record<string, unknown>) =>
    accumulateEvent(
      [],
      runtimeEventSchema.parse({
        type: "tool_call.completed",
        blockId: "post-1",
        timestamp: 1,
        toolName: "traycer_post",
        agentMessageSend: null,
        imageResults: [],
        connectorPost: first,
      }),
    );

  it("stays posted when a late check of the same send arrives", () => {
    expect(complete(after(posted), { connectorPost: checking })).toMatchObject({
      connectorPost: posted,
    });
  });

  it.each([
    { name: "after it failed", first: STAMPS.connectorPost, next: checking },
    {
      name: "for another send",
      first: posted,
      next: { ...checking, sendId: "send-2" },
    },
  ])("is checked again $name", ({ first, next }) => {
    expect(complete(after(first), { connectorPost: next })).toMatchObject({
      connectorPost: next,
    });
  });
});

describe("accumulating a connector line stamped later", () => {
  const toolCall = contentBlockSchema.parse(toolCallBlock("card-1", {}));
  const approval = contentBlockSchema.parse(APPROVAL_BLOCK);
  const later = { ...STAMPS.connectorLine, level: "mentions" };

  function stamp(
    blocks: ContentBlock[],
    event: Record<string, unknown>,
  ): ContentBlock[] {
    return accumulateEvent(
      blocks,
      runtimeEventSchema.parse({
        type: "connector_line.stamped",
        blockId: "card-1",
        timestamp: 6,
        ...event,
      }),
    );
  }

  it.each([
    { blockType: "tool_call", block: toolCall },
    { blockType: "approval", block: approval },
  ])("puts it on the $blockType block", ({ blockType, block }) => {
    expect(
      stamp([block], { blockType, connectorLine: STAMPS.connectorLine }),
    ).toEqual([{ ...block, connectorLine: STAMPS.connectorLine }]);
  });

  it.each([
    {
      case: "for a block it doesn't have",
      block: toolCall,
      event: {
        blockId: "card-2",
        blockType: "tool_call",
        connectorLine: STAMPS.connectorLine,
      },
    },
    {
      case: "for the other type of block with that id",
      block: toolCall,
      event: { blockType: "approval", connectorLine: STAMPS.connectorLine },
    },
    {
      case: "for a block that has a line",
      block: contentBlockSchema.parse({
        ...APPROVAL_BLOCK,
        connectorLine: STAMPS.connectorLine,
      }),
      event: { blockType: "approval", connectorLine: later },
    },
    {
      case: "for a waiting trigger card",
      block: contentBlockSchema.parse(
        toolCallBlock("card-1", {
          deferredTriggerProposal: {
            catalogueId: "sentry",
            scopeKey: "project:checkout-web",
            eventKind: "issue.created",
            filters: {},
            reason: "Find fatal checkout errors.",
            state: "waiting",
          },
        }),
      ),
      event: { blockType: "tool_call", connectorLine: STAMPS.connectorLine },
    },
    {
      case: "without a line",
      block: toolCall,
      event: { blockType: "tool_call" },
    },
  ])("changes nothing $case", ({ block, event }) => {
    expect(stamp([block], event)).toStrictEqual([block]);
  });
});
