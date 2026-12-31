import { describe, expect, it } from "vitest";
import type { ParsedTaskTodo } from "@traycer/protocol/host/agent/gui/task-todo-tools";
import {
  startPinnedTodoFold,
  type PinnedTodoFoldState,
} from "@traycer/protocol/persistence/chat-transcript/pinned-todo-fold";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  foldTurnTodoRows,
  todoBlocksByTurn,
} from "@traycer/protocol/persistence/chat-transcript/turn-todo-fold";
import {
  textBlockSchema,
  todoBlockSchema,
  toolCallBlockSchema,
  type ContentBlock,
} from "@traycer/protocol/persistence/epic/content-blocks";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/messages";

/** A `todo` block of `texts`; none of them is the empty list. */
function list(blockId: string, texts: readonly string[]): ContentBlock {
  return todoBlockSchema.parse({
    type: "todo",
    blockId,
    status: "completed",
    timestamp: 1,
    items: texts.map((text) => ({
      id: null,
      text,
      status: "pending",
      priority: null,
      activeForm: null,
    })),
  });
}

type TaskAction = "create" | "update";

function taskItem(
  action: TaskAction,
  id: string | null,
  itemText: string | null,
): ParsedTaskTodo {
  return {
    id,
    text: itemText,
    status: null,
    priority: null,
    activeForm: null,
    action,
  };
}

function taskCall(
  blockId: string,
  action: TaskAction,
  taskTodoItems: readonly ParsedTaskTodo[] | null,
): ContentBlock {
  return toolCallBlockSchema.parse({
    type: "tool_call",
    blockId,
    status: "completed",
    timestamp: 1,
    toolName: action === "create" ? "TaskCreate" : "TaskUpdate",
    error: null,
    taskTodoItems,
  });
}

function task(
  blockId: string,
  action: TaskAction,
  taskId: string,
): ContentBlock {
  return taskCall(blockId, action, [
    taskItem(action, taskId, action === "create" ? `task ${taskId}` : null),
  ]);
}

/** What a task step that names no task the chat knows can hold. */
const NAMELESS: readonly {
  readonly shape: string;
  readonly itemsOf: (action: TaskAction) => readonly ParsedTaskTodo[] | null;
}[] = [
  { shape: "null", itemsOf: () => null },
  { shape: "no items", itemsOf: () => [] },
  {
    shape: "an item with every field empty",
    itemsOf: (action) => [taskItem(action, null, null)],
  },
  {
    shape: "an unknown id without a text",
    itemsOf: (action) => [taskItem(action, "unknown", null)],
  },
];

function text(blockId: string): ContentBlock {
  return textBlockSchema.parse({
    type: "text",
    blockId,
    status: "completed",
    timestamp: 1,
    text: "not a to-do",
  });
}

/** One assistant message that is its own turn. */
function turn(turnId: string, blocks: readonly ContentBlock[]): Message {
  return messageSchema.parse({
    role: "assistant",
    messageId: `message-${turnId}`,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "agent-1",
      displayName: null,
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks,
    startedAt: null,
    timestamp: 1,
    turnId,
    usage: null,
    reasoningEffort: null,
  });
}

function user(messageId: string): Message {
  return messageSchema.parse({
    role: "user",
    messageId,
    sender: { type: "user", userId: "user-1" },
    message: {
      kind: "user",
      content: { type: "doc", content: [] },
      browserAnnotations: [],
    },
    timestamp: 1,
    sessionAnchor: null,
  });
}

function rowsOf(messages: readonly Message[]) {
  return projectTranscriptRows({
    chatId: "chat",
    activeTurnId: null,
    messages: [...messages],
    events: [],
  });
}

/** The fold over every row of `messages`, from the start. */
function folded(messages: readonly Message[]): PinnedTodoFoldState {
  return foldTurnTodoRows(
    startPinnedTodoFold(),
    rowsOf(messages),
    todoBlocksByTurn(messages),
  );
}

function pinned(messages: readonly Message[]): readonly string[] | null {
  return folded(messages).latestTodo?.items.map((item) => item.text) ?? null;
}

