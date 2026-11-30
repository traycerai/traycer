import { describe, expect, it } from "vitest";
import {
  TASK_CHAT_ROLE_CASES,
  type TaskChatRoleCaseParent,
  type TaskChatRoleCaseRole,
} from "@traycer/protocol/host/epic/__fixtures__/task-chat-role-cases";
import {
  botsForPane,
  censusOf,
  classifiableChat,
  classifiableTerminalAgent,
  classifyTaskChat,
  isSettledBot,
  settledBotsForPane,
  type ClassifiableTaskChat,
  type TaskChatRole,
  type TaskChatSource,
} from "@/lib/bots-in-tasks/classify-task-chat";

const PARENT_CHAT = "parent-chat";
const PARENT_TUI = "parent-tui";
const FOREIGN = "other-task-chat";
const LIVE_ARTIFACT = "artifact-live";
const DELETED_ARTIFACT = "artifact-deleted";

const OPEN_TASK = censusOf({
  chatIds: [PARENT_CHAT],
  terminalAgentIds: [PARENT_TUI],
  artifactIds: [LIVE_ARTIFACT, DELETED_ARTIFACT],
});
const CLOSED_TASK = censusOf({
  chatIds: [PARENT_CHAT],
  terminalAgentIds: [PARENT_TUI],
  artifactIds: null,
});

function chat(overrides: Partial<TaskChatSource>): ClassifiableTaskChat {
  return classifiableChat({
    id: "chat",
    parentId: null,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
    ...overrides,
  });
}

const PARENT_ID: Record<TaskChatRoleCaseParent, string | null> = {
  none: null,
  "task-chat": PARENT_CHAT,
  "task-terminal-agent": PARENT_TUI,
  artifact: LIVE_ARTIFACT,
  "not-shown": FOREIGN,
};

const READING: Record<
  TaskChatRoleCaseRole,
  { readonly role: TaskChatRole; readonly settled: boolean }
> = {
  bot: { role: "bot", settled: true },
  "unresolved-bot": { role: "bot", settled: false },
  thread: { role: "thread", settled: false },
  agent: { role: "agent", settled: false },
  "artifact-chat": { role: "artifact-chat", settled: false },
};

describe("classifyTaskChat", () => {
  it.each(TASK_CHAT_ROLE_CASES)("$name", (shared) => {
    const record = chat({
      parentId: PARENT_ID[shared.parent],
      threadOf: shared.isThread ? PARENT_CHAT : null,
      chatKind: shared.chatKind,
    });
    const reading = READING[shared.role];
    expect(classifyTaskChat(record, OPEN_TASK)).toBe(reading.role);
    expect(isSettledBot(record, OPEN_TASK)).toBe(reading.settled);
  });

  it("reads a chat on a deleted artifact as the artifact's", () => {
    const record = chat({ chatKind: null, parentId: DELETED_ARTIFACT });
    expect(classifyTaskChat(record, OPEN_TASK)).toBe("artifact-chat");
  });

  it.each([
    { name: "an unlabelled chat", chatKind: null, role: "artifact-chat" },
    { name: "a stated bot", chatKind: "bot", role: "bot" },
    { name: "a stated agent", chatKind: "agent", role: "agent" },
  ] as const)(
    "with the artifacts unknown, a parent that is no chat of the task: $name",
    ({ chatKind, role }) => {
      expect(
        classifyTaskChat(chat({ chatKind, parentId: FOREIGN }), CLOSED_TASK),
      ).toBe(role);
    },
  );

  it("reads a terminal-agent row as one, whatever its parent", () => {
    const row = classifiableTerminalAgent({
      id: "tui",
      parentId: PARENT_CHAT,
      createdAt: 1,
      updatedAt: 1,
      archivedAt: null,
    });
    expect(classifyTaskChat(row, OPEN_TASK)).toBe("terminal-agent");
    expect(isSettledBot(row, OPEN_TASK)).toBe(false);
  });
});

describe("bot panes", () => {
  const person = chat({
    id: "person",
    chatKind: "bot",
    createdAt: 2,
    updatedAt: 1,
  });
  const otherTask = chat({
    id: "other-task",
    chatKind: "bot",
    parentId: FOREIGN,
    createdAt: 3,
    updatedAt: 3,
  });
  const unresolved = chat({
    id: "unresolved",
    chatKind: null,
    parentId: FOREIGN,
    createdAt: 1,
    updatedAt: 2,
  });
  const archived = chat({
    id: "archived",
    chatKind: "bot",
    archivedAt: 9,
    updatedAt: 9,
  });
  const child = chat({
    id: "child",
    chatKind: "agent",
    parentId: PARENT_CHAT,
    updatedAt: 8,
  });
  const records = [person, unresolved, archived, otherTask, child];

  it("lists active bots in the order they were added, unresolved ones included", () => {
    expect(botsForPane(records, OPEN_TASK).map((row) => row.id)).toEqual([
      "unresolved",
      "person",
      "other-task",
    ]);
  });

  it("lists settled bots newest first, leaving out one resting on an unseen parent", () => {
    expect(settledBotsForPane(records, OPEN_TASK).map((row) => row.id)).toEqual(
      ["other-task", "person"],
    );
  });
});
