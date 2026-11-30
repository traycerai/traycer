import { describe, expect, it } from "vitest";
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

const THREAD = { threadOf: PARENT_CHAT };

type Case = {
  readonly name: string;
  readonly source: Partial<TaskChatSource>;
  readonly role: TaskChatRole;
  readonly settled: boolean;
};

const OPEN_CASES: ReadonlyArray<Case> = [
  // creatorOrigin recorded
  {
    name: "person, top level",
    source: { creatorOrigin: "person" },
    role: "bot",
    settled: true,
  },
  {
    name: "person's copy of a task chat",
    source: { creatorOrigin: "person", parentId: PARENT_CHAT },
    role: "bot",
    settled: true,
  },
  {
    name: "thread",
    source: { creatorOrigin: "person", parentId: PARENT_CHAT, ...THREAD },
    role: "thread",
    settled: false,
  },
  {
    name: "same-task agent child, parent present",
    source: { creatorOrigin: "agent", parentId: PARENT_CHAT },
    role: "agent",
    settled: false,
  },
  {
    name: "same-task agent child, parent missing",
    source: { creatorOrigin: "agent", parentId: FOREIGN },
    role: "agent",
    settled: false,
  },
  {
    name: "another task's agent, foreign parent",
    source: { creatorOrigin: "agent-other-task", parentId: FOREIGN },
    role: "bot",
    settled: true,
  },
  {
    name: "person on a live artifact",
    source: { creatorOrigin: "person", parentId: LIVE_ARTIFACT },
    role: "artifact-chat",
    settled: false,
  },
  {
    name: "person on a deleted artifact",
    source: { creatorOrigin: "person", parentId: DELETED_ARTIFACT },
    role: "artifact-chat",
    settled: false,
  },
  {
    name: "unknown, parent a chat of the task",
    source: { creatorOrigin: "unknown", parentId: PARENT_CHAT },
    role: "agent",
    settled: false,
  },
  {
    name: "unknown, parent a terminal agent of the task",
    source: { creatorOrigin: "unknown", parentId: PARENT_TUI },
    role: "agent",
    settled: false,
  },
  {
    name: "unknown, no parent",
    source: { creatorOrigin: "unknown" },
    role: "bot",
    settled: true,
  },
  {
    name: "unknown, foreign parent",
    source: { creatorOrigin: "unknown", parentId: FOREIGN },
    role: "bot",
    settled: false,
  },
  {
    name: "unknown, by an agent, foreign parent",
    source: {
      creatorOrigin: "unknown",
      creatorIsAgent: true,
      parentId: FOREIGN,
    },
    role: "agent",
    settled: false,
  },
  {
    name: "unknown, by an agent, no parent",
    source: { creatorOrigin: "unknown", creatorIsAgent: true },
    role: "agent",
    settled: false,
  },
  // creatorOrigin absent (created before the fact)
  {
    name: "pre-fact person, top level",
    source: { creatorIsAgent: false },
    role: "bot",
    settled: true,
  },
  {
    name: "pre-fact person's copy of a task chat",
    source: { creatorIsAgent: false, parentId: PARENT_CHAT },
    role: "bot",
    settled: true,
  },
  {
    name: "pre-fact chat of a task chat, creator unstated",
    source: { creatorIsAgent: null, parentId: PARENT_CHAT },
    role: "agent",
    settled: false,
  },
  {
    name: "pre-fact thread",
    source: { creatorIsAgent: false, parentId: PARENT_CHAT, ...THREAD },
    role: "thread",
    settled: false,
  },
  {
    name: "pre-fact agent child, parent present",
    source: { creatorIsAgent: true, parentId: PARENT_CHAT },
    role: "agent",
    settled: false,
  },
  {
    name: "pre-fact agent, parent missing",
    source: { creatorIsAgent: true, parentId: FOREIGN },
    role: "agent",
    settled: false,
  },
  {
    name: "pre-fact agent, top level",
    source: { creatorIsAgent: true },
    role: "agent",
    settled: false,
  },

  {
    name: "pre-fact chat on a live artifact",
    source: { creatorIsAgent: false, parentId: LIVE_ARTIFACT },
    role: "artifact-chat",
    settled: false,
  },
  {
    name: "pre-fact chat on a deleted artifact",
    source: { creatorIsAgent: false, parentId: DELETED_ARTIFACT },
    role: "artifact-chat",
    settled: false,
  },
];

describe("classifyTaskChat", () => {
  it.each(OPEN_CASES)("$name", ({ source, role, settled }) => {
    const record = chat(source);
    expect(classifyTaskChat(record, OPEN_TASK)).toBe(role);
    expect(isSettledBot(record, OPEN_TASK)).toBe(settled);
  });

  it.each([
    {
      name: "person on a parent that is no chat of the task",
      origin: "person",
      role: "artifact-chat",
    },
    {
      name: "unknown on a parent that is no chat of the task",
      origin: "unknown",
      role: "artifact-chat",
    },
    {
      name: "another task's agent, same parent",
      origin: "agent-other-task",
      role: "bot",
    },
  ] as const)("with the artifacts unknown, $name", ({ origin, role }) => {
    expect(
      classifyTaskChat(
        chat({ creatorOrigin: origin, parentId: FOREIGN }),
        CLOSED_TASK,
      ),
    ).toBe(role);
  });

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
    creatorOrigin: "person",
    createdAt: 2,
    updatedAt: 1,
  });
  const otherTask = chat({
    id: "other-task",
    creatorOrigin: "agent-other-task",
    parentId: FOREIGN,
    createdAt: 3,
    updatedAt: 3,
  });
  const unresolved = chat({
    id: "unresolved",
    creatorOrigin: "unknown",
    parentId: FOREIGN,
    createdAt: 1,
    updatedAt: 2,
  });
  const archived = chat({
    id: "archived",
    creatorOrigin: "person",
    archivedAt: 9,
    updatedAt: 9,
  });
  const child = chat({
    id: "child",
    creatorOrigin: "agent",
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