describe("foldTurnTodoRows", () => {
  it.each([
    { what: "the same list", held: list("x", ["held"]), id: "x" },
    { what: "a list under another id", held: list("x", ["held"]), id: "y" },
    { what: "a task list", held: task("c", "create", "1"), id: "x" },
  ])("clears $what on an empty list", ({ held, id }) => {
    expect(pinned([turn("t1", [held]), turn("t2", [list(id, [])])])).toBeNull();
  });

  it.each([
    {
      order: "a list, then a clear",
      blocks: [list("x", ["new"]), list("y", [])],
      left: null,
    },
    {
      order: "a clear, then a list",
      blocks: [list("y", []), list("x", ["new"])],
      left: ["new"],
    },
    {
      order: "a task step, then a clear",
      blocks: [task("c", "create", "1"), list("y", [])],
      left: null,
    },
    {
      order: "a clear, then a task step",
      blocks: [list("y", []), task("c", "create", "1")],
      left: ["task 1"],
    },
    {
      order: "a list, then a task step",
      blocks: [list("x", ["new"]), task("c", "create", "1")],
      left: ["new"],
    },
    {
      order: "a task step, then a list",
      blocks: [task("c", "create", "1"), list("x", ["new"])],
      left: ["new"],
    },
  ])("applies a row's blocks in order: $order", ({ blocks, left }) => {
    expect(
      pinned([turn("t1", [list("old", ["old"])]), turn("t2", blocks)]),
    ).toEqual(left);
  });

  it("pins the task list again on a later step of a task it cleared", () => {
    expect(
      pinned([
        turn("t1", [task("c", "create", "1")]),
        turn("t2", [list("x", [])]),
        turn("t3", [task("u", "update", "1")]),
      ]),
    ).toEqual(["task 1"]);
  });

  describe.each(NAMELESS)("a task step that holds $shape", ({ itemsOf }) => {
    it.each([
      { after: "a clear", newer: list("x", []), left: null },
      {
        after: "a newer list from another agent",
        newer: list("x", ["newer"]),
        left: ["newer"],
      },
    ])("changes nothing after $after", ({ newer, left }) => {
      const before = [
        turn("t1", [task("c", "create", "1")]),
        turn("t2", [newer]),
      ];
      const messages = [
        ...before,
        turn("t3", [taskCall("u", "update", itemsOf("update"))]),
      ];

      expect(pinned(messages)).toEqual(left);
      expect(folded(messages)).toEqual(folded(before));
    });

    it("does not start the list over as a create, and the next readable one does", () => {
      const messages = [
        turn("t1", [task("c1", "create", "1")]),
        user("u1"),
        // The clear unpins the list, so only a task still held can pin again.
        turn("t2", [
          taskCall("c2", "create", itemsOf("create")),
          list("x", []),
        ]),
        turn("t3", [task("u", "update", "1")]),
      ];

      expect(pinned(messages)).toEqual(["task 1"]);
      expect(
        pinned([...messages, turn("t4", [task("c3", "create", "2")])]),
      ).toEqual(["task 2"]);
    });
  });

  it("resolves a block id inside its own turn", () => {
    const messages = [
      turn("t1", [list("thread", ["first"])]),
      turn("t2", [list("thread", ["second"])]),
    ];
    // Only the first turn's row, with every turn's blocks at hand.
    const state = foldTurnTodoRows(
      startPinnedTodoFold(),
      rowsOf(messages).slice(0, 1),
      todoBlocksByTurn(messages),
    );

    expect(state.latestTodo?.items.map((item) => item.text)).toEqual(["first"]);
  });

  it.each([
    { where: "in its own turn", turnOfText: "t1" },
    { where: "in a later turn", turnOfText: "t2" },
  ])(
    "is not hidden by a text block under a to-do's id $where",
    ({ turnOfText }) => {
      const messages =
        turnOfText === "t1"
          ? [turn("t1", [list("x", ["held"]), text("x")])]
          : [turn("t1", [list("x", ["held"])]), turn("t2", [text("x")])];

      expect(pinned(messages)).toEqual(["held"]);
    },
  );

  it("ends a fold split at any row where the whole fold ends", () => {
    const messages = [
      turn("t1", [list("thread", ["one"])]),
      user("u1"),
      turn("t2", [task("c1", "create", "1"), list("thread", [])]),
      turn("t3", [task("u1", "update", "1")]),
      // One id twice inside a turn: its last holder is what the turn has.
      turn("t4", [list("thread", ["stale"]), list("thread", ["two"])]),
      turn("t5", [list("thread", []), task("c2", "create", "2")]),
      user("u2"),
      turn("t6", [task("c3", "create", "3")]),
      turn("t7", [list("thread", [])]),
      turn("t8", [task("u3", "update", "3")]),
    ];
    const rows = rowsOf(messages);
    const blocks = todoBlocksByTurn(messages);
    const whole = folded(messages);
    expect(whole.latestTodo?.items.map((item) => item.text)).toEqual([
      "task 3",
    ]);

    for (let split = 0; split <= rows.length; split += 1) {
      const head = foldTurnTodoRows(
        startPinnedTodoFold(),
        rows.slice(0, split),
        blocks,
      );
      const before = structuredClone(head);
      expect(foldTurnTodoRows(head, rows.slice(split), blocks)).toEqual(whole);
      // A held state is a checkpoint: going on from it must not change it.
      expect(head).toEqual(before);
    }
  });
});
