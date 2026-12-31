import { describe, expect, it } from "vitest";
import {
  buildPinnedTodoRenderState,
  pinnedTodoSnapshotsEqual,
} from "@/components/chat/chat-pinned-todos";
import type { PinnedTodoSnapshot } from "@/components/chat/chat-pinned-todos";
import type {
  ChatMessage as ChatMessageModel,
  MessageSegment,
  SegmentTodoItem,
  ToolSegment,
} from "@/stores/composer/chat-store";
import { deriveToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { deriveToolInputSummary } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import {
  isTaskTodoToolName,
  parseTaskTodoToolPayloads,
  type ParsedTaskTodo,
} from "@traycer/protocol/host/agent/gui/task-todo-tools";

// Mirror the host accumulator: raw input is not persisted, so a tool segment
// carries precomputed display fields - including the parsed task-todo items the
// pinned-todo stack now reads straight off the segment.
function toolInputFields(toolName: string, input: unknown) {
  return {
    inputSummary: deriveToolInputSummary(toolName, input),
    inputDetail: deriveToolInputDetail(toolName, input),
    taskTodoItems: isTaskTodoToolName(toolName)
      ? parseTaskTodoToolPayloads({ toolName, payloads: [input] })
      : null,
  };
}

// The rendered rows are the FULL chat history, so `buildPinnedTodoRenderState`
// both DERIVES the pinned snapshot (latest-todo selection, task-tool parsing,
// the reset-after-user rule) and STRIPS the inline todo/task-tool segments
// that the pinned stack replaces.
describe("buildPinnedTodoRenderState", () => {
  describe("snapshot derivation", () => {
    it("pins the latest non-empty todo segment", () => {
      const state = buildPinnedTodoRenderState(
        [
          makeAssistantMessage(
            "turn-1",
            [todoSegment("todo-old", [todoItem("old", "pending")])],
            null,
          ),
          makeAssistantMessage(
            "turn-2",
            [
              todoSegment("todo-mid", [todoItem("mid", "pending")]),
              todoSegment("todo-new", [todoItem("new", "in_progress")]),
            ],
            null,
          ),
        ],
        { kind: "derive" },
      );

      expect(state.todo?.id).toBe("todo-new");
      expect(state.todo?.items.map((item) => item.text)).toEqual(["new"]);
    });

    it.each([
      {
        held: "the same list",
        segment: todoSegment("todo-1", [todoItem("held", "pending")]),
      },
      {
        held: "a list under another id",
        segment: todoSegment("todo-other", [todoItem("held", "pending")]),
      },
      {
        held: "a task list",
        segment: toolSegment("task-create-1", "TaskCreate", {
          subject: "held",
        }),
      },
    ])("clears $held on an empty todo segment", ({ segment }) => {
      const state = buildPinnedTodoRenderState(
        [
          makeAssistantMessage("turn-1", [segment], null),
          makeAssistantMessage("turn-2", [todoSegment("todo-1", [])], null),
        ],
        { kind: "derive" },
      );

      expect(state.todo).toBeNull();
    });

    it.each([
      {
        order: "a list, then a clear",
        segments: [
          todoSegment("todo-new", [todoItem("new", "pending")]),
          todoSegment("todo-1", []),
        ],
        left: null,
      },
      {
        order: "a clear, then a list",
        segments: [
          todoSegment("todo-1", []),
          todoSegment("todo-new", [todoItem("new", "pending")]),
        ],
        left: ["new"],
      },
      {
        order: "a clear, then a task step",
        segments: [
          todoSegment("todo-1", []),
          toolSegment("task-create-1", "TaskCreate", { subject: "a task" }),
        ],
        left: ["a task"],
      },
      {
        order: "a task step, then a clear",
        segments: [
          toolSegment("task-create-1", "TaskCreate", { subject: "a task" }),
          todoSegment("todo-1", []),
        ],
        left: null,
      },
    ])(
      "applies a message's segments in order: $order",
      ({ segments, left }) => {
        const state = buildPinnedTodoRenderState(
          [makeAssistantMessage("turn-1", segments, null)],
          { kind: "derive" },
        );

        expect(state.todo?.items.map((item) => item.text) ?? null).toEqual(
          left,
        );
      },
    );

    it("builds a fallback pinned todo list from task tool calls", () => {
      const state = buildPinnedTodoRenderState(
        [
          makeAssistantMessage(
            "turn-1",
            [
              toolSegment("task-create-1", "TaskCreate", {
                subject: "Add docstrings to PlatformRatings.jsx",
                description: "Add JSDoc docstrings",
                activeForm: "Adding docstrings to PlatformRatings.jsx",
              }),
            ],
            null,
          ),
          makeAssistantMessage(
            "turn-2",
            [
              toolSegment("task-create-2", "TaskCreate", {
                subject: "Add structured error logging",
                activeForm: "Adding structured error logging",
              }),
            ],
            null,
          ),
        ],
        { kind: "derive" },
      );

      expect(state.todo?.id).toBe("task-create-2:task-todo");
      expect(state.todo?.items).toMatchObject([
        {
          text: "Add docstrings to PlatformRatings.jsx",
          status: "pending",
          activeForm: "Adding docstrings to PlatformRatings.jsx",
        },
        {
          text: "Add structured error logging",
          status: "pending",
        },
      ]);
    });

    it("uses semantic todo state over task tools within the same turn", () => {
      const state = buildPinnedTodoRenderState(
        [
          makeAssistantMessage(
            "turn-1",
            [
              todoSegment("todo-1", [
                todoItem("First task", "completed"),
                todoItem("Second task", "pending"),
              ]),
              toolSegment("task-update-2", "TaskUpdate", {
                taskId: "2",
                status: "pending",
              }),
            ],
            null,
          ),
        ],
        { kind: "derive" },
      );

      expect(state.todo?.id).toBe("todo-1");
      expect(state.todo?.items.map((item) => item.text)).toEqual([
        "First task",
        "Second task",
      ]);
    });

    it("uses a newer task-tool snapshot over an older semantic todo", () => {
      const state = buildPinnedTodoRenderState(
        [
          makeAssistantMessage(
            "turn-1",
            [todoSegment("todo-old", [todoItem("semantic", "completed")])],
            null,
          ),
          makeUserMessage("user-2", "next"),
          makeAssistantMessage(
            "turn-2",
            [
              toolSegment("task-create-newer", "TaskCreate", {
                subject: "Tool task",
                activeForm: "Working on tool task",
              }),
            ],
            null,
          ),
        ],
        { kind: "derive" },
      );

      expect(state.todo?.id).toBe("task-create-newer:task-todo");
      expect(state.todo?.items).toMatchObject([
        { text: "Tool task", status: "pending" },
      ]);
    });

    it("starts a replacement fallback task list after a new user message", () => {
      const state = buildPinnedTodoRenderState(
        [
          makeAssistantMessage(
            "turn-1",
            [
              toolSegment("task-create-old", "TaskCreate", {
                subject: "Old task",
              }),
            ],
            null,
          ),
          makeUserMessage("user-2", "next"),
          makeAssistantMessage(
            "turn-2",
            [
              toolSegment("task-create-new", "TaskCreate", {
                subject: "New task",
              }),
            ],
            null,
          ),
        ],
        { kind: "derive" },
      );

      expect(state.todo?.id).toBe("task-create-new:task-todo");
      expect(state.todo?.items.map((item) => item.text)).toEqual(["New task"]);
    });

    it("resets the fallback task list on steer rows (rendered as user rows)", () => {
      // A queue-steer interjection renders as a `role: "user"` row inside the
      // turn, so it triggers the same reset rule as a plain user send.
      const state = buildPinnedTodoRenderState(
        [
          makeAssistantMessage(
            "turn-1",
            [
              toolSegment("task-create-old", "TaskCreate", {
                subject: "Old task",
              }),
            ],
            null,
          ),
          makeUserMessage("steer:queue-1", "user-steer"),
          makeAssistantMessage(
            "turn-1:part:1",
            [
              toolSegment("task-create-new", "TaskCreate", {
                subject: "New task",
              }),
            ],
            null,
          ),
        ],
        { kind: "derive" },
      );

      expect(state.todo?.id).toBe("task-create-new:task-todo");
      expect(state.todo?.items.map((item) => item.text)).toEqual(["New task"]);
    });
  });

  describe.each<{
    readonly shape: string;
    readonly items: ToolSegment["taskTodoItems"];
  }>([
    { shape: "null", items: null },
    { shape: "no items", items: [] },
    {
      shape: "an item with every field empty",
      items: [namelessItem(null)],
    },
    {
      shape: "an unknown id without a text",
      items: [namelessItem("unknown")],
    },
  ])("a task step that holds $shape", ({ items }) => {
    const step = {
      ...toolSegment("step-1", "TaskUpdate", {}),
      taskTodoItems: items,
    };

    it.each([
      { after: "a clear", newer: [], left: [] },
      {
        after: "a newer list from another agent",
        newer: [todoItem("newer", "pending")],
        left: ["newer"],
      },
    ])("pins nothing after $after", ({ newer, left }) => {
      const stepRow = makeAssistantMessage("live", [step], "running");
      const tracked = [todoItem("tracked task", "in_progress")];

      const derived = buildPinnedTodoRenderState(
        [
          makeAssistantMessage(
            "assistant-1",
            [toolSegment("create-1", "TaskCreate", { subject: "A task" })],
            null,
          ),
          makeAssistantMessage(
            "assistant-2",
            [todoSegment("todo-1", newer)],
            null,
          ),
          stepRow,
        ],
        { kind: "derive" },
      );
      const fromHost = buildPinnedTodoRenderState([stepRow], {
        kind: "host",
        todo: newer.length === 0 ? null : { id: "todo-1", items: newer },
        taskItems: tracked,
        activeTurnId: null,
      });

      for (const { todo } of [derived, fromHost]) {
        expect((todo?.items ?? []).map((item) => item.text)).toEqual(left);
      }
    });

    it("does not start the list over as a create, and the next readable one does", () => {
      const nameless = {
        ...step,
        toolName: "TaskCreate",
        taskTodoItems:
          items?.map((item) => ({ ...item, action: "create" as const })) ??
          null,
      };
      const rows = [
        makeAssistantMessage(
          "assistant-1",
          [
            toolSegment("create-1", "TaskCreate", {
              id: "1",
              subject: "First",
            }),
          ],
          null,
        ),
        makeUserMessage("user-1", "go on"),
        makeAssistantMessage(
          "assistant-2",
          // The clear unpins the list, so only a task still held can pin again.
          [
            nameless,
            todoSegment("todo-1", []),
            toolSegment("update-1", "TaskUpdate", { taskId: "1" }),
          ],
          null,
        ),
      ];
      const texts = (messages: ReadonlyArray<ChatMessageModel>) =>
        buildPinnedTodoRenderState(messages, {
          kind: "derive",
        }).todo?.items.map((item) => item.text);

      expect(texts(rows)).toEqual(["First"]);
      expect(
        texts([
          ...rows,
          makeAssistantMessage(
            "assistant-3",
            [toolSegment("create-2", "TaskCreate", { subject: "Second" })],
            null,
          ),
        ]),
      ).toEqual(["Second"]);
    });
  });

  describe("segment stripping", () => {
    it("suppresses every inline todo while preserving unaffected references", () => {
      const plain = makeAssistantMessage(
        "plain",
        [textSegment("text-1")],
        null,
      );
      const mixed = makeAssistantMessage(
        "mixed",
        [
          todoSegment("todo-1", [todoItem("check", "pending")]),
          textSegment("text-2"),
        ],
        null,
      );
      const todoOnly = makeAssistantMessage(
        "todo-only",
        [todoSegment("todo-2", [todoItem("done", "completed")])],
        null,
      );
      const liveTodoOnly = makeAssistantMessage(
        "live-todo-only",
        [todoSegment("todo-live", [todoItem("running", "in_progress")])],
        "running",
      );

      const state = buildPinnedTodoRenderState(
        [plain, mixed, todoOnly, liveTodoOnly],
        { kind: "derive" },
      );

      expect(state.todo?.id).toBe("todo-live");
      expect(state.messages.map((message) => message.id)).toEqual([
        "plain",
        "mixed",
        "live-todo-only",
      ]);
      expect(state.messages[0]).toBe(plain);
      expect(state.messages[1]).not.toBe(mixed);
      expect(
        state.messages[1]?.segments.map((segment) => segment.kind),
      ).toEqual(["text"]);
      expect(state.messages[2]?.segments).toEqual([]);
    });

    it("keeps the original array when there are no todo segments", () => {
      const messages = [
        makeAssistantMessage("plain", [textSegment("text-1")], null),
      ];

      const state = buildPinnedTodoRenderState(messages, { kind: "derive" });

      expect(state.messages).toBe(messages);
      expect(state.todo).toBeNull();
    });

    it("strips empty todo segments even with no pinned snapshot", () => {
      const messages = [
        makeAssistantMessage(
          "assistant-1",
          [todoSegment("todo-empty", [])],
          null,
        ),
      ];

      const state = buildPinnedTodoRenderState(messages, { kind: "derive" });

      expect(state.todo).toBeNull();
      expect(state.messages).toEqual([]);
    });

    it.each([
      { what: "a step that could not be read", step: unreadableStep("step-1") },
      { what: "a tool that shares a name", step: sameNameStep("step-1") },
    ])("keeps $what inline when the chat has no list", ({ step }) => {
      const messages = [makeAssistantMessage("assistant-1", [step], null)];

      const state = buildPinnedTodoRenderState(messages, { kind: "derive" });

      expect(state.todo).toBeNull();
      expect(state.messages).toBe(messages);
    });

    it("hides a step for a task the chat never saw created, dropping a finished row and keeping a live one", () => {
      const state = buildPinnedTodoRenderState(
        [
          makeAssistantMessage("finished", [updateStep("update-1")], null),
          makeAssistantMessage("live", [updateStep("update-2")], "running"),
        ],
        { kind: "derive" },
      );

      expect(state.todo).toBeNull();
      expect(shown(state.messages)).toEqual([["live", []]]);
    });

    it("hides Claude's TaskList, which names no task, when the chat has no list", () => {
      const state = buildPinnedTodoRenderState(
        [
          makeAssistantMessage(
            "assistant-1",
            [textSegment("text-1"), toolSegment("list-1", "TaskList", {})],
            null,
          ),
        ],
        { kind: "derive" },
      );

      expect(state.todo).toBeNull();
      expect(shown(state.messages)).toEqual([["assistant-1", ["text-1"]]]);
    });

    it("shows the same rows before and after the list is cleared", () => {
      const before = [
        makeAssistantMessage(
          "assistant-1",
          [
            textSegment("text-1"),
            toolSegment("task-create-1", "TaskCreate", { subject: "A task" }),
            unreadableStep("unread-1"),
          ],
          null,
        ),
        makeAssistantMessage(
          "assistant-2",
          [textSegment("text-2"), updateStep("update-1")],
          null,
        ),
      ];
      const clear = makeAssistantMessage(
        "assistant-3",
        [todoSegment("todo-1", [])],
        null,
      );

      const pinned = buildPinnedTodoRenderState(before, { kind: "derive" });
      const cleared = buildPinnedTodoRenderState([...before, clear], {
        kind: "derive",
      });

      expect(pinned.todo).not.toBeNull();
      expect(cleared.todo).toBeNull();
      expect(shown(pinned.messages)).toEqual([
        ["assistant-1", ["text-1"]],
        ["assistant-2", ["text-2"]],
      ]);
      expect(shown(cleared.messages)).toEqual(shown(pinned.messages));
    });

    it("suppresses task-tool rows when a snapshot is pinned", () => {
      const messages = [
        makeAssistantMessage(
          "assistant-1",
          [
            textSegment("text-1"),
            toolSegment("task-list-1", "TaskList", {}),
            toolSegment("task-create-1", "TaskCreate", { subject: "A task" }),
          ],
          null,
        ),
        makeAssistantMessage(
          "assistant-2",
          [toolSegment("task-update-1", "TaskUpdate", { taskId: "1" })],
          null,
        ),
      ];

      const state = buildPinnedTodoRenderState(messages, { kind: "derive" });

      expect(state.todo).not.toBeNull();
      expect(state.messages.map((message) => message.id)).toEqual([
        "assistant-1",
      ]);
      expect(
        state.messages[0]?.segments.map((segment) => segment.kind),
      ).toEqual(["text"]);
    });

    it("keeps non-task tools inline alongside a pinned snapshot", () => {
      const grepOnly = makeAssistantMessage(
        "assistant-2",
        [toolSegment("grep-1", "Grep", { pattern: "todo" })],
        null,
      );
      const state = buildPinnedTodoRenderState(
        [
          makeAssistantMessage(
            "assistant-1",
            [todoSegment("todo-1", [todoItem("pinned", "in_progress")])],
            null,
          ),
          grepOnly,
        ],
        { kind: "derive" },
      );

      expect(state.todo?.id).toBe("todo-1");
      expect(state.messages).toEqual([grepOnly]);
      expect(state.messages[0]).toBe(grepOnly);
    });
  });

  describe("host authority (windowed line)", () => {
    it("over completed rows only, returns the host todo verbatim and strips task-tool segments, even though the local fold would find nothing", () => {
      // No semantic todo segment and no task-tool call in these messages, so
      // `derivePinnedTodo` would answer `null` - the host's snapshot is the
      // only reason a todo is pinned here.
      const messages = [
        makeAssistantMessage("assistant-1", [textSegment("text-1")], null),
        makeAssistantMessage(
          "assistant-2",
          [toolSegment("task-update-1", "TaskUpdate", { taskId: "1" })],
          null,
        ),
      ];
      const hostTodo: PinnedTodoSnapshot = {
        id: "host-todo-1",
        items: [todoItem("host task", "in_progress")],
      };

      const state = buildPinnedTodoRenderState(messages, {
        kind: "host",
        todo: hostTodo,
        // The accumulator behind the host's selection. Here it IS that
        // selection's items; `a semantic todo does not seed the task fold`
        // below is the case where the two differ.
        taskItems: hostTodo.items,
        activeTurnId: null,
      });

      expect(state.todo).toBe(hostTodo);
      expect(state.messages.map((message) => message.id)).toEqual([
        "assistant-1",
      ]);
      expect(
        state.messages[0]?.segments.map((segment) => segment.kind),
      ).toEqual(["text"]);
    });

    it("over completed rows only, keeps a step that names no task inline when the host reports no list, but still strips semantic todo segments", () => {
      const messages = [
        makeAssistantMessage(
          "assistant-1",
          [
            sameNameStep("list-1"),
            todoSegment("todo-1", [todoItem("pinned", "pending")]),
          ],
          null,
        ),
      ];

      const state = buildPinnedTodoRenderState(messages, {
        kind: "host",
        todo: null,
        taskItems: [],
        activeTurnId: null,
      });

      expect(state.todo).toBeNull();
      expect(shown(state.messages)).toEqual([["assistant-1", ["list-1"]]]);
    });

    it("shows the same rows before and after the host's list arrives", () => {
      const messages = [
        makeAssistantMessage("steps-only", [updateStep("update-1")], null),
        makeAssistantMessage(
          "with-text",
          [textSegment("text-1"), updateStep("update-2")],
          null,
        ),
      ];
      const items = [todoItem("host task", "in_progress")];

      const waiting = buildPinnedTodoRenderState(messages, {
        kind: "host",
        todo: null,
        taskItems: [],
        activeTurnId: null,
      });
      const arrived = buildPinnedTodoRenderState(messages, {
        kind: "host",
        todo: { id: "host-todo-1", items },
        taskItems: items,
        activeTurnId: null,
      });

      expect(waiting.todo).toBeNull();
      expect(arrived.todo?.items).toEqual(items);
      expect(shown(waiting.messages)).toEqual([["with-text", ["text-1"]]]);
      expect(shown(arrived.messages)).toEqual(shown(waiting.messages));
    });

    it.each([
      { when: "during the turn that clears it", clearing: true },
      { when: "once the host reports it cleared", clearing: false },
    ])("keeps every step out $when", ({ clearing }) => {
      const taskItems = [todoItem("host task", "in_progress")];

      const state = buildPinnedTodoRenderState(
        [
          makeAssistantMessage(
            "assistant-1",
            [textSegment("text-1"), updateStep("update-1")],
            null,
          ),
          makeAssistantMessage(
            "assistant-2",
            [textSegment("text-2"), unreadableStep("unread-1")],
            null,
          ),
          ...(clearing
            ? [
                makeAssistantMessage(
                  "assistant-3",
                  [todoSegment("todo-1", [])],
                  "running",
                ),
              ]
            : []),
        ],
        {
          kind: "host",
          todo: clearing ? { id: "host-todo-1", items: taskItems } : null,
          taskItems,
          activeTurnId: null,
        },
      );

      expect(state.todo).toBeNull();
      expect(shown(state.messages)).toEqual([
        ["assistant-1", ["text-1"]],
        ["assistant-2", ["text-2"]],
        ...(clearing ? [["assistant-3", []]] : []),
      ]);
    });

    it("a live turn that only ADVANCES a host-known task still moves the dock", () => {
      // The task tools are a delta protocol: a `TaskComplete` carries the task
      // id and nothing else. Folded onto an empty state it names a task the
      // fold has never seen and is dropped, so the live fold produced no todo
      // at all and the dock sat on the host's baseline - showing `in_progress`
      // for a task the running turn had already finished - until the next
      // turn-boundary snapshot. Seeding the fold from the host's items is what
      // lets the delta land.
      const messages = [
        makeAssistantMessage(
          "assistant-1",
          [
            toolSegment("task-complete-live", "TaskComplete", {
              taskId: "todo-host task",
            }),
          ],
          "running",
        ),
      ];
      const hostTodo: PinnedTodoSnapshot = {
        id: "host-todo-1",
        items: [todoItem("host task", "in_progress")],
      };

      const state = buildPinnedTodoRenderState(messages, {
        kind: "host",
        todo: hostTodo,
        // The accumulator behind the host's selection. Here it IS that
        // selection's items; `a semantic todo does not seed the task fold`
        // below is the case where the two differ.
        taskItems: hostTodo.items,
        activeTurnId: null,
      });

      // The host's item, carried forward by id with the live status applied -
      // NOT the stale baseline, which is what `toBe(hostTodo)` would catch.
      expect(state.todo).not.toBe(hostTodo);
      expect(state.todo?.items).toEqual([
        {
          id: "todo-host task",
          text: "host task",
          status: "completed",
          priority: null,
          activeForm: null,
        },
      ]);
    });

    it("a semantic todo does not seed the task fold", () => {
      // The two halves of the host's fold are genuinely different lists, and
      // this is the case that proves the client must be told both.
      //
      // `foldPinnedTodo` lets a semantic `todo` block outrank the task list for
      // DISPLAY while the accumulator keeps running underneath it. So the
      // host's selected `pinnedTodo` here is the semantic checklist, and the
      // task item the live turn is about to complete is only in
      // `pinnedTaskTodoItems`.
      //
      // Seeding from the selection instead - the shape this store shipped
      // once - fails in one of two ways depending on the ids: the delta names
      // an item the seed does not hold and is dropped, or it collides with a
      // semantic item and rewrites THAT. Both leave the dock on a checklist
      // that is not the one the turn is advancing, which is worse than the
      // freeze the seeding exists to prevent.
      const messages = [
        makeAssistantMessage(
          "assistant-1",
          [
            toolSegment("task-complete-live", "TaskComplete", {
              taskId: "todo-tracked task",
            }),
          ],
          "running",
        ),
      ];

      const state = buildPinnedTodoRenderState(messages, {
        kind: "host",
        // What the dock was showing: a semantic todo, naming nothing the task
        // tools know about.
        todo: {
          id: "semantic-1",
          items: [todoItem("write the docs", "pending")],
        },
        // What the task deltas actually apply to.
        taskItems: [todoItem("tracked task", "in_progress")],
        activeTurnId: null,
      });

      expect(state.todo?.items).toEqual([
        {
          id: "todo-tracked task",
          text: "tracked task",
          status: "completed",
          priority: null,
          activeForm: null,
        },
      ]);
    });

    it("a live turn that CREATES replaces the host's list rather than merging into it", () => {
      // The seeded fold arms its reset for the same reason the whole-history
      // fold does: the user row that started this turn is outside the filtered
      // subset by construction, so the first `create` after it must clear the
      // seeded items. Without the arming, seeding would append the new
      // checklist to the previous turn's.
      const messages = [
        makeAssistantMessage(
          "assistant-1",
          [
            toolSegment("task-create-live", "TaskCreate", {
              id: "fresh-1",
              subject: "Fresh task",
            }),
          ],
          "running",
        ),
      ];

      const state = buildPinnedTodoRenderState(messages, {
        kind: "host",
        todo: {
          id: "host-todo-1",
          items: [todoItem("host task", "in_progress")],
        },
        taskItems: [todoItem("host task", "in_progress")],
        activeTurnId: null,
      });

      expect(state.todo?.items.map((item) => item.text)).toEqual([
        "Fresh task",
      ]);
    });

    it.each([
      { held: "the list it names", hostId: "todo-1" },
      { held: "a list under another id", hostId: "host-todo-1" },
      { held: "a task list", hostId: "task-create-1:task-todo" },
    ])("a live turn's clear hides $held at once", ({ hostId }) => {
      const hostTodo: PinnedTodoSnapshot = {
        id: hostId,
        items: [todoItem("host task", "in_progress")],
      };

      const state = buildPinnedTodoRenderState(
        [
          makeAssistantMessage(
            "assistant-1",
            [todoSegment("todo-1", [])],
            "running",
          ),
        ],
        {
          kind: "host",
          todo: hostTodo,
          taskItems: hostTodo.items,
          activeTurnId: null,
        },
      );

      expect(state.todo).toBeNull();
    });

    it("a live turn that says nothing about todos keeps the host's list", () => {
      const hostTodo: PinnedTodoSnapshot = {
        id: "host-todo-1",
        items: [todoItem("host task", "in_progress")],
      };

      const state = buildPinnedTodoRenderState(
        [
          makeAssistantMessage(
            "assistant-1",
            [textSegment("text-1")],
            "running",
          ),
        ],
        {
          kind: "host",
          todo: hostTodo,
          taskItems: hostTodo.items,
          activeTurnId: null,
        },
      );

      expect(state.todo).toBe(hostTodo);
    });

    it("a task step after a live clear pins the task list again", () => {
      const tracked = todoItem("tracked task", "in_progress");

      const state = buildPinnedTodoRenderState(
        [
          makeAssistantMessage(
            "assistant-1",
            [
              todoSegment("todo-1", []),
              toolSegment("task-complete-live", "TaskComplete", {
                taskId: tracked.id,
              }),
            ],
            "running",
          ),
        ],
        {
          kind: "host",
          todo: { id: "host-todo-1", items: [tracked] },
          taskItems: [tracked],
          activeTurnId: null,
        },
      );

      expect(state.todo?.items).toMatchObject([
        { text: "tracked task", status: "completed" },
      ]);
    });

    it("a still-streaming row's own todo outranks the host's baseline", () => {
      // The live row is delta-built and therefore strictly fresher than
      // whatever the host's last snapshot emit folded - `runState` non-null
      // marks it as still streaming, and the overlay's fold runs over ONLY
      // those rows, ignoring the completed row entirely.
      const messages = [
        makeAssistantMessage(
          "assistant-1",
          [toolSegment("task-update-1", "TaskUpdate", { taskId: "1" })],
          null,
        ),
        makeAssistantMessage(
          "assistant-2",
          [
            toolSegment("task-create-live", "TaskCreate", {
              subject: "Live task",
            }),
          ],
          "running",
        ),
      ];
      const hostTodo: PinnedTodoSnapshot = {
        id: "host-todo-1",
        items: [todoItem("host task", "in_progress")],
      };

      const state = buildPinnedTodoRenderState(messages, {
        kind: "host",
        todo: hostTodo,
        // The accumulator behind the host's selection. Here it IS that
        // selection's items; `a semantic todo does not seed the task fold`
        // below is the case where the two differ.
        taskItems: hostTodo.items,
        activeTurnId: null,
      });

      expect(state.todo?.id).toBe("task-create-live:task-todo");
      expect(state.todo?.items.map((item) => item.text)).toEqual(["Live task"]);
      // Both task-tool segments are stripped (a todo is pinned). The completed
      // row (assistant-1) is left with no segments and is dropped entirely;
      // the still-streaming row (assistant-2) is kept even though it too ends
      // up empty, since only a COMPLETED empty assistant row is dropped.
      expect(state.messages.map((message) => message.id)).toEqual([
        "assistant-2",
      ]);
      expect(state.messages[0]?.segments).toEqual([]);
    });

    it("starts a new list on the first live create after a steer", () => {
      const state = buildPinnedTodoRenderState(
        [
          makeAssistantMessage(
            "assistant:turn-1:part:0",
            [toolSegment("a", "TaskCreate", { subject: "Original" })],
            null,
          ),
          makeUserMessage("steer", "Change direction"),
          makeAssistantMessage(
            "assistant:turn-1:part:1",
            [toolSegment("b", "TaskCreate", { subject: "Replacement" })],
            "running",
          ),
        ],
        { kind: "host", todo: null, taskItems: [], activeTurnId: "turn-1" },
      );

      expect(state.todo?.items.map((item) => item.text)).toEqual([
        "Replacement",
      ]);
    });

    it("keeps a steer-split turn's PRE-STEER slice, which carries the create", () => {
      // A safe-point steer splits one turn across two rows and the renderer
      // puts `runState` on the TRAILING one only. When the task was created
      // before the steer, the `TaskCreate` is in the slice without it - so a
      // `runState`-only filter drops the create and the trailing `TaskUpdate`
      // then names a task the fold never heard of. Membership by turn key is
      // what keeps the pair together.
      const messages = [
        makeAssistantMessage(
          "assistant:turn-1:part:0",
          [
            toolSegment("task-create-pre-steer", "TaskCreate", {
              subject: "Split task",
            }),
          ],
          null,
        ),
        makeUserMessage("steer", "Update that task"),
        makeAssistantMessage(
          "assistant:turn-1:part:1",
          [
            toolSegment("task-update-live", "TaskUpdate", {
              taskId: "task-create-pre-steer",
              state: "in_progress",
            }),
          ],
          "running",
        ),
      ];
      const hostTodo: PinnedTodoSnapshot = {
        id: "host-todo-1",
        items: [todoItem("host task", "in_progress")],
      };

      const state = buildPinnedTodoRenderState(messages, {
        kind: "host",
        todo: hostTodo,
        taskItems: hostTodo.items,
        activeTurnId: "turn-1",
      });

      // The turn's OWN task, not the host's stale baseline: the create was
      // seen, so the fold has something for the update to land on.
      expect(state.todo?.items.map((item) => item.text)).toEqual([
        "Split task",
      ]);
    });

    it("derive-mode behaves as before over the same input (control)", () => {
      const messages = [
        makeAssistantMessage(
          "assistant-1",
          [
            toolSegment("task-update-1", "TaskUpdate", { taskId: "1" }),
            todoSegment("todo-1", [todoItem("pinned", "pending")]),
          ],
          null,
        ),
      ];

      const state = buildPinnedTodoRenderState(messages, { kind: "derive" });

      expect(state.todo?.id).toBe("todo-1");
      // Both segments are suppressed, leaving the assistant row empty - and an
      // empty completed assistant row is dropped entirely.
      expect(state.messages).toEqual([]);
    });
  });
});

describe("pinnedTodoSnapshotsEqual", () => {
  function snapshot(): PinnedTodoSnapshot {
    return {
      id: "todo-1",
      items: [
        {
          id: "item-1",
          status: "pending",
          text: "write it",
          priority: "high",
          activeForm: "writing it",
        },
      ],
    };
  }

  function foldedFromMessages(): PinnedTodoSnapshot | null {
    return buildPinnedTodoRenderState(
      [
        makeAssistantMessage(
          "turn-1",
          [todoSegment("todo-1", [todoItem("write it", "pending")])],
          null,
        ),
      ],
      { kind: "derive" },
    ).todo;
  }

  it("compares two snapshots folded separately from the same messages as equal", () => {
    const first = foldedFromMessages();
    const second = foldedFromMessages();
    expect(first).not.toBe(second);
    expect(pinnedTodoSnapshotsEqual(first, second)).toBe(true);
  });

  it.each<{
    readonly field: string;
    readonly changed: PinnedTodoSnapshot;
  }>([
    { field: "snapshot id", changed: { ...snapshot(), id: "todo-2" } },
    {
      field: "item id",
      changed: {
        ...snapshot(),
        items: [{ ...snapshot().items[0], id: "item-2" }],
      },
    },
    {
      field: "item status",
      changed: {
        ...snapshot(),
        items: [{ ...snapshot().items[0], status: "completed" }],
      },
    },
    {
      field: "item text",
      changed: {
        ...snapshot(),
        items: [{ ...snapshot().items[0], text: "ship it" }],
      },
    },
    {
      field: "item priority",
      changed: {
        ...snapshot(),
        items: [{ ...snapshot().items[0], priority: null }],
      },
    },
    {
      field: "item activeForm",
      changed: {
        ...snapshot(),
        items: [{ ...snapshot().items[0], activeForm: null }],
      },
    },
    { field: "item count", changed: { ...snapshot(), items: [] } },
  ])("compares unequal when only the $field differs", ({ changed }) => {
    expect(pinnedTodoSnapshotsEqual(snapshot(), changed)).toBe(false);
  });

  it("treats null as equal to null and unequal to a snapshot", () => {
    expect(pinnedTodoSnapshotsEqual(null, null)).toBe(true);
    expect(pinnedTodoSnapshotsEqual(null, snapshot())).toBe(false);
    expect(pinnedTodoSnapshotsEqual(snapshot(), null)).toBe(false);
  });
});

function makeAssistantMessage(
  id: string,
  segments: ReadonlyArray<MessageSegment>,
  runState: ChatMessageModel["runState"],
): ChatMessageModel {
  return {
    id,
    role: "assistant",
    content: "",
    segments,
    structuredContent: null,
    attachments: [],
    settings: null,
    createdAt: 1,
    completedAt: null,
    stopped: null,
    persistentMessageId: null,
    senderLabel: null,
    assistantMeta: null,
    statusLabel: null,
    runState,
    agentSenderInfo: null,
    agentMessage: null,
    sessionAnchor: null,
    steerBadge: null,
  };
}

function makeUserMessage(id: string, content: string): ChatMessageModel {
  return {
    id,
    role: "user",
    content,
    segments: [
      {
        id: `${id}:text`,
        kind: "text",
        markdown: content,
        isStreaming: false,
      },
    ],
    structuredContent: null,
    attachments: [],
    settings: null,
    createdAt: 1,
    completedAt: null,
    stopped: null,
    persistentMessageId: null,
    senderLabel: null,
    assistantMeta: null,
    statusLabel: null,
    runState: null,
    agentSenderInfo: null,
    agentMessage: null,
    sessionAnchor: null,
    steerBadge: null,
  };
}

/** Each row with the segments it still shows. */
function shown(messages: ReadonlyArray<ChatMessageModel>) {
  return messages.map((message) => [
    message.id,
    message.segments.map((segment) => segment.id),
  ]);
}

/** A step on a task that no row here creates. */
function updateStep(id: string): MessageSegment {
  return toolSegment(id, "TaskUpdate", {
    taskId: "unseen",
    status: "completed",
  });
}

/** A step whose task could not be read. */
function unreadableStep(id: string): MessageSegment {
  return toolSegment(id, "TaskUpdate", { status: "completed" });
}

function namelessItem(id: string | null): ParsedTaskTodo {
  return {
    id,
    text: null,
    status: null,
    priority: null,
    activeForm: null,
    action: "update",
  };
}

/** Another agent's tool that only shares a task tool's name. */
function sameNameStep(id: string): MessageSegment {
  return toolSegment(id, "list_tasks", {});
}

function textSegment(id: string): MessageSegment {
  return {
    id,
    kind: "text",
    markdown: "Done",
    isStreaming: false,
  };
}

function todoSegment(
  id: string,
  items: ReadonlyArray<SegmentTodoItem>,
): MessageSegment {
  return {
    id,
    kind: "todo",
    items,
  };
}

function toolSegment(
  id: string,
  toolName: string,
  input: unknown,
): ToolSegment {
  return {
    id,
    kind: "tool",
    toolName,
    ...toolInputFields(toolName, input),
    error: null,
    agentMessageSend: null,
    managedCommand: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    status: "completed",
    isStreaming: false,
    endState: null,
    stopped: false,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    startedAt: 0,
    durationMs: null,
    parentId: null,
  };
}

function todoItem(
  text: string,
  status: SegmentTodoItem["status"],
): SegmentTodoItem {
  return {
    id: `todo-${text}`,
    status,
    text,
    priority: null,
    activeForm: null,
  };
}
