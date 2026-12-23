import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  buildPinnedTodoRenderState,
  type PinnedTodoSnapshot,
} from "@/components/chat/chat-pinned-todos";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import type { ParsedTaskTodo } from "@traycer/protocol/host/agent/gui/task-todo-tools";
import { startPinnedTodoFold } from "@traycer/protocol/persistence/chat-transcript/pinned-todo-fold";
import {
  foldTurnTodoRows,
  todoBlocksByTurn,
} from "@traycer/protocol/persistence/chat-transcript/turn-todo-fold";

import type {
  OpenAgentSender,
  OpenContentBlock,
  OpenMessage,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";

/**
 * # Pinned-todo fold: renderer/host equivalence
 *
 * The renderer folds message segments (`chat-pinned-todos.ts`) and the host
 * folds transcript rows (`foldTurnTodoRows` in `@traycer/protocol`). The rule is
 * the same and the code is not shared, so a change to one has to be made in the
 * other - which is what these cases catch.
 *
 * Each case below runs one fixture through BOTH the renderer's REAL projection
 * (`useRenderedMessages` -> `planAssistantTurnRows` -> steer-row splitting ->
 * `buildPinnedTodoRenderState`) and the host's REAL `foldTurnTodoRows` over
 * `projectTranscriptRows`'s output, and asserts they agree - the same shape as
 * `fork-boundary-equivalence.test.tsx`.
 *
 * The steer-row case is the one worth pinning here specifically: it settles
 * (with real code, not by inspection) that a steer block splits into its own
 * `role: "user"` row rather than nesting inside the assistant row's segments -
 * see `renderSteerBlockUserMessage` / `renderAssistantTurnRows` in
 * `rendered-messages.ts`. The host's `foldTurnTodoRows` relies on exactly that:
 * it treats `source.kind === "steer"` as arming the reset rule the same way a
 * top-level user row does.
 */

const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }],
};

const ASSISTANT_SENDER: OpenAgentSender = {
  type: "agent",
  harnessId: "claude",
  agentId: "claude-sonnet-4",
  displayName: "Claude Sonnet 4",
  reply: { expectsReply: false },
  inReplyTo: null,
};

const BINDING = {
  epicId: "epic-1",
  ownerId: "owner-1",
  ownerKind: "chat" as const,
  viewTabId: "tab-1",
};

function userMessage(
  messageId: string,
  timestamp: number,
): Extract<OpenMessage, { role: "user" }> {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: "owner-1" },
    message: { kind: "user", content: CONTENT, browserAnnotations: [] },
    timestamp,
    sessionAnchor: null,
  };
}

function parsedItem(
  action: ParsedTaskTodo["action"],
  id: string | null,
  text: string | null,
): ParsedTaskTodo {
  return {
    id,
    text,
    status: null,
    priority: null,
    activeForm: null,
    action,
  };
}

function taskCreateBlock(
  blockId: string,
  timestamp: number,
  text: string,
): OpenContentBlock {
  return taskBlock(blockId, timestamp, "TaskCreate", [
    parsedItem("create", null, text),
  ]);
}

function taskBlock(
  blockId: string,
  timestamp: number,
  toolName: string,
  taskTodoItems: ParsedTaskTodo[] | null,
): OpenContentBlock {
  return {
    blockId,
    type: "tool_call",
    status: "completed",
    timestamp,
    toolName,
    inputSummary: null,
    inputDetail: null,
    taskTodoItems,
    error: null,
    agentMessageSend: null,
    managedCommand: null,
    sandbox: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    request: null,
    progress: null,
    backgroundOutput: null,
    startedAt: null,
    endedAt: null,
    backgroundTask: false,
    stopped: false,
    imageResults: [],
  };
}

/** A `todo` block of `texts`; none of them is the empty list that clears. */
function todoBlock(
  blockId: string,
  timestamp: number,
  texts: readonly string[],
): OpenContentBlock {
  return {
    blockId,
    type: "todo",
    status: "completed",
    timestamp,
    items: texts.map((text) => ({
      id: null,
      text,
      status: "pending",
      priority: null,
      activeForm: null,
    })),
  };
}

function textBlock(blockId: string, timestamp: number): OpenContentBlock {
  return {
    blockId,
    type: "text",
    status: "completed",
    timestamp,
    text: "not a to-do",
    providerNotice: null,
  };
}

function steerBlock(
  blockId: string,
  timestamp: number,
  queueItemId: string,
): OpenContentBlock {
  return {
    blockId,
    type: "steer",
    status: "completed",
    timestamp,
    queueItemId,
    messageId: `steered:${queueItemId}`,
    content: CONTENT,
    mode: "safe_point",
    sender: null,
  };
}

