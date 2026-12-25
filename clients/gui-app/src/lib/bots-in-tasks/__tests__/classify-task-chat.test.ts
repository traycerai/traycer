import { describe, expect, it } from "vitest";
import {
  TASK_CHAT_ROLE_CASES,
  type TaskChatRoleCaseParent,
  type TaskChatRoleCaseRole,
} from "@traycer/protocol/host/epic/__fixtures__/task-chat-role-cases";
import type { ChatParentKind } from "@traycer/protocol/host/epic/chat-records";
import {
  botsForPane,
  censusOf,
  classifiableChat,
  classifyTaskChat,
  settledBotsForPane,
  settledTaskChatRole,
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
  uncheckedChatIds: [],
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

const PARENT_KIND: Record<TaskChatRoleCaseParent, ChatParentKind> = {
  none: "none",
  "task-chat": "chat",
  "task-terminal-agent": "chat",
  artifact: "artifact",
  "not-shown": "none",
};

const READING: Record<
  TaskChatRoleCaseRole,
  { readonly role: TaskChatRole; readonly settledRole: TaskChatRole | null }
> = {
  bot: { role: "bot", settledRole: "bot" },
  "unresolved-bot": { role: "bot", settledRole: null },
  thread: { role: "thread", settledRole: "thread" },
  agent: { role: "agent", settledRole: "agent" },
  "artifact-chat": { role: "artifact-chat", settledRole: "artifact-chat" },
};

/**
 * The client's reading of a shared case. Terminal agents are retired from
 * clients, so a task's census here holds none: a chat under one reads as a bot
 * whose parent the task has not shown, where the host reads an agent.
 */
function clientRole(shared: {
  readonly parent: TaskChatRoleCaseParent;
  readonly role: TaskChatRoleCaseRole;
}): TaskChatRoleCaseRole {
  return shared.parent === "task-terminal-agent"
    ? "unresolved-bot"
    : shared.role;
}

describe("classifyTaskChat", () => {
  it.each(TASK_CHAT_ROLE_CASES)("$name", (shared) => {
    const record = chat({
      parentId: PARENT_ID[shared.parent],
      parentKind: PARENT_KIND[shared.parent],
      threadOf: shared.isThread ? PARENT_CHAT : null,
      chatKind: shared.chatKind,
    });
    const reading = READING[clientRole(shared)];
    expect(classifyTaskChat(record, OPEN_TASK)).toBe(reading.role);
    expect(settledTaskChatRole(record, OPEN_TASK)).toBe(reading.settledRole);
  });

  it("reads a chat on a deleted artifact as the artifact's", () => {
    const record = chat({
      chatKind: null,
      parentId: DELETED_ARTIFACT,
      parentKind: "deleted-artifact",
    });
    expect(classifyTaskChat(record, OPEN_TASK)).toBe("artifact-chat");
  });

  it("reads an unlabelled chat by the stated kind of its parent, not by an id a chat shares", () => {
    const shared = censusOf({
      chatIds: [PARENT_CHAT, LIVE_ARTIFACT],
      uncheckedChatIds: [],
    });
    const under = (parentKind: ChatParentKind) =>
      chat({ chatKind: null, parentId: LIVE_ARTIFACT, parentKind });
    expect(classifyTaskChat(under("artifact"), shared)).toBe("artifact-chat");
    expect(classifyTaskChat(under("chat"), shared)).toBe("agent");
  });

  it("classifies an unlabelled chat whose parent kind is unconfirmed as an agent when the parent is a chat of this task", () => {
    const record = chat({
      chatKind: null,
      parentId: PARENT_CHAT,
      parentKind: "unconfirmed",
    });
    expect(classifyTaskChat(record, OPEN_TASK)).toBe("agent");
    expect(settledTaskChatRole(record, OPEN_TASK)).toBe("agent");
    expect(botsForPane([record], OPEN_TASK)).toEqual([]);
  });

  it("holds an unlabelled chat whose parent kind is unconfirmed as an unsettled bot when the parent is not among the task's chats", () => {
    const record = chat({
      chatKind: null,
      parentId: FOREIGN,
      parentKind: "unconfirmed",
    });
    expect(classifyTaskChat(record, OPEN_TASK)).toBe("bot");
    expect(settledTaskChatRole(record, OPEN_TASK)).toBeNull();
    expect(botsForPane([record], OPEN_TASK)).toEqual([]);
  });

  it("reads a chat with no stated parent kind as unconfirmed", () => {
    expect(
      classifiableChat({
        id: "chat",
        parentId: PARENT_CHAT,
        createdAt: 1,
        updatedAt: 1,
        archivedAt: null,
      }).parentKind,
    ).toBe("unconfirmed");
  });

  it("reads a parent stated an artifact as an artifact chat whatever the census holds", () => {
    expect(
      classifyTaskChat(
        chat({ chatKind: null, parentId: FOREIGN, parentKind: "artifact" }),
        censusOf({ chatIds: [], uncheckedChatIds: [] }),
      ),
    ).toBe("artifact-chat");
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
    parentKind: "none",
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

  it("lists active bots in the order they were added, leaving out one resting on an unseen parent", () => {
    expect(botsForPane(records, OPEN_TASK).map((row) => row.id)).toEqual([
      "person",
      "other-task",
    ]);
  });

  it("lists settled bots newest first, leaving out one resting on an unseen parent", () => {
    expect(settledBotsForPane(records, OPEN_TASK).map((row) => row.id)).toEqual(
      ["other-task", "person"],
    );
  });

  // A top-level terminal agent arrives as an ordinary chat row while the host
  // converts it; until the host says the move is done it cannot be opened.
  describe("a terminal agent the host is still converting", () => {
    const moving = chat({ id: "moving", createdAt: 4, updatedAt: 10 });
    const pending = { ...moving, pendingMove: true };

    it("is no settled bot until the move is done", () => {
      expect(settledTaskChatRole(pending, OPEN_TASK)).toBeNull();
      expect(settledTaskChatRole(moving, OPEN_TASK)).toBe("bot");
    });

    it("is left out of the Bots list and the landing's bots", () => {
      expect(
        botsForPane([...records, pending], OPEN_TASK).map((row) => row.id),
      ).toEqual(["person", "other-task"]);
      expect(
        settledBotsForPane([...records, pending], OPEN_TASK).map(
          (row) => row.id,
        ),
      ).toEqual(["other-task", "person"]);
    });
  });
});
