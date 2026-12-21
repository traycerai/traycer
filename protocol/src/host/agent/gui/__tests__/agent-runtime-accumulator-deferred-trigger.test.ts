import { describe, expect, it } from "vitest";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import {
  type RuntimeEvent,
  runtimeEventSchema,
  toolCallCompletedEventSchemaPreDeferredTriggerProposal,
} from "@traycer/protocol/host/agent/gui/agent-runtime";
import type {
  DeferredTriggerProposalStamp,
  TriggerProposalStamp,
} from "@traycer/protocol/persistence/epic/connector-proposal";
import {
  toolCallBlockSchema,
  toolCallBlockSchemaPreDeferredTriggerProposal,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type { ContentBlock } from "@traycer/protocol/persistence/epic/schemas";
import { toolCallBlock } from "./chat-subscribe-frame-fixtures";

const RULE = {
  catalogueId: "sentry",
  scopeKey: "project:checkout-web",
  eventKind: "issue.created",
  filters: { levels: ["fatal"] },
  reason: "Find fatal checkout errors.",
};
const WAITING: DeferredTriggerProposalStamp = { ...RULE, state: "waiting" };
const NORMAL: TriggerProposalStamp = {
  ...RULE,
  scopeLabel: "checkout-web",
  installSnapshot: { state: "connected", installKeys: ["install-1"] },
  dismissed: false,
};
const TOOL = "traycer_propose_trigger";
const PERSON_SEND = {
  receiverAgentId: "person",
  message: "hello",
  responseId: null,
  expectReply: false,
};

const IMAGE = {
  attachmentHash: "a".repeat(64),
  mediaType: "image/png",
  byteLength: 100,
  width: 10,
  height: 10,
  alt: null,
  revisedPrompt: null,
  filePath: null,
} as const;

const TODO_ITEMS = [
  {
    id: "1",
    text: "write tests",
    status: "pending",
    priority: null,
    activeForm: null,
    action: "create",
  },
];

function event(blockId: string, extra: Record<string, unknown>) {
  return {
    type: "tool_call.completed",
    blockId,
    timestamp: 1,
    toolName: TOOL,
    agentMessageSend: null,
    imageResults: [],
    ...extra,
  };
}

function accumulate(
  blocks: ContentBlock[],
  blockId: string,
  extra: Record<string, unknown>,
) {
  return accumulateEvent(
    blocks,
    runtimeEventSchema.parse(event(blockId, extra)),
  );
}

function callOf(blocks: readonly ContentBlock[], blockId: string) {
  const block = blocks.find((candidate) => candidate.blockId === blockId);
  if (block?.type !== "tool_call")
    throw new Error(`expected tool call ${blockId}`);
  return block;
}

describe("the waiting stamp on events and blocks", () => {
  it("requires a standalone completion without a competing card or tool result", () => {
    const waiting = { deferredTriggerProposal: WAITING };
    const others = [
      { triggerProposal: NORMAL },
      {
        connectorProposal: {
          catalogueId: "github",
          reason: "Find issues.",
          dismissed: false,
        },
      },
      { agentMessageSend: PERSON_SEND },
      { imageResults: [IMAGE] },
      { backgroundOutput: { stdout: "out", stderr: "", truncated: false } },
      { backgroundTask: true },
    ];
    const block = (extra: Record<string, unknown>) =>
      toolCallBlockSchema.safeParse(
        toolCallBlock("b", { toolName: TOOL, ...extra }),
      ).success;
    expect(runtimeEventSchema.safeParse(event("b", waiting)).success).toBe(
      true,
    );
    expect(block(waiting)).toBe(true);
    const { imageResults: _eventImages, ...noImages } = event("b", waiting);
    const { imageResults: _blockImages, ...noBlockImages } = toolCallBlock(
      "b",
      { toolName: TOOL, ...waiting },
    );
    expect(runtimeEventSchema.safeParse(noImages).success).toBe(true);
    expect(toolCallBlockSchema.safeParse(noBlockImages).success).toBe(true);
    // Each payload is valid alone, so only the waiting stamp can refuse it.
    for (const other of others) {
      expect(runtimeEventSchema.safeParse(event("b", other)).success).toBe(
        true,
      );
      expect(block(other)).toBe(true);
      expect(
        runtimeEventSchema.safeParse(event("b", { ...waiting, ...other }))
          .success,
      ).toBe(false);
      expect(block({ ...waiting, ...other })).toBe(false);
    }
    const todo = { taskTodoItems: TODO_ITEMS };
    for (const other of [
      { status: "streaming" },
      { error: "failed" },
      todo,
      { taskTodoItems: [] },
    ]) {
      expect(block(other)).toBe(true);
      expect(block({ ...waiting, ...other })).toBe(false);
    }
    expect(
      Object.hasOwn(
        runtimeEventSchema.parse(event("b", { ...waiting, ...todo })),
        "taskTodoItems",
      ),
    ).toBe(false);
    expect(
      runtimeEventSchema.safeParse(
        event("b", {
          ...waiting,
          backgroundOutput: null,
          backgroundTask: false,
        }),
      ).success,
    ).toBe(true);
    expect(block({ ...waiting, backgroundTask: null })).toBe(true);
  });

  it("is dropped by the frozen leaves", () => {
    const completion =
      toolCallCompletedEventSchemaPreDeferredTriggerProposal.parse(
        event("b", { deferredTriggerProposal: WAITING }),
      );
    const block = toolCallBlockSchemaPreDeferredTriggerProposal.parse(
      toolCallBlock("b", { toolName: TOOL, deferredTriggerProposal: WAITING }),
    );
    expect(Object.hasOwn(completion, "deferredTriggerProposal")).toBe(false);
    expect(Object.hasOwn(block, "deferredTriggerProposal")).toBe(false);
  });
});

describe("accumulating a waiting trigger", () => {
  it("builds the block from its completion with the waiting stamp alone", () => {
    const call = callOf(
      accumulate([], "card", { deferredTriggerProposal: WAITING }),
      "card",
    );
    expect(call.deferredTriggerProposal).toEqual(WAITING);
    expect(Object.hasOwn(call, "triggerProposal")).toBe(false);
  });

  it("keeps only the image when a host-built completion also carries a waiting stamp", () => {
    const unparsed: RuntimeEvent = {
      type: "tool_call.completed",
      blockId: "card",
      timestamp: 1,
      toolName: TOOL,
      agentMessageSend: null,
      imageResults: [IMAGE],
      deferredTriggerProposal: WAITING,
    };

    for (const prior of [[], accumulate([], "card", {})]) {
      const call = callOf(accumulateEvent(prior, unparsed), "card");
      expect(call.imageResults).toEqual([IMAGE]);
      expect(Object.hasOwn(call, "deferredTriggerProposal")).toBe(false);
    }
  });

  it("preserves an earlier image when a waiting completion arrives later", () => {
    const imaged = accumulate([], "card", { imageResults: [IMAGE] });
    const after = accumulate(imaged, "card", {
      deferredTriggerProposal: WAITING,
    });

    expect(after).toBe(imaged);
    expect(callOf(after, "card").imageResults).toEqual([IMAGE]);
  });

  it("sets the stamp on a plain call in place, and moves its state only through refreshed rows", () => {
    let blocks = accumulate([], "before", { toolName: "Read" });
    blocks = accumulate(blocks, "card", {});
    blocks = accumulate(blocks, "after", { toolName: "Read" });
    const neighbours = [callOf(blocks, "before"), callOf(blocks, "after")];

    blocks = accumulate(blocks, "card", { deferredTriggerProposal: WAITING });
    expect(blocks.map((block) => block.blockId)).toEqual([
      "before",
      "card",
      "after",
    ]);
    expect(callOf(blocks, "card").deferredTriggerProposal).toEqual(WAITING);
    expect([callOf(blocks, "before"), callOf(blocks, "after")]).toEqual(
      neighbours,
    );

    for (const extra of [
      { deferredTriggerProposal: { ...WAITING, state: "dismissed" } },
      {},
    ]) {
      expect(accumulate(blocks, "card", extra)).toBe(blocks);
    }
  });

  it("replaces the waiting stamp in place with the normal stamp", () => {
    let blocks = accumulate([], "before", { toolName: "Read" });
    blocks = accumulate(blocks, "card", { deferredTriggerProposal: WAITING });

    blocks = accumulate(blocks, "card", { triggerProposal: NORMAL });

    expect(blocks.map((block) => block.blockId)).toEqual(["before", "card"]);
    const card = callOf(blocks, "card");
    expect(card.triggerProposal).toEqual(NORMAL);
    expect(Object.hasOwn(card, "deferredTriggerProposal")).toBe(false);
  });

  it("never lets a later waiting or dismissed stamp displace a normal card", () => {
    const normal = accumulate([], "card", { triggerProposal: NORMAL });
    const after = accumulate(normal, "card", {
      deferredTriggerProposal: { ...WAITING, state: "dismissed" },
    });
    expect(after).toBe(normal);
    expect(callOf(after, "card").triggerProposal).toEqual(NORMAL);
    expect(
      Object.hasOwn(callOf(after, "card"), "deferredTriggerProposal"),
    ).toBe(false);
  });

  it.each(["disconnected", "unavailable", "dismissed"] as const)(
    "ignores a normal completion once the waiting card is %s",
    (state) => {
      const settled = accumulate([], "card", {
        deferredTriggerProposal: { ...WAITING, state },
      });

      const after = accumulate(settled, "card", { triggerProposal: NORMAL });

      expect(after).toBe(settled);
      expect(callOf(after, "card").deferredTriggerProposal?.state).toBe(state);
      expect(Object.hasOwn(callOf(after, "card"), "triggerProposal")).toBe(
        false,
      );
    },
  );

  it.each([
    {
      type: "tool_call.started",
      blockId: "card",
      timestamp: 2,
      toolName: TOOL,
    },
    {
      type: "tool_call.errored",
      blockId: "card",
      timestamp: 2,
      toolName: TOOL,
      error: "late failure",
    },
    {
      type: "request.stamped",
      blockId: "card",
      timestamp: 2,
      blockType: "tool_call",
      request: {
        requestId: "request-1",
        input: null,
        secret: null,
        settlement: null,
      },
    },
  ])("ignores a late $type on an untouched waiting card", (late) => {
    const waiting = accumulate([], "card", {
      deferredTriggerProposal: WAITING,
    });

    expect(accumulateEvent(waiting, runtimeEventSchema.parse(late))).toBe(
      waiting,
    );
  });
});
