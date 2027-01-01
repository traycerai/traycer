import { displayOrder } from "@traycer/protocol/persistence/chat-transcript/focused-body";
import {
  settledFocusedPart,
  settledFocusedRows,
  type FocusedPart,
} from "@traycer/protocol/persistence/chat-transcript/focused-parts";
import { focusedTurnSlices } from "@traycer/protocol/persistence/chat-transcript/focused-turn";
import { planAssistantTurnRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";
import { beforeEach, describe, expect, it } from "vitest";
import {
  approval,
  artifactOperation,
  assistantTurn,
  assistantTurnWith,
  commandBlock,
  errorBlock,
  fileChange,
  INPUT_REQUEST_STAMP,
  interview,
  parseBlock,
  PERMISSION_REQUEST_STAMP,
  PERSON_SENDER,
  REACTION_STAMP,
  reasoning,
  RECEIPT_PROVIDER_NOTICE,
  resetBlockSeq,
  sendToPerson,
  steer,
  subagent,
  text,
  toolCall,
  userMessageWith,
  type Block,
} from "./support/focused-records";

const ANSWERED = {
  outcome: "answered",
  at: 5,
  by: "owner",
  answers: [],
  note: null,
};

function settle(blocks: readonly Block[]): FocusedPart {
  const record = assistantTurn(blocks, "t-1");
  if (record.role !== "assistant") throw new Error("expected assistant");
  const steeredUsers = new Map(
    ["m-s1", "m-s2"].map((messageId) => [
      messageId,
      userMessageWith(messageId, PERSON_SENDER, { type: "doc" }, {}),
    ]),
  );
  return settledFocusedPart({ record, steeredUsers });
}

function copyOf(blocks: readonly Block[]): readonly OpenContentBlock[] {
  const part = settle(blocks);
  if (!part.settled) throw new Error(`held: ${part.hold}`);
  return part.copy.blocks;
}

interface HoldCase {
  readonly name: string;
  /** Holds the part back. */
  readonly held: () => readonly Block[];
  /** The same part without what holds it, which settles. */
  readonly control: () => readonly Block[];
}

function sendToAgent(extra: Block): Block {
  return toolCall({
    toolName: "traycer_send_message",
    agentMessageSend: {
      receiverAgentId: "agent-2",
      message: "go",
      responseId: null,
      expectReply: false,
    },
    ...extra,
  });
}

function decidedApproval(settlement: typeof ANSWERED | null): Block {
  return approval({
    decision: { approved: true, reason: null },
    request: { ...INPUT_REQUEST_STAMP, settlement },
  });
}

/** The same block, finished or not, after a private step. */
function after(block: Block): readonly Block[] {
  return [reasoning({}), block];
}

const HOLD_CASES: readonly HoldCase[] = [
  {
    name: "a step still streaming",
    held: () => after(toolCall({ status: "streaming" })),
    control: () => after(toolCall({})),
  },
  {
    name: "a text still streaming",
    held: () => after(text({ status: "streaming" })),
    control: () => after(text({})),
  },
  {
    name: "a card still streaming",
    held: () => after(subagent({ status: "streaming" })),
    control: () => after(subagent({})),
  },
  {
    name: "a question waiting",
    held: () => after(interview({ status: "streaming", outcome: null })),
    control: () => after(interview({ outcome: "answered" })),
  },
  {
    name: "an approval waiting",
    held: () => after(approval({ status: "streaming" })),
    control: () =>
      after(approval({ decision: { approved: true, reason: null } })),
  },
  {
    name: "a request waiting",
    held: () => after(toolCall({ request: INPUT_REQUEST_STAMP })),
    control: () =>
      after(
        toolCall({
          request: { ...INPUT_REQUEST_STAMP, settlement: ANSWERED },
        }),
      ),
  },
  {
    name: "a request waiting on an approval already decided",
    held: () => after(decidedApproval(null)),
    control: () => after(decidedApproval(ANSWERED)),
  },
  {
    name: "a block id it holds twice",
    held: () => [toolCall({ blockId: "one" }), toolCall({ blockId: "one" })],
    control: () => [toolCall({ blockId: "one" }), toolCall({ blockId: "two" })],
  },
  {
    name: "a send to an agent still going out",
    held: () => after(sendToAgent({ status: "streaming" })),
    control: () => after(sendToAgent({})),
  },
  {
    name: "an error outside a card",
    held: () => [reasoning({}), errorBlock({})],
    control: () => [reasoning({})],
  },
  {
    name: "a routing receipt",
    held: () => [
      reasoning({}),
      text({ text: "", providerNotice: RECEIPT_PROVIDER_NOTICE }),
    ],
    control: () => [reasoning({})],
  },
  {
    name: "a recovery reply",
    held: () => [
      reasoning({}),
      text({ externalReply: { sendId: "s-1", status: "posted" } }),
    ],
    control: () => [reasoning({}), text({})],
  },
  {
    name: "a block under a call",
    held: () => [
      toolCall({ blockId: "call" }),
      reasoning({ parentBlockId: "call" }),
    ],
    control: () => [
      subagent({ blockId: "call" }),
      reasoning({ parentBlockId: "call" }),
    ],
  },
  {
    name: "a block under a card of another part",
    held: () => [reasoning({ parentBlockId: "card" })],
    control: () => [
      subagent({ blockId: "card" }),
      reasoning({ parentBlockId: "card" }),
    ],
  },
  {
    name: "a reaction under a card",
    held: () => [
      subagent({ blockId: "card" }),
      toolCall({
        toolName: "traycer_react",
        parentBlockId: "card",
        personReaction: REACTION_STAMP,
      }),
    ],
    control: () => [subagent({ blockId: "card" })],
  },
  {
    name: "an HTML card placed before the record's first block",
    held: () => [
      toolCall({ timestamp: 100 }),
      artifactOperation({ timestamp: 50 }),
    ],
    control: () => [
      toolCall({ timestamp: 100 }),
      artifactOperation({ timestamp: 150 }),
    ],
  },
];

beforeEach(() => {
  resetBlockSeq();
});

describe("settledFocusedPart holds a part back", () => {
  it.each(HOLD_CASES)("$name", ({ held, control }) => {
    expect(settle(control()).settled).toBe(true);
    expect(settle(held()).settled).toBe(false);
  });
});

describe("settledFocusedPart's copy of a settled part", () => {
  it("holds no private text, input or output", () => {
    const copy = copyOf([
      reasoning({ content: "PRIVATE-thinking" }),
      text({ text: "PRIVATE-prose" }),
      toolCall({
        inputSummary: "PRIVATE-summary",
        inputDetail: { kind: "command", command: "PRIVATE-input" },
        progress: "PRIVATE-progress",
        backgroundOutput: {
          stdout: "PRIVATE-stdout",
          stderr: "PRIVATE-stderr",
          truncated: false,
        },
      }),
      commandBlock({ command: "PRIVATE-command", cwd: "PRIVATE-cwd" }),
      subagent({
        blockId: "card",
        task: "PRIVATE-task",
        result: "PRIVATE-result",
        progressUpdates: ["PRIVATE-update"],
      }),
      toolCall({ parentBlockId: "card", inputSummary: "PRIVATE-nested" }),
      sendToPerson({ inputSummary: "PRIVATE-send-input" }),
    ]);
    expect(JSON.stringify(copy)).not.toContain("PRIVATE");
  });

  const EDIT = {
    operation: "edit",
    diffSource: "snapshot",
    beforeHash: "h1",
    afterHash: "h2",
    additions: 3,
    deletions: 1,
    reason: "snapshot",
  };

  it.each([
    {
      name: "an asking edit with its sibling edits",
      edits: () => [
        fileChange({
          ...EDIT,
          blockId: "ap:file-change:0",
          filePath: "a.ts",
          request: {
            ...PERMISSION_REQUEST_STAMP,
            settlement: { ...ANSWERED, outcome: "allowedOnce" },
          },
        }),
        fileChange({ ...EDIT, blockId: "ap:file-change:1", filePath: "b.ts" }),
      ],
    },
    {
      name: "an edit row above 0 whose row 0 is not in the record",
      edits: () => [
        fileChange({ ...EDIT, blockId: "ap:file-change:1", filePath: "b.ts" }),
      ],
    },
  ])("keeps every edit of $name", ({ edits }) => {
    const whole = edits();
    const copy = copyOf([reasoning({}), ...whole]);
    expect(copy.filter((block) => block.type === "file_change")).toMatchObject(
      whole.map((block) => ({
        ...EDIT,
        blockId: block["blockId"],
        filePath: block["filePath"],
      })),
    );
  });

  it("keeps the to-do steps without their inputs", () => {
    const step = {
      id: "a",
      text: "the task",
      status: "pending",
      priority: null,
      activeForm: null,
      action: "create",
    };
    const copy = copyOf([
      toolCall({
        blockId: "create",
        toolName: "TaskCreate",
        taskTodoItems: [step],
        inputSummary: "PRIVATE-summary",
        inputDetail: { kind: "command", command: "PRIVATE-input" },
      }),
    ]);
    expect(copy).toMatchObject([{ blockId: "create", taskTodoItems: [step] }]);
    expect(JSON.stringify(copy)).not.toContain("PRIVATE");
  });

  it("keeps a block in every run between two steers", () => {
    const copy = copyOf([
      reasoning({}),
      steer({ blockId: "s1", messageId: "m-s1" }),
      reasoning({}),
      toolCall({}),
      steer({ blockId: "s2", messageId: "m-s2" }),
      reasoning({}),
    ]);
    const runs: number[] = [0];
    const steers: string[] = [];
    for (const block of copy) {
      if (block.type === "steer") {
        steers.push(block.blockId);
        runs.push(0);
      } else {
        runs[runs.length - 1] += 1;
      }
    }
    expect(steers).toEqual(["s1", "s2"]);
    expect(Math.min(...runs)).toBeGreaterThan(0);
  });

  it("keeps the resume its turn opens on, without what triggered it", () => {
    const resume = {
      blockId: "resume",
      type: "autonomous_resume",
      status: "completed",
      timestamp: 5,
      parentBlockId: null,
      deliveryPlacement: "turn_start",
      triggers: [
        {
          kind: "command",
          title: "PRIVATE-title",
          status: "completed",
          summary: "PRIVATE-summary",
        },
      ],
    };
    const [first] = copyOf([resume, reasoning({})]);
    expect(first).toMatchObject({ blockId: "resume", type: resume.type });
    expect(JSON.stringify(first)).not.toContain("PRIVATE");
  });

  it("shrinks a part of private steps alone to a stub on each side of its last text", () => {
    const copy = copyOf(
      [1, 2, 3].flatMap(() => [
        reasoning({ content: "PRIVATE-thinking" }),
        toolCall({ inputSummary: "PRIVATE-summary" }),
        text({ text: "PRIVATE-prose" }),
      ]),
    );
    expect(copy.map((block) => block.type)).toEqual(["reasoning", "text"]);
    expect(JSON.stringify(copy)).not.toContain("PRIVATE");
  });

  it("starts a stretch's stub with the earliest of its blocks", () => {
    const copy = copyOf([
      reasoning({ timestamp: 30 }),
      reasoning({ timestamp: 10 }),
      reasoning({ timestamp: 20 }),
    ]);
    expect(copy).toMatchObject([{ timestamp: 10 }]);
  });

  it("leaves a card's left-out blocks under the card", () => {
    const copy = copyOf([
      subagent({ blockId: "card" }),
      text({ parentBlockId: "card" }),
      text({}),
    ]);
    expect(copy.map((block) => block.parentBlockId ?? null)).toEqual([
      null,
      "card",
      null,
    ]);
  });

  it("counts a left-out stretch across two edits as one", () => {
    const stretch = (): readonly Block[] => [
      reasoning({}),
      toolCall({}),
      text({}),
    ];
    const copy = copyOf([
      ...stretch(),
      fileChange({ blockId: "one:file-change:0" }),
      ...stretch(),
      fileChange({ blockId: "two:file-change:0" }),
      ...stretch(),
    ]);
    expect(copy.map((block) => block.type)).toEqual([
      "reasoning",
      "file_change",
      "file_change",
      "text",
    ]);
  });
});

/** The ids each row of the turn draws, in order. */
function drawnIn(blocks: readonly OpenContentBlock[]): readonly unknown[] {
  const plan = planAssistantTurnRows(blocks);
  const models = focusedTurnSlices({
    slices: plan.entries.flatMap((entry) =>
      entry.kind === "slice"
        ? [
            {
              chunkIndex: entry.chunkIndex,
              split: plan.split,
              blockIds: entry.blockIndices.map(
                (index) => blocks[index].blockId,
              ),
            },
          ]
        : [],
    ),
    blocksById: new Map(blocks.map((block) => [block.blockId, block])),
    harnessId: "claude",
    events: [],
  });
  if (models === "unknown") throw new Error("a block stands twice");
  return Array.from(models.values(), displayOrder);
}

describe("the artifact cards of a later part", () => {
  const card = (at: number): OpenContentBlock =>
    parseBlock(
      artifactOperation({
        blockId: `card at ${String(at)}`,
        timestamp: at,
        operation: "create",
        kind: "html",
      }),
    );

  it.each([
    {
      name: "two texts",
      closed: () => [text({ timestamp: 10 }), text({ timestamp: 20 })],
    },
    {
      name: "a step and a text",
      closed: () => [reasoning({ timestamp: 10 }), text({ timestamp: 20 })],
    },
    {
      name: "a text and an edit kept for the changed files",
      closed: () => [
        text({ timestamp: 20 }),
        fileChange({ blockId: "one:file-change:0", timestamp: 10 }),
      ],
    },
    {
      name: "a text and a text of a card before the steer",
      closed: () => [
        subagent({ blockId: "card", timestamp: 1 }),
        steer({ blockId: "s1", messageId: "m-s1", timestamp: 2 }),
        reasoning({ timestamp: 10 }),
        text({ timestamp: 20 }),
        text({ timestamp: 30, parentBlockId: "card" }),
      ],
    },
  ])("stand over the copy as over the whole part of $name", ({ closed }) => {
    const blocks = closed();
    const cards = [card(15), card(5)];

    expect(drawnIn([...copyOf(blocks), ...cards])).toEqual(
      drawnIn([...blocks.map(parseBlock), ...cards]),
    );
  });
});

describe("settledFocusedRows", () => {
  const STEERED_USERS = new Map([
    ["m-s1", userMessageWith("m-s1", PERSON_SENDER, { type: "doc" }, {})],
  ]);

  /** The rows classed of a turn cut into `closed`, settled or not, and `open`. */
  function classedRows(
    closedBlocks: readonly Block[],
    openBlocks: readonly Block[],
    settled: boolean,
  ): readonly string[] {
    const closed = assistantTurn(closedBlocks, "t-1");
    const open = assistantTurnWith(openBlocks, "t-1", {
      messageId: "m-t-1:cont:2",
    });
    if (closed.role !== "assistant") throw new Error("expected assistant");
    const part = settledFocusedPart({
      record: closed,
      steeredUsers: STEERED_USERS,
    });
    if (!part.settled) throw new Error(`held: ${part.hold}`);
    return [
      ...settledFocusedRows({
        turnKey: "t-1",
        records: [{ ...closed, blocks: [...part.copy.blocks] }, open],
        settledMessageIds: new Set(settled ? [closed.messageId] : []),
        steeredUsers: STEERED_USERS,
      }).keys(),
    ];
  }

  const steered = (first: Block): readonly Block[] => [
    first,
    steer({ blockId: "s1", messageId: "m-s1" }),
    reasoning({}),
  ];

  it("classes the rows before the last one of a settled part", () => {
    expect(classedRows(steered(toolCall({})), [reasoning({})], true)).toEqual([
      "assistant:t-1:part:0",
      "m-s1",
    ]);
  });

  it.each(["tool", "exchange"])(
    "keeps the class of a running first %s slice without a connector card",
    (kind) => {
      const closed = assistantTurn(
        steered(
          kind === "tool" ? toolCall({}) : sendToAgent({ status: "completed" }),
        ),
        "t-1",
      );
      const open = assistantTurnWith([reasoning({})], "t-1", {
        messageId: "m-t-1:cont:2",
      });
      if (closed.role !== "assistant") throw new Error("expected assistant");
      const part = settledFocusedPart({
        record: closed,
        steeredUsers: STEERED_USERS,
      });
      if (!part.settled) throw new Error("expected a settled tool call");
      const classes = settledFocusedRows({
        turnKey: "t-1",
        records: [{ ...closed, blocks: [...part.copy.blocks] }, open],
        settledMessageIds: new Set([closed.messageId]),
        steeredUsers: STEERED_USERS,
      });
      expect(classes.get("assistant:t-1:part:0")?.focusedClass).toBe(
        kind === "tool" ? "none" : "exchange",
      );
    },
  );

  it("does not class a row that draws a card", () => {
    expect(classedRows(steered(subagent({})), [reasoning({})], true)).toEqual([
      "m-s1",
    ]);
  });

  it("classes no row of a part that has not settled", () => {
    expect(classedRows(steered(toolCall({})), [reasoning({})], false)).toEqual(
      [],
    );
  });

  it("leaves the last row the turn wrote without a class when it is steered", () => {
    expect(
      classedRows(
        [toolCall({})],
        [steer({ blockId: "s1", messageId: "m-s1" })],
        true,
      ),
    ).toEqual([]);
  });
});