function assistantMessage(input: {
  messageId: string;
  timestamp: number;
  turnId: string;
  blocks: readonly OpenContentBlock[];
}): Extract<OpenMessage, { role: "assistant" }> {
  return {
    role: "assistant",
    messageId: input.messageId,
    sender: ASSISTANT_SENDER,
    // Copied rather than aliased: `AssistantMessage.blocks` is mutable, and a
    // `readonly` parameter cannot widen into it.
    blocks: [...input.blocks],
    startedAt: input.timestamp,
    timestamp: input.timestamp,
    turnId: input.turnId,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

const displayContext: RenderedMessagesDisplayContext = {
  resolveUserSenderLabel: () => "You",
  resolveUserSenderAvatarUrl: () => null,
  resolveAgentSenderDisplay: () => ({
    senderLabel: "Claude",
    providerLabel: "Claude Code",
    modelLabel: null,
  }),
  resolveAgentReasoningLabel: (_sender, reasoningEffort) =>
    reasoningEffort === null ? null : `Resolved ${reasoningEffort}`,
  resolveAgentServiceTierLabel: () => null,
  contentBlocksPreview: () => "",
};

const CANONICAL_INPUT: RenderedMessagesInput = {
  messages: [],
  events: [],
  rowContext: {},
  pendingUserMessages: [],
  withdrawnMessageId: null,
  liveAssistantMessage: null,
  activeTurn: null,
  runStatus: "idle",
  setupCardWindows: [],
  ...BINDING,
};

function rendererPinnedTodo(
  input: RenderedMessagesInput,
): PinnedTodoSnapshot | null {
  const { result } = renderHook(() =>
    useRenderedMessages(input, displayContext),
  );
  return buildPinnedTodoRenderState(result.current, { kind: "derive" }).todo;
}

/** Runs the REAL host fold over the same raw records, for direct comparison. */
function hostPinnedTodo(
  input: RenderedMessagesInput,
): PinnedTodoSnapshot | null {
  const rows = projectTranscriptRows({
    messages: input.messages,
    events: input.events,
    activeTurnId: input.activeTurn?.turnId ?? null,
    // `ownerId`, matching what the renderer builds setup-card row ids from.
    // No fixture here produces one, so the two are interchangeable today -
    // which is exactly why they should agree now, rather than the first
    // `setup.*` fixture failing for a reason unrelated to the pinned-todo fold.
    chatId: input.ownerId,
  });
  // `latestTodo` is the SELECTED todo; the fold's other half (the task
  // accumulator) is what the windowed client resumes from and is compared by
  // `chat-pinned-todos.test.ts` rather than here - this suite is about the two
  // implementations agreeing on the SELECTION.
  return foldTurnTodoRows(
    startPinnedTodoFold(),
    rows,
    todoBlocksByTurn(input.messages),
  ).latestTodo;
}

function textsOf(todo: PinnedTodoSnapshot | null): string[] {
  return (todo?.items ?? []).map((item) => item.text);
}

/**
 * Runs one fixture through BOTH the renderer's real projection and the
 * host's real fold and returns both answers for comparison.
 */
function bothPinnedTodoTexts(input: Partial<RenderedMessagesInput>): {
  rendererTexts: string[];
  hostTexts: string[];
} {
  const value: RenderedMessagesInput = { ...CANONICAL_INPUT, ...input };
  return {
    rendererTexts: textsOf(rendererPinnedTodo(value)),
    hostTexts: textsOf(hostPinnedTodo(value)),
  };
}

/** A `mulberry32` draw in [0, 1), so a failing seed can be run again. */
function drawsOf(seed: number): () => number {
  let state = Math.imul(seed, 0x9e3779b1);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * User rows and turns of lists, clears, steers, and task steps: ones that name
 * a task, ones that do not, and list calls. List ids repeat across the chat;
 * a tool call's id is its own.
 */
function randomMessages(seed: number): OpenMessage[] {
  const draw = drawsOf(seed);
  const pick = <T,>(values: readonly T[]): T =>
    values[Math.floor(draw() * values.length)];
  let clock = 0;
  const block = (): OpenContentBlock => {
    clock += 1;
    const at = clock;
    const id = `block-${String(at)}`;
    const taskId = pick(["1", "2", "3"]);
    const action = pick(["create", "update"] as const);
    const step = (items: ParsedTaskTodo[] | null): OpenContentBlock =>
      taskBlock(
        id,
        at,
        action === "create" ? "TaskCreate" : "TaskUpdate",
        items,
      );
    return pick([
      () => todoBlock(pick(["thread", "other"]), at, pick([["a"], ["b", "c"]])),
      () => todoBlock(pick(["thread", "other"]), at, []),
      () => step([parsedItem(action, taskId, `task ${id}`)]),
      () => step([parsedItem(action, taskId, null)]),
      () => step([parsedItem(action, null, null)]),
      () => step([parsedItem(action, "unknown", null)]),
      () => step([]),
      () => step(null),
      () => taskBlock(id, at, "TaskList", [parsedItem("list", null, null)]),
      () => steerBlock(id, at, `queue-${id}`),
      () => textBlock(id, at),
    ])();
  };
  return Array.from({ length: 3 + Math.floor(draw() * 8) }, (_, index) => {
    clock += 1;
    const timestamp = clock;
    return draw() < 0.3
      ? userMessage(`user-${String(index)}`, timestamp)
      : assistantMessage({
          messageId: `message-${String(index)}`,
          timestamp,
          turnId: `turn-${String(index)}`,
          blocks: Array.from({ length: 1 + Math.floor(draw() * 4) }, block),
        });
  });
}

describe("pinned-todo fold: renderer/host equivalence (real code, both sides)", () => {
  const turns = (
    ...blocks: readonly (readonly OpenContentBlock[])[]
  ): readonly OpenMessage[] =>
    blocks.map((held, index) =>
      assistantMessage({
        messageId: `a${String(index)}`,
        timestamp: 10 * (index + 1),
        turnId: `t${String(index)}`,
        blocks: held,
      }),
    );

  it.each([
    {
      name: "an empty list clears the same list",
      messages: turns([todoBlock("x", 1, ["held"])], [todoBlock("x", 2, [])]),
      texts: [],
    },
    {
      name: "an empty list clears a list under another id",
      messages: turns([todoBlock("x", 1, ["held"])], [todoBlock("y", 2, [])]),
      texts: [],
    },
    {
      name: "an empty list clears a task list",
      messages: turns(
        [taskCreateBlock("c", 1, "held")],
        [todoBlock("x", 2, [])],
      ),
      texts: [],
    },
    {
      name: "a clear drops what its own turn pinned before it",
      messages: turns([taskCreateBlock("c", 1, "held"), todoBlock("x", 1, [])]),
      texts: [],
    },
    {
      name: "a task step after a clear pins the task list again",
      messages: turns(
        [taskCreateBlock("c1", 1, "First")],
        [todoBlock("x", 2, [])],
        [taskCreateBlock("c2", 3, "Second")],
      ),
      texts: ["First", "Second"],
    },
    {
      name: "a list outranks a task step later in its turn",
      messages: turns([
        todoBlock("x", 1, ["listed"]),
        taskCreateBlock("c", 1, "a task"),
      ]),
      texts: ["listed"],
    },
    {
      name: "a text block under a to-do's id does not hide it",
      messages: turns([todoBlock("x", 1, ["held"])], [textBlock("x", 2)]),
      texts: ["held"],
    },
  ])("$name", ({ messages, texts }) => {
    const { rendererTexts, hostTexts } = bothPinnedTodoTexts({
      messages: [...messages],
    });

    expect(rendererTexts).toEqual(texts);
    expect(hostTexts).toEqual(texts);
  });

  it("pins the same list on both sides over random chats", () => {
    let pinned = 0;
    for (let seed = 1; seed <= 400; seed += 1) {
      const input = { ...CANONICAL_INPUT, messages: randomMessages(seed) };
      const host = hostPinnedTodo(input);
      expect(rendererPinnedTodo(input), `seed ${String(seed)}`).toEqual(host);
      if (host !== null) pinned += 1;
    }
    // Neither outcome may be the only one compared.
    expect(pinned).toBeGreaterThan(50);
    expect(pinned).toBeLessThan(350);
  });

  it("accumulates task-todo items across turns", () => {
    const { rendererTexts, hostTexts } = bothPinnedTodoTexts({
      messages: [
        assistantMessage({
          messageId: "a1",
          timestamp: 10,
          turnId: "t1",
          blocks: [taskCreateBlock("task-create-1", 10, "First")],
        }),
        assistantMessage({
          messageId: "a2",
          timestamp: 20,
          turnId: "t2",
          blocks: [taskCreateBlock("task-create-2", 20, "Second")],
        }),
      ],
    });
    expect(rendererTexts).toEqual(["First", "Second"]);
    expect(hostTexts).toEqual(rendererTexts);
  });

  it("resets the accumulated task items on the first create after a user row", () => {
    const { rendererTexts, hostTexts } = bothPinnedTodoTexts({
      messages: [
        assistantMessage({
          messageId: "a1",
          timestamp: 10,
          turnId: "t1",
          blocks: [taskCreateBlock("task-create-old", 10, "Old task")],
        }),
        userMessage("u2", 15),
        assistantMessage({
          messageId: "a2",
          timestamp: 20,
          turnId: "t2",
          blocks: [taskCreateBlock("task-create-new", 20, "New task")],
        }),
      ],
    });
    expect(rendererTexts).toEqual(["New task"]);
    expect(hostTexts).toEqual(rendererTexts);
  });

  it('resets the accumulated task items on a steer row too - THE case the host\'s `|| source.kind === "steer"` branch exists for', () => {
    const { rendererTexts, hostTexts } = bothPinnedTodoTexts({
      messages: [
        assistantMessage({
          messageId: "a1",
          timestamp: 10,
          turnId: "t1",
          blocks: [
            taskCreateBlock("task-create-old", 10, "Old task"),
            steerBlock("steer-1", 15, "queue-1"),
            taskCreateBlock("task-create-new", 20, "New task"),
          ],
        }),
      ],
    });
    // A steer block splits the turn into its own `role: "user"` row on the
    // renderer side (`renderAssistantTurnRows` / `renderSteerBlockUserMessage`)
    // and into its own `kind: "steer"` row on the host side
    // (`row-projection.ts`) - if either treated it as nested inside the
    // assistant row instead, the reset would never arm and this would read
    // ["Old task", "New task"].
    expect(rendererTexts).toEqual(["New task"]);
    expect(hostTexts).toEqual(rendererTexts);
  });
});
